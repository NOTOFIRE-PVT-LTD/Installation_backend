const test = require('node:test');
const assert = require('node:assert/strict');
const { applyStationFields, normalizeClaimRequests } = require('./project.addStation');
const { pickFields, sanitizeProjectForUser } = require('./project.sanitizeProjectForUser');
const { ROLES } = require('../config/constants');

test('applyStationFields populates text, number, date, json fields and claim TDS without ReferenceError', () => {
  const station = { name: 'Initial' };
  applyStationFields(station, {
    name: 'qwqwwqe',
    type: 'IBH',
    installationAmount: '120000',
    startDate: '2026-11-30',
    materials: JSON.stringify([{ item: 'Cable', qty: 10 }]),
    claimRequests: JSON.stringify([{ amountRequested: 10000, amountCleared: 0, date: '2026-11-30' }]),
  });

  assert.equal(station.name, 'qwqwwqe');
  assert.equal(station.type, 'IBH');
  assert.equal(station.installationAmount, 120000);
  assert.equal(station.startDate, '2026-11-30');
  assert.deepEqual(station.materials, [{ item: 'Cable', qty: 10 }]);
  assert.equal(station.amountClaimed, 10000);
  assert.equal(station.amountAfterTds, 9800);
});

test('normalizeClaimRequests applies 2% TDS deduction', () => {
  const [entry] = normalizeClaimRequests([{ amountRequested: 50000, amountCleared: 10000 }]);
  assert.equal(entry.amountRequested, 50000);
  assert.equal(entry.amountAfterTds, 49000);
  assert.equal(entry.amountCleared, 10000);
});

test('pickFields and sanitizeProjectForUser preserve checklistStorageLink', () => {
  const link = 'https://drive.google.com/drive/folders/1AbC_dEf?usp=sharing';
  const picked = pickFields({ projectName: 'Alpha', checklistStorageLink: link }, { isAdmin: true });
  assert.equal(picked.checklistStorageLink, link);

  const sanitizedForInstaller = sanitizeProjectForUser(
    { projectName: 'Alpha', checklistStorageLink: link, installerRatings: { qualityOfWork: 5 } },
    { role: ROLES.USER }
  );
  assert.equal(sanitizedForInstaller.checklistStorageLink, link);
  assert.equal(sanitizedForInstaller.installerRatings, undefined);
});
