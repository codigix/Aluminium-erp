const pool = require('../config/db');
const bomService = require('./bomService');
const stockService = require('./stockService');

const listWorkOrders = async () => {
  const [rows] = await pool.query(
    `SELECT wo.*, COALESCE(so.project_name, o_dir.project_name) as project_name, w.workstation_name, COALESCE(c.company_name, c_dir.company_name) as client_name,
            (SELECT pp.plan_code FROM production_plans pp WHERE pp.id = wo.plan_id) as plan_code,
            COALESCE(
              CASE WHEN cd.drawing_type IS NOT NULL AND cd.drawing_type != '' THEN cd.drawing_type END,
              CASE WHEN soi.item_group IS NOT NULL AND soi.item_group != '' THEN soi.item_group END,
              CASE WHEN soic.item_group IS NOT NULL AND soic.item_group != '' THEN soic.item_group END,
              CASE WHEN sb.material_type IS NOT NULL AND sb.material_type != '' THEN sb.material_type END,
              soi_item.item_group,
              ''
            ) as item_group,
            COALESCE(
              CASE WHEN cd.drawing_type IS NOT NULL AND cd.drawing_type != '' THEN cd.drawing_type END,
              CASE WHEN soi.drawing_type IS NOT NULL AND soi.drawing_type != '' THEN soi.drawing_type END,
              CASE WHEN soic.item_group IS NOT NULL AND soic.item_group != '' THEN soic.item_group END,
              CASE WHEN sb.material_type IS NOT NULL AND sb.material_type != '' THEN sb.material_type END,
              soi_item.drawing_type,
              ''
            ) as drawing_type,
            COALESCE(soi_parent.description, oi_parent.description, soi_source.description, soi_fallback.description, oi_fallback.description, wo_parent.item_name, wo.source_fg) as source_fg,
            (SELECT COUNT(*) FROM job_cards WHERE work_order_id = wo.id) as total_job_cards,
            (SELECT COUNT(*) FROM job_cards WHERE work_order_id = wo.id AND status = 'COMPLETED') as completed_job_cards,
            (SELECT MAX(id) FROM work_orders WHERE 
               (plan_id = wo.plan_id AND plan_id IS NOT NULL) OR 
               (parent_wo_id = wo.parent_wo_id AND parent_wo_id IS NOT NULL) OR 
               (id = wo.id AND plan_id IS NULL AND parent_wo_id IS NULL)
            ) as batch_latest_id
     FROM work_orders wo
     LEFT JOIN work_orders wo_parent ON wo.parent_wo_id = wo_parent.id
     LEFT JOIN sales_order_items soi_parent ON wo_parent.sales_order_item_id = soi_parent.id
     LEFT JOIN order_items oi_parent ON wo_parent.sales_order_item_id = oi_parent.id AND wo_parent.sales_order_id = oi_parent.order_id
     -- Lookups by item code / drawing no can match many rows (same assembly on several orders,
     -- stock in several warehouses); each picks exactly one row so a work order is never listed twice
     LEFT JOIN sales_order_items soi_fallback ON soi_fallback.id = (
       SELECT s.id FROM sales_order_items s
       WHERE (wo_parent.item_code = s.item_code OR wo_parent.bom_no = s.drawing_no) AND s.sales_order_id IS NULL
       ORDER BY s.id ASC LIMIT 1
     )
     LEFT JOIN order_items oi_fallback ON oi_fallback.id = (
       SELECT oi2.id FROM order_items oi2
       WHERE (wo_parent.item_code = oi2.item_code OR wo_parent.bom_no = oi2.drawing_no) AND oi2.order_id = wo_parent.sales_order_id
       ORDER BY oi2.id ASC LIMIT 1
     )
     LEFT JOIN sales_order_items soi_source ON soi_source.id = (
       SELECT s.id FROM sales_order_items s
       WHERE (wo.source_fg = s.item_code OR wo.source_fg = s.drawing_no) AND (s.sales_order_id = wo.sales_order_id OR s.sales_order_id IS NULL)
       ORDER BY (s.sales_order_id = wo.sales_order_id) DESC, s.id ASC LIMIT 1
     )
     LEFT JOIN sales_order_items soi ON wo.sales_order_item_id = soi.id
     LEFT JOIN sales_order_items soi_item ON soi.id IS NULL AND soi_item.id = (
       SELECT s.id FROM sales_order_items s
       WHERE s.item_code = wo.item_code
       ORDER BY (s.sales_order_id = wo.sales_order_id) DESC, s.id ASC LIMIT 1
     )
     LEFT JOIN stock_balance sb ON sb.id = (
       SELECT b.id FROM stock_balance b
       WHERE b.item_code = wo.item_code
       ORDER BY (b.material_type IS NOT NULL AND b.material_type != '') DESC, b.id ASC LIMIT 1
     )
     LEFT JOIN (
       SELECT component_code, MAX(item_group) as item_group
       FROM sales_order_item_components
       GROUP BY component_code
     ) soic ON wo.item_code = soic.component_code
     LEFT JOIN customer_drawings cd ON cd.id = (
       SELECT d.id FROM customer_drawings d
       WHERE d.drawing_no = wo.item_code
       ORDER BY (d.drawing_type IS NOT NULL AND d.drawing_type != '') DESC, d.id DESC LIMIT 1
     )
     LEFT JOIN sales_orders so ON (
       (soi.id IS NOT NULL AND soi.sales_order_id = so.id) OR
       (soi.id IS NULL AND soi_parent.id IS NOT NULL AND soi_parent.sales_order_id = so.id) OR
       (soi.id IS NULL AND soi_parent.id IS NULL AND wo.sales_order_id = so.id)
     )
     LEFT JOIN companies c ON so.company_id = c.id
     LEFT JOIN orders o_dir ON wo.sales_order_id = o_dir.id AND o_dir.source_type = 'DIRECT' AND soi.id IS NULL AND soi_parent.id IS NULL
     LEFT JOIN companies c_dir ON o_dir.client_id = c_dir.id
     LEFT JOIN workstations w ON wo.workstation_id = w.id
     ORDER BY batch_latest_id DESC, CASE WHEN wo.source_type = 'SA' OR wo.source_type = 'PART' THEN 0 ELSE 1 END ASC, wo.id ASC`
  );
  return rows;
};

// opts.qty: work order qty of the plan's item(s) = the qty planned in Configure Work Order (empty = as before).
// opts.additional: a later work order for an additional plan's qty — a new work order of the item next to the
// existing one (sub-assemblies are not repeated); the total of the item's work orders never passes the plan target.
const createWorkOrdersFromPlan = async (planId, opts = {}) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // 1. Fetch Plan Details & LIVE operations
    const [plans] = await connection.query('SELECT * FROM production_plans WHERE id = ?', [planId]);
    if (plans.length === 0) throw new Error('Production Plan not found');
    const plan = plans[0];
    const woQty = parseFloat(opts.qty) > 0 ? parseFloat(opts.qty) : null;
    const additional = opts.additional === true;
    if (additional && !woQty) throw new Error('Enter the qty of the additional work order');

    // Fetch LIVE operations from BOM (via productionPlanService)
    const productionPlanService = require('./productionPlanService');
    const livePlanData = await productionPlanService.getProductionPlanById(planId);
    if (!livePlanData?.material_issued) throw new Error('No material has been issued for this plan yet. Issue material before creating a Work Order.');
    const planOps = (livePlanData && livePlanData.operations && livePlanData.operations.length > 0)
      ? livePlanData.operations
      : (await connection.query('SELECT * FROM production_plan_operations WHERE plan_id = ? ORDER BY step_no ASC', [planId]))[0];

    // 2. Fetch Finished Goods
    const [items] = await connection.query('SELECT * FROM production_plan_items WHERE plan_id = ?', [planId]);
    
    // 3. Fetch Sub Assemblies
    const [subAssemblies] = await connection.query('SELECT * FROM production_plan_sub_assemblies WHERE plan_id = ?', [planId]);

    const createdWorkOrders = [];
    const saWorkOrderIds = [];
    let parentWoId = null;

    // Helper to create WO
    const createWO = async (itemData, sourceType, parentId = null) => {
      const itemCode = itemData.item_code;
      let itemName = itemData.description || itemData.item_name;

      // If name is just the code or missing, try to fetch a better name from sales_order_items or bom_creation
      if (!itemName || itemName === itemCode) {
        if (itemData.sales_order_item_id) {
          const [soItems] = await connection.query('SELECT description FROM sales_order_items WHERE id = ?', [itemData.sales_order_item_id]);
          if (soItems.length > 0 && soItems[0].description) itemName = soItems[0].description;
        }

        if (!itemName || itemName === itemCode) {
          const [bomItems] = await connection.query('SELECT description as product_name FROM sales_order_items WHERE (drawing_no = ? OR item_code = ?) AND description IS NOT NULL LIMIT 1', [itemData.bom_no, itemCode]);
          if (bomItems.length > 0 && bomItems[0].product_name) itemName = bomItems[0].product_name;
        }
      }
      
      if (!itemName) itemName = itemCode; // Fallback to code if still nothing
      const bomNo = itemData.bom_no;
      const isPlanItem = sourceType === 'FG' || sourceType === 'PART';
      const quantity = isPlanItem && woQty ? woQty : parseFloat(itemData.planned_qty || itemData.required_qty || 0);
      const salesOrderItemId = itemData.sales_order_item_id || null;
      const productionPlanItemId = sourceType === 'FG' ? itemData.id : null;
      const startDate = (itemData.planned_start_date || plan.start_date) || null;
      const endDate = (itemData.planned_end_date || plan.end_date) || null;

      // Check if WO already exists for this plan and item
      const [existing] = await connection.query(
        'SELECT id, status, quantity FROM work_orders WHERE plan_id = ? AND item_code = ? AND source_type = ?',
        [planId, itemCode, sourceType]
      );
      if (additional && isPlanItem) {
        // an additional plan gets its own work order; all work orders of the item stay within the plan target
        const already = existing.reduce((t, w) => t + (parseFloat(w.quantity) || 0), 0);
        const target = parseFloat(plan.target_qty) || 0;
        if (target > 0 && already + quantity > target) {
          throw new Error(`Only ${Math.max(target - already, 0)} qty is left for a work order of ${itemCode} (target ${target}, work orders ${already})`);
        }
      } else if (existing.length > 0) {
        const woId = existing[0].id;
        // If WO is still DRAFT/PENDING, update its job cards to reflect latest updated BOM operations
        if (existing[0].status === 'DRAFT' || existing[0].status === 'PENDING') {
          await connection.execute('DELETE FROM job_cards WHERE work_order_id = ? AND status = "PENDING"', [woId]);
          await createJobCardsForWorkOrder(woId, connection, 'PENDING', planOps);
        }
        return woId;
      }

      // Ensure we have a valid sales_order_id if available
      const effectiveSalesOrderId = plan.sales_order_id || (itemData.sales_order_id) || null;
      const sourceFg = itemData.source_fg || (sourceType === 'FG' ? itemName : null);

      const woNumber = await generateWoNumber(connection);
      
      const [result] = await connection.execute(
        `INSERT INTO work_orders 
         (wo_number, plan_id, production_plan_item_id, parent_wo_id, sales_order_id, sales_order_item_id, 
          item_code, item_name, bom_no, source_type, source_fg, quantity, start_date, end_date, status, priority)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?)`,
        [
          woNumber, planId, productionPlanItemId, parentId,
          effectiveSalesOrderId, salesOrderItemId,
          itemCode, itemName, bomNo, sourceType, sourceFg, quantity,
          startDate, endDate, plan.production_priority || 'NORMAL'
        ]
      );

      const workOrderId = result.insertId;
      
      // Create Job Cards for both Finished Goods (FG) and Sub-Assemblies (SA) using LIVE operations
      await createJobCardsForWorkOrder(workOrderId, connection, 'PENDING', planOps);
      
      return workOrderId;
    };

    // 1. Process Sub Assemblies FIRST (an additional work order is for the plan's item only)
    for (const sa of (additional ? [] : subAssemblies)) {
      const woId = await createWO(sa, 'SA');
      if (woId) {
        createdWorkOrders.push(woId);
        saWorkOrderIds.push(woId);
      }
    }

    // 2. Process Finished Goods / Parts SECOND
    for (const item of items) {
      const isPartItem = Boolean(livePlanData?.is_part_plan) ||
                         (item.item_group && item.item_group.toLowerCase() === 'part') ||
                         (String(item.item_code || '').toUpperCase().startsWith('PART-'));
      const woSourceType = isPartItem ? 'PART' : 'FG';
      const woId = await createWO(item, woSourceType);
      if (woId) {
        createdWorkOrders.push(woId);
        if (!parentWoId && !isPartItem) parentWoId = woId; // Use first FG as parent for linking
      }
    }

    // 3. Link SAs to parent FG if applicable
    if (parentWoId && saWorkOrderIds.length > 0) {
      // Fetch parent info to update SAs
      const [parents] = await connection.query('SELECT item_name FROM work_orders WHERE id = ?', [parentWoId]);
      const parentName = parents.length > 0 ? parents[0].item_name : null;

      await connection.query(
        'UPDATE work_orders SET parent_wo_id = ?, source_fg = COALESCE(source_fg, ?) WHERE id IN (?)',
        [parentWoId, parentName, saWorkOrderIds]
      );
    }

    // Update Plan status
    await connection.execute('UPDATE production_plans SET status = "IN_PROGRESS" WHERE id = ?', [planId]);

    await connection.commit();
    return createdWorkOrders;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const createWorkOrder = async (data) => {
  const { 
    woNumber, productionPlanItemId, salesOrderId, salesOrderItemId, 
    workstationId, quantity, startDate, endDate, priority, remarks,
    status = 'RELEASED'
  } = data;

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // 0. Check if item is rejected and fetch its details
    const [itemRows] = await connection.query(
      'SELECT item_code, description, item_type, drawing_no, status FROM sales_order_items WHERE id = ?',
      [salesOrderItemId]
    );
    if (itemRows.length === 0) throw new Error('Sales Order Item not found');
    
    if (itemRows[0].status === 'Rejected') {
      throw new Error('Cannot create Work Order for a rejected drawing/item.');
    }
    const item = itemRows[0];

    // 1. Create the Work Order
    const [result] = await connection.execute(
      `INSERT INTO work_orders 
       (wo_number, production_plan_item_id, sales_order_id, sales_order_item_id, workstation_id, 
        item_code, item_name, source_type, quantity, start_date, end_date, priority, remarks, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        woNumber, productionPlanItemId || null, salesOrderId, salesOrderItemId, workstationId || null, 
        item.item_code, item.description || item.item_code, item.item_type || 'FG', 
        quantity, startDate, endDate, priority, remarks, status
      ]
    );

    const workOrderId = result.insertId;

    // 2. Create Job Cards with appropriate status
    const jcInitialStatus = status === 'RELEASED' ? 'PENDING' : 'DRAFT';
    await createJobCardsForWorkOrder(workOrderId, connection, jcInitialStatus);

    // 4. Update Production Plan Item status if applicable
    if (productionPlanItemId) {
      await connection.execute(
        'UPDATE production_plan_items SET status = \'IN_PROGRESS\' WHERE id = ?',
        [productionPlanItemId]
      );
    }

    await connection.commit();
    return workOrderId;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const getWorkOrderById = async (id) => {
  const [rows] = await pool.query(
    `SELECT wo.*, COALESCE(so.project_name, o_dir.project_name) as project_name, 
            COALESCE(soi.item_code, wo.item_code) as item_code, 
            COALESCE(soi.description, wo.item_name) as description, 
            w.workstation_name
     FROM work_orders wo
     LEFT JOIN sales_order_items soi ON wo.sales_order_item_id = soi.id
     LEFT JOIN sales_orders so ON (
       (soi.id IS NOT NULL AND soi.sales_order_id = so.id) OR
       (soi.id IS NULL AND wo.sales_order_id = so.id)
     )
     LEFT JOIN orders o_dir ON wo.sales_order_id = o_dir.id AND o_dir.source_type = 'DIRECT' AND (soi.id IS NULL OR soi.sales_order_id != wo.sales_order_id) OR
       (soi.id IS NULL AND wo.sales_order_id = so.id)
     )
     LEFT JOIN workstations w ON wo.workstation_id = w.id
     WHERE wo.id = ?`,
    [id]
  );
  return rows[0];
};

const getWorkOrderMaterialRequirements = async (id) => {
  const [woRows] = await pool.query(
    'SELECT id, item_code, quantity, sales_order_item_id, bom_no FROM work_orders WHERE id = ?',
    [id]
  );
  if (woRows.length === 0) return [];
  const wo = woRows[0];

  // 1. Get BOM materials
  const materials = await bomService.getItemMaterials(wo.sales_order_item_id, wo.item_code, wo.bom_no);
  
  // 2. Get Issued quantities for this WO
  const [issuedRows] = await pool.query(
    `SELECT mii.item_code, SUM(mii.quantity) as issued_qty 
     FROM material_issue_items mii
     JOIN material_issues mi ON mii.issue_id = mi.id
     WHERE mi.work_order_id = ?
     GROUP BY mii.item_code`,
    [id]
  );
  const issuedMap = {};
  issuedRows.forEach(row => {
    issuedMap[row.item_code] = parseFloat(row.issued_qty || 0);
  });

  // 3. Get Consumed quantities for this WO
  const [consumedRows] = await pool.query(
    `SELECT item_code, SUM(quantity) as consumed_qty 
     FROM work_order_material_consumption
     WHERE work_order_id = ?
     GROUP BY item_code`,
    [id]
  );
  const consumedMap = {};
  consumedRows.forEach(row => {
    consumedMap[row.item_code] = parseFloat(row.consumed_qty || 0);
  });

  // 4. Get Current Stock for these items
  // We use material_name to match stock if item_code doesn't match directly
  const stockMap = {};
  const [stockRows] = await pool.query(
    `SELECT LOWER(TRIM(material_name)) as match_name, MAX(item_code) as actual_item_code, SUM(current_balance) as total_stock 
     FROM stock_balance 
     GROUP BY LOWER(TRIM(material_name))`
  );
  stockRows.forEach(row => {
    stockMap[row.match_name] = {
      item_code: row.actual_item_code,
      total_stock: parseFloat(row.total_stock || 0)
    };
  });

  // 5. Merge data
  return materials.map(m => {
    const required = parseFloat(m.qty_per_pc || 0) * parseFloat(wo.quantity || 0);
    const matchName = (m.material_name || "").toLowerCase().trim();
    const stockData = stockMap[matchName] || { item_code: m.item_code, total_stock: 0 };
    const actualItemCode = stockData.item_code;
    
    const issued = issuedMap[actualItemCode] || issuedMap[m.item_code] || 0;
    const consumed = consumedMap[actualItemCode] || consumedMap[m.item_code] || 0;
    const totalStock = stockData.total_stock;
    
    return {
      item_code: actualItemCode,
      material_name: m.material_name,
      material_type: m.material_type,
      uom: m.uom,
      source_assembly: m.drawing_no || m.item_code,
      required_qty: required.toFixed(3),
      issued_qty: (required - consumed).toFixed(3),
      consumed_qty: consumed.toFixed(3),
      total_stock: totalStock.toFixed(3),
      remaining_qty: (totalStock - consumed).toFixed(3)
    };
  });
};

const updateMaterialConsumption = async (workOrderId, consumptionData, userId) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // Get WO number for remarks
    const [woRows] = await connection.query('SELECT wo_number FROM work_orders WHERE id = ?', [workOrderId]);
    const woNumber = woRows[0]?.wo_number || workOrderId;

    for (const item of consumptionData) {
      // Only insert if quantity > 0
      if (parseFloat(item.quantity || 0) <= 0) continue;

      const [result] = await connection.execute(
        `INSERT INTO work_order_material_consumption 
         (work_order_id, item_code, material_name, material_type, quantity, uom, created_by, remarks)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          workOrderId, 
          item.item_code, 
          item.material_name, 
          item.material_type, 
          item.quantity, 
          item.uom, 
          userId, 
          item.remarks || `Consumed for WO ${woNumber}`
        ]
      );

      const consumptionId = result.insertId;

      // Deduct from stock (transaction_type = 'OUT')
      // Note: We use 'MATERIAL_CONSUMPTION' as ref_doc_type
      await stockService.addStockLedgerEntry(
        item.item_code,
        'OUT',
        item.quantity,
        'MATERIAL_CONSUMPTION',
        consumptionId,
        `CON-${consumptionId}`,
        {
          remarks: `Consumed for WO ${woNumber}`,
          userId: userId,
          materialName: item.material_name,
          materialType: item.material_type,
          unit: item.uom,
          connection: connection
        }
      );
    }

    await connection.commit();
    return { success: true };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const generateJobCardNo = async (connection) => {
  const conn = connection || pool;
  const [rows] = await conn.query('SELECT COUNT(*) as count FROM job_cards');
  const count = rows[0].count + 1;
  const random = Math.floor(Math.random() * 1000);
  return `JC-${String(count).padStart(4, '0')}-${random}`;
};

const createJobCardsForWorkOrder = async (workOrderId, connection, initialStatus = 'DRAFT', providedOperations = null) => {
  // 1. Fetch WO details
  const [woRows] = await connection.query(
    'SELECT item_code, item_name, bom_no, quantity, sales_order_item_id, source_type, source_fg FROM work_orders WHERE id = ?',
    [workOrderId]
  );
  if (woRows.length === 0) return;
  const wo = woRows[0];

  // 2. Check if Job Cards already exist
  const [existingJc] = await connection.query('SELECT id FROM job_cards WHERE work_order_id = ?', [workOrderId]);
  if (existingJc.length > 0) return;

  // 3. Get Operations
  let operationsToUse = [];

  const [woDetails] = await connection.query(
    'SELECT drawing_no, item_code, drawing_type FROM sales_order_items WHERE id = ?',
    [wo.sales_order_item_id]
  );
  const woDrawing = woDetails[0]?.drawing_no || wo.bom_no;
  const woSoiCode = woDetails[0]?.item_code;
  const woDrawingType = (woDetails[0]?.drawing_type || '').toUpperCase();

  const targetCode = (wo.item_code || '').toUpperCase().trim();
  const targetDrawing = (woDrawing || '').toUpperCase().trim();
  const targetSoiCode = (woSoiCode || '').toUpperCase().trim();
  const targetName = (wo.item_name || '').toUpperCase().trim();
  const targetSourceFg = (wo.source_fg || '').toUpperCase().trim();
  const isPart = (wo.source_type === 'PART' || targetCode.startsWith('PART-') || woDrawingType === 'PART');
  const isFG = wo.source_type === 'FG' || (!isPart && !wo.parent_wo_id);

  // Determine if this Work Order is an internal child component within an assembly
  let isInternalChildPart = Boolean(
    wo.parent_wo_id || 
    wo.source_type === 'SA' ||
    (wo.source_fg && targetSourceFg !== targetCode && targetSourceFg !== targetName)
  );

  if (!isInternalChildPart && wo.plan_id) {
    const [planItems] = await connection.query(
      `SELECT 'FG' as type, item_code FROM production_plan_items WHERE plan_id = ?
       UNION
       SELECT 'SA' as type, item_code FROM production_plan_sub_assemblies WHERE plan_id = ?`,
      [wo.plan_id, wo.plan_id]
    );
    const hasOtherFg = planItems.some(pi => pi.type === 'FG' && (pi.item_code || '').toUpperCase().trim() !== targetCode);
    const hasSa = planItems.some(pi => pi.type === 'SA');
    if ((hasOtherFg || hasSa) && (isPart || wo.source_type === 'PART' || wo.source_type === 'SA')) {
      isInternalChildPart = true;
    }
  }

  if (providedOperations && Array.isArray(providedOperations) && providedOperations.length > 0) {
    // 1. Check if operations in providedOperations explicitly target this item
    const specificToThisWo = providedOperations.filter(op => {
      const opSource = (op.source_item || op.sourceItem || '').toUpperCase().trim();
      if (!opSource) return false;
      return (
        opSource === targetCode ||
        (targetDrawing && opSource === targetDrawing) ||
        (targetSoiCode && opSource === targetSoiCode) ||
        (targetName && opSource === targetName) ||
        (targetSourceFg && opSource === targetSourceFg)
      );
    });

    if (specificToThisWo.length > 0) {
      operationsToUse = specificToThisWo;
      // Also append any generic operations (e.g. Main Item) if not already present
      // BUT do NOT append Shipment or Dispatch to internal child parts!
      const genericOps = providedOperations.filter(op => {
        const opSource = (op.source_item || op.sourceItem || '').toUpperCase().trim();
        const opName = (op.operation_name || op.operationName || '').toUpperCase().trim();
        const isShipment = opName === 'SHIPMENT' || opName === 'DISPATCH';
        if (isInternalChildPart && isShipment) return false;
        const isGeneric = (!opSource || opSource === 'MAIN ITEM') || (!isInternalChildPart && isShipment);
        return isGeneric && !operationsToUse.some(o => (o.operation_name || o.operationName) === (op.operation_name || op.operationName));
      });
      operationsToUse = [...operationsToUse, ...genericOps];
    } else {
      // If no operation explicitly mentions this item code, check if operations are generic for the entire plan
      // E.g. for a single-item plan, all operations belong to this item
      operationsToUse = providedOperations;
    }

    if (isInternalChildPart) {
      operationsToUse = operationsToUse.filter(op => {
        const name = (op.operation_name || op.operationName || '').toLowerCase().trim();
        return name !== 'shipment' && name !== 'dispatch';
      });
    }

    operationsToUse = operationsToUse.map(op => ({
      operation_name: op.operation_name || op.operationName,
      workstation: op.workstation,
      base_time: op.base_time || op.cycle_time_min || op.baseTime,
      net_time: op.net_time || op.netTime || op.base_time || op.cycle_time_min || op.baseTime,
      time_uom: op.time_uom || op.timeUom || 'Min',
      hourly_rate: op.hourly_rate || op.hourlyRate,
      operation_type: op.process_type || op.processType || op.operation_type || op.operationType || 'In-House',
      execution_type: op.process_type || op.processType || op.operation_type || op.operationType || 'In-House',
      cycle_time_min: op.cycle_time_min || op.cycleTimeMin || 0,
      setup_time_min: op.setup_time_min || op.setupTimeMin || 0,
      target_warehouse: op.target_warehouse || op.targetWarehouse || null
    }));
  }

  // Fallback: Fetch directly from BOM operations if no operations were matched from providedOperations
  if (operationsToUse.length === 0) {
    let fallbackOps = [];
    if (wo.sales_order_item_id) {
      fallbackOps = await bomService.getItemOperations(wo.sales_order_item_id, wo.item_code);
    }
    if (!fallbackOps || fallbackOps.length === 0) {
      fallbackOps = await bomService.getItemOperations(null, wo.item_code, wo.bom_no);
    }
    if (fallbackOps && fallbackOps.length > 0) {
      let filteredFallback = fallbackOps;
      if (isInternalChildPart) {
        filteredFallback = fallbackOps.filter(op => {
          const name = (op.operation_name || '').toLowerCase().trim();
          return name !== 'shipment' && name !== 'dispatch';
        });
      }
      operationsToUse = filteredFallback.map(op => ({
        ...op,
        operation_name: op.operation_name,
        execution_type: op.operation_type || 'In-House'
      }));
    }
  }

  // Ensure Shipment as final operation ONLY for parent Assembly/FG or standalone customer parts
  if (!isInternalChildPart) {
    const { ensureShipmentAsFinalOperation } = require('./productionPlanService');
    operationsToUse = ensureShipmentAsFinalOperation(operationsToUse, {
      sourceItem: targetCode || 'Main Item',
      isPartPlan: isPart,
      itemGroup: isPart ? 'Part' : 'Assembly',
      itemType: isPart ? 'PART' : 'FG',
      isInternalChildPart: false
    });
  } else {
    // For internal child parts, eliminate Shipment and re-index steps sequentially
    operationsToUse = operationsToUse
      .filter(op => {
        const name = (op.operation_name || op.operationName || '').toLowerCase().trim();
        return name !== 'shipment' && name !== 'dispatch';
      })
      .map((op, idx) => ({
        ...op,
        step_no: idx + 1,
        step: String(idx + 1).padStart(2, '0')
      }));
  }

  // 4. Create Job Cards for each defined operation
  for (let i = 0; i < operationsToUse.length; i++) {
    const op = operationsToUse[i];
    const sequenceNo = i + 1;

    // Do not create duplicate Job Cards when the same Work Order / Operation already has a Job Card
    const [existingOpJc] = await connection.query(
      'SELECT id FROM job_cards WHERE work_order_id = ? AND LOWER(TRIM(operation_name)) = LOWER(TRIM(?))',
      [workOrderId, op.operation_name]
    );
    if (existingOpJc.length > 0) continue;
    const [masterOps] = await connection.query(
      'SELECT id, std_time, time_uom, hourly_rate FROM operations WHERE LOWER(TRIM(operation_name)) = LOWER(TRIM(?))',
      [op.operation_name]
    );
    const [masterWs] = await connection.query(
      'SELECT id FROM workstations WHERE LOWER(TRIM(workstation_name)) = LOWER(TRIM(?))',
      [op.workstation]
    );

    // Fetch warehouse ID if target_warehouse is provided
    let targetWarehouseId = null;
    const targetWhName = op.target_warehouse || op.targetWarehouse;
    if (targetWhName) {
      const [whRows] = await connection.query(
        'SELECT id FROM warehouses WHERE LOWER(TRIM(warehouse_name)) = LOWER(TRIM(?))',
        [targetWhName]
      );
      if (whRows.length > 0) targetWarehouseId = whRows[0].id;
    } else if (isInternalChildPart && sequenceNo === operationsToUse.length) {
      // Completed internal child parts transfer to Assembly Staging / Store warehouse
      const [stagingWh] = await connection.query(
        "SELECT id FROM warehouses WHERE LOWER(TRIM(warehouse_name)) LIKE '%staging%' OR LOWER(TRIM(warehouse_name)) LIKE '%assembly%' OR LOWER(TRIM(warehouse_name)) LIKE '%store%' LIMIT 1"
      );
      if (stagingWh.length > 0) targetWarehouseId = stagingWh[0].id;
    }

    const jcNo = await generateJobCardNo(connection);
    let stdTime = parseFloat(op.cycle_time_min || 0);
    if (!stdTime) {
      stdTime = op.net_time || op.base_time || masterOps[0]?.std_time || 0;
      if (op.net_time) {
        stdTime = parseFloat(op.net_time) * 60;
      }
    }

    const cycleTime = op.cycle_time_min || (masterOps[0]?.std_time && masterOps[0]?.time_uom === 'Min' ? masterOps[0]?.std_time : 0);
    const setupTime = op.setup_time_min || 0;

    const timeUom = (op.net_time || op.base_time || op.cycle_time_min) ? 'Min' : (masterOps[0]?.time_uom || 'Min');
    const hourlyRate = op.hourly_rate || masterOps[0]?.hourly_rate || 0;
    const executionType = op.operation_type || op.execution_type || 'In-House';

    // Retain full Work Order target quantity on each operation in the routing
    const initialPlannedQty = parseFloat(wo.quantity || 1);

    await connection.execute(
      `INSERT INTO job_cards 
       (job_card_no, work_order_id, operation_id, workstation_id, planned_qty, status, std_time, time_uom, hourly_rate, operation_name, execution_type, execution_mode, sequence_no, target_warehouse_id, cycle_time, setup_time)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        jcNo,
        workOrderId,
        masterOps[0]?.id || null,
        masterWs[0]?.id || null,
        initialPlannedQty,
        initialStatus,
        stdTime,
        timeUom,
        hourlyRate,
        op.operation_name,
        executionType,
        'In-house',
        sequenceNo,
        targetWarehouseId,
        cycleTime,
        setupTime
      ]
    );
  }
};
// Operations added in Configure Work Order after the plan's work orders were made: for each work order, the
// operations added for its own item (a part: its part code; the top work order: its code or "Main Item") that have
// no job card in that work order yet. Nothing else is changed: no new work order, the qty stays as it is.
const pendingPlanOperations = async (planId, conn = pool) => {
  const [wos] = await conn.query(
    'SELECT id, wo_number, item_code, parent_wo_id, quantity FROM work_orders WHERE plan_id = ? ORDER BY id ASC',
    [planId]
  );
  if (!wos.length) return [];
  let added = [];
  try {
    [added] = await conn.query(
      `SELECT o.operation_name, o.process_type, o.workstation, o.cycle_time_min, o.setup_time_min, o.hourly_rate, o.source_item, o.vendor_rate,
              s.subcontractor_name, s.subcontractor_code
       FROM production_plan_op_overrides o LEFT JOIN subcontractors s ON s.id = o.subcontractor_id
       WHERE o.plan_id = ? AND o.op_ref IS NULL ORDER BY o.sort_order ASC, o.id ASC`,
      [planId]
    );
  } catch (e) {
    if (e.code === 'ER_NO_SUCH_TABLE') return [];
    throw e;
  }
  const norm = (v) => String(v || '').trim().toUpperCase();
  const [cards] = await conn.query(
    'SELECT id, work_order_id, operation_name, status, cycle_time, setup_time FROM job_cards WHERE work_order_id IN (?) ORDER BY id ASC',
    [wos.map((w) => w.id)]
  );
  const num = (v) => Math.round((parseFloat(v) || 0) * 1000) / 1000;
  // only the first work order of an item takes new operations (an additional work order of the same item is not repeated)
  const seenItem = new Set();
  const out = [];
  for (const wo of wos) {
    const code = norm(wo.item_code);
    if (seenItem.has(code)) continue;
    seenItem.add(code);
    const mine = added.filter((o) => {
      const s = norm(o.source_item);
      return s === code || (!wo.parent_wo_id && (!s || s === 'MAIN ITEM'));
    });
    const woCards = cards.filter((c) => c.work_order_id === wo.id);
    const have = new Set(woCards.map((c) => norm(c.operation_name)));
    const missing = [];
    // a job card of the same name that still has other times (e.g. copied from another part when the work order was
    // made) and is not started yet: its times are set to this item's own operation
    const updates = [];
    const done = new Set();
    mine.forEach((o) => {
      const n = norm(o.operation_name);
      if (!n || n === 'SHIPMENT' || n === 'DISPATCH' || done.has(n)) return;
      done.add(n);
      if (!have.has(n)) { missing.push(o); return; }
      const card = woCards.find((c) => norm(c.operation_name) === n);
      // a Sub-Contract operation has no times → never a time update
      if (card && !/sub|out/i.test(String(o.process_type || '')) && String(card.status || '').toUpperCase() === 'PENDING'
        && (num(card.cycle_time) !== num(o.cycle_time_min) || num(card.setup_time) !== num(o.setup_time_min))) {
        updates.push({ ...o, job_card_id: card.id });
      }
    });
    if (missing.length || updates.length) {
      out.push({ workOrderId: wo.id, woNumber: wo.wo_number, itemCode: wo.item_code, quantity: wo.quantity, operations: missing, updates });
    }
  }
  return out;
};

const getPendingPlanOperations = async (planId) =>
  (await pendingPlanOperations(planId)).map((p) => ({
    workOrderId: p.workOrderId, woNumber: p.woNumber, itemCode: p.itemCode,
    operations: [
      ...p.operations.map((o) => o.operation_name),
      ...p.updates.map((o) => `${o.operation_name} (update times)`)
    ]
  }));

// Adds a job card for each pending operation to its item's existing work order (same values as when a work order is made)
// Read only: the job cards of a plan's work orders (Configure Work Order opens a Sub-Contract operation's
// Outward Challan on its job card)
const getPlanJobCards = async (planId) => {
  const [rows] = await pool.query(
    `SELECT jc.id, jc.job_card_no, jc.work_order_id, wo.wo_number, wo.item_code, jc.operation_name, jc.status,
            jc.execution_mode, jc.planned_qty, jc.produced_qty, jc.vendor_id,
            (SELECT id FROM outward_challans WHERE job_card_id = jc.id ORDER BY created_at DESC LIMIT 1) AS outward_challan_id,
            (SELECT SUM(dispatch_qty) FROM outward_challans WHERE job_card_id = jc.id) AS dispatch_qty
     FROM job_cards jc JOIN work_orders wo ON wo.id = jc.work_order_id
     WHERE wo.plan_id = ? ORDER BY jc.work_order_id ASC, jc.sequence_no ASC, jc.id ASC`,
    [planId]
  );
  return rows;
};

const addPlanOperationsToWorkOrders = async (planId) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const pending = await pendingPlanOperations(planId, connection);
    let count = 0;
    for (const p of pending) {
      const [[mx]] = await connection.query('SELECT COALESCE(MAX(sequence_no), 0) m FROM job_cards WHERE work_order_id = ?', [p.workOrderId]);
      let seq = Number(mx.m) || 0;
      for (const op of p.operations) {
        const [masterOps] = await connection.query(
          'SELECT id, std_time, time_uom, hourly_rate FROM operations WHERE LOWER(TRIM(operation_name)) = LOWER(TRIM(?))',
          [String(op.operation_name).replace(/\s*·\s*Setup\s+\d+\s*$/i, '')]
        );
        const [masterWs] = await connection.query(
          'SELECT id FROM workstations WHERE LOWER(TRIM(workstation_name)) = LOWER(TRIM(?)) OR LOWER(TRIM(workstation_code)) = LOWER(TRIM(?))',
          [op.workstation || '', op.workstation || '']
        );
        const cycle = parseFloat(op.cycle_time_min) || 0;
        const stdTime = cycle || parseFloat(masterOps[0]?.std_time) || 0;
        const timeUom = cycle ? 'Min' : (masterOps[0]?.time_uom || 'Min');
        const jcNo = await generateJobCardNo(connection);
        await connection.execute(
          `INSERT INTO job_cards
           (job_card_no, work_order_id, operation_id, workstation_id, planned_qty, status, std_time, time_uom, hourly_rate, operation_name, execution_type, execution_mode, sequence_no, target_warehouse_id, cycle_time, setup_time, vendor_rate, remarks)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            jcNo, p.workOrderId, masterOps[0]?.id || null, masterWs[0]?.id || null,
            parseFloat(p.quantity || 1), 'PENDING', stdTime, timeUom,
            parseFloat(op.hourly_rate) || masterOps[0]?.hourly_rate || 0,
            // a Sub-Contract operation becomes an Outsource job card with its subcontractor and vendor rate
            op.operation_name, op.process_type || 'In-House', /sub|out/i.test(String(op.process_type || '')) ? 'Outsource' : 'In-house', ++seq, null,
            cycle, parseFloat(op.setup_time_min) || 0,
            /sub|out/i.test(String(op.process_type || '')) && op.vendor_rate !== null && op.vendor_rate !== undefined ? parseFloat(op.vendor_rate) : null,
            // subcontractor from the Subcontractor Master, noted on the job card (its vendor field stays for purchase suppliers)
            /sub|out/i.test(String(op.process_type || '')) && op.subcontractor_name
              ? `Subcontractor: ${op.subcontractor_name}${op.subcontractor_code ? ` (${op.subcontractor_code})` : ''}`
              : null
          ]
        );
        count++;
      }
      for (const op of p.updates) {
        const cycle = parseFloat(op.cycle_time_min) || 0;
        const [r] = await connection.execute(
          `UPDATE job_cards SET std_time = ?, time_uom = 'Min', cycle_time = ?, setup_time = ?, execution_type = ?
           WHERE id = ? AND work_order_id = ? AND status = 'PENDING'`,
          [cycle, cycle, parseFloat(op.setup_time_min) || 0, op.process_type || 'In-House', op.job_card_id, p.workOrderId]
        );
        count += r.affectedRows ? 1 : 0;
      }
    }
    await connection.commit();
    return { added: count, workOrders: pending.map((p) => p.woNumber) };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const updateWorkOrderStatus = async (id, status) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    await connection.execute('UPDATE work_orders SET status = ? WHERE id = ?', [status, id]);

    if (status === 'RELEASED') {
      // Move any DRAFT job cards to PENDING
      await connection.execute('UPDATE job_cards SET status = "PENDING" WHERE work_order_id = ? AND status = "DRAFT"', [id]);
      
      // Also ensure JCs exist (if they weren't created earlier for some reason)
      await createJobCardsForWorkOrder(id, connection, 'PENDING');
    }

    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const deleteWorkOrder = async (id) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // 1. Get production plan item id to revert status
    const [woRows] = await connection.query('SELECT production_plan_item_id FROM work_orders WHERE id = ?', [id]);
    if (woRows.length === 0) throw new Error('Work Order not found');
    const productionPlanItemId = woRows[0].production_plan_item_id;

    // 2. Delete associated material issues and their items
    await connection.execute(`
      DELETE mii FROM material_issue_items mii
      JOIN material_issues mi ON mii.issue_id = mi.id
      WHERE mi.work_order_id = ?
    `, [id]);
    await connection.execute('DELETE FROM material_issues WHERE work_order_id = ?', [id]);

    // 3. Dissociate payments linked to the job card quality logs to avoid FK constraint fails
    await connection.execute(`
      UPDATE payments p
      JOIN job_card_quality_logs ql ON p.job_card_quality_log_id = ql.id
      JOIN job_cards jc ON ql.job_card_id = jc.id
      SET p.job_card_quality_log_id = NULL
      WHERE jc.work_order_id = ?
    `, [id]);

    // 4. Delete associated job cards
    await connection.execute('DELETE FROM job_cards WHERE work_order_id = ?', [id]);

    // 5. Delete the work order
    await connection.execute('DELETE FROM work_orders WHERE id = ?', [id]);

    // 6. Revert Production Plan Item status if applicable
    if (productionPlanItemId) {
      await connection.execute(
        'UPDATE production_plan_items SET status = "PENDING" WHERE id = ?',
        [productionPlanItemId]
      );
    }

    await connection.commit();
    return true;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const deleteAllWorkOrders = async () => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // 1. Delete material issue items and material issues
    try {
      await connection.execute(`
        DELETE mii FROM material_issue_items mii
        JOIN material_issues mi ON mii.issue_id = mi.id
      `);
      await connection.execute('DELETE FROM material_issues');
    } catch (err) {
      // ignore if tables not present
    }

    // 2. Dissociate payments linked to job card quality logs to avoid FK constraint fails
    try {
      await connection.execute(`
        UPDATE payments p
        JOIN job_card_quality_logs ql ON p.job_card_quality_log_id = ql.id
        SET p.job_card_quality_log_id = NULL
      `);
    } catch (err) {
      // ignore
    }

    // 3. Clear outward challans job_card_id
    try {
      await connection.execute('UPDATE outward_challans SET job_card_id = NULL WHERE job_card_id IS NOT NULL');
    } catch (err) {
      // ignore
    }

    // 4. Delete child job cards & logs
    await connection.execute('DELETE FROM job_card_time_logs');
    await connection.execute('DELETE FROM job_card_quality_logs');
    await connection.execute('DELETE FROM job_card_downtime_logs');
    await connection.execute('DELETE FROM job_cards');

    // 5. Delete all work orders
    const [result] = await connection.execute('DELETE FROM work_orders');

    // 6. Revert production plan items and production plans status to PENDING
    try {
      await connection.execute('UPDATE production_plan_items SET status = "PENDING"');
      await connection.execute('UPDATE production_plans SET status = "PENDING" WHERE status = "IN_PROGRESS"');
    } catch (err) {
      // ignore
    }

    await connection.commit();
    return { success: true, deletedCount: result.affectedRows };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

const generateWoNumber = async (connection) => {
  const conn = connection || pool;
  const [rows] = await conn.query('SELECT COUNT(*) as count FROM work_orders');
  const count = rows[0].count + 1;
  const random = Math.floor(Math.random() * 1000); // Add randomness for fast loops
  return `WO-${String(count).padStart(5, '0')}-${random}`;
};

const cleanUnnecessaryChildPartShipments = async (connectionOrPool = null) => {
  const conn = connectionOrPool || pool;
  try {
    const [redundantJcs] = await conn.query(`
      SELECT 
        jc.id,
        jc.job_card_no,
        jc.work_order_id,
        wo.wo_number,
        wo.item_code
      FROM job_cards jc
      JOIN work_orders wo ON jc.work_order_id = wo.id
      WHERE LOWER(TRIM(jc.operation_name)) IN ('shipment', 'dispatch')
        AND (
          wo.parent_wo_id IS NOT NULL 
          OR wo.source_type = 'SA'
          OR (
            wo.source_fg IS NOT NULL 
            AND UPPER(TRIM(wo.source_fg)) != UPPER(TRIM(wo.item_code))
            AND UPPER(TRIM(wo.source_fg)) != UPPER(TRIM(wo.item_name))
          )
          OR EXISTS (
            SELECT 1 FROM work_orders pwo 
            WHERE pwo.plan_id = wo.plan_id 
              AND pwo.source_type = 'FG' 
              AND pwo.id != wo.id
          )
        )
        AND COALESCE(jc.produced_qty, 0) = 0
        AND COALESCE(jc.accepted_qty, 0) = 0
        AND COALESCE(jc.dispatch_qty, 0) = 0
        AND NOT EXISTS (
          SELECT 1 FROM shipment_orders so WHERE so.job_card_id = jc.id
        )
    `);

    if (redundantJcs.length > 0) {
      const ids = redundantJcs.map(j => j.id);
      console.log(`[cleanUnnecessaryChildPartShipments] Safely removing ${ids.length} redundant child-part shipment job cards:`, ids);
      await conn.query('DELETE FROM job_cards WHERE id IN (?)', [ids]);
    }
    return { success: true, cleanedCount: redundantJcs.length };
  } catch (error) {
    console.error('[cleanUnnecessaryChildPartShipments] Error:', error);
    return { success: false, error: error.message };
  }
};

module.exports = {
  listWorkOrders,
  createWorkOrdersFromPlan,
  getPendingPlanOperations,
  addPlanOperationsToWorkOrders,
  getPlanJobCards,
  createWorkOrder,
  getWorkOrderById,
  updateWorkOrderStatus,
  deleteWorkOrder,
  deleteAllWorkOrders,
  generateWoNumber,
  getWorkOrderMaterialRequirements,
  updateMaterialConsumption,
  cleanUnnecessaryChildPartShipments
};
