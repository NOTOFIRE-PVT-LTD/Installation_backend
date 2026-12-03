const { ROLES, ADMIN_TYPES, JOB_ROLES, PERMISSION_KEYS } = require('../config/constants');

const PLATFORM_OWNER_EMAILS = [
  'gauravjain@gmail.com',
  'mansi@gmail.com',
  'ridh.jain.rj@gmail.com',
  'gauravjain@atlantatelecables.com',
];

// One app = one permission set. Do not cross-grant installation dashboard into
// complaints/attendance admins — that mixed apps in the sidebar and landing path.
// `users` on every manage-able app so app admins get /{app}/users + users API.
const APP_PERMISSION_SETS = {
  complaints: ['complaints', 'users', 'auditLogs'],
  attendance: [
    'attendance',
    'salespersonTracking',
    'customers',
    'contractorAttendance',
    'users',
  ],
  contractorAttendance: ['contractorAttendance', 'users'],
  projects: ['projects', 'reports', 'cadDrawing', 'claimApprovals', 'dashboard', 'users'],
  tenders: ['tenders', 'tenderWhatsappAlerts', 'dashboard', 'users'],
  billing: ['billing', 'quotations', 'proformaInvoices', 'deliveryChallans', 'users'],
  financialDocuments: ['financialDocuments', 'users'],
  inspections: ['inspections', 'users'],
  accounts: ['accounts', 'bgWhatsappAlerts', 'users'],
  atlantaPayments: ['atlantaPayments', 'users'],
  shipping: ['shipping', 'users'],
  importControl: ['importControl', 'users'],
  payflow: ['payflow', 'payflowUser', 'users'],
  payflowUser: ['payflowUser', 'users'],
  salesTravelRequests: ['salesTravelRequests', 'users'],
};

function isPlatformOwner(user) {
  return PLATFORM_OWNER_EMAILS.includes(String(user?.email || '').toLowerCase());
}

function adminTypeForApp(appAccess) {
  if (appAccess === 'complaints') return ADMIN_TYPES.COMPLAINT_COORDINATOR;
  if (appAccess === 'attendance') return ADMIN_TYPES.SALES_COORDINATOR;
  if (appAccess === 'tenders') return ADMIN_TYPES.TENDER_COORDINATOR;
  return ADMIN_TYPES.GENERAL_ADMIN;
}

function permissionsForApp(appAccess, grantAll = false) {
  if (grantAll || appAccess === 'ALL') {
    return PERMISSION_KEYS.reduce((acc, key) => ({ ...acc, [key]: true }), {});
  }
  const allowed = new Set(APP_PERMISSION_SETS[appAccess] || []);
  return PERMISSION_KEYS.reduce((acc, key) => {
    acc[key] = allowed.has(key);
    return acc;
  }, {});
}

function isSuperAdmin(user) {
  if (user?.role !== ROLES.ADMIN) return false;
  // Only the explicit SUPER_ADMIN type — never infer from loose permission flags
  // (that let ordinary app admins inherit all-apps access).
  return user.adminType === ADMIN_TYPES.SUPER_ADMIN;
}

function isSalesperson(user) {
  return user?.role === ROLES.USER && user.jobRole === JOB_ROLES.SALESPERSON;
}

function isLockedSuperAdmin(user) {
  return user?.adminType === ADMIN_TYPES.SUPER_ADMIN;
}

function isPasswordProtectedAdmin(user) {
  return user?.adminType === ADMIN_TYPES.SUPER_ADMIN || Boolean(user?.appSuperAdmin);
}

function canSetPassword(actor, target) {
  if (!actor || !target) return false;
  if (String(actor._id) === String(target._id)) return true;
  if (isPlatformOwner(actor)) return true;
  if (isPasswordProtectedAdmin(target)) return false;
  return true;
}

function permissionFlags(user) {
  return user?.permissions?._doc || user?.permissions || {};
}

function actorHasApp(user, appAccess) {
  if (!user || !appAccess) return false;
  if (isPlatformOwner(user) || isSuperAdmin(user)) return true;
  if (user.role !== ROLES.ADMIN) return false;
  const perm = permissionFlags(user);
  if (perm[appAccess] === true) return true;
  if (appAccess === 'attendance' && perm.salespersonTracking === true) return true;
  return false;
}

function defaultAdminPermissions(adminType) {
  if (adminType === ADMIN_TYPES.SALES_COORDINATOR) {
    return permissionsForApp('attendance');
  }
  if (adminType === ADMIN_TYPES.TENDER_COORDINATOR) {
    return permissionsForApp('tenders');
  }
  if (adminType === ADMIN_TYPES.COMPLAINT_COORDINATOR) {
    return permissionsForApp('complaints');
  }
  return {};
}

function adminAppCeiling(user) {
  if (!user || user.role !== ROLES.ADMIN || isSuperAdmin(user)) return null;
  if (
    user.adminType === ADMIN_TYPES.SALES_COORDINATOR ||
    user.adminType === ADMIN_TYPES.TENDER_COORDINATOR ||
    user.adminType === ADMIN_TYPES.COMPLAINT_COORDINATOR
  ) {
    return defaultAdminPermissions(user.adminType);
  }
  return null;
}

/** User-flow (own-only) is not an app admin — no Users management. */
function isOwnOnlyAppAccess(stored, appKey) {
  if (appKey === 'salesTravelRequests') return Boolean(stored.salesTravelRequestsOwnOnly);
  if (appKey === 'atlantaPayments') return Boolean(stored.atlantaPaymentsOwnOnly);
  if (appKey === 'quotations') return Boolean(stored.quotationsOwnOnly);
  return false;
}

/** App admins get Users when their app set includes `users` (existing + new accounts). */
function appAdminGetsUsers(user) {
  const stored = permissionFlags(user);
  const ceiling = adminAppCeiling(user);
  return Object.entries(APP_PERMISSION_SETS).some(([appKey, keys]) => {
    if (!keys.includes('users')) return false;
    const hasApp =
      stored[appKey] === true ||
      (appKey === 'attendance' && stored.salespersonTracking === true);
    if (!hasApp) return false;
    if (isOwnOnlyAppAccess(stored, appKey)) return false;
    if (!ceiling) return true;
    if (ceiling[appKey] === true) return true;
    if (appKey === 'attendance' && ceiling.salespersonTracking === true) return true;
    return ceiling.users === true;
  });
}

/** Opt-in RBAC + coordinator app ceiling (blocks leftover cross-app Mongo flags). */
function adminHasPermission(user, key) {
  if (!user || user.role !== ROLES.ADMIN) return false;
  if (isSuperAdmin(user)) return true;

  const stored = permissionFlags(user);
  const ceiling = adminAppCeiling(user);

  if (key === 'users' && appAdminGetsUsers(user)) return true;

  if ((key === 'customers' || key === 'attendance') && stored.salespersonTracking === true) {
    if (!ceiling || ceiling.salespersonTracking === true || ceiling.attendance === true) return true;
  }
  if (key === 'customers' && stored.complaints === true) {
    if (!ceiling || ceiling.complaints === true) return true;
  }

  if (stored[key] !== true) return false;
  if (ceiling && ceiling[key] !== true) return false;
  return true;
}

function defaultUserPermissions(jobRole, appAccess) {
  if (appAccess === 'COMPLAINTS' || jobRole === 'FIELD_ENGINEER') {
    return { complaints: true, projects: false, attendance: false, salespersonTracking: false };
  }
  if (appAccess === 'ATTENDANCE' || jobRole === 'SALESPERSON') {
    return { attendance: true, salespersonTracking: true, customers: true, complaints: false };
  }
  if (appAccess === 'PROJECTS' || jobRole === 'INSTALLER') {
    return { projects: true, reports: true, cadDrawing: true, complaints: false, attendance: false };
  }
  return { complaints: true, projects: true };
}

module.exports = {
  isSuperAdmin,
  isLockedSuperAdmin,
  isPlatformOwner,
  canSetPassword,
  actorHasApp,
  isSalesperson,
  defaultAdminPermissions,
  defaultUserPermissions,
  adminTypeForApp,
  permissionsForApp,
  adminAppCeiling,
  adminHasPermission,
  PLATFORM_OWNER_EMAILS,
};
