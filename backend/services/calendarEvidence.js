import { localRollingWindow } from '../utils/reportingPeriods.js';
export const LOCAL_WINDOW = 'rolling7-local-occupied-v5';
export const UTC_WINDOW = 'rolling7-calendar-days-v2';
export const CAL = ['microsoft-outlook', 'google-calendar', 'microsoft-teams'];
export const CHAT = ['microsoft-teams', 'slack', 'google-chat'];
export const MAX_CALENDAR_ENTRY_MINUTES = 480;
const MINUTE = 60000;
const id = (v) => String(v || '');

export function comparableRows(rows) {
  const version = [LOCAL_WINDOW, UTC_WINDOW].find((v) =>
    rows.some((r) => r.calculationWindowVersion === v)
  );
  return version ? rows.filter((r) => r.calculationWindowVersion === version) : rows;
}

const intervalMinutes = (m) => {
  const minutes = (+new Date(m?.endTime) - +new Date(m?.startTime)) / MINUTE;
  return m?.startTime && m?.endTime && Number.isFinite(minutes) && minutes > 0 ? minutes : 0;
};
const duration = (m) => {
  const n = Number(m?.durationMinutes);
  return Number.isFinite(n) && n > 0 ? n : intervalMinutes(m);
};
const occurrence = (event) => {
  const m = event.metadata || {};
  const providerKey =
    m.meetingInstanceIdHash ||
    id(event.externalId).replace(/-[a-f0-9]{24}$/i, '') ||
    (m.meetingIdHash && id(m.meetingIdHash) + ':' + +new Date(m.startTime || event.timestamp)) ||
    event._id;
  // Never correlate unrelated provider IDs, even if they look alike.
  return event.source + ':' + id(providerKey);
};

export function filterCalendarEvents(eligible) {
  const oversized = new Set();
  let maximumMinutes = 0;
  for (const event of eligible) {
    // When the provider duration and recorded timestamps differ, neither can
    // be used to sneak an over-long occurrence into the meeting/gap totals.
    const minutes = Math.max(duration(event.metadata), intervalMinutes(event.metadata));
    if (minutes > MAX_CALENDAR_ENTRY_MINUTES) {
      oversized.add(occurrence(event));
      maximumMinutes = Math.max(maximumMinutes, minutes);
    }
  }
  return {
    meetings: eligible.filter((event) => !oversized.has(occurrence(event))),
    exclusion: oversized.size ? { entryCount: oversized.size, maximumMinutes } : null,
  };
}

export const isMeeting = (event) => {
  const m = event.metadata || {};
  return (
    event.eventType === 'meeting' &&
    CAL.includes(event.source) &&
    !(Number.isFinite(m.attendeeCount)&&m.attendeeCount<2) &&
    !m.isDeleted && !m.isOutOfOffice &&
    !m.isCancelled &&
    !m.isAllDay &&
    !m.isFreeCalendarEvent &&
    !m.isFocusBlock &&
    m.attendeeResponseStatus !== 'declined' &&
    duration(m) > 0
  );
};

// The daily job, parity check and weekly delivery use the same local calendar
// policy. Historical UTC measurements retain their original definition.
export function localEvidence(events, date, schedule) {
  const { start, end } = localRollingWindow(date, schedule.timezone);
  const inPeriod = events.filter(
    (e) => +new Date(e.timestamp) >= +start && +new Date(e.timestamp) < +end
  );
  const { meetings, exclusion } = filterCalendarEvents(inPeriod.filter(isMeeting));
  const messages = inPeriod.filter((e) => e.eventType === 'message' && CHAT.includes(e.source) && !e.metadata?.isBot && !e.metadata?.isDeleted && !e.metadata?.automated);
  return { start, end, meetings, messages, exclusion };
}
