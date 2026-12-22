const pool = require('../config/db');

// Production › Subcontractor Master: job-work subcontractors, kept apart from purchase suppliers (vendors).
// vendor_id: the vendor used for this subcontractor's outward challans (a challan must point to a vendor)
const FIELDS = ['subcontractor_code', 'subcontractor_name', 'contact_person', 'phone', 'email', 'gstin', 'address', 'services', 'default_rate', 'lead_time_days', 'vendor_id', 'status', 'remarks'];

// a vendor with exactly the same name (case and spaces ignored), used when no vendor is linked
const vendorByName = async (name) => {
  if (!name) return null;
  const [[v]] = await pool.query('SELECT id FROM vendors WHERE LOWER(TRIM(vendor_name)) = LOWER(TRIM(?)) ORDER BY id ASC LIMIT 1', [name]);
  return v ? v.id : null;
};

const badRequest = (msg) => { const e = new Error(msg); e.statusCode = 400; return e; };

const clean = (data = {}) => {
  const out = {};
  FIELDS.forEach((f) => {
    let v = data[f];
    if (typeof v === 'string') v = v.trim();
    if (v === '' || v === undefined) v = null;
    out[f] = v;
  });
  out.default_rate = out.default_rate !== null && Number.isFinite(parseFloat(out.default_rate)) ? Math.max(0, parseFloat(out.default_rate)) : null;
  out.lead_time_days = out.lead_time_days !== null && Number.isFinite(parseInt(out.lead_time_days)) ? Math.max(0, parseInt(out.lead_time_days)) : null;
  out.vendor_id = parseInt(out.vendor_id) > 0 ? parseInt(out.vendor_id) : null;
  out.status = String(out.status || 'ACTIVE').toUpperCase() === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
  if (!out.subcontractor_name) throw badRequest('Subcontractor name is required');
  return out;
};

const getAll = async ({ activeOnly = false } = {}) => {
  // challan_vendor_id / challan_vendor_name: the linked vendor, else a vendor of the same name
  const [rows] = await pool.query(
    `SELECT s.*, cv.id AS challan_vendor_id, cv.vendor_name AS challan_vendor_name
     FROM subcontractors s
     LEFT JOIN vendors cv ON cv.id = COALESCE(s.vendor_id,
       (SELECT v.id FROM vendors v WHERE LOWER(TRIM(v.vendor_name)) = LOWER(TRIM(s.subcontractor_name)) ORDER BY v.id ASC LIMIT 1))
     ${activeOnly ? "WHERE s.status = 'ACTIVE'" : ''} ORDER BY s.subcontractor_name ASC`
  );
  return rows;
};

// next code: SUB-0001, SUB-0002 …
const nextCode = async () => {
  const [[row]] = await pool.query(
    "SELECT MAX(CAST(SUBSTRING(subcontractor_code, 5) AS UNSIGNED)) n FROM subcontractors WHERE subcontractor_code REGEXP '^SUB-[0-9]+$'"
  );
  return `SUB-${String((Number(row?.n) || 0) + 1).padStart(4, '0')}`;
};

const create = async (data) => {
  const v = clean(data);
  if (!v.subcontractor_code) v.subcontractor_code = await nextCode();
  if (!v.vendor_id) v.vendor_id = await vendorByName(v.subcontractor_name);
  try {
    const [res] = await pool.query(
      `INSERT INTO subcontractors (${FIELDS.join(', ')}) VALUES (${FIELDS.map(() => '?').join(', ')})`,
      FIELDS.map((f) => v[f])
    );
    return { id: res.insertId, ...v };
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw badRequest(`Code ${v.subcontractor_code} already exists`);
    throw e;
  }
};

const update = async (id, data) => {
  const v = clean(data);
  if (!v.vendor_id) v.vendor_id = await vendorByName(v.subcontractor_name);
  const cols = FIELDS.filter((f) => f !== 'subcontractor_code' || v.subcontractor_code);
  try {
    const [res] = await pool.query(
      `UPDATE subcontractors SET ${cols.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`,
      [...cols.map((f) => v[f]), id]
    );
    if (!res.affectedRows) { const e = new Error('Subcontractor not found'); e.statusCode = 404; throw e; }
    return { id: Number(id), ...v };
  } catch (e) {
    if (e.code === 'ER_DUP_ENTRY') throw badRequest(`Code ${v.subcontractor_code} already exists`);
    throw e;
  }
};

// A subcontractor already used on a plan operation is set Inactive instead of deleted (the plan keeps its link)
const remove = async (id) => {
  let used = 0;
  try {
    const [[row]] = await pool.query('SELECT COUNT(*) n FROM production_plan_op_overrides WHERE subcontractor_id = ?', [id]);
    used = Number(row.n) || 0;
  } catch (e) {
    if (e.code !== 'ER_NO_SUCH_TABLE' && e.code !== 'ER_BAD_FIELD_ERROR') throw e;
  }
  if (used > 0) {
    await pool.query("UPDATE subcontractors SET status = 'INACTIVE' WHERE id = ?", [id]);
    return { deactivated: true };
  }
  await pool.query('DELETE FROM subcontractors WHERE id = ?', [id]);
  return { deleted: true };
};

// The vendor an outward challan of this subcontractor is saved to (outward_challans.vendor_id must be a vendor):
// the linked vendor, else a vendor of the same name, else one is made once from the subcontractor's details
// (category 'Subcontractor') and linked — so challans, inward and payments keep working as they are.
const ensureChallanVendor = async (id) => {
  const [[s]] = await pool.query('SELECT * FROM subcontractors WHERE id = ?', [id]);
  if (!s) { const e = new Error('Subcontractor not found'); e.statusCode = 404; throw e; }
  let vendorId = null;
  if (s.vendor_id) {
    const [[v]] = await pool.query('SELECT id FROM vendors WHERE id = ?', [s.vendor_id]);
    vendorId = v ? v.id : null;
  }
  if (!vendorId) vendorId = await vendorByName(s.subcontractor_name);
  if (!vendorId) {
    const code = `SUBCON-${s.subcontractor_code || s.id}`;
    const [[byCode]] = await pool.query('SELECT id FROM vendors WHERE vendor_code = ?', [code]);
    if (byCode) {
      vendorId = byCode.id;
    } else {
      const [res] = await pool.query(
        `INSERT INTO vendors (vendor_name, vendor_code, category, email, phone, location, status, gstin)
         VALUES (?, ?, 'Subcontractor', ?, ?, ?, 'ACTIVE', ?)`,
        [s.subcontractor_name, code, s.email || null, s.phone || null, s.address || null, s.gstin || null]
      );
      vendorId = res.insertId;
    }
  }
  if (Number(s.vendor_id) !== Number(vendorId)) await pool.query('UPDATE subcontractors SET vendor_id = ? WHERE id = ?', [vendorId, id]);
  return { vendorId };
};

module.exports = { getAll, nextCode, create, update, remove, ensureChallanVendor };
