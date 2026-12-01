const userRepository = require('../repositories/user.repository');
const ApiError = require('../utils/ApiError');
const { canSetPassword } = require('../utils/roles');
const { ROLES } = require('../config/constants');

/** Same people who can Set Password (platform owners + admins for non-protected users). */
async function stageEmailChange({ user, id, data, actor, updates }) {
  if (data.email === undefined) return null;
  if (actor?.role !== ROLES.ADMIN || !canSetPassword(actor, user)) {
    throw new ApiError(403, 'You do not have permission to change this user email');
  }
  const nextEmail = String(data.email || '').toLowerCase().trim();
  if (!nextEmail) throw new ApiError(400, 'Email is required');
  const previousEmail = String(user.email || '').toLowerCase().trim();
  if (nextEmail === previousEmail) return null;

  const taken = await userRepository.findOne({ email: nextEmail, _id: { $ne: id } });
  if (taken) throw new ApiError(409, 'A user with this email already exists');

  updates.email = nextEmail;
  return { previousEmail, nextEmail };
}

/** Keep P&L User row in sync after Workspace profile / email edits. */
async function syncPnlUserProfile(user, updates, emailChange) {
  try {
    const { getPool } = require('../utils/pnlPasswordFallback');
    const db = getPool();
    if (!db) return;

    const matchEmail = emailChange?.previousEmail || String(user.email || '').toLowerCase().trim();
    if (!matchEmail) return;

    const cleanPhone = updates.mobileNumber
      ? String(updates.mobileNumber).replace(/\D/g, '').slice(-10)
      : '';
    const nextEmail = emailChange?.nextEmail || null;
    const nextName = updates.name || '';

    if (nextEmail) {
      await db.query(
        `UPDATE "User"
         SET email = $1,
             phone = COALESCE(NULLIF($2, ''), phone),
             name = COALESCE(NULLIF($3, ''), name),
             "updatedAt" = NOW()
         WHERE lower(email) = $4`,
        [nextEmail, cleanPhone, nextName, matchEmail]
      );
      return;
    }

    if (updates.mobileNumber !== undefined || updates.name !== undefined) {
      await db.query(
        `UPDATE "User"
         SET phone = COALESCE(NULLIF($1, ''), phone),
             name = COALESCE(NULLIF($2, ''), name),
             "updatedAt" = NOW()
         WHERE lower(email) = $3`,
        [cleanPhone, nextName, matchEmail]
      );
    }
  } catch (syncErr) {
    console.warn('[user.service] pnl sync error:', syncErr.message);
  }
}

module.exports = { stageEmailChange, syncPnlUserProfile };
