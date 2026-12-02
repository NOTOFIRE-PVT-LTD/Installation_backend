const { body, param, query } = require('express-validator');
const { ROLES, USER_STATUS, PERMISSION_KEYS, ADMIN_TYPES, JOB_ROLES } = require('../config/constants');

const indiaMobile10 = body('mobileNumber')
  .optional({ nullable: true })
  .customSanitizer((v) => {
    if (v === undefined || v === null) return v;
    const raw = String(v).trim();
    if (!raw) return '';
    return raw.replace(/\D/g, '').slice(-10);
  })
  .custom((v) => {
    if (v === undefined || v === null || v === '') return true;
    if (!/^\d{10}$/.test(String(v))) {
      throw new Error('Enter a valid 10-digit mobile number');
    }
    return true;
  });

const create = [
  body('name').trim().notEmpty().withMessage('Name is required'),
  body('email').isEmail().withMessage('Valid email is required').normalizeEmail(),
  body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
  body('mobileNumber').trim().notEmpty().withMessage('Mobile number is required'),
  indiaMobile10,
  body('role').isIn(Object.values(ROLES)).withMessage('Invalid role'),
  body('adminType').optional({ checkFalsy: true }).isIn(Object.values(ADMIN_TYPES)),
  body('jobRole').optional().isIn(Object.values(JOB_ROLES)),
  body('appAccess').optional().isString(),
  body('accountLevel').optional().isIn(['USER', 'ADMIN', 'SUPER_ADMIN']),
  body('permissions').optional(),
];

const update = [
  param('id').isMongoId().withMessage('Invalid user id'),
  body('name').optional().trim().notEmpty().withMessage('Name cannot be empty'),
  body('mobileNumber').optional().trim().notEmpty().withMessage('Mobile number cannot be empty'),
  indiaMobile10,
  body('role').optional().isIn(Object.values(ROLES)).withMessage('Invalid role'),
  body('adminType').optional({ checkFalsy: true }).isIn(Object.values(ADMIN_TYPES)),
  body('jobRole').optional().isIn(Object.values(JOB_ROLES)),
  body('permissions').optional(),
];

const idParam = [param('id').isMongoId().withMessage('Invalid user id')];

const updateStatus = [
  param('id').isMongoId().withMessage('Invalid user id'),
  body('status').isIn(Object.values(USER_STATUS)).withMessage('Invalid status'),
];

const updatePermissions = [
  param('id').isMongoId().withMessage('Invalid user id'),
  ...PERMISSION_KEYS.map((key) => body(key).optional().isBoolean().withMessage(`${key} must be boolean`)),
];

const list = [
  query('page').optional().isInt({ min: 1 }),
  query('pageSize').optional().isInt({ min: 1, max: 100 }),
  query('apps').optional().isString(),
];

const updateProfile = [
  body('name').optional().trim().notEmpty().withMessage('Name cannot be empty'),
  // Empty string clears WhatsApp login number; 10 digits when set.
  body('mobileNumber')
    .optional()
    .customSanitizer((v) => {
      if (v === undefined || v === null) return v;
      const raw = String(v).trim();
      if (!raw) return '';
      return raw.replace(/\D/g, '').slice(-10);
    })
    .custom((v) => {
      if (v === undefined || v === '') return true;
      if (!/^\d{10}$/.test(String(v))) {
        throw new Error('Enter a valid 10-digit mobile number');
      }
      return true;
    }),
];

const setPassword = [
  param('id').isMongoId().withMessage('Invalid user id'),
  body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
];

module.exports = { create, update, idParam, updateStatus, updatePermissions, list, updateProfile, setPassword };
