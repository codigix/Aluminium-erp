const pool = require('../config/db');
const { getHollowPipeId, resolveDiameterlessShape } = require('../utils/formatDimensions');
const crypto = require('crypto');
const emailService = require('./emailService');
const puppeteer = require('puppeteer');
const mustache = require('mustache');
const stockService = require('./stockService');
const poApprovalService = require('./poApprovalService');
const fs = require('fs');
const path = require('path');

// PO line remark (shown in brackets under the size in the PO PDF): stored without surrounding brackets, empty → NULL
const cleanPoNote = (v) => {
  let s = String(v ?? '').replace(/\s+/g, ' ').trim();
  while (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1).trim();
  return s ? s.slice(0, 500) : null;
};

const formatAddressToTwoLines = (addressStr) => {
  if (!addressStr || addressStr === 'N/A' || String(addressStr).trim() === '') return 'N/A';

  const rawParts = String(addressStr)
    .split(/[\r\n,]+/)
    .map(p => p.trim())
    .filter(p => p.length > 0 && !/^gst/i.test(p) && !/^cin/i.test(p) && !/^pan/i.test(p));

  if (rawParts.length === 0) return 'N/A';
  if (rawParts.length === 1) return rawParts[0];

  const parts = rawParts.map(p => p.replace(/^(pune)\s*[-–]?\s*(\d{6})$/i, (m, c, pin) => `${c} - ${pin}`));

  if (parts.length === 2) {
    return `${parts[0]}<br/>${parts[1]}`;
  }

  let splitIndex = parts.findIndex((p, idx) => 
    idx > 0 && /(?:pune|mumbai|delhi|bangalore|hyderabad|chennai|kolkata|nagpur|nashik|\b\d{6}\b)/i.test(p)
  );

  if (splitIndex <= 0 || splitIndex >= parts.length) {
    splitIndex = Math.ceil(parts.length / 2);
  }

  const line1 = parts.slice(0, splitIndex).join(', ');
  const line2 = parts.slice(splitIndex).join(', ');

  return `${line1}<br/>${line2}`;
};

/**
 * Determine whether a purchase order item is billed by weight (₹/KG) or by quantity (₹/NOS).
 * Rule: Shape-based raw materials with calculated physical weight are billed by weight (KG).
 * Bought-out components (BO-, fasteners, hardware, non-weight) are billed by quantity (NOS).
 */
const isLaserCuttingItem = (item) => {
  const lc = String((item && item.laser_cutting) || '').trim().toUpperCase();
  return !!lc && !['SELECT', 'NONE', 'NULL', 'UNDEFINED'].includes(lc);
};

const isItemWeightBased = (item) => {
  if (!item) return false;

  // Laser-cutting operation lines are billed on design qty (Nos) × rate, never by weight
  if (isLaserCuttingItem(item)) return false;

  // 1. Bought-out components / standard hardware are NEVER weight-billed
  const matType = (item.material_type || item.item_type || '').toUpperCase().trim();
  const itemCode = String(item.item_code || '').toUpperCase().trim();
  if (matType.includes('BOUGHT') || itemCode.startsWith('BO-')) {
    return false;
  }

  const nameAndDesc = `${item.material_name || ''} ${item.description || ''} ${item.item_name || ''} ${item.item_code || ''}`.toUpperCase();
  const BOUGHT_OUT_PATTERNS = [
    /\bWASHER\b/, /\bBOLT\b/, /\bSCREW\b/, /\bNUT\b/, /\bBEARING\b/,
    /\bFASTENER\b/, /\bOIL\b/, /\bLUBRICANT\b/, /\bGASKET\b/, /\bRIVET\b/, /\bSEAL\b/
  ];
  if (BOUGHT_OUT_PATTERNS.some(p => p.test(nameAndDesc)) && !item.shape_type && !item.shape_name) {
    return false;
  }

  // 2. Explicit shape type (PLATE, ROUND, PIPE, TUBE, ROD, SHEET, FLAT, ANGLE, CHANNEL, BAR, HEX, etc.)
  const shapeStr = String(item.shape_type || item.shape_name || '').toUpperCase().trim();
  const SHAPE_KEYWORDS = [
    'PLATE', 'ROUND', 'ROUND BAR', 'PIPE', 'TUBE', 'ROD', 'SHEET', 'FLAT', 'ANGLE', 'CHANNEL', 'BAR', 'HEX'
  ];
  const hasExplicitShape = !!(shapeStr || item.shape_id);
  const hasShapeInText = SHAPE_KEYWORDS.some(kw => new RegExp(`\\b${kw}\\b`, 'i').test(nameAndDesc) || nameAndDesc.includes(kw));

  // 3. Physical weight values
  const wpu = parseFloat(item.weight_per_unit || 0);
  const totW = parseFloat(item.total_weight || 0);
  const reqW = parseFloat(item.required_weight || 0);
  const qty = parseFloat(item.quantity || 0);
  const unitStr = String(item.unit || item.uom || '').trim().toUpperCase();

  const hasPhysicalWeight = totW > 0 || reqW > 0 || wpu > 0;

  // 4. Shape-based items with weight or in weight-bearing PO context
  if ((hasExplicitShape || hasShapeInText) && (hasPhysicalWeight || unitStr === 'KG' || qty > 0)) {
    return true;
  }

  // 5. If item unit is explicitly KG
  if (unitStr === 'KG') return true;

  // 6. If item group / material type is raw material with weight
  const isRaw = (item.item_group || '').toLowerCase().includes('raw') || matType.includes('RAW');
  if (isRaw && (hasPhysicalWeight || qty > 0)) {
    return true;
  }

  return false;
};

const getItemEffectiveBillingQuantity = (item, isDirectCompany = false) => {
  if (!item) return 0;

  if (isItemWeightBased(item)) {
    // 1. Explicit total_weight
    const totW = parseFloat(item.total_weight || 0);
    if (totW > 0) return totW;

    // 2. Explicit required_weight
    const reqW = parseFloat(item.required_weight || 0);
    if (reqW > 0) return reqW;

    const wpu = parseFloat(item.weight_per_unit || 0);
    const dQ = parseFloat(item.design_qty !== undefined && item.design_qty !== null ? item.design_qty : (item.planned_qty || 0));
    const q = parseFloat(item.quantity || 0);

    // 3. If quantity is different from piece designQty (e.g. 63.303 KG vs 3 NOS, 7.815 KG vs 3 NOS),
    // quantity represents the total physical weight in KG
    if (q > 0 && dQ > 0 && Math.abs(q - dQ) > 0.001) {
      return q;
    }

    // 4. If piece count × weight_per_unit gives physical weight (e.g. 1 NOS × 12.726 KG = 12.726 KG)
    if (wpu > 0 && dQ > 0) {
      return Number((dQ * wpu).toFixed(3));
    }

    // Fallback to item.quantity
    if (q > 0) return q;
  }

  // Non-weight-based (Bought out, piece-based)
  const dQ = parseFloat(item.design_qty !== undefined && item.design_qty !== null ? item.design_qty : (item.planned_qty || item.quantity || 0));
  return dQ > 0 ? dQ : (parseFloat(item.quantity) || 0);
};

const calculatePOItemAmount = (item, isDirectCompany = false) => {
  if (!item) return 0;
  const bQty = getItemEffectiveBillingQuantity(item, isDirectCompany);
  const rate = parseFloat(item.unit_rate !== undefined && item.unit_rate !== null ? item.unit_rate : (item.rate || 0));
  return Number((bQty * rate).toFixed(2));
};

/**
 * Helper to find the correct item_code from stock_balance by matching material name/type
 * if the provided item_code is missing or inconsistent.
 */
const getCorrectItemCode = async (item, connection) => {
  let itemCode = item.item_code || item.drawing_no;

  let materialName = item.material_name;
  if (materialName && materialName.trim().toLowerCase() === 'ss') {
    materialName = 'SS 304';
  }

  // 0. If we already have a specific item code that exists in stock_balance and matches the name, use it!
  if (itemCode && itemCode !== 'auto-generated') {
    const [existing] = await connection.query(
      `SELECT item_code, material_type FROM stock_balance 
       WHERE (item_code = ? OR drawing_no = ?) 
       AND LOWER(TRIM(material_name)) = LOWER(TRIM(?)) 
       LIMIT 1`,
      [itemCode, itemCode, materialName]
    );
    if (existing.length > 0) {
      // Update item type to match the existing one if needed
      if (existing[0].material_type) {
        item.material_type = existing[0].material_type;
      }
      return existing[0].item_code;
    }
  }

  if (materialName) {
    // 1. Try matching by name and material type
    const [sb] = await connection.query(
      `SELECT item_code FROM stock_balance 
       WHERE LOWER(TRIM(material_name)) = LOWER(TRIM(?)) 
       AND (material_type = ? OR UPPER(REPLACE(material_type, ' ', '_')) = UPPER(REPLACE(?, ' ', '_')))
       LIMIT 1`,
      [materialName, item.material_type, item.material_type]
    );

    if (sb.length > 0) {
      return sb[0].item_code;
    }

    // 2. If not found, try matching by name only (more flexible)
    const [sbNameOnly] = await connection.query(
      `SELECT item_code FROM stock_balance 
       WHERE LOWER(TRIM(material_name)) = LOWER(TRIM(?)) 
       LIMIT 1`,
      [materialName]
    );

    if (sbNameOnly.length > 0) {
      return sbNameOnly[0].item_code;
    }
  }

  // If we have an item code, return it as is if no match found in stock_balance
  if (itemCode && itemCode !== 'auto-generated') return itemCode;

  // 3. Fallback: Generate a standard item code using stockService logic if we have name/type
  if (materialName) {
    return await stockService.generateItemCode(materialName, item.material_type);
  }

  return null;
};

const generatePONumber = async () => {
  const currentYear = new Date().getFullYear();
  const prefix = `PO-${currentYear}-`;

  const [result] = await pool.query(
    `SELECT po_number FROM purchase_orders 
     WHERE po_number LIKE ? 
     ORDER BY po_number DESC LIMIT 1`,
    [`${prefix}%`]
  );

  let nextNumber = 1;
  if (result.length > 0) {
    const lastNumberStr = result[0].po_number.split('-').pop();
    const lastNumber = parseInt(lastNumberStr, 10);
    if (!isNaN(lastNumber)) {
      nextNumber = lastNumber + 1;
    }
  }

  const paddedCount = String(nextNumber).padStart(4, '0');
  return `${prefix}${paddedCount}`;
};

const previewPurchaseOrder = async (quotationId) => {
  const [quotation] = await pool.query(
    'SELECT q.*, so.project_name FROM quotations q LEFT JOIN sales_orders so ON so.id = q.sales_order_id WHERE q.id = ?',
    [quotationId]
  );

  if (!quotation.length) {
    throw new Error('Quotation not found');
  }

  const quote = quotation[0];
  let poNumber = await generatePONumber();

  if (quote.sales_order_id) {
    const [salesOrder] = await pool.query(
      'SELECT customer_po_id FROM sales_orders WHERE id = ?',
      [quote.sales_order_id]
    );

    if (salesOrder.length && salesOrder[0].customer_po_id) {
      const [customerPO] = await pool.query(
        'SELECT po_number FROM customer_pos WHERE id = ?',
        [salesOrder[0].customer_po_id]
      );

      if (customerPO.length && customerPO[0].po_number) {
        poNumber = customerPO[0].po_number;
      }
    }
  }

  return {
    poNumber,
    projectName: quote.project_name || 'Direct Procurement',
    totalAmount: quote.total_amount,
    vendorName: quote.vendor_name,
    notes: quote.notes,
    expectedDeliveryDate: quote.valid_until ? new Date(quote.valid_until).toISOString().split('T')[0] : ''
  };
};

const createPurchaseOrder = async (data, existingConnection = null) => {
  const { quotationId, mrId: providedMrId, expectedDeliveryDate, notes, poNumber: manualPoNumber, items: manualItems, vendorId, vendor_id, discount_type, discount_value, discount_amount, freight_charges } = data;
  const publicId = crypto.randomUUID();

  const connection = existingConnection || await pool.getConnection();
  const shouldManageConnection = !existingConnection;

  try {
    if (shouldManageConnection) {
      await connection.beginTransaction();
    }

    let finalVendorId = vendorId || vendor_id;
    let sales_order_id = null;
    let actualMrId = providedMrId;
    let total_amount = 0;
    let items = [];

    let actualExpectedDeliveryDate = expectedDeliveryDate;
    let quotationApprovalCode = null;

    if (quotationId) {
      // Row lock: two simultaneous "Create PO" clicks for the same quotation are serialised
      const [quotation] = await connection.query(
        'SELECT * FROM quotations WHERE id = ? FOR UPDATE',
        [quotationId]
      );

      if (!quotation.length) {
        throw new Error('Quotation not found');
      }

      const quote = quotation[0];

      // Only Admin-approved quotations (REVIEWED, shown as Approved) are eligible for a Purchase Order
      if (quote.status !== 'REVIEWED') {
        const error = new Error(`Quotation ${quote.quote_number} is not approved (status: ${quote.status}). Only Admin-approved quotations can be converted to a Purchase Order.`);
        error.statusCode = 400;
        error.status = 400;
        throw error;
      }

      // One Purchase Order per approved quotation (including its earlier versions)
      const [existingPO] = await connection.query(
        `SELECT po.po_number FROM purchase_orders po
         JOIN quotations q ON po.quotation_id = q.id
         WHERE q.id = ? OR (q.base_quote_number IS NOT NULL AND q.base_quote_number = ?)
         LIMIT 1`,
        [quote.id, quote.base_quote_number || quote.quote_number]
      );
      if (existingPO.length > 0) {
        const error = new Error(`A Purchase Order (${existingPO[0].po_number}) already exists for quotation ${quote.quote_number}.`);
        error.statusCode = 400;
        error.status = 400;
        throw error;
      }
      quotationApprovalCode = quote.approval_code || null;
      finalVendorId = quote.vendor_id;
      sales_order_id = quote.sales_order_id;
      actualMrId = providedMrId || quote.mr_id;
      total_amount = parseFloat(quote.grand_total) || parseFloat(quote.total_amount) || 0;

      if (!actualExpectedDeliveryDate && quote.valid_until) {
        actualExpectedDeliveryDate = new Date(quote.valid_until).toISOString().split('T')[0];
      }

      const [quoteItems] = await connection.query(
        `SELECT qi.*, soi.status as sales_order_item_status 
         FROM quotation_items qi
         LEFT JOIN sales_order_items soi ON (qi.drawing_no = soi.drawing_no OR qi.item_code = soi.item_code) AND soi.sales_order_id = ?
         WHERE qi.quotation_id = ? AND qi.is_selected = 1`,
        [quote.sales_order_id, quotationId]
      );
      items = quoteItems.map(item => {
        const qty = parseFloat(item.quantity) || 0;
        const designQty = parseFloat(item.design_qty) || qty;
        const rate = parseFloat(item.unit_rate) || 0;
        
        const lcRaw = String(item.laser_cutting || '').trim().toUpperCase();
        const hasLaserCutting = lcRaw && !['SELECT', 'NONE', 'NULL', 'UNDEFINED', ''].includes(lcRaw);
        const baseQty = hasLaserCutting ? designQty : qty;
        const amount = Number((baseQty * rate).toFixed(2));
        const cgstPercent = parseFloat(item.cgst_percent) || 9;
        const sgstPercent = parseFloat(item.sgst_percent) || 9;
        const cgstAmount = Number(((amount * cgstPercent) / 100).toFixed(2));
        const sgstAmount = Number(((amount * sgstPercent) / 100).toFixed(2));
        const totalItemAmount = Number((amount + cgstAmount + sgstAmount).toFixed(2));

        return {
          ...item,
          quantity: qty,
          design_qty: designQty,
          planned_qty: parseFloat(item.planned_qty) || designQty || 0,
          unit_rate: rate,
          amount: amount,
          cgst_percent: cgstPercent,
          cgst_amount: cgstAmount,
          sgst_percent: sgstPercent,
          sgst_amount: sgstAmount,
          total_amount: totalItemAmount,
          length: item.length || 0,
          width: item.width || 0,
          thickness: item.thickness || 0,
          diameter: item.diameter || 0,
          outer_diameter: item.outer_diameter || 0,
          density: item.density || 0,
          weight_per_unit: item.weight_per_unit || 0,
          laser_cutting: item.laser_cutting || null
        };
      });
      total_amount = items.reduce((sum, item) => Number(sum) + (Number(item.total_amount) || 0), 0);
    } else if (actualMrId) {
      // Create PO from Material Request
      const [mr] = await connection.query('SELECT * FROM material_requests WHERE id = ?', [actualMrId]);
      if (!mr.length) throw new Error('Material Request not found');

      const mrData = mr[0];
      let planId = null;
      if (mrData.notes && mrData.notes.includes('Generated from Production Plan')) {
        const match = mrData.notes.match(/Generated from Production Plan (PP-[^ ]+)/);
        if (match) {
          const planCode = match[1];
          const [plans] = await connection.query('SELECT id FROM production_plans WHERE plan_code = ?', [planCode]);
          if (plans.length > 0) planId = plans[0].id;
        }
      }

      const [mrItems] = await connection.query(`
        SELECT mri.*, sb.valuation_rate,
               mri.length, mri.width, mri.thickness, mri.diameter, mri.outer_diameter, mri.density, mri.weight_per_unit,
               COALESCE(NULLIF(TRIM(mri.shape_type), ''), shape_lookup.shape_name,
                 (SELECT MAX(s2.name) FROM stock_balance sb2 JOIN shapes s2 ON s2.id = sb2.shape_id
                   WHERE sb2.item_code = mri.item_code
                     AND ABS(COALESCE(sb2.length, 0) - COALESCE(mri.length, 0)) < 0.0001 AND ABS(COALESCE(sb2.width, 0) - COALESCE(mri.width, 0)) < 0.0001
                     AND ABS(COALESCE(sb2.thickness, 0) - COALESCE(mri.thickness, 0)) < 0.0001 AND ABS(COALESCE(sb2.diameter, 0) - COALESCE(mri.diameter, 0)) < 0.0001
                     AND ABS(COALESCE(sb2.outer_diameter, 0) - COALESCE(mri.outer_diameter, 0)) < 0.0001
                   HAVING COUNT(DISTINCT sb2.shape_id) = 1)) as shape_type,
               COALESCE(
                 (SELECT MAX(bom_cost) FROM sales_order_items soi WHERE (soi.item_code = mri.item_code OR soi.drawing_no = mri.item_code) AND soi.bom_cost > 0),
                 (SELECT MAX(rate) FROM production_plan_materials ppm WHERE ppm.plan_id = ? AND ppm.item_code = mri.item_code AND ppm.rate > 0),
                 (SELECT MAX(rate) FROM production_plan_sub_assemblies psa WHERE psa.plan_id = ? AND psa.item_code = mri.item_code AND psa.rate > 0),
                 (SELECT MAX(rate) FROM production_plan_items ppi WHERE ppi.plan_id = ? AND ppi.item_code = mri.item_code AND ppi.rate > 0),
                 (SELECT MAX(rate) FROM sales_order_item_materials som WHERE (som.item_code = mri.item_code OR som.drawing_no = mri.item_code) AND som.rate > 0),
                 (SELECT MAX(rate) FROM sales_order_item_components soc WHERE (soc.component_code = mri.item_code OR soc.drawing_no = mri.item_code) AND soc.rate > 0),
                 mri.unit_rate
               ) as bom_rate
        FROM material_request_items mri
        LEFT JOIN (SELECT item_code, MAX(valuation_rate) as valuation_rate, MAX(shape_id) as shape_id FROM stock_balance GROUP BY item_code) sb ON mri.item_code = sb.item_code
        LEFT JOIN (
            SELECT som.material_name, som.length, som.width, som.thickness, som.diameter, som.outer_diameter,
                   MAX(s.name) as shape_name
            FROM sales_order_item_materials som
            LEFT JOIN shapes s ON som.shape_id = s.id
            WHERE s.id IS NOT NULL
            GROUP BY som.material_name, som.length, som.width, som.thickness, som.diameter, som.outer_diameter
        ) shape_lookup ON (
            LOWER(TRIM(REPLACE(mri.item_name, '\t', ''))) = LOWER(TRIM(REPLACE(shape_lookup.material_name, '\t', '')))
            AND ABS(COALESCE(mri.length, 0) - COALESCE(shape_lookup.length, 0)) < 0.0001
            AND ABS(COALESCE(mri.width, 0) - COALESCE(shape_lookup.width, 0)) < 0.0001
            AND ABS(COALESCE(mri.thickness, 0) - COALESCE(shape_lookup.thickness, 0)) < 0.0001
            AND ABS(COALESCE(mri.diameter, 0) - COALESCE(shape_lookup.diameter, 0)) < 0.0001
            AND ABS(COALESCE(mri.outer_diameter, 0) - COALESCE(shape_lookup.outer_diameter, 0)) < 0.0001
        )
        WHERE mri.mr_id = ?
      `, [planId, planId, planId, actualMrId]);

      items = mrItems.map(item => {
        const qty = parseFloat(item.quantity) || 0;
        const designQty = parseFloat(item.design_qty) || qty;
        const rate = parseFloat(item.bom_rate || item.unit_rate || item.valuation_rate) || 0;
        const amount = qty * rate;
        const cgstPercent = 9;
        const sgstPercent = 9;
        const cgstAmount = (amount * cgstPercent) / 100;
        const sgstAmount = (amount * sgstPercent) / 100;
        const totalItemAmount = amount + cgstAmount + sgstAmount;

        return {
          ...item,
          design_qty: designQty,
          planned_qty: parseFloat(item.planned_qty) || designQty || 0,
          quantity: qty,
          description: item.item_name || item.description,
          material_name: item.item_name || item.material_name,
          material_type: item.item_type || item.material_type,
          drawing_no: item.drawing_no || null,
          drawing_id: item.drawing_id || null,
          unit: item.uom || item.unit || 'NOS',
          unit_rate: rate,
          amount: amount,
          cgst_percent: cgstPercent,
          cgst_amount: cgstAmount,
          sgst_percent: sgstPercent,
          sgst_amount: sgstAmount,
          total_amount: totalItemAmount,
          length: item.length || 0,
          width: item.width || 0,
          thickness: item.thickness || 0,
          diameter: item.diameter || 0,
          outer_diameter: item.outer_diameter || 0,
          density: item.density || 0,
          weight_per_unit: item.weight_per_unit || 0
        };
      });

      total_amount = items.reduce((sum, item) => Number(sum) + (Number(item.total_amount) || 0), 0);
    } else {
      // Manual PO
      if (!finalVendorId) throw new Error('Vendor is required for manual PO');
      if (!manualItems || manualItems.length === 0) throw new Error('Items are required for manual PO');

      items = manualItems.map(item => {
        const qty = parseFloat(item.quantity) || 0;
        const designQty = parseFloat(item.design_qty) || qty;
        const rate = parseFloat(item.rate || item.unit_rate) || 0;
        const amount = qty * rate;
        const cgstPercent = item.cgst_percent || 9;
        const sgstPercent = item.sgst_percent || 9;
        const cgstAmount = (amount * cgstPercent) / 100;
        const sgstAmount = (amount * sgstPercent) / 100;
        const totalItemAmount = amount + cgstAmount + sgstAmount;
        return {
          ...item,
          quantity: qty,
          design_qty: designQty,
          planned_qty: parseFloat(item.planned_qty) || designQty || 0,
          unit_rate: rate,
          amount: amount,
          cgst_percent: cgstPercent,
          cgst_amount: cgstAmount,
          sgst_percent: sgstPercent,
          sgst_amount: sgstAmount,
          total_amount: totalItemAmount,
          length: item.length || 0,
          width: item.width || 0,
          thickness: item.thickness || 0,
          diameter: item.diameter || 0,
          outer_diameter: item.outer_diameter || 0,
          density: item.density || 0,
          weight_per_unit: item.weight_per_unit || 0
        };
      });
      total_amount = items.reduce((sum, item) => Number(sum) + (Number(item.total_amount) || 0), 0);
    }

    let poNumber = manualPoNumber;

    if (!poNumber) {
      poNumber = await generatePONumber();
    }

    const poStatus = (actualMrId && !finalVendorId) ? 'PO_REQUEST' : 'DRAFT';
    const discType = discount_type || 'AMOUNT';
    const discVal = parseFloat(discount_value) || 0;
    
    // Calculate subtotal and discount amount
    const subtotal = items.reduce((sum, item) => sum + (parseFloat(item.amount) || 0), 0);
    let discAmt = parseFloat(discount_amount) || 0;
    if (discType === 'PERCENTAGE') {
      discAmt = Number(((subtotal * discVal) / 100).toFixed(2));
    } else {
      if (!discAmt && discVal > 0) {
        discAmt = Number(Math.min(discVal, subtotal).toFixed(2));
      } else {
        discAmt = Number(Math.min(discAmt, subtotal).toFixed(2));
      }
    }

    // Loading / Forwarding / Transport charges: taxed with the goods (Taxable = Subtotal − Discount + Charges)
    const freightAmt = Math.max(0, Number((parseFloat(freight_charges) || 0).toFixed(2)));
    const taxableAmount = Number((Math.max(0, subtotal - discAmt) + freightAmt).toFixed(2));
    const cgstTotal = Number((taxableAmount * 0.09).toFixed(2));
    const sgstTotal = Number((taxableAmount * 0.09).toFixed(2));
    const actualTotalAmount = Number((taxableAmount + cgstTotal + sgstTotal).toFixed(2));

    const [result] = await connection.execute(
      `INSERT INTO purchase_orders (po_number, public_id, quotation_id, mr_id, vendor_id, sales_order_id, status, total_amount, expected_delivery_date, notes, discount_type, discount_value, discount_amount, freight_charges)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        poNumber,
        publicId,
        quotationId || null,
        actualMrId || null,
        finalVendorId || null,
        sales_order_id || null,
        poStatus,
        actualTotalAmount,
        actualExpectedDeliveryDate || null,
        notes || null,
        discType,
        discVal,
        discAmt,
        freightAmt
      ]
    );

    const poId = result.insertId;

    // Keep the Admin Approval Reference Code of the source quotation on the PO
    if (quotationApprovalCode) {
      await connection.execute(
        'UPDATE purchase_orders SET quotation_approval_code = ? WHERE id = ?',
        [quotationApprovalCode, poId]
      );
    }

    if (actualMrId) {
      await connection.execute(
        'UPDATE material_requests SET linked_po_id = ?, linked_po_number = ?, status = ? WHERE id = ?',
        [poId, poNumber, 'PROCESSING', actualMrId]
      );
    }

    const parentDrawingNo = await getParentDrawingNumber(connection, { quotation_id: quotationId, sales_order_id: sales_order_id, mr_id: actualMrId });

    if (items.length > 0) {
      for (const item of items) {
        if (item.sales_order_item_status === 'Rejected') continue;

        const qty = parseFloat(item.quantity) || 0;
        const designQty = parseFloat(item.design_qty) || qty;
        const rate = parseFloat(item.unit_rate || item.rate) || 0;
        
        const lcRaw = String(item.laser_cutting || '').trim().toUpperCase();
        const hasLaserCutting = lcRaw && !['SELECT', 'NONE', 'NULL', 'UNDEFINED', ''].includes(lcRaw);
        const baseQty = hasLaserCutting ? designQty : qty;
        const amount = item.amount !== undefined ? parseFloat(item.amount) : Number((baseQty * rate).toFixed(2));
        const cgstPercent = parseFloat(item.cgst_percent) || 0;
        const sgstPercent = parseFloat(item.sgst_percent) || 0;
        const cgstAmount = parseFloat(item.cgst_amount) || (amount * cgstPercent) / 100;
        const sgstAmount = parseFloat(item.sgst_amount) || (amount * sgstPercent) / 100;

        // Force numeric calculation to avoid string concatenation
        const totalItemAmount = Number((amount + cgstAmount + sgstAmount).toFixed(2));

        const correctedItemCode = await getCorrectItemCode(item, connection);

        await connection.execute(
          `INSERT INTO purchase_order_items (
            purchase_order_id, item_code, description, design_qty, quantity, planned_qty, unit, unit_rate, amount,
            cgst_percent, cgst_amount, sgst_percent, sgst_amount, total_amount,
            material_name, material_type, drawing_no, drawing_id,
            length, width, thickness, diameter, outer_diameter, density, weight_per_unit, shape_type, item_note
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            poId,
            correctedItemCode,
            item.description || null,
            (parseFloat(item.design_qty) || qty),
            qty,
            parseFloat(item.planned_qty) || parseFloat(item.design_qty) || qty,
            item.unit || item.uom || 'NOS',
            rate,
            amount,
            cgstPercent,
            cgstAmount,
            sgstPercent,
            sgstAmount,
            totalItemAmount,
            item.material_name || null,
            item.material_type || null,
            (() => {
              let targetDrawingNo = item.drawing_no;
              if (targetDrawingNo) {
                const isItemCodePattern = /^(RM-|OTH-|SFG-|FG-|GEN-|CAT-)/i.test(targetDrawingNo);
                if (isItemCodePattern) {
                  targetDrawingNo = null;
                }
              }
              return targetDrawingNo || parentDrawingNo || null;
            })(),
            item.drawing_id || null,
            item.length || 0,
            item.width || 0,
            item.thickness || 0,
            item.diameter || 0,
            item.outer_diameter || 0,
            item.density || 0,
            item.weight_per_unit || 0,
            item.shape_type || item.shape_name || item.shape || null,
            cleanPoNote(item.item_note) // quotation line Description → PO line remark
          ]
        );
      }
    }

    if (actualTotalAmount !== total_amount) {
      await connection.execute(
        'UPDATE purchase_orders SET total_amount = ? WHERE id = ?',
        [actualTotalAmount, poId]
      );
    }

    if (sales_order_id) {
      await connection.execute(
        'UPDATE sales_orders SET status = ? WHERE id = ?',
        ['MATERIAL_PURCHASE_IN_PROGRESS', sales_order_id]
      );
    }

    if (shouldManageConnection) {
      await connection.commit();
    }
    return { id: poId, po_number: poNumber };
  } catch (error) {
    if (shouldManageConnection) {
      await connection.rollback();
    }
    throw error;
  } finally {
    if (shouldManageConnection) {
      connection.release();
    }
  }
};

const createDirectCompanyPurchaseOrder = async (data) => {
  const {
    companyId,
    companyName,
    vendorId,
    poNumber: inputPoNumber,
    customerPoNo,
    customer_po_no,
    invoice_url,
    orderDate,
    expectedDeliveryDate,
    notes,
    items,
    discount_type,
    discount_value,
    discount_amount,
    freight_charges,
    currency
  } = data;

  const finalCustomerPoNo = (customerPoNo || customer_po_no) ? String(customerPoNo || customer_po_no).trim() : null;
  const finalInvoiceUrl = invoice_url ? String(invoice_url).trim() : null;

  const resolvedCompanyName = companyName ? String(companyName).trim() : (typeof companyId === 'string' && isNaN(parseInt(companyId)) ? String(companyId).trim() : null);
  const parsedCompanyId = companyId && !isNaN(parseInt(companyId)) ? parseInt(companyId) : null;

  if (!parsedCompanyId && !resolvedCompanyName) {
    throw new Error('Company is required for Direct Purchase Order');
  }
  if (!vendorId) throw new Error('Supplier is required for Direct Purchase Order');
  if (!items || !Array.isArray(items) || items.length === 0) {
    throw new Error('At least one item is required for Direct Purchase Order');
  }

  for (const item of items) {
    if (!item.item_code) throw new Error('Item code is required for all items');
    const qty = parseFloat(item.quantity) || 0;
    if (qty <= 0) throw new Error(`Quantity must be greater than 0 for item ${item.item_code}`);
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    let finalCompanyId = parsedCompanyId;
    if (!finalCompanyId && resolvedCompanyName) {
      const [existing] = await connection.execute(
        'SELECT id FROM companies WHERE LOWER(company_name) = LOWER(?) LIMIT 1',
        [resolvedCompanyName]
      );
      if (existing.length > 0) {
        finalCompanyId = existing[0].id;
      } else {
        const code = resolvedCompanyName.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8).padEnd(4, 'X');
        const [compRes] = await connection.execute(
          `INSERT INTO companies (company_code, company_name, status) VALUES (?, ?, 'ACTIVE')`,
          [code, resolvedCompanyName]
        );
        finalCompanyId = compRes.insertId;
      }
    }

    let poNumber = (inputPoNumber && String(inputPoNumber).trim()) ? String(inputPoNumber).trim() : '';
    if (!poNumber) {
      poNumber = await generatePONumber();
    } else {
      const [existingPO] = await connection.execute(
        'SELECT id FROM purchase_orders WHERE po_number = ? LIMIT 1',
        [poNumber]
      );
      if (existingPO.length > 0) {
        throw new Error(`PO Number "${poNumber}" already exists. Please enter a unique PO number.`);
      }
    }
    const publicId = crypto.randomUUID();

    const formattedItems = items.map(item => {
      const qty = parseFloat(item.quantity) || 0;
      const rate = parseFloat(item.rate || item.unit_rate) || 0;
      const amount = calculatePOItemAmount(item);
      const cgstPercent = parseFloat(item.cgst_percent ?? 9);
      const sgstPercent = parseFloat(item.sgst_percent ?? 9);
      const cgstAmount = Number(((amount * cgstPercent) / 100).toFixed(2));
      const sgstAmount = Number(((amount * sgstPercent) / 100).toFixed(2));
      const totalAmount = Number((amount + cgstAmount + sgstAmount).toFixed(2));

      return {
        item_code: item.item_code,
        material_name: item.material_name || item.description || item.item_code,
        description: item.description || item.material_name || item.item_code,
        drawing_no: item.drawing_no ? String(item.drawing_no).trim() : null,
        shape_type: item.shape_type ? String(item.shape_type).trim() : null,
        design_qty: parseFloat(item.design_qty !== undefined && item.design_qty !== null ? item.design_qty : item.quantity) || 0,
        quantity: qty,
        unit: item.unit || item.uom || 'NOS',
        unit_rate: rate,
        amount: amount,
        cgst_percent: cgstPercent,
        cgst_amount: cgstAmount,
        sgst_percent: sgstPercent,
        sgst_amount: sgstAmount,
        total_amount: totalAmount,
        length: parseFloat(item.length) || 0,
        width: parseFloat(item.width) || 0,
        thickness: parseFloat(item.thickness) || 0,
        diameter: parseFloat(item.diameter) || 0,
        outer_diameter: parseFloat(item.outer_diameter) || 0,
        density: parseFloat(item.density) || 0,
        weight_per_unit: parseFloat(item.weight_per_unit) || 0,
        item_note: item.item_note || null
      };
    });

    const subtotal = formattedItems.reduce((sum, i) => sum + i.amount, 0);
    const discType = discount_type || 'AMOUNT';
    const discVal = parseFloat(discount_value) || 0;
    let discAmt = parseFloat(discount_amount) || 0;

    if (discType === 'PERCENTAGE') {
      discAmt = Number(((subtotal * discVal) / 100).toFixed(2));
    } else if (discVal > 0) {
      discAmt = Number(Math.min(discVal, subtotal).toFixed(2));
    }

    // Loading / Forwarding / Transport charges: taxed with the goods (Taxable = Subtotal − Discount + Charges)
    const freightAmt = Math.max(0, Number((parseFloat(freight_charges) || 0).toFixed(2)));
    const taxableAmount = Math.max(0, subtotal - discAmt) + freightAmt;
    const cgstTotal = Number((taxableAmount * 0.09).toFixed(2));
    const sgstTotal = Number((taxableAmount * 0.09).toFixed(2));
    const actualTotalAmount = Number((taxableAmount + cgstTotal + sgstTotal).toFixed(2));

    const createdAtValue = (orderDate && !isNaN(new Date(orderDate).getTime()))
      ? new Date(`${orderDate}T12:00:00`)
      : new Date();

    const [result] = await connection.execute(
      `INSERT INTO purchase_orders (
        po_number, public_id, po_type, company_id, vendor_id, 
        quotation_id, mr_id, sales_order_id, status, total_amount, 
        expected_delivery_date, notes, discount_type, discount_value, discount_amount, freight_charges,
        customer_po_no, invoice_url, created_at
      ) VALUES (?, ?, 'DIRECT_COMPANY', ?, ?, NULL, NULL, NULL, 'DRAFT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        poNumber,
        publicId,
        finalCompanyId,
        vendorId,
        actualTotalAmount,
        expectedDeliveryDate || null,
        notes || null,
        discType,
        discVal,
        discAmt,
        freightAmt,
        finalCustomerPoNo,
        finalInvoiceUrl,
        createdAtValue
      ]
    );

    const poId = result.insertId;

    for (const item of formattedItems) {
      await connection.execute(
        `INSERT INTO purchase_order_items (
          purchase_order_id, item_code, description, material_name, drawing_no,
          design_qty, planned_qty, quantity, unit, unit_rate, amount, cgst_percent, cgst_amount, 
          sgst_percent, sgst_amount, total_amount, length, width, thickness, 
          diameter, outer_diameter, density, weight_per_unit, shape_type, item_note, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`,
        [
          poId,
          item.item_code,
          item.description,
          item.material_name,
          item.drawing_no || null,
          item.design_qty,
          item.design_qty,
          item.quantity,
          item.unit,
          item.unit_rate,
          item.amount,
          item.cgst_percent,
          item.cgst_amount,
          item.sgst_percent,
          item.sgst_amount,
          item.total_amount,
          item.length,
          item.width,
          item.thickness,
          item.diameter,
          item.outer_diameter,
          item.density,
          item.weight_per_unit,
          item.shape_type || null,
          cleanPoNote(item.item_note)
        ]
      );
    }

    await connection.commit();
    return { id: poId, po_number: poNumber, status: 'DRAFT', po_type: 'DIRECT_COMPANY' };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const getPurchaseOrders = async (filters = {}) => {
  let query = `
    SELECT
      po.*,
      v.vendor_name,
      v.email as vendor_email,
      mr.mr_number,
      (SELECT u_pa.username FROM users u_pa WHERE u_pa.id = po.approved_by) AS po_approved_by_name,
      (SELECT h.action FROM po_approval_history h WHERE h.po_id = po.id ORDER BY h.id DESC LIMIT 1) AS po_last_approval_action,
      (
        SELECT COUNT(DISTINCT sales_order_id)
        FROM purchase_order_items
        WHERE purchase_order_id = po.id AND sales_order_id IS NOT NULL
      ) as project_count,
      (
        SELECT GROUP_CONCAT(DISTINCT so.project_name ORDER BY so.project_name SEPARATOR ', ')
        FROM purchase_order_items poi_p
        JOIN sales_orders so ON poi_p.sales_order_id = so.id
        WHERE poi_p.purchase_order_id = po.id
      ) as merged_project_names,
      (
        SELECT COALESCE(
          -- 1. From the production plan of the quotation
          (
            SELECT COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code)
            FROM production_plan_items ppi_dr
            LEFT JOIN sales_order_items soi ON ppi_dr.sales_order_item_id = soi.id
            LEFT JOIN order_items oi ON ppi_dr.sales_order_item_id = oi.id AND ppi_dr.sales_order_id = oi.order_id
            JOIN material_requests mr ON mr.plan_id = ppi_dr.plan_id
            JOIN quotations q ON q.mr_id = mr.id
            WHERE q.id = po.quotation_id
            AND NOT (COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code) LIKE 'RM-%' OR COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code) LIKE 'OTH-%' OR COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code) LIKE 'SFG-%' OR COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code) LIKE 'FG-%')
            LIMIT 1
          ),
          -- 2. From production plan of quotation via bom_no
          (
            SELECT pp.bom_no
            FROM production_plans pp
            JOIN material_requests mr ON mr.plan_id = pp.id
            JOIN quotations q ON q.mr_id = mr.id
            WHERE q.id = po.quotation_id
            AND NOT (pp.bom_no LIKE 'RM-%' OR pp.bom_no LIKE 'OTH-%' OR pp.bom_no LIKE 'SFG-%' OR pp.bom_no LIKE 'FG-%')
            LIMIT 1
          ),
          -- 3. From sales order items of quotation
          (
            SELECT soi.drawing_no 
            FROM sales_order_items soi 
            JOIN quotations q ON q.sales_order_id = soi.sales_order_id
            WHERE q.id = po.quotation_id
            AND NOT (soi.drawing_no LIKE 'RM-%' OR soi.drawing_no LIKE 'OTH-%' OR soi.drawing_no LIKE 'SFG-%' OR soi.drawing_no LIKE 'FG-%')
            LIMIT 1
          ),
          -- 4. From production plan of MR
          (
            SELECT COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code)
            FROM production_plan_items ppi_dr
            LEFT JOIN sales_order_items soi ON ppi_dr.sales_order_item_id = soi.id
            LEFT JOIN order_items oi ON ppi_dr.sales_order_item_id = oi.id AND ppi_dr.sales_order_id = oi.order_id
            JOIN material_requests mr ON mr.plan_id = ppi_dr.plan_id
            WHERE mr.id = po.mr_id
            AND NOT (COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code) LIKE 'RM-%' OR COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code) LIKE 'OTH-%' OR COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code) LIKE 'SFG-%' OR COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code) LIKE 'FG-%')
            LIMIT 1
          ),
          (
            SELECT pp.bom_no
            FROM production_plans pp
            JOIN material_requests mr ON mr.plan_id = pp.id
            WHERE mr.id = po.mr_id
            AND NOT (pp.bom_no LIKE 'RM-%' OR pp.bom_no LIKE 'OTH-%' OR pp.bom_no LIKE 'SFG-%' OR pp.bom_no LIKE 'FG-%')
            LIMIT 1
          ),
          -- 5. From sales order items linked to PO
          (
            SELECT soi.drawing_no 
            FROM sales_order_items soi 
            WHERE soi.sales_order_id = po.sales_order_id 
            AND NOT (soi.drawing_no LIKE 'RM-%' OR soi.drawing_no LIKE 'OTH-%' OR soi.drawing_no LIKE 'SFG-%' OR soi.drawing_no LIKE 'FG-%')
            LIMIT 1
          ),
          -- 6. Fallback to existing po drawing_no
          (
            SELECT TRIM(drawing_no)
            FROM purchase_order_items
            WHERE purchase_order_id = po.id
            AND NOT (drawing_no LIKE 'RM-%' OR drawing_no LIKE 'OTH-%' OR drawing_no LIKE 'SFG-%' OR drawing_no LIKE 'FG-%')
            LIMIT 1
          )
        )
      ) as drawing_no,
      COALESCE(
        (
          SELECT GROUP_CONCAT(DISTINCT poi_fg.description ORDER BY poi_fg.description SEPARATOR ', ')
          FROM purchase_order_items poi_fg
          WHERE poi_fg.purchase_order_id = po.id AND poi_fg.description IS NOT NULL AND poi_fg.description != ''
        ),
        (
          SELECT ppi_inner.description 
          FROM material_requests mr_inner 
          JOIN production_plans pp_inner ON mr_inner.plan_id = pp_inner.id 
          JOIN production_plan_items ppi_inner ON pp_inner.id = ppi_inner.plan_id 
          WHERE mr_inner.id = po.mr_id 
          LIMIT 1
        ),
        (
          SELECT soi_inner.description 
          FROM sales_order_items soi_inner 
          WHERE soi_inner.sales_order_id = po.sales_order_id 
          LIMIT 1
        )
      ) as finished_good,
      COALESCE(
        IF(po.po_type = 'DIRECT_COMPANY', 'Direct Purchase', NULL),
        (
          SELECT so.project_name 
          FROM sales_orders so
          WHERE so.id = po.sales_order_id AND so.is_sales_order = 1
        ),
        (
          SELECT o.project_name 
          FROM orders o
          WHERE o.id = po.sales_order_id AND o.source_type = 'DIRECT'
        ),
        (
          SELECT so.project_name 
          FROM material_requests mr_inner
          JOIN production_plans pp ON mr_inner.plan_id = pp.id
          LEFT JOIN (
            SELECT plan_id, sales_order_item_id FROM production_plan_items
            WHERE id IN (SELECT MIN(id) FROM production_plan_items GROUP BY plan_id)
          ) ppi ON pp.id = ppi.plan_id
          LEFT JOIN sales_order_items soi ON ppi.sales_order_item_id = soi.id
          LEFT JOIN sales_orders so ON (
            (soi.id IS NOT NULL AND soi.sales_order_id = so.id) OR
            (soi.id IS NULL AND pp.sales_order_id = so.id)
          )
          WHERE mr_inner.id = po.mr_id LIMIT 1
        ),
        (
          SELECT o.project_name 
          FROM material_requests mr_inner
          JOIN production_plans pp ON mr_inner.plan_id = pp.id
          JOIN orders o ON pp.sales_order_id = o.id AND o.source_type = 'DIRECT'
          WHERE mr_inner.id = po.mr_id LIMIT 1
        ),
        (
          SELECT so.project_name 
          FROM material_requests mr_inner
          JOIN sales_orders so ON mr_inner.notes LIKE CONCAT('%', so.project_name, '%')
          WHERE mr_inner.id = po.mr_id LIMIT 1
        ),
        (
          SELECT so.project_name 
          FROM material_requests mr_inner
          JOIN sales_orders so ON mr_inner.notes REGEXP CONCAT('SO-[0-9]{4}-', LPAD(so.id, 4, '0'))
          WHERE mr_inner.id = po.mr_id LIMIT 1
        ),
        'Stock/Internal'
      ) as project_name,
      COALESCE(
        (
          SELECT c_dir.company_name 
          FROM companies c_dir 
          WHERE c_dir.id = po.company_id
        ),
        (
          SELECT c.company_name 
          FROM companies c 
          JOIN orders o ON c.id = o.client_id 
          WHERE o.id = po.sales_order_id
        ),
        (
          SELECT c3.company_name 
          FROM material_requests mr_inner
          JOIN production_plans pp ON mr_inner.plan_id = pp.id
          JOIN orders o ON pp.sales_order_id = o.id
          JOIN companies c3 ON o.client_id = c3.id
          WHERE mr_inner.id = po.mr_id LIMIT 1
        ),
        (
          SELECT c.company_name 
          FROM companies c 
          JOIN sales_orders so ON c.id = so.company_id 
          WHERE so.id = po.sales_order_id
        ),
        (
          SELECT c2.company_name 
          FROM material_requests mr_inner
          JOIN production_plans pp ON mr_inner.plan_id = pp.id
          LEFT JOIN (
            SELECT plan_id, sales_order_item_id FROM production_plan_items
            WHERE id IN (SELECT MIN(id) FROM production_plan_items GROUP BY plan_id)
          ) ppi ON pp.id = ppi.plan_id
          LEFT JOIN sales_order_items soi ON ppi.sales_order_item_id = soi.id
          LEFT JOIN sales_orders so ON (
            (soi.id IS NOT NULL AND soi.sales_order_id = so.id) OR
            (soi.id IS NULL AND pp.sales_order_id = so.id)
          )
          LEFT JOIN companies c2 ON so.company_id = c2.id
          WHERE mr_inner.id = po.mr_id LIMIT 1
        ),
        'Internal'
      ) as company_name,
      -- Customer PO No (display only): saved value, own MR, or source quotations of a merged RFQ
      COALESCE(
        NULLIF(TRIM(po.customer_po_no), ''),
        (SELECT cpl.po_number FROM material_requests mrl JOIN production_plans ppl ON mrl.plan_id = ppl.id JOIN orders ol ON ppl.sales_order_id = ol.id JOIN customer_pos cpl ON ol.quotation_id = cpl.id WHERE mrl.id = po.mr_id LIMIT 1),
        (SELECT GROUP_CONCAT(DISTINCT TRIM(cpq.po_number) SEPARATOR ', ')
         FROM quotations sq
         JOIN material_requests mrq ON mrq.id = sq.mr_id
         JOIN production_plans ppq ON ppq.id = mrq.plan_id
         JOIN orders oq ON oq.id = ppq.sales_order_id
         JOIN customer_pos cpq ON cpq.id = oq.quotation_id
         WHERE po.quotation_id IS NOT NULL
           AND (sq.merged_into_quotation_id = po.quotation_id
             OR sq.id IN (SELECT qi.source_quotation_id FROM quotation_items qi WHERE qi.quotation_id = po.quotation_id AND qi.source_quotation_id IS NOT NULL)))
      ) as customer_po_display,
      COUNT(poi.id) as items_count,
      IFNULL(SUM(poi.quantity), 0) as total_quantity,
      (SELECT IFNULL(SUM(gi.accepted_qty), 0) 
       FROM grn_items gi 
       JOIN purchase_order_items poi2 ON gi.po_item_id = poi2.id 
       WHERE poi2.purchase_order_id = po.id 
       AND gi.status IN ('RECEIVED', 'EXCESS_ACCEPTED', 'Approved ', 'APPROVED', 'PASSED', 'ACCEPTED', 'SHORTAGE')) as accepted_quantity
    FROM purchase_orders po
    LEFT JOIN vendors v ON v.id = po.vendor_id
    LEFT JOIN material_requests mr ON mr.id = po.mr_id
    LEFT JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
    WHERE 1=1
  `;
  const params = [];

  if (filters.status) {
    query += ' AND po.status = ?';
    params.push(filters.status);
  }

  if (filters.vendorId) {
    query += ' AND po.vendor_id = ?';
    params.push(filters.vendorId);
  }

  if (filters.storeAcceptanceStatus) {
    query += ' AND po.store_acceptance_status = ?';
    params.push(filters.storeAcceptanceStatus);
  }

  query += ' GROUP BY po.id ORDER BY po.created_at DESC';

  const [pos] = await pool.query(query, params);

  if (pos.length > 0) {
    const poIds = pos.map(p => p.id);
    const [items] = await pool.query(
      `SELECT 
        poi.id, poi.purchase_order_id, poi.item_code, poi.description, poi.design_qty, poi.planned_qty,
        poi.quantity, poi.unit, poi.unit_rate, poi.amount, poi.cgst_percent, poi.cgst_amount,
        poi.sgst_percent, poi.sgst_amount, poi.total_amount, poi.material_name, poi.material_type,
        poi.drawing_id, poi.length, poi.width, poi.thickness, poi.diameter, poi.outer_diameter,
        poi.density, poi.weight_per_unit, poi.shape_type, poi.shape_type as shape_name, poi.item_note,
        COALESCE(
          (
            SELECT qi.laser_cutting
            FROM quotation_items qi
            JOIN quotations q ON qi.quotation_id = q.id
            JOIN purchase_orders po_sub ON po_sub.quotation_id = q.id
            WHERE po_sub.id = poi.purchase_order_id
            AND (
              (poi.source_po_item_id IS NOT NULL AND qi.id = poi.source_po_item_id)
              OR (LOWER(TRIM(qi.material_name)) = LOWER(TRIM(poi.material_name)) AND ABS(COALESCE(qi.design_qty, 0) - COALESCE(poi.design_qty, 0)) < 0.01)
              OR (qi.item_code = poi.item_code)
            )
            ORDER BY
              COALESCE(qi.id = poi.source_po_item_id, 0) DESC,
              (LOWER(TRIM(qi.material_name)) = LOWER(TRIM(poi.material_name)) AND ABS(COALESCE(qi.design_qty, 0) - COALESCE(poi.design_qty, 0)) < 0.01 AND ABS(COALESCE(qi.quantity, 0) - COALESCE(poi.quantity, 0)) < 0.001) DESC,
              (LOWER(TRIM(qi.material_name)) = LOWER(TRIM(poi.material_name)) AND ABS(COALESCE(qi.design_qty, 0) - COALESCE(poi.design_qty, 0)) < 0.01) DESC,
              qi.id
            LIMIT 1
          ),
          'Select'
        ) as laser_cutting,
        COALESCE((
          SELECT SUM(COALESCE(gi.receiving_qty, gi.received_qty, gi.accepted_qty, 0))
          FROM grn_items gi
          JOIN grns g ON gi.grn_id = g.id
          WHERE gi.po_item_id = poi.id
        ), 0) as received_qty,
        COALESCE((
          SELECT SUM(COALESCE(gi.receiving_weight, gi.received_weight, gi.received_qty, 0))
          FROM grn_items gi
          JOIN grns g ON gi.grn_id = g.id
          WHERE gi.po_item_id = poi.id
        ), 0) as received_weight,
        COALESCE(
          IF(
            poi.drawing_no LIKE 'RM-%' OR poi.drawing_no LIKE 'OTH-%' OR poi.drawing_no LIKE 'SFG-%' OR poi.drawing_no LIKE 'FG-%' OR poi.drawing_no LIKE 'GEN-%' OR poi.drawing_no LIKE 'CAT-%',
            NULLIF(NULLIF(TRIM(poi.drawing_no), TRIM(poi.item_code)), ''),
            NULLIF(TRIM(poi.drawing_no), '')
          ),
          (
            SELECT NULLIF(ppm.bom_ref, '')
            FROM material_requests mr
            JOIN production_plan_materials ppm ON mr.plan_id = ppm.plan_id
            WHERE mr.id = po.mr_id
            AND LOWER(TRIM(ppm.material_name)) = LOWER(TRIM(poi.material_name))
            LIMIT 1
          ),
          (
            SELECT NULLIF(ppm.bom_ref, '')
            FROM purchase_order_items poi_src
            JOIN material_requests mr ON poi_src.mr_id = mr.id
            JOIN production_plan_materials ppm ON mr.plan_id = ppm.plan_id
            WHERE poi_src.id = poi.source_po_item_id
            AND LOWER(TRIM(ppm.material_name)) = LOWER(TRIM(poi.material_name))
            LIMIT 1
          ),
          (
            SELECT NULLIF(ppm.bom_ref, '')
            FROM production_plans pp
            JOIN production_plan_materials ppm ON pp.id = ppm.plan_id
            WHERE pp.sales_order_id = po.sales_order_id
            AND LOWER(TRIM(ppm.material_name)) = LOWER(TRIM(poi.material_name))
            LIMIT 1
          ),
          (
            SELECT IF(
              soi.drawing_no LIKE 'RM-%' OR soi.drawing_no LIKE 'OTH-%' OR soi.drawing_no LIKE 'SFG-%' OR soi.drawing_no LIKE 'FG-%' OR soi.drawing_no LIKE 'GEN-%' OR soi.drawing_no LIKE 'CAT-%',
              NULLIF(soi.drawing_no, soi.item_code),
              NULLIF(soi.drawing_no, '')
            )
            FROM sales_order_items soi 
            WHERE soi.sales_order_id = po.sales_order_id
            AND soi.item_code = poi.item_code
            LIMIT 1
          ),
          (
            SELECT IF(
              COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'RM-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'OTH-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'SFG-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'FG-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'GEN-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'CAT-%',
              NULLIF(COALESCE(soi.drawing_no, oi.drawing_no), ppi.item_code),
              NULLIF(COALESCE(soi.drawing_no, oi.drawing_no), '')
            )
            FROM material_requests mr
            JOIN production_plans pp ON mr.plan_id = pp.id
            JOIN production_plan_items ppi ON pp.id = ppi.plan_id
            LEFT JOIN sales_order_items soi ON ppi.sales_order_item_id = soi.id
            LEFT JOIN order_items oi ON ppi.sales_order_item_id = oi.id AND ppi.sales_order_id = oi.order_id
            WHERE mr.id = po.mr_id
            LIMIT 1
          ),
          (
            SELECT IF(
              COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'RM-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'OTH-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'SFG-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'FG-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'GEN-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'CAT-%',
              NULLIF(COALESCE(soi.drawing_no, oi.drawing_no), ppi.item_code),
              NULLIF(COALESCE(soi.drawing_no, oi.drawing_no), '')
            )
            FROM production_plans pp
            JOIN production_plan_items ppi ON pp.id = ppi.plan_id
            LEFT JOIN sales_order_items soi ON ppi.sales_order_item_id = soi.id
            LEFT JOIN order_items oi ON ppi.sales_order_item_id = oi.id AND ppi.sales_order_id = oi.order_id
            WHERE pp.sales_order_id = po.sales_order_id
            LIMIT 1
          )
        ) as drawing_no,
        (SELECT status FROM sales_order_items soi 
         WHERE (poi.drawing_no = soi.drawing_no OR poi.item_code = soi.item_code) 
         AND soi.sales_order_id = po.sales_order_id 
         LIMIT 1) as sales_order_item_status 
       FROM purchase_order_items poi
       LEFT JOIN purchase_orders po ON po.id = poi.purchase_order_id
       WHERE poi.purchase_order_id IN (?)`,
      [poIds]
    );

    // Group items by purchase_order_id, filter, and resolve drawings
    const cache = {};
    for (const po of pos) {
      po.items = items
        .filter(item => item.purchase_order_id === po.id)
        .filter(item => {
          const type = (item.material_type || '').toUpperCase();
          return type !== 'FG' && type !== 'FINISHED GOOD' && type !== 'SUB_ASSEMBLY' && type !== 'SUB ASSEMBLY';
        });

      const uniqueDwgNos = new Set();
      for (const item of po.items) {
        let resolvedDwg = null;
        const needsResolving = !item.drawing_no || /^(RM-|OTH-|SFG-|FG-|GEN-|CAT-)/i.test(item.drawing_no) || item.drawing_no === '—';
        if (needsResolving) {
          resolvedDwg = po.drawing_no;
        }
        item.drawing_no = resolvedDwg || item.drawing_no;

        if (item.drawing_no) {
          const isItemCodePattern = /^(RM-|OTH-|SFG-|FG-|GEN-|CAT-)/i.test(item.drawing_no);
          if (isItemCodePattern || item.drawing_no === '—') {
            item.drawing_no = null;
          }
        }
        if (item.drawing_no && item.drawing_no !== '—') {
          uniqueDwgNos.add(item.drawing_no);
        }
      }

      if (po.po_type !== 'DIRECT_COMPANY' && (po.is_merged === 1 || po.is_merged === true || uniqueDwgNos.size > 1)) {
        po.drawing_no = 'Merged Drawings';
        po.finished_good = `${uniqueDwgNos.size} Drawings`;
      }
    }
  }

  return pos;
};

const getParentDrawingNumber = async (connection, poHeader) => {
  const conn = connection || pool;
  let parentDrawingNo = null;

  if (poHeader.quotation_id) {
    try {
      const [qRows] = await conn.query(
        `SELECT q.sales_order_id, q.mr_id, q.is_merged,
                (SELECT pp.bom_no FROM production_plans pp JOIN material_requests mr ON mr.plan_id = pp.id WHERE mr.id = q.mr_id LIMIT 1) as plan_bom_no,
                (SELECT pp.id FROM production_plans pp JOIN material_requests mr ON mr.plan_id = pp.id WHERE mr.id = q.mr_id LIMIT 1) as plan_id,
                (SELECT soi.drawing_no FROM sales_order_items soi WHERE soi.sales_order_id = q.sales_order_id LIMIT 1) as so_drawing_no
         FROM quotations q WHERE q.id = ?`,
        [poHeader.quotation_id]
      );
      if (qRows.length > 0) {
        const q = qRows[0];
        if (q.is_merged) {
          return null;
        }
        if (q.plan_id) {
          const [ppiRows] = await conn.query(
            `SELECT COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code) as drawing_no
             FROM production_plan_items ppi_dr
             LEFT JOIN sales_order_items soi ON ppi_dr.sales_order_item_id = soi.id
             LEFT JOIN order_items oi ON ppi_dr.sales_order_item_id = oi.id AND ppi_dr.sales_order_id = oi.order_id
             WHERE ppi_dr.plan_id = ?
             LIMIT 1`,
            [q.plan_id]
          );
          if (ppiRows.length > 0 && ppiRows[0].drawing_no) {
            parentDrawingNo = ppiRows[0].drawing_no;
          }
        }
        if (!parentDrawingNo && q.plan_bom_no) parentDrawingNo = q.plan_bom_no;
        if (!parentDrawingNo && q.so_drawing_no) parentDrawingNo = q.so_drawing_no;
      }
    } catch (err) {
      console.error('[getParentDrawingNumber] Error resolving via quotation:', err.message);
    }
  }

  if (!parentDrawingNo && poHeader.mr_id) {
    try {
      const [mrRows] = await conn.query(
        `SELECT mr.plan_id,
                (SELECT pp.bom_no FROM production_plans pp WHERE pp.id = mr.plan_id LIMIT 1) as plan_bom_no
         FROM material_requests mr WHERE mr.id = ?`,
        [poHeader.mr_id]
      );
      if (mrRows.length > 0) {
        const mr = mrRows[0];
        if (mr.plan_id) {
          const [ppiRows] = await conn.query(
            `SELECT COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code) as drawing_no
             FROM production_plan_items ppi_dr
             LEFT JOIN sales_order_items soi ON ppi_dr.sales_order_item_id = soi.id
             LEFT JOIN order_items oi ON ppi_dr.sales_order_item_id = oi.id AND ppi_dr.sales_order_id = oi.order_id
             WHERE ppi_dr.plan_id = ?
             LIMIT 1`,
            [mr.plan_id]
          );
          if (ppiRows.length > 0 && ppiRows[0].drawing_no) {
            parentDrawingNo = ppiRows[0].drawing_no;
          }
        }
        if (!parentDrawingNo && mr.plan_bom_no) parentDrawingNo = mr.plan_bom_no;
      }
    } catch (err) {
      console.error('[getParentDrawingNumber] Error resolving via MR:', err.message);
    }
  }

  if (!parentDrawingNo && poHeader.sales_order_id) {
    try {
      const [soRows] = await conn.query(
        `SELECT drawing_no FROM sales_order_items WHERE sales_order_id = ? LIMIT 1`,
        [poHeader.sales_order_id]
      );
      if (soRows.length > 0 && soRows[0].drawing_no) {
        parentDrawingNo = soRows[0].drawing_no;
      }
    } catch (err) {
      console.error('[getParentDrawingNumber] Error resolving via Sales Order:', err.message);
    }
  }

  if (parentDrawingNo) {
    const isItemCodePattern = /^(RM-|OTH-|SFG-|FG-|GEN-|CAT-)/i.test(parentDrawingNo);
    if (isItemCodePattern) {
      parentDrawingNo = null;
    }
  }

  return parentDrawingNo;
};

const getItemParentDrawingNumber = async (connection, item, cache = {}) => {
  const conn = connection || pool;
  let parentDrawingNo = null;

  if (item.mr_id) {
    try {
      const mrIdKey = `mr_${item.mr_id}`;
      if (cache[mrIdKey] !== undefined) {
        parentDrawingNo = cache[mrIdKey];
      } else {
        const [mrRows] = await conn.query(
          `SELECT mr.plan_id,
                  (SELECT pp.bom_no FROM production_plans pp WHERE pp.id = mr.plan_id LIMIT 1) as plan_bom_no
           FROM material_requests mr WHERE mr.id = ?`,
          [item.mr_id]
        );
        if (mrRows.length > 0) {
          const mr = mrRows[0];
          if (mr.plan_id) {
            const planKey = `plan_${mr.plan_id}`;
            if (cache[planKey] !== undefined) {
              parentDrawingNo = cache[planKey];
            } else {
              const [ppiRows] = await conn.query(
                `SELECT COALESCE(soi.drawing_no, oi.drawing_no, ppi_dr.item_code) as drawing_no
                 FROM production_plan_items ppi_dr
                 LEFT JOIN sales_order_items soi ON ppi_dr.sales_order_item_id = soi.id
                 LEFT JOIN order_items oi ON ppi_dr.sales_order_item_id = oi.id AND ppi_dr.sales_order_id = oi.order_id
                 WHERE ppi_dr.plan_id = ?
                 LIMIT 1`,
                [mr.plan_id]
              );
              if (ppiRows.length > 0 && ppiRows[0].drawing_no) {
                parentDrawingNo = ppiRows[0].drawing_no;
              }
              cache[planKey] = parentDrawingNo;
            }
          }
          if (!parentDrawingNo && mr.plan_bom_no) parentDrawingNo = mr.plan_bom_no;
        }
        cache[mrIdKey] = parentDrawingNo;
      }
    } catch (err) {
      console.error('[getItemParentDrawingNumber] Error resolving via MR:', err.message);
    }
  }

  if (!parentDrawingNo && item.source_po_item_id) {
    try {
      const srcKey = `src_${item.source_po_item_id}`;
      if (cache[srcKey] !== undefined) {
        parentDrawingNo = cache[srcKey];
      } else {
        const [srcRows] = await conn.query(
          `SELECT mr_id, drawing_no FROM purchase_order_items WHERE id = ?`,
          [item.source_po_item_id]
        );
        if (srcRows.length > 0) {
          const srcItem = srcRows[0];
          if (srcItem.mr_id) {
            parentDrawingNo = await getItemParentDrawingNumber(conn, { mr_id: srcItem.mr_id }, cache);
          }
          if (!parentDrawingNo && srcItem.drawing_no) {
            const isItemCodePattern = /^(RM-|OTH-|SFG-|FG-|GEN-|CAT-)/i.test(srcItem.drawing_no);
            if (!isItemCodePattern) {
              parentDrawingNo = srcItem.drawing_no;
            }
          }
        }
        cache[srcKey] = parentDrawingNo;
      }
    } catch (err) {
      console.error('[getItemParentDrawingNumber] Error resolving via source PO item:', err.message);
    }
  }

  if (!parentDrawingNo && item.purchase_order_id) {
    try {
      const poKey = `po_${item.purchase_order_id}`;
      if (cache[poKey] !== undefined) {
        parentDrawingNo = cache[poKey];
      } else {
        const [poRows] = await conn.query(
          `SELECT sales_order_id FROM purchase_orders WHERE id = ?`,
          [item.purchase_order_id]
        );
        if (poRows.length > 0) {
          const po = poRows[0];
          if (po.sales_order_id) {
            const soKey = `so_${po.sales_order_id}`;
            if (cache[soKey] !== undefined) {
              parentDrawingNo = cache[soKey];
            } else {
              const [soRows] = await conn.query(
                `SELECT drawing_no FROM sales_order_items WHERE sales_order_id = ? LIMIT 1`,
                [po.sales_order_id]
              );
              if (soRows.length > 0 && soRows[0].drawing_no) {
                parentDrawingNo = soRows[0].drawing_no;
              }
              cache[soKey] = parentDrawingNo;
            }
          }
        }
        cache[poKey] = parentDrawingNo;
      }
    } catch (err) {
      console.error('[getItemParentDrawingNumber] Error resolving via PO header:', err.message);
    }
  }

  return parentDrawingNo;
};

const getPurchaseOrderById = async (poId) => {
  const [rows] = await pool.query(
    `SELECT po.*, v.vendor_name, v.email as vendor_email, v.phone as vendor_phone, v.location as vendor_location, v.location as vendor_address, v.gstin as vendor_gstin, 
     (SELECT name FROM contacts WHERE company_id = po.vendor_id AND contact_type = 'PRIMARY' LIMIT 1) as contact_person,
     (SELECT phone FROM contacts WHERE company_id = po.vendor_id AND contact_type = 'PRIMARY' LIMIT 1) as contact_phone,
     mr.mr_number, so.so_number,
     po.invoice_url,
     COALESCE(po.host_company_id, (SELECT q.host_company_id FROM quotations q WHERE q.id = po.quotation_id LIMIT 1)) as host_company_id,
     (SELECT p.payment_mode FROM payments p WHERE p.po_id = po.id AND p.status = 'CONFIRMED' LIMIT 1) as payment_mode,
     (SELECT p.transaction_ref_no FROM payments p WHERE p.po_id = po.id AND p.status = 'CONFIRMED' LIMIT 1) as transaction_ref_no,
     (SELECT p.upi_transaction_id FROM payments p WHERE p.po_id = po.id AND p.status = 'CONFIRMED' LIMIT 1) as upi_transaction_id,
     (SELECT p.payment_date FROM payments p WHERE p.po_id = po.id AND p.status = 'CONFIRMED' LIMIT 1) as payment_date,
     (SELECT ba.bank_name FROM payments p JOIN bank_accounts ba ON p.bank_account_id = ba.id WHERE p.po_id = po.id AND p.status = 'CONFIRMED' LIMIT 1) as bank_name,
     (SELECT ba.account_number FROM payments p JOIN bank_accounts ba ON p.bank_account_id = ba.id WHERE p.po_id = po.id AND p.status = 'CONFIRMED' LIMIT 1) as account_number,
     (SELECT CONCAT(u.first_name, ' ', u.last_name) FROM payments p JOIN users u ON p.created_by = u.id WHERE p.po_id = po.id AND p.status = 'CONFIRMED' LIMIT 1) as paid_by,
     (SELECT CONCAT(first_name, ' ', last_name) FROM users WHERE id = po.approved_by) as updated_by,
     (SELECT CONCAT('GRN-', LPAD(g.id, 4, '0')) FROM grns g WHERE g.po_number = po.po_number LIMIT 1) as shipment_code,
     COALESCE(
        so.project_name,
        o_dir.project_name,
        (SELECT so2.project_name 
         FROM material_requests mr_inner
         JOIN production_plans pp ON mr_inner.plan_id = pp.id
         LEFT JOIN (
           SELECT plan_id, sales_order_item_id FROM production_plan_items
           WHERE id IN (SELECT MIN(id) FROM production_plan_items GROUP BY plan_id)
         ) ppi ON pp.id = ppi.plan_id
         LEFT JOIN sales_order_items soi ON ppi.sales_order_item_id = soi.id
         LEFT JOIN sales_orders so2 ON (
           (soi.id IS NOT NULL AND soi.sales_order_id = so2.id) OR
           (soi.id IS NULL AND pp.sales_order_id = so2.id)
         )
         WHERE mr_inner.id = po.mr_id LIMIT 1),
        (SELECT o.project_name 
         FROM material_requests mr_inner
         JOIN production_plans pp ON mr_inner.plan_id = pp.id
         JOIN orders o ON pp.sales_order_id = o.id AND o.source_type = 'DIRECT'
         WHERE mr_inner.id = po.mr_id LIMIT 1),
        (SELECT so3.project_name 
         FROM material_requests mr_inner
         JOIN sales_orders so3 ON mr_inner.notes LIKE CONCAT('%', so3.project_name, '%')
         WHERE mr_inner.id = po.mr_id LIMIT 1),
        'Stock/Internal'
      ) as project_name,
      COALESCE(
        po.customer_po_no,
        (SELECT cp.po_number FROM material_requests mr_inner JOIN production_plans pp ON mr_inner.plan_id = pp.id JOIN orders o ON pp.sales_order_id = o.id JOIN customer_pos cp ON o.quotation_id = cp.id WHERE mr_inner.id = po.mr_id LIMIT 1),
        (SELECT cp.po_number FROM material_requests mr_inner JOIN production_plans pp ON mr_inner.plan_id = pp.id JOIN sales_orders so2 ON pp.sales_order_id = so2.id JOIN customer_pos cp ON so2.customer_po_id = cp.id WHERE mr_inner.id = po.mr_id LIMIT 1),
        (SELECT cp2.po_number FROM sales_orders so2 JOIN customer_pos cp2 ON so2.customer_po_id = cp2.id WHERE so2.id = po.sales_order_id LIMIT 1),
        (SELECT cp3.po_number FROM orders o3 JOIN customer_pos cp3 ON o3.quotation_id = cp3.id WHERE o3.id = po.sales_order_id LIMIT 1),
        -- Merged PO: Customer PO No(s) of the source POs merged into this one
        (SELECT GROUP_CONCAT(DISTINCT TRIM(src.customer_po_no) SEPARATOR ', ')
         FROM purchase_orders src WHERE src.merged_into_po_id = po.id AND NULLIF(TRIM(src.customer_po_no), '') IS NOT NULL),
        (SELECT GROUP_CONCAT(DISTINCT TRIM(cpm.po_number) SEPARATOR ', ')
         FROM purchase_orders src
         JOIN material_requests mrm ON mrm.id = src.mr_id
         JOIN production_plans ppm ON ppm.id = mrm.plan_id
         JOIN orders om ON om.id = ppm.sales_order_id
         JOIN customer_pos cpm ON cpm.id = om.quotation_id
         WHERE src.merged_into_po_id = po.id),
        (SELECT GROUP_CONCAT(DISTINCT TRIM(cpm.po_number) SEPARATOR ', ')
         FROM purchase_orders src
         JOIN material_requests mrm ON mrm.id = src.mr_id
         JOIN production_plans ppm ON ppm.id = mrm.plan_id
         JOIN sales_orders som ON som.id = ppm.sales_order_id
         JOIN customer_pos cpm ON cpm.id = som.customer_po_id
         WHERE src.merged_into_po_id = po.id),
        -- PO from a merged RFQ/quotation: Customer PO No(s) via the source quotations' MRs
        (SELECT GROUP_CONCAT(DISTINCT TRIM(cpq.po_number) SEPARATOR ', ')
         FROM quotations sq
         JOIN material_requests mrq ON mrq.id = sq.mr_id
         JOIN production_plans ppq ON ppq.id = mrq.plan_id
         JOIN orders oq ON oq.id = ppq.sales_order_id
         JOIN customer_pos cpq ON cpq.id = oq.quotation_id
         WHERE po.quotation_id IS NOT NULL
           AND (sq.merged_into_quotation_id = po.quotation_id
             OR sq.id IN (SELECT qi.source_quotation_id FROM quotation_items qi WHERE qi.quotation_id = po.quotation_id AND qi.source_quotation_id IS NOT NULL))),
        '—'
      ) as customer_po_no,
      COALESCE(
        (SELECT c_dir.company_name FROM companies c_dir WHERE c_dir.id = po.company_id),
        (SELECT c.company_name FROM companies c WHERE c.id = o_dir.client_id),
        (SELECT c3.company_name 
         FROM material_requests mr_inner
         JOIN production_plans pp ON mr_inner.plan_id = pp.id
         JOIN orders o ON pp.sales_order_id = o.id
         JOIN companies c3 ON o.client_id = c3.id
         WHERE mr_inner.id = po.mr_id LIMIT 1),
        (SELECT c.company_name FROM companies c WHERE c.id = so.company_id),
        (SELECT c2.company_name 
         FROM material_requests mr_inner
         JOIN production_plans pp ON mr_inner.plan_id = pp.id
         LEFT JOIN (
           SELECT plan_id, sales_order_item_id FROM production_plan_items
           WHERE id IN (SELECT MIN(id) FROM production_plan_items GROUP BY plan_id)
         ) ppi ON pp.id = ppi.plan_id
         LEFT JOIN sales_order_items soi ON ppi.sales_order_item_id = soi.id
         LEFT JOIN sales_orders so2 ON (
           (soi.id IS NOT NULL AND soi.sales_order_id = so2.id) OR
           (soi.id IS NULL AND pp.sales_order_id = so2.id)
         )
         LEFT JOIN companies c2 ON so2.company_id = c2.id
         WHERE mr_inner.id = po.mr_id LIMIT 1),
        -- Merged PO: customer of the source POs (Customer Master name when linked)
        (SELECT COALESCE(cum.customer_name, cm.company_name)
         FROM purchase_orders src
         JOIN material_requests mrm ON mrm.id = src.mr_id
         JOIN production_plans ppm ON ppm.id = mrm.plan_id
         JOIN orders om ON om.id = ppm.sales_order_id
         JOIN companies cm ON cm.id = om.client_id
         LEFT JOIN customer_pos cpm ON cpm.id = om.quotation_id AND om.source_type = 'DIRECT'
         LEFT JOIN customers cum ON cum.id = cpm.customer_id
         WHERE src.merged_into_po_id = po.id LIMIT 1),
        -- PO from a merged RFQ/quotation: customer via the source quotations' MRs
        (SELECT GROUP_CONCAT(DISTINCT COALESCE(cuq.customer_name, cq.company_name) SEPARATOR ', ')
         FROM quotations sq
         JOIN material_requests mrq ON mrq.id = sq.mr_id
         JOIN production_plans ppq ON ppq.id = mrq.plan_id
         JOIN orders oq ON oq.id = ppq.sales_order_id
         JOIN companies cq ON cq.id = oq.client_id
         LEFT JOIN customer_pos cpq ON cpq.id = oq.quotation_id AND oq.source_type = 'DIRECT'
         LEFT JOIN customers cuq ON cuq.id = cpq.customer_id
         WHERE po.quotation_id IS NOT NULL
           AND (sq.merged_into_quotation_id = po.quotation_id
             OR sq.id IN (SELECT qi.source_quotation_id FROM quotation_items qi WHERE qi.quotation_id = po.quotation_id AND qi.source_quotation_id IS NOT NULL))),
        'Internal'
      ) as company_name
      FROM purchase_orders po
      LEFT JOIN vendors v ON v.id = po.vendor_id
      LEFT JOIN material_requests mr ON mr.id = po.mr_id
      LEFT JOIN sales_orders so ON so.id = po.sales_order_id AND so.is_sales_order = 1
      LEFT JOIN orders o_dir ON o_dir.id = po.sales_order_id AND o_dir.source_type = 'DIRECT'
      WHERE po.id = ? OR po.public_id = ?`,
    [poId, poId]
  );

  if (!rows.length) {
    const error = new Error('Purchase Order not found');
    error.statusCode = 404;
    throw error;
  }

  const po = rows[0];

  const [items] = await pool.query(
    `SELECT
      poi.id,
      poi.item_code,
      poi.item_note,
      COALESCE(poi.description, sb.material_name, poi.item_code) as description,
      poi.design_qty,
      poi.planned_qty,
      poi.quantity,
      poi.unit,
      poi.unit_rate,
      poi.amount,
      poi.cgst_percent,
      poi.cgst_amount,
      poi.sgst_percent,
      poi.sgst_amount,
      poi.total_amount,
      COALESCE(poi.material_name, sb.material_name, poi.item_code) as material_name,
      poi.material_type,
      (
        SELECT qi.laser_cutting 
        FROM quotation_items qi 
        WHERE qi.quotation_id = po.quotation_id 
        AND (
          qi.id = poi.source_po_item_id OR
          (LOWER(TRIM(qi.material_name)) = LOWER(TRIM(poi.material_name)) AND ABS(COALESCE(qi.quantity,0) - COALESCE(poi.quantity,0)) < 0.001) OR
          (qi.item_code = poi.item_code AND qi.item_code IS NOT NULL AND qi.item_code != '') OR
          (qi.drawing_no = poi.drawing_no AND (poi.drawing_no IS NOT NULL AND poi.drawing_no NOT LIKE 'RM-%' AND poi.drawing_no NOT LIKE 'OTH-%'))
        )
        ORDER BY
          COALESCE(qi.id = poi.source_po_item_id, 0) DESC,
          (LOWER(TRIM(qi.material_name)) = LOWER(TRIM(poi.material_name)) AND ABS(COALESCE(qi.quantity,0) - COALESCE(poi.quantity,0)) < 0.001 AND ABS(COALESCE(qi.design_qty,0) - COALESCE(poi.design_qty,0)) < 0.01) DESC,
          (LOWER(TRIM(qi.material_name)) = LOWER(TRIM(poi.material_name)) AND ABS(COALESCE(qi.quantity,0) - COALESCE(poi.quantity,0)) < 0.001) DESC,
          qi.id
        LIMIT 1
      ) as laser_cutting,
      COALESCE((
        SELECT SUM(COALESCE(gi.receiving_qty, gi.received_qty, gi.accepted_qty, 0))
        FROM grn_items gi
        JOIN grns g ON gi.grn_id = g.id
        WHERE gi.po_item_id = poi.id
      ), 0) as received_qty,
      COALESCE((
        SELECT SUM(COALESCE(gi.receiving_weight, gi.received_weight, gi.received_qty, 0))
        FROM grn_items gi
        JOIN grns g ON gi.grn_id = g.id
        WHERE gi.po_item_id = poi.id
      ), 0) as received_weight,
      COALESCE(
        IF(
          poi.drawing_no LIKE 'RM-%' OR poi.drawing_no LIKE 'OTH-%' OR poi.drawing_no LIKE 'SFG-%' OR poi.drawing_no LIKE 'FG-%' OR poi.drawing_no LIKE 'GEN-%' OR poi.drawing_no LIKE 'CAT-%',
          NULLIF(NULLIF(TRIM(poi.drawing_no), TRIM(poi.item_code)), ''),
          NULLIF(TRIM(poi.drawing_no), '')
        ),
        (
          SELECT NULLIF(ppm.bom_ref, '')
          FROM material_requests mr
          JOIN production_plan_materials ppm ON mr.plan_id = ppm.plan_id
          WHERE mr.id = po.mr_id
          AND LOWER(TRIM(ppm.material_name)) = LOWER(TRIM(poi.material_name))
          LIMIT 1
        ),
        (
          SELECT NULLIF(ppm.bom_ref, '')
          FROM purchase_order_items poi_src
          JOIN material_requests mr ON poi_src.mr_id = mr.id
          JOIN production_plan_materials ppm ON mr.plan_id = ppm.plan_id
          WHERE poi_src.id = poi.source_po_item_id
          AND LOWER(TRIM(ppm.material_name)) = LOWER(TRIM(poi.material_name))
          LIMIT 1
        ),
        (
          SELECT NULLIF(ppm.bom_ref, '')
          FROM production_plans pp
          JOIN production_plan_materials ppm ON pp.id = ppm.plan_id
          WHERE pp.sales_order_id = po.sales_order_id
          AND LOWER(TRIM(ppm.material_name)) = LOWER(TRIM(poi.material_name))
          LIMIT 1
        ),
        (
          SELECT IF(
            soi.drawing_no LIKE 'RM-%' OR soi.drawing_no LIKE 'OTH-%' OR soi.drawing_no LIKE 'SFG-%' OR soi.drawing_no LIKE 'FG-%' OR soi.drawing_no LIKE 'GEN-%' OR soi.drawing_no LIKE 'CAT-%',
            NULLIF(soi.drawing_no, soi.item_code),
            NULLIF(soi.drawing_no, '')
          )
          FROM sales_order_items soi 
          WHERE soi.sales_order_id = po.sales_order_id
          AND soi.item_code = poi.item_code
          LIMIT 1
        ),
        (
          SELECT IF(
            COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'RM-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'OTH-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'SFG-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'FG-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'GEN-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'CAT-%',
            NULLIF(COALESCE(soi.drawing_no, oi.drawing_no), ppi.item_code),
            NULLIF(COALESCE(soi.drawing_no, oi.drawing_no), '')
          )
          FROM material_requests mr
          JOIN production_plans pp ON mr.plan_id = pp.id
          JOIN production_plan_items ppi ON pp.id = ppi.plan_id
          LEFT JOIN sales_order_items soi ON ppi.sales_order_item_id = soi.id
          LEFT JOIN order_items oi ON ppi.sales_order_item_id = oi.id AND ppi.sales_order_id = oi.order_id
          WHERE mr.id = po.mr_id
          LIMIT 1
        ),
        (
          SELECT IF(
            COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'RM-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'OTH-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'SFG-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'FG-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'GEN-%' OR COALESCE(soi.drawing_no, oi.drawing_no) LIKE 'CAT-%',
            NULLIF(COALESCE(soi.drawing_no, oi.drawing_no), ppi.item_code),
            NULLIF(COALESCE(soi.drawing_no, oi.drawing_no), '')
          )
          FROM production_plans pp
          JOIN production_plan_items ppi ON pp.id = ppi.plan_id
          LEFT JOIN sales_order_items soi ON ppi.sales_order_item_id = soi.id
          LEFT JOIN order_items oi ON ppi.sales_order_item_id = oi.id AND ppi.sales_order_id = oi.order_id
          WHERE pp.sales_order_id = po.sales_order_id
          LIMIT 1
        )
      ) as drawing_no,
      poi.accepted_quantity,
      CASE WHEN (COALESCE(poi.length,0) + COALESCE(poi.width,0) + COALESCE(poi.thickness,0) + COALESCE(poi.diameter,0) + COALESCE(poi.outer_diameter,0)) > 0 THEN COALESCE(poi.length, 0) ELSE COALESCE(sbd.length, 0) END as length,
      CASE WHEN (COALESCE(poi.length,0) + COALESCE(poi.width,0) + COALESCE(poi.thickness,0) + COALESCE(poi.diameter,0) + COALESCE(poi.outer_diameter,0)) > 0 THEN COALESCE(poi.width, 0) ELSE COALESCE(sbd.width, 0) END as width,
      CASE WHEN (COALESCE(poi.length,0) + COALESCE(poi.width,0) + COALESCE(poi.thickness,0) + COALESCE(poi.diameter,0) + COALESCE(poi.outer_diameter,0)) > 0 THEN COALESCE(poi.thickness, 0) ELSE COALESCE(sbd.thickness, 0) END as thickness,
      CASE WHEN (COALESCE(poi.length,0) + COALESCE(poi.width,0) + COALESCE(poi.thickness,0) + COALESCE(poi.diameter,0) + COALESCE(poi.outer_diameter,0)) > 0 THEN COALESCE(poi.diameter, 0) ELSE COALESCE(sbd.diameter, 0) END as diameter,
      CASE WHEN (COALESCE(poi.length,0) + COALESCE(poi.width,0) + COALESCE(poi.thickness,0) + COALESCE(poi.diameter,0) + COALESCE(poi.outer_diameter,0)) > 0 THEN COALESCE(poi.outer_diameter, 0) ELSE COALESCE(sbd.outer_diameter, 0) END as outer_diameter,
      COALESCE(NULLIF(poi.density, 0), sb.density, 0) as density,
      COALESCE(NULLIF(poi.weight_per_unit, 0), sb.weight_per_unit, 0) as weight_per_unit,
      (SELECT status FROM sales_order_items soi 
       WHERE (poi.drawing_no = soi.drawing_no OR poi.item_code = soi.item_code) 
       AND soi.sales_order_id = ? 
       LIMIT 1) as sales_order_item_status,
      -- Shape: the line's own (from RFQ/quotation/MR) → BOM match by name + sizes → Item Master only when that
      -- item code has ONE shape in stock (never guess from the highest shape id; empty lets the sizes speak)
      COALESCE(poi.shape_type, shape_lookup.shape_name,
        (SELECT MAX(s2.name) FROM stock_balance sb2 JOIN shapes s2 ON s2.id = sb2.shape_id
          WHERE sb2.item_code = poi.item_code
            AND ABS(COALESCE(sb2.length, 0) - COALESCE(poi.length, 0)) < 0.0001 AND ABS(COALESCE(sb2.width, 0) - COALESCE(poi.width, 0)) < 0.0001
            AND ABS(COALESCE(sb2.thickness, 0) - COALESCE(poi.thickness, 0)) < 0.0001 AND ABS(COALESCE(sb2.diameter, 0) - COALESCE(poi.diameter, 0)) < 0.0001
            AND ABS(COALESCE(sb2.outer_diameter, 0) - COALESCE(poi.outer_diameter, 0)) < 0.0001
          HAVING COUNT(DISTINCT sb2.shape_id) = 1)) as shape_name,
      COALESCE(poi.shape_type, shape_lookup.shape_name,
        (SELECT MAX(s2.name) FROM stock_balance sb2 JOIN shapes s2 ON s2.id = sb2.shape_id
          WHERE sb2.item_code = poi.item_code
            AND ABS(COALESCE(sb2.length, 0) - COALESCE(poi.length, 0)) < 0.0001 AND ABS(COALESCE(sb2.width, 0) - COALESCE(poi.width, 0)) < 0.0001
            AND ABS(COALESCE(sb2.thickness, 0) - COALESCE(poi.thickness, 0)) < 0.0001 AND ABS(COALESCE(sb2.diameter, 0) - COALESCE(poi.diameter, 0)) < 0.0001
            AND ABS(COALESCE(sb2.outer_diameter, 0) - COALESCE(poi.outer_diameter, 0)) < 0.0001
          HAVING COUNT(DISTINCT sb2.shape_id) = 1)) as shape_type
     FROM purchase_order_items poi
     LEFT JOIN (
       SELECT 
         item_code, 
         MAX(material_name) as material_name,
         MAX(length) as length,
         MAX(width) as width,
         MAX(thickness) as thickness,
         MAX(diameter) as diameter,
         MAX(outer_diameter) as outer_diameter,
         MAX(density) as density,
         MAX(weight_per_unit) as weight_per_unit,
         MAX(shape_id) as shape_id
       FROM stock_balance 
       GROUP BY item_code
     ) sb ON poi.item_code = sb.item_code
    LEFT JOIN (
      -- stock dimensions are used only when the item code has exactly one distinct dimension set
      SELECT item_code, MAX(length) as length, MAX(width) as width, MAX(thickness) as thickness,
             MAX(diameter) as diameter, MAX(outer_diameter) as outer_diameter
      FROM stock_balance
      WHERE (COALESCE(length,0) + COALESCE(width,0) + COALESCE(thickness,0) + COALESCE(diameter,0) + COALESCE(outer_diameter,0)) > 0
      GROUP BY item_code
      HAVING COUNT(DISTINCT CONCAT_WS('|', COALESCE(length,0), COALESCE(width,0), COALESCE(thickness,0), COALESCE(diameter,0), COALESCE(outer_diameter,0))) = 1
    ) sbd ON poi.item_code = sbd.item_code
     LEFT JOIN (
         SELECT som.material_name, som.length, som.width, som.thickness, som.diameter, som.outer_diameter,
                MAX(s.name) as shape_name
         FROM sales_order_item_materials som
         LEFT JOIN shapes s ON som.shape_id = s.id
         WHERE s.id IS NOT NULL
         GROUP BY som.material_name, som.length, som.width, som.thickness, som.diameter, som.outer_diameter
     ) shape_lookup ON (
         LOWER(TRIM(REPLACE(poi.material_name, '\t', ''))) = LOWER(TRIM(REPLACE(shape_lookup.material_name, '\t', '')))
         AND ABS(COALESCE(poi.length, 0) - COALESCE(shape_lookup.length, 0)) < 0.0001
         AND ABS(COALESCE(poi.width, 0) - COALESCE(shape_lookup.width, 0)) < 0.0001
         AND ABS(COALESCE(poi.thickness, 0) - COALESCE(shape_lookup.thickness, 0)) < 0.0001
         AND ABS(COALESCE(poi.diameter, 0) - COALESCE(shape_lookup.diameter, 0)) < 0.0001
         AND ABS(COALESCE(poi.outer_diameter, 0) - COALESCE(shape_lookup.outer_diameter, 0)) < 0.0001
     )
     LEFT JOIN purchase_orders po ON poi.purchase_order_id = po.id
     WHERE poi.purchase_order_id = ?`,
    [po.sales_order_id, po.id]
  );

  const parentDrawingNo = await getParentDrawingNumber(pool, po);
  if (parentDrawingNo) {
    po.drawing_no = parentDrawingNo;
  }

  // Filter out FG and Sub Assembly items
  const filteredItems = items.filter(item => {
    const type = (item.material_type || '').toUpperCase();
    return type !== 'FG' && type !== 'FINISHED GOOD' && type !== 'SUB_ASSEMBLY' && type !== 'SUB ASSEMBLY';
  });

  const uniqueDwgNos = new Set();
  for (const item of filteredItems) {
    const isCurrentValid = item.drawing_no && !/^(RM-|OTH-|SFG-|FG-|GEN-|CAT-)/i.test(item.drawing_no) && item.drawing_no !== '—';
    if (!isCurrentValid) {
      const resolvedDwg = await getItemParentDrawingNumber(pool, item);
      item.drawing_no = resolvedDwg || parentDrawingNo || item.drawing_no;
    }

    if (item.drawing_no) {
      const isItemCodePattern = /^(RM-|OTH-|SFG-|FG-|GEN-|CAT-)/i.test(item.drawing_no);
      if (isItemCodePattern || item.drawing_no === '—') {
        item.drawing_no = '—';
      }
    } else {
      item.drawing_no = '—';
    }

    if (item.drawing_no && item.drawing_no !== '—') {
      uniqueDwgNos.add(item.drawing_no);
    }
  }

  if (po.po_type !== 'DIRECT_COMPANY' && (po.is_merged === 1 || po.is_merged === true || uniqueDwgNos.size > 1)) {
    po.drawing_no = 'Merged Drawings';
    po.finished_good = `${uniqueDwgNos.size} Drawings`;
  } else if (uniqueDwgNos.size === 1 && (!po.drawing_no || po.drawing_no === '—')) {
    po.drawing_no = Array.from(uniqueDwgNos)[0];
  }

  // Use the total_amount stored in po if available, otherwise calculate from filtered items
  if (!po.total_amount || po.total_amount === 0) {
    po.total_amount = filteredItems.reduce((sum, item) => sum + (parseFloat(item.total_amount) || 0), 0);
  }

  return { ...po, items: filteredItems };
};

const updatePurchaseOrder = async (poId, payload, userId = null) => {
  const { 
    status, 
    poNumber, 
    expectedDeliveryDate, 
    notes, 
    items, 
    vendorId, 
    discount_type, 
    discount_value, 
    discount_amount,
    freight_charges,
    customerPoNo,
    customer_po_no,
    orderDate,
    order_date,
    companyId,
    company_id,
    hostCompanyId
  } = payload;

  const validStatuses = ['PO_REQUEST', 'DRAFT', 'ORDERED', 'SENT', 'ACKNOWLEDGED', 'RECEIVED', 'PARTIALLY_RECEIVED', 'APPROVED', 'PENDING_PAYMENT', 'PAID', 'COMPLETED', 'CLOSED', 'FULFILLED'];
  if (status && !validStatuses.includes(status)) {
    const error = new Error('Invalid status');
    error.statusCode = 400;
    throw error;
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [existing] = await connection.query('SELECT * FROM purchase_orders WHERE id = ? FOR UPDATE', [poId]);
    if (!existing.length) {
      throw new Error('Purchase Order not found');
    }

    // Admin approval rules
    if (existing[0].status === 'PENDING_APPROVAL') {
      throw poApprovalService.httpError(`Purchase Order ${existing[0].po_number} is pending Admin approval and cannot be edited until it is approved or rejected.`, 400);
    }
    if (status && poApprovalService.UNAPPROVED_STATUSES.includes(existing[0].status) && !['DRAFT', 'PO_REQUEST'].includes(status)) {
      throw poApprovalService.httpError(`Purchase Order ${existing[0].po_number} is not approved. Send it for Admin approval; it cannot be moved to ${status} directly.`, 403);
    }
    const commercialBefore = await poApprovalService.getCommercialSnapshot(connection, poId);

    const updates = [];
    const params = [];

    if (status) {
      updates.push('status = ?');
      params.push(status);

      if (status === 'FULFILLED') {
        // Automatically mark all items as accepted when fulfilled
        await connection.execute(
          'UPDATE purchase_order_items SET accepted_quantity = quantity WHERE purchase_order_id = ?',
          [poId]
        );
      }
    }
    if (poNumber) {
      updates.push('po_number = ?');
      params.push(poNumber);
    }
    if (customerPoNo !== undefined || customer_po_no !== undefined) {
      updates.push('customer_po_no = ?');
      params.push(customerPoNo !== undefined ? customerPoNo : customer_po_no);
    }
    if (companyId !== undefined || company_id !== undefined) {
      const compVal = companyId !== undefined ? companyId : company_id;
      updates.push('company_id = ?');
      params.push(compVal ? parseInt(compVal) : null);
    }
    // Issuing billing profile (Company Master) chosen on the PO; empty keeps the quotation's company
    if (hostCompanyId !== undefined) {
      updates.push('host_company_id = ?');
      params.push(parseInt(hostCompanyId, 10) || null);
    }
    if (orderDate !== undefined || order_date !== undefined) {
      const oDate = orderDate !== undefined ? orderDate : order_date;
      if (oDate) {
        updates.push('created_at = ?');
        params.push(oDate);
      }
    }
    if (expectedDeliveryDate !== undefined) {
      updates.push('expected_delivery_date = ?');
      params.push(expectedDeliveryDate);
    }
    if (notes !== undefined) {
      updates.push('notes = ?');
      params.push(notes);
    }
    if (vendorId !== undefined) {
      updates.push('vendor_id = ?');
      params.push(vendorId ? parseInt(vendorId) : null);
    }
    if (discount_type !== undefined) {
      updates.push('discount_type = ?');
      params.push(discount_type);
    }
    if (discount_value !== undefined) {
      updates.push('discount_value = ?');
      params.push(parseFloat(discount_value) || 0);
    }
    if (discount_amount !== undefined) {
      updates.push('discount_amount = ?');
      params.push(parseFloat(discount_amount) || 0);
    }
    if (freight_charges !== undefined) {
      updates.push('freight_charges = ?');
      params.push(Math.max(0, parseFloat(freight_charges) || 0));
    }

    if (updates.length > 0) {
      params.push(poId);
      await connection.execute(
        `UPDATE purchase_orders SET ${updates.join(', ')} WHERE id = ?`,
        params
      );
    }

    if (items && Array.isArray(items)) {
      const isDirect = existing[0].po_type === 'DIRECT_COMPANY' || existing[0].source === 'DIRECT_COMPANY_PURCHASE';

      // Delete items removed in UI edit mode
      const incomingItemIds = items.map(i => i.id).filter(id => id !== undefined && id !== null && id !== '');
      if (incomingItemIds.length > 0) {
        await connection.query(
          `DELETE FROM purchase_order_items WHERE purchase_order_id = ? AND id NOT IN (?)`,
          [poId, incomingItemIds]
        );
      }

      const parentDrawingNo = await getParentDrawingNumber(connection, {
        quotation_id: existing[0].quotation_id,
        mr_id: existing[0].mr_id,
        sales_order_id: existing[0].sales_order_id
      });

      // Material type for lines added in Edit PO: same value as lines created from MR/quotation —
      // the item group, normalised (e.g. "raw Material" → RAW_MATERIAL). Existing lines are not touched.
      const normGroup = (g) => {
        const s = String(g || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
        return s || null;
      };
      const [groupRows] = await connection.query('SELECT name FROM item_groups');
      const knownGroups = new Set(groupRows.map(g => normGroup(g.name)).filter(Boolean));
      const resolveNewLineMaterialType = async (item) => {
        const fromGroup = normGroup(item.item_group);
        if (fromGroup) return fromGroup;
        const fromType = normGroup(item.material_type);
        if (fromType && knownGroups.has(fromType)) return fromType; // caller already sent the group
        if (item.item_code) {
          const [[sb]] = await connection.query(
            "SELECT material_type FROM stock_balance WHERE item_code = ? AND material_type IS NOT NULL AND TRIM(material_type) <> '' ORDER BY id DESC LIMIT 1",
            [item.item_code]
          );
          if (sb && sb.material_type) return sb.material_type;
        }
        return null;
      };

      for (const item of items) {
        const qty = parseFloat(item.quantity) || 0;
        const designQty = parseFloat(item.design_qty !== undefined && item.design_qty !== null ? item.design_qty : qty);
        const rate = parseFloat(item.unit_rate !== undefined && item.unit_rate !== null ? item.unit_rate : (item.rate || 0));
        const amount = calculatePOItemAmount(item, isDirect);

        // Default to 18% GST (9% CGST + 9% SGST)
        const cgstPercent = parseFloat(item.cgst_percent) || 9;
        const sgstPercent = parseFloat(item.sgst_percent) || 9;
        const cgstAmount = Number(((amount * cgstPercent) / 100).toFixed(2));
        const sgstAmount = Number(((amount * sgstPercent) / 100).toFixed(2));
        const totalItemAmount = Number((amount + cgstAmount + sgstAmount).toFixed(2));

        let targetDrawingNo = item.drawing_no;
        if (targetDrawingNo) {
          const isItemCodePattern = /^(RM-|OTH-|SFG-|FG-|GEN-|CAT-)/i.test(targetDrawingNo);
          if (isItemCodePattern) {
            targetDrawingNo = null;
          }
        }
        if (!targetDrawingNo) {
          targetDrawingNo = parentDrawingNo;
        }

        const matName = item.material_name || item.description || item.item_code || null;
        const desc = item.description || item.material_name || item.item_code || null;

        if (item.id) {
          await connection.execute(
            `UPDATE purchase_order_items 
             SET unit_rate = ?, amount = ?, cgst_percent = ?, cgst_amount = ?, sgst_percent = ?, sgst_amount = ?, total_amount = ?, quantity = ?, design_qty = ?, planned_qty = ?, description = ?, item_code = ?, unit = ?,
                 length = ?, width = ?, thickness = ?, diameter = ?, outer_diameter = ?, density = ?, weight_per_unit = ?, drawing_no = ?, shape_type = ?, material_name = ?,
                 item_note = CASE WHEN ? = 1 THEN ? ELSE item_note END
             WHERE id = ? AND purchase_order_id = ?`,
            [
              rate, amount, cgstPercent, cgstAmount, sgstPercent, sgstAmount, totalItemAmount, qty, designQty, parseFloat(item.planned_qty) || designQty || 0, desc, item.item_code, item.unit || 'NOS',
              item.length || 0, item.width || 0, item.thickness || 0, item.diameter || 0, item.outer_diameter || 0, item.density || 0, item.weight_per_unit || 0,
              targetDrawingNo || null,
              item.shape_type || item.shape_name || item.shape || null,
              matName,
              // remark changes only when the screen sends it (older callers keep the saved remark)
              item.item_note !== undefined ? 1 : 0, cleanPoNote(item.item_note),
              item.id, poId
            ]
          );
        } else {
          const newLineMaterialType = await resolveNewLineMaterialType(item);
          await connection.execute(
            `INSERT INTO purchase_order_items
             (purchase_order_id, item_code, description, quantity, design_qty, planned_qty, unit, unit_rate, amount, cgst_percent, cgst_amount, sgst_percent, sgst_amount, total_amount,
              length, width, thickness, diameter, outer_diameter, density, weight_per_unit, drawing_no, shape_type, material_name, material_type, item_note)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              poId, item.item_code, desc, qty, designQty, parseFloat(item.planned_qty) || designQty || 0, item.unit || 'NOS', rate, amount, cgstPercent, cgstAmount, sgstPercent, sgstAmount, totalItemAmount,
              item.length || 0, item.width || 0, item.thickness || 0, item.diameter || 0, item.outer_diameter || 0, item.density || 0, item.weight_per_unit || 0,
              targetDrawingNo || null,
              item.shape_type || item.shape_name || item.shape || null,
              matName,
              newLineMaterialType,
              cleanPoNote(item.item_note)
            ]
          );
        }
      }

      const targetDiscType = discount_type !== undefined ? discount_type : (existing[0].discount_type || 'AMOUNT');
      const targetDiscVal = discount_value !== undefined ? (parseFloat(discount_value) || 0) : (parseFloat(existing[0].discount_value) || 0);
      let targetDiscAmt = discount_amount !== undefined ? (parseFloat(discount_amount) || 0) : (parseFloat(existing[0].discount_amount) || 0);

      const subtotal = items.reduce((sum, item) => {
        return sum + calculatePOItemAmount(item, isDirect);
      }, 0);

      if (targetDiscType === 'PERCENTAGE') {
        targetDiscAmt = Number(((subtotal * targetDiscVal) / 100).toFixed(2));
      } else {
        if (targetDiscAmt === 0 && targetDiscVal > 0) {
          targetDiscAmt = Number(Math.min(targetDiscVal, subtotal).toFixed(2));
        } else {
          targetDiscAmt = Number(Math.min(targetDiscAmt, subtotal).toFixed(2));
        }
      }

      // Loading / Forwarding / Transport charges (sent now, else the PO's saved value): taxed with the goods
      const targetFreight = Math.max(0, Number((parseFloat(freight_charges !== undefined ? freight_charges : existing[0].freight_charges) || 0).toFixed(2)));
      const taxableAmount = Number((Math.max(0, subtotal - targetDiscAmt) + targetFreight).toFixed(2));
      const cgstTotal = Number((taxableAmount * 0.09).toFixed(2));
      const sgstTotal = Number((taxableAmount * 0.09).toFixed(2));
      const grandTotal = Number((taxableAmount + cgstTotal + sgstTotal).toFixed(2));

      await connection.execute(
        'UPDATE purchase_orders SET total_amount = ?, discount_type = ?, discount_value = ?, discount_amount = ? WHERE id = ?',
        [grandTotal, targetDiscType, targetDiscVal, targetDiscAmt, poId]
      );
    }

    // Commercial change after approval → re-approval (or refused once received / accounted)
    const revision = await poApprovalService.applyRevisionRules(connection, existing[0], commercialBefore, userId);

    await connection.commit();
    return revision.revised
      ? { id: poId, status: 'DRAFT', reapprovalRequired: true }
      : { id: poId, status };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const deletePurchaseOrder = async (poId) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [[delPo]] = await connection.query('SELECT po_number, status FROM purchase_orders WHERE id = ? FOR UPDATE', [poId]);
    if (delPo && delPo.status === 'PENDING_APPROVAL') {
      throw poApprovalService.httpError(`Purchase Order ${delPo.po_number} is pending Admin approval and cannot be deleted.`, 400);
    }
    await connection.execute('DELETE FROM purchase_order_items WHERE purchase_order_id = ?', [poId]);
    await connection.execute('DELETE FROM purchase_orders WHERE id = ?', [poId]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const getPurchaseOrderStats = async () => {
  const [stats] = await pool.query(`
    SELECT 
      COUNT(*) as total_pos,
      SUM(CASE WHEN status = 'DRAFT' THEN 1 ELSE 0 END) as draft_pos,
      SUM(CASE WHEN status = 'ORDERED' THEN 1 ELSE 0 END) as submitted_pos,
      SUM(CASE WHEN status IN ('ORDERED', 'Sent ', 'ACKNOWLEDGED') THEN 1 ELSE 0 END) as to_receive_pos,
      SUM(CASE WHEN status = 'PARTIALLY_RECEIVED' THEN 1 ELSE 0 END) as partial_pos,
      SUM(CASE WHEN status IN ('RECEIVED', 'COMPLETED', 'FULFILLED') THEN 1 ELSE 0 END) as fulfilled_pos,
      SUM(total_amount) as total_value
    FROM purchase_orders
  `);

  return stats[0] || {
    total_pos: 0,
    draft_pos: 0,
    submitted_pos: 0,
    to_receive_pos: 0,
    partial_pos: 0,
    fulfilled_pos: 0,
    total_value: 0
  };
};

const getPOMaterialRequests = async (filters = {}) => {
  let query = `
    SELECT 
      po.id as po_id,
      po.po_number,
      po.created_at as po_date,
      v.vendor_name,
      poi.item_code,
      poi.material_name,
      poi.material_type,
      poi.drawing_no,
      poi.description,
      poi.quantity as po_qty,
      poi.unit,
      poi.accepted_quantity,
      CASE WHEN (COALESCE(poi.length,0) + COALESCE(poi.width,0) + COALESCE(poi.thickness,0) + COALESCE(poi.diameter,0) + COALESCE(poi.outer_diameter,0)) > 0 THEN COALESCE(poi.length, 0) ELSE COALESCE(sbd.length, 0) END as length,
      CASE WHEN (COALESCE(poi.length,0) + COALESCE(poi.width,0) + COALESCE(poi.thickness,0) + COALESCE(poi.diameter,0) + COALESCE(poi.outer_diameter,0)) > 0 THEN COALESCE(poi.width, 0) ELSE COALESCE(sbd.width, 0) END as width,
      CASE WHEN (COALESCE(poi.length,0) + COALESCE(poi.width,0) + COALESCE(poi.thickness,0) + COALESCE(poi.diameter,0) + COALESCE(poi.outer_diameter,0)) > 0 THEN COALESCE(poi.thickness, 0) ELSE COALESCE(sbd.thickness, 0) END as thickness,
      CASE WHEN (COALESCE(poi.length,0) + COALESCE(poi.width,0) + COALESCE(poi.thickness,0) + COALESCE(poi.diameter,0) + COALESCE(poi.outer_diameter,0)) > 0 THEN COALESCE(poi.diameter, 0) ELSE COALESCE(sbd.diameter, 0) END as diameter,
      CASE WHEN (COALESCE(poi.length,0) + COALESCE(poi.width,0) + COALESCE(poi.thickness,0) + COALESCE(poi.diameter,0) + COALESCE(poi.outer_diameter,0)) > 0 THEN COALESCE(poi.outer_diameter, 0) ELSE COALESCE(sbd.outer_diameter, 0) END as outer_diameter,
      COALESCE(NULLIF(poi.density, 0), sb.density, 0) as density,
      COALESCE(NULLIF(poi.weight_per_unit, 0), sb.weight_per_unit, 0) as weight_per_unit,
      (poi.quantity - IFNULL((
        SELECT SUM(pri.received_quantity)
        FROM po_receipt_items pri
        JOIN po_receipts pr ON pr.id = pri.receipt_id
        WHERE pri.po_item_id = poi.id AND pr.status != 'REJECTED'
      ), 0)) as pending_grn_qty,
      po.expected_delivery_date,
      po.store_acceptance_status,
      po.store_acceptance_date,
      po.store_acceptance_notes,
      poi.id as po_item_id
    FROM purchase_orders po
    JOIN vendors v ON v.id = po.vendor_id
    JOIN purchase_order_items poi ON poi.purchase_order_id = po.id
    LEFT JOIN (
      SELECT 
        item_code, 
        MAX(length) as length,
        MAX(width) as width,
        MAX(thickness) as thickness,
        MAX(diameter) as diameter,
        MAX(outer_diameter) as outer_diameter,
        MAX(density) as density,
        MAX(weight_per_unit) as weight_per_unit
      FROM stock_balance 
      GROUP BY item_code
    ) sb ON poi.item_code = sb.item_code
    LEFT JOIN (
      -- stock dimensions are used only when the item code has exactly one distinct dimension set
      SELECT item_code, MAX(length) as length, MAX(width) as width, MAX(thickness) as thickness,
             MAX(diameter) as diameter, MAX(outer_diameter) as outer_diameter
      FROM stock_balance
      WHERE (COALESCE(length,0) + COALESCE(width,0) + COALESCE(thickness,0) + COALESCE(diameter,0) + COALESCE(outer_diameter,0)) > 0
      GROUP BY item_code
      HAVING COUNT(DISTINCT CONCAT_WS('|', COALESCE(length,0), COALESCE(width,0), COALESCE(thickness,0), COALESCE(diameter,0), COALESCE(outer_diameter,0))) = 1
    ) sbd ON poi.item_code = sbd.item_code
    WHERE 1=1
    AND UPPER(poi.material_type) NOT IN ('FG', 'FINISHED GOOD', 'SUB_ASSEMBLY', 'SUB ASSEMBLY')
  `;
  const params = [];

  if (filters.status) {
    query += ' AND po.store_acceptance_status = ?';
    params.push(filters.status);
  }

  query += ' ORDER BY po.created_at DESC';

  const [rows] = await pool.query(query, params);
  return rows;
};

// Approval is Admin-only and requires the PO to be PENDING_APPROVAL (see poApprovalService).
// Same effects as before on approval: ORDERED, approved_by / approved_at, Material Request → PO_CREATED.
const approvePurchaseOrder = async (poId, userId, remarks = null, adminId = null, printSignature = true) => poApprovalService.approvePurchaseOrder(poId, userId, remarks, adminId, printSignature);

const bulkApprovePurchaseOrders = async (poIds, userId, remarks = null, adminId = null) => poApprovalService.bulkApprovePurchaseOrders(poIds, userId, remarks, adminId);

const handleStoreAcceptance = async (poId, payload) => {
  const { status, notes, items } = payload;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // Update PO status
    await connection.execute(
      `UPDATE purchase_orders 
       SET store_acceptance_status = ?, 
           store_acceptance_date = CURRENT_TIMESTAMP,
           store_acceptance_notes = ?
       WHERE id = ?`,
      [status, notes || null, poId]
    );

    // If accepted, we might want to update item-level accepted quantities if provided
    if (status === 'ACCEPTED' && items && Array.isArray(items)) {
      for (const item of items) {
        await connection.execute(
          `UPDATE purchase_order_items 
           SET accepted_quantity = ? 
           WHERE id = ? AND purchase_order_id = ?`,
          [item.accepted_quantity, item.po_item_id, poId]
        );
      }
    } else if (status === 'ACCEPTED') {
      // Default to full quantity if not specified
      await connection.execute(
        `UPDATE purchase_order_items 
         SET accepted_quantity = quantity 
         WHERE purchase_order_id = ?`,
        [poId]
      );
    }

    await connection.commit();
    return { success: true, poId, status };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

// Standardized dimension formatting helper mirroring ItemsMaster / formatters.js across all shapes
const formatItemDimensions = (item) => {
  if (!item) return '—';

  const len = parseFloat(item.length || 0);
  const wid = parseFloat(item.width || 0);
  const thk = parseFloat(item.thickness || 0);
  const dia = parseFloat(item.diameter || 0);
  const od = parseFloat(item.outer_diameter || item.outerDiameter || 0);

  if (len === 0 && wid === 0 && thk === 0 && dia === 0 && od === 0) {
    return '—';
  }

  const explicitShape = (item.shape_type || item.shape_name || item.shape || '').toLowerCase().trim();
  const matNameStr = (item.material_name || item.name || item.item_name || item.description || '').toLowerCase().trim();
  const hasPlateDims = wid > 0 || thk > 0;
  const isPlateMaterial = !explicitShape && (matNameStr.includes('plate') || matNameStr.includes('sheet')) && hasPlateDims;

  let shape = (
    explicitShape ? explicitShape :
      (isPlateMaterial ? matNameStr : (matNameStr || item.item_code || ''))
  ).toLowerCase();

  let matchedShape = '';
  if (shape.includes('flange')) {
    matchedShape = 'flange';
  } else if (shape.includes('threaded') || shape.includes('thread')) {
    matchedShape = 'threaded rod';
  } else if (shape.includes('square tube') || (shape.includes('square') && shape.includes('tube'))) {
    matchedShape = 'square tube';
  } else if (shape.includes('square bar') || (shape.includes('square') && !shape.includes('tube'))) {
    matchedShape = 'square bar';
  } else if (shape.includes('rectangular tube') || shape.includes('rect tube') || (shape.includes('rect') && shape.includes('tube'))) {
    matchedShape = 'rectangular tube';
  } else if (shape.includes('rectangular bar') || (shape.includes('rect') && shape.includes('bar'))) {
    matchedShape = 'rectangular bar';
  } else if (shape.includes('hex') || shape.includes('hexagonal')) {
    matchedShape = 'hexagonal bar';
  } else if (shape.includes('unequal angle') || shape.includes('ua ')) {
    matchedShape = 'unequal angle';
  } else if (shape.includes('equal angle') || shape.includes('ea ')) {
    matchedShape = 'equal angle';
  } else if (shape.includes('angle')) {
    matchedShape = 'angle';
  } else if (shape.includes('flat') || shape === 'fl' || shape.startsWith('fl ')) {
    matchedShape = 'flat bar';
  } else if (shape.includes('plate') || shape.includes('sheet')) {
    matchedShape = 'plate';
  } else if (shape.includes('pipe') || shape.includes('tube')) {
    matchedShape = 'pipe';
  } else if (shape.includes('round') || shape.includes('rod') || shape.includes('bar')) {
    if (thk > 0 && !shape.includes('round') && !shape.includes('bar')) {
      matchedShape = 'threaded rod';
    } else {
      matchedShape = 'round bar';
    }
  } else {
    // Fallback detection by dimension values
    if (getHollowPipeId(item, od, thk, dia) > 0) {
      matchedShape = 'pipe';
    } else if (dia > 0) {
      matchedShape = 'round bar';
    } else if (od > 0 && thk > 0) {
      matchedShape = 'pipe';
    } else if (wid > 0 && od > 0 && thk > 0 && len > 0) {
      matchedShape = 'rectangular tube';
    } else if (wid > 0 && thk > 0 && len > 0) {
      matchedShape = 'plate';
    } else if (wid > 0 && len > 0) {
      matchedShape = 'hexagonal bar';
    } else {
      matchedShape = 'plate';
    }
  }

  const n = (val) => {
    if (val === undefined || val === null || val === '' || isNaN(parseFloat(val)) || parseFloat(val) === 0) return null;
    const num = parseFloat(val);
    return num % 1 === 0 ? num.toFixed(0) : num.toFixed(1);
  };

  matchedShape = resolveDiameterlessShape(matchedShape, dia, od, wid, thk);
  let prefix = '';
  let dimStr = '';
  const hollowId = matchedShape === 'pipe' ? getHollowPipeId(item, od, thk, dia) : 0;

  // Labeled value, e.g. "W:300"; dropped (like n) when the value is empty / 0
  const lbl = (label, val) => { const v = n(val); return v ? `${label}:${v}` : null; };

  if (matchedShape === 'flange') {
    prefix = 'FLG';
    dimStr = [lbl('OD', od), lbl('ID', dia), lbl('T', thk)].filter(Boolean).join(' × ');
  } else if (matchedShape === 'pipe' && hollowId > 0) {
    prefix = 'PIPE';
    dimStr = [lbl('OD', od), lbl('ID', hollowId), lbl('LNT', len)].filter(Boolean).join(' × ');
  } else if (matchedShape === 'plate') {
    prefix = 'PL';
    const parts = [lbl('W', wid), lbl('H', len), lbl('T', thk)].filter(Boolean);
    dimStr = parts.join(' × ');
  } else if (matchedShape === 'flat bar') {
    prefix = 'FL';
    const hOrT = thk > 0 ? thk : (od > 0 ? od : 0);
    const parts = [lbl('W', wid), lbl('T', hOrT), lbl('LNT', len)].filter(Boolean);
    dimStr = parts.join(' × ');
  } else if (matchedShape === 'round bar') {
    prefix = 'RB';
    const dVal = dia > 0 ? dia : (od > 0 ? od : wid);
    const parts = [lbl('Ø', dVal), lbl('LNT', len)].filter(Boolean);
    dimStr = parts.join(' × ');
  } else if (matchedShape === 'hexagonal bar') {
    prefix = 'HEX';
    const parts = [lbl('AF', wid), lbl('LNT', len)].filter(Boolean);
    dimStr = parts.join(' × ');
  } else if (matchedShape === 'square bar') {
    prefix = 'SB';
    const parts = [lbl('A', wid), lbl('LNT', len)].filter(Boolean);
    dimStr = parts.join(' × ');
  } else if (matchedShape === 'rectangular bar') {
    prefix = 'REC';
    const parts = [lbl('W', wid), lbl('H', od), lbl('LNT', len)].filter(Boolean);
    dimStr = parts.join(' × ');
  } else if (matchedShape === 'pipe') {
    prefix = 'PIPE';
    const odVal = od > 0 ? od : dia;
    const parts = [lbl('OD', odVal), lbl('T', thk), lbl('LNT', len)].filter(Boolean);
    dimStr = parts.join(' × ');
  } else if (matchedShape === 'square tube') {
    prefix = 'SQT';
    const parts = [lbl('A', wid), lbl('T', thk), lbl('LNT', len)].filter(Boolean);
    dimStr = parts.join(' × ');
  } else if (matchedShape === 'rectangular tube') {
    prefix = 'RCT';
    const parts = [lbl('W', wid), lbl('H', od), lbl('T', thk), lbl('LNT', len)].filter(Boolean);
    dimStr = parts.join(' × ');
  } else if (matchedShape === 'threaded rod') {
    prefix = 'TR';
    const dVal = dia > 0 ? dia : od;
    const pVal = parseFloat(item.thread_pitch || item.threadPitch || thk || 0);
    const parts = [`OD:${n(dVal)}`, lbl('P', pVal), lbl('LNT', len)].filter(Boolean);
    dimStr = parts.join(' × ');
  } else if (matchedShape === 'angle') {
    prefix = 'L';
    const parts = [n(wid), n(od || thk), n(thk), n(len)].filter(Boolean);
    dimStr = parts.join(' × ');
  } else if (matchedShape === 'equal angle') {
    prefix = 'EA';
    const parts = [n(wid), n(wid), n(thk), n(len)].filter(Boolean);
    dimStr = parts.join(' × ');
  } else if (matchedShape === 'unequal angle') {
    prefix = 'UA';
    const parts = [n(wid), n(od), n(thk), n(len)].filter(Boolean);
    dimStr = parts.join(' × ');
  } else {
    const parts = [n(wid), n(od), n(thk), n(dia), n(len)].filter(Boolean);
    dimStr = parts.join(' × ');
  }

  if (!dimStr) return '—';
  return `${prefix} ${dimStr} mm`.trim();
};

const generatePurchaseOrderPDF = async (poId) => {
  const po = await getPurchaseOrderById(poId);
  const [vendorRows] = await pool.query('SELECT * FROM vendors WHERE id = ?', [po.vendor_id]);
  const vendor = vendorRows[0] || {};

  // Fallback for contact info from contacts table
  let phone = vendor.phone;
  let email = vendor.email;
  if (!phone || phone === 'N/A' || !email || email === 'N/A') {
    const [contactRows] = await pool.query(
      "SELECT phone, email FROM contacts WHERE company_id = ? AND contact_type = 'PRIMARY' LIMIT 1",
      [po.vendor_id]
    );
    if (contactRows.length > 0) {
      if (!phone || phone === 'N/A') phone = contactRows[0].phone;
      if (!email || email === 'N/A') email = contactRows[0].email;
    }
  }

  // Fallback for location from company_addresses
  let location = vendor.location;
  if (!location || location === 'N/A' || location === '') {
    const [addressRows] = await pool.query(
      "SELECT line1, line2, city, state, pincode FROM company_addresses WHERE company_id = ? AND address_type = 'BILLING' LIMIT 1",
      [po.vendor_id]
    );
    if (addressRows.length > 0) {
      const addr = addressRows[0];
      location = [addr.line1, addr.line2, addr.city, addr.state, addr.pincode]
        .filter(part => part && String(part).trim() !== '')
        .join(', ');
    }
  }

  const adminCompanyMasterService = require('./adminCompanyMasterService');
  let activeCompany = null;

  // 0. Billing profile chosen on the PO itself
  if (po.host_company_id) {
    try {
      activeCompany = await adminCompanyMasterService.getCompanyById(po.host_company_id);
    } catch (err) {
      console.error('Error fetching PO host_company_id:', err);
    }
  }

  // 1. If PO is linked to a quotation, check its host_company_id
  if (!activeCompany && po.quotation_id) {
    try {
      const [quoteRow] = await pool.query('SELECT host_company_id FROM quotations WHERE id = ?', [po.quotation_id]);
      if (quoteRow.length > 0 && quoteRow[0].host_company_id) {
        activeCompany = await adminCompanyMasterService.getCompanyById(quoteRow[0].host_company_id);
      }
    } catch (err) {
      console.error('Error fetching quotation host_company_id:', err);
    }
  }

  // 2. If the PO is linked to a sales order, we can check if it has a host_company_id
  if (!activeCompany && po.sales_order_id) {
    try {
      const [soRow] = await pool.query('SELECT host_company_id FROM sales_orders WHERE id = ?', [po.sales_order_id]);
      if (soRow.length > 0 && soRow[0].host_company_id) {
        activeCompany = await adminCompanyMasterService.getCompanyById(soRow[0].host_company_id);
      }
    } catch (err) {
      console.error('Error fetching sales order host_company_id:', err);
    }
  }

  // 3. Fallback to MR-linked sales order host_company_id
  if (!activeCompany && po.mr_id) {
    try {
      const [mrRow] = await pool.query(
        `SELECT so.host_company_id 
         FROM material_requests mr 
         JOIN production_plans pp ON mr.plan_id = pp.id 
         JOIN sales_orders so ON pp.sales_order_id = so.id 
         WHERE mr.id = ? LIMIT 1`,
        [po.mr_id]
      );
      if (mrRow.length > 0 && mrRow[0].host_company_id) {
        activeCompany = await adminCompanyMasterService.getCompanyById(mrRow[0].host_company_id);
      }
    } catch (err) {
      console.error('Error fetching MR host_company_id:', err);
    }
  }

  // Final fallback to active company
  if (!activeCompany) {
    try {
      activeCompany = await adminCompanyMasterService.getActiveCompany();
    } catch (err) {
      console.error('Error fetching active company:', err);
    }
  }

  const hostCompanyName = activeCompany?.company_name || 'SP TECHPIONEER PRIVATE LIMITED';
  const hostCompanyAddress = activeCompany?.company_address || 'Plot No. 97, Sector 7, PCNTDA,\nBhosari, Pune - 411026, Maharashtra, India';
  const hostCompanyAddressHtml = hostCompanyAddress ? hostCompanyAddress.replace(/\n/g, '<br/>') : 'Plot No. 97, Sector 7, PCNTDA,<br/>Bhosari, Pune - 411026, Maharashtra, India';
  const hostGSTIN = activeCompany?.gstin || '27AAPCS1193L1ZQ';
  const hostCIN = activeCompany?.cin || 'U29309PN2021PTC201234';
  const hostPAN = activeCompany?.pan || 'N/A';

  const { getHostCompanyLogoBase64, getHostCompanySignatureBase64 } = require('../utils/hostCompanyLogoHelper');
  const logoBase64 = getHostCompanyLogoBase64(activeCompany);
  const signatureBase64 = getHostCompanySignatureBase64(activeCompany);
  // Admin Master person who approved this PO: their authorized signature goes in the "Approved By" box
  const approver = await require('./adminMasterService').getApproverForPdf(po.approved_admin_id, po.print_approver_signature !== 0 && po.print_approver_signature !== false);

  const htmlTemplate = `
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0"/>
<title>Purchase Order - {{hostCompanyName}}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 8mm;
  }

  * {
    margin: 0;
    padding: 0;
    box-sizing: border-box;
    font-family: Arial, Helvetica, sans-serif;
  }

  body {
    background: #fff;
    -webkit-print-color-adjust: exact;
  }

  .po-container {
    width: 100%;
    border: 1.5px solid #000;
    box-sizing: border-box;
    display: flex;
    flex-direction: column;
  }

  .header-table {
    width: 100%;
    border-collapse: collapse;
    border-bottom: 1.5px solid #000;
  }
  
  .header-table td {
    vertical-align: top;
    padding: 6px;
  }

  .logo-box {
    width: 60px;
    height: 70px;
    border: 1px solid #000;
    display: flex;
    align-items: center;
    justify-content: center;
    background: #f4dca3;
    font-weight: bold;
    flex-direction: column;
    overflow: hidden;
    margin-right: 12px;
  }

  .company-title {
    font-size: 11px;
    font-weight: bold;
    margin-bottom: 4px;
    color: #000;
    text-transform: uppercase;
  }

  .company-address {
    font-size: 7.5px;
    line-height: 1.3;
    color: #333;
    margin-bottom: 4px;
  }

  .company-meta {
    font-size: 7.5px;
    margin-bottom: 1px;
    color: #000;
  }

  .created-by-table {
    width: 100%;
    font-size: 7.5px;
    border-collapse: collapse;
  }

  .created-by-table td {
    padding: 1px 0;
    vertical-align: top;
  }

  .po-title-block {
    text-align: center;
    font-weight: bold;
    font-size: 11px;
    padding: 4px;
    border-bottom: 1.5px solid #000;
    letter-spacing: 0.5px;
    background: #fff;
  }

  .po-details-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 7.5px;
  }

  .po-details-table td {
    border-bottom: 0.5px solid #000;
    border-right: 0.5px solid #000;
    padding: 3px 4px;
    vertical-align: middle;
  }

  .po-details-table td:last-child {
    border-right: none;
  }

  .middle-table {
    width: 100%;
    border-collapse: collapse;
    border-bottom: 1.5px solid #000;
  }

  .middle-table td {
    vertical-align: top;
    padding: 6px;
  }

  .section-title {
    font-size: 8px;
    font-weight: bold;
    color: #000;
    margin-bottom: 5px;
    border-bottom: 0.5px solid #000;
    padding-bottom: 2px;
    text-transform: uppercase;
  }

  .vendor-name {
    font-size: 8px;
    font-weight: bold;
    margin-bottom: 4px;
    color: #000;
  }

  .address-text {
    font-size: 7.5px;
    line-height: 1.3;
    color: #333;
  }

  .details-subtable {
    width: 100%;
    border-collapse: collapse;
    font-size: 7.5px;
  }

  .details-subtable td {
    padding: 1.5px 0 !important;
    border: none !important;
    vertical-align: top;
  }

  .items-table {
    width: 100%;
    border-collapse: collapse;
    margin-top: -0.5px;
  }

  .items-table th {
    border: 0.5px solid #000;
    padding: 5px 4px;
    font-size: 10px;
    vertical-align: middle;
    background: #f2f2f2;
    font-weight: bold;
    text-align: center;
    text-transform: uppercase;
  }

  .items-table td {
    border: none;
    border-bottom: 0.5px solid #000;
    padding: 5px 4px;
    font-size: 10px;
    vertical-align: middle;
    text-align: center;
  }

  .items-table tr.sub-assembly-row td {
    border-bottom: none;
    font-size: 10px;
  }

  .items-table tr.parent-with-subs td {
    border-bottom: none;
  }

  .items-table tr.last-sub-assembly td {
    border-bottom: 0.5px solid #000;
  }

  .summary-table {
    width: 100%;
    border-collapse: collapse;
    border-top: 1.5px solid #000;
    border-bottom: 1.5px solid #000;
    margin-top: -0.5px;
  }

  .summary-table td {
    vertical-align: top;
    padding: 6px;
  }

  .totals-subtable {
    width: 100%;
    border-collapse: collapse;
    font-size: 7.5px;
  }

  .totals-subtable td {
    padding: 2.5px 4px;
    border: none;
  }

  .totals-subtable tr.grand-total-row td {
    border-top: 1px solid #000;
    font-size: 9px;
    font-weight: bold;
  }

  .bottom-table {
    width: 100%;
    border-collapse: collapse;
  }

  .bottom-table td {
    vertical-align: top;
    padding: 6px;
  }

  .declaration-text {
    font-size: 7.5px;
    line-height: 1.3;
    color: #333;
    margin-bottom: 8px;
  }

  .signature-section {
    text-align: right;
    font-size: 7.5px;
  }

  .signature-box {
    height: 40px;
    display: flex;
    align-items: center;
    justify-content: flex-end;
  }

  .signature-img {
    max-height: 40px;
    max-width: 100px;
    object-fit: contain;
  }

  .footer-row {
    border-top: 1.5px solid #000;
    text-align: center;
    padding: 5px;
    font-size: 7.5px;
    font-weight: bold;
    letter-spacing: 0.5px;
    background: #fff;
  }

  .page-number-row {
    text-align: center;
    padding: 1px 0 3px 0;
    font-size: 7.5px;
    color: #555;
  }

  @media print {
    body {
      background: #fff !important;
      -webkit-print-color-adjust: exact !important;
    }
  }
</style>
</head>
<body>

<div class="po-container">

  <!-- HEADER -->
  <table class="header-table">
    <tr>
      <td style="width: 70%; padding: 6px;">
        <div style="display: flex; align-items: flex-start;">
          <div class="logo-box">
            {{#logoBase64}}
            <img src="{{logoBase64}}" style="max-width: 100%; max-height: 100%; object-fit: contain;" />
            {{/logoBase64}}
            {{^logoBase64}}
            <div style="font-size: 9px;">S P</div>
            <div style="font-size: 12px; margin: 1px 0;">⚙</div>
            <div style="font-size: 9px;">T P</div>
            {{/logoBase64}}
          </div>
          <div>
            <div class="company-title">{{hostCompanyName}}</div>
            <div class="company-address">{{{hostCompanyAddressHtml}}}</div>
            <div class="company-meta"><strong>GSTIN NO.</strong> : {{hostGSTIN}}</div>
            {{#hostCIN}}
            <div class="company-meta"><strong>CIN NO.</strong> : {{hostCIN}}</div>
            {{/hostCIN}}
          </div>
        </div>
      </td>
      
      <td style="width: 30%; border-left: 1.5px solid #000; padding: 0;">
        <div class="po-title-block">PURCHASE ORDER</div>
        <table class="po-details-table">
          <tr>
            <td style="width: 45%; font-weight: bold;">Purchase Order No.</td>
            <td style="width: 5%;">:</td>
            <td>{{po_number}}</td>
          </tr>
          <tr>
            <td style="font-weight: bold;">PO Date</td>
            <td>:</td>
            <td>{{po_date}}</td>
          </tr>
          <tr>
            <td style="font-weight: bold;">Customer PO No.</td>
            <td>:</td>
            <td>{{customer_po_no}}</td>
          </tr>
          <tr>
            <td style="font-weight: bold;">Company Name</td>
            <td>:</td>
            <td>{{company_name}}</td>
          </tr>
        </table>
      </td>
    </tr>
  </table>

  <!-- MIDDLE SECTION -->
  <table class="middle-table">
    <tr>
      <td style="width: 50%; border-right: 1.5px solid #000;">
        <div class="section-title">VENDOR DETAILS</div>
        <div class="vendor-name">{{vendor_name}}</div>
        <div class="address-text">{{{vendor_address_html}}}</div>
        <table class="details-subtable" style="margin-top: 6px;">
          <tr>
            <td style="width: 32%; font-weight: bold;">Contact No</td>
            <td style="width: 5%;">:</td>
            <td>{{phone}}</td>
          </tr>
          <tr>
            <td style="font-weight: bold;">GSTIN NO.</td>
            <td>:</td>
            <td>{{vendor_gstin}}</td>
          </tr>
          <tr>
            <td style="font-weight: bold;">Email</td>
            <td>:</td>
            <td style="word-break: break-all;">{{vendor_email}}</td>
          </tr>
        </table>
      </td>
      
      <td style="width: 50%;">
        <div class="section-title">DISPATCH / SHIP TO ADDRESS</div>
        <div class="vendor-name">{{hostCompanyName}}</div>
        <div class="address-text">{{{dispatchCompanyAddressHtml}}}</div>
        <table class="details-subtable" style="margin-top: 6px;">
          <tr>
            <td style="width: 32%; font-weight: bold;">GSTIN NO.</td>
            <td style="width: 5%;">:</td>
            <td>{{hostGSTIN}}</td>
          </tr>
          <tr>
            <td style="font-weight: bold;">Contact Person</td>
            <td>:</td>
            <td>{{created_by_name}}</td>
          </tr>
          <tr>
            <td style="font-weight: bold;">Contact No</td>
            <td>:</td>
            <td>{{created_by_mobile}}</td>
          </tr>
        </table>
      </td>
    </tr>
  </table>

  <!-- ITEMS TABLE -->
  <table class="items-table">
    <thead>
      <tr>
        <th style="width: 2%;">SL No.</th>
        <th style="width: 6.5%; text-align: center; line-height: 1.3; white-space: nowrap;">Drawing No</th>
        <th style="width: 18.5%; text-align: center; line-height: 1.3;">GRADE</th>
        <th style="width: 24%; text-align: center; line-height: 1.3;">Size</th>
        <th style="width: 4%; text-align: center;">HSN Code</th>
        <th style="width: 5%; text-align: center;">Rate</th>
        <th style="width: 3%; text-align: center; line-height: 1.2;">Qty</th>
        <th style="width: 5%; text-align: center; line-height: 1.2;">Weight</th>
        <th style="width: 7%; text-align: center;">Amount</th>
        <th style="width: 7.5%; text-align: center; line-height: 1.2;">CGST AMT<br/>{{cgst_rate_summary}}%</th>
        <th style="width: 7.5%; text-align: center; line-height: 1.2;">SGST AMT<br/>{{sgst_rate_summary}}%</th>
        <th style="width: 10%; text-align: center;">Total Amount</th>
      </tr>
    </thead>
    <tbody>
      {{#items}}
      <tr {{#has_sub_assemblies}}class="parent-with-subs"{{/has_sub_assemblies}}>
        <td style="text-align: center;">{{sl_no}}</td>
        <td style="text-align: center; font-weight: bold; color: #000; white-space: nowrap;">{{drawing_no}}</td>
        <td style="text-align: center; line-height: 1.25;">
          <strong style="font-size: 10px; color: #000;">{{material_name}}</strong>
        </td>
        <td style="text-align: center; vertical-align: middle; font-weight: bold; color: #000; font-size: 11px; white-space: nowrap;">{{size}}{{#size_note}}<div style="font-size: 8px; font-weight: 600; white-space: normal; word-break: break-word; line-height: 1.15; margin-top: 1px;">({{size_note}})</div>{{/size_note}}</td>
        <td style="text-align: center;">{{hsn_code}}</td>
        <td style="text-align: center;">{{unit_rate}}</td>
        <td style="text-align: center;">{{design_qty}}</td>
        <td style="text-align: center;">{{#is_bought_out}}—{{/is_bought_out}}{{^is_bought_out}}{{required_qty}} {{unit}}{{/is_bought_out}}</td>
        <td style="text-align: center;">{{amount}}</td>
        <td style="text-align: center;">{{cgst_amount}}</td>
        <td style="text-align: center;">{{sgst_amount}}</td>
        <td style="text-align: center; font-weight: bold; color: #000;">{{total_amount}}</td>
      </tr>
      {{#sub_assemblies}}
      <tr class="sub-assembly-row {{#is_last}}last-sub-assembly{{/is_last}}" style="background: #fafafa; font-size: 10px;">
        <td></td>
        <td></td>
        <td style="text-align: left; padding-left: 15px;">{{description}} ({{drawingNo}})</td>
        <td></td>
        <td style="text-align: center;">{{hsn_code}}</td>
        <td style="text-align: right;">{{displayRate}}</td>
        <td></td>
        <td style="text-align: right;">{{displayQuantity}} {{unit}}</td>
        <td style="text-align: right; font-weight: bold;">{{displayTotal}}</td>
        <td></td>
        <td></td>
        <td></td>
        <td></td>
      </tr>
      {{/sub_assemblies}}
      {{/items}}
    </tbody>
  </table>

  <!-- SUMMARY -->
  <table class="summary-table">
    <tr>
      <td style="width: 60%; padding: 8px; border-right: 1.5px solid #000;">
        <div style="font-size: 7.5px; font-weight: bold; margin-bottom: 4px;">Amount Chargeable (in words)</div>
        <div style="font-size: 8.5px; font-weight: bold; text-transform: uppercase; line-height: 1.35; color: #000;">
          INR {{total_amount_words}} ONLY
        </div>
      </td>
      <td style="width: 40%; padding: 0;">
        <table class="totals-subtable">
          <!-- Same breakdown as the PO form: Subtotal − Discount + Charges = Taxable, + CGST + SGST = Grand Total -->
          <tr>
            <td style="width: 55%; padding: 3px 5px; font-weight: bold;">Subtotal</td>
            <td style="width: 5%; text-align: center; padding: 3px 0;">:</td>
            <td style="text-align: right; padding: 3px 5px;">₹ {{subtotal}}</td>
          </tr>
          <tr>
            <td style="padding: 3px 5px; font-weight: bold;">Discount {{#discount_label}}({{discount_label}}){{/discount_label}}</td>
            <td style="text-align: center; padding: 3px 0;">:</td>
            <td style="text-align: right; padding: 3px 5px;">- ₹ {{discount_amount_str}}</td>
          </tr>
          {{#freight_amount_str}}
          <tr>
            <td style="padding: 3px 5px; font-weight: bold;">Loading / Forwarding / Transport</td>
            <td style="text-align: center; padding: 3px 0;">:</td>
            <td style="text-align: right; padding: 3px 5px;">+ ₹ {{freight_amount_str}}</td>
          </tr>
          {{/freight_amount_str}}
          <tr>
            <td style="padding: 3px 5px; font-weight: bold;">Taxable Amount</td>
            <td style="text-align: center; padding: 3px 0;">:</td>
            <td style="text-align: right; padding: 3px 5px; font-weight: bold;">₹ {{taxable_amount_str}}</td>
          </tr>
          <tr>
            <td style="padding: 3px 5px; font-weight: bold;">CGST ({{cgst_rate_summary}}%)</td>
            <td style="text-align: center; padding: 3px 0;">:</td>
            <td style="text-align: right; padding: 3px 5px;">+ ₹ {{cgst_total}}</td>
          </tr>
          <tr>
            <td style="padding: 3px 5px; font-weight: bold;">SGST ({{sgst_rate_summary}}%)</td>
            <td style="text-align: center; padding: 3px 0;">:</td>
            <td style="text-align: right; padding: 3px 5px;">+ ₹ {{sgst_total}}</td>
          </tr>

          <tr class="grand-total-row">
            <td style="padding: 5px; font-size: 9px; font-weight: bold;">Grand Total</td>
            <td style="text-align: center; padding: 5px 0; font-size: 9px; font-weight: bold;">:</td>
            <td style="text-align: right; padding: 5px; font-size: 10px; font-weight: bold;">
              ₹ {{total_amount}}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>

  <!-- BOTTOM SECTION -->
  <table class="bottom-table">
    <tr>
      <td style="width: 50%; border-right: 1.5px solid #000; border-bottom: 1.5px solid #000; vertical-align: top;">
        <div class="section-title">TERMS & CONDITIONS</div>
        <table class="details-subtable">
          <tr>
            <td style="width: 40%; font-weight: bold;">Payment Terms</td>
            <td style="width: 5%;">:</td>
            <td>{{payment_terms}}</td>
          </tr>
          <tr>
            <td style="font-weight: bold;">Freight</td>
            <td>:</td>
            <td>{{freight}}</td>
          </tr>
          <tr>
            <td style="font-weight: bold;">P & F</td>
            <td>:</td>
            <td>{{p_and_f}}</td>
          </tr>
          <tr>
            <td style="font-weight: bold;">Insurance</td>
            <td>:</td>
            <td>{{insurance}}</td>
          </tr>
          <tr>
            <td style="font-weight: bold;">Delivery Terms</td>
            <td>:</td>
            <td>{{delivery_terms}}</td>
          </tr>
          <tr>
            <td style="font-weight: bold;">Your Ref No.</td>
            <td>:</td>
            <td style="word-break: break-all;">{{project_ref}}</td>
          </tr>
          <tr>
            <td style="font-weight: bold;">Our Ref No.</td>
            <td>:</td>
            <td>{{our_ref_no}}</td>
          </tr>
        </table>
      </td>
      
      <td style="width: 50%; border-bottom: 1.5px solid #000; vertical-align: top;">
        <div class="section-title">IMPORTANT NOTES</div>
        <ol style="margin: 0; padding-left: 12px; font-size: 7.5px; line-height: 1.35; color: #333;">
          <li>Please ensure all supplied material meet the requirements specified in PO.</li>
          <li>All the necessary test certificates, data sheets to be provided along with the material.</li>
          <li>Please mention our PO No. & Item Code in your Challan and Invoice.</li>
          <li>General Terms and Conditions as enclosed.</li>
          <li>Subject to Pune jurisdiction only.</li>
          <li>Goods once sold will not be taken back.</li>
        </ol>
      </td>
    </tr>
    <tr>
      <td colspan="2" style="padding: 6px; vertical-align: top;">
        <div class="section-title">DECLARATION</div>
        <div class="declaration-text" style="margin-top: 4px; margin-bottom: 8px; font-size: 7.5px; line-height: 1.35; color: #333;">
          We declare that this Purchase Order is issued for the goods / services as per the terms and conditions mentioned herein.
        </div>
        
        <table style="width: 100%; border-collapse: collapse; margin-top: 6px;">
          <tr>
            <td style="width: 33.33%; border: 1.5px solid #000; padding: 6px; text-align: center; vertical-align: bottom;">
              <div style="height: 35px;"></div>
              <div style="font-size: 8px; font-weight: bold; border-top: 1px dashed #555; padding-top: 3px; color: #000;">Prepared By</div>
            </td>
            <td style="width: 33.33%; border: 1.5px solid #000; border-left: none; padding: 6px; text-align: center; vertical-align: bottom;">
              <div style="height: 35px; display: flex; align-items: flex-end; justify-content: center;">{{#approverSignature}}<img src="{{approverSignature}}" style="max-height: 34px; max-width: 100%; object-fit: contain;" />{{/approverSignature}}</div>
              <div style="font-size: 8px; font-weight: bold; border-top: 1px dashed #555; padding-top: 3px; color: #000;">Approved By{{#approverName}}: {{approverName}}{{/approverName}}</div>
              {{#approverDesignation}}<div style="font-size: 7px; color: #444;">{{approverDesignation}}</div>{{/approverDesignation}}
            </td>
            <td style="width: 33.33%; border: 1.5px solid #000; border-left: none; padding: 6px; text-align: center; vertical-align: bottom;">
              <div style="font-size: 8.5px; font-weight: bold; margin-bottom: 25px; color: #000;">For {{hostCompanyName}}</div>
              <div style="font-size: 8px; font-weight: bold; border-top: 1px dashed #555; padding-top: 3px; color: #000;">Authorized By</div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>

  <!-- FOOTER -->
  <div class="page-number-row" style="margin-top: 5px;">
    Page 1 of 1
  </div>

</div>

</body>
</html>
  `;

  const formatDate = (date) => date ? new Date(date).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric' }).replace(/\//g, '-') : '—';

  const isDirectPO = po.po_type === 'DIRECT_COMPANY' || po.source === 'DIRECT_COMPANY_PURCHASE';
  const getLineAmount = (item) => {
    const calc = calculatePOItemAmount(item, isDirectPO);
    return calc > 0 ? calc : (parseFloat(item.amount) || 0);
  };

  const subtotal = po.items.reduce((sum, item) => sum + getLineAmount(item), 0);
  const taxInclusiveSubtotal = po.items.reduce((sum, item) => {
    const amt = getLineAmount(item);
    const cgst = amt * (parseFloat(item.cgst_percent || 9) / 100);
    const sgst = amt * (parseFloat(item.sgst_percent || 9) / 100);
    return sum + (amt + cgst + sgst);
  }, 0);

  void taxInclusiveSubtotal; // kept for reference; totals below follow the PO form / saved PO total

  // Totals box = same calculation as the PO form and the saved PO total:
  // Subtotal − Discount + Loading/Forwarding/Transport = Taxable Amount; + CGST 9% + SGST 9% = Grand Total
  const discountType = po.discount_type || 'AMOUNT';
  const discountVal = parseFloat(po.discount_value) || 0;
  let discountAmount = 0;
  if (discountType === 'PERCENTAGE') {
    discountAmount = Number(((subtotal * discountVal) / 100).toFixed(2));
  } else {
    discountAmount = parseFloat(po.discount_amount) || 0;
    if (!discountAmount && discountVal > 0) discountAmount = discountVal;
    discountAmount = Number(Math.min(discountAmount, subtotal).toFixed(2));
  }
  const freightBase = Math.max(0, Number((parseFloat(po.freight_charges) || 0).toFixed(2)));
  const taxableAmount = Number((Math.max(0, subtotal - discountAmount) + freightBase).toFixed(2));
  const cgst_total = Number((taxableAmount * 0.09).toFixed(2));
  const sgst_total = Number((taxableAmount * 0.09).toFixed(2));
  const grand_total = Number((taxableAmount + cgst_total + sgst_total).toFixed(2));

  const cgst_rate_summary = '9';
  const sgst_rate_summary = '9';

  // Basic number to words for the words section
  const numberToWords = (num) => {
    const a = ['', 'one ', 'two ', 'three ', 'four ', 'five ', 'six ', 'seven ', 'eight ', 'nine ', 'ten ', 'eleven ', 'twelve ', 'thirteen ', 'fourteen ', 'fifteen ', 'sixteen ', 'seventeen ', 'eighteen ', 'nineteen '];
    const b = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
    const inWords = (num) => {
      if ((num = num.toString()).length > 9) return 'overflow';
      let n = ('000000000' + num).substr(-9).match(/^(\d{2})(\d{2})(\d{2})(\d{1})(\d{2})$/);
      if (!n) return; let str = '';
      str += (Number(n[1]) != 0) ? (a[Number(n[1])] || b[n[1][0]] + ' ' + a[n[1][1]]) + 'crore ' : '';
      str += (Number(n[2]) != 0) ? (a[Number(n[2])] || b[n[2][0]] + ' ' + a[n[2][1]]) + 'lakh ' : '';
      str += (Number(n[3]) != 0) ? (a[Number(n[3])] || b[n[3][0]] + ' ' + a[n[3][1]]) + 'thousand ' : '';
      str += (Number(n[4]) != 0) ? (a[Number(n[4])] || b[n[4][0]] + ' ' + a[n[4][1]]) + 'hundred ' : '';
      str += (Number(n[5]) != 0) ? ((str != '') ? 'and ' : '') + (a[Number(n[5])] || b[n[5][0]] + ' ' + a[n[5][1]]) : '';
      return str.toUpperCase();
    };
    return inWords(Math.floor(num));
  };

  const viewData = {
    ...po,
    po_date: formatDate(po.created_at),
    customer_po_no: po.customer_po_no || "—",
    customer_code: vendor?.vendor_code || ('VEND-' + String(po.vendor_id).padStart(6, '0')),
    created_at: formatDate(po.created_at),
    expected_delivery_date: formatDate(po.expected_delivery_date),
    vendor_name: vendor?.vendor_name || 'N/A',
    vendor_email: email || 'N/A',
    vendor_address_html: formatAddressToTwoLines(location),
    phone: phone || 'N/A',
    vendor_gstin: vendor?.gstin || 'N/A',
    contact_person: po.contact_person || 'N/A',
    project_name: po.project_name || 'General Procurement',
    project_ref: po.mr_number ? `MR-${po.mr_number}` : (po.sales_order_id ? `SO-${po.so_number || po.sales_order_id}` : 'Direct Procurement'),
    subtotal: subtotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    discount_label: discountType === 'PERCENTAGE' && discountVal > 0 ? `${discountVal}%` : null,
    discount_amount_str: discountAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    freight_amount_str: freightBase > 0 ? freightBase.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : null,
    taxable_amount_str: taxableAmount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    cgst_total: cgst_total.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    sgst_total: sgst_total.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    cgst_rate_summary,
    sgst_rate_summary,
    total_amount: grand_total.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    total_amount_words: numberToWords(grand_total),
    hostCompanyName,
    hostCompanyAddressHtml,
    dispatchCompanyAddressHtml: formatAddressToTwoLines(hostCompanyAddress),
    hostGSTIN,
    hostCIN,
    hostPAN,
    logoBase64,
    signatureBase64,
    approverSignature: approver?.signature || null,
    approverName: approver?.name || null,
    approverDesignation: approver?.designation || null,
    created_by_name: activeCompany?.contact_person || po.updated_by || 'Rohit Kuchekar',
    created_by_mobile: activeCompany?.phone || '09823714674',
    created_by_phone: activeCompany?.telephone || '-',
    created_by_email: activeCompany?.email || 'milindpodar@gmail.com',
    vendor_code: vendor?.vendor_code || ('VEND-' + String(po.vendor_id).padStart(6, '0')),
    plant: activeCompany?.plant_code || 'STPTPL-01',
    version_no: '1.0',
    order_type: 'Standard Purchase Order',
    payment_terms: po.payment_terms || vendor?.payment_terms || '45 days from invoice date',
    freight: po.freight || 'Included',
    p_and_f: po.p_and_f || 'Included',
    insurance: po.insurance || 'Included',
    purchase_term: po.purchase_term || 'Standard Purchase Order',
    delivery_terms: po.delivery_terms || 'As Per Item Wise Delivery Date',
    our_ref_no: po.our_ref_no || '—',
    hostBankName: activeCompany?.bank_name || 'HDFC BANK LTD.',
    hostAccountName: activeCompany?.company_name || 'SP TECHPIONEER PRIVATE LIMITED',
    hostAccountNumber: activeCompany?.account_number || '123456789999',
    hostIFSCCode: activeCompany?.ifsc_code ? activeCompany.ifsc_code.toUpperCase() : 'HDFC0001234',
    hostBranchName: activeCompany?.branch_name || 'Bhosari, Pune - 411026, Maharashtra',
    items: await Promise.all((po.items || []).map(async (i, idx) => {
      const isDirectCompany = po.po_type === 'DIRECT_COMPANY' || po.source === 'DIRECT_COMPANY_PURCHASE';
      const matType = (i.material_type || i.item_type || '').toUpperCase().trim();
      const isBoughtOutItem = isDirectCompany
        ? false
        : (matType.includes('BOUGHT') || (i.item_code && String(i.item_code).toUpperCase().startsWith('BO-')));

      let designQty = 0;
      let requiredQty = 0;
      let weightUnit = 'KG';
      let isWeightEmpty = false;

      if (isDirectCompany) {
        const qtyUom = (i.unit || i.uom || 'NOS').trim().toUpperCase();
        const rawDQty = parseFloat(i.design_qty);
        const rawPQty = parseFloat(i.planned_qty);
        const rawQty = parseFloat(i.quantity);
        designQty = (!isNaN(rawDQty) && rawDQty > 0)
          ? rawDQty
          : ((!isNaN(rawPQty) && rawPQty > 0) ? rawPQty : (!isNaN(rawQty) ? rawQty : 0));

        const wPerUnit = parseFloat(i.weight_per_unit || 0);
        const totWeight = parseFloat(i.total_weight || 0);
        const hasWeight = totWeight > 0 || wPerUnit > 0 || qtyUom === 'KG';

        if (totWeight > 0) {
          requiredQty = totWeight;
        } else if (wPerUnit > 0) {
          requiredQty = Number((designQty * wPerUnit).toFixed(3));
        } else if (qtyUom === 'KG') {
          requiredQty = designQty;
        } else {
          requiredQty = 0;
        }

        weightUnit = 'KG';
        isWeightEmpty = !hasWeight || requiredQty <= 0;
      } else {
        designQty = parseFloat(i.planned_qty || i.design_qty || (isBoughtOutItem ? i.quantity : 0) || 0);
        requiredQty = isBoughtOutItem ? 0 : parseFloat(i.quantity || i.required_weight || 0);
        weightUnit = (i.unit || 'KG').toUpperCase();
        isWeightEmpty = isBoughtOutItem;
      }

      const hasDirectDwg = i.drawing_no && i.drawing_no !== '—' && i.drawing_no !== 'Merged Drawings' && String(i.drawing_no).trim() !== '' && i.drawing_no !== i.item_code;
      const isItemDwgValid = i.drawing_no && !/^(RM-|OTH-|SFG-|FG-|GEN-|CAT-)/i.test(i.drawing_no) && i.drawing_no !== 'Merged Drawings' && i.drawing_no !== '—';
      let resolvedDrawingNo = hasDirectDwg
        ? String(i.drawing_no).trim()
        : (isDirectCompany ? null : (isItemDwgValid ? i.drawing_no : (await getItemParentDrawingNumber(pool, i))));
      if (resolvedDrawingNo) {
        const isItemCodePattern = /^(RM-|OTH-|SFG-|FG-|GEN-|CAT-)/i.test(resolvedDrawingNo);
        if (isItemCodePattern || resolvedDrawingNo === 'Merged Drawings') {
          resolvedDrawingNo = null;
        }
      }
      if (!resolvedDrawingNo && !isDirectCompany) {
        resolvedDrawingNo = (po.drawing_no !== 'Merged Drawings' ? po.drawing_no : null) || i.drawing_no;
      }

      // If the drawing number matches the item code or is a fallback dash/empty or Merged Drawings, set it to null so it doesn't print
      if (resolvedDrawingNo && (resolvedDrawingNo === i.item_code || resolvedDrawingNo === '—' || resolvedDrawingNo === 'Merged Drawings' || resolvedDrawingNo.trim() === '')) {
        resolvedDrawingNo = null;
      }

      const sizeStr = isBoughtOutItem ? '—' : formatItemDimensions(i);

      let gradeBomRef = null;
      let itemPlanId = i.plan_id;
      if (!itemPlanId && po.mr_id) {
        try {
          const [mrRow] = await pool.query('SELECT plan_id FROM material_requests WHERE id = ? LIMIT 1', [po.mr_id]);
          if (mrRow.length > 0) itemPlanId = mrRow[0].plan_id;
        } catch (e) {}
      }

      if (itemPlanId) {
        try {
          const [dimRows] = await pool.query(
            `SELECT bom_ref FROM production_plan_materials 
             WHERE plan_id = ? 
             AND LOWER(TRIM(material_name)) = LOWER(TRIM(?)) 
             AND ABS(COALESCE(length,0) - COALESCE(?,0)) < 1 
             AND ABS(COALESCE(width,0) - COALESCE(?,0)) < 1 
             AND ABS(COALESCE(thickness,0) - COALESCE(?,0)) < 1 
             LIMIT 1`,
            [itemPlanId, i.material_name, i.length || 0, i.width || 0, i.thickness || 0]
          );
          if (dimRows.length > 0 && dimRows[0].bom_ref) {
            gradeBomRef = dimRows[0].bom_ref;
          }
          if (!gradeBomRef) {
            const [allPpm] = await pool.query(
              `SELECT bom_ref FROM production_plan_materials WHERE plan_id = ? ORDER BY id ASC`,
              [itemPlanId]
            );
            if (allPpm[idx] && allPpm[idx].bom_ref) {
              gradeBomRef = allPpm[idx].bom_ref;
            }
          }
        } catch (e) {}
      }

      if (!gradeBomRef || gradeBomRef === '—') {
        gradeBomRef = i.bom_ref || i.bom_no;
      }
      if (!gradeBomRef || gradeBomRef === '—') {
        gradeBomRef = await getItemParentDrawingNumber(pool, i);
      }
      if (!gradeBomRef || gradeBomRef === '—') {
        gradeBomRef = (i.drawing_no && !/^(RM-|OTH-|SFG-|FG-|GEN-|CAT-)/i.test(i.drawing_no)) ? i.drawing_no : i.item_code;
      }

      return {
        ...i,
        sl_no: idx + 1,
        is_bought_out: isBoughtOutItem,
        item_code: i.item_code || '—',
        item_no: gradeBomRef || i.item_code || '—',
        drawing_no: resolvedDrawingNo || '—',
        material_name: i.material_name || i.description || '—',
        size: sizeStr,
        // Line remark (PO "Remark" / quotation Description): small, in brackets, under the size
        size_note: (() => {
          let s = String(i.item_note || '').replace(/\s+/g, ' ').trim();
          while (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1).trim();
          return s || null;
        })(),
        description: resolvedDrawingNo || '',
        material_type: i.material_type || '—',
        hsn_code: '73089090', // realistic fallback
        expected_delivery_date: formatDate(po.expected_delivery_date),
        pur_req_no: po.mr_number || '—',
        design_qty: designQty % 1 === 0 ? designQty.toFixed(0) : designQty.toFixed(3),
        required_qty: isWeightEmpty ? '—' : requiredQty.toFixed(3),
        quantity: isWeightEmpty ? '—' : requiredQty.toFixed(3),
        unit: isWeightEmpty ? '' : weightUnit,
        is_bought_out: isWeightEmpty,
        unit_rate: parseFloat(i.unit_rate || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        amount: getLineAmount(i).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
        discount: (() => {
          const amt = getLineAmount(i);
          const itemDiscount = subtotal > 0 ? ((amt / subtotal) * discountAmount) : 0;
          return itemDiscount.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        })(),
        transaction_amount: (() => {
          const amt = getLineAmount(i);
          const itemDiscount = subtotal > 0 ? ((amt / subtotal) * discountAmount) : 0;
          return (amt - itemDiscount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        })(),
        cgst_rate: parseFloat(i.cgst_percent || 9).toFixed(2),
        cgst_amount: (() => {
          const amt = getLineAmount(i);
          return (amt * (parseFloat(i.cgst_percent || 9) / 100)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        })(),
        sgst_rate: parseFloat(i.sgst_percent || 9).toFixed(2),
        sgst_amount: (() => {
          const amt = getLineAmount(i);
          return (amt * (parseFloat(i.sgst_percent || 9) / 100)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        })(),
        total_amount: (() => {
          const amt = getLineAmount(i);
          const cgst = amt * (parseFloat(i.cgst_percent || 9) / 100);
          const sgst = amt * (parseFloat(i.sgst_percent || 9) / 100);
          return (amt + cgst + sgst).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        })()
      };
    })),
    empty_rows: []
  };

  const mustache = require('mustache');
  const puppeteer = require('puppeteer');
  const html = mustache.render(htmlTemplate, viewData);

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });
  const page = await browser.newPage();
  await page.setContent(html, { waitUntil: 'load' });
  const pdf = await page.pdf({
    format: 'A4',
    printBackground: true,
    margin: { top: '8mm', right: '8mm', bottom: '8mm', left: '8mm' }
  });
  await browser.close();

  return pdf;
};

const sendPurchaseOrderEmail = async (poId, emailData) => {
  const { to, subject, message, attachPDF, cc, bcc } = emailData;

  const po = await getPurchaseOrderById(poId);
  poApprovalService.assertApprovedForAction(po, 'Sending the PO to the vendor');

  if (!to || !subject || !message) {
    throw new Error('Email recipient, subject, and message are required');
  }

  try {
    let attachments = [];
    if (attachPDF) {
      // Always generate and attach the latest PO PDF
      const pdfBuffer = await generatePurchaseOrderPDF(poId);
      attachments.push({
        filename: `PurchaseOrder-${po.po_number}.pdf`,
        content: pdfBuffer
      });

      // If there's an uploaded invoice, attach it as well
      if (po.invoice_url) {
        const path = require('path');
        const fs = require('fs');
        const absolutePath = path.resolve(process.cwd(), po.invoice_url);

        if (fs.existsSync(absolutePath)) {
          const extension = path.extname(po.invoice_url) || '.pdf';
          attachments.push({
            filename: `VendorInvoice-${po.po_number}${extension}`,
            path: absolutePath
          });
        }
      }
    }

    const emailResult = await emailService.sendEmail(to, subject, message, attachments, cc, bcc);

    await pool.execute(
      'UPDATE purchase_orders SET status = ? WHERE id = ?',
      ['SENT', poId]
    );

    return {
      id: poId,
      sent_to: to,
      sent_at: new Date(),
      message: emailResult.message,
      messageId: emailResult.messageId
    };
  } catch (error) {
    console.error(`[sendPurchaseOrderEmail] Error: ${error.message}`);
    throw error;
  }
};

const updatePurchaseOrderInvoice = async (poId, invoiceUrl) => {
  const [result] = await pool.execute(
    'UPDATE purchase_orders SET invoice_url = ? WHERE id = ?',
    [invoiceUrl, poId]
  );
  if (result.affectedRows === 0) throw new Error('Purchase Order not found');
  return { id: poId, invoice_url: invoiceUrl };
};

const mergePurchaseOrders = async (payload) => {
  const { vendorId, sourcePoIds, items, notes, expectedDeliveryDate } = payload;

  if (!vendorId) {
    throw new Error('Vendor is required');
  }
  if (!Array.isArray(sourcePoIds) || sourcePoIds.length === 0) {
    throw new Error('At least one source Purchase Order is required to merge');
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('At least one line item is required to merge');
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // 1. Fetch and validate source POs
    const [sourcePOs] = await connection.query(
      'SELECT * FROM purchase_orders WHERE id IN (?)',
      [sourcePoIds]
    );

    if (sourcePOs.length !== sourcePoIds.length) {
      throw new Error('Some source Purchase Orders could not be found');
    }

    for (const po of sourcePOs) {
      if (String(po.vendor_id) !== String(vendorId)) {
        throw new Error('Only Purchase Orders from the same supplier can be merged');
      }
      if (!['DRAFT', 'PO_REQUEST'].includes(po.status)) {
        throw new Error(`Only Draft or Pending Purchase Orders can be merged. PO ${po.po_number} is in status ${po.status}`);
      }
    }

    // 2. Generate new PO Number
    const poNumber = await generatePONumber();
    const publicId = crypto.randomUUID();

    // 3. Create consolidated PO Header
    let total_amount = 0;
    const mappedItems = items.map(item => {
      const qty = parseFloat(item.quantity) || 0;
      const rate = parseFloat(item.unit_rate) || 0;
      const amount = qty * rate;
      const cgstPercent = parseFloat(item.cgst_percent) || 9;
      const sgstPercent = parseFloat(item.sgst_percent) || 9;
      const cgstAmount = (amount * cgstPercent) / 100;
      const sgstAmount = (amount * sgstPercent) / 100;
      const totalItemAmount = amount + cgstAmount + sgstAmount;

      total_amount = Number((total_amount + totalItemAmount).toFixed(2));

      return {
        ...item,
        quantity: qty,
        unit_rate: rate,
        amount: amount,
        cgst_percent: cgstPercent,
        cgst_amount: cgstAmount,
        sgst_percent: sgstPercent,
        sgst_amount: sgstAmount,
        total_amount: totalItemAmount
      };
    });

    const [result] = await connection.execute(
      `INSERT INTO purchase_orders (po_number, public_id, vendor_id, status, total_amount, expected_delivery_date, notes, is_merged)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        poNumber,
        publicId,
        parseInt(vendorId),
        'DRAFT',
        total_amount,
        expectedDeliveryDate || null,
        notes || `Merged from: ${sourcePOs.map(p => p.po_number).join(', ')}`
      ]
    );

    const newPoId = result.insertId;

    // 4. Save merged items
    for (const item of mappedItems) {
      await connection.execute(
        `INSERT INTO purchase_order_items (
          purchase_order_id, item_code, description, material_name, material_type, 
          drawing_no, quantity, design_qty, planned_qty, unit, unit_rate, 
          amount, cgst_percent, cgst_amount, sgst_percent, sgst_amount, total_amount,
          length, width, thickness, diameter, outer_diameter, density, weight_per_unit,
          sales_order_id, mr_id, source_po_id, source_po_item_id, shape_type, item_note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          newPoId,
          item.item_code || null,
          item.description || null,
          item.material_name || null,
          item.material_type || null,
          item.drawing_no || null,
          item.quantity,
          parseFloat(item.design_qty) || item.quantity || 0,
          parseFloat(item.planned_qty) || item.quantity || 0,
          item.unit || item.uom || 'NOS',
          item.unit_rate,
          item.amount,
          item.cgst_percent,
          item.cgst_amount,
          item.sgst_percent,
          item.sgst_amount,
          item.total_amount,
          parseFloat(item.length) || 0,
          parseFloat(item.width) || 0,
          parseFloat(item.thickness) || 0,
          parseFloat(item.diameter) || 0,
          parseFloat(item.outer_diameter) || 0,
          parseFloat(item.density) || 0,
          parseFloat(item.weight_per_unit) || 0,
          item.sales_order_id ? parseInt(item.sales_order_id) : null,
          item.mr_id ? parseInt(item.mr_id) : null,
          item.source_po_id ? parseInt(item.source_po_id) : null,
          item.source_po_item_id ? parseInt(item.source_po_item_id) : null,
          item.shape_type || item.shape_name || item.shape || null,
          cleanPoNote(item.item_note) // merged PO keeps each line's remark
        ]
      );
    }

    // 5. Update source POs status to MERGED
    await connection.query(
      'UPDATE purchase_orders SET status = "MERGED", merged_into_po_id = ? WHERE id IN (?)',
      [newPoId, sourcePoIds]
    );

    await connection.commit();
    return { id: newPoId, po_number: poNumber };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const forwardToAccounts = async (poId, receiptId = null) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // 1. Fetch PO details
    const po = await getPurchaseOrderById(poId);
    if (!po) {
      throw new Error('Purchase Order not found');
    }
    poApprovalService.assertApprovedForAction(po, 'Forwarding to Accounts');

    let poAmount = po.total_amount || 0.00;
    let grnNumber = null;

    if (receiptId) {
      const poReceiptService = require('./poReceiptService');
      const receipt = await poReceiptService.getPOReceiptById(receiptId);
      if (receipt && receipt.items && receipt.items.length > 0) {
        let subtotal = 0;
        receipt.items.forEach(it => {
          const recQty = parseFloat(it.received_qty || 0);
          const recWt = parseFloat(it.received_weight || 0);
          const rate = parseFloat(it.unit_rate || 0);
          subtotal += recWt > 0 ? (recWt * rate) : (recQty * rate);
        });
        // PO Loading / Forwarding / Transport charges: added once, to the first bill forwarded for this PO
        const freightBase = Math.max(0, parseFloat(po.freight_charges) || 0);
        if (freightBase > 0) {
          const [[billed]] = await connection.query('SELECT COUNT(*) AS n FROM vendor_invoices WHERE po_id = ?', [poId]);
          if (!(Number(billed.n) > 0)) subtotal += freightBase;
        }
        const gst = subtotal * 0.18;
        poAmount = Number((subtotal + gst).toFixed(2));
        grnNumber = `GRN-${String(receipt.id).padStart(4, '0')}`;
      }
    }

    // 2. Mark PO as forwarded
    await connection.query(
      'UPDATE purchase_orders SET forwarded_to_accounts = 1 WHERE id = ?',
      [poId]
    );

    // 3. Generate PO PDF buffer and save as file
    const pdfBuffer = await generatePurchaseOrderPDF(poId);
    const uploadsDir = path.join(__dirname, '..', '..', 'uploads');
    if (!fs.existsSync(uploadsDir)) {
      fs.mkdirSync(uploadsDir, { recursive: true });
    }
    const pdfFileName = `Purchase_Order_${po.po_number || poId}.pdf`;
    const pdfFilePath = path.join('uploads', pdfFileName);
    fs.writeFileSync(path.join(uploadsDir, pdfFileName), pdfBuffer);

    // 4. Check if vendor invoice already exists for this GRN/PO
    const [existingVi] = await connection.query(
      'SELECT id FROM vendor_invoices WHERE po_id = ? AND (mr_number = ? OR (mr_number IS NULL AND po_number = ?))',
      [poId, grnNumber || po.mr_number, po.po_number]
    );

    let insertId;
    if (existingVi.length === 0) {
      // Insert into vendor_invoices
      const [result] = await connection.query(
        `INSERT INTO vendor_invoices (
          po_id, po_number, po_date, vendor_id, project_name, mr_number, drawing_no, payment_terms, po_pdf_path, po_amount, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'FORWARDED')`,
        [
          poId,
          po.po_number,
          po.created_at ? new Date(po.created_at) : new Date(),
          po.vendor_id,
          po.project_name || 'Stock/Internal',
          grnNumber || po.mr_number || null,
          po.drawing_no || null,
          po.notes || 'As per Purchase Order terms',
          pdfFilePath,
          poAmount
        ]
      );
      insertId = result.insertId;
    } else {
      insertId = existingVi[0].id;
    }

    await connection.commit();
    return { id: insertId, po_number: po.po_number };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const getAvailableDrawingNumbers = async () => {
  const [rows] = await pool.query(`
    SELECT DISTINCT TRIM(drawing_no) as drawing_no, description 
    FROM (
      SELECT drawing_no, description FROM customer_drawings WHERE drawing_no IS NOT NULL AND TRIM(drawing_no) != ''
      UNION
      SELECT drawing_no, description FROM customer_po_items WHERE drawing_no IS NOT NULL AND TRIM(drawing_no) != ''
      UNION
      SELECT drawing_no, description FROM purchase_order_items WHERE drawing_no IS NOT NULL AND TRIM(drawing_no) != ''
    ) combined
    WHERE drawing_no IS NOT NULL AND TRIM(drawing_no) != ''
    ORDER BY drawing_no ASC
  `);
  return rows;
};

module.exports = {
  getAvailableDrawingNumbers,
  generatePONumber,
  createPurchaseOrder,
  createDirectCompanyPurchaseOrder,
  previewPurchaseOrder,
  getPurchaseOrders,
  getPurchaseOrderById,
  updatePurchaseOrder,
  deletePurchaseOrder,
  getPurchaseOrderStats,
  getPOMaterialRequests,
  approvePurchaseOrder,
  bulkApprovePurchaseOrders,
  handleStoreAcceptance,
  generatePurchaseOrderPDF,
  sendPurchaseOrderEmail,
  updatePurchaseOrderInvoice,
  mergePurchaseOrders,
  forwardToAccounts
};
