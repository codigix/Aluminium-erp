const express = require('express');
const router = express.Router();
const subcontractorService = require('../services/subcontractorService');
const { authenticate, authorize } = require('../middleware/authMiddleware');

const send = (res, error) => res.status(error.statusCode || 500).json({ message: error.message });

router.get('/', authenticate, authorize(['PROD_VIEW']), async (req, res) => {
  try {
    res.json(await subcontractorService.getAll({ activeOnly: req.query.active === '1' }));
  } catch (error) { send(res, error); }
});

router.get('/next-code', authenticate, authorize(['PROD_VIEW']), async (req, res) => {
  try {
    res.json({ nextCode: await subcontractorService.nextCode() });
  } catch (error) { send(res, error); }
});

router.post('/', authenticate, authorize(['PROD_MANAGE']), async (req, res) => {
  try {
    res.status(201).json(await subcontractorService.create(req.body));
  } catch (error) { send(res, error); }
});

router.put('/:id', authenticate, authorize(['PROD_MANAGE']), async (req, res) => {
  try {
    res.json(await subcontractorService.update(req.params.id, req.body));
  } catch (error) { send(res, error); }
});

// vendor used for this subcontractor's outward challan (made once and linked when missing)
router.post('/:id/challan-vendor', authenticate, authorize(['PROD_MANAGE']), async (req, res) => {
  try {
    res.json(await subcontractorService.ensureChallanVendor(req.params.id));
  } catch (error) { send(res, error); }
});

router.delete('/:id', authenticate, authorize(['PROD_MANAGE']), async (req, res) => {
  try {
    res.json(await subcontractorService.remove(req.params.id));
  } catch (error) { send(res, error); }
});

module.exports = router;
