const quotationService = require('../services/quotationService');

const createQuotation = async (req, res, next) => {
  try {
    const result = await quotationService.createQuotation(req.body);
    res.status(201).json({ message: 'Quotation created', data: result });
  } catch (error) {
    next(error);
  }
};

const updateQuotationItemSize = async (req, res, next) => {
  try {
    const item = await quotationService.updateQuotationItemSize(req.params.quotationId, req.params.itemId, req.body || {});
    res.json({ message: 'Line size saved', data: item });
  } catch (error) {
    if (error.statusCode) return res.status(error.statusCode).json({ message: error.message });
    next(error);
  }
};

const getQuotations = async (req, res, next) => {
  try {
    const quotations = await quotationService.getQuotations(req.query);
    res.json(quotations);
  } catch (error) {
    next(error);
  }
};

const getQuotationById = async (req, res, next) => {
  try {
    const quotation = await quotationService.getQuotationById(req.params.quotationId);
    res.json(quotation);
  } catch (error) {
    next(error);
  }
};

const updateQuotation = async (req, res, next) => {
  try {
    const result = await quotationService.updateQuotation(req.params.quotationId, req.body);
    res.json({ message: 'Quotation updated', data: result });
  } catch (error) {
    next(error);
  }
};

const updateQuotationStatus = async (req, res, next) => {
  try {
    const status = await quotationService.updateQuotationStatus(req.params.quotationId, req.body.status);
    res.json({ message: 'Status updated', status });
  } catch (error) {
    next(error);
  }
};

const deleteQuotation = async (req, res, next) => {
  try {
    await quotationService.deleteQuotation(req.params.quotationId);
    res.json({ message: 'Quotation deleted' });
  } catch (error) {
    next(error);
  }
};

const getQuotationStats = async (req, res, next) => {
  try {
    const stats = await quotationService.getQuotationStats();
    res.json(stats);
  } catch (error) {
    next(error);
  }
};

const sendQuotationEmail = async (req, res, next) => {
  try {
    const { to, subject, message, attachPDF } = req.body;
    const result = await quotationService.sendQuotationEmail(req.params.quotationId, {
      to,
      subject,
      message,
      attachPDF
    });
    res.json({ message: 'Email sent successfully', data: result });
  } catch (error) {
    next(error);
  }
};

const getQuotationPDF = async (req, res, next) => {
  try {
    const pdfBuffer = await quotationService.generateQuotationPDF(req.params.quotationId);
    const quotation = await quotationService.getQuotationById(req.params.quotationId);
    
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename=Quotation_${quotation.quote_number}.pdf`);
    res.send(pdfBuffer);
  } catch (error) {
    next(error);
  }
};

const uploadVendorResponse = async (req, res, next) => {
  try {
    const files = req.files || (req.file ? [req.file] : []);
    if (files.length === 0) {
      return res.status(400).json({ error: 'No files uploaded' });
    }
    
    let filePaths = files.map(f => f.path.replace(/\\/g, '/')).join(',');
    
    // Merge with existing attachments if provided
    if (req.body.existing_attachments) {
      const existing = req.body.existing_attachments.split(',').map(p => p.trim()).filter(Boolean);
      const newPaths = filePaths.split(',').map(p => p.trim()).filter(Boolean);
      filePaths = [...existing, ...newPaths].join(',');
    }
    
    const result = await quotationService.updateQuotation(req.params.quotationId, {
      received_pdf_path: filePaths,
      status: 'RECEIVED'
    });
    
    // Auto-mark as RECEIVED if status is currently SENT or DRAFT
    const quotation = await quotationService.getQuotationById(req.params.quotationId);
    if (['SENT', 'DRAFT', 'EMAIL_RECEIVED'].includes(quotation.status)) {
      await quotationService.updateQuotationStatus(req.params.quotationId, 'RECEIVED');
    }
    
    res.json({ 
      message: 'Vendor response uploaded successfully', 
      paths: filePaths.split(','),
      data: result
    });
  } catch (error) {
    next(error);
  }
};

const parseQuotationPDF = async (req, res, next) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }
    
    const items = await quotationService.parseVendorQuotationPDF(req.file.path);
    res.json(items);
  } catch (error) {
    next(error);
  }
};

const getReceivedQuotationPDF = async (req, res, next) => {
  try {
    const quotation = await quotationService.getQuotationById(req.params.quotationId);
    if (!quotation.received_pdf_path) {
      return res.status(404).json({ error: 'Received PDF not found' });
    }
    
    const fs = require('fs');
    const path = require('path');
    
    const filePaths = quotation.received_pdf_path.split(',').map(p => p.trim());
    if (filePaths.length === 0 || !filePaths[0]) {
      return res.status(404).json({ error: 'No files found' });
    }

    let targetPath = filePaths[0];
    if (req.query.file) {
      const requestedFile = req.query.file.trim().replace(/\\/g, '/');
      const matched = filePaths.find(p => p.replace(/\\/g, '/').endsWith(requestedFile) || p.replace(/\\/g, '/') === requestedFile);
      if (matched) {
        targetPath = matched;
      } else {
        return res.status(400).json({ error: 'File is not associated with this quotation' });
      }
    }

    const absolutePath = path.isAbsolute(targetPath) 
      ? targetPath 
      : path.join(process.cwd(), targetPath);
      
    if (!fs.existsSync(absolutePath)) {
      return res.status(404).json({ error: 'PDF file not found on disk' });
    }
    
    res.setHeader('Content-Type', 'application/pdf');
    res.sendFile(absolutePath);
  } catch (error) {
    next(error);
  }
};

const parseReceivedQuotationPDF = async (req, res, next) => {
  try {
    const quotation = await quotationService.getQuotationById(req.params.quotationId);
    if (!quotation.received_pdf_path) {
      return res.status(404).json({ error: 'Received PDF not found' });
    }
    
    const path = require('path');
    const absolutePath = path.isAbsolute(quotation.received_pdf_path) 
      ? quotation.received_pdf_path 
      : path.join(process.cwd(), quotation.received_pdf_path);
      
    const items = await quotationService.parseVendorQuotationPDF(absolutePath);
    res.json(items);
  } catch (error) {
    next(error);
  }
};

const approveComparedQuotations = async (req, res, next) => {
  try {
    const result = await quotationService.approveComparedQuotations(req.body, req.user?.id);
    res.json({ message: 'Awarded quotations sent for Admin approval', data: result });
  } catch (error) {
    next(error);
  }
};

// ---- Admin approval workflow ----
const quotationApprovalService = require('../services/quotationApprovalService');

const submitQuotationForApproval = async (req, res, next) => {
  try {
    const result = await quotationApprovalService.submitForApproval(req.params.quotationId, req.user?.id, req.body?.remarks);
    res.json({ message: 'Quotation sent for Admin approval', data: result });
  } catch (error) {
    next(error);
  }
};

const approveQuotation = async (req, res, next) => {
  try {
    const result = await quotationApprovalService.approveQuotation(req.params.quotationId, req.user?.id, req.body?.remarks, req.body?.adminId, req.body?.printSignature !== false);
    res.json({ message: `Quotation approved. Reference: ${result.approval_code}`, data: result });
  } catch (error) {
    next(error);
  }
};

const rejectQuotation = async (req, res, next) => {
  try {
    const result = await quotationApprovalService.rejectQuotation(req.params.quotationId, req.user?.id, req.body?.reason);
    res.json({ message: 'Quotation rejected', data: result });
  } catch (error) {
    next(error);
  }
};

const getQuotationApprovals = async (req, res, next) => {
  try {
    const rows = await quotationApprovalService.listApprovals({ status: req.query.status, search: req.query.search });
    res.json(rows);
  } catch (error) {
    next(error);
  }
};

const getQuotationApprovalDetail = async (req, res, next) => {
  try {
    res.json(await quotationApprovalService.getApprovalDetail(req.params.quotationId));
  } catch (error) {
    next(error);
  }
};

const getQuotationApprovalHistory = async (req, res, next) => {
  try {
    res.json(await quotationApprovalService.getHistory(req.params.quotationId));
  } catch (error) {
    next(error);
  }
};

const getPendingApprovalCount = async (req, res, next) => {
  try {
    res.json(await quotationApprovalService.getPendingCount());
  } catch (error) {
    next(error);
  }
};

const mergeQuotations = async (req, res, next) => {
  try {
    const result = await quotationService.mergeQuotations({
      ...req.body,
      requestedBy: req.user?.id
    });
    res.status(201).json({
      success: true,
      message: 'Received quotations merged successfully',
      data: result
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  createQuotation,
  updateQuotationItemSize,
  getQuotations,
  getQuotationById,
  updateQuotation,
  updateQuotationStatus,
  deleteQuotation,
  getQuotationStats,
  sendQuotationEmail,
  getQuotationPDF,
  uploadVendorResponse,
  parseQuotationPDF,
  getReceivedQuotationPDF,
  parseReceivedQuotationPDF,
  approveComparedQuotations,
  mergeQuotations,
  submitQuotationForApproval,
  approveQuotation,
  rejectQuotation,
  getQuotationApprovals,
  getQuotationApprovalDetail,
  getQuotationApprovalHistory,
  getPendingApprovalCount
};
