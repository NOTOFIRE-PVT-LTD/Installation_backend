const test = require('node:test');
const assert = require('node:assert/strict');
const { ROLES, ADMIN_TYPES } = require('../config/constants');
const {
  adminHasPermission,
  resolveAdminTypeAfterPermissionUpdate,
} = require('./roles');
const { serializePermissions } = require('../services/permission.service');
const { getActorAllowedApps } = require('../services/userFilter.service');

test('preserves explicitly granted permissions even when coordinator adminType is stale', () => {
  const jatin = {
    role: ROLES.ADMIN,
    adminType: ADMIN_TYPES.COMPLAINT_COORDINATOR,
    permissions: {
      complaints: false,
      users: true,
      itemsMaster: true,
      auditLogs: true,
      payflowUser: true,
    },
  };
  const perms = serializePermissions(jatin);
  assert.equal(perms.complaints, false);
  assert.equal(perms.auditLogs, true);
  assert.equal(perms.payflowUser, true);
  assert.equal(perms.itemsMaster, true);
  assert.equal(perms.users, true);
  assert.equal(perms.payflow, false);
});

test('preserves payflowUser added to a SALES_COORDINATOR account', () => {
  const radha = {
    role: ROLES.ADMIN,
    adminType: ADMIN_TYPES.SALES_COORDINATOR,
    permissions: {
      salespersonTracking: true,
      attendance: true,
      contractorAttendance: true,
      payflowUser: true,
    },
  };
  const perms = serializePermissions(radha);
  assert.equal(perms.attendance, true);
  assert.equal(perms.contractorAttendance, true);
  assert.equal(perms.payflowUser, true);
});

test('does not soft-grant users permission to own-only payflowUser admins', () => {
  const payflowUserOnly = {
    role: ROLES.ADMIN,
    adminType: ADMIN_TYPES.GENERAL_ADMIN,
    permissions: {
      payflowUser: true,
      auditLogs: true,
      users: false,
    },
  };
  assert.equal(adminHasPermission(payflowUserOnly, 'payflowUser'), true);
  assert.equal(adminHasPermission(payflowUserOnly, 'auditLogs'), true);
  assert.equal(adminHasPermission(payflowUserOnly, 'users'), false);
});

test('keeps pure COMPLAINT_COORDINATOR scoped and demotes stale coordinator on permission change', () => {
  const gaurav = {
    role: ROLES.ADMIN,
    adminType: ADMIN_TYPES.COMPLAINT_COORDINATOR,
    permissions: { complaints: true, users: true, auditLogs: true },
  };
  assert.equal(
    resolveAdminTypeAfterPermissionUpdate(gaurav, gaurav.permissions),
    ADMIN_TYPES.COMPLAINT_COORDINATOR,
  );
  assert.deepEqual(getActorAllowedApps(gaurav), ['complaints']);

  const movedOffComplaints = { complaints: false, auditLogs: true, payflowUser: true };
  assert.equal(
    resolveAdminTypeAfterPermissionUpdate(gaurav, movedOffComplaints),
    ADMIN_TYPES.GENERAL_ADMIN,
  );
  assert.deepEqual(
    getActorAllowedApps({ ...gaurav, permissions: movedOffComplaints }),
    ['auditLogs', 'payflowUser'],
  );
});
