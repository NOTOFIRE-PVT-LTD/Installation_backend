const ALLOWED_TRANSITIONS = {
  NEW: ['ACKNOWLEDGED', 'ASSIGNED', 'IN_PROGRESS', 'PENDING'],
  ACKNOWLEDGED: ['ASSIGNED', 'IN_PROGRESS', 'PENDING'],
  ASSIGNED: ['IN_PROGRESS', 'PENDING', 'RESOLVED', 'ASSIGNED'],
  IN_PROGRESS: ['PENDING', 'RESOLVED', 'ASSIGNED'],
  PENDING: ['IN_PROGRESS', 'RESOLVED', 'ASSIGNED'],
  WAITING_FOR_CUSTOMER: ['IN_PROGRESS', 'RESOLVED', 'PENDING'],
  WAITING_FOR_PART: ['IN_PROGRESS', 'RESOLVED', 'PENDING'],
  RESOLUTION_SUBMITTED: ['RESOLVED', 'IN_PROGRESS'],
  RESOLVED: ['CLOSED', 'REOPENED'],
  CLOSED: ['REOPENED'],
  REOPENED: ['ASSIGNED', 'IN_PROGRESS'],
  // Legacy aliases
  Open: ['ACKNOWLEDGED', 'ASSIGNED', 'IN_PROGRESS'],
  'In Progress': ['RESOLVED', 'WAITING_FOR_CUSTOMER', 'WAITING_FOR_PART'],
};

const STATUS_ALIASES = {
  Open: 'NEW',
  OPEN: 'NEW',
  'In Progress': 'IN_PROGRESS',
  'IN PROGRESS': 'IN_PROGRESS',
  Resolved: 'RESOLVED',
  Closed: 'CLOSED',
};

function normalizeStatus(status) {
  const raw = String(status || '').trim();
  if (!raw) return '';
  return STATUS_ALIASES[raw] || raw.toUpperCase().replace(/\s+/g, '_');
}

const STATUS_LABELS = {
  NEW: 'New',
  ACKNOWLEDGED: 'Acknowledged',
  ASSIGNED: 'Assigned',
  IN_PROGRESS: 'In Progress',
  PENDING: 'Pending',
  WAITING_FOR_CUSTOMER: 'Waiting for Customer',
  WAITING_FOR_PART: 'Waiting for Part',
  RESOLUTION_SUBMITTED: 'Resolution Submitted',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
  REOPENED: 'Reopened',
};

function canTransitionStatus(currentStatus, nextStatus, userRole, adminType) {
  const current = normalizeStatus(currentStatus);
  const next = normalizeStatus(nextStatus);
  if (current && next && current === next) return { allowed: true };

  // Super Admin can override any transition
  if (adminType === 'SUPER_ADMIN' || userRole === 'SUPER_ADMIN') {
    return { allowed: true };
  }

  const validTransitions = ALLOWED_TRANSITIONS[current] || ALLOWED_TRANSITIONS[currentStatus] || [];
  if (!validTransitions.includes(next) && !validTransitions.includes(nextStatus)) {
    return {
      allowed: false,
      reason: `Cannot transition status from ${currentStatus} to ${nextStatus}. Allowed: ${validTransitions.join(', ')}`,
    };
  }

  // Non-super-admin engineers cannot directly close tickets
  if (userRole === 'User' && next === 'CLOSED') {
    return {
      allowed: false,
      reason: 'Field engineers cannot close tickets directly. Administrative closure is required.',
    };
  }

  return { allowed: true };
}

module.exports = {
  ALLOWED_TRANSITIONS,
  STATUS_LABELS,
  normalizeStatus,
  canTransitionStatus,
};

