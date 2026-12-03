const bcrypt = require('bcrypt');
const pool = require('../config/db');

// Admin Master: people who act as Admin approvers (name, contact, designation, authorized signature).
// A login (row in `users`) can optionally be created for an admin; admin_master.user_id links the two.

const SELECT_ADMIN = `
  SELECT am.*,
         u.username AS login_username,
         u.status   AS login_status,
         r.name     AS login_role_name
  FROM admin_master am
  LEFT JOIN users u ON u.id = am.user_id
  LEFT JOIN roles r ON r.id = u.role_id
`;

const clean = (v) => (v === undefined || v === null ? '' : String(v).trim());

const getAdmins = async () => {
  const [rows] = await pool.query(`${SELECT_ADMIN} ORDER BY am.created_at DESC, am.id DESC`);
  return rows;
};

const getAdminById = async (id) => {
  const [rows] = await pool.query(`${SELECT_ADMIN} WHERE am.id = ?`, [id]);
  if (rows.length === 0) throw new Error('Admin not found');
  return rows[0];
};

const validate = ({ adminName, email }) => {
  if (!clean(adminName)) throw new Error('Admin Name is required');
  if (!clean(email)) throw new Error('Email Address is required');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(email))) throw new Error('Enter a valid Email Address');
};

const assertEmailFree = async (email, excludeId = null) => {
  const [rows] = await pool.query(
    'SELECT id FROM admin_master WHERE LOWER(email) = LOWER(?) AND (? IS NULL OR id <> ?) LIMIT 1',
    [clean(email), excludeId, excludeId]
  );
  if (rows.length > 0) throw new Error('An admin with this email already exists');
};

const createAdmin = async ({ adminName, email, mobile, designation, authorizedSignature, status }) => {
  validate({ adminName, email });
  await assertEmailFree(email);
  const [result] = await pool.query(
    `INSERT INTO admin_master (admin_name, email, mobile, designation, authorized_signature, status)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      clean(adminName),
      clean(email),
      clean(mobile) || null,
      clean(designation) || 'Admin Approver',
      authorizedSignature || null,
      status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE'
    ]
  );
  return getAdminById(result.insertId);
};

const updateAdmin = async (id, { adminName, email, mobile, designation, authorizedSignature, removeSignature }) => {
  const existing = await getAdminById(id);
  validate({ adminName: adminName ?? existing.admin_name, email: email ?? existing.email });
  if (email !== undefined) await assertEmailFree(email, Number(id));

  const updates = [];
  const params = [];
  if (adminName !== undefined) { updates.push('admin_name = ?'); params.push(clean(adminName)); }
  if (email !== undefined) { updates.push('email = ?'); params.push(clean(email)); }
  if (mobile !== undefined) { updates.push('mobile = ?'); params.push(clean(mobile) || null); }
  if (designation !== undefined) { updates.push('designation = ?'); params.push(clean(designation) || 'Admin Approver'); }
  if (authorizedSignature) { updates.push('authorized_signature = ?'); params.push(authorizedSignature); }
  else if (removeSignature) { updates.push('authorized_signature = NULL'); }

  if (updates.length > 0) {
    params.push(id);
    await pool.query(`UPDATE admin_master SET ${updates.join(', ')} WHERE id = ?`, params);
  }
  return getAdminById(id);
};

// Activate / deactivate. A linked login follows the admin's status so a deactivated admin cannot sign in.
const setStatus = async (id, status) => {
  const next = status === 'INACTIVE' ? 'INACTIVE' : 'ACTIVE';
  const admin = await getAdminById(id);
  await pool.query('UPDATE admin_master SET status = ? WHERE id = ?', [next, id]);
  if (admin.user_id) await pool.query('UPDATE users SET status = ? WHERE id = ?', [next, admin.user_id]);
  return getAdminById(id);
};

// Delete the admin profile. A linked login is deactivated, not deleted (users may be referenced by approval history).
const deleteAdmin = async (id) => {
  const admin = await getAdminById(id);
  if (admin.user_id) await pool.query("UPDATE users SET status = 'INACTIVE' WHERE id = ?", [admin.user_id]);
  await pool.query('DELETE FROM admin_master WHERE id = ?', [id]);
  return { message: 'Admin deleted successfully' };
};

// Roles that can be given to an admin login (roles of the ADMIN department)
const getLoginOptions = async () => {
  const [[dept]] = await pool.query("SELECT id, name FROM departments WHERE code = 'ADMIN' LIMIT 1");
  if (!dept) return { department: null, roles: [] };
  const [roles] = await pool.query(
    "SELECT id, name, code, description FROM roles WHERE department_id = ? AND (status IS NULL OR status = 'ACTIVE') ORDER BY name",
    [dept.id]
  );
  return { department: dept, roles };
};

const createLogin = async (id, { username, password, roleId }) => {
  const admin = await getAdminById(id);
  if (admin.user_id) throw new Error('A login already exists for this admin');
  if (admin.status !== 'ACTIVE') throw new Error('Activate the admin before creating a login');

  const loginName = clean(username) || admin.email;
  if (!password || String(password).length < 6) throw new Error('Password must be at least 6 characters');
  if (!roleId) throw new Error('Select a role for the login');

  const { department, roles } = await getLoginOptions();
  if (!department) throw new Error('Admin department not found');
  if (!roles.some(r => Number(r.id) === Number(roleId))) throw new Error('Selected role does not belong to the Admin department');

  const [dup] = await pool.query('SELECT id FROM users WHERE username = ? OR email = ? LIMIT 1', [loginName, admin.email]);
  if (dup.length > 0) throw new Error('A user with this username or email already exists');

  const parts = clean(admin.admin_name).split(/\s+/);
  const firstName = parts.shift() || admin.admin_name;
  const lastName = parts.join(' ') || null;
  const hashed = await bcrypt.hash(String(password), 10);

  const [result] = await pool.query(
    `INSERT INTO users (username, email, password, first_name, last_name, department_id, role_id, phone, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE')`,
    [loginName, admin.email, hashed, firstName, lastName, department.id, roleId, admin.mobile || null]
  );
  await pool.query('UPDATE admin_master SET user_id = ? WHERE id = ?', [result.insertId, id]);
  return getAdminById(id);
};

// ── Approvers: who can be chosen as "approved by" on a Quotation / Purchase Order approval ──
// Active admins only. isMe marks the admin whose login is the current user (pre-selected on the approval screen).
const getApprovers = async (userId = null) => {
  const [rows] = await pool.query(
    `SELECT id, admin_name, designation, user_id, authorized_signature, authorized_signature IS NOT NULL AND authorized_signature <> '' AS has_signature
     FROM admin_master WHERE status = 'ACTIVE' ORDER BY admin_name ASC`
  );
  return rows.map(r => ({
    id: r.id,
    admin_name: r.admin_name,
    designation: r.designation,
    has_signature: !!r.has_signature,
    authorized_signature: r.authorized_signature || null,
    is_me: !!(userId && r.user_id && Number(r.user_id) === Number(userId))
  }));
};

// Validates the admin chosen on an approval. When the Admin Master has active admins, one must be chosen;
// when it is empty the approval works exactly as before (no admin recorded).
const resolveApprover = async (adminId) => {
  try {
    return await resolveApproverStrict(adminId);
  } catch (e) {
    // Admin Master table not created yet: approve exactly as before (no admin recorded)
    if (e && e.code === 'ER_NO_SUCH_TABLE') return null;
    throw e;
  }
};

const resolveApproverStrict = async (adminId) => {
  if (adminId) {
    const [rows] = await pool.query('SELECT id, status FROM admin_master WHERE id = ?', [adminId]);
    if (!rows.length) { const e = new Error('Selected approver was not found in Admin Master'); e.status = 400; throw e; }
    if (rows[0].status !== 'ACTIVE') { const e = new Error('Selected approver is inactive'); e.status = 400; throw e; }
    return Number(rows[0].id);
  }
  const [[cnt]] = await pool.query("SELECT COUNT(*) AS n FROM admin_master WHERE status = 'ACTIVE'");
  if (cnt.n > 0) { const e = new Error('Select the Admin who is approving'); e.status = 400; throw e; }
  return null;
};

// Name, designation and signature (base64 data URI) of the approver, for the PDFs
const getApproverForPdf = async (adminId, printSignature = true) => {
  if (!adminId) return null;
  const [rows] = await pool.query('SELECT admin_name, designation, authorized_signature FROM admin_master WHERE id = ?', [adminId]);
  if (!rows.length) return null;
  const { getHostCompanySignatureBase64 } = require('../utils/hostCompanyLogoHelper');
  return {
    name: rows[0].admin_name,
    designation: rows[0].designation || '',
    // the approver can choose not to print the signature (name and designation still print)
    signature: printSignature === false || Number(printSignature) === 0 ? null : getHostCompanySignatureBase64({ authorized_signature: rows[0].authorized_signature })
  };
};

module.exports = {
  getApprovers,
  resolveApprover,
  getApproverForPdf,
  getAdmins,
  getAdminById,
  createAdmin,
  updateAdmin,
  setStatus,
  deleteAdmin,
  getLoginOptions,
  createLogin
};
