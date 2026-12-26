const express = require('express');
const router = express.Router();
const service = require('../services/productionSchedulingService');
const { authenticate, authorize } = require('../middleware/authMiddleware');

router.use(authenticate);

const handle = (fn) => async (req, res) => {
  try {
    res.json(await fn(req));
  } catch (error) {
    res.status(error.status || 500).json({ message: error.message });
  }
};

const view = authorize(['PROD_VIEW']);
const manage = authorize(['PROD_MANAGE']);

router.get('/', view, handle(() => service.getBoard()));
router.get('/work-orders', view, handle((req) => service.listWorkOrders(req.query.search)));
router.get('/work-orders/:id/setups', view, handle((req) => service.getWorkOrderSetups(req.params.id)));
router.get('/plans/:id/jobs', view, handle((req) => service.getPlanScheduledJobs(req.params.id)));

router.post('/jobs/reset-queue', manage, handle((req) => service.resetQueue(req.body && req.body.machineId, req.user && req.user.id)));
router.post('/jobs', manage, handle((req) => service.createJob(req.body, req.user && req.user.id)));
router.put('/jobs/:id', manage, handle((req) => service.updateJob(req.params.id, req.body, req.user && req.user.id)));
router.post('/jobs/:id/shift-log', manage, handle((req) => service.addShiftLog(req.params.id, req.body, req.user && req.user.id)));
router.delete('/jobs/:id/shift-log/:logId', manage, handle((req) => service.deleteShiftLog(req.params.id, req.params.logId, req.user && req.user.id)));
router.post('/jobs/:id/clear-actual', manage, handle((req) => service.clearActual(req.params.id, req.user && req.user.id)));
router.put('/jobs/:id/shift-operator', manage, handle((req) => service.setJobShiftOperator(req.params.id, req.body)));
router.post('/jobs/:id/move', manage, handle((req) => service.moveJob(req.params.id, req.body.direction)));
router.delete('/jobs/:id', manage, handle((req) => service.deleteJob(req.params.id, req.user && req.user.id)));

router.post('/downtime-reasons', manage, handle((req) => service.addDowntimeReason(req.body && req.body.reason)));
router.post('/downtime', manage, handle((req) => service.createDowntime(req.body, req.user && req.user.id)));
router.delete('/downtime/:id', manage, handle((req) => service.deleteDowntime(req.params.id)));

router.put('/shifts/:id', manage, handle((req) => service.updateShift(req.params.id, req.body)));
router.put('/shifts/:id/operators', manage, handle((req) => service.setShiftOperator(req.params.id, req.body)));

module.exports = router;
