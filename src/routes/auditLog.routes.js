const express = require('express');
const auditLogController = require('../controllers/auditLog.controller');
const authenticate = require('../middlewares/authenticate.middleware');
const { requireRole } = require('../middlewares/authorize.middleware');
const { requireAnyPermission } = require('../middlewares/permission.middleware');
const { ROLES } = require('../config/constants');

const router = express.Router();

// Complaint admins need audit trail (user create / ticket assign) without full auditLogs flag
router.use(authenticate, requireRole(ROLES.ADMIN), requireAnyPermission('auditLogs', 'complaints'));

router.get('/', auditLogController.list);
router.get('/stats', auditLogController.getStats);
router.get('/modules', auditLogController.getModules);
router.get('/:id', auditLogController.getById);

module.exports = router;
