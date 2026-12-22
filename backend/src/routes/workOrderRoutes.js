const express = require('express');
const router = express.Router();
const workOrderController = require('../controllers/workOrderController');
const { authenticate, authorize } = require('../middleware/authMiddleware');

router.use(authenticate);

router.get('/', authorize(['PROD_VIEW']), workOrderController.listWorkOrders);
router.post('/', authorize(['PROD_MANAGE']), workOrderController.createWorkOrder);
router.post('/create-from-plan/:planId', authorize(['PROD_MANAGE']), workOrderController.createWorkOrdersFromPlan);
router.get('/plan-operations/:planId/pending', authorize(['PROD_VIEW']), workOrderController.getPendingPlanOperations);
router.post('/plan-operations/:planId/add', authorize(['PROD_MANAGE']), workOrderController.addPlanOperationsToWorkOrders);
router.get('/plan-operations/:planId/job-cards', authorize(['PROD_VIEW']), workOrderController.getPlanJobCards);
router.get('/next-number', authorize(['PROD_VIEW']), workOrderController.getNextWoNumber);
router.get('/:id', authorize(['PROD_VIEW']), workOrderController.getWorkOrderById);
router.get('/:id/material-requirements', authorize(['PROD_VIEW']), workOrderController.getMaterialRequirements);
router.post('/:id/material-consumption', authorize(['PROD_MANAGE']), workOrderController.updateMaterialConsumption);
router.patch('/:id/status', authorize(['PROD_MANAGE']), workOrderController.updateStatus);
router.delete('/delete-all', authorize(['PROD_MANAGE']), workOrderController.deleteAllWorkOrders);
router.delete('/:id', authorize(['PROD_MANAGE']), workOrderController.deleteWorkOrder);

module.exports = router;
