const jobCardService = require('../services/jobCardService');

const listJobCards = async (req, res) => {
  try {
    const jobCards = await jobCardService.listJobCards();
    res.json(jobCards);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const createJobCard = async (req, res) => {
  try {
    const id = await jobCardService.createJobCard(req.body);
    const newJC = await jobCardService.getJobCardById(id);
    res.status(201).json(newJC);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updateProgress = async (req, res) => {
  try {
    await jobCardService.updateJobCardProgress(req.params.id, req.body);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updateJobCard = async (req, res) => {
  try {
    await jobCardService.updateJobCard(req.params.id, req.body);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deleteJobCard = async (req, res) => {
  try {
    await jobCardService.deleteJobCard(req.params.id, req.user && req.user.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deleteAllJobCards = async (req, res) => {
  try {
    const result = await jobCardService.deleteAllJobCards();
    res.json({ message: 'All job cards deleted successfully', ...result });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getJobCardLogs = async (req, res) => {
  try {
    const { id } = req.params;
    await jobCardService.syncUnaccountedDowntime(id);
    const [timeLogs, qualityLogs, downtimeLogs] = await Promise.all([
      jobCardService.getTimeLogs(id),
      jobCardService.getQualityLogs(id),
      jobCardService.getDowntimeLogs(id)
    ]);
    res.json({ timeLogs, qualityLogs, downtimeLogs });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const addTimeLog = async (req, res) => {
  try {
    const id = await jobCardService.addTimeLog({ ...req.body, jobCardId: req.params.id });
    res.status(201).json({ id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updateTimeLog = async (req, res) => {
  try {
    await jobCardService.updateTimeLog(req.params.logId, { ...req.body, jobCardId: req.params.id });
    res.json({ message: 'Time log updated' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const addQualityLog = async (req, res) => {
  try {
    const data = { ...req.body, jobCardId: req.params.id };
    
    if (req.file) {
      data.vendorInvoice = `uploads/${req.file.filename}`;
    }

    if (typeof data.inwardItems === 'string') {
      try {
        data.inwardItems = JSON.parse(data.inwardItems);
      } catch (e) {
        console.error('Error parsing inwardItems:', e);
      }
    }

    const id = await jobCardService.addQualityLog(data);
    res.status(201).json({ id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updateQualityLog = async (req, res) => {
  try {
    await jobCardService.updateQualityLog(req.params.logId, { ...req.body, jobCardId: req.params.id });
    res.json({ message: 'Quality log updated' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const addDowntimeLog = async (req, res) => {
  try {
    const id = await jobCardService.addDowntimeLog({ ...req.body, jobCardId: req.params.id });
    res.status(201).json({ id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deleteTimeLog = async (req, res) => {
  try {
    await jobCardService.deleteTimeLog(req.params.logId);
    res.json({ message: 'Time log deleted' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deleteQualityLog = async (req, res) => {
  try {
    await jobCardService.deleteQualityLog(req.params.logId);
    res.json({ message: 'Quality log deleted' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deleteDowntimeLog = async (req, res) => {
  try {
    await jobCardService.deleteDowntimeLog(req.params.logId);
    res.json({ message: 'Downtime log deleted' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getVendorReceipts = async (req, res) => {
  try {
    const receipts = await jobCardService.getVendorReceipts();
    res.json(receipts);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getVendorReceiptItems = async (req, res) => {
  try {
    const { logId } = req.params;
    const items = await jobCardService.getVendorReceiptItems(logId);
    res.json(items);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const sendVendorReceiptToPayment = async (req, res) => {
  try {
    const { logId } = req.params;
    await jobCardService.sendVendorReceiptToPayment(logId);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getWorkOrderLogs = async (req, res) => {
  try {
    const { workOrderId } = req.params;
    const logs = await jobCardService.getWorkOrderLogs(workOrderId);
    res.json(logs);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const downloadQualityReport = async (req, res) => {
  try {
    const { logId } = req.params;
    const pdfPath = await jobCardService.downloadJobCardQcPdf(logId);
    res.download(pdfPath);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getJobCardDetails = async (req, res) => {
  try {
    const { id } = req.params;
    const details = await jobCardService.getJobCardDetailAnalysis(id);
    res.json(details);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Production Scheduling shift entries / status of one job card operation (read-only)
const getSchedulingSync = async (req, res) => {
  try {
    res.json(await jobCardService.getSchedulingSync(req.params.id));
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
};

const getSchedulingSyncAll = async (req, res) => {
  try {
    res.json(await jobCardService.getSchedulingSyncAll());
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getActiveAllocations = async (req, res) => {
  try {
    const allocations = await jobCardService.getActiveAllocations();
    res.json(allocations);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

module.exports = {
  listJobCards,
  createJobCard,
  updateProgress,
  updateJobCard,
  deleteJobCard,
  deleteAllJobCards,
  getJobCardLogs,
  getWorkOrderLogs,
  addTimeLog,
  updateTimeLog,
  deleteTimeLog,
  addQualityLog,
  updateQualityLog,
  deleteQualityLog,
  addDowntimeLog,
  deleteDowntimeLog,
  getVendorReceipts,
  getVendorReceiptItems,
  sendVendorReceiptToPayment,
  downloadQualityReport,
  getJobCardDetails,
  getSchedulingSync,
  getSchedulingSyncAll,
  getActiveAllocations
};
