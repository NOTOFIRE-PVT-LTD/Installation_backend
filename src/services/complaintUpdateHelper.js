const complaintRepository = require('../repositories/complaint.repository');
const ApiError = require('../utils/ApiError');
const User = require('../models/User.model');
const { calculateWarrantyStatus } = require('../utils/warranty');
const {
  isAssignableEngineer,
  canTransitionStatus,
  dueAtFor,
} = require('./complaintHelpers');
const { normalizeStatus } = require('../utils/statusFlow');

function refId(value) {
  if (value == null || value === '') return '';
  if (typeof value === 'object') return String(value._id || value.id || '');
  return String(value);
}

function applyScalarFields(complaint, data, changes) {
  const fields = [
    'subject', 'description', 'category', 'customerReportedIssue', 'location', 'siteName',
    'contactNumber', 'whatsappNumber', 'email', 'companyName', 'customerOrganization',
    'customerName', 'productName', 'product', 'customerLocation', 'followUpDate', 'targetDate',
    'designation', 'division',
  ];
  for (const f of fields) {
    if (data[f] !== undefined && data[f] !== complaint[f]) {
      changes.push(`${f}: "${complaint[f]}" -> "${data[f]}"`);
      complaint[f] = data[f];
    }
  }
}

function pushAssignHistory(complaint, prevAssigned, engUser, data, currentUser, now) {
  complaint.assignmentHistory.push({
    fromEngineer: prevAssigned, fromEngineerName: prevAssigned ? 'Previous' : 'Unassigned',
    toEngineer: data.assignedTo || null, toEngineerName: engUser?.name || 'Unassigned',
    assignedBy: currentUser?._id || null, assignedByName: currentUser?.name || 'Staff',
    reason: data.note || (data.assignedTo ? 'Assigned' : 'Unassigned'), timestamp: now,
  });
  complaint.activityLogs.push({
    actor: currentUser?._id || null, actorName: currentUser?.name || 'Staff',
    action: 'ASSIGNED',
    description: data.assignedTo
      ? `Ticket assigned to ${engUser.name}${data.note ? `. Note: ${data.note}` : ''}`
      : 'Ticket unassigned',
    timestamp: now,
  });
}

async function applyAssignedUpdate(complaint, data, currentUser, changes, now) {
  if (data.assignedTo === undefined || refId(data.assignedTo) === refId(complaint.assignedTo)) return;
  let engUser = null;
  if (data.assignedTo) {
    engUser = await User.findById(refId(data.assignedTo));
    if (!engUser || !isAssignableEngineer(engUser)) {
      throw new ApiError(400, 'Tickets can only be assigned to field engineers.');
    }
  }
  const prevAssigned = refId(complaint.assignedTo) || null;
  const fromStatus = complaint.status;
  complaint.assignedTo = data.assignedTo ? refId(data.assignedTo) : null;
  complaint.assignedAt = data.assignedTo ? now : null;
  if (data.assignedTo && ['NEW', 'ACKNOWLEDGED', 'OPEN'].includes(normalizeStatus(fromStatus))) {
    complaint.status = 'ASSIGNED';
    complaint.isAcknowledged = true;
    complaint.statusHistory.push({
      fromStatus, toStatus: 'ASSIGNED',
      changedBy: currentUser?._id || null, changedByName: currentUser?.name || 'Staff',
      reason: `Assigned to ${engUser.name}`, timestamp: now,
    });
  }
  pushAssignHistory(complaint, prevAssigned, engUser, data, currentUser, now);
  changes.push('AssignedTo changed');
}

async function applyStatusUpdate(complaint, data, currentUser, changes, now) {
  if (data.status === undefined) return;
  const nextStatus = normalizeStatus(data.status);
  const prevStatus = complaint.status;
  if (!nextStatus || nextStatus === normalizeStatus(prevStatus)) {
    if (nextStatus) complaint.status = nextStatus;
    return;
  }
  const check = canTransitionStatus(prevStatus, nextStatus, currentUser?.role, currentUser?.adminType);
  if (!check.allowed) throw new ApiError(400, check.reason);

  complaint.status = nextStatus;
  changes.push(`Status: ${prevStatus} -> ${nextStatus}`);

  if (nextStatus === 'PENDING') {
    complaint.pendingRemark = data.pendingRemark || data.note || '';
    complaint.pendingRemarkAt = now;
    complaint.pendingRemarkBy = currentUser?.name || '';
  }

  complaint.statusHistory.push({
    fromStatus: prevStatus,       toStatus: nextStatus,
    changedBy: currentUser?._id || null, changedByName: currentUser?.name || 'Staff',
    reason: data.pendingRemark || data.note || `Status updated to ${nextStatus}`,
    timestamp: now,
  });
  complaint.activityLogs.push({
    actor: currentUser?._id || null, actorName: currentUser?.name || 'Staff',
    action: 'STATUS_CHANGED',
    description: `Status ${prevStatus} → ${nextStatus}`,
    oldValue: prevStatus, newValue: nextStatus, timestamp: now,
  });
}

function applyNote(complaint, data, currentUser, changes) {
  const note = String(data.note || '').trim();
  if (!note) return;
  complaint.comments.push({
    author: currentUser?._id || null,
    authorName: currentUser?.name || 'Staff',
    authorRole: currentUser?.role || '',
    content: note,
    visibility: 'INTERNAL',
  });
  changes.push('Note added');
}

function applySerialAndPriority(complaint, data, changes, now) {
  if (data.productSerialNumber !== undefined && data.productSerialNumber !== complaint.productSerialNumber) {
    changes.push(`Serial No: "${complaint.productSerialNumber || 'None'}" -> "${data.productSerialNumber}"`);
    complaint.productSerialNumber = data.productSerialNumber;
    const calc = calculateWarrantyStatus(complaint.dispatchDate, complaint.warrantyEndDate, complaint.warrantyMonths || 24);
    complaint.warrantyStatus = calc.status;
    changes.push(`Warranty Status: ${calc.status}`);
  }
  if (data.priority !== undefined && data.priority !== complaint.priority) {
    changes.push(`Priority: "${complaint.priority}" -> "${data.priority}"`);
    complaint.priority = String(data.priority).toUpperCase();
    complaint.dueAt = dueAtFor(complaint.priority, complaint.createdAt || now);
  }
}

function applyResolutionNotes(complaint, data, currentUser, changes, now) {
  if (data.resolutionNotes === undefined || data.resolutionNotes === complaint.resolutionNotes) return;
  changes.push('Resolution Notes updated');
  complaint.resolutionNotes = data.resolutionNotes;
  complaint.resolutionNotesBy = currentUser?.name || 'Staff';
  complaint.resolutionNotesAt = now;
}

async function update(id, data, currentUser) {
  const complaint = await complaintRepository.findByTicketOrId(id);
  if (!complaint) throw new ApiError(404, 'Complaint not found');

  const now = new Date();
  const changes = [];
  applyScalarFields(complaint, data, changes);
  applySerialAndPriority(complaint, data, changes, now);
  await applyAssignedUpdate(complaint, data, currentUser, changes, now);
  await applyStatusUpdate(complaint, data, currentUser, changes, now);
  applyResolutionNotes(complaint, data, currentUser, changes, now);
  applyNote(complaint, data, currentUser, changes);

  if (Array.isArray(data.photos)) {
    complaint.photos = data.photos;
    changes.push(`Photos updated (${data.photos.length})`);
  }
  if (changes.length > 0) {
    complaint.activityLogs.push({
      actor: currentUser?._id || null, actorName: currentUser?.name || 'Staff',
      action: 'EDITED',
      description: `Updated complaint details: ${changes.join(', ')}`,
      timestamp: now,
    });
  }
  // Legacy tickets can carry enum values that are no longer writable; don't block unrelated edits.
  return complaint.save({ validateModifiedOnly: true });
}

module.exports = { update, refId };
