const express = require('express');
const router = express.Router();
const adminMasterService = require('../services/adminMasterService');
const { authorize } = require('../middleware/authMiddleware');
const upload = require('../middleware/upload');

// Admin Master: Admin-department user management (same permission the Admin department already carries)
const guard = authorize(['USER_MANAGE']);

const signaturePath = (req) =>
  req.files && req.files.authorizedSignature && req.files.authorizedSignature[0]
    ? `uploads/${req.files.authorizedSignature[0].filename}`
    : null;

const fail = (res, error, code = 400) => res.status(code).json({ error: error.message || String(error) });

// Approvers to choose from on the Quotation / PO approval screens (needs the approve permission, not user management)
router.get('/approvers', authorize(['QUOTATION_APPROVE', 'PO_APPROVE', 'USER_MANAGE']), async (req, res) => {
  try { res.json(await adminMasterService.getApprovers(req.user && req.user.id)); } catch (e) { fail(res, e, 500); }
});

router.get('/', guard, async (req, res) => {
  try { res.json(await adminMasterService.getAdmins()); } catch (e) { fail(res, e, 500); }
});

router.get('/login-options', guard, async (req, res) => {
  try { res.json(await adminMasterService.getLoginOptions()); } catch (e) { fail(res, e, 500); }
});

router.get('/:id', guard, async (req, res) => {
  try { res.json(await adminMasterService.getAdminById(req.params.id)); } catch (e) { fail(res, e, 404); }
});

router.post('/', guard, upload.fields([{ name: 'authorizedSignature', maxCount: 1 }]), async (req, res) => {
  try {
    const admin = await adminMasterService.createAdmin({ ...req.body, authorizedSignature: signaturePath(req) });
    res.status(201).json(admin);
  } catch (e) { fail(res, e); }
});

router.put('/:id', guard, upload.fields([{ name: 'authorizedSignature', maxCount: 1 }]), async (req, res) => {
  try {
    const admin = await adminMasterService.updateAdmin(req.params.id, {
      ...req.body,
      authorizedSignature: signaturePath(req),
      removeSignature: req.body.removeSignature === 'true'
    });
    res.json(admin);
  } catch (e) { fail(res, e); }
});

router.patch('/:id/status', guard, async (req, res) => {
  try { res.json(await adminMasterService.setStatus(req.params.id, req.body.status)); } catch (e) { fail(res, e); }
});

router.post('/:id/create-login', guard, async (req, res) => {
  try { res.status(201).json(await adminMasterService.createLogin(req.params.id, req.body)); } catch (e) { fail(res, e); }
});

router.delete('/:id', guard, async (req, res) => {
  try { res.json(await adminMasterService.deleteAdmin(req.params.id)); } catch (e) { fail(res, e); }
});

module.exports = router;
