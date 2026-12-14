import { occupied } from './v5/metrics.js';
import { createHash } from 'node:crypto';
import {localEvidence,LOCAL_WINDOW,UTC_WINDOW} from './calendarEvidence.js';
import {localRollingWindow} from '../utils/reportingPeriods.js';
import { verifiedActors } from './workloadDirectory.js';
import WorkEvent from '../models/workEvent.js';
import IntegrationMetricsDaily from '../models/integrationMetricsDaily.js';
import IntegrationConnection from '../models/integrationConnection.js';
import Team from '../models/team.js';
import Organization from '../models/organizationModel.js';

/**
 * Integration Metrics Computation Service
 *
 * Per Category-King spec:
 * - Computes daily + weekly rollups from work_events
 * - Uses trailing 28-day baselines with robust-z scoring
 * - Calculates composite Category-King metrics (CVIR, RCI, WAP, PIS)
 */

// ============================================================
// MAIN COMPUTATION FUNCTIONS
// ============================================================

/**
 * Compute daily metrics for an organization
 * Should be run daily via cron job
 */
export async function computeDailyMetrics(orgId, date = new Date()) {
  const normalizedDate = normalizeToUTC(date);
  const startOfDay = new Date(normalizedDate);
  const endOfDay = new Date(normalizedDate);
  endOfDay.setDate(endOfDay.getDate() + 1);

  console.log(`Computing daily metrics for org ${orgId} on ${normalizedDate.toISOString()}`);

  // Get connected integrations for data coverage
  const connections = await IntegrationConnection.find({
    orgId,
    status: 'connected',
  }).lean();

  const dataCoverage = buildDataCoverage(connections);

  // Get all teams for this org
  const teams = await Team.find({ orgId }).lean();
  const organization = await Organization.findById(orgId).select(
    'domain lifecycleStatus settings integrations.microsoft.tenantId integrations.microsoft.applicationConsentTenantId integrations.microsoft.applicationConsentVerifiedAt integrations.microsoft.applicationConsentStatus'
  ).lean();
  const verified = await verifiedActors(organization);
  const actorScope = verified ? { $or: [
    {source: {$nin:['microsoft-teams','microsoft-outlook']}},
    {actorUserId: {$in:verified}},
  ] } : {};
  const orgWorkSchedule = {
    localEvidence: organization?.settings?.rollingWorkPatternBriefEnabled === true,
    timezone: organization?.settings?.timezone || 'UTC',
    workdayStart: organization?.settings?.workdayStart || '09:00',
    workdayEnd: organization?.settings?.workdayEnd || '17:00',
  };

  // Compute org-level metrics
  await computeOrgMetrics(
    orgId,
    normalizedDate,
    startOfDay,
    endOfDay,
    dataCoverage,
    orgWorkSchedule, actorScope
  );

  // Keep the leadership cohort in the organisation total but outside each
  // department's employee baseline. Only use confirmed HR assignments.
  const managers=teams.filter(team=>team.isActive!==false && team.structure?.source==='hr' &&
    team.structure.verifiedAt && team.structure.managerUserId).map(team=>team.structure.managerUserId);
  const departmentScope=orgWorkSchedule.localEvidence && managers.length
    ? {...actorScope,actorUserId:{$nin:managers}} : actorScope;
  for (const team of teams) {
    await computeTeamMetrics(orgId, team, normalizedDate, startOfDay, endOfDay, dataCoverage, orgWorkSchedule, departmentScope);
  }

  console.log(`Daily metrics computation complete for org ${orgId}`);
}

/**
 * Compute metrics for a specific team
 */
export function resolveTeamWorkSchedule(team = {}, orgWorkSchedule = {}) {
  return {
    ...(orgWorkSchedule.localEvidence ? { localEvidence:true } : {}),
    timezone: team.timezone || orgWorkSchedule.timezone || 'UTC',
    workdayStart: team.workConfig?.workdayStart || orgWorkSchedule.workdayStart || '09:00',
    workdayEnd: team.workConfig?.workdayEnd || orgWorkSchedule.workdayEnd || '17:00',
  };
}

function snapshotRange(date,endOfDay,schedule) {
  const utcStart=new Date(+date-6*86400000);
  if (!schedule.localEvidence) return { $gte:utcStart,$lt:endOfDay };
  const {start,end}=localRollingWindow(date,schedule.timezone);
  return { $gte:new Date(Math.min(+utcStart,+start)), $lt:new Date(Math.max(+endOfDay,+end)) };
}

export function snapshotCommunication(rows,date,schedule) {
  if(!schedule.localEvidence) return {
    meetingMetrics:computeMeetingMetrics(rows,date,schedule),
    messagingMetrics:computeMessagingMetrics(rows,date,schedule)
  };
  const {meetings,messages,start,end}=localEvidence(rows,date,schedule);
  const observed=events=>new Set(events.map(e=>String(e.actorUserId||'')).filter(Boolean)).size;
  const signature=events=>createHash('sha256').update(JSON.stringify([...new Set(events.map(e=>
    [e.actorUserId,e.teamId,e.source,e.metadata?.eventSource].join(':')))].sort())).digest('hex');
  const coverage={
    calendarContributors:observed(meetings), messagingContributors:observed(messages),
    calendarCohort:signature(meetings), messagingCohort:signature(messages)
  };
  return {
    coverage,
    meetingMetrics:{...computeMeetingMetrics(meetings,start,schedule),...occupied(meetings,{start,end},schedule)},
    messagingMetrics:computeMessagingMetrics(messages,start,schedule)
  };
}

// Read the union once. Non-calendar integrations keep their original UTC bins.
function scopedRows(rows,date,end,schedule) {
  const {start:localStart,end:localEnd}=localRollingWindow(date,schedule.timezone);
  return rows.filter(r=>['meeting','message'].includes(r.eventType)
    ? r.timestamp>=localStart && r.timestamp<localEnd : +r.timestamp>=+date-6*86400000 && r.timestamp<end);
}

async function computeTeamMetrics(orgId, team, date, startOfDay, endOfDay, dataCoverage, orgWorkSchedule, actorScope) {
  const teamId = team._id;
  const workSchedule = resolveTeamWorkSchedule(team,orgWorkSchedule);
  // Get events for this team in the date range (7-day window for rolling metrics)
  const rows = await WorkEvent.find({
    ...actorScope,
    orgId,
    teamId,
    timestamp: snapshotRange(date,endOfDay,workSchedule),
  }).lean();
  const events=workSchedule.localEvidence ? scopedRows(rows,date,endOfDay,workSchedule) : rows;
  const version=workSchedule.localEvidence?LOCAL_WINDOW:UTC_WINDOW;

  // Notion orphan detection needs 30 days of history; keep the normal
  // seven-day window for all other metrics to avoid inflating event counts.
  const notionHistoryEvents = await WorkEvent.find({
    orgId,
    teamId,
    source: 'notion',
    timestamp: { $gte: subtractDays(date, 30), $lt: endOfDay },
  }).lean();

  // Compute task metrics (Jira/Asana)
  const taskMetrics = computeTaskMetrics(events, date);

  // Compute email metrics (Gmail)
  const emailMetrics = computeEmailMetrics(events, date, workSchedule);

  // Compute meeting metrics (Google Meet/Calendar/Microsoft Outlook)
  const {meetingMetrics,messagingMetrics,coverage}=snapshotCommunication(rows,date,workSchedule);

  // Compute Notion metrics
  const notionMetrics = computeNotionMetrics(events, date, notionHistoryEvents);

  // Compute CRM metrics (HubSpot/Pipedrive)
  const crmMetrics = computeCRMMetrics(events, date);

  // Compute Basecamp metrics
  const basecampMetrics = computeBasecampMetrics(events, date);


  // Get baseline data for robust-z calculations
  const baseline = await getTrailingBaseline(orgId, teamId, null, date, 28, version);

  // Compute Category-King composite metrics
  const compositeMetrics = computeCompositeMetrics(
    taskMetrics,
    emailMetrics,
    meetingMetrics,
    crmMetrics,
    baseline
  );

  // Calculate confidence score
  const confidence = calculateConfidence(dataCoverage, events.length);

  // Determine which sources contributed
  const sources = [...new Set(events.map((e) => e.source))];

  // Upsert daily metrics
  await IntegrationMetricsDaily.findOneAndUpdate(
    { orgId, teamId, userId: null, date },
    {
      $set: {
        ...taskMetrics,
        ...emailMetrics,
        ...meetingMetrics,
        ...notionMetrics,
        ...crmMetrics,
        ...basecampMetrics,
        ...messagingMetrics,
        ...compositeMetrics,
        baseline: {
          ...baseline,
          dataCoverage,
        },
        sources,
        calculationWindowVersion: version,
        ...(coverage || {}),
        eventsProcessed: events.length,
        confidence,
      },
    },
    { upsert: true }
  );
}

/**
 * Compute org-level aggregate metrics
 */
async function computeOrgMetrics(orgId, date, startOfDay, endOfDay, dataCoverage, workSchedule, actorScope) {
  const rows = await WorkEvent.find({
    ...actorScope,
    orgId,
    timestamp: snapshotRange(date,endOfDay,workSchedule),
  }).lean();
  const events=workSchedule.localEvidence ? scopedRows(rows,date,endOfDay,workSchedule) : rows;
  const version=workSchedule.localEvidence?LOCAL_WINDOW:UTC_WINDOW;

  const notionHistoryEvents = await WorkEvent.find({
    orgId,
    source: 'notion',
    timestamp: { $gte: subtractDays(date, 30), $lt: endOfDay },
  }).lean();

  const taskMetrics = computeTaskMetrics(events, date);
  const emailMetrics = computeEmailMetrics(events, date, workSchedule);
  const {meetingMetrics,messagingMetrics,coverage}=snapshotCommunication(rows,date,workSchedule);
  const notionMetrics = computeNotionMetrics(events, date, notionHistoryEvents);
  const crmMetrics = computeCRMMetrics(events, date);
  const basecampMetrics = computeBasecampMetrics(events, date);

  const baseline = await getTrailingBaseline(orgId, null, null, date, 28, version);
  const compositeMetrics = computeCompositeMetrics(
    taskMetrics,
    emailMetrics,
    meetingMetrics,
    crmMetrics,
    baseline
  );

  const confidence = calculateConfidence(dataCoverage, events.length);
  const sources = [...new Set(events.map((e) => e.source))];

  await IntegrationMetricsDaily.findOneAndUpdate(
    { orgId, teamId: null, userId: null, date },
    {
      $set: {
        ...taskMetrics,
        ...emailMetrics,
        ...meetingMetrics,
        ...notionMetrics,
        ...crmMetrics,
        ...basecampMetrics,
        ...messagingMetrics,
        ...compositeMetrics,
        baseline: {
          ...baseline,
          dataCoverage,
        },
        sources,
        calculationWindowVersion: version,
        ...(coverage || {}),
        eventsProcessed: events.length,
        confidence,
      },
    },
    { upsert: true }
  );
}

// ============================================================
// TASK METRICS (Jira/Asana)
// ============================================================

function computeTaskMetrics(events, date) {
  const taskEvents = events.filter((e) => ['jira', 'asana'].includes(e.source));

  const window7dStart = new Date(date);
  window7dStart.setDate(window7dStart.getDate() - 6);

  const events7d = taskEvents.filter((e) => new Date(e.timestamp) >= window7dStart);

  // Task completions in 7d
  const completedEvents = events7d.filter(
    (e) =>
      e.eventType === 'task_completed' ||
      (e.eventType === 'task_status_changed' &&
        ['done', 'closed', 'complete', 'resolved'].includes(
          e.metadata?.statusCurrent?.toLowerCase()
        ))
  );
  const tasksCompleted7d = completedEvents.length;

  // Tasks created in 7d
  const createdEvents = events7d.filter((e) => e.eventType === 'task_created');
  const tasksCreated7d = createdEvents.length;

  // Tasks reopened in 7d
  const reopenedEvents = events7d.filter((e) => e.eventType === 'task_reopened');
  const tasksReopened7d = reopenedEvents.length;

  // Reopen rate
  const reopenRate7d = tasksCompleted7d > 0 ? tasksReopened7d / tasksCompleted7d : 0;

  // WIP: Count of open tasks (simplified - would need task state tracking for accuracy)
  // This is a proxy based on created - completed
  const wipOpenTasks = Math.max(0, tasksCreated7d - tasksCompleted7d);

  // Calculate previous 7d for comparison
  const window14dStart = new Date(date);
  window14dStart.setDate(window14dStart.getDate() - 13);
  const eventsPrev7d = taskEvents.filter(
    (e) => new Date(e.timestamp) >= window14dStart && new Date(e.timestamp) < window7dStart
  );
  const completedPrev7d = eventsPrev7d.filter(
    (e) =>
      e.eventType === 'task_completed' ||
      (e.eventType === 'task_status_changed' &&
        ['done', 'closed', 'complete', 'resolved'].includes(
          e.metadata?.statusCurrent?.toLowerCase()
        ))
  ).length;

  // Completion change %
  const completionChange7d =
    completedPrev7d > 0 ? ((tasksCompleted7d - completedPrev7d) / completedPrev7d) * 100 : 0;

  // WIP growth
  const createdPrev7d = eventsPrev7d.filter((e) => e.eventType === 'task_created').length;
  const wipPrev = Math.max(0, createdPrev7d - completedPrev7d);
  const wipGrowth7d = wipOpenTasks - wipPrev;

  // Cycle time (from status transitions)
  const cycleTimes = events7d
    .filter((e) => e.metadata?.cycleTimeStartedAt && e.metadata?.cycleTimeCompletedAt)
    .map((e) => {
      const start = new Date(e.metadata.cycleTimeStartedAt);
      const end = new Date(e.metadata.cycleTimeCompletedAt);
      return (end - start) / (1000 * 60 * 60 * 24); // days
    })
    .filter((ct) => ct > 0 && ct < 365); // filter outliers

  const cycleTimeMedianDays = median(cycleTimes) || 0;
  const cycleTimeP90Days = percentile(cycleTimes, 90) || 0;

  // Task aging (would need task state for accurate calculation)
  // Proxy: average age based on created events still in progress
  const avgTaskAgeDays = cycleTimeMedianDays * 1.5; // rough proxy
  const p90TaskAgeDays = cycleTimeP90Days * 1.5;

  // Overdue metrics (from due date events)
  const overdueEvents = events7d.filter(
    (e) => e.metadata?.dueOn && new Date(e.metadata.dueOn) < date
  );
  const overdueTasksCount = overdueEvents.length;

  const overdueEventsPrev7d = eventsPrev7d.filter(
    (e) => e.metadata?.dueOn && new Date(e.metadata.dueOn) < window7dStart
  );
  const overdueTasksPrev7d = overdueEventsPrev7d.length;

  // Assignment churn
  const assignmentEvents = events7d.filter((e) => e.eventType === 'task_assigned');
  const assignmentChurn7d = assignmentEvents.length;

  return {
    wipOpenTasks,
    wipGrowth7d,
    avgTaskAgeDays,
    p90TaskAgeDays,
    tasksCompleted7d,
    tasksCreated7d,
    completionChange7d,
    tasksReopened7d,
    reopenRate7d,
    cycleTimeMedianDays,
    cycleTimeP90Days,
    overdueTasksCount,
    overdueGrowth7d: overdueTasksCount - overdueTasksPrev7d,
    assignmentChurn7d,
  };
}

// ============================================================
// EMAIL METRICS (Gmail)
// ============================================================

export function computeEmailMetrics(events, date, workSchedule = {}) {
  // Outlook uses separately verified mailbox coverage. Never blend new Outlook
  // events into the existing Gmail risk baseline.
  const emailEvents = events.filter((e) => e.source === 'gmail' && ['email_sent','email_received'].includes(e.eventType));

  const window7dStart = new Date(date);
  window7dStart.setDate(window7dStart.getDate() - 6);
  const events7d = emailEvents.filter((e) => new Date(e.timestamp) >= window7dStart);

  // Volume
  const sentEvents = events7d.filter((e) => e.eventType === 'email_sent');
  const receivedEvents = events7d.filter((e) => e.eventType === 'email_received');
  const emailSent7d = events7d.length?sentEvents.length:null;
  const emailReceived7d = events7d.length?receivedEvents.length:null;

  // After-hours
  const afterHoursSent = sentEvents.filter(
    (e) =>
      e.metadata?.isAfterHours === true ||
      (e.metadata?.isAfterHours == null && isOutsideWorkingHours(e.timestamp, workSchedule))
  );
  const afterHoursSentCount = events7d.length?afterHoursSent.length:null;
  const afterHoursSentRatio = emailSent7d > 0 ? afterHoursSentCount / emailSent7d : null;

  // Reply latency
  const replyLatencies = events7d
    .filter((e) => e.metadata?.replyLatencySeconds > 0)
    .map((e) => e.metadata.replyLatencySeconds);
  const replyLatencyMedian7d = replyLatencies.length?median(replyLatencies):null;

  // Thread bloat (threads with many replies)
  const threadCounts = {};
  events7d.forEach((e) => {
    if (e.metadata?.threadIdHash) {
      threadCounts[e.metadata.threadIdHash] = (threadCounts[e.metadata.threadIdHash] || 0) + 1;
    }
  });
  const threadBloat7d = Object.values(threadCounts).filter((count) => count > 5).length;

  // External email ratio
  const externalEmails = events7d.filter((e) => e.metadata?.isExternal);
  const externalEmailRatio = events7d.length > 0 ? externalEmails.length / events7d.length : null;

  return {
    emailSent7d,
    emailReceived7d,
    afterHoursSentCount,
    afterHoursSentRatio,
    afterHoursBaseline28d: 0, // populated from baseline
    afterHoursDrift: 0, // populated from baseline comparison
    replyLatencyMedian7d,
    replyLatencyBaseline28d: 0,
    replyLatencyDrift: 0,
    threadBloat7d,
    externalEmailRatio,
  };
}

// ============================================================
// MEETING METRICS (Google Meet / Calendar)
// ============================================================

function getMeetingInstanceKey(event) {
  const explicit = event.metadata?.meetingInstanceIdHash || event.metadata?.meetingIdHash;
  if (explicit) return String(explicit);
  const externalId = String(event.externalId || '');
  // Older Outlook rows append the attendee's Mongo ObjectId to a shared event id.
  return externalId.replace(/-[a-f0-9]{24}$/i, '') || String(event._id || '');
}

function getEventDurationMinutes(event) {
  if ((event.metadata?.durationMinutes || 0) > 0) return event.metadata.durationMinutes;
  if (event.metadata?.startTime && event.metadata?.endTime) {
    const duration =
      (new Date(event.metadata.endTime) - new Date(event.metadata.startTime)) / (1000 * 60);
    return duration > 0 ? duration : 0;
  }
  return 0;
}

function meetingStartsInWindow(events, date) {
  // Include all calendar/meeting sources: Google Calendar, Microsoft Outlook, Meet
  const meetEvents = events.filter(
    (e) =>
      e.source === 'meet' ||
      e.source === 'calendar' ||
      e.source === 'google-calendar' ||
      e.source === 'microsoft-outlook' ||
      e.eventType === 'meeting'
  );

  const window7dStart = new Date(date);
  window7dStart.setDate(window7dStart.getDate() - 6);
  const events7d = meetEvents.filter((e) => new Date(e.timestamp) >= window7dStart);

  // Meeting count and duration — support both legacy (meet_started) and core adapters (meeting)
  const seen = new Set();
  return events7d.filter((e) => {
    if (e.eventType !== 'meet_started' && e.eventType !== 'meeting') return false;
    if (
      e.metadata?.isCancelled === true ||
      e.metadata?.isAllDay === true ||
      e.metadata?.isFreeCalendarEvent === true ||
      e.metadata?.attendeeResponseStatus === 'declined'
    ) return false;
    const key = `${String(e.actorUserId || 'aggregate')}:${getMeetingInstanceKey(e)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function summarizeMeetingTransitions(meetingStarts) {
  const meetingCount7d = new Set(meetingStarts.map(getMeetingInstanceKey)).size;

  // New calendar rows are attendee-expanded. For legacy aggregate rows, use the
  // recorded internal-attendee count and conservatively assume one observed attendee.
  const meetingDurationTotalHours7d =
    meetingStarts.reduce((sum, event) => {
      const duration = getEventDurationMinutes(event);
      const participantWeight = event.actorUserId
        ? 1
        : Math.max(1, Number(event.metadata?.internalAttendeeCount) || 0);
      return sum + duration * participantWeight;
    }, 0) / 60;

  // Back-to-back pressure is a person-level condition. Never join one employee's
  // calendar event to another employee's next event.
  const meetingsByActor = new Map();
  meetingStarts.forEach((event) => {
    if (!event.actorUserId) return;
    const actorId = String(event.actorUserId);
    if (!meetingsByActor.has(actorId)) meetingsByActor.set(actorId, new Map());
    meetingsByActor.get(actorId).set(getMeetingInstanceKey(event), {
      start: new Date(event.metadata?.startTime || event.timestamp),
      end: new Date(
        event.metadata?.endTime ||
          new Date(event.timestamp).getTime() + getEventDurationMinutes(event) * 60 * 1000
      ),
    });
  });

  const gaps = [];
  let backToBackMeetingBlocks = 0, transitionContributors = 0;
  for (const actorMeetings of meetingsByActor.values()) {
    // Equal starts are simultaneous. Place the latest end last, so the next
    // transition cannot depend on the order in which the provider returned rows.
    const sortedMeetings = [...actorMeetings.values()].sort((a, b) => a.start - b.start || a.end - b.end);
    let busyUntil = +sortedMeetings[0].end;
    const before = backToBackMeetingBlocks;
    for (let i = 1; i < sortedMeetings.length; i++) {
      const gap = (sortedMeetings[i].start - busyUntil) / (1000 * 60);
      busyUntil = Math.max(busyUntil, +sortedMeetings[i].end);
      if (gap >= 0) gaps.push(gap);
      if (gap >= 0 && gap <= 5) backToBackMeetingBlocks++;
    }
    if (backToBackMeetingBlocks > before) transitionContributors++;
  }

  const avgGapBetweenMeetingsMins = mean(gaps) || 0;
  return {
    meetingInstanceCount7d: meetingCount7d,
    meetingParticipantHours7d: meetingDurationTotalHours7d,
    backToBackMeetingBlocks,
    transitionContributors,
    avgGapBetweenMeetingsMins,
  };
}

export function computeCalendarTransitionEvidence(events, date) {
  // The repair projection must not write privacy guard counts to stored metrics.
  const { transitionContributors: _private, ...evidence } = summarizeMeetingTransitions(meetingStartsInWindow(events, date));
  return evidence;
}

export function computeMeetingMetrics(events, date, workSchedule = {}, { includeGuardCounts = false } = {}) {
  const meetingStarts = meetingStartsInWindow(events, date);
  const {
    meetingInstanceCount7d: meetingCount7d,
    meetingParticipantHours7d: meetingDurationTotalHours7d,
    backToBackMeetingBlocks,
    transitionContributors,
    avgGapBetweenMeetingsMins,
  } = summarizeMeetingTransitions(meetingStarts);

  // Ad-hoc meetings
  const adHocMeetingCount7d = new Set(
    meetingStarts.filter((e) => e.metadata?.isAdHoc).map(getMeetingInstanceKey)
  ).size;
  const adHocMeetingRate7d = meetingCount7d > 0 ? adHocMeetingCount7d / meetingCount7d : 0;

  const meetingFragmentationIndex =
    avgGapBetweenMeetingsMins > 0 ? meetingCount7d * (60 / avgGapBetweenMeetingsMins) : 0;

  // External meetings
  const meetingsWithExternalParticipants = new Set(
    meetingStarts
      .filter(
        (e) => e.metadata?.isExternalParticipant || (e.metadata?.externalAttendeeCount || 0) > 0
      )
      .map(getMeetingInstanceKey)
  ).size;

  return {
    meetingDurationTotalHours7d,
    meetingParticipantHours7d: meetingDurationTotalHours7d,
    meetingCount7d,
    meetingInstanceCount7d: meetingCount7d,
    adHocMeetingCount7d,
    adHocMeetingRate7d,
    backToBackMeetingBlocks,
    ...(includeGuardCounts ? { transitionContributors } : {}),
    meetingFragmentationIndex,
    avgGapBetweenMeetingsMins,
    meetingsWithExternalParticipants,
    ...calculateObservedMeetingGaps(meetingStarts, workSchedule),
    recurringMeetingHours:
      meetingStarts.filter((e) => e.metadata?.isRecurring).reduce(
        (sum, e) => sum + getEventDurationMinutes(e), 0
      ) / 60,
    recurringMeetingBurden:
      meetingDurationTotalHours7d > 0
        ? meetingStarts.filter((e) => e.metadata?.isRecurring).reduce(
            (sum, e) => sum + getEventDurationMinutes(e), 0
          ) / 60 / meetingDurationTotalHours7d
        : null,
    afterHoursMeetingCount7d: new Set(
      meetingStarts
        .filter((e) =>
          isOutsideWorkingHours(e.metadata?.startTime || e.timestamp, workSchedule)
        )
        .map(getMeetingInstanceKey)
    ).size,
  };
}

// Observed gaps only: never infer free time before the first or after the
// last sampled meeting, and never interpret a gap as proven focus or rest.
function calculateObservedMeetingGaps(meetings, schedule) {
  const zone = schedule.timezone || 'UTC';
  const perDay = new Map();
  for (const event of meetings) {
    if (!event.actorUserId) continue;
    const start = new Date(event.metadata?.startTime || event.timestamp);
    const duration = getEventDurationMinutes(event);
    if (!Number.isFinite(start.getTime()) || duration <= 0) continue;
    const { year, month, day } = localDateParts(start, zone);
    const key = `${String(event.actorUserId)}:${year}-${month}-${day}`;
    if (!perDay.has(key)) perDay.set(key, []);
    perDay.get(key).push([start.getTime(), start.getTime() + duration * 60000]);
  }
  let availableMins = 0;
  let blocks = 0;
  let shortGaps = 0;
  let transitions = 0;
  let shortMeetings = 0;
  let daySpan = 0;
  for (const events of perDay.values()) {
    const sorted = events.sort((a, b) => a[0] - b[0]);
    let lastEnd = null;
    for (const [start, end] of sorted) {
      if (end - start < 30 * 60000) shortMeetings++;
      if (lastEnd !== null && start > lastEnd) {
        const startParts = localDateParts(new Date(lastEnd), zone);
        const endParts = localDateParts(new Date(start), zone);
        const localStart = Number(startParts.hour) * 60 + Number(startParts.minute);
        const localEnd = Number(endParts.hour) * 60 + Number(endParts.minute);
        const workStart = parseClock(schedule.workdayStart, 9 * 60);
        const workEnd = parseClock(schedule.workdayEnd, 17 * 60);
        // Bound a measured gap to the configured workday; overnight time
        // and weekends must never be counted as work availability.
        const workingGap =
          startParts.weekday === 'Sat' ||
          startParts.weekday === 'Sun' ||
          start - lastEnd > 24 * 3600000
            ? 0
            : Math.max(0, Math.min(localEnd, workEnd) - Math.max(localStart, workStart));
        if (workingGap > 0) {
          transitions++;
          if (workingGap < 30) shortGaps++;
          if (workingGap >= 90) {
            availableMins += workingGap;
            blocks++;
          }
        }
      }
      lastEnd = Math.max(lastEnd ?? end, end);
    }
    if (sorted.length > 1) daySpan += (lastEnd - sorted[0][0]) / 3600000;
  }
  return {
    focusTimeAvailabilityHours: perDay.size
      ? Number((availableMins / 60).toFixed(2))
      : null,
    focusTimeBlocks: blocks,
    calendarDaysObserved: perDay.size,
    calendarFragmentationScore: transitions
      ? Math.round((100 * shortGaps) / transitions)
      : null,
    calendarFragComponents: {
      shortMeetingCount: shortMeetings,
      sub30MinGaps: shortGaps,
      dailyMeetingSpanHours: Number(daySpan.toFixed(2)),
    },
  };
}

// ============================================================
// NOTION METRICS
// ============================================================

function computeNotionMetrics(events, date, historyEvents = events) {
  const notionEvents = events.filter((e) => e.source === 'notion');
  const notionHistoryEvents = historyEvents.filter((e) => e.source === 'notion');

  const window7dStart = new Date(date);
  window7dStart.setDate(window7dStart.getDate() - 6);
  const events7d = notionEvents.filter((e) => new Date(e.timestamp) >= window7dStart);

  // Edit churn (edits per page)
  const pageEdits = {};
  events7d
    .filter((e) => e.eventType === 'page_updated')
    .forEach((e) => {
      if (e.metadata?.pageIdHash) {
        pageEdits[e.metadata.pageIdHash] = (pageEdits[e.metadata.pageIdHash] || 0) + 1;
      }
    });
  const editChurn7d = mean(Object.values(pageEdits)) || 0;

  // High collaboration pages
  const highCollabPages7d = events7d.filter((e) => e.metadata?.collaboratorCount > 3).length;

  // Distinct pages edited per day
  const pagesPerDay = {};
  events7d.forEach((e) => {
    const day = new Date(e.timestamp).toISOString().split('T')[0];
    if (!pagesPerDay[day]) pagesPerDay[day] = new Set();
    if (e.metadata?.pageIdHash) pagesPerDay[day].add(e.metadata.pageIdHash);
  });
  const distinctPagesEditedPerDay = mean(Object.values(pagesPerDay).map((s) => s.size)) || 0;

  // A page is considered orphaned when it was created at least seven days ago
  // and has no later update in the available 30-day observation window. This
  // is a measurable proxy, not a claim about the page's business importance.
  const orphanCutoff = new Date(date);
  orphanCutoff.setDate(orphanCutoff.getDate() - 7);
  const createdPages = new Map();
  const updatedPages = new Set();
  notionHistoryEvents.forEach((event) => {
    const pageId = event.metadata?.pageIdHash;
    if (!pageId) return;
    const timestamp = new Date(event.timestamp);
    if (event.eventType === 'page_created' && timestamp <= orphanCutoff) {
      const existing = createdPages.get(pageId);
      if (!existing || timestamp < existing) createdPages.set(pageId, timestamp);
    }
    if (event.eventType === 'page_updated') updatedPages.add(pageId);
  });
  const orphanPages30d = [...createdPages.keys()].filter((pageId) => !updatedPages.has(pageId)).length;

  return {
    editChurn7d,
    orphanPages30d,
    highCollabPages7d,
    docChurnPerUser7d: editChurn7d, // simplified
    distinctPagesEditedPerDay,
  };
}

// ============================================================
// CRM METRICS (HubSpot/Pipedrive)
// ============================================================

function computeCRMMetrics(events, date) {
  const crmEvents = events.filter((e) => ['hubspot', 'pipedrive'].includes(e.source));

  const window7dStart = new Date(date);
  window7dStart.setDate(window7dStart.getDate() - 6);
  const events7d = crmEvents.filter((e) => new Date(e.timestamp) >= window7dStart);

  // Deals with multiple stage changes
  const dealStageChanges = {};
  events7d
    .filter((e) => e.eventType === 'deal_stage_changed')
    .forEach((e) => {
      if (e.metadata?.dealIdHash) {
        dealStageChanges[e.metadata.dealIdHash] =
          (dealStageChanges[e.metadata.dealIdHash] || 0) + 1;
      }
    });
  const dealsWithMultipleStageChanges7d = Object.values(dealStageChanges).filter(
    (c) => c > 2
  ).length;
  const totalDeals = Object.keys(dealStageChanges).length;
  const escalationRate7d = totalDeals > 0 ? dealsWithMultipleStageChanges7d / totalDeals : 0;

  // Close date slips
  const closeDateEvents = events7d.filter((e) => e.eventType === 'deal_close_date_changed');
  const closeDateSlips7d = closeDateEvents.length;
  const closeDateSlipRate7d = totalDeals > 0 ? closeDateSlips7d / totalDeals : 0;

  // Handoff spike: CRM stage changes followed by task creation within 48h.
  // This is a count of observable handoffs, not a claim about why the task
  // was created.
  const stageChanges = events7d.filter((e) => e.eventType === 'deal_stage_changed');
  const taskCreations = events7d.filter(
    (e) => ['jira', 'asana'].includes(e.source) && e.eventType === 'task_created'
  );
  const handoffSpike48h = stageChanges.reduce((count, stageChange) => {
    const stageTime = new Date(stageChange.timestamp).getTime();
    const hasFollowUpTask = taskCreations.some((task) => {
      const taskTime = new Date(task.timestamp).getTime();
      return taskTime >= stageTime && taskTime <= stageTime + 48 * 60 * 60 * 1000;
    });
    return count + (hasFollowUpTask ? 1 : 0);
  }, 0);

  // Tickets
  const ticketsCreated7d = events7d.filter((e) => e.eventType === 'ticket_created').length;

  return {
    dealsWithMultipleStageChanges7d,
    escalationRate7d,
    closeDateSlips7d,
    closeDateSlipRate7d,
    handoffSpike48h,
    ticketsCreated7d,
  };
}

// ============================================================
// BASECAMP METRICS
// ============================================================

function computeBasecampMetrics(events, date) {
  const basecampEvents = events.filter((e) => e.source === 'basecamp');

  const window7dStart = new Date(date);
  window7dStart.setDate(window7dStart.getDate() - 6);
  const events7d = basecampEvents.filter((e) => new Date(e.timestamp) >= window7dStart);

  const postsCreated7d = events7d.filter((e) => e.eventType === 'post_created').length;
  const todosCreated7d = events7d.filter((e) => e.eventType === 'todo_created').length;
  const todosCompleted7d = events7d.filter((e) => e.eventType === 'todo_completed').length;

  // Response gaps
  const responseGaps = events7d
    .filter((e) => e.metadata?.responseGapSeconds > 0)
    .map((e) => e.metadata.responseGapSeconds);
  const responseGapMedian = median(responseGaps) || 0;

  // Unanswered posts (posts without comments) - simplified
  const unansweredPostRate7d =
    postsCreated7d > 0
      ? Math.max(
          0,
          1 - events7d.filter((e) => e.eventType === 'comment_added').length / postsCreated7d
        )
      : 0;

  return {
    postsCreated7d,
    todosCreated7d,
    todosCompleted7d,
    responseGapMedian,
    unansweredPostRate7d,
  };
}

// ============================================================
// MESSAGING METRICS (Slack / Microsoft Teams / Google Chat)
// ============================================================

function parseClock(value, fallback) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value || '');
  if (!match) return fallback;
  return Number(match[1]) * 60 + Number(match[2]);
}

// Retain only the last requested zone. A weekly run normally uses one zone
// for thousands of rows, and each new ICU formatter allocates native memory.
let lastTimezone;
let lastFormatter;

function localDateParts(date, timezone) {
  if (timezone !== lastTimezone || !lastFormatter) {
    const options = {
      year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    };
    try {
      lastFormatter = new Intl.DateTimeFormat('en-US', { ...options, timeZone: timezone });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      lastFormatter = new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' });
    }
    lastTimezone = timezone;
  }
  return Object.fromEntries(lastFormatter.formatToParts(date).map((part) => [part.type, part.value]));
}

export function isOutsideWorkingHours(timestamp, workSchedule = {}) {
  const parts = localDateParts(new Date(timestamp), workSchedule.timezone || 'UTC');
  const localMinutes = Number(parts.hour) * 60 + Number(parts.minute);
  const start = parseClock(workSchedule.workdayStart, 9 * 60);
  const end = parseClock(workSchedule.workdayEnd, 17 * 60);
  const isWeekend = parts.weekday === 'Sat' || parts.weekday === 'Sun';
  return isWeekend || localMinutes < start || localMinutes >= end;
}

export function computeMessagingMetrics(events, date, workSchedule = {}) {
  // A Teams call or meeting is not a message, even when the provider is
  // a messaging platform. Count observed message events only.
  const messagingEvents = events.filter((e) => e.eventType === 'message');

  const window7dStart = new Date(date);
  window7dStart.setDate(window7dStart.getDate() - 6);
  const events7d = messagingEvents.filter((e) => new Date(e.timestamp) >= window7dStart);

  const messageCount7d = events7d.length;
  const daysInWindow = 7;
  const messagesPerDay = messageCount7d / daysInWindow;

  const afterHoursMessageCount = events7d.filter((e) =>
    isOutsideWorkingHours(e.timestamp, workSchedule)
  ).length;
  const afterHoursMessageRatio = messageCount7d > 0 ? afterHoursMessageCount / messageCount7d : 0;

  // Unique channels/conversations
  const channels = new Set();
  for (const e of events7d) {
    // Messaging adapters intentionally store hashed conversation identifiers,
    // not channel names or message content. Count one identifier per event.
    const conversation =
      e.metadata?.channelHash ||
      e.metadata?.channel ||
      e.metadata?.conversationId ||
      e.metadata?.channelName;
    if (conversation) channels.add(conversation);
  }
  const uniqueChannels7d = channels.size;

  // Which platforms contributed
  const messageSources = [...new Set(events7d.map((e) => e.source))];

  return {
    messageCount7d,
    messagesPerDay,
    afterHoursMessageCount,
    afterHoursMessageRatio,
    uniqueChannels7d,
    messageSources,
  };
}

// ============================================================
// CATEGORY-KING COMPOSITE METRICS
// ============================================================

function computeCompositeMetrics(taskMetrics, emailMetrics, meetingMetrics, crmMetrics, baseline) {
  // A) CVIR - Completion vs Interruption Ratio
  // CVIR = completed_tasks_7d / (interrupt_events_7d + 1)
  const interruptEvents7d =
    (meetingMetrics.adHocMeetingCount7d || 0) +
    Math.floor((emailMetrics.emailReceived7d || 0) / 10); // email spikes proxy
  const cvir = (taskMetrics.tasksCompleted7d || 0) / (interruptEvents7d + 1);

  // Compare the current rolling CVIR with the trailing daily median. A missing
  // baseline is represented as null rather than a fabricated zero.
  const cvirTrend7d =
    Number.isFinite(baseline.cvirMedian) ? cvir - baseline.cvirMedian : null;

  // B) RCI - Recovery Collapse Index
  // RCI = z(back_to_back) + z(after_hours_ratio) + z(1/avg_gap)
  const backToBackZ = computeRobustZ(
    meetingMetrics.backToBackMeetingBlocks || 0,
    baseline.backToBackBlocksMedian || 0,
    baseline.backToBackBlocksMAD || 1
  );

  const afterHoursZ = computeRobustZ(
    emailMetrics.afterHoursSentRatio || 0,
    baseline.afterHoursSentRatioMedian || 0,
    baseline.afterHoursSentRatioMAD || 0.1
  );

  const gapInverse =
    meetingMetrics.avgGapBetweenMeetingsMins > 0
      ? 60 / meetingMetrics.avgGapBetweenMeetingsMins
      : 0;
  const gapInverseZ = computeRobustZ(gapInverse, 0.5, 0.3);

  const rciRaw = backToBackZ + afterHoursZ + gapInverseZ;
  const rci = clampSeverity(rciRaw);

  // C) WAP - Work Aging Pressure
  // WAP = z(avg_task_age) + z(wip_growth) + z(overdue_growth)
  const taskAgeZ = computeRobustZ(
    taskMetrics.avgTaskAgeDays || 0,
    baseline.avgTaskAgeDaysMedian || 0,
    baseline.avgTaskAgeDaysMAD || 1
  );

  const wipGrowthZ = computeRobustZ(
    taskMetrics.wipGrowth7d || 0,
    0, // baseline is 0 growth
    5 // assume 5 is typical MAD
  );

  const overdueGrowthZ = computeRobustZ(taskMetrics.overdueGrowth7d || 0, 0, 3);

  const wapRaw = taskAgeZ + wipGrowthZ + overdueGrowthZ;
  const wap = clampSeverity(wapRaw);

  // D) PIS - Pressure Injection Score
  // PIS = z(CRM_escalation_rate) + z(handoff_spike)
  const escalationZ = computeRobustZ(
    crmMetrics.escalationRate7d || 0,
    baseline.escalationRate7dMedian || 0,
    baseline.escalationRate7dMAD || 0.1
  );

  const handoffZ = computeRobustZ(crmMetrics.handoffSpike48h || 0, 0, 2);

  const pisRaw = escalationZ + handoffZ;
  const pis = clampSeverity(pisRaw);

  return {
    interruptEvents7d,
    cvir,
    cvirTrend7d,
    rci,
    rciComponents: {
      backToBackZ,
      afterHoursZ,
      gapInverseZ,
    },
    wap,
    wapComponents: {
      taskAgeZ,
      wipGrowthZ,
      overdueGrowthZ,
    },
    pis,
    pisComponents: {
      escalationZ,
      handoffZ,
    },
  };
}

// ============================================================
// BASELINE COMPUTATION
// ============================================================

async function getTrailingBaseline(orgId, teamId, userId, date, days, version) {
  const startDate = new Date(date);
  startDate.setDate(startDate.getDate() - days);

  const query = {
    orgId,
    date: { $gte: startDate, $lt: date },
  };
  query.teamId=teamId||null;
  query.userId=userId||null;
  query.calculationWindowVersion=version;

  const historicalMetrics = await IntegrationMetricsDaily.find(query).sort({ date: -1 }).lean();

  if (historicalMetrics.length === 0) {
    return {}; // No baseline data yet
  }

  // Compute medians and MADs for key metrics
  const wipOpenTasks = historicalMetrics.map((m) => m.wipOpenTasks || 0);
  const avgTaskAgeDays = historicalMetrics.map((m) => m.avgTaskAgeDays || 0);
  const tasksCompleted7d = historicalMetrics.map((m) => m.tasksCompleted7d || 0);
  const afterHoursSentRatio = historicalMetrics.map((m) => m.afterHoursSentRatio || 0);
  const replyLatencyMedian = historicalMetrics.map((m) => m.replyLatencyMedian7d || 0);
  const backToBackBlocks = historicalMetrics.map((m) => m.backToBackMeetingBlocks || 0);
  const escalationRate = historicalMetrics.map((m) => m.escalationRate7d || 0);
  const cvir = historicalMetrics
    .map((m) => m.cvir)
    .filter((value) => Number.isFinite(value));

  return {
    wipOpenTasksMedian: median(wipOpenTasks),
    wipOpenTasksMAD: mad(wipOpenTasks),
    avgTaskAgeDaysMedian: median(avgTaskAgeDays),
    avgTaskAgeDaysMAD: mad(avgTaskAgeDays),
    tasksCompleted7dMedian: median(tasksCompleted7d),
    tasksCompleted7dMAD: mad(tasksCompleted7d),
    afterHoursSentRatioMedian: median(afterHoursSentRatio),
    afterHoursSentRatioMAD: mad(afterHoursSentRatio),
    replyLatencyMedianMedian: median(replyLatencyMedian),
    replyLatencyMedianMAD: mad(replyLatencyMedian),
    backToBackBlocksMedian: median(backToBackBlocks),
    backToBackBlocksMAD: mad(backToBackBlocks),
    escalationRate7dMedian: median(escalationRate),
    escalationRate7dMAD: mad(escalationRate),
    cvirMedian: cvir.length > 0 ? median(cvir) : null,
  };
}

// ============================================================
// HELPER FUNCTIONS
// ============================================================

function normalizeToUTC(date) {
  const d = new Date(date);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

function buildDataCoverage(connections) {
  const coverage = {
    jiraConnected: false,
    asanaConnected: false,
    gmailConnected: false,
    slackConnected: false,
    microsoftOutlookConnected: false,
    microsoftTeamsConnected: false,
    googleCalendarConnected: false,
    googleChatConnected: false,
    meetConnected: false,
    notionConnected: false,
    hubspotConnected: false,
    pipedriveConnected: false,
    basecampConnected: false,
    userMappingPercent: 0,
  };

  let totalMapped = 0;
  let totalUsers = 0;

  for (const conn of connections) {
    if (conn.status === 'connected') {
      const key = conn.integrationType.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
      coverage[`${key}Connected`] = true;
      totalMapped += conn.coverage?.mappedUsers || 0;
      totalUsers += conn.coverage?.totalUsers || 0;
    }
  }

  coverage.userMappingPercent = totalUsers > 0 ? Math.round((totalMapped / totalUsers) * 100) : 0;

  return coverage;
}

function calculateConfidence(dataCoverage, eventsCount) {
  let score = 0;

  // +25 for task management connected
  if (dataCoverage.jiraConnected || dataCoverage.asanaConnected) {
    score += 25;
  }

  // +25 for communication connected
  if (
    dataCoverage.gmailConnected ||
    dataCoverage.slackConnected ||
    dataCoverage.microsoftTeamsConnected ||
    dataCoverage.googleChatConnected
  ) {
    score += 25;
  }

  // +25 for calendar/meetings
  if (
    dataCoverage.meetConnected ||
    dataCoverage.microsoftOutlookConnected ||
    dataCoverage.googleCalendarConnected
  ) {
    score += 25;
  }

  // +15 for user mapping
  score += Math.min(15, dataCoverage.userMappingPercent * 0.15);

  // +10 for having enough events
  if (eventsCount > 100) {
    score += 10;
  } else if (eventsCount > 20) {
    score += 5;
  }

  return Math.min(100, Math.round(score));
}

/**
 * Compute robust z-score using MAD
 * robust_z = (value - median) / (MAD + epsilon)
 */
function computeRobustZ(value, median, mad) {
  const epsilon = 0.001;
  return (value - median) / (mad + epsilon);
}

/**
 * Convert robust-z to severity (0-100)
 * severity = clamp(50 + 15*robust_z, 0, 100)
 */
function clampSeverity(robustZ) {
  const raw = 50 + 15 * robustZ;
  return Math.max(0, Math.min(100, Math.round(raw)));
}

function median(arr) {
  if (!arr || arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function mean(arr) {
  if (!arr || arr.length === 0) return 0;
  return arr.reduce((sum, v) => sum + v, 0) / arr.length;
}

function mad(arr) {
  if (!arr || arr.length === 0) return 0;
  const med = median(arr);
  const deviations = arr.map((v) => Math.abs(v - med));
  return median(deviations);
}

function percentile(arr, p) {
  if (!arr || arr.length === 0) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  const index = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, index)];
}

// Sunday already holds a complete seven-day measurement for each scope.
// Summing seven overlapping windows multiplies activity and writing a second
// granularity to the same collection collides with its unique scope/day key.
export async function computeWeeklyRollups(orgId, now=new Date()) {
  const sunday=normalizeToUTC(now);
  sunday.setUTCDate(sunday.getUTCDate()-(sunday.getUTCDay() || 7));
  const records=await IntegrationMetricsDaily.find({
    orgId,date:sunday,userId:null,calculationWindowVersion:{$in:[LOCAL_WINDOW,UTC_WINDOW]}
  }).select('teamId date calculationWindowVersion meetingInstanceCount7d messageCount7d').lean();
  if (!records.some(r=>!r.teamId)) throw new Error('Missing completed organisation snapshot for '+sunday.toISOString().slice(0,10));
  return records;
}

function subtractDays(date, days) {
  const result = new Date(date);
  result.setDate(result.getDate() - days);
  return result;
}

export default {
  computeDailyMetrics,
  computeWeeklyRollups,
  computeRobustZ,
  clampSeverity,
  median,
  mad,
};
