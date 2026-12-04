const permissionRepository = require('../repositories/permission.repository');
const { ROLES, ADMIN_TYPES, JOB_ROLES, PERMISSION_KEYS } = require('../config/constants');
const { isSuperAdmin, isPlatformOwner, defaultAdminPermissions } = require('../utils/roles');
const { parseEmailList } = require('../utils/portalAccess');

function matchesSingleCoordinatorApp(actor, perms, allowed) {
  const map = {
    [ADMIN_TYPES.COMPLAINT_COORDINATOR]: 'complaints',
    [ADMIN_TYPES.SALES_COORDINATOR]: 'attendance',
    [ADMIN_TYPES.TENDER_COORDINATOR]: 'tenders',
  };
  const appKey = map[actor.adminType];
  if (!appKey) return null;
  const hasCore = perms[appKey] === true || (appKey === 'attendance' && perms.salespersonTracking === true);
  if (!hasCore) return null;
  const ceiling = defaultAdminPermissions(actor.adminType);
  const onlyInApp = allowed.every((k) => ceiling[k] === true || k === 'customers');
  return onlyInApp ? [appKey] : null;
}

function getActorAllowedApps(actor) {
  if (!actor || isSuperAdmin(actor) || isPlatformOwner(actor)) return null;
  const perms = actor.permissions?._doc || actor.permissions || {};
  const allowed = PERMISSION_KEYS.filter((k) => Boolean(perms[k]));
  if (perms.salespersonTracking || perms.contractorAttendance) allowed.push('attendance');
  const scoped = matchesSingleCoordinatorApp(actor, perms, allowed);
  if (scoped) return scoped;
  if (perms.salesTravelRequests && !perms.tenders && !perms.attendance && !perms.complaints && allowed.length <= 2) {
    return ['salesTravelRequests'];
  }
  return Array.from(new Set(allowed));
}

function resolveTargetApps(queryApps, actorApps) {
  const req = queryApps
    ? String(queryApps).split(',').map((s) => s.trim()).filter((s) => PERMISSION_KEYS.includes(s) || s === 'attendance')
    : null;
  if (!actorApps) return req;
  if (!req) return actorApps;
  const set = new Set(actorApps);
  return req.filter((k) => set.has(k));
}

function buildPermOrClauses(keys) {
  const permOr = keys.map((key) => ({ [key]: true }));
  if (keys.includes('attendance')) {
    permOr.push({ salespersonTracking: true }, { contractorAttendance: true });
  }
  if (keys.includes('billing')) {
    permOr.push({ quotations: true }, { proformaInvoices: true }, { deliveryChallans: true });
  }
  if (keys.includes('payflow')) {
    permOr.push({ payflowUser: true });
  }
  return permOr;
}

/**
 * Complaints Users page: this app's admins + FEs who actually have complaints
 * without being primarily Attendance/Projects/Payflow staff (leftover flags).
 */
async function buildComplaintsAppsClause() {
  const adminPerms = await permissionRepository.find({ complaints: true }, { select: 'user' });
  const adminIds = adminPerms.map((doc) => doc.user).filter(Boolean);

  // Field users: complaints true AND not tagged for other major apps
  const fePerms = await permissionRepository.find({
    complaints: true,
    attendance: { $ne: true },
    projects: { $ne: true },
    payflow: { $ne: true },
    salespersonTracking: { $ne: true },
    tenders: { $ne: true },
    shipping: { $ne: true },
  }, { select: 'user' });
  const feIds = fePerms.map((doc) => doc.user).filter(Boolean);

  return {
    $or: [
      { role: ROLES.USER, _id: { $in: feIds } },
      {
        role: ROLES.ADMIN,
        _id: { $in: adminIds },
        // Workspace SUPER_ADMINs often carry every app flag — hide them from this app roster
        adminType: {
          $nin: [
            ADMIN_TYPES.SUPER_ADMIN,
            ADMIN_TYPES.SALES_COORDINATOR,
            ADMIN_TYPES.TENDER_COORDINATOR,
          ],
        },
      },
    ],
  };
}

function buildAppRoleClauses(keys, userIds) {
  const appsOr = [{ _id: { $in: userIds } }];
  if (keys.includes('attendance')) {
    appsOr.push(
      { jobRole: JOB_ROLES.SALESPERSON, portalSource: { $nin: ['leadtrack', 'pnl'] } },
      { adminType: ADMIN_TYPES.SALES_COORDINATOR },
    );
  }
  if (keys.includes('tenders')) {
    appsOr.push({ adminType: ADMIN_TYPES.TENDER_COORDINATOR });
  }
  if (keys.includes('projects')) {
    appsOr.push({ jobRole: JOB_ROLES.INSTALLER, role: ROLES.USER });
  }
  return appsOr;
}

async function buildAppsClause(keys) {
  if (!keys || !keys.length) return null;
  if (keys.length === 1 && keys[0] === 'complaints') {
    return buildComplaintsAppsClause();
  }
  const permOr = buildPermOrClauses(keys);
  const permDocs = await permissionRepository.find({ $or: permOr }, { select: 'user' });
  const userIds = permDocs.map((doc) => doc.user).filter(Boolean);
  return { $or: buildAppRoleClauses(keys, userIds) };
}

function appendSearchFilter(filter, search) {
  if (!search) return;
  const searchOr = [
    { name: new RegExp(search, 'i') },
    { email: new RegExp(search, 'i') },
    { mobileNumber: new RegExp(search, 'i') },
  ];
  if (filter.$and) filter.$and.push({ $or: searchOr });
  else if (filter.$or) filter.$and = [{ $or: filter.$or }, { $or: searchOr }];
  else filter.$or = searchOr;
}

function appendClause(filter, clause) {
  if (!clause) return;
  if (filter.$and) {
    filter.$and.push(clause);
  } else if (filter.$or) {
    filter.$and = [{ $or: filter.$or }, clause];
    delete filter.$or;
  } else {
    Object.assign(filter, clause);
  }
}

function buildBaseRoleFilter(query) {
  const filter = { portalSource: { $nin: ['pnl', 'leadtrack'] } };
  const pnlList = parseEmailList(process.env.CENTRAL_PNL_EMAILS);
  if (pnlList.size) {
    filter.email = { $nin: Array.from(pnlList) };
  }
  if (query.role === ADMIN_TYPES.SUPER_ADMIN || query.adminType === ADMIN_TYPES.SUPER_ADMIN) {
    filter.role = ROLES.ADMIN;
    // Platform super OR per-app super (e.g. Monika appSuperAdmin)
    appendClause(filter, {
      $or: [{ adminType: ADMIN_TYPES.SUPER_ADMIN }, { appSuperAdmin: true }],
    });
  } else if (query.role) {
    filter.role = query.role;
    if (query.role === ROLES.ADMIN) filter.adminType = { $ne: ADMIN_TYPES.SUPER_ADMIN };
  }
  if (query.adminType && query.adminType !== ADMIN_TYPES.SUPER_ADMIN) filter.adminType = query.adminType;
  if (query.jobRole) filter.jobRole = query.jobRole;
  if (query.status) filter.status = query.status;
  return filter;
}

async function buildUserFilter(query, actor) {
  const filter = buildBaseRoleFilter(query);
  appendSearchFilter(filter, query.search);

  if (query.scope === 'attendance') {
    appendClause(filter, {
      $or: [
        {
          role: ROLES.USER,
          jobRole: JOB_ROLES.SALESPERSON,
          portalSource: { $nin: ['leadtrack', 'pnl'] },
        },
        { role: ROLES.ADMIN, adminType: ADMIN_TYPES.SALES_COORDINATOR },
      ],
    });
  } else {
    const actorApps = getActorAllowedApps(actor);
    const targetApps = resolveTargetApps(query.apps, actorApps);

    if (targetApps) {
      if (!targetApps.length) {
        filter._id = { $in: [] };
        return filter;
      }
      const appsClause = await buildAppsClause(targetApps);
      appendClause(filter, appsClause);
    }
  }

  if (actor && !isSuperAdmin(actor) && !isPlatformOwner(actor)) {
    appendClause(filter, { adminType: { $ne: ADMIN_TYPES.SUPER_ADMIN } });
  }

  return filter;
}

module.exports = {
  getActorAllowedApps,
  resolveTargetApps,
  buildUserFilter,
};
