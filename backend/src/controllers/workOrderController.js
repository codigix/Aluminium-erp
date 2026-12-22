const workOrderService = require('../services/workOrderService');

const listWorkOrders = async (req, res) => {
  try {
    const workOrders = await workOrderService.listWorkOrders();
    res.json(workOrders);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getWorkOrderById = async (req, res) => {
  try {
    const workOrder = await workOrderService.getWorkOrderById(req.params.id);
    if (!workOrder) {
      return res.status(404).json({ error: 'Work Order not found' });
    }
    res.json(workOrder);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const createWorkOrder = async (req, res) => {
  try {
    const id = await workOrderService.createWorkOrder(req.body);
    const newWO = await workOrderService.getWorkOrderById(id);
    res.status(201).json(newWO);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updateStatus = async (req, res) => {
  try {
    const { status } = req.body;
    await workOrderService.updateWorkOrderStatus(req.params.id, status);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getNextWoNumber = async (req, res) => {
  try {
    const woNumber = await workOrderService.generateWoNumber();
    res.json({ woNumber });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const createWorkOrdersFromPlan = async (req, res) => {
  try {
    const { planId } = req.params;
    // optional { qty, additional } from Configure Work Order (planned qty / an additional plan); no body = as before
    const { qty, additional } = req.body || {};
    const workOrderIds = await workOrderService.createWorkOrdersFromPlan(planId, { qty, additional: additional === true });
    res.status(201).json({ 
      message: `${workOrderIds.length} work orders created successfully`,
      workOrderIds 
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deleteWorkOrder = async (req, res) => {
  try {
    await workOrderService.deleteWorkOrder(req.params.id);
    res.json({ success: true, message: 'Work Order deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const deleteAllWorkOrders = async (req, res) => {
  try {
    const result = await workOrderService.deleteAllWorkOrders();
    res.json({ message: 'All Work Orders deleted successfully', ...result });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const getMaterialRequirements = async (req, res) => {
  try {
    const requirements = await workOrderService.getWorkOrderMaterialRequirements(req.params.id);
    res.json(requirements);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const updateMaterialConsumption = async (req, res) => {
  try {
    const userId = req.user.id;
    const result = await workOrderService.updateMaterialConsumption(req.params.id, req.body, userId);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Operations added in Configure Work Order after the work orders were made (not yet in their work order)
const getPendingPlanOperations = async (req, res) => {
  try {
    res.json(await workOrderService.getPendingPlanOperations(req.params.planId));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// Adds those operations as job cards to each item's existing work order (no new work order)
const getPlanJobCards = async (req, res) => {
  try {
    res.json(await workOrderService.getPlanJobCards(req.params.planId));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

const addPlanOperationsToWorkOrders = async (req, res) => {
  try {
    const result = await workOrderService.addPlanOperationsToWorkOrders(req.params.planId);
    res.json({ message: `${result.added} operation${result.added === 1 ? '' : 's'} added to ${result.workOrders.join(', ') || 'the work orders'}`, ...result });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

module.exports = {
  listWorkOrders,
  getWorkOrderById,
  createWorkOrder,
  createWorkOrdersFromPlan,
  getPendingPlanOperations,
  addPlanOperationsToWorkOrders,
  getPlanJobCards,
  updateStatus,
  getNextWoNumber,
  deleteWorkOrder,
  deleteAllWorkOrders,
  getMaterialRequirements,
  updateMaterialConsumption
};
