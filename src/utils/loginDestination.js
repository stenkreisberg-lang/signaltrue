const REPORT_ID = /^[a-f0-9]{24}$/i;
const REPORT_GROUPS = new Set(['organisation', 'managers']);
const INVITATIONS = '/app/admin/manager-reporting';
const MANAGER_HOME = '/app/manager';

function isReportWeek(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.getUTCDay() === 1 &&
    parsed.toISOString().slice(0, 10) === value
  );
}

export function captureLoginDestination({ pathname, search, hash }) {
  if (pathname === INVITATIONS) {
    return { managerInvitations: true, invitationSection: hash === '#invitations' };
  }

  if (pathname === MANAGER_HOME && hash === '#saved-report') {
    const week = new URLSearchParams(search).get('week');
    if (isReportWeek(week)) return { savedManagerWeek: week };
  }

  if (pathname === '/app/latest-brief') {
    const params = new URLSearchParams(search);
    const savedReport = params.get('report');
    const group = params.get('group');
    if (REPORT_ID.test(savedReport || '')) {
      return { savedReport, ...(REPORT_GROUPS.has(group) ? { reportGroup: group } : {}) };
    }
  }

  return undefined;
}

export function resumeLoginDestination(state) {
  if (state?.managerInvitations === true) {
    return INVITATIONS + (state.invitationSection === true ? '#invitations' : '');
  }

  if (isReportWeek(state?.savedManagerWeek)) {
    return MANAGER_HOME + '?week=' + state.savedManagerWeek + '#saved-report';
  }

  if (typeof state?.savedReport === 'string' && REPORT_ID.test(state.savedReport)) {
    const params = new URLSearchParams({ report: state.savedReport });
    if (REPORT_GROUPS.has(state.reportGroup)) params.set('group', state.reportGroup);
    return '/app/latest-brief?' + params.toString();
  }

  return null;
}
