const purchaseOrderService = require('../services/purchaseOrderService');

const createPurchaseOrder = async (req, res, next) => {
  try {
    const result = await purchaseOrderService.createPurchaseOrder(req.body);
    res.status(201).json({ message: 'Purchase Order created', data: result });
  } catch (error) {
    next(error);
  }
};

const createDirectCompanyPurchaseOrder = async (req, res, next) => {
  try {
    let body = { ...req.body };
    if (typeof body.items === 'string') {
      try {
        body.items = JSON.parse(body.items);
      } catch (e) {
        // preserve as-is if parsing fails
      }
    }
    const files = req.files || [];
    if (files.length > 0) {
      const filePaths = files.map(f => f.path.replace(/\\/g, '/')).join(',');
      body.invoice_url = filePaths;
    }
    const result = await purchaseOrderService.createDirectCompanyPurchaseOrder(body);
    res.status(201).json({ message: 'Direct Company Purchase Order created', data: result });
  } catch (error) {
    next(error);
  }
};

const previewPurchaseOrder = async (req, res, next) => {
  try {
    const preview = await purchaseOrderService.previewPurchaseOrder(req.params.quotationId);
    res.json(preview);
  } catch (error) {
    next(error);
  }
};

const getPurchaseOrders = async (req, res, next) => {
  try {
    const pos = await purchaseOrderService.getPurchaseOrders(req.query);
    res.json(pos);
  } catch (error) {
    next(error);
  }
};

const getPurchaseOrderById = async (req, res, next) => {
  try {
    const po = await purchaseOrderService.getPurchaseOrderById(req.params.poId);
    res.json(po);
  } catch (error) {
    next(error);
  }
};

const updatePurchaseOrder = async (req, res, next) => {
  try {
    const result = await purchaseOrderService.updatePurchaseOrder(
      req.params.poId,
      req.body,
      req.user ? req.user.id : null
    );
    res.json({
      message: result && result.reapprovalRequired
        ? 'Purchase Order updated. Commercial terms changed after approval — it is back in Draft and must be sent for Admin approval again.'
        : 'Purchase Order updated',
      data: result
    });
  } catch (error) {
    next(error);
  }
};

const deletePurchaseOrder = async (req, res, next) => {
  try {
    await purchaseOrderService.deletePurchaseOrder(req.params.poId);
    res.json({ message: 'Purchase Order deleted' });
  } catch (error) {
    next(error);
  }
};

const getPurchaseOrderStats = async (req, res, next) => {
  try {
    const stats = await purchaseOrderService.getPurchaseOrderStats();
    res.json(stats);
  } catch (error) {
    next(error);
  }
};

const getPOMaterialRequests = async (req, res, next) => {
  try {
    const requests = await purchaseOrderService.getPOMaterialRequests(req.query);
    res.json(requests);
  } catch (error) {
    next(error);
  }
};

const handleStoreAcceptance = async (req, res, next) => {
  try {
    const result = await purchaseOrderService.handleStoreAcceptance(req.params.poId, req.body);
    res.json(result);
  } catch (error) {
    next(error);
  }
};

// Admin only (route: PO_APPROVE). PENDING_APPROVAL → ORDERED + PA code
const approvePurchaseOrder = async (req, res, next) => {
  try {
    const result = await purchaseOrderService.approvePurchaseOrder(
      req.params.poId,
      req.user.id,
      req.body?.remarks || null,
      req.body?.adminId || null,
      req.body?.printSignature !== false
    );
    res.json(result);
  } catch (error) {
    next(error);
  }
};

const bulkApprovePurchaseOrders = async (req, res, next) => {
  try {
    const { poIds } = req.body;
    if (!Array.isArray(poIds) || poIds.length === 0) {
      return res.status(400).json({ message: 'No Purchase Order IDs provided' });
    }
    const result = await purchaseOrderService.bulkApprovePurchaseOrders(poIds, req.user.id, req.body?.remarks || null, req.body?.adminId || null);
    res.json(result);
  } catch (error) {
    next(error);
  }
};

// ---- PO Admin approval ----
const poApprovalService = require('../services/poApprovalService');

const submitPOForApproval = async (req, res, next) => {
  try {
    const result = await poApprovalService.submitForApproval(req.params.poId, req.user.id, req.body?.remarks || null);
    res.json({ message: 'Purchase Order sent for Admin approval', data: result });
  } catch (error) {
    next(error);
  }
};

const bulkSubmitPOsForApproval = async (req, res, next) => {
  try {
    const { poIds } = req.body;
    if (!Array.isArray(poIds) || poIds.length === 0) {
      return res.status(400).json({ message: 'No Purchase Order IDs provided' });
    }
    res.json(await poApprovalService.bulkSubmitForApproval(poIds, req.user.id, req.body?.remarks || null));
  } catch (error) {
    next(error);
  }
};

const rejectPurchaseOrder = async (req, res, next) => {
  try {
    const result = await poApprovalService.rejectPurchaseOrder(req.params.poId, req.user.id, req.body?.reason);
    res.json({ message: 'Purchase Order rejected and returned to Draft', data: result });
  } catch (error) {
    next(error);
  }
};

const getPOApprovals = async (req, res, next) => {
  try {
    res.json(await poApprovalService.listApprovals({ status: req.query.status, search: req.query.search }));
  } catch (error) {
    next(error);
  }
};

const getPOApprovalDetail = async (req, res, next) => {
  try {
    res.json(await poApprovalService.getApprovalDetail(req.params.poId));
  } catch (error) {
    next(error);
  }
};

const getPOApprovalHistory = async (req, res, next) => {
  try {
    res.json(await poApprovalService.getHistory(req.params.poId));
  } catch (error) {
    next(error);
  }
};

const getPOPendingApprovalCount = async (req, res, next) => {
  try {
    res.json(await poApprovalService.getPendingCount());
  } catch (error) {
    next(error);
  }
};

const getPurchaseOrderPDF = async (req, res, next) => {
  try {
    const pdfBuffer = await purchaseOrderService.generatePurchaseOrderPDF(req.params.poId);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename=PO-${req.params.poId}.pdf`,
      'Content-Length': pdfBuffer.length
    });
    res.send(pdfBuffer);
  } catch (error) {
    next(error);
  }
};

const sendPurchaseOrderEmail = async (req, res, next) => {
  try {
    const result = await purchaseOrderService.sendPurchaseOrderEmail(req.params.poId, req.body);
    res.json(result);
  } catch (error) {
    next(error);
  }
};

const uploadInvoice = async (req, res, next) => {
  try {
    const files = req.files || [];
    let filePaths = files.map(f => f.path.replace(/\\/g, '/')).join(',');
    
    // Merge with existing attachments if provided
    if (req.body.existing_attachments) {
      const existing = req.body.existing_attachments.split(',').map(p => p.trim()).filter(Boolean);
      const newPaths = filePaths.split(',').map(p => p.trim()).filter(Boolean);
      filePaths = [...existing, ...newPaths].join(',');
    }

    const result = await purchaseOrderService.updatePurchaseOrderInvoice(req.params.poId, filePaths || null);
    
    // Uploading attachments no longer approves a Draft PO: approval is an Admin action (PENDING_APPROVAL → ORDERED)

    res.json({ 
      message: 'Attachments saved successfully', 
      paths: filePaths ? filePaths.split(',') : [],
      data: result 
    });
  } catch (error) {
    next(error);
  }
};

const sendToPendingPayment = async (req, res, next) => {
  try {
    const pool = require('../config/db');
    const poId = parseInt(req.params.poId);
    
    console.log(`[DEBUG] sendToPendingPayment called for PO ID: ${poId}`);
    
    const [existing] = await pool.query(
      'SELECT id, po_number, status FROM purchase_orders WHERE id = ?',
      [poId]
    );

    if (!existing.length) {
      const error = new Error('Purchase Order not found');
      error.statusCode = 404;
      throw error;
    }

    poApprovalService.assertApprovedForAction(existing[0], 'Sending to payment');

    console.log(`[DEBUG] Current PO status: ${existing[0].status}`);
    console.log(`[DEBUG] Updating to: PENDING_PAYMENT`);

    // Use query() instead of execute() to avoid mysql2 parameter binding issues
    const [result] = await pool.query(
      'UPDATE purchase_orders SET status = "PENDING_PAYMENT" WHERE id = ?',
      [poId]
    );

    console.log(`[DEBUG] Update successful`);

    res.json({
      message: 'Invoice sent to payment processing',
      data: {
        id: poId,
        poNumber: existing[0].po_number,
        status: 'PENDING_PAYMENT'
      }
    });
  } catch (error) {
    console.error(`[ERROR] sendToPendingPayment error:`, error);
    next(error);
  }
};

const mergePurchaseOrders = async (req, res, next) => {
  try {
    const result = await purchaseOrderService.mergePurchaseOrders(req.body);
    res.json({ message: 'Purchase Orders merged successfully', data: result });
  } catch (error) {
    next(error);
  }
};

const forwardToAccounts = async (req, res, next) => {
  try {
    const poId = req.params.poId;
    const receiptId = req.query.receiptId || req.body?.receiptId || null;
    const result = await purchaseOrderService.forwardToAccounts(poId, receiptId);
    res.json({
      message: 'Forwarded to Accounts successfully.',
      data: result
    });
  } catch (error) {
    next(error);
  }
};

const getNextPONumber = async (req, res, next) => {
  try {
    const poNumber = await purchaseOrderService.generatePONumber();
    res.json({ po_number: poNumber });
  } catch (error) {
    next(error);
  }
};

const getAvailableDrawingNumbers = async (req, res, next) => {
  try {
    const drawings = await purchaseOrderService.getAvailableDrawingNumbers();
    res.json(drawings);
  } catch (error) {
    next(error);
  }
};

module.exports = {
  getNextPONumber,
  getAvailableDrawingNumbers,
  createPurchaseOrder,
  createDirectCompanyPurchaseOrder,
  previewPurchaseOrder,
  getPurchaseOrders,
  getPurchaseOrderById,
  updatePurchaseOrder,
  deletePurchaseOrder,
  getPurchaseOrderStats,
  getPOMaterialRequests,
  handleStoreAcceptance,
  approvePurchaseOrder,
  bulkApprovePurchaseOrders,
  getPurchaseOrderPDF,
  sendPurchaseOrderEmail,
  uploadInvoice,
  sendToPendingPayment,
  mergePurchaseOrders,
  forwardToAccounts,
  submitPOForApproval,
  bulkSubmitPOsForApproval,
  rejectPurchaseOrder,
  getPOApprovals,
  getPOApprovalDetail,
  getPOApprovalHistory,
  getPOPendingApprovalCount
};
