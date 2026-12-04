const userRepository = require('../repositories/user.repository');
const permissionRepository = require('../repositories/permission.repository');
const refreshTokenRepository = require('../repositories/refreshToken.repository');
const permissionService = require('./permission.service');
const authService = require('./auth.service');
const emailService = require('./email.service');
const uploadService = require('./upload.service');
const tokenService = require('./token.service');
const ApiError = require('../utils/ApiError');
const { buildPagination, buildSort, buildPaginatedResult } = require('../utils/pagination');
const { rejectIfPasswordReused } = require('../utils/passwordReuse');
const { ROLES, USER_STATUS, ADMIN_TYPES, JOB_ROLES, GENDER, PERMISSION_KEYS } = require('../config/constants');
const {
  isSuperAdmin,
  isLockedSuperAdmin,
  isPlatformOwner,
  canSetPassword,
  actorHasApp,
  defaultUserPermissions,
  adminTypeForApp,
  permissionsForApp,
  resolveAdminTypeAfterPermissionUpdate,
} = require('../utils/roles');

const { buildUserFilter } = require('./userFilter.service');
const { canImpersonateUsers } = require('../utils/portalAccess');
const { stageEmailChange, syncPnlUserProfile } = require('./userEmailChange.service');
const ALLOWED_SORT_FIELDS = ['name', 'email', 'role', 'status', 'createdAt'];

async function list(query, actor) {
  const { page, pageSize, skip } = buildPagination(query);
  const sort = buildSort(query, ALLOWED_SORT_FIELDS);

  const filter = await buildUserFilter(query, actor);

  const { items, total } = await userRepository.paginate({
    filter,
    sort,
    skip,
    limit: pageSize,
    populate: 'permissions',
  });

  return buildPaginatedResult({
    items: items.map((u) => u.toSafeObject()),
    total,
    page,
    pageSize,
  });
}

async function getById(id) {
  const user = await userRepository.findByIdWithPermissions(id);
  if (!user) throw new ApiError(404, 'User not found');
  return user.toSafeObject();
}

function normalizeAppAccess(raw) {
  const value = Array.isArray(raw) ? raw[raw.length - 1] : raw;
  return String(value || '').trim();
}

async function create(data, file, actor) {
  const actorId = actor?._id || actor;
  const actorDoc = actor?.role ? actor : await userRepository.findByIdWithPermissions(actorId);
  const accountLevel = data.accountLevel || (data.role === ROLES.USER ? 'USER' : 'ADMIN');
  const appAccess = normalizeAppAccess(data.appAccess)
    || (data.adminType === ADMIN_TYPES.SUPER_ADMIN ? 'ALL' : '');
  const wantsGlobalSuper = accountLevel === 'SUPER_ADMIN' && (appAccess === 'ALL' || data.adminType === ADMIN_TYPES.SUPER_ADMIN);

  let role = data.role;
  let adminType = data.adminType;
  let appSuperAdmin = false;
  let permissionMap = null;
  let grantAll = false;

  if (accountLevel === 'USER' || role === ROLES.USER) {
    role = ROLES.USER;
    adminType = undefined;
    appSuperAdmin = false;
    permissionMap = defaultUserPermissions(data.jobRole, appAccess);
  } else {
    role = ROLES.ADMIN;
    if (actorDoc?.role !== ROLES.ADMIN) {
      throw new ApiError(403, 'Only an Admin can create Admin accounts');
    }
    const actorIsGlobalSuper = isSuperAdmin(actorDoc);
    const actorIsAppSuper = Boolean(actorDoc?.appSuperAdmin);

    if (wantsGlobalSuper) {
      if (!isPlatformOwner(actorDoc)) {
        throw new ApiError(403, 'Only Gaurav Jain can create a Super Admin with access to all apps');
      }
      adminType = ADMIN_TYPES.SUPER_ADMIN;
      appSuperAdmin = false;
      grantAll = true;
      permissionMap = permissionsForApp('ALL', true);
    } else {
      const scopedApp = appAccess && appAccess !== 'ALL' ? appAccess : null;
      if (!scopedApp) {
        throw new ApiError(400, 'Select an app for this Admin or Super Admin');
      }
      if (!actorHasApp(actorDoc, scopedApp)) {
        throw new ApiError(403, 'You can only create admins for apps you have access to');
      }
      adminType = adminTypeForApp(scopedApp);
      if (actorIsAppSuper && actorDoc.adminType !== adminType) {
        throw new ApiError(403, 'You can only create users for your own app');
      }
      if (accountLevel === 'SUPER_ADMIN' && !actorIsGlobalSuper) {
        throw new ApiError(403, 'Only an all-apps Super Admin can create an app Super Admin');
      }
      appSuperAdmin = accountLevel === 'SUPER_ADMIN';
      permissionMap = permissionsForApp(scopedApp);
    }
  }

  const existing = await userRepository.findOne({ email: data.email.toLowerCase() });
  if (existing) throw new ApiError(409, 'A user with this email already exists');

  const mobileDigits = String(data.mobileNumber || '').replace(/\D/g, '').slice(-10);
  if (mobileDigits) {
    const phoneTaken = await userRepository.findOne({ mobileNumber: mobileDigits });
    if (phoneTaken) {
      throw new ApiError(409, 'A user with this mobile number already exists');
    }
  }

  let profileImage = { url: null, publicId: null };
  if (file) {
    profileImage = await uploadService.uploadImageBuffer(file.buffer);
  }

  const userPayload = {
    name: data.name,
    email: data.email,
    password: data.password,
    mobileNumber: mobileDigits || data.mobileNumber || '',
    role,
    adminType: role === ROLES.ADMIN ? adminType : undefined,
    appSuperAdmin,
    jobRole: data.jobRole || (role === ROLES.USER ? JOB_ROLES.INSTALLER : undefined),
    gender: Object.values(GENDER).includes(data.gender) ? data.gender : GENDER.MALE,
    profileImage,
    createdBy: actorId,
    updatedBy: actorId,
  };
  let user;
  try {
    user = await userRepository.create(userPayload);
  } catch (err) {
    if (err?.code === 11000 && String(err?.message || '').includes('legacySupabaseId')) {
      await userRepository.model.collection.updateMany(
        { legacySupabaseId: null },
        { $unset: { legacySupabaseId: '' } }
      );
      try {
        await userRepository.model.collection.dropIndex('legacySupabaseId_1');
      } catch {
        // ignore if already dropped
      }
      await userRepository.model.syncIndexes();
      user = await userRepository.create(userPayload);
    } else {
      throw err;
    }
  }

  const permission = await permissionService.createDefaultPermissions(user._id, {
    actorId,
    grantAll,
  });
  user.permissions = permission._id;
  let parsed = data.permissions;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { parsed = {}; }
  }
  if (!parsed || typeof parsed !== 'object') parsed = {};
  const merged = { ...(permissionMap || {}), ...parsed };
  if (Object.keys(merged).length) {
    await permissionService.updatePermissions(user._id, merged, actorId);
  }
  await user.save();

  await emailService.sendWelcomeEmail(user, data.password);

  return getById(user._id);
}

async function update(id, data, file, actor) {
  const actorId = actor?._id || actor;
  const user = await userRepository.findById(id);
  if (!user) throw new ApiError(404, 'User not found');
  if (isLockedSuperAdmin(user) && data.adminType && data.adminType !== ADMIN_TYPES.SUPER_ADMIN) {
    throw new ApiError(403, 'Super Admin role cannot be changed');
  }

  const updates = { updatedBy: actorId };
  const emailChange = await stageEmailChange({ user, id, data, actor, updates });
  ['name', 'adminType', 'jobRole', 'gender'].forEach((field) => {
    if (data[field] !== undefined) updates[field] = data[field];
  });
  if (data.mobileNumber !== undefined) {
    const digits = String(data.mobileNumber || '').replace(/\D/g, '').slice(-10);
    if (digits) {
      const taken = await userRepository.findOne({
        mobileNumber: digits,
        _id: { $ne: id },
      });
      if (taken) throw new ApiError(409, 'A user with this mobile number already exists');
      updates.mobileNumber = digits;
    } else {
      updates.mobileNumber = '';
    }
  }

  if (data.role && data.role !== user.role) {
    updates.role = data.role;
    if (data.role === ROLES.ADMIN && !user.permissions) {
      const permission = await permissionService.createDefaultPermissions(user._id, { actorId });
      updates.permissions = permission._id;
    }
  }

  if (data.permissions) {
    let parsed = data.permissions;
    if (typeof parsed === 'string') {
      try { parsed = JSON.parse(parsed); } catch { parsed = {}; }
    }
    if (!user.permissions) {
      const permission = await permissionService.createDefaultPermissions(user._id, { actorId });
      updates.permissions = permission._id;
    }
    await permissionService.updatePermissions(user._id, parsed, actorId);
  }

  if (file) {
    if (user.profileImage?.publicId) {
      await uploadService.deleteAsset(user.profileImage.publicId, 'image');
    }
    updates.profileImage = await uploadService.uploadImageBuffer(file.buffer);
  } else if (data.removeProfileImage === 'true' || data.removeProfileImage === true) {
    if (user.profileImage?.publicId) {
      await uploadService.deleteAsset(user.profileImage.publicId, 'image');
    }
    updates.profileImage = { url: null, publicId: null };
  }

  await userRepository.updateById(id, updates);
  if (emailChange || updates.mobileNumber !== undefined || updates.name !== undefined) {
    await syncPnlUserProfile(user, updates, emailChange);
  }
  return getById(id);
}

async function remove(id, actor = null) {
  if (actor && String(actor._id) === String(id)) {
    throw new ApiError(400, 'You cannot delete your own account');
  }
  const user = await userRepository.findById(id);
  if (!user) throw new ApiError(404, 'User not found');
  if (isLockedSuperAdmin(user)) {
    throw new ApiError(403, 'Super Admin accounts cannot be deleted');
  }
  if (user.appSuperAdmin && actor && !isSuperAdmin(actor) && !isPlatformOwner(actor)) {
    throw new ApiError(403, 'App Super Admin accounts cannot be deleted');
  }

  if (user.profileImage?.publicId) {
    await uploadService.deleteAsset(user.profileImage.publicId, 'image');
  }
  if (user.permissions) {
    await permissionRepository.deleteById(user.permissions);
  }
  await refreshTokenRepository.revokeAllForUser(user._id);
  await userRepository.deleteById(id);
  return { _id: user._id, name: user.name, email: user.email };
}

async function updateStatus(id, status, actorId) {
  const user = await userRepository.updateById(id, { status, updatedBy: actorId });
  if (!user) throw new ApiError(404, 'User not found');
  if (status === 'inactive') {
    await refreshTokenRepository.revokeAllForUser(id);
  }
  return getById(id);
}

async function triggerPasswordReset(id, actor) {
  const user = await userRepository.findById(id);
  if (!user) throw new ApiError(404, 'User not found');
  if (!canSetPassword(actor, user)) {
    throw new ApiError(403, 'You can only change your own Super Admin password');
  }
  await authService.forgotPassword(user.email);
}

async function setPassword(id, newPassword, actor) {
  const user = await userRepository.findByIdWithPassword(id);
  if (!user) throw new ApiError(404, 'User not found');
  if (!canSetPassword(actor, user)) {
    throw new ApiError(403, 'You can only change your own Super Admin password');
  }

  await rejectIfPasswordReused(user, newPassword);

  // Use the model's password setter so the pre-save hook hashes it.
  // validateModifiedOnly: Gaurav's row has an empty mobile and full validation would fail.
  user.password = newPassword;
  await user.save({ validateModifiedOnly: true });

  // Revoke all active sessions so they must re-login with the new password
  await refreshTokenRepository.revokeAllForUser(user._id);

  await emailService.sendPasswordChangedEmail(user);
}

async function updatePermissions(id, updates, actorId) {
  const user = await userRepository.findById(id);
  if (!user) throw new ApiError(404, 'User not found');
  if (isLockedSuperAdmin(user)) {
    throw new ApiError(403, 'Super Admin already has access to every app');
  }

  const keys = user.role === ROLES.ADMIN ? undefined : permissionService.INSTALLER_PERMISSION_KEYS;
  const permission = await permissionService.updatePermissions(id, updates, actorId, keys);

  const userUpdates = {};
  if (!user.permissions && permission?._id) userUpdates.permissions = permission._id;
  const nextAdminType = resolveAdminTypeAfterPermissionUpdate(user, permission);
  if (nextAdminType && nextAdminType !== user.adminType) userUpdates.adminType = nextAdminType;
  if (Object.keys(userUpdates).length) {
    await userRepository.updateById(id, userUpdates);
  }

  return getById(id);
}

async function impersonate(id, actor) {
  if (
    !canImpersonateUsers(actor?.email, {
      adminType: actor?.adminType,
      portalSource: actor?.portalSource,
    })
  ) {
    throw new ApiError(403, 'Only dual-app super admins can log in as another user');
  }

  const user = await userRepository.findByIdWithPermissions(id);
  if (!user) throw new ApiError(404, 'User not found');
  if (user.status === USER_STATUS.INACTIVE) {
    throw new ApiError(400, 'Cannot log in as a deactivated user');
  }

  const accessToken = tokenService.signAccessToken(user);

  return {
    user: user.toSafeObject(),
    permissions: permissionService.serializePermissions(user),
    accessToken,
  };
}

async function updateOwnProfile(userId, data, file) {
  const user = await userRepository.findById(userId);
  if (!user) throw new ApiError(404, 'User not found');

  const updates = {};
  if (data.name !== undefined) updates.name = data.name;

  // Allow add / change / clear phone for WhatsApp login (all users).
  if (data.mobileNumber !== undefined) {
    const digits = String(data.mobileNumber || '').replace(/\D/g, '').slice(-10);
    if (digits) {
      const taken = await userRepository.findOne({
        mobileNumber: digits,
        _id: { $ne: userId },
      });
      if (taken) throw new ApiError(400, 'This mobile number is already linked to another account');
      updates.mobileNumber = digits;
    } else {
      updates.mobileNumber = '';
    }
  }

  if (file) {
    if (user.profileImage?.publicId) {
      await uploadService.deleteAsset(user.profileImage.publicId, 'image');
    }
    updates.profileImage = await uploadService.uploadImageBuffer(file.buffer);
  } else if (data.removeProfileImage === 'true' || data.removeProfileImage === true) {
    if (user.profileImage?.publicId) {
      await uploadService.deleteAsset(user.profileImage.publicId, 'image');
    }
    updates.profileImage = { url: null, publicId: null };
  }

  await userRepository.updateById(userId, updates);
  return getById(userId);
}

async function listForDropdown() {
  return userRepository.find(
    { status: USER_STATUS.ACTIVE, role: ROLES.USER, jobRole: JOB_ROLES.SALESPERSON },
    { select: 'name email mobileNumber jobRole', sort: { name: 1 } }
  );
}

module.exports = {
  list,
  getById,
  create,
  update,
  remove,
  updateStatus,
  triggerPasswordReset,
  setPassword,
  updatePermissions,
  updateOwnProfile,
  impersonate,
  listForDropdown,
};
