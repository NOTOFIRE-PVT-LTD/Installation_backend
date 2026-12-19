const { body, param, query } = require('express-validator');

const numberFields = ['cableUsed', 'asdUsed', 'lhdUsed', 'noOfDevices', 'amountFixWithContractor', 'amountFixWithInstaller', 'amountReceivedFromContractor', 'amountPaidToInstaller', 'balancePayment', 'totalInstallationAmount'];

const dateFields = ['installationStartDate', 'installationEndDate', 'dateOfCommissioning', 'dateOfPayment', 'loaDate', 'dateOfCompletionLOA', 'targetDate'];

const textFields = ['invoiceNoDateSupply', 'installationInvoice', 'loaNo', 'workName', 'reasonForDelay', 'supervisorName'];

function validateOptionalUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return true;
  if (raw.length > 2048) throw new Error('Link is too long');
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('Checklist Storage must be a valid link (e.g. https://drive.google.com/...)');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Checklist Storage link must start with http:// or https://');
  }
  return true;
}

const jsonFields = ['totalUnits', 'loaItems', 'railwayOfficers', 'additionalOfficers', 'notofireContact', 'installerRatings'];

const create = [
  body('projectName').trim().notEmpty().withMessage('Project name is required'),
  body('assignedInstallers').custom((value, { req }) => {
    let raw = value !== undefined && value !== '' ? value : req.body.assignedInstaller;
    if (raw == null || raw === '') throw new Error('Assign at least one installer');
    if (typeof raw === 'string') {
      try {
        raw = JSON.parse(raw);
      } catch {
        raw = raw.includes(',') ? raw.split(',') : [raw];
      }
    }
    if (!Array.isArray(raw)) raw = [raw];
    const ids = raw.map(String).filter((id) => /^[a-f\d]{24}$/i.test(String(id).trim()));
    if (!ids.length) throw new Error('Assign at least one installer');
    req.body.assignedInstallers = JSON.stringify(ids);
    return true;
  }),
  body('assignedInstaller').optional(),
  body('contractor').trim().notEmpty().withMessage('Contractor is required'),
  body('railwayZone').trim().notEmpty().withMessage('Railway zone is required'),
  body('serialType').optional().isIn(['LHS/ASD', 'ALL']).withMessage('Invalid serial type'),
  body('projectType').optional({ checkFalsy: true }).isIn(['Private', 'Contractor', 'NF Project']).withMessage('Invalid project type'),
  body('panelSerialStart').optional().trim(),
  body('panelSerialEnd').optional().trim(),
  body('panelSerialNo').optional().trim(),
  ...textFields.map((field) => body(field).optional().trim()),
  ...numberFields.map((field) => body(field).optional().isFloat({ min: 0 }).withMessage(`${field} must be a positive number`)),
  ...dateFields.map((field) => body(field).optional({ checkFalsy: true }).isISO8601().withMessage(`${field} must be a valid date`)),
  ...jsonFields.map((field) => body(field).optional()),
  body('checklistReceived').optional().isBoolean().toBoolean(),
  body('checklistStorageLink').optional({ nullable: true }).trim().custom(validateOptionalUrl),
  body('bonusPercentOverride').optional({ checkFalsy: true }).isFloat({ min: 0, max: 100 }),
];

const update = [
  param('id').isMongoId().withMessage('Invalid project id'),
  body('projectName').optional().trim().notEmpty(),
  body('assignedInstallers')
    .optional()
    .custom((value, { req }) => {
      if (value === undefined && req.body.assignedInstaller === undefined) return true;
      let raw = value !== undefined ? value : req.body.assignedInstaller;
      if (raw == null || raw === '') throw new Error('Assign at least one installer');
      if (typeof raw === 'string') {
        try {
          raw = JSON.parse(raw);
        } catch {
          raw = raw.includes(',') ? raw.split(',') : [raw];
        }
      }
      if (!Array.isArray(raw)) raw = [raw];
      const ids = raw.map(String).filter((id) => /^[a-f\d]{24}$/i.test(id.trim()));
      if (!ids.length) throw new Error('Assign at least one installer');
      req.body.assignedInstallers = JSON.stringify(ids);
      return true;
    }),
  body('assignedInstaller').optional(),
  body('contractor').optional().trim().notEmpty(),
  body('railwayZone').optional().trim().notEmpty(),
  body('serialType').optional().isIn(['LHS/ASD', 'ALL']).withMessage('Invalid serial type'),
  body('projectType').optional({ checkFalsy: true }).isIn(['Private', 'Contractor', 'NF Project']).withMessage('Invalid project type'),
  body('panelSerialStart').optional().trim(),
  body('panelSerialEnd').optional().trim(),
  body('panelSerialNo').optional().trim().notEmpty(),
  ...textFields.map((field) => body(field).optional().trim()),
  ...numberFields.map((field) => body(field).optional().isFloat({ min: 0 })),
  ...dateFields.map((field) => body(field).optional({ checkFalsy: true }).isISO8601()),
  ...jsonFields.map((field) => body(field).optional()),
  body('checklistReceived').optional().isBoolean().toBoolean(),
  body('checklistStorageLink').optional({ nullable: true }).trim().custom(validateOptionalUrl),
  body('bonusPercentOverride').optional({ checkFalsy: true }).isFloat({ min: 0, max: 100 }),
];

const idParam = [param('id').isMongoId().withMessage('Invalid project id')];

const list = [
  query('page').optional().isInt({ min: 1 }),
  query('pageSize').optional().isInt({ min: 1, max: 100 }),
];

const stationIdParam = [
  param('id').isMongoId().withMessage('Invalid project id'),
  param('stationId').isMongoId().withMessage('Invalid station id'),
];

const createStation = [
  param('id').isMongoId().withMessage('Invalid project id'),
  body('name').trim().notEmpty().withMessage('Station name is required'),
  body('type').optional().trim(),
  body('installationAmount').optional().isFloat({ min: 0 }),
];

const stationTextFields = ['type', 'reasonForDelay', 'remarks'];
const stationNumberFields = ['installationAmount', 'amountClaimed', 'amountCleared'];
const stationDateFields = ['startDate', 'completionDate', 'commissioningDate', 'claimDate'];
const stationJsonFields = ['sse', 'installer', 'supervisor', 'materials', 'claimRequests'];

const updateStation = [
  param('id').isMongoId().withMessage('Invalid project id'),
  param('stationId').isMongoId().withMessage('Invalid station id'),
  body('name').optional().trim().notEmpty(),
  ...stationTextFields.map((field) => body(field).optional().trim()),
  ...stationNumberFields.map((field) => body(field).optional().isFloat({ min: 0 })),
  ...stationDateFields.map((field) => body(field).optional({ checkFalsy: true }).isISO8601()),
  ...stationJsonFields.map((field) => body(field).optional()),
];

const dailyReportIdParam = [
  param('id').isMongoId().withMessage('Invalid project id'),
  param('reportId').isMongoId().withMessage('Invalid daily report id'),
];

const createDailyReport = [
  param('id').isMongoId().withMessage('Invalid project id'),
  body('comment').optional().trim(),
  body('issue').optional().trim(),
];

const stationDailyReportIdParam = [
  param('id').isMongoId().withMessage('Invalid project id'),
  param('stationId').isMongoId().withMessage('Invalid station id'),
  param('reportId').isMongoId().withMessage('Invalid daily report id'),
];

const createStationDailyReport = [
  param('id').isMongoId().withMessage('Invalid project id'),
  param('stationId').isMongoId().withMessage('Invalid station id'),
  body('comment').optional().trim(),
  body('issue').optional().trim(),
];

module.exports = {
  create,
  update,
  idParam,
  list,
  stationIdParam,
  createStation,
  updateStation,
  dailyReportIdParam,
  createDailyReport,
  stationDailyReportIdParam,
  createStationDailyReport,
};
