const complaintRepository = require('../repositories/complaint.repository');
const ApiError = require('../utils/ApiError');
const User = require('../models/User.model');
const { calculateWarrantyStatus } = require('../utils/warranty');
const {
  isAssignableEngineer,
  canTransitionStatus,
  dueAtFor,
} = require('./complaintHelpers');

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
  if (data.assignedTo === undefined || String(data.assignedTo) === String(complaint.assignedTo)) return;
  let engUser = null;
  if (data.assignedTo) {
    engUser = await User.findById(data.assignedTo);
    if (!engUser || !isAssignableEngineer(engUser)) {
      throw new ApiError(400, 'Tickets can only be assigned to field engineers.');
    }
  }
  const prevAssigned = complaint.assignedTo;
  const fromStatus = complaint.status;
  complaint.assignedTo = data.assignedTo || null;
  complaint.assignedAt = data.assignedTo ? now : null;
  if (data.assignedTo && ['NEW', 'ACKNOWLEDGED', 'Open'].includes(fromStatus)) {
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
  if (data.status === undefined || data.status === complaint.status) return;
  const check = canTransitionStatus(complaint.status, data.status, currentUser?.role, currentUser?.adminType);
  if (!check.allowed) throw new ApiError(400, check.reason);

  const prevStatus = complaint.status;
  complaint.status = data.status;
  changes.push(`Status: ${prevStatus} -> ${data.status}`);

  if (data.status === 'PENDING') {
    complaint.pendingRemark = data.pendingRemark || data.note || '';
    complaint.pendingRemarkAt = now;
    complaint.pendingRemarkBy = currentUser?.name || '';
  }

  complaint.statusHistory.push({
    fromStatus: prevStatus, toStatus: data.status,
    changedBy: currentUser?._id || null, changedByName: currentUser?.name || 'Staff',
    reason: data.pendingRemark || data.note || `Status updated to ${data.status}`,
    timestamp: now,
  });
  complaint.activityLogs.push({
    actor: currentUser?._id || null, actorName: currentUser?.name || 'Staff',
    action: 'STATUS_CHANGED',
    description: `Status ${prevStatus} → ${data.status}`,
    oldValue: prevStatus, newValue: data.status, timestamp: now,
  });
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
  return complaint.save();
}

module.exports = { update };
