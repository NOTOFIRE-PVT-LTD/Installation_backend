const { body, param, query } = require('express-validator');
const { LOA_TYPES } = require('../config/constants');

const create = [
  body('tenderName').trim().notEmpty().withMessage('Tender Name is required'),
  body('nitNumber').optional({ nullable: true }).trim(),
  body('nitDate').optional({ checkFalsy: true }).isISO8601(),
  body('items').optional().isArray(),
  body('items.*.itemName').optional().trim().notEmpty(),
  body('items.*.amount').optional().isFloat({ min: 0 }),
  body('items.*.quantity').optional().isFloat({ min: 0 }),
  body('loaNumber').optional().trim(),
  body('loaDate').optional({ checkFalsy: true }).isISO8601(),
  body('loaValue').optional().isFloat({ min: 0 }),
  body('loaWorkCompletion').optional({ checkFalsy: true }).isISO8601(),
  body('loaDivisionName').optional().trim(),
  body('contractorName').optional().trim(),
  body('loaItems').optional().isArray(),
  body('loaItems.*.itemName').optional().trim().notEmpty(),
  body('loaItems.*.amount').optional().isFloat({ min: 0 }),
  body('loaItems.*.loaType').optional().isIn(Object.values(LOA_TYPES)),
];

const update = [
  param('id').isMongoId().withMessage('Invalid tender id'),
  body('tenderName').optional().trim().notEmpty().withMessage('Tender Name is required'),
  body('nitNumber').optional({ nullable: true }).trim(),
  body('nitDate').optional({ checkFalsy: true }).isISO8601(),
  body('items').optional().isArray(),
  body('items.*.itemName').optional().trim().notEmpty(),
  body('items.*.amount').optional().isFloat({ min: 0 }),
  body('items.*.quantity').optional().isFloat({ min: 0 }),
  body('loaNumber').optional().trim(),
  body('loaDate').optional({ checkFalsy: true }).isISO8601(),
  body('loaValue').optional().isFloat({ min: 0 }),
  body('loaWorkCompletion').optional({ checkFalsy: true }).isISO8601(),
  body('loaDivisionName').optional().trim(),
  body('contractorName').optional().trim(),
  body('loaItems').optional().isArray(),
  body('loaItems.*.itemName').optional().trim().notEmpty(),
  body('loaItems.*.amount').optional().isFloat({ min: 0 }),
  body('loaItems.*.loaType').optional().isIn(Object.values(LOA_TYPES)),
];

const idParam = [param('id').isMongoId().withMessage('Invalid tender id')];

const list = [
  query('page').optional().isInt({ min: 1 }),
  query('pageSize').optional().isInt({ min: 1, max: 100 }),
  query('search').optional().trim(),
];

const MAX_SCAN_IMAGES = 12;
const MAX_SINGLE_IMAGE_CHARS = 2_500_000;
const MAX_TOTAL_IMAGE_CHARS = 8_000_000;

function validateParseItemsPayload(value) {
  const text = typeof value?.text === 'string' ? value.text.trim() : '';
  const images = Array.isArray(value?.images) ? value.images : [];
  if (!text && images.length === 0) {
    throw new Error('PDF text or scanned PDF page images are required');
  }
  const totalChars = images.reduce(
    (sum, img) => sum + (typeof img === 'string' ? img.length : 0),
    0
  );
  if (totalChars > MAX_TOTAL_IMAGE_CHARS) {
    throw new Error('Scanned PDF page images are too large to parse at once');
  }
  return true;
}

const parseItems = [
  body('text')
    .optional({ nullable: true })
    .isString()
    .withMessage('PDF text must be a string')
    .isLength({ max: 500000 })
    .withMessage('PDF text is too large'),
  body('images')
    .optional({ nullable: true })
    .isArray({ max: MAX_SCAN_IMAGES })
    .withMessage(`At most ${MAX_SCAN_IMAGES} scanned PDF pages can be parsed at once`),
  body('images.*')
    .isString()
    .withMessage('Each scanned PDF page must be a base64 image string')
    .isLength({ min: 32, max: MAX_SINGLE_IMAGE_CHARS })
    .withMessage('A scanned PDF page image is invalid or too large'),
  body().custom(validateParseItemsPayload),
];

module.exports = { create, update, idParam, list, parseItems };
