const pool = require('../config/db');
const { getHollowPipeId, resolveDiameterlessShape } = require('../utils/formatDimensions');
const emailService = require('./emailService');
const purchaseOrderService = require('./purchaseOrderService');
const puppeteer = require('puppeteer');
const mustache = require('mustache');
const pdfModule = require('pdf-parse');
const PDFParseClass = pdfModule.PDFParse || (pdfModule.default && pdfModule.default.PDFParse) || pdfModule;
const fs = require('fs');
const path = require('path');

// Per-drawing description / note on a quotation line (printed in brackets in the PDF Description column).
// Stored without surrounding brackets; empty → NULL.
const cleanItemNote = (v) => {
  let s = String(v ?? '').replace(/\s+/g, ' ').trim();
  while (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1).trim();
  return s ? s.slice(0, 500) : null;
};

const generateQuoteNumber = async () => {
  const timestamp = Date.now();
  return `QT-${timestamp}`;
};

/**
 * Helper to find the correct item_code from stock_balance by matching material name/type
 * if the provided item_code is missing or inconsistent.
 */
const getCorrectItemCode = async (item, connection) => {
  let itemCode = item.item_code || item.drawing_no;

  // 0. If we already have a specific item code that exists in stock_balance and matches the name, use it!
  if (itemCode && itemCode !== 'auto-generated') {
    const [existing] = await connection.query(
      `SELECT item_code, material_type FROM stock_balance 
       WHERE (item_code = ? OR drawing_no = ?) 
       AND LOWER(TRIM(material_name)) = LOWER(TRIM(?)) 
       LIMIT 1`,
      [itemCode, itemCode, item.material_name]
    );
    if (existing.length > 0) {
      // Update item type to match the existing one if needed
      if (existing[0].material_type) {
        item.material_type = existing[0].material_type;
      }
      return existing[0].item_code;
    }
  }

  if (item.material_name) {
    // 1. Try matching by name and material type
    const [sb] = await connection.query(
      `SELECT item_code FROM stock_balance 
       WHERE LOWER(TRIM(material_name)) = LOWER(TRIM(?)) 
       AND (material_type = ? OR UPPER(REPLACE(material_type, ' ', '_')) = UPPER(REPLACE(?, ' ', '_')))
       LIMIT 1`,
      [item.material_name, item.material_type, item.material_type]
    );

    if (sb.length > 0) {
      return sb[0].item_code;
    }

    // 2. If not found, try matching by name only (more flexible)
    const [sbNameOnly] = await connection.query(
      `SELECT item_code FROM stock_balance 
       WHERE LOWER(TRIM(material_name)) = LOWER(TRIM(?)) 
       LIMIT 1`,
      [item.material_name]
    );

    if (sbNameOnly.length > 0) {
      return sbNameOnly[0].item_code;
    }
  }

  // If we have an item code, return it as is if no match found in stock_balance
  if (itemCode && itemCode !== 'auto-generated') return itemCode;

  // 3. Fallback: Generate a standard item code using stockService logic if we have name/type
  if (item.material_name) {
    return await stockService.generateItemCode(item.material_name, item.material_type);
  }

  return null;
};

const createQuotation = async (payload) => {
  const {
    vendorId,
    salesOrderId,
    mrId,
    rfq_id,
    rfq_group_id,
    validUntil,
    notes,
    items = [],
    status = 'DRAFT',
    hostCompanyId,
    host_company_id
  } = payload;

  const hostCompanyIdVal = hostCompanyId || host_company_id || null;

  if (!vendorId) {
    const error = new Error('Vendor is required');
    error.statusCode = 400;
    throw error;
  }

  // A quotation cannot be created already approved / pending approval — that goes through Admin approval
  if (['REVIEWED', 'APPROVED', 'PENDING_APPROVAL'].includes(String(status).toUpperCase())) {
    const error = new Error('A quotation cannot be created as approved. Record it as Received and send it for Admin approval.');
    error.statusCode = 400;
    error.status = 400;
    throw error;
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const quoteNumber = await generateQuoteNumber();

    const gstPercentage = payload.gst_percentage !== undefined && payload.gst_percentage !== null && payload.gst_percentage !== '' 
      ? parseFloat(payload.gst_percentage) 
      : (payload.gstPercentage !== undefined && payload.gstPercentage !== null && payload.gstPercentage !== '' 
          ? parseFloat(payload.gstPercentage) 
          : 18);

    const [result] = await connection.execute(
      `INSERT INTO quotations (quote_number, base_quote_number, version, vendor_id, sales_order_id, mr_id, rfq_id, rfq_group_id, status, valid_until, notes, host_company_id, gst_percentage)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ,
      [quoteNumber, quoteNumber, 1, vendorId, salesOrderId || null, mrId || null, rfq_id || null, rfq_group_id || null, status, validUntil || null, notes || null, hostCompanyIdVal, gstPercentage]
    );

    const quotationId = result.insertId;

    // Update RFQ status if rfq_id is provided, but only if it's not already SENT and status is not DRAFT
    if (rfq_id && status !== 'DRAFT') {
      await connection.execute(
        'UPDATE procurement_rfqs SET status = ? WHERE id = ? AND status != ?',
        ['SENT', rfq_id, 'SENT']
      );
    }

    // Update Sales Order status and quotation_id if salesOrderId is provided
    if (salesOrderId) {
      await connection.execute(
        "UPDATE sales_orders SET status = 'QUOTATION_SENT', quotation_id = ?, updated_at = NOW() WHERE id = ?",
        [quotationId, salesOrderId]
      );
    }

    // Update Material Request status to PROCESSING if mrId is provided, but only if it's not already PROCESSING
    if (mrId) {
      await connection.execute(
        'UPDATE material_requests SET status = ? WHERE id = ? AND status != ?',
        ['PROCESSING', mrId, 'PROCESSING']
      );
    }

    let totalAmount = 0;
    let totalTaxAmount = 0;

    if (Array.isArray(items) && items.length > 0) {
      for (const item of items) {
        const plannedQty = (item.planned_qty !== undefined && item.planned_qty !== null && item.planned_qty !== '') ? parseFloat(item.planned_qty) : null;
        const designQty = (plannedQty !== null && !isNaN(plannedQty)) ? plannedQty : (parseFloat(item.design_qty) || parseFloat(item.quantity) || 0);
        const qty = parseFloat(item.quantity) || designQty || 0;
        const rate = parseFloat(item.unit_rate) || 0;
        // If Laser Cutting selected: Amount = Design Qty × Rate (₹/Nos)
        // If no Laser Cutting:       Amount = Required Weight × Rate (₹/Kg)
        const lcRawA = String(item.laser_cutting || '').trim().toUpperCase();
        const hasLaserCuttingA = lcRawA && !['SELECT', 'NONE', 'NULL', 'UNDEFINED', ''].includes(lcRawA);
        const amountBaseA = hasLaserCuttingA ? designQty : qty;
        const amount = Number((amountBaseA * rate).toFixed(2));

        const cgstPercent = Number((gstPercentage / 2).toFixed(2));
        const sgstPercent = Number((gstPercentage / 2).toFixed(2));
        const cgstAmount = Number(((amount * cgstPercent) / 100).toFixed(2));
        const sgstAmount = Number(((amount * sgstPercent) / 100).toFixed(2));
        const totalItemAmount = Number((amount + cgstAmount + sgstAmount).toFixed(2));

        totalAmount = Number((totalAmount + amount).toFixed(2));
        totalTaxAmount = Number((totalTaxAmount + cgstAmount + sgstAmount).toFixed(2));

        const correctedItemCode = await getCorrectItemCode(item, connection);

        await connection.execute(
          `INSERT INTO quotation_items (
            quotation_id, item_code, description, material_name, material_type, drawing_no, 
            quantity, design_qty, planned_qty, unit, unit_rate, amount, 
            cgst_percent, cgst_amount, sgst_percent, sgst_amount, total_amount,
            length, width, thickness, diameter, outer_diameter, density, weight_per_unit, shape_type, laser_cutting, item_note
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ,
          [
            quotationId,
            correctedItemCode,
            item.description || null,
            item.material_name || null,
            item.material_type || null,
            item.drawing_no || correctedItemCode,
            qty,
            designQty,
            (item.planned_qty !== undefined && item.planned_qty !== null && item.planned_qty !== '') ? parseFloat(item.planned_qty) : null,
            item.uom || item.unit || 'NOS',
            rate,
            amount,
            cgstPercent,
            cgstAmount,
            sgstPercent,
            sgstAmount,
            totalItemAmount,
            parseFloat(item.length || (item.dimensions && item.dimensions.length)) || 0,
            parseFloat(item.width || (item.dimensions && item.dimensions.width)) || 0,
            parseFloat(item.thickness || (item.dimensions && item.dimensions.thickness)) || 0,
            parseFloat(item.diameter || (item.dimensions && item.dimensions.diameter)) || 0,
            parseFloat(item.outer_diameter || (item.dimensions && item.dimensions.outer_diameter)) || 0,
            parseFloat(item.density || (item.dimensions && item.dimensions.density)) || 0,
            parseFloat(item.weight_per_unit || (item.dimensions && item.dimensions.weight_per_unit)) || 0,
            item.shape_type || item.shape_name || item.shape || null,
            item.laser_cutting || null,
            cleanItemNote(item.item_note)
          ]
        );
      }
    }

    const grandTotal = Number((totalAmount + totalTaxAmount).toFixed(2));

    await connection.execute(
      'UPDATE quotations SET total_amount = ?, tax_amount = ?, grand_total = ?, gst_percentage = ? WHERE id = ?',
      [totalAmount, totalTaxAmount, grandTotal, gstPercentage, quotationId]
    );

    // If status is RECEIVED, check for single vendor auto-approval
    if (status === 'RECEIVED') {
      await handleAutoApproval(quotationId, connection);
    }

    await connection.commit();
    return { id: quotationId, quote_number: quoteNumber };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const getQuotations = async (filters = {}) => {
  const { status, vendorId, latestOnly = true, baseQuoteNumber, search } = filters;

  let query = `
    SELECT q.*, v.vendor_name, so.so_number,
           COALESCE((SELECT am_a.admin_name FROM admin_master am_a WHERE am_a.id = q.approved_admin_id), (SELECT u_appr.username FROM users u_appr WHERE u_appr.id = q.approved_by)) AS approved_by_name,
           lpo.po_number AS linked_po_number, lpo.id AS linked_po_id,
           COALESCE(
             (
               SELECT COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code)
               FROM production_plan_items ppi_dr
               LEFT JOIN sales_order_items soi ON ppi_dr.sales_order_item_id = soi.id
               LEFT JOIN order_items oi ON ppi_dr.sales_order_item_id = oi.id AND ppi_dr.sales_order_id = oi.order_id
               WHERE ppi_dr.plan_id = pp.id
               LIMIT 1
             ),
             pp.bom_no,
             (
               SELECT soi.drawing_no 
               FROM sales_order_items soi 
               WHERE soi.sales_order_id = q.sales_order_id 
               LIMIT 1
             )
           ) as drawing_no,
           COALESCE(
             ppi.description,
             (
               SELECT soi.description 
               FROM sales_order_items soi 
               WHERE soi.sales_order_id = q.sales_order_id 
               LIMIT 1
             )
           ) as finished_good,
           COALESCE(
             q.project_name,
             so.project_name, 
             (
               SELECT so2.project_name 
               FROM production_plans pp
               LEFT JOIN (
                 SELECT plan_id, sales_order_item_id FROM production_plan_items
                 WHERE id IN (SELECT MIN(id) FROM production_plan_items GROUP BY plan_id)
               ) ppi ON pp.id = ppi.plan_id
               LEFT JOIN sales_order_items soi ON ppi.sales_order_item_id = soi.id
               LEFT JOIN sales_orders so2 ON (
                 (soi.id IS NOT NULL AND soi.sales_order_id = so2.id) OR
                 (soi.id IS NULL AND pp.sales_order_id = so2.id)
               )
               WHERE pp.id = mr.plan_id
             ),
             (
               SELECT o.project_name 
               FROM production_plans pp
               JOIN orders o ON pp.sales_order_id = o.id AND o.source_type = 'DIRECT'
               WHERE pp.id = mr.plan_id
             ),
             (SELECT so3.project_name FROM sales_orders so3 WHERE mr.notes LIKE CONCAT('%', so3.project_name, '%') LIMIT 1),
             mr.purpose, 
             'General Procurement'
           ) as project_name,
           COALESCE(
              q.client_name,
              c_ord.company_name,
              c_so.company_name,
              c.company_name,
              'Internal'
            ) as company_name,
           COALESCE(
              q.client_name,
              c_ord.company_name,
              c_so.company_name,
              c.company_name,
              'Internal'
            ) as client_name,
           mr.mr_number, mr.plan_id AS mr_plan_id, r.rfq_number
    FROM quotations q
    LEFT JOIN vendors v ON v.id = q.vendor_id
    LEFT JOIN sales_orders so ON so.id = q.sales_order_id
    LEFT JOIN companies c ON c.id = so.company_id
    LEFT JOIN material_requests mr ON mr.id = q.mr_id
    LEFT JOIN procurement_rfqs r ON r.id = q.rfq_id
    LEFT JOIN production_plans pp ON mr.plan_id = pp.id
    LEFT JOIN orders o ON pp.sales_order_id = o.id
    LEFT JOIN companies c_ord ON o.client_id = c_ord.id
    LEFT JOIN sales_orders so_pp ON pp.sales_order_id = so_pp.id
    LEFT JOIN companies c_so ON so_pp.company_id = c_so.id
    LEFT JOIN (
      SELECT plan_id, description FROM production_plan_items
      WHERE id IN (SELECT MIN(id) FROM production_plan_items GROUP BY plan_id)
    ) ppi ON pp.id = ppi.plan_id
    -- Own PO of this quotation or of another version of it (same rule as createPurchaseOrder); PO of the MR only if raised without a quotation
    LEFT JOIN purchase_orders lpo ON lpo.id = COALESCE(
      (SELECT MAX(po_l.id) FROM purchase_orders po_l WHERE po_l.quotation_id = q.id),
      (SELECT MAX(po_v.id) FROM quotations q_v JOIN purchase_orders po_v ON po_v.quotation_id = q_v.id WHERE q_v.base_quote_number = q.base_quote_number),
      (SELECT po_m.id FROM purchase_orders po_m WHERE po_m.id = mr.linked_po_id AND po_m.quotation_id IS NULL)
    )
    WHERE 1=1
  `;
  const params = [];

  if (status) {
    query += ' AND q.status = ?';
    params.push(status);
  } else if (latestOnly) {
    query += " AND q.status != 'SUPERSEDED'";
  }

  if (vendorId) {
    query += ' AND q.vendor_id = ?';
    params.push(vendorId);
  }

  if (baseQuoteNumber) {
    query += ' AND q.base_quote_number = ?';
    params.push(baseQuoteNumber);
  }

  if (search) {
    const searchLike = `%${search}%`;
    query += ` AND (
      q.quote_number LIKE ? 
      OR v.vendor_name LIKE ? 
      OR so.project_name LIKE ? 
      OR c.company_name LIKE ? 
      OR mr.mr_number LIKE ? 
      OR EXISTS (
        SELECT 1 FROM quotation_items qi 
        WHERE qi.quotation_id = q.id 
        AND (qi.drawing_no LIKE ? OR qi.description LIKE ?)
      )
    )`;
    params.push(searchLike, searchLike, searchLike, searchLike, searchLike, searchLike, searchLike);
  }

  query += ' ORDER BY q.created_at DESC';

  const [quotations] = await pool.query(query, params);

  if (quotations.length === 0) return [];

  const quotationIds = quotations.map(q => q.id);
  const [items] = await pool.query(
    `SELECT qi.*, 
            COALESCE(qi.shape_type, mri.shape_type) as shape_type,
            COALESCE(qi.shape_type, mri.shape_type) as shape_name,
            CASE WHEN (COALESCE(qi.length,0) + COALESCE(qi.width,0) + COALESCE(qi.thickness,0) + COALESCE(qi.diameter,0) + COALESCE(qi.outer_diameter,0)) > 0 THEN COALESCE(qi.length, 0)
                 WHEN (COALESCE(mri.length,0) + COALESCE(mri.width,0) + COALESCE(mri.thickness,0) + COALESCE(mri.diameter,0) + COALESCE(mri.outer_diameter,0)) > 0 THEN COALESCE(mri.length, 0)
                 ELSE COALESCE(sb.length, 0) END as length,
            CASE WHEN (COALESCE(qi.length,0) + COALESCE(qi.width,0) + COALESCE(qi.thickness,0) + COALESCE(qi.diameter,0) + COALESCE(qi.outer_diameter,0)) > 0 THEN COALESCE(qi.width, 0)
                 WHEN (COALESCE(mri.length,0) + COALESCE(mri.width,0) + COALESCE(mri.thickness,0) + COALESCE(mri.diameter,0) + COALESCE(mri.outer_diameter,0)) > 0 THEN COALESCE(mri.width, 0)
                 ELSE COALESCE(sb.width, 0) END as width,
            CASE WHEN (COALESCE(qi.length,0) + COALESCE(qi.width,0) + COALESCE(qi.thickness,0) + COALESCE(qi.diameter,0) + COALESCE(qi.outer_diameter,0)) > 0 THEN COALESCE(qi.thickness, 0)
                 WHEN (COALESCE(mri.length,0) + COALESCE(mri.width,0) + COALESCE(mri.thickness,0) + COALESCE(mri.diameter,0) + COALESCE(mri.outer_diameter,0)) > 0 THEN COALESCE(mri.thickness, 0)
                 ELSE COALESCE(sb.thickness, 0) END as thickness,
            CASE WHEN (COALESCE(qi.length,0) + COALESCE(qi.width,0) + COALESCE(qi.thickness,0) + COALESCE(qi.diameter,0) + COALESCE(qi.outer_diameter,0)) > 0 THEN COALESCE(qi.diameter, 0)
                 WHEN (COALESCE(mri.length,0) + COALESCE(mri.width,0) + COALESCE(mri.thickness,0) + COALESCE(mri.diameter,0) + COALESCE(mri.outer_diameter,0)) > 0 THEN COALESCE(mri.diameter, 0)
                 ELSE COALESCE(sb.diameter, 0) END as diameter,
            CASE WHEN (COALESCE(qi.length,0) + COALESCE(qi.width,0) + COALESCE(qi.thickness,0) + COALESCE(qi.diameter,0) + COALESCE(qi.outer_diameter,0)) > 0 THEN COALESCE(qi.outer_diameter, 0)
                 WHEN (COALESCE(mri.length,0) + COALESCE(mri.width,0) + COALESCE(mri.thickness,0) + COALESCE(mri.diameter,0) + COALESCE(mri.outer_diameter,0)) > 0 THEN COALESCE(mri.outer_diameter, 0)
                 ELSE COALESCE(sb.outer_diameter, 0) END as outer_diameter,
            COALESCE(NULLIF(qi.density, 0), mri.density, sb.density, 0) as density,
            COALESCE(NULLIF(qi.weight_per_unit, 0), mri.weight_per_unit, sb.weight_per_unit, 0) as weight_per_unit
     FROM quotation_items qi
     LEFT JOIN quotations q ON qi.quotation_id = q.id
     LEFT JOIN material_request_items mri ON mri.id = (
       -- one MR line per quotation line: closest dimension match, so repeated item codes never duplicate rows
       SELECT m2.id
       FROM material_request_items m2
       WHERE m2.mr_id = q.mr_id AND m2.item_code = qi.item_code AND ABS(qi.quantity - m2.quantity) < 0.01
       ORDER BY (ABS(COALESCE(qi.length,0) - COALESCE(m2.length,0)) + ABS(COALESCE(qi.width,0) - COALESCE(m2.width,0)) + ABS(COALESCE(qi.thickness,0) - COALESCE(m2.thickness,0)) + ABS(COALESCE(qi.diameter,0) - COALESCE(m2.diameter,0)) + ABS(COALESCE(qi.outer_diameter,0) - COALESCE(m2.outer_diameter,0))) ASC, m2.id ASC
       LIMIT 1
     )
     LEFT JOIN (
       -- stock dimensions are used only when the item code has exactly one distinct dimension set
       SELECT item_code,
              MAX(length) as length, MAX(width) as width, MAX(thickness) as thickness,
              MAX(diameter) as diameter, MAX(outer_diameter) as outer_diameter,
              MAX(density) as density, MAX(weight_per_unit) as weight_per_unit
       FROM stock_balance
       WHERE (COALESCE(length,0) + COALESCE(width,0) + COALESCE(thickness,0) + COALESCE(diameter,0) + COALESCE(outer_diameter,0)) > 0
       GROUP BY item_code
       HAVING COUNT(DISTINCT CONCAT_WS('|', COALESCE(length,0), COALESCE(width,0), COALESCE(thickness,0), COALESCE(diameter,0), COALESCE(outer_diameter,0))) = 1
     ) sb ON qi.item_code = sb.item_code
     WHERE qi.quotation_id IN (?)`,
    [quotationIds]
  );

  // Sales Order no. (e.g. ORD01-12-2026-003) as shown on the Material Request: MR -> production plan -> order
  const { resolvePlanOrder } = require('./companyChangeService');
  const orderNoByPlan = new Map();
  // Resolved in parallel (one lookup per distinct plan) so the list does not load plan-by-plan
  await Promise.all([...new Set(quotations.map(q => q.mr_plan_id).filter(Boolean))].map(async (planId) => {
    try {
      const link = await resolvePlanOrder(planId);
      orderNoByPlan.set(planId, link ? { order_no: link.order_no || null, customer_po_number: link.customer_po_number || null } : null);
    } catch (e) {
      orderNoByPlan.set(planId, null);
    }
  }));

  return quotations.map(q => {
    const parentDrawingNo = q.drawing_no;
    const isParentDwgPattern = parentDrawingNo ? /^(RM-|OTH-|SFG-|FG-|GEN-|CAT-)/i.test(parentDrawingNo) : false;

    const quoteItems = items.filter(i => i.quotation_id === q.id).map(item => {
      if (!q.is_merged && parentDrawingNo && !isParentDwgPattern) {
        return { ...item, drawing_no: parentDrawingNo };
      }
      return item;
    });

    const orderLink = q.mr_plan_id ? orderNoByPlan.get(q.mr_plan_id) : null;
    return {
      ...q,
      sales_order_no: orderLink ? orderLink.order_no : null,
      customer_po_number: orderLink ? orderLink.customer_po_number : null,
      items: quoteItems
    };
  });
};

const getQuotationById = async (quotationId) => {
  const [rows] = await pool.query(
    `SELECT q.*, mr.mr_number, so.so_number,
            COALESCE(
              (
                SELECT COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code)
                FROM production_plan_items ppi_dr
                LEFT JOIN sales_order_items soi ON ppi_dr.sales_order_item_id = soi.id
                LEFT JOIN order_items oi ON ppi_dr.sales_order_item_id = oi.id AND ppi_dr.sales_order_id = oi.order_id
                WHERE ppi_dr.plan_id = pp.id
                LIMIT 1
              ),
              pp.bom_no,
              (
                SELECT soi.drawing_no 
                FROM sales_order_items soi 
                WHERE soi.sales_order_id = q.sales_order_id 
                LIMIT 1
              )
            ) as drawing_no,
            COALESCE(
              ppi.description,
              (
                SELECT soi.description 
                FROM sales_order_items soi 
                WHERE soi.sales_order_id = q.sales_order_id 
                LIMIT 1
              )
            ) as finished_good,
            COALESCE(
              q.project_name,
              so.project_name, 
              (SELECT so2.project_name FROM sales_orders so2 JOIN production_plans pp ON so2.id = pp.sales_order_id WHERE pp.id = mr.plan_id),
              (SELECT so3.project_name FROM sales_orders so3 WHERE mr.notes LIKE CONCAT('%', so3.project_name, '%') LIMIT 1),
              mr.purpose, 
              'General Procurement'
            ) as project_name, 
            COALESCE(
              q.client_name,
              c_ord.company_name,
              c_so.company_name,
              c.company_name,
              'Internal'
            ) as company_name,
            COALESCE(
              q.client_name,
              c_ord.company_name,
              c_so.company_name,
              c.company_name,
              'Internal'
            ) as client_name,
            r.rfq_number
     FROM quotations q 
     LEFT JOIN material_requests mr ON mr.id = q.mr_id
     LEFT JOIN sales_orders so ON so.id = q.sales_order_id
     LEFT JOIN companies c ON c.id = so.company_id
     LEFT JOIN procurement_rfqs r ON r.id = q.rfq_id
     LEFT JOIN production_plans pp ON mr.plan_id = pp.id
     LEFT JOIN orders o ON pp.sales_order_id = o.id
     LEFT JOIN companies c_ord ON o.client_id = c_ord.id
     LEFT JOIN sales_orders so_pp ON pp.sales_order_id = so_pp.id
     LEFT JOIN companies c_so ON so_pp.company_id = c_so.id
     LEFT JOIN (
       SELECT plan_id, description FROM production_plan_items
       WHERE id IN (SELECT MIN(id) FROM production_plan_items GROUP BY plan_id)
     ) ppi ON pp.id = ppi.plan_id
     WHERE q.id = ?`,
    [quotationId]
  );

  if (!rows.length) {
    const error = new Error('Quotation not found');
    error.statusCode = 404;
    throw error;
  }

  const [items] = await pool.query(
    `SELECT qi.*, 
            COALESCE(
              CASE WHEN q.is_merged = 1 THEN qi.drawing_no END,
              -- 1. Try production_plan_materials
              (
                SELECT ppm.bom_ref 
                FROM production_plan_materials ppm
                JOIN material_requests mr ON mr.plan_id = ppm.plan_id
                WHERE mr.id = q.mr_id
                  AND (ppm.material_name = qi.material_name OR ppm.item_code = qi.item_code)
                  AND ppm.bom_ref NOT LIKE 'MANUAL%'
                LIMIT 1
              ),
              -- 2. Try sales_order_item_materials
              (
                SELECT som.drawing_no
                FROM sales_order_item_materials som
                JOIN sales_order_items soi ON soi.id = som.sales_order_item_id
                WHERE soi.sales_order_id = q.sales_order_id
                  AND (som.material_name = qi.material_name OR som.item_code = qi.item_code)
                LIMIT 1
              ),
              NULLIF(qi.drawing_no, ''),
              qi.item_code
            ) AS drawing_no,
            (
              SELECT cd.description 
              FROM customer_drawings cd 
              WHERE cd.drawing_no = COALESCE(
                qi.drawing_no,
                (
                  SELECT ppm.bom_ref 
                  FROM production_plan_materials ppm
                  JOIN material_requests mr ON mr.plan_id = ppm.plan_id
                  WHERE mr.id = q.mr_id
                    AND (ppm.material_name = qi.material_name OR ppm.item_code = qi.item_code)
                  LIMIT 1
                ),
                (
                  SELECT som.drawing_no 
                  FROM sales_order_item_materials som
                  JOIN sales_order_items soi ON soi.id = som.sales_order_item_id
                  WHERE soi.sales_order_id = q.sales_order_id
                    AND (som.material_name = qi.material_name OR som.item_code = qi.item_code)
                  LIMIT 1
                )
              )
              LIMIT 1
            ) AS drawing_name,
            -- dimensions come from one source only: quotation item, else material request item, else single-variant stock
            CASE WHEN (COALESCE(qi.length,0) + COALESCE(qi.width,0) + COALESCE(qi.thickness,0) + COALESCE(qi.diameter,0) + COALESCE(qi.outer_diameter,0)) > 0 THEN COALESCE(qi.length, 0)
                 WHEN (COALESCE(mri.length,0) + COALESCE(mri.width,0) + COALESCE(mri.thickness,0) + COALESCE(mri.diameter,0) + COALESCE(mri.outer_diameter,0)) > 0 THEN COALESCE(mri.length, 0)
                 ELSE COALESCE(sb.length, 0) END as length,
            CASE WHEN (COALESCE(qi.length,0) + COALESCE(qi.width,0) + COALESCE(qi.thickness,0) + COALESCE(qi.diameter,0) + COALESCE(qi.outer_diameter,0)) > 0 THEN COALESCE(qi.width, 0)
                 WHEN (COALESCE(mri.length,0) + COALESCE(mri.width,0) + COALESCE(mri.thickness,0) + COALESCE(mri.diameter,0) + COALESCE(mri.outer_diameter,0)) > 0 THEN COALESCE(mri.width, 0)
                 ELSE COALESCE(sb.width, 0) END as width,
            CASE WHEN (COALESCE(qi.length,0) + COALESCE(qi.width,0) + COALESCE(qi.thickness,0) + COALESCE(qi.diameter,0) + COALESCE(qi.outer_diameter,0)) > 0 THEN COALESCE(qi.thickness, 0)
                 WHEN (COALESCE(mri.length,0) + COALESCE(mri.width,0) + COALESCE(mri.thickness,0) + COALESCE(mri.diameter,0) + COALESCE(mri.outer_diameter,0)) > 0 THEN COALESCE(mri.thickness, 0)
                 ELSE COALESCE(sb.thickness, 0) END as thickness,
            CASE WHEN (COALESCE(qi.length,0) + COALESCE(qi.width,0) + COALESCE(qi.thickness,0) + COALESCE(qi.diameter,0) + COALESCE(qi.outer_diameter,0)) > 0 THEN COALESCE(qi.diameter, 0)
                 WHEN (COALESCE(mri.length,0) + COALESCE(mri.width,0) + COALESCE(mri.thickness,0) + COALESCE(mri.diameter,0) + COALESCE(mri.outer_diameter,0)) > 0 THEN COALESCE(mri.diameter, 0)
                 ELSE COALESCE(sb.diameter, 0) END as diameter,
            CASE WHEN (COALESCE(qi.length,0) + COALESCE(qi.width,0) + COALESCE(qi.thickness,0) + COALESCE(qi.diameter,0) + COALESCE(qi.outer_diameter,0)) > 0 THEN COALESCE(qi.outer_diameter, 0)
                 WHEN (COALESCE(mri.length,0) + COALESCE(mri.width,0) + COALESCE(mri.thickness,0) + COALESCE(mri.diameter,0) + COALESCE(mri.outer_diameter,0)) > 0 THEN COALESCE(mri.outer_diameter, 0)
                 ELSE COALESCE(sb.outer_diameter, 0) END as outer_diameter,
            COALESCE(NULLIF(qi.density, 0), mri.density, sb.density, 0) as density,
            COALESCE(NULLIF(qi.weight_per_unit, 0), mri.weight_per_unit, sb.weight_per_unit, 0) as weight_per_unit,
            COALESCE(
              qi.shape_type,
              shape_lookup.shape_name,
              (SELECT MAX(s2.name) FROM stock_balance sb2 JOIN shapes s2 ON s2.id = sb2.shape_id
                WHERE sb2.item_code = qi.item_code
                  AND ABS(COALESCE(sb2.length, 0) - COALESCE(qi.length, 0)) < 0.0001 AND ABS(COALESCE(sb2.width, 0) - COALESCE(qi.width, 0)) < 0.0001
                  AND ABS(COALESCE(sb2.thickness, 0) - COALESCE(qi.thickness, 0)) < 0.0001 AND ABS(COALESCE(sb2.diameter, 0) - COALESCE(qi.diameter, 0)) < 0.0001
                  AND ABS(COALESCE(sb2.outer_diameter, 0) - COALESCE(qi.outer_diameter, 0)) < 0.0001
                HAVING COUNT(DISTINCT sb2.shape_id) = 1)
            ) as shape_name,
            COALESCE(
              qi.shape_type,
              shape_lookup.shape_name,
              (SELECT MAX(s2.name) FROM stock_balance sb2 JOIN shapes s2 ON s2.id = sb2.shape_id
                WHERE sb2.item_code = qi.item_code
                  AND ABS(COALESCE(sb2.length, 0) - COALESCE(qi.length, 0)) < 0.0001 AND ABS(COALESCE(sb2.width, 0) - COALESCE(qi.width, 0)) < 0.0001
                  AND ABS(COALESCE(sb2.thickness, 0) - COALESCE(qi.thickness, 0)) < 0.0001 AND ABS(COALESCE(sb2.diameter, 0) - COALESCE(qi.diameter, 0)) < 0.0001
                  AND ABS(COALESCE(sb2.outer_diameter, 0) - COALESCE(qi.outer_diameter, 0)) < 0.0001
                HAVING COUNT(DISTINCT sb2.shape_id) = 1)
            ) as shape_type
     FROM quotation_items qi
     LEFT JOIN quotations q ON qi.quotation_id = q.id
     LEFT JOIN material_request_items mri ON mri.id = (
       -- one MR line per quotation line: closest dimension match, so repeated item codes never duplicate rows
       SELECT m2.id
       FROM material_request_items m2
       WHERE m2.mr_id = q.mr_id AND m2.item_code = qi.item_code AND ABS(qi.quantity - m2.quantity) < 0.01
       ORDER BY (ABS(COALESCE(qi.length,0) - COALESCE(m2.length,0)) + ABS(COALESCE(qi.width,0) - COALESCE(m2.width,0)) + ABS(COALESCE(qi.thickness,0) - COALESCE(m2.thickness,0)) + ABS(COALESCE(qi.diameter,0) - COALESCE(m2.diameter,0)) + ABS(COALESCE(qi.outer_diameter,0) - COALESCE(m2.outer_diameter,0))) ASC, m2.id ASC
       LIMIT 1
     )
     LEFT JOIN (
       -- stock dimensions/shape are used only when the item code has exactly one distinct dimension set
       SELECT item_code,
              MAX(length) as length, MAX(width) as width, MAX(thickness) as thickness,
              MAX(diameter) as diameter, MAX(outer_diameter) as outer_diameter,
              MAX(density) as density, MAX(weight_per_unit) as weight_per_unit,
              MAX(shape_id) as shape_id
       FROM stock_balance
       WHERE (COALESCE(length,0) + COALESCE(width,0) + COALESCE(thickness,0) + COALESCE(diameter,0) + COALESCE(outer_diameter,0)) > 0
       GROUP BY item_code
       HAVING COUNT(DISTINCT CONCAT_WS('|', COALESCE(length,0), COALESCE(width,0), COALESCE(thickness,0), COALESCE(diameter,0), COALESCE(outer_diameter,0))) = 1
     ) sb ON qi.item_code = sb.item_code
     LEFT JOIN (
         SELECT som.material_name, som.length, som.width, som.thickness, som.diameter, som.outer_diameter,
                MAX(s.name) as shape_name
         FROM sales_order_item_materials som
         LEFT JOIN shapes s ON som.shape_id = s.id
         WHERE s.id IS NOT NULL
         GROUP BY som.material_name, som.length, som.width, som.thickness, som.diameter, som.outer_diameter
     ) shape_lookup ON (
         LOWER(TRIM(REPLACE(qi.material_name, '\t', ''))) = LOWER(TRIM(REPLACE(shape_lookup.material_name, '\t', '')))
         AND ABS(COALESCE(qi.length, 0) - COALESCE(shape_lookup.length, 0)) < 0.0001
         AND ABS(COALESCE(qi.width, 0) - COALESCE(shape_lookup.width, 0)) < 0.0001
         AND ABS(COALESCE(qi.thickness, 0) - COALESCE(shape_lookup.thickness, 0)) < 0.0001
         AND ABS(COALESCE(qi.diameter, 0) - COALESCE(shape_lookup.diameter, 0)) < 0.0001
         AND ABS(COALESCE(qi.outer_diameter, 0) - COALESCE(shape_lookup.outer_diameter, 0)) < 0.0001
     )
     WHERE qi.quotation_id = ?`,
    [quotationId]
  );

  const quote = rows[0];
  if (!quote?.is_merged && quote && quote.drawing_no) {
    const parentDrawingNo = quote.drawing_no;
    const isParentDwgPattern = /^(RM-|OTH-|SFG-|FG-|GEN-|CAT-)/i.test(parentDrawingNo);
    if (!isParentDwgPattern) {
      items.forEach(item => {
        const itemNeedsDrawing = !item.drawing_no || /^(RM-|OTH-|SFG-|FG-|GEN-|CAT-|MANUAL)/i.test(item.drawing_no);
        if (itemNeedsDrawing) {
          item.drawing_no = parentDrawingNo;
        }
      });
    }
  }

  return { ...quote, items };
};

const handleAutoApproval = async (quotationId, connection) => {
  // Auto approval for single vendor quotations is disabled.
  return false;

  const [q] = await connection.query(
    'SELECT rfq_group_id, rfq_id, sales_order_id, mr_id, base_quote_number FROM quotations WHERE id = ?',
    [quotationId]
  );

  if (q.length > 0) {
    const { rfq_group_id, rfq_id, sales_order_id, mr_id, base_quote_number } = q[0];
    let whereClause = '';
    let params = [];

    if (rfq_group_id) {
      whereClause = 'rfq_group_id = ?';
      params = [rfq_group_id];
    } else if (rfq_id) {
      whereClause = 'rfq_id = ?';
      params = [rfq_id];
    } else {
      whereClause = 'sales_order_id <=> ? AND mr_id <=> ?';
      params = [sales_order_id, mr_id];
    }

    const [countRows] = await connection.query(
      `SELECT COUNT(DISTINCT vendor_id) as count FROM quotations WHERE ${whereClause} AND status != 'SUPERSEDED'`,
      params
    );

    if (countRows[0].count === 1) {
      console.log(`[AutoApprove] Single vendor detected for quotation ${quotationId}. Setting status to REVIEWED.`);

      await connection.execute(
        'UPDATE quotations SET status = ? WHERE id = ?',
        ['REVIEWED', quotationId]
      );

      // Check if PO already exists for this quotation or its base versions to avoid duplicates
      const [existingPO] = await connection.query(
        `SELECT po.id FROM purchase_orders po
         JOIN quotations q ON po.quotation_id = q.id
         WHERE q.id = ? OR q.base_quote_number = ?`,
        [quotationId, base_quote_number]
      );

      if (existingPO.length === 0) {
        await purchaseOrderService.createPurchaseOrder({
          quotationId: quotationId
        }, connection);
      } else {
        // If PO exists, we might want to update it with the new quotation_id to link it to the latest version
        await connection.execute(
          'UPDATE purchase_orders SET quotation_id = ? WHERE id = ?',
          [quotationId, existingPO[0].id]
        );
      }
      return true;
    }
  }
  return false;
};

const updateQuotationStatus = async (quotationId, status) => {
  const validStatuses = ['DRAFT', 'SENT', 'EMAIL_RECEIVED', 'RECEIVED', 'REVIEWED', 'CLOSED', 'PENDING', 'SUPERSEDED', 'REJECTED'];
  if (!validStatuses.includes(status)) {
    const error = new Error('Invalid status');
    error.statusCode = 400;
    throw error;
  }

  // Approval goes only through Admin approval (quotationApprovalService.approveQuotation),
  // which also generates the approval reference code. It never creates a Purchase Order.
  if (status === 'REVIEWED') {
    const error = new Error('Quotations can be approved only through Admin approval. Use "Send for Approval".');
    error.statusCode = 403;
    error.status = 403;
    throw error;
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [currentRows] = await connection.query('SELECT status FROM quotations WHERE id = ? FOR UPDATE', [quotationId]);
    if (currentRows.length === 0) {
      const error = new Error('Quotation not found');
      error.statusCode = 404;
      throw error;
    }
    if (currentRows[0].status === 'PENDING_APPROVAL') {
      const error = new Error('Quotation is pending Admin approval and cannot be changed until it is approved or rejected.');
      error.statusCode = 400;
      error.status = 400;
      throw error;
    }

    await connection.execute(
      'UPDATE quotations SET status = ? WHERE id = ?',
      [status, quotationId]
    );

    // Auto-rejection of other quotations is disabled to allow many-to-many / individual item selection without rejecting competing quotes.

    // If status is RECEIVED, check for auto-approval (disabled; handleAutoApproval returns false)
    if (status === 'RECEIVED') {
      await handleAutoApproval(quotationId, connection);
    }

    await connection.commit();

    // Get final status (might have changed to REVIEWED via auto-approval)
    const [finalRow] = await connection.query('SELECT status FROM quotations WHERE id = ?', [quotationId]);
    return finalRow[0].status;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const updateQuotation = async (quotationId, payload) => {
  const { vendorId, vendor_id, validUntil, notes, items, received_pdf_path, status, hostCompanyId, host_company_id } = payload;

  const hostCompanyIdVal = hostCompanyId || host_company_id;
  const vendorIdVal = vendorId || vendor_id;

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // 1. Get the current quotation to find base_quote_number and current version
    const [current] = await connection.query(
      'SELECT * FROM quotations WHERE id = ?',
      [quotationId]
    );

    if (current.length === 0) {
      throw new Error('Quotation not found');
    }

    const oldQuote = current[0];

    // A quotation under Admin review cannot be edited
    if (oldQuote.status === 'PENDING_APPROVAL') {
      const error = new Error('Quotation is pending Admin approval and cannot be edited until it is approved or rejected.');
      error.statusCode = 400;
      error.status = 400;
      throw error;
    }

    // Approval cannot be set or carried over by editing: an edited approved quotation becomes a new
    // RECEIVED version that must be sent for Admin approval again.
    const requestedStatus = status !== undefined ? status : (oldQuote.status || 'RECEIVED');
    const newVersionStatus = ['REVIEWED', 'APPROVED', 'PENDING_APPROVAL'].includes(String(requestedStatus).toUpperCase())
      ? 'RECEIVED'
      : requestedStatus;

    const newVersion = (oldQuote.version || 1) + 1;
    const baseQuoteNumber = oldQuote.base_quote_number || oldQuote.quote_number;

    // New quote number reflects version
    const newQuoteNumber = `${baseQuoteNumber}-V${newVersion}`;

    const gstPercentage = payload.gst_percentage !== undefined && payload.gst_percentage !== null && payload.gst_percentage !== '' 
      ? parseFloat(payload.gst_percentage) 
      : (payload.gstPercentage !== undefined && payload.gstPercentage !== null && payload.gstPercentage !== '' 
          ? parseFloat(payload.gstPercentage) 
          : (oldQuote.gst_percentage !== undefined && oldQuote.gst_percentage !== null ? parseFloat(oldQuote.gst_percentage) : 18));

    // 2. Insert new version of quotation
    const [result] = await connection.execute(
      `INSERT INTO quotations (
        quote_number, base_quote_number, version, vendor_id, sales_order_id, 
        mr_id, rfq_id, rfq_group_id, status, valid_until, notes, received_pdf_path, host_company_id, gst_percentage
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newQuoteNumber,
        baseQuoteNumber,
        newVersion,
        vendorIdVal !== undefined ? (vendorIdVal === '' ? null : parseInt(vendorIdVal)) : oldQuote.vendor_id,
        oldQuote.sales_order_id,
        oldQuote.mr_id,
        oldQuote.rfq_id,
        oldQuote.rfq_group_id,
        newVersionStatus,
        validUntil !== undefined ? (validUntil === '' ? null : validUntil) : oldQuote.valid_until,
        notes !== undefined ? notes : oldQuote.notes,
        received_pdf_path !== undefined ? received_pdf_path : oldQuote.received_pdf_path,
        hostCompanyIdVal !== undefined ? (hostCompanyIdVal === '' ? null : hostCompanyIdVal) : oldQuote.host_company_id,
        gstPercentage
      ]
    );

    const newQuotationId = result.insertId;

    // 3. Handle items
    let finalItems = items;
    if (!finalItems) {
      // If items not provided in payload, copy from old version
      const [oldItems] = await connection.query(
        'SELECT * FROM quotation_items WHERE quotation_id = ?',
        [quotationId]
      );
      finalItems = oldItems;
    }

    let totalAmount = 0;
    let totalTaxAmount = 0;

    if (Array.isArray(finalItems) && finalItems.length > 0) {
      for (const item of finalItems) {
        const plannedQty = (item.planned_qty !== undefined && item.planned_qty !== null && item.planned_qty !== '') ? parseFloat(item.planned_qty) : null;
        const designQty = (plannedQty !== null && !isNaN(plannedQty)) ? plannedQty : (parseFloat(item.design_qty) || parseFloat(item.quantity) || 0);
        const qty = parseFloat(item.quantity) || designQty || 0;
        const rate = parseFloat(item.unit_rate) || 0;
        // If Laser Cutting selected: Amount = Design Qty × Rate (₹/Nos)
        // If no Laser Cutting:       Amount = Required Weight × Rate (₹/Kg)
        const lcRawB = String(item.laser_cutting || '').trim().toUpperCase();
        const hasLaserCuttingB = lcRawB && !['SELECT', 'NONE', 'NULL', 'UNDEFINED', ''].includes(lcRawB);
        const amountBaseB = hasLaserCuttingB ? designQty : qty;
        const amount = Number((amountBaseB * rate).toFixed(2));

        const cgstPercent = Number((gstPercentage / 2).toFixed(2));
        const sgstPercent = Number((gstPercentage / 2).toFixed(2));
        const cgstAmount = Number(((amount * cgstPercent) / 100).toFixed(2));
        const sgstAmount = Number(((amount * sgstPercent) / 100).toFixed(2));
        const totalItemAmount = Number((amount + cgstAmount + sgstAmount).toFixed(2));

        totalAmount = Number((totalAmount + amount).toFixed(2));
        totalTaxAmount = Number((totalTaxAmount + cgstAmount + sgstAmount).toFixed(2));

        const correctedItemCode = await getCorrectItemCode(item, connection);

        await connection.execute(
          `INSERT INTO quotation_items (
            quotation_id, item_code, description, material_name, material_type, 
            drawing_no, quantity, design_qty, planned_qty, unit, unit_rate, 
            amount, cgst_percent, cgst_amount, sgst_percent, sgst_amount, total_amount,
            length, width, thickness, diameter, outer_diameter, density, weight_per_unit, shape_type, laser_cutting, item_note
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            newQuotationId,
            correctedItemCode,
            item.description || null,
            item.material_name || null,
            item.material_type || null,
            item.drawing_no || correctedItemCode,
            qty,
            designQty,
            (item.planned_qty !== undefined && item.planned_qty !== null && item.planned_qty !== '') ? parseFloat(item.planned_qty) : null,
            item.uom || item.unit || 'NOS',
            rate,
            amount,
            cgstPercent,
            cgstAmount,
            sgstPercent,
            sgstAmount,
            totalItemAmount,
            parseFloat(item.length || (item.dimensions && item.dimensions.length)) || 0,
            parseFloat(item.width || (item.dimensions && item.dimensions.width)) || 0,
            parseFloat(item.thickness || (item.dimensions && item.dimensions.thickness)) || 0,
            parseFloat(item.diameter || (item.dimensions && item.dimensions.diameter)) || 0,
            parseFloat(item.outer_diameter || (item.dimensions && item.dimensions.outer_diameter)) || 0,
            parseFloat(item.density || (item.dimensions && item.dimensions.density)) || 0,
            parseFloat(item.weight_per_unit || (item.dimensions && item.dimensions.weight_per_unit)) || 0,
            item.shape_type || item.shape_name || item.shape || null,
            item.laser_cutting || null,
            cleanItemNote(item.item_note)
          ]
        );
      }
    }

    const grandTotal = Number((totalAmount + totalTaxAmount).toFixed(2));

    await connection.execute(
      'UPDATE quotations SET total_amount = ?, tax_amount = ?, grand_total = ?, gst_percentage = ? WHERE id = ?',
      [totalAmount, totalTaxAmount, grandTotal, gstPercentage, newQuotationId]
    );

    // Optional: Mark old version as superseded if it was the previous latest
    await connection.execute(
      "UPDATE quotations SET status = 'SUPERSEDED' WHERE id = ? AND status != 'SUPERSEDED'",
      [quotationId]
    );

    // Check if PO already exists for this quotation and update its quotation_id and vendor_id
    const [existingPO] = await connection.query(
      'SELECT id FROM purchase_orders WHERE quotation_id = ?',
      [quotationId]
    );

    if (existingPO.length > 0) {
      await connection.execute(
        'UPDATE purchase_orders SET quotation_id = ?, vendor_id = ? WHERE id = ?',
        [newQuotationId, vendorIdVal !== undefined ? parseInt(vendorIdVal) : oldQuote.vendor_id, existingPO[0].id]
      );
    }

    // If the new version is RECEIVED, check for single vendor auto-approval (disabled; returns false)
    const currentStatus = newVersionStatus || 'RECEIVED';
    if (currentStatus === 'RECEIVED') {
      await handleAutoApproval(newQuotationId, connection);
    }

    await connection.commit();
    return { id: newQuotationId, quote_number: newQuoteNumber, version: newVersion };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

// Save the size of ONE line of a quotation that is still with the vendor (DRAFT / SENT / EMAIL_RECEIVED / PENDING),
// in place (no new version): sizes, density, weight per piece and quantity; the line amount and the quotation totals
// are recalculated with the same rules as create/update. Received / approved quotations must use Edit (new version).
const updateQuotationItemSize = async (quotationId, itemId, data = {}) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [[quote]] = await connection.query('SELECT id, status, gst_percentage FROM quotations WHERE id = ? FOR UPDATE', [quotationId]);
    if (!quote) { const e = new Error('Quotation not found'); e.statusCode = 404; throw e; }
    if (!['DRAFT', 'SENT', 'EMAIL_RECEIVED', 'PENDING'].includes(String(quote.status || '').toUpperCase())) {
      const e = new Error('Only a quotation that is not yet received can have a line saved directly. Use Edit Quotation instead.');
      e.statusCode = 400; throw e;
    }
    const [[line]] = await connection.query('SELECT * FROM quotation_items WHERE id = ? AND quotation_id = ?', [itemId, quotationId]);
    if (!line) { const e = new Error('Quotation line not found'); e.statusCode = 404; throw e; }

    const num = (v, fb = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : fb; };
    const qty = num(data.quantity ?? data.required_weight, num(line.quantity));
    const rate = num(line.unit_rate);
    const lc = String(line.laser_cutting || '').trim().toUpperCase();
    const hasLaser = lc && !['SELECT', 'NONE', 'NULL', 'UNDEFINED', ''].includes(lc);
    const designQty = num(line.planned_qty, 0) > 0 ? num(line.planned_qty) : num(line.design_qty);
    const amount = Number(((hasLaser ? designQty : qty) * rate).toFixed(2));
    const gst = num(quote.gst_percentage, 18);
    const half = Number((gst / 2).toFixed(2));
    const cg = Number(((amount * half) / 100).toFixed(2));
    const sg = Number(((amount * half) / 100).toFixed(2));

    await connection.execute(
      `UPDATE quotation_items SET length = ?, width = ?, thickness = ?, diameter = ?, outer_diameter = ?,
         density = CASE WHEN ? > 0 THEN ? ELSE density END, weight_per_unit = CASE WHEN ? > 0 THEN ? ELSE weight_per_unit END,
         quantity = ?, amount = ?, cgst_percent = ?, cgst_amount = ?, sgst_percent = ?, sgst_amount = ?, total_amount = ?
       WHERE id = ? AND quotation_id = ?`,
      [num(data.length), num(data.width), num(data.thickness), num(data.diameter), num(data.outer_diameter),
       num(data.density), num(data.density), num(data.weight_per_unit), num(data.weight_per_unit),
       qty, amount, half, cg, half, sg, Number((amount + cg + sg).toFixed(2)), itemId, quotationId]
    );
    const [[t]] = await connection.query(
      'SELECT COALESCE(SUM(amount),0) a, COALESCE(SUM(cgst_amount + sgst_amount),0) tx FROM quotation_items WHERE quotation_id = ?', [quotationId]
    );
    await connection.execute('UPDATE quotations SET total_amount = ?, tax_amount = ?, grand_total = ? WHERE id = ?',
      [Number(t.a), Number(t.tx), Number((Number(t.a) + Number(t.tx)).toFixed(2)), quotationId]);
    await connection.commit();
    const [[saved]] = await pool.query('SELECT * FROM quotation_items WHERE id = ?', [itemId]);
    return saved;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const deleteQuotation = async (quotationId) => {
  try {
    await getQuotationById(quotationId);
  } catch (error) {
    if (error.statusCode === 404) {
      return; // Already deleted, consider success
    }
    throw error;
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // Clear quotation_id reference in purchase_orders first to satisfy RESTRICT FK constraint
    await connection.execute('UPDATE purchase_orders SET quotation_id = NULL WHERE quotation_id = ?', [quotationId]);

    // Delete related items first
    await connection.execute('DELETE FROM quotation_items WHERE quotation_id = ?', [quotationId]);

    // Delete the quotation
    await connection.execute('DELETE FROM quotations WHERE id = ?', [quotationId]);

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const getQuotationStats = async () => {
  const [stats] = await pool.query(`
    SELECT 
      COUNT(*) as total_quotations,
      SUM(CASE WHEN status = 'SENT' THEN 1 ELSE 0 END) as sent_quotations,
      SUM(CASE WHEN status = 'EMAIL_RECEIVED' THEN 1 ELSE 0 END) as email_received_quotations,
      SUM(CASE WHEN status = 'PENDING' THEN 1 ELSE 0 END) as pending_quotations,
      SUM(CASE WHEN status = 'REVIEWED' THEN 1 ELSE 0 END) as approved_quotations,
      SUM(CASE WHEN status = 'RECEIVED' THEN 1 ELSE 0 END) as received_quotations,
      SUM(total_amount) as total_value
    FROM quotations
  `);

  return stats[0] || {
    total_quotations: 0,
    sent_quotations: 0,
    pending_quotations: 0,
    approved_quotations: 0,
    received_quotations: 0,
    total_value: 0
  };
};

const sendQuotationEmail = async (quotationId, emailData) => {
  const { to, subject, message, attachPDF } = emailData;

  const quotation = await getQuotationById(quotationId);
  const [vendorRows] = await pool.query('SELECT * FROM vendors WHERE id = ?', [quotation.vendor_id]);
  const vendor = vendorRows[0];

  if (!to || !subject || !message) {
    const error = new Error('Email recipient, subject, and message are required');
    error.statusCode = 400;
    throw error;
  }

  if (!to.match(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)) {
    const error = new Error('Invalid email address');
    error.statusCode = 400;
    throw error;
  }

  try {
    let attachments = [];
    if (attachPDF) {
      const pdfBuffer = await generateQuotationPDF(quotationId);
      attachments.push({
        filename: `Quotation_${quotation.quote_number}.pdf`,
        content: pdfBuffer
      });
    }

    let finalSubject = subject;
    if (!subject.includes(quotation.quote_number)) {
      finalSubject = `[${quotation.quote_number}] ${subject}`;
    }

    const emailResult = await emailService.sendEmail(to, finalSubject, message, attachments);

    console.log(`[sendQuotationEmail] Email sent successfully to ${to}`);

    // Emailing never resets a quotation that is under / through Admin approval
    await pool.execute(
      "UPDATE quotations SET status = ? WHERE id = ? AND status NOT IN ('PENDING_APPROVAL', 'REVIEWED')",
      ['SENT', quotationId]
    );

    return {
      id: quotationId,
      sent_to: to,
      sent_at: new Date(),
      message: emailResult.message,
      messageId: emailResult.messageId
    };
  } catch (error) {
    console.error(`[sendQuotationEmail] Error: ${error.message}`);
    throw error;
  }
};

const generateQuotationPDF = async (quotationId) => {
  const adminCompanyMasterService = require('./adminCompanyMasterService');
  const quotation = await getQuotationById(quotationId);

  let activeCompany = null;
  if (quotation.host_company_id) {
    try {
      activeCompany = await adminCompanyMasterService.getCompanyById(quotation.host_company_id);
    } catch (err) {
      console.error(`[generateQuotationPDF] Error loading company profile for host_company_id ${quotation.host_company_id}:`, err.message);
    }
  }

  if (!activeCompany) {
    activeCompany = await adminCompanyMasterService.getActiveCompany();
  }

  const hostCompanyName = activeCompany?.company_name || 'SPTECHPIONEER PVT LTD';
  const hostCompanyAddress = activeCompany?.company_address || 'Industrial Area, Sector 5, Pune, Maharashtra - 411026';
  const hostGSTIN = activeCompany?.gstin || '';
  const invoiceFooterNotes = activeCompany?.invoice_footer_notes || '';

  const { getHostCompanyLogoBase64 } = require('../utils/hostCompanyLogoHelper');
  const logoBase64 = getHostCompanyLogoBase64(activeCompany);

  // Admin Master person who approved this quotation: their authorized signature is printed on the sheet
  const approver = await require('./adminMasterService').getApproverForPdf(quotation.approved_admin_id, quotation.print_approver_signature !== 0 && quotation.print_approver_signature !== false);

  const [vendorRows] = await pool.query('SELECT * FROM vendors WHERE id = ?', [quotation.vendor_id]);
  const vendor = vendorRows[0];

  const htmlTemplate = `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <style>
        @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap');

        @page {
          size: A4 portrait;
          margin: 0;
        }

        * {
          box-sizing: border-box;
        }

        body {
          font-family: 'Inter', sans-serif;
          color: #111827;
          line-height: 1.3;
          margin: 0;
          padding: 0;
          background-color: #fff;
          font-size: 9.5px;
        }

        /* One A4 sheet per block of 15 items; every block below has a fixed height */
        .page-wrap {
          width: 210mm;
          height: 297mm;
          padding: 7mm 8mm 0 8mm;
          overflow: hidden;
          page-break-after: always;
        }

        .page-wrap.last-page {
          page-break-after: auto;
        }

        .sheet {
          height: 278mm;
          border: 1.5px solid #111827;
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }

        .header-block {
          height: 22mm;
          flex-shrink: 0;
        }

        .doc-title {
          text-align: center;
          font-size: 12px;
          font-weight: 800;
          letter-spacing: 1px;
          text-transform: uppercase;
          padding: 3px 0 0 0;
        }

        .header {
          display: flex;
          align-items: center;
          padding: 0 10px;
        }

        .logo-container {
          width: 70px;
          height: 54px;
          display: flex;
          align-items: center;
          justify-content: center;
          flex-shrink: 0;
        }

        .logo-placeholder {
          font-size: 20px;
          font-weight: 800;
          color: #64748b;
          border: 2px solid #64748b;
          padding: 4px;
          text-align: center;
          border-radius: 4px;
          line-height: 1;
        }

        .header-content {
          flex-grow: 1;
          text-align: center;
          padding-right: 70px;
          overflow: hidden;
        }

        .company-name {
          font-size: 19px;
          font-weight: 800;
          margin: 0 0 2px 0;
        }

        .company-line {
          font-size: 9px;
          font-weight: 600;
          margin: 0;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        .services-band {
          height: 8mm;
          flex-shrink: 0;
          border-top: 1px solid #111827;
          padding: 2px 10px;
          text-align: center;
          font-size: 9px;
          font-weight: 600;
          text-transform: uppercase;
          line-height: 1.3;
          display: flex;
          flex-direction: column;
          justify-content: center;
        }

        .services-band p {
          margin: 0;
        }

        .party-grid {
          height: 26mm;
          flex-shrink: 0;
          display: grid;
          grid-template-columns: 3fr 2fr;
          border-top: 1px solid #111827;
          border-bottom: 1px solid #111827;
          overflow: hidden;
        }

        .party-to {
          padding: 4px 10px;
          border-right: 1px solid #111827;
          overflow: hidden;
        }

        .party-to p, .party-meta p {
          margin: 0;
        }

        .party-meta {
          padding: 4px 10px;
          overflow: hidden;
        }

        .meta-table {
          width: 100%;
          border-collapse: collapse;
        }

        .meta-table td {
          padding: 0.5px 0;
          font-size: 9px;
          vertical-align: top;
        }

        .meta-label {
          width: 40%;
          color: #374151;
        }

        .meta-value {
          font-weight: 700;
        }

        .salutation {
          height: 7mm;
          flex-shrink: 0;
          padding: 2px 10px;
          border-bottom: 1px solid #111827;
          display: flex;
          flex-direction: column;
          justify-content: center;
        }

        .salutation p {
          margin: 0;
          font-weight: 700;
        }

        .details-table {
          width: 100%;
          border-collapse: collapse;
          table-layout: fixed;
          flex-shrink: 0;
        }

        .details-table th {
          height: 6mm;
          border-bottom: 1px solid #111827;
          border-right: 1px solid #111827;
          padding: 0 4px;
          font-size: 9px;
          font-weight: 700;
          text-align: center;
          vertical-align: middle;
        }

        .details-table td {
          border-right: 1px solid #111827;
          border-bottom: 1px solid #e5e7eb;
          padding: 0 5px;
          font-size: 9px;
          vertical-align: middle;
        }

        .details-table th:last-child, .details-table td:last-child {
          border-right: none;
        }

        /* Fixed row height: content is clipped, never shrunk */
        /* No horizontal lines between entries; row height alone separates them */
        .item-row td {
          height: 13mm;
          border-bottom: none;
        }

        /* Continuation sheets carry no totals / terms / signature block, so they hold more rows and
           the rows are slightly taller so the table fills the whole sheet before the next page starts */
        .details-table.full-page .item-row td,
        .details-table.full-page .cell {
          height: 13.5mm;
        }

        /* Small gap between lines of one entry; row padding gives the medium gap between entries */
        .cell {
          height: 13mm;
          padding: 0.6mm 0;
          overflow: hidden;
          display: flex;
          flex-direction: column;
          justify-content: center;
          gap: 1px;
          line-height: 1.1;
        }

        .one-line {
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }

        /* Description with a note: the usual 3 lines on the left, the (note) on the right wrapping over up to 3 lines.
           Same row height and fonts; a longer note gets a slightly smaller font so it fits in 3 lines. */
        .desc-split {
          display: flex;
          align-items: center;
          gap: 8px;
          min-width: 0;
          width: 100%;
        }
        .desc-split .desc-left {
          flex: 0 0 auto;
          max-width: 78%;
          min-width: 0;
          display: flex;
          flex-direction: column;
          gap: 1px;
        }
        .desc-split .desc-note {
          flex: 1 1 0;
          min-width: 0;
          font-weight: 700;
          color: #111827;
          line-height: 1.15;
          white-space: normal;
          overflow-wrap: anywhere;
          display: -webkit-box;
          -webkit-box-orient: vertical;
          -webkit-line-clamp: 3;
          overflow: hidden;
        }

        .amount-col {
          text-align: right !important;
          white-space: nowrap;
        }

        .center-col {
          text-align: center !important;
        }

        .details-table th.money-head {
          border-bottom: 1px solid #111827;
        }

        /* Rs. / Ps. labels under one money column, no divider between them */
        .rs-ps {
          display: flex;
          justify-content: space-between;
          padding: 0 4px;
        }

        .sub-text {
          font-size: 8px;
          color: #374151;
        }

        .details-table .totals-row td {
          height: 4.8mm;
          border-bottom: none;
          padding: 0 6px;
          font-weight: 600;
        }

        .details-table .totals-row.first-total td {
          border-top: 1px solid #111827;
        }

        .totals-label {
          text-align: right;
        }

        .details-table .grand-row td {
          border-top: 1px solid #111827;
          font-size: 10px;
          font-weight: 800;
        }

        .terms {
          flex: 0 0 auto;
          min-height: 0;
          overflow: hidden;
          border-top: 1px solid #111827;
          padding: 3px 10px 2px 10px;
          font-size: 8.5px;
        }

        .terms-title {
          font-size: 10px;
          font-weight: 800;
          margin: 0 0 2px 0;
        }

        .terms ol {
          margin: 0;
          padding-left: 18px;
        }

        .terms li {
          margin: 1px 0;
        }

        .note-box {
          flex-shrink: 0;
          border-top: 1px solid #111827;
          padding: 3px 10px;
          max-height: 12mm;
          overflow: hidden;
        }

        .note-box p {
          margin: 0;
        }

        .continued {
          flex: 1 1 auto;
          border-top: 1px solid #111827;
          display: flex;
          align-items: center;
          justify-content: center;
          font-weight: 700;
          color: #374151;
        }

        /* Signature box takes all remaining space at the bottom of the sheet */
        .sign-row {
          flex: 1 1 auto;
          min-height: 12mm;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          align-items: flex-end;
          border-top: 1px solid #111827;
          padding: 4px 10px 5px 10px;
        }

        .sign-for {
          font-weight: 700;
          font-size: 11px;
        }

        .sign-label {
          font-size: 10px;
          font-weight: 600;
          color: #111827;
        }

        .sign-block {
          display: flex;
          flex-direction: column;
          align-items: flex-end;
        }

        .sign-img {
          max-height: 15mm;
          max-width: 50mm;
          object-fit: contain;
          margin-bottom: 1px;
        }

        .sign-name {
          font-size: 9px;
          color: #374151;
        }

        .footer {
          height: 5mm;
          display: flex;
          justify-content: space-between;
          align-items: center;
          color: #6b7280;
          font-size: 7.5px;
        }
      </style>
    </head>
    <body>
      {{#pages}}
      <div class="page-wrap{{#isLastPage}} last-page{{/isLastPage}}">
        <div class="sheet">
          <div class="header-block">
            <div class="doc-title">Request For Quotation</div>
            <div class="header">
              <div class="logo-container">
                {{#logoBase64}}
                <img src="{{logoBase64}}" style="max-height: 54px; max-width: 68px; object-fit: contain;" />
                {{/logoBase64}}
                {{^logoBase64}}
                <div class="logo-placeholder">SP<br><span style="font-size: 10px;">TP</span></div>
                {{/logoBase64}}
              </div>
              <div class="header-content">
                <h1 class="company-name">{{hostCompanyName}}</h1>
                <p class="company-line">{{hostCompanyAddress}}</p>
                {{#hostPhone}}<p class="company-line">Mob no - {{hostPhone}}</p>{{/hostPhone}}
                <p class="company-line" style="font-weight: 500;">
                  {{#hostGSTIN}}GSTIN: {{hostGSTIN}}{{/hostGSTIN}}
                  {{#hostEmail}}{{#hostGSTIN}} | {{/hostGSTIN}}Email: {{hostEmail}}{{/hostEmail}}
                </p>
              </div>
            </div>
          </div>

          <div class="services-band">
            <p>Special Purpose Machines / Fixtures Design &amp; Manufacturing, Reverse Engineering,</p>
            <p>Precision Engineering Work, CAD Services</p>
          </div>

          <div class="party-grid">
            <div class="party-to">
              <p>To,</p>
              <p style="font-weight: 700; font-size: 10px;">{{vendor_name}}</p>
              {{#vendor_address}}<p>{{vendor_address}}</p>{{/vendor_address}}
              {{#vendor_contact_person}}<p>Kind Attn: {{vendor_contact_person}}</p>{{/vendor_contact_person}}
              {{#vendor_contact_line}}<p>{{vendor_contact_line}}</p>{{/vendor_contact_line}}
              {{#vendor_gstin}}<p>GSTIN: {{vendor_gstin}}</p>{{/vendor_gstin}}
            </div>
            <div class="party-meta">
              <table class="meta-table">
                <tr><td class="meta-label">RFQ No</td><td class="meta-value">: {{rfq_ref}}</td></tr>
                <tr><td class="meta-label">Quotation No</td><td class="meta-value" style="word-break: break-all;">: {{quote_number}}</td></tr>
                <tr><td class="meta-label">Date</td><td class="meta-value">: {{created_at}}</td></tr>
                {{#mr_number}}<tr><td class="meta-label">MR No</td><td class="meta-value">: {{mr_number}}</td></tr>{{/mr_number}}
              </table>
            </div>
          </div>

          <div class="salutation">
            <p>Dear Sir,</p>
            {{#isRFQ}}<p style="padding-left: 12px;">Please submit your best quotation for the following requirement.</p>{{/isRFQ}}
            {{^isRFQ}}<p style="padding-left: 12px;">We thank you for your quotation. The details for our requirement are as below.</p>{{/isRFQ}}
          </div>

          <table class="details-table{{^isLastPage}} full-page{{/isLastPage}}">
            <colgroup>
              <col style="width: 5%;">
              <col style="width: 13%;">
              <col style="width: 44%;">
              <col style="width: 10%;">
              <col style="width: 13%;">
              <col style="width: 15%;">
            </colgroup>
            <thead>
              <tr>
                <th rowspan="2">Sr no</th>
                <th rowspan="2">Drawing No.</th>
                <th rowspan="2">Description</th>
                <th rowspan="2">Quantity</th>
                <th class="money-head">Unit Rate</th>
                <th class="money-head">Amount</th>
              </tr>
              <tr>
                <th><div class="rs-ps"><span>Rs.</span><span>Ps.</span></div></th>
                <th><div class="rs-ps"><span>Rs.</span><span>Ps.</span></div></th>
              </tr>
            </thead>
            <tbody>
              {{#rows}}
              <tr class="item-row{{#isBlank}} blank-row{{/isBlank}}">
                {{#isBlank}}
                <td></td><td></td><td></td><td></td><td></td><td></td>
                {{/isBlank}}
                {{^isBlank}}
                <td class="center-col"><div class="cell">{{sr}}</div></td>
                <td><div class="cell"><span class="one-line" style="font-weight: 700;">{{drawing_no}}</span></div></td>
                <td>
                  {{^has_note}}
                  <div class="cell">
                    <span class="one-line" style="font-weight: 700;">{{desc_line1}}</span>
                    {{#desc_line2}}<span class="one-line sub-text" style="font-weight: 700; color: #111827;">{{desc_line2}}</span>{{/desc_line2}}
                    {{#desc_line3}}<span class="one-line sub-text" style="font-weight: 700; color: #111827; white-space: pre;">{{desc_line3}}</span>{{/desc_line3}}
                  </div>
                  {{/has_note}}
                  {{#has_note}}
                  <div class="cell">
                    <div class="desc-split">
                      <div class="desc-left">
                        <span class="one-line" style="font-weight: 700;">{{desc_line1}}</span>
                        {{#desc_line2}}<span class="one-line sub-text" style="font-weight: 700; color: #111827;">{{desc_line2}}</span>{{/desc_line2}}
                        {{#desc_line3}}<span class="one-line sub-text" style="font-weight: 700; color: #111827; white-space: pre;">{{desc_line3}}</span>{{/desc_line3}}
                      </div>
                      <div class="desc-note" style="font-size: {{note_font_px}}px;">{{desc_note}}</div>
                    </div>
                  </div>
                  {{/has_note}}
                </td>
                <td class="center-col">
                  <div class="cell">
                    <span class="one-line">{{design_qty_str}}</span>
                    {{#has_required_weight}}<span class="one-line sub-text">{{required_weight_str}}</span>{{/has_required_weight}}
                  </div>
                </td>
                <td class="amount-col">{{^isRFQ}}{{unit_rate}}{{/isRFQ}}</td>
                <td class="amount-col">{{^isRFQ}}{{amount}}{{/isRFQ}}</td>
                {{/isBlank}}
              </tr>
              {{/rows}}
              {{#isLastPage}}
              {{^isRFQ}}
              <tr class="totals-row first-total">
                <td colspan="5" class="totals-label">Sub Total</td>
                <td class="amount-col">{{total_amount}}</td>
              </tr>
              {{#isIGST}}
              <tr class="totals-row">
                <td colspan="5" class="totals-label">IGST @ {{igst_rate}}%</td>
                <td class="amount-col">{{igst_amount}}</td>
              </tr>
              {{/isIGST}}
              {{^isIGST}}
              <tr class="totals-row">
                <td colspan="5" class="totals-label">CGST @ {{cgst_rate}}%</td>
                <td class="amount-col">{{cgst_amount}}</td>
              </tr>
              <tr class="totals-row">
                <td colspan="5" class="totals-label">SGST @ {{sgst_rate}}%</td>
                <td class="amount-col">{{sgst_amount}}</td>
              </tr>
              {{/isIGST}}
              <tr class="totals-row grand-row">
                <td colspan="5" class="totals-label">Grand Total</td>
                <td class="amount-col">{{grand_total}}</td>
              </tr>
              {{/isRFQ}}
              {{/isLastPage}}
            </tbody>
          </table>

          {{#isLastPage}}
          <div class="terms">
            <p class="terms-title">Terms &amp; Conditions</p>
            <ol>
              <li>Validity: This quotation hold good for acceptance for 30days after which it is subject to our confirmation.<br>We hope that the above is clear &amp; look forward to the pleasure of receiving your valuable order at the earliest.</li>
              <li>Prices quoted are on F.O.R. basis.</li>
              <li>Packing &amp; Forwarding Charges</li>
              <li>Taxes: {{tax_term}}</li>
              <li>Delivery: Depends on delivery schedule</li>
              <li>Payment Terms: 30 days</li>
            </ol>
          </div>

          {{#notes}}
          <div class="note-box">
            <p><strong>Note:</strong> {{notes}}</p>
          </div>
          {{/notes}}
          {{/isLastPage}}

          {{#isLastPage}}
          <div class="sign-row">
            <div class="sign-for">For {{hostCompanyName}}</div>
            <div class="sign-block">
              {{#approverSignature}}<img class="sign-img" src="{{approverSignature}}" />{{/approverSignature}}
              <div class="sign-label">Authorised Signatory</div>
              {{#approverName}}<div class="sign-name">{{approverName}}{{#approverDesignation}} &middot; {{approverDesignation}}{{/approverDesignation}}</div>{{/approverName}}
            </div>
          </div>
          {{/isLastPage}}
        </div>

        <div class="footer">
          <div>Generated By: {{generated_by}} | Generated Date &amp; Time: {{generated_at}}</div>
          <div>{{hostCompanyName}} | Page {{pageNo}} of {{totalPages}}</div>
        </div>
      </div>
      {{/pages}}
    </body>
    </html>
  `;

  const formatDate = (date) => date ? new Date(date).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—';

  const isRFQVal = ['DRAFT', 'SENT', 'EMAIL_RECEIVED', 'PENDING', 'PENDING_ITEMS'].includes(quotation.status);

  // Recalculate PDF totals on-the-fly using corrected laser-cutting-aware formula
  const quoteGstPct = (quotation.gst_percentage !== undefined && quotation.gst_percentage !== null && quotation.gst_percentage !== '')
    ? parseFloat(quotation.gst_percentage) : 18;
  let recalcSubtotal = 0;
  for (const pi of (quotation.items || [])) {
    const piqty = parseFloat(pi.quantity || 0);
    const pirate = parseFloat(pi.unit_rate || 0);
    const pilcRaw = String(pi.laser_cutting || '').trim().toUpperCase();
    const pihasLC = pilcRaw && !['SELECT', 'NONE', 'NULL', 'UNDEFINED', ''].includes(pilcRaw);
    const piBase = pihasLC ? (parseFloat(pi.planned_qty) || parseFloat(pi.design_qty) || piqty) : piqty;
    recalcSubtotal = Number((recalcSubtotal + piBase * pirate).toFixed(2));
  }
  const recalcTax = Number(((recalcSubtotal * quoteGstPct) / 100).toFixed(2));
  const recalcGrandTotal = Number((recalcSubtotal + recalcTax).toFixed(2));
  const pdfTotalAmount = recalcSubtotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pdfTaxAmount = recalcTax.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pdfGrandTotal = recalcGrandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // GST breakup: IGST when host and vendor GSTIN state codes differ, else CGST + SGST (same total tax)
  const fmtINR = (n) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });  const hostStateCode = String(hostGSTIN || '').trim().slice(0, 2);
  const vendorStateCode = String(vendor?.gstin || '').trim().slice(0, 2);
  const isIGST = /^\d{2}$/.test(hostStateCode) && /^\d{2}$/.test(vendorStateCode) && hostStateCode !== vendorStateCode;
  const halfGstRate = Number((quoteGstPct / 2).toFixed(2));
  const cgstAmountVal = Number((recalcTax / 2).toFixed(2));
  const sgstAmountVal = Number((recalcTax - cgstAmountVal).toFixed(2));
  const taxTerm = isIGST
    ? `IGST ${quoteGstPct}%`
    : `CGST ${halfGstRate}% and SGST ${halfGstRate}%`;

  const vendorContactLine = [
    vendor?.phone ? `Mob: ${vendor.phone}` : '',
    vendor?.email ? `Email: ${vendor.email}` : ''
  ].filter(Boolean).join(' | ');

  const viewData = {
    ...quotation,
    gst_percentage: quoteGstPct,
    isRFQ: isRFQVal,
    created_at: formatDate(quotation.created_at),
    valid_until: formatDate(quotation.valid_until),
    status: quotation.status || 'DRAFT',
    vendor_name: vendor?.vendor_name || 'N/A',
    vendor_contact_person: vendor?.contact_person || '',
    vendor_address: vendor?.address || vendor?.location || '',
    vendor_contact_line: vendorContactLine,
    isIGST,
    igst_rate: quoteGstPct,
    igst_amount: fmtINR(recalcTax),
    cgst_rate: halfGstRate,
    sgst_rate: halfGstRate,
    cgst_amount: fmtINR(cgstAmountVal),
    sgst_amount: fmtINR(sgstAmountVal),
    tax_term: taxTerm,
    vendor_email: vendor?.email || 'N/A',
    location: vendor?.location || 'N/A',
    phone: vendor?.phone || 'N/A',
    vendor_gstin: vendor?.gstin || '',
    customer_name: quotation.company_name || quotation.client || 'N/A',
    project_name: quotation.project_name || 'N/A',
    customer_po: quotation.customer_po || quotation.po_number || 'N/A',
    so_number: quotation.so_number || (quotation.sales_order_id ? `SO-${quotation.sales_order_id}` : 'N/A'),
    drawing_no: quotation.drawing_no || (quotation.items && quotation.items[0] ? (quotation.items[0].drawing_no || quotation.items[0].item_code) : '—'),
    drawing_name: quotation.drawing_name || (quotation.items && quotation.items[0] ? (quotation.items[0].material_name || quotation.items[0].description) : '—'),
    revision: quotation.revision || quotation.drawing_revision || 'R0',
    generated_at: new Date().toLocaleString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    generated_by: 'System Admin',
    vendor_name: vendor?.vendor_name || 'N/A',
    vendor_email: vendor?.email || 'N/A',
    location: vendor?.location || 'N/A',
    phone: vendor?.phone || 'N/A',
    vendor_gstin: vendor?.gstin || '',
    project_name: quotation.project_name,
    project_ref: quotation.mr_id ? `MR: ${quotation.mr_number}` : (quotation.sales_order_id ? `SO: ${quotation.so_number || quotation.sales_order_id}` : 'General Requirement'),
    total_amount: pdfTotalAmount,
    tax_amount: pdfTaxAmount,
    grand_total: pdfGrandTotal,
    gst_percentage: quoteGstPct,
    rfq_ref: quotation.rfq_group_id ? `RFQ-${quotation.rfq_group_id}` : `RFQ-${quotation.quote_number || '1780046352127'}`,
    items: (quotation.items || []).map((i, idx) => {
      const qty = parseFloat(i.quantity || 0);
      const rate = parseFloat(i.unit_rate || 0);

      // If Laser Cutting selected: Amount = Design Qty × Rate (₹/Nos)
      // If no Laser Cutting:       Amount = Required Weight × Rate (₹/Kg)
      const lcRawPdf = String(i.laser_cutting || '').trim().toUpperCase();
      const hasLaserCuttingPdf = lcRawPdf && !['SELECT', 'NONE', 'NULL', 'UNDEFINED', ''].includes(lcRawPdf);
      const amountBasePdf = hasLaserCuttingPdf
        ? ((parseFloat(i.planned_qty) || parseFloat(i.design_qty) || qty))
        : qty;
      const amt = Number((amountBasePdf * rate).toFixed(2));
      const hasItemGst = (i.cgst_percent !== undefined && i.cgst_percent !== null && i.cgst_percent !== '') || (i.sgst_percent !== undefined && i.sgst_percent !== null && i.sgst_percent !== '');
      const cgst = parseFloat(i.cgst_percent || 0);
      const sgst = parseFloat(i.sgst_percent || 0);
      const quoteGstVal = (quotation.gst_percentage !== undefined && quotation.gst_percentage !== null && quotation.gst_percentage !== '') ? parseFloat(quotation.gst_percentage) : 18;
      const totalGst = hasItemGst ? (cgst + sgst) : quoteGstVal;

      const len = parseFloat(i.length || 0);
      const wid = parseFloat(i.width || 0);
      const thk = parseFloat(i.thickness || 0);
      const dia = parseFloat(i.diameter || 0);
      const od = parseFloat(i.outer_diameter || 0);

      let dimsSpec = '';
      let itemSize = '—';
      if (len > 0 || wid > 0 || thk > 0 || dia > 0 || od > 0) {
        const shapeRaw = (i.shape_type || i.shape_name || i.shape || i.material_name || '').toLowerCase();
        const nf = (v) => { if (!v || isNaN(parseFloat(v)) || parseFloat(v) === 0) return null; const num = parseFloat(v); return num % 1 === 0 ? num.toFixed(0) : num.toFixed(1); };

        let ms = '';
        if (shapeRaw.includes('flange')) ms = 'flange';
        else if (shapeRaw.includes('threaded') || shapeRaw.includes('thread')) ms = 'threaded rod';
        else if (shapeRaw.includes('square tube') || (shapeRaw.includes('square') && shapeRaw.includes('tube'))) ms = 'square tube';
        else if (shapeRaw.includes('rectangular tube') || shapeRaw.includes('rect tube') || (shapeRaw.includes('rect') && shapeRaw.includes('tube'))) ms = 'rectangular tube';
        else if (shapeRaw.includes('square bar') || (shapeRaw.includes('square') && shapeRaw.includes('bar'))) ms = 'square bar';
        else if (shapeRaw.includes('rectangular bar') || (shapeRaw.includes('rect') && shapeRaw.includes('bar'))) ms = 'rectangular bar';
        else if (shapeRaw.includes('hex')) ms = 'hexagonal bar';
        else if (shapeRaw.includes('unequal angle')) ms = 'unequal angle';
        else if (shapeRaw.includes('equal angle')) ms = 'equal angle';
        else if (shapeRaw.includes('angle')) ms = 'angle';
        else if (shapeRaw.includes('plate') || shapeRaw.includes('sheet')) ms = 'plate';
        else if (shapeRaw.includes('flat')) ms = 'flat bar';
        else if (shapeRaw.includes('pipe') || shapeRaw.includes('tube')) ms = 'pipe';
        else if (shapeRaw.includes('round') || shapeRaw.includes('rod') || shapeRaw.includes('bar')) {
          if (thk > 0) ms = 'threaded rod';
          else ms = 'round bar';
        }
        else if (getHollowPipeId(i, od, thk, dia) > 0) ms = 'pipe';
        else if (dia > 0) {
          if (thk > 0) ms = 'threaded rod';
          else ms = 'round bar';
        }
        else if (od > 0 && thk > 0) ms = 'pipe';
        else if (wid > 0 && thk > 0 && len > 0) ms = 'plate';
        else ms = 'plate';

        ms = resolveDiameterlessShape(ms, dia, od, wid, thk);
        let pfx = '', dp = [];
        const hollowId = ms === 'pipe' ? getHollowPipeId(i, od, thk, dia) : 0;
        // Labeled value, e.g. "W:300"; dropped (like nf) when the value is empty / 0
        const lbl = (label, v) => { const s = nf(v); return s ? `${label}:${s}` : null; };
        if (ms === 'flange')             { pfx = 'FLG';  dp = [lbl('OD', od), lbl('ID', dia), lbl('T', thk)]; }
        else if (ms === 'pipe' && hollowId > 0) { pfx = 'PIPE'; dp = [lbl('OD', od), lbl('ID', hollowId), lbl('LNT', len)]; }
        else if (ms === 'plate')         { pfx = 'PL';   dp = [lbl('W', wid), lbl('H', len), lbl('T', thk)]; }
        else if (ms === 'flat bar')      { pfx = 'FL';   dp = [lbl('W', wid), lbl('T', thk), lbl('LNT', len)]; }
        else if (ms === 'round bar')     { pfx = 'RB';   const dv = dia > 0 ? dia : (od > 0 ? od : wid); dp = [lbl('Ø', dv), lbl('LNT', len)]; }
        else if (ms === 'hexagonal bar') { pfx = 'HEX';  dp = [lbl('AF', wid), lbl('LNT', len)]; }
        else if (ms === 'square bar')    { pfx = 'SB';   dp = [lbl('A', wid), lbl('LNT', len)]; }
        else if (ms === 'rectangular bar') { pfx = 'REC'; dp = [lbl('W', wid), lbl('H', od), lbl('LNT', len)]; }
        else if (ms === 'pipe')          { pfx = 'PIPE'; const ov = od > 0 ? od : dia; dp = [lbl('OD', ov), lbl('T', thk), lbl('LNT', len)]; }
        else if (ms === 'square tube')   { pfx = 'SQT';  dp = [lbl('A', wid), lbl('T', thk), lbl('LNT', len)]; }
        else if (ms === 'rectangular tube') { pfx = 'RCT'; dp = [lbl('W', wid), lbl('H', od), lbl('T', thk), lbl('LNT', len)]; }
        else if (ms === 'threaded rod')  { pfx = 'TR';   const dv = dia > 0 ? dia : od; const pv = parseFloat(i.thread_pitch || i.threadPitch || thk || i.thickness || 0); dp = [`OD:${nf(dv)}`, lbl('P', pv), lbl('LNT', len)]; }
        else if (ms === 'angle')         { pfx = 'L';    dp = [nf(wid), nf(od || thk), nf(thk), nf(len)]; }
        else if (ms === 'equal angle')   { pfx = 'EA';   dp = [nf(wid), nf(wid), nf(thk), nf(len)]; }
        else if (ms === 'unequal angle') { pfx = 'UA';   dp = [nf(wid), nf(od), nf(thk), nf(len)]; }
        else { dp = [nf(wid), nf(od), nf(thk), nf(dia), nf(len)]; }

        const clean = dp.filter(Boolean);
        if (clean.length > 0) {
          dimsSpec = `${pfx} ${clean.join(' × ')} mm`.trim();
          itemSize = dimsSpec;
        }
      }

      const matType = (i.material_type || i.item_type || '').toUpperCase().trim();
      const isBoughtOut = matType.includes('BOUGHT') || (i.drawing_no && String(i.drawing_no).toUpperCase().startsWith('BO-')) || (i.item_code && String(i.item_code).toUpperCase().startsWith('BO-'));

      if (isBoughtOut) {
        itemSize = '—';
      }

      const plannedQtyVal = (i.planned_qty !== undefined && i.planned_qty !== null && i.planned_qty !== '')
        ? parseFloat(i.planned_qty)
        : null;

      const designQtyNum = (plannedQtyVal !== null && !isNaN(plannedQtyVal))
        ? plannedQtyVal
        : (parseFloat(i.design_qty) || 0);

      const design_qty_str = designQtyNum > 0 ? `${designQtyNum} Nos` : (qty > 0 ? `${qty % 1 === 0 ? qty.toFixed(0) : qty.toFixed(3)} Nos` : '—');
      
      const uom = (i.uom || i.unit || 'Kg').trim();
      let required_weight_str = '—';
      if (!isBoughtOut && qty > 0) {
        const formattedQty = (qty % 1 === 0) ? qty.toFixed(0) : qty.toFixed(3);
        required_weight_str = `${formattedQty} ${uom}`;
      }

      let laser_cutting_label = null;
      const rawLc = String(i.laser_cutting || '').trim();
      const upperLc = rawLc.toUpperCase();
      const lowerLc = rawLc.toLowerCase();

      if (rawLc && !['SELECT', 'NONE', 'NULL', 'UNDEFINED', ''].includes(upperLc)) {
        if (lowerLc.includes('with material') || upperLc === 'WITH_MATERIAL') {
          laser_cutting_label = 'Laser Cutting (With Material)';
        } else if (lowerLc.includes('without material') || upperLc === 'WITHOUT_MATERIAL') {
          laser_cutting_label = 'Laser Cutting (Without Material)';
        }
      }

      return {
        ...i,
        isRFQ: isRFQVal,
        sr: idx + 1,
        drawing_no: i.drawing_no || i.item_code || '—',
        drawing_name: (() => {
          let cleanDwgName = i.drawing_name || i.description || '';
          if (cleanDwgName === '—' || cleanDwgName.trim() === '') {
            return null;
          }
          return cleanDwgName;
        })(),
        laser_cutting_label,
        item_size: itemSize || '—',
        material_name: i.material_name || i.description || '—',
        material_description: dimsSpec || null,
        specification: dimsSpec || '—',
        design_qty_str,
        required_weight_str,
        material_type: i.material_type || '—',
        has_required_weight: required_weight_str !== '—',
        // Description entered for this drawing goes in brackets right after the drawing name on the first line
        desc_line1: i.drawing_name || i.description || i.material_name || '—',
        // Description entered for this drawing: in brackets, right-aligned on the same line as the drawing name
        has_note: !!cleanItemNote(i.item_note),
        // the note sits right-aligned on the material line (2nd line); on the 1st line only when there is no 2nd line
        // note block font: normal 8px; longer notes step down so they fit in 3 lines of the right-hand block
        // (size from the note length and the width left after the 3 description lines, ~300px cell)
        note_font_px: (() => {
          const note = cleanItemNote(i.item_note) || '';
          const len = note.length + 2;
          const line1 = String(i.drawing_name || i.description || i.material_name || '');
          const line2 = (i.drawing_name || i.description) ? String(i.material_name || '') : '';
          const line3 = [dimsSpec || '', laser_cutting_label || ''].filter(Boolean).join('  ');
          const leftPx = Math.min(300 * 0.78, Math.max(line1.length * 5.7, line2.length * 5.0, line3.length * 5.0));
          const availPx = Math.max(40, 300 - leftPx - 8);
          for (const f of [8, 7.5, 7, 6.5, 6, 5.5, 5]) {
            const perLine = Math.floor(availPx / (f * 0.6));
            if (perLine * 3 >= len * 1.08) return f; // ~8% slack for word wrapping
          }
          return 5;
        })(),
        desc_note: cleanItemNote(i.item_note) ? `(${cleanItemNote(i.item_note)})` : null,
        desc_line2: (i.drawing_name || i.description) ? (i.material_name || null) : null,
        desc_line3: [dimsSpec || null, laser_cutting_label].filter(Boolean).join('  ') || null,        quantity: qty.toFixed(3),
        unit: i.unit || 'NOS',
        gst_percent: `${totalGst}%`,
        unit_rate: rate.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),        amount: amt.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      };
    }),
    hostCompanyName,
    hostCompanyAddress,
    hostGSTIN,
    hostPAN: activeCompany?.pan || '',
    hostBankName: activeCompany?.bank_name || '',
    hostAccountNumber: activeCompany?.account_number || '',
    hostIFSCCode: activeCompany?.ifsc_code || '',
    hostBranchName: activeCompany?.branch_name || '',
    hostEmail: activeCompany?.email || '',
    hostPhone: activeCompany?.phone || '',
    hostContactPerson: activeCompany?.contact_person || '',
    invoiceFooterNotes,
    logoBase64,
    approverSignature: approver?.signature || null,
    approverName: approver?.name || null,
    approverDesignation: approver?.designation || null
  };

  // The last sheet carries totals / terms / note / signature, so it holds up to 10 item rows. Every earlier sheet has
  // nothing below the table, so it is filled with up to 15 item rows and the next sheet follows directly.
  // Short sheets are padded with blank rows.
  const LAST_PAGE_ROWS = 10;
  const FULL_PAGE_ROWS = 15;
  const pageChunks = [];
  const remainingItems = viewData.items.slice();
  while (remainingItems.length > LAST_PAGE_ROWS) {
    // leave at least one item for the last sheet
    pageChunks.push(remainingItems.splice(0, Math.min(FULL_PAGE_ROWS, remainingItems.length - 1)));
  }
  pageChunks.push(remainingItems);
  const totalPages = pageChunks.length;
  viewData.pages = pageChunks.map((chunk, p) => {
    const isLastPage = p === totalPages - 1;
    const rows = chunk.slice();
    const capacity = isLastPage ? LAST_PAGE_ROWS : FULL_PAGE_ROWS;
    while (rows.length < capacity) rows.push({ isBlank: true });
    return {
      rows,
      pageNo: p + 1,
      nextPageNo: p + 2,
      totalPages,
      isLastPage
    };
  });

  const html = mustache.render(htmlTemplate, viewData);

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: 'networkidle0' });
  const pdf = await page.pdf({
    format: 'A4',
    printBackground: true,
    preferCSSPageSize: true,
    margin: { top: '0', right: '0', bottom: '0', left: '0' }
  });
  await browser.close();

  return pdf;
};

const parseVendorQuotationPDF = async (filePath) => {
  const absolutePath = path.isAbsolute(filePath) ? filePath : path.join(process.cwd(), filePath);
  if (!fs.existsSync(absolutePath)) {
    throw new Error('PDF file not found');
  }

  const dataBuffer = fs.readFileSync(absolutePath);

  // Use mehmet-kozan/pdf-parse (v2.4.5) style
  let pdf;
  try {
    pdf = new PDFParseClass(new Uint8Array(dataBuffer));
    await pdf.load();
  } catch (e) {
    console.error('[PDF Parse] Error loading PDF:', e.message);
    throw new Error('Could not load PDF structure: ' + e.message);
  }

  let text = '';
  try {
    const result = await pdf.getText();
    text = typeof result === 'string' ? result : (result?.text || '');
  } catch (e) {
    console.error('[PDF Parse] Error getting text:', e.message);
    throw new Error('Could not extract text from PDF: ' + e.message);
  }

  console.log('[PDF Parse] Extracted text length:', text.length);

  const items = [];
  const lines = text.split('\n');

  let tableStarted = false;
  let hasDrawingNoColumn = true;

  for (let line of lines) {
    line = line.trim();
    if (!line) continue;

    // Detect table start and column structure
    if (line.includes('Drawing No') || line.includes('Material Name') || (line.includes('Qty') && line.includes('Rate')) || line.includes('Material')) {
      tableStarted = true;
      if (line.includes('Material') && !line.includes('Drawing No')) {
        hasDrawingNoColumn = false;
      }
      continue;
    }

    if (tableStarted) {
      if (line.toLowerCase().includes('total value') || line.toLowerCase().includes('total amount') || line.toLowerCase().includes('subtotal')) {
        break;
      }

      // More robust numeric extraction: find all parts that look like numbers
      const numericParts = [];
      const parts = line.split(/\s+/);

      for (let i = parts.length - 1; i >= 0; i--) {
        const rawVal = parts[i].replace(/[^\d.,]/g, '');
        if (rawVal && !isNaN(parseFloat(rawVal.replace(/,/g, '')))) {
          numericParts.push({ val: rawVal.replace(/,/g, ''), index: i });
        }
        if (numericParts.length >= 3) break; // Qty, Rate, Amount
      }

      if (numericParts.length >= 2) {
        // Amount is usually the last one, Rate is second to last
        const amount = parseFloat(numericParts[0].val);
        const rate = parseFloat(numericParts[1].val);

        let qty = 0;
        let unit = '';

        if (numericParts.length >= 3) {
          qty = parseFloat(numericParts[2].val);
          const qtyIdx = numericParts[2].index;
          const rateIdx = numericParts[1].index;
          // Unit is usually between qty and rate
          if (rateIdx > qtyIdx + 1) {
            unit = parts.slice(qtyIdx + 1, rateIdx).join(' ');
          }
        }

        const firstNumericIdx = numericParts[numericParts.length - 1].index;
        let drawingNo = '—';
        let materialName = '';

        if (hasDrawingNoColumn && firstNumericIdx > 1) {
          drawingNo = parts[0];
          materialName = parts.slice(1, firstNumericIdx).join(' ');
        } else {
          materialName = parts.slice(0, firstNumericIdx).join(' ');
        }

        if (materialName) {
          items.push({
            drawing_no: drawingNo,
            material_name: materialName,
            quantity: qty,
            unit: unit,
            unit_rate: rate,
            amount: amount
          });
        }
        continue;
      }
    }
  }

  console.log(`[PDF Parse] Found ${items.length} items`);
  return items;
};

// Compare & Award: saves the awarded items and sends the awarded quotations for Admin approval.
// It no longer approves (REVIEWED) or creates Purchase Orders — both are separate steps now.
const approveComparedQuotations = async (data, userId = null) => {
  const quotationApprovalService = require('./quotationApprovalService');
  return quotationApprovalService.submitComparedForApproval(data, userId);
};

const mergeQuotations = async (payload) => {
  const { sourceQuotationIds, notes, requestedBy } = payload;

  if (!Array.isArray(sourceQuotationIds) || sourceQuotationIds.length < 2) {
    const error = new Error('At least 2 source quotations are required to merge');
    error.statusCode = 400;
    throw error;
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // 1. Fetch and validate source quotations with row locks
    const [sourceQuotes] = await connection.query(
      `SELECT q.*, v.vendor_name,
              COALESCE(
                q.client_name,
                c_ord.company_name,
                c_so.company_name,
                c.company_name,
                'Internal'
              ) as resolved_client_name,
              COALESCE(
                q.project_name,
                so.project_name,
                (SELECT so2.project_name FROM sales_orders so2 JOIN production_plans pp ON so2.id = pp.sales_order_id WHERE pp.id = mr.plan_id),
                mr.purpose,
                'General Procurement'
              ) as resolved_project_name,
              r.rfq_number
       FROM quotations q
       LEFT JOIN vendors v ON v.id = q.vendor_id
       LEFT JOIN sales_orders so ON so.id = q.sales_order_id
       LEFT JOIN companies c ON c.id = so.company_id
       LEFT JOIN material_requests mr ON mr.id = q.mr_id
       LEFT JOIN procurement_rfqs r ON r.id = q.rfq_id
       LEFT JOIN production_plans pp ON mr.plan_id = pp.id
       LEFT JOIN orders o ON pp.sales_order_id = o.id
       LEFT JOIN companies c_ord ON o.client_id = c_ord.id
       LEFT JOIN sales_orders so_pp ON pp.sales_order_id = so_pp.id
       LEFT JOIN companies c_so ON so_pp.company_id = c_so.id
       WHERE q.id IN (?) FOR UPDATE`,
      [sourceQuotationIds]
    );

    if (sourceQuotes.length !== sourceQuotationIds.length) {
      const error = new Error('One or more source quotations could not be found');
      error.statusCode = 404;
      throw error;
    }

    const firstVendorId = sourceQuotes[0].vendor_id;
    for (const q of sourceQuotes) {
      if (q.vendor_id !== firstVendorId) {
        const error = new Error('All selected quotations must belong to the same vendor');
        error.statusCode = 400;
        throw error;
      }
      if (q.status === 'MERGED' || q.is_merged === 1 || q.merged_into_quotation_id) {
        const error = new Error(`Quotation ${q.quote_number} has already been merged`);
        error.statusCode = 400;
        throw error;
      }
      if (['REJECTED', 'CLOSED', 'SUPERSEDED', 'PENDING_APPROVAL'].includes(q.status)) {
        const error = new Error(`Quotation ${q.quote_number} is in status ${q.status} and cannot be merged`);
        error.statusCode = 400;
        throw error;
      }
    }

    // 2. Fetch all quotation items from all source quotations
    const [sourceItems] = await connection.query(
      `SELECT qi.*, 
              q.quote_number as src_quote_number,
              q.rfq_id as src_rfq_id,
              r.rfq_number as src_rfq_number,
              COALESCE(
                q.project_name,
                so.project_name,
                (SELECT so2.project_name FROM sales_orders so2 JOIN production_plans pp ON so2.id = pp.sales_order_id WHERE pp.id = mr.plan_id),
                mr.purpose,
                'General Procurement'
              ) as src_project_name
       FROM quotation_items qi
       JOIN quotations q ON q.id = qi.quotation_id
       LEFT JOIN procurement_rfqs r ON r.id = q.rfq_id
       LEFT JOIN sales_orders so ON so.id = q.sales_order_id
       LEFT JOIN material_requests mr ON mr.id = q.mr_id
       WHERE qi.quotation_id IN (?)
       ORDER BY qi.quotation_id ASC, qi.id ASC`,
      [sourceQuotationIds]
    );

    if (sourceItems.length === 0) {
      const error = new Error('Selected quotations have no items to merge');
      error.statusCode = 400;
      throw error;
    }

    // 3. Generate new quotation number
    const newQuoteNumber = await generateQuoteNumber();

    // Distinct clients resolution
    const distinctClients = [...new Set(sourceQuotes.map(q => q.resolved_client_name).filter(Boolean))];
    const mergedClientName = distinctClients.length === 1 
      ? distinctClients[0] 
      : (distinctClients.length > 1 ? 'Multiple Clients' : 'Internal');

    // Consolidated project name
    const distinctProjects = [...new Set(sourceQuotes.map(q => q.resolved_project_name).filter(Boolean))];
    const consolidatedProjectName = distinctProjects.length > 0 ? distinctProjects.join(', ') : 'General Procurement';

    // GST percentage from first quote (fallback 18)
    const gstPercentage = sourceQuotes[0].gst_percentage !== null && sourceQuotes[0].gst_percentage !== undefined
      ? parseFloat(sourceQuotes[0].gst_percentage)
      : 18;

    const firstQuote = sourceQuotes[0];

    // Check if all source quotes share identical sales_order_id, mr_id, or rfq_id
    const distinctSoIds = [...new Set(sourceQuotes.map(q => q.sales_order_id).filter(Boolean))];
    const distinctMrIds = [...new Set(sourceQuotes.map(q => q.mr_id).filter(Boolean))];
    const distinctRfqIds = [...new Set(sourceQuotes.map(q => q.rfq_id).filter(Boolean))];

    const mergedSalesOrderId = distinctSoIds.length === 1 ? distinctSoIds[0] : null;
    const mergedMrId = distinctMrIds.length === 1 ? distinctMrIds[0] : null;
    const mergedRfqId = distinctRfqIds.length === 1 ? distinctRfqIds[0] : null;

    // 4. Insert new Quotation header
    // Final result MUST be a RECEIVED quote with is_merged = 1
    const defaultNotes = notes || `Merged from: ${sourceQuotes.map(q => q.quote_number).join(', ')}`;
    const [headerResult] = await connection.execute(
      `INSERT INTO quotations (
        quote_number, base_quote_number, version, vendor_id, sales_order_id, mr_id, rfq_id,
        status, is_merged, project_name, client_name, notes, host_company_id, gst_percentage
      ) VALUES (?, ?, 1, ?, ?, ?, ?, 'RECEIVED', 1, ?, ?, ?, ?, ?)`,
      [
        newQuoteNumber,
        newQuoteNumber,
        firstVendorId,
        mergedSalesOrderId,
        mergedMrId,
        mergedRfqId,
        consolidatedProjectName,
        mergedClientName,
        defaultNotes,
        firstQuote.host_company_id || null,
        gstPercentage
      ]
    );

    const newQuotationId = headerResult.insertId;

    // 5. Insert consolidated items with exact quantity and rate preservation
    let totalAmount = 0;
    let totalTaxAmount = 0;

    for (const item of sourceItems) {
      // Preservation rules:
      // Exact copy from source: Design Qty, Quoted Qty, UOM, Unit Rate, GST
      // No Nos -> Kg conversion
      const designQty = (item.design_qty !== null && item.design_qty !== undefined)
        ? parseFloat(item.design_qty)
        : (parseFloat(item.quantity) || 0);

      const quotedQty = parseFloat(item.quantity) || designQty || 0;
      const uom = item.uom || item.unit || 'NOS';
      const unitRate = parseFloat(item.unit_rate) || 0;

      // Amount: preserve authoritative amount if available, otherwise calculate quotedQty * unitRate
      let amount = parseFloat(item.amount);
      if (isNaN(amount) || amount === 0) {
        const lcRaw = String(item.laser_cutting || '').trim().toUpperCase();
        const hasLaserCutting = lcRaw && !['SELECT', 'NONE', 'NULL', 'UNDEFINED', ''].includes(lcRaw);
        const amountBase = hasLaserCutting ? designQty : quotedQty;
        amount = Number((amountBase * unitRate).toFixed(2));
      } else {
        amount = Number(amount.toFixed(2));
      }

      // Taxes: preserve authoritative taxes or calculate from gstPercentage
      const cgstPercent = (item.cgst_percent !== null && item.cgst_percent !== undefined)
        ? parseFloat(item.cgst_percent)
        : Number((gstPercentage / 2).toFixed(2));
      const sgstPercent = (item.sgst_percent !== null && item.sgst_percent !== undefined)
        ? parseFloat(item.sgst_percent)
        : Number((gstPercentage / 2).toFixed(2));

      let cgstAmount = parseFloat(item.cgst_amount);
      let sgstAmount = parseFloat(item.sgst_amount);
      if (isNaN(cgstAmount)) {
        cgstAmount = Number(((amount * cgstPercent) / 100).toFixed(2));
      }
      if (isNaN(sgstAmount)) {
        sgstAmount = Number(((amount * sgstPercent) / 100).toFixed(2));
      }

      let itemTotalAmount = parseFloat(item.total_amount);
      if (isNaN(itemTotalAmount) || itemTotalAmount === 0) {
        itemTotalAmount = Number((amount + cgstAmount + sgstAmount).toFixed(2));
      } else {
        itemTotalAmount = Number(itemTotalAmount.toFixed(2));
      }

      totalAmount = Number((totalAmount + amount).toFixed(2));
      totalTaxAmount = Number((totalTaxAmount + cgstAmount + sgstAmount).toFixed(2));

      const quoteMap = new Map(sourceQuotes.map(sq => [sq.id, sq]));
      const srcQuote = quoteMap.get(item.quotation_id);
      const itemClientName = (srcQuote && srcQuote.resolved_client_name) ? srcQuote.resolved_client_name : (item.client_name || 'Internal');
      const itemProjectName = (srcQuote && srcQuote.resolved_project_name) ? srcQuote.resolved_project_name : (item.src_project_name || consolidatedProjectName);
      const itemQuoteNumber = (srcQuote && srcQuote.quote_number) ? srcQuote.quote_number : (item.src_quote_number || null);

      await connection.execute(
        `INSERT INTO quotation_items (
          quotation_id, item_code, description, material_name, material_type, drawing_no, drawing_id,
          quantity, design_qty, planned_qty, unit, uom, unit_rate, amount,
          cgst_percent, cgst_amount, sgst_percent, sgst_amount, total_amount,
          length, width, thickness, diameter, outer_diameter, density, weight_per_unit, shape_type, laser_cutting,
          source_quotation_id, source_quotation_item_id, source_quotation_number,
          source_rfq_id, source_rfq_number, project_name, client_name, item_note
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?,
          ?, ?, ?, ?, ?, ?, ?, ?, ?,
          ?, ?, ?,
          ?, ?, ?, ?, ?
        )`,
        [
          newQuotationId,
          item.item_code || null,
          item.description || null,
          item.material_name || null,
          item.material_type || null,
          item.drawing_no || item.item_code || null,
          item.drawing_id || null,
          quotedQty,
          designQty,
          item.planned_qty !== null && item.planned_qty !== undefined ? parseFloat(item.planned_qty) : null,
          uom,
          uom,
          unitRate,
          amount,
          cgstPercent,
          cgstAmount,
          sgstPercent,
          sgstAmount,
          itemTotalAmount,
          parseFloat(item.length) || 0,
          parseFloat(item.width) || 0,
          parseFloat(item.thickness) || 0,
          parseFloat(item.diameter) || 0,
          parseFloat(item.outer_diameter) || 0,
          parseFloat(item.density) || 0,
          parseFloat(item.weight_per_unit) || 0,
          item.shape_type || null,
          item.laser_cutting || null,
          item.quotation_id,
          item.id,
          itemQuoteNumber,
          item.src_rfq_id || null,
          item.src_rfq_number || null,
          itemProjectName,
          itemClientName,
          cleanItemNote(item.item_note) // merged quote keeps each drawing's description
        ]
      );

      totalAmount = Number((totalAmount + amount).toFixed(2));
      totalTaxAmount = Number((totalTaxAmount + cgstAmount + sgstAmount).toFixed(2));
    }

    const grandTotal = Number((totalAmount + totalTaxAmount).toFixed(2));

    await connection.execute(
      'UPDATE quotations SET total_amount = ?, tax_amount = ?, grand_total = ? WHERE id = ?',
      [totalAmount, totalTaxAmount, grandTotal, newQuotationId]
    );

    // Mark source quotations as MERGED and link to new quotation
    await connection.query(
      `UPDATE quotations 
       SET status = 'MERGED', is_merged = 1, merged_into_quotation_id = ? 
       WHERE id IN (?)`,
      [newQuotationId, sourceQuotationIds]
    );

    await connection.commit();

    return {
      id: newQuotationId,
      quote_number: newQuoteNumber,
      status: 'RECEIVED',
      is_merged: 1,
      total_items: sourceItems.length,
      grand_total: grandTotal,
      vendor_id: firstVendorId
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

module.exports = {
  createQuotation,
  getQuotations,
  updateQuotationItemSize,
  getQuotationById,
  updateQuotationStatus,
  updateQuotation,
  deleteQuotation,
  getQuotationStats,
  sendQuotationEmail,
  generateQuotationPDF,
  parseVendorQuotationPDF,
  approveComparedQuotations,
  mergeQuotations
};
