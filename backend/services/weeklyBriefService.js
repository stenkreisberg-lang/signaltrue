import { supplement } from './v5/report.js';
import { publishable } from './v5/policy.js';
import {comparableRows} from './calendarEvidence.js';
import {sendWeeklyWithRetry} from './weeklyProviderRetry.js';
import {currentReportRecipients,verifyClaimRecipients} from './reportRecipients.js';
import WeeklyWorkReview from '../models/weeklyWorkReview.js';
import nodemailer from 'nodemailer';
import { Resend } from 'resend';
import Organization from '../models/organizationModel.js';
import User from '../models/user.js';
import BehavioralDriftIndex from '../models/behavioralDriftIndex.js';
import Team from '../models/team.js';
import WorkEvent from '../models/workEvent.js';
import IntegrationMetricsDaily from '../models/integrationMetricsDaily.js';
import Signal from '../models/signal.js';
import CategoryKingSignal from '../models/categoryKingSignal.js';
import CeoSummary from '../models/ceoSummary.js';
import CronLog from '../models/cronLog.js';
import WeeklyBriefDispatch from '../models/weeklyBriefDispatch.js';
import { buildBriefResponseUrl } from '../routes/briefResponse.js';
import WeekContext from '../models/weekContext.js';
import EngagementStrainWeekly from '../models/engagementStrainWeekly.js';
import IntegrationConnection from '../models/integrationConnection.js';
import TeamSizeGate from '../models/teamSizeGate.js';
import Intervention from '../models/intervention.js';
import BriefPrediction from '../models/briefPrediction.js';
import { generateWeeklyAIAnalysis } from './weeklyAIAnalysisService.js';
import { calculateTeamStatus, STATUS_LEVELS } from './escalationService.js';
import { upsertWeeklyBriefSnapshot, getLatestWeeklyBriefSnapshot } from './weeklyBriefSnapshotService.js';
import { getReportTrendSeries } from './reportTrendService.js';
import { renderVisualWeeklyEmail, renderVisualWeeklyEmailPackage } from './visualWeeklyEmailService.js';
import { buildWeeklyBriefEnvelope } from './weeklyBriefDeliveryEnvelope.js';
import { completedReportingWeek } from '../utils/reportingPeriods.js';
import { rollingBriefOrg, saveRollingBrief, getLatestRollingBrief } from './workPatternBrief28.js';
import { renderWorkPatternBrief28Email } from './workPatternBrief28Email.js';

import { evaluateCountComparability } from '../utils/periodComparability.js';
import {
  ACTIONABILITY,
  determineActionability,
  determineMetricReadiness,
  getForecastDisplayTier,
  validateWeeklyBriefConsistency,
} from './weeklyBriefEvidenceService.js';

// ─── Signal type presentation (same as in signals.js) ───
const SIGNAL_TYPE_PRESENTATION = {
  'meeting-load-spike': {
    family: 'Capacity Drift',
    businessTitle: 'Meeting load moved above baseline',
    whatItMeans:
      'Measured coordination time increased; the metadata does not show its value or cause.',
  },
  'after-hours-creep': {
    family: 'Capacity Drift',
    businessTitle: 'More activity occurred outside configured working hours',
    whatItMeans:
      'Confirm time zones, deadlines, leave, and working agreements before interpreting it.',
  },
  'focus-erosion': {
    family: 'Capacity Drift',
    businessTitle: 'Measured uninterrupted time declined',
    whatItMeans:
      'Calendar gaps became shorter or more distributed; output quality is not measured.',
  },
  'recovery-deficit': {
    family: 'Capacity Drift',
    businessTitle: 'Recovery time between workdays is shrinking',
    whatItMeans: 'The measured schedule leaves less time between work periods than the baseline.',
  },
  'context-switching': {
    family: 'Capacity Drift',
    businessTitle: 'Work patterns are becoming more fragmented',
    whatItMeans:
      'This metric rises when meetings leave more short gaps across the measured workday.',
  },
  'network-bottleneck': {
    family: 'Coordination Drift',
    businessTitle: 'Cross-team coordination is concentrated',
    whatItMeans:
      'A smaller contributor set carries more of the measured interface; validate role intent.',
  },
  'handoff-bottleneck': {
    family: 'Coordination Drift',
    businessTitle: 'Measured handoff activity increased',
    whatItMeans: 'Review whether the increase reflects planned delivery work or unclear ownership.',
  },
  'response-delay-increase': {
    family: 'Coordination Drift',
    businessTitle: 'Measured response time increased',
    whatItMeans:
      'The metadata does not establish overload, ownership quality, or communication quality.',
  },
  'message-volume-drop': {
    family: 'Cohesion Drift',
    businessTitle: 'Measured communication volume declined',
    whatItMeans:
      'This does not measure cohesion or disengagement; confirm whether workload, channel use, leave, or data coverage changed.',
  },
  'rework-churn': {
    family: 'Coordination Drift',
    businessTitle: 'More work is being revisited or reworked',
    whatItMeans:
      'Measured rework increased; review whether ownership, decisions, or workload changed.',
  },
  'sentiment-decline': {
    family: 'Cohesion Drift',
    businessTitle: 'A cohesion proxy moved below baseline',
    whatItMeans: 'This is an internal proxy, not sentiment or a direct reading of emotion.',
  },
  'meeting-exclusion': {
    family: 'Culture Drift',
    businessTitle: 'Meeting participation is uneven',
    whatItMeans:
      'Measured meeting participation is uneven; confirm how decisions and context are shared.',
  },
  'peripheral-member': {
    family: 'Culture Drift',
    businessTitle: 'Measured network participation is uneven',
    whatItMeans:
      'Measured network participation is lower for part of the team; confirm whether that matches role expectations.',
  },
  'hybrid-response-gap': {
    family: 'Culture Drift',
    businessTitle: 'Measured response time differs by work arrangement',
    whatItMeans:
      'Validate role, time-zone, and channel differences before interpreting the pattern as inclusion.',
  },
  'fading-voice': {
    family: 'Culture Drift',
    businessTitle: 'Measured participation declined over time',
    whatItMeans: 'Participation changed relative to baseline; validate the context before acting.',
  },
};

// ─── CK signal type labels ───
const CK_SIGNAL_LABELS = {
  execution_stagnation: {
    label: 'Execution Stagnation',
    family: 'Coordination',
    rec: 'Review task backlogs and unblock stalled items. Consider a focused sprint reset.',
  },
  rework_spiral: {
    label: 'Rework Spiral',
    family: 'Coordination',
    rec: 'Audit the last 3 items that were reopened. Look for unclear requirements or rushed handoffs.',
  },
  overcommitment_risk: {
    label: 'Commitment Load Deviation',
    family: 'Capacity',
    rec: 'Reduce WIP limits and defer new commitments until current work is shipped.',
  },
  wip_overload: {
    label: 'WIP Overload',
    family: 'Capacity',
    rec: 'Cap active tasks per person at 3. Move everything else to a "next up" column.',
  },
  boundary_erosion: {
    label: 'After-Hours Pattern',
    family: 'Capacity',
    rec: 'Enforce no-meeting blocks and limit after-hours notifications. Model healthy boundaries from leadership.',
  },
  panic_coordination: {
    label: 'Coordination Spike',
    family: 'Coordination',
    rec: 'Identify what triggered the coordination spike. Establish a calmer escalation path for next time.',
  },
  meeting_fatigue: {
    label: 'Meeting Load Deviation',
    family: 'Capacity',
    rec: 'Cancel the lowest-value recurring meeting this week. Shorten default meeting durations to 25/50 min.',
  },
  response_drift: {
    label: 'Response Drift',
    family: 'Coordination',
    rec: 'Check if key people are overloaded. Set explicit response-time norms for different channels.',
  },
  decision_churn: {
    label: 'Decision Churn',
    family: 'Coordination',
    rec: 'Identify decisions that keep getting revisited. Assign a single decision owner with a deadline.',
  },
  documentation_decay: {
    label: 'Documentation Decay',
    family: 'Cohesion',
    rec: 'Schedule 1 hour of documentation cleanup. Archive stale pages and update key docs.',
  },
  cognitive_overload: {
    label: 'Context-Switching Load',
    family: 'Capacity',
    rec: 'Reduce context-switching by batching similar work. Protect 2-hour deep-work blocks.',
  },
  external_pressure_injection: {
    label: 'External Pressure Injection',
    family: 'External',
    rec: 'Buffer the team from raw client urgency. Filter and prioritize external requests before routing.',
  },
  escalation_cascade: {
    label: 'Escalation Cascade',
    family: 'Coordination',
    rec: 'Review escalation triggers. Empower front-line decision-making where possible.',
  },
  handoff_spike: {
    label: 'Handoff Spike',
    family: 'Coordination',
    rec: 'Clarify handoff protocols. Assign clear "last responsible person" for each workflow stage.',
  },
  recovery_collapse: {
    label: 'Sustained Recovery Deviation',
    family: 'Capacity',
    rec: 'Review the direct after-hours and calendar metrics, confirm context, and test one recovery-window adjustment.',
  },
  work_aging_pressure: {
    label: 'Work Aging Pressure',
    family: 'Coordination',
    rec: 'Old work is piling up. Triage and close stale items. Focus energy on finishing, not starting.',
  },
  systemic_overload: {
    label: 'Multiple Load Deviations',
    family: 'Capacity',
    rec: 'Multiple internal review rules fired. Leadership should verify the direct metrics before changing scope.',
  },
  passive_disengagement: {
    label: 'Participation Decline',
    family: 'Cohesion',
    rec: 'Validate whether participation moved to another channel or changed by role before choosing a team-level response.',
  },
  async_breakdown: {
    label: 'Async Pattern Deviation',
    family: 'Coordination',
    rec: 'Review response and reciprocity metadata, then test explicit response-time norms if the team confirms friction.',
  },
};

// Configure nodemailer (update with real SMTP in production)
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST || 'smtp.example.com',
  port: process.env.SMTP_PORT ? parseInt(process.env.SMTP_PORT) : 587,
  secure: false,
  auth: {
    user: process.env.SMTP_USER || 'user@example.com',
    pass: process.env.SMTP_PASS || 'password',
  },
});

// ─── Helper functions ───
function pct(curr, prev) {
  if (prev == null || prev === 0) return curr > 0 ? '+100%' : '0%';
  const d = Math.round(((curr - prev) / prev) * 100);
  return (d > 0 ? '+' : '') + d + '%';
}
function pctChangeLabel(curr, prev) {
  if (prev == null || prev === 0) return curr > 0 ? '↑ new' : '—';
  const d = Math.round(((curr - prev) / prev) * 100);
  return d > 0 ? `↑ ${d}%` : d < 0 ? `↓ ${Math.abs(d)}%` : '→ same';
}
function pctChangeLabelSafe(curr, prev, { minBase = 1, minDelta = 0.05 } = {}) {
  if (curr == null || prev == null) return '—';
  const delta = curr - prev;
  if (Math.abs(delta) < minDelta) return '→ same';
  if (Math.abs(prev) < minBase) {
    return Math.abs(curr) < minBase ? 'low volume' : curr > prev ? '↑ new' : '↓ to low';
  }
  if (Math.abs(delta / prev) > 5) return 'Source coverage / baseline needs review';
  return pctChangeLabel(curr, prev);
}
function trendIcon(curr, prev, higherIsBad = true) {
  if (curr === prev || (curr === 0 && prev === 0)) return 'Neutral';
  if (higherIsBad) return curr > prev ? 'Review' : 'Intended';
  return curr > prev ? 'Intended' : 'Review';
}
function fmtNum(n, decimals = 0) {
  if (n == null || isNaN(n)) return '—';
  if (n > 0 && Number(n).toFixed(decimals) === Number(0).toFixed(decimals)) {
    return decimals > 0 ? `<${(1 / Math.pow(10, decimals)).toFixed(decimals)}` : '<1';
  }
  return Number(n).toFixed(decimals);
}
function avgField(arr, field) {
  const vals = arr.map((m) => m[field]).filter((v) => v != null && !isNaN(v));
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
}
function isOrgMetricRecord(record) {
  return !record.teamId;
}
function chooseOrgMetricRecords(records) {
  const orgRecords = records.filter(isOrgMetricRecord);
  return orgRecords.length > 0 ? orgRecords : records;
}
function chooseLatestMetricRecords(records) {
  const preferred = chooseOrgMetricRecords(records);
  if (preferred.some(isOrgMetricRecord)) {
    return [...preferred].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 1);
  }
  const latestByTeam = new Map();
  [...preferred]
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .forEach((record) => {
      const key = String(record.teamId || 'unassigned');
      if (!latestByTeam.has(key)) latestByTeam.set(key, record);
    });
  return [...latestByTeam.values()];
}
function chooseWeeklyMetricSnapshots(records) {
  const preferred = chooseOrgMetricRecords(records);
  const snapshots = new Map();
  [...preferred]
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .forEach((record) => {
      const date = new Date(record.date);
      const day = date.getUTCDay() || 7;
      const monday = new Date(
        Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
      );
      monday.setUTCDate(monday.getUTCDate() - day + 1);
      const key = `${monday.toISOString().slice(0, 10)}:${record.teamId || 'org'}`;
      if (!snapshots.has(key)) snapshots.set(key, record);
    });
  return [...snapshots.values()];
}

// Catch-all buckets ("Unassigned", "General", "Other") are not real teams and
// must never be scored or presented as team-level insight.
const CATCH_ALL_TEAM_RE = /^(unassigned|general|other|default|no[ -]?team)$/i;
export function isCatchAllTeam(name) {
  return CATCH_ALL_TEAM_RE.test(String(name || '').trim());
}

function roundValue(value, decimals = 1) {
  if (value == null || Number.isNaN(Number(value))) return null;
  const factor = 10 ** decimals;
  return Math.round(Number(value) * factor) / factor;
}

function metricRow({
  key,
  label,
  current,
  previous,
  baseline,
  unit,
  decimals = 1,
  higherIsBetter = false,
  available = true,
  measurementType = 'derived',
  note,
  readiness = null,
  numerator = null,
  denominator = null,
  display = null,
  statusKey = null,
  comparison = { comparable: true, reason: null },
}) {
  const safeCurrent = available ? roundValue(current, decimals) : null;
  const safePrevious = available ? roundValue(previous, decimals) : null;
  const safeBaseline = available ? roundValue(baseline, decimals) : null;
  let direction = 'neutral';
  if (available && comparison?.comparable !== false &&
      safeCurrent != null && safePrevious != null && safeCurrent !== safePrevious) {
    const improved = higherIsBetter ? safeCurrent > safePrevious : safeCurrent < safePrevious;
    direction = improved ? 'intended' : 'review';
  }
  const changePct =
    available && comparison?.comparable !== false &&
      safePrevious != null && safePrevious !== 0 && safeCurrent != null
      ? roundValue(((safeCurrent - safePrevious) / Math.abs(safePrevious)) * 100, 0)
      : null;

  return {
    key,
    label,
    current: safeCurrent,
    previous: safePrevious,
    baseline: safeBaseline,
    unit,
    available,
    direction,
    changePct,
    comparisonReason: comparison?.comparable === false ? comparison.reason : null,
    higherIsBetter,
    measurementType,
    note,
    readiness,
    numerator,
    denominator,
    display,
    statusKey,
  };
}

function serializeIntegration(connection, staleConnectors) {
  const stale = staleConnectors.some((item) => String(item._id) === String(connection._id));
  return {
    type: connection.integrationType,
    status: stale ? 'stale' : connection.status,
    mappedUsers: connection.coverage?.mappedUsers ?? null,
    totalUsers: connection.coverage?.totalUsers ?? null,
    lastSyncAt: connection.sync?.lastSyncAt || null,
  };
}

function serializeTeamReadiness(item) {
  return {
    teamId: String(item.team?._id || ''),
    teamName: item.team?.name || 'Team',
    members: item.memberCount,
    mappedActiveUsers: item.activeUsers,
    mappedEvents: item.events,
    status: item.status,
    reason: item.reason,
  };
}

async function persistSnapshot({ org, periodStart, periodEnd, reportMode, payload }) {
  const validated = validateWeeklyBriefConsistency(payload);
  if (!validated.valid) {
    console.error('[WeeklyBrief] Consistency diagnostics', JSON.stringify(validated.diagnostics));
    // Incorrect measurements must not be delivered as a fresh report.
    throw new Error('Weekly report consistency validation failed; delivery blocked.');
  }
  validated.brief.dataQuality = {
    ...(validated.brief.dataQuality || {}),
    consistencyDiagnostics: validated.diagnostics,
  };
  // Never swallow persistence errors or use an older snapshot as a fallback.
  await upsertWeeklyBriefSnapshot({
    orgId: org._id, orgName: org.name, periodStart, periodEnd, reportMode,
    // A completed week ends at periodEnd, but the report was generated now.
    // Do not mark a newly validated report stale just because the week closed earlier.
    generatedAt: new Date(), payload: { ...validated.brief, reportTimeZone: org.settings?.timezone || 'UTC', reportLanguage: org.settings?.reportLanguage || (org.settings?.timezone === 'Europe/Tallinn' ? 'et' : 'en') },
  });
}

const STALE_SYNC_DAYS = 7;

/**
 * Data sanity layer: detect broken ingestion BEFORE any narrative is generated.
 * A metric that collapses to zero while its 6-week average is materially non-zero
 * is almost always a pipeline failure, not a behavior change — declare it, never
 * interpret it as "healthy improvement".
 */
export function detectDataAnomalies({
  tw,
  sixWeekAvg,
  twMessages,
  sixWeekRawAvg,
  integrationConnections,
  now,
}) {
  const anomalies = [];
  const suspectMetrics = new Set();

  // Stale connectors: status says connected but nothing synced for > STALE_SYNC_DAYS
  const staleConnectors = (integrationConnections || []).filter((conn) => {
    if (conn.status !== 'connected') return false;
    const last = conn.sync?.lastSyncAt ? new Date(conn.sync.lastSyncAt) : null;
    return !last || (now - last) / (1000 * 60 * 60 * 24) > STALE_SYNC_DAYS;
  });
  for (const conn of staleConnectors) {
    const last = conn.sync?.lastSyncAt
      ? new Date(conn.sync.lastSyncAt).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
        })
      : 'never';
    anomalies.push({
      kind: 'stale_connector',
      metric: null,
      text: `${conn.integrationType} shows status "connected" but last synced ${last === 'never' ? 'never' : `on ${last}`}. Data from this source is missing or stale — metrics that depend on it are unreliable this week.`,
    });
  }

  // Message flow collapse: messaging source connected but volume near zero vs history
  if (sixWeekRawAvg.messages >= 5 && twMessages <= Math.max(1, sixWeekRawAvg.messages * 0.1)) {
    anomalies.push({
      kind: 'message_collapse',
      metric: 'messages',
      text: `Message volume collapsed to ${twMessages} this week vs a 6-week average of ${Math.round(sixWeekRawAvg.messages)}. This pattern indicates a broken or stale messaging sync, not a real behavior change.`,
    });
    suspectMetrics.add('messages');
    suspectMetrics.add('afterHours');
  }

  // After-hours collapse to exactly zero while history is materially non-zero
  if ((tw.afterHoursRatio || 0) === 0 && (sixWeekAvg.afterHoursRatio || 0) > 0.1) {
    anomalies.push({
      kind: 'after_hours_collapse',
      metric: 'afterHours',
      text: `After-hours messaging reads 0% this week against a 6-week average of ${Math.round(sixWeekAvg.afterHoursRatio * 100)}%. A drop to exactly zero is almost certainly a data capture issue — do not read this as a healthy improvement.`,
    });
    suspectMetrics.add('afterHours');
  }

  // Focus time never measured: zero across current week AND history means the
  // metric is not being computed — report as unmeasured, not as a finding.
  if ((tw.focusTimeAvailability || 0) === 0 && (sixWeekAvg.focusTimeAvailability || 0) === 0) {
    suspectMetrics.add('focusTime');
  }

  return { anomalies, suspectMetrics, staleConnectors };
}

/** Extract a gradable metric value for prediction grading. */
function predictionMetricValue(metric, ctx) {
  switch (metric) {
    case 'meetings':
      return ctx.twMeetings;
    case 'messages':
      return ctx.twMessages;
    case 'meetingHours':
      return ctx.tw.meetingHours;
    case 'afterHoursRatioPct':
      return Math.round((ctx.tw.afterHoursRatio || 0) * 100);
    case 'focusTimeAvailability':
      return ctx.tw.focusTimeAvailability;
    default:
      return null;
  }
}

const PREDICTION_METRIC_LABELS = {
  meetings: 'meeting count',
  messages: 'team messages',
  meetingHours: 'meeting hours per person',
  afterHoursRatioPct: 'after-hours messaging share',
  focusTimeAvailability: 'uninterrupted time (hrs)',
};

// ─── Styles ───
const S = {
  card: 'background:#ffffff; border:1px solid #dbe3ef; border-radius:12px; padding:22px 24px; margin-bottom:18px;',
  cardAlert: (color) =>
    `background:#ffffff; border:1px solid #dbe3ef; border-top:4px solid ${color}; border-radius:12px; padding:18px 20px; margin-bottom:14px;`,
  h2: 'color:#0f172a; font-size:22px; font-weight:750; margin:0 0 4px 0; letter-spacing:-.2px;',
  h3: 'color:#0f172a; font-size:15px; font-weight:800; margin:24px 0 14px 0; text-transform:uppercase; letter-spacing:.8px;',
  h4: 'color:#334155; font-size:14px; font-weight:750; margin:18px 0 8px 0;',
  p: 'color:#334155; font-size:14px; line-height:1.65; margin:0 0 8px 0;',
  pSmall: 'color:#64748b; font-size:12px; line-height:1.55; margin:4px 0;',
  badge: (bg, color) =>
    `display:inline-block; background:${bg}; color:${color}; font-size:11px; font-weight:750; padding:4px 9px; border-radius:999px; margin-right:6px; text-transform:uppercase; letter-spacing:.35px;`,
  table: 'border-collapse:collapse; width:100%; font-family:sans-serif; font-size:13px;',
  th: 'text-align:left; padding:9px 10px; border-bottom:1px solid #cbd5e1; color:#64748b; font-size:11px; text-transform:uppercase; letter-spacing:0.7px;',
  thR: 'text-align:right; padding:9px 10px; border-bottom:1px solid #cbd5e1; color:#64748b; font-size:11px; text-transform:uppercase; letter-spacing:0.7px;',
  td: 'padding:8px 10px; border-bottom:1px solid #edf2f7; color:#334155;',
  tdR: 'text-align:right; padding:8px 10px; border-bottom:1px solid #edf2f7; color:#334155;',
  tdBold:
    'text-align:right; padding:8px 10px; border-bottom:1px solid #edf2f7; font-weight:750; color:#0f172a;',
  divider: 'border:0; border-top:1px solid #e2e8f0; margin:24px 0;',
  recBox:
    'background:#f8fafc; border:1px solid #dbe3ef; border-radius:10px; padding:13px 15px; margin:8px 0;',
  warnBox:
    'background:#fff8ed; border:1px solid #fed7aa; border-radius:10px; padding:13px 15px; margin:8px 0;',
  alertBox:
    'background:#fef2f2; border:1px solid #fecaca; border-radius:10px; padding:13px 15px; margin:8px 0;',
};

// ─── Manager Discussion Prompt Generator ───
function generateManagerPrompts({ tw, lw, sixWeekAvg, orgStatus, teamBDIData, twSignals }) {
  const prompts = [];

  // Meeting load prompts
  if (tw.meetingHours > 0) {
    if (sixWeekAvg.meetingHours > 0 && tw.meetingHours > sixWeekAvg.meetingHours * 1.15) {
      prompts.push(
        `Meeting participant-hours per person are ${fmtNum(tw.meetingHours, 1)}h this week versus a ${fmtNum(sixWeekAvg.meetingHours, 1)}h six-week baseline. Which change explains the increase, and which recurring meeting should be reviewed first?`
      );
    }
    if (lw.meetingHours > 0 && tw.meetingHours > lw.meetingHours * 1.2) {
      prompts.push(
        `Meeting hours jumped ${Math.round(((tw.meetingHours - lw.meetingHours) / lw.meetingHours) * 100)}% this week. Was this driven by a specific project, or is coordination overhead growing?`
      );
    }
  }

  // Back-to-back prompts
  if (sixWeekAvg.backToBack > 0 && tw.backToBack > sixWeekAvg.backToBack * 1.15) {
    prompts.push(
      `Back-to-back meeting blocks per person rose to ${fmtNum(tw.backToBack, 1)} from a ${fmtNum(sixWeekAvg.backToBack, 1)} six-week baseline. What created the clustering, and where could a transition gap be tested?`
    );
  }

  // After-hours prompts
  const afterHoursPct = Math.round((tw.afterHoursRatio || 0) * 100);
  if (sixWeekAvg.afterHoursRatio > 0 && tw.afterHoursRatio > sixWeekAvg.afterHoursRatio + 0.05) {
    prompts.push(
      `${afterHoursPct}% of messages were sent outside the configured schedule, above the ${Math.round(sixWeekAvg.afterHoursRatio * 100)}% six-week baseline. Did deadlines, time zones, or working agreements change?`
    );
  }

  // Focus time prompts
  if (
    tw.focusTimeAvailability &&
    sixWeekAvg.focusTimeAvailability > 0 &&
    tw.focusTimeAvailability < sixWeekAvg.focusTimeAvailability * 0.85
  ) {
    prompts.push(
      `Measured uninterrupted time fell to ${fmtNum(tw.focusTimeAvailability, 1)}h per person from a ${fmtNum(sixWeekAvg.focusTimeAvailability, 1)}h six-week baseline. Which calendar change best explains the drop?`
    );
  }

  // Communication drop
  if (lw.messages > 0 && tw.messages < lw.messages * 0.75) {
    prompts.push(
      `Team messaging dropped significantly. Was this a planned quiet week, a channel change, or a connector coverage issue?`
    );
  }

  // Drift state prompts
  const driftingTeams = teamBDIData.filter((t) =>
    ['Early Drift', 'Developing Drift', 'Critical Drift'].includes(t.bdi?.driftState)
  );
  if (driftingTeams.length > 0) {
    const names = driftingTeams.map((t) => t.teamName).join(', ');
    prompts.push(
      `${names} ${driftingTeams.length > 1 ? 'are' : 'is'} showing drift signals. Have you noticed anything different in team dynamics or workload recently?`
    );
  }

  // Escalation-related
  if (
    orgStatus.status === STATUS_LEVELS.EMERGING_DRIFT ||
    orgStatus.status === STATUS_LEVELS.CONFIRMED_DRIFT
  ) {
    prompts.push(
      `The organization is in "${orgStatus.status}" status. What's the single biggest pressure your team is facing right now?`
    );
  }

  // Signal-specific
  const capacitySignals = twSignals.filter(
    (s) => SIGNAL_TYPE_PRESENTATION[s.signalType]?.family === 'Capacity Drift'
  );
  if (capacitySignals.length >= 2) {
    prompts.push(
      `Multiple capacity signals are active. If you had to cut 20% of this week's commitments, what would you drop?`
    );
  }

  // Calendar fragmentation
  if (
    sixWeekAvg.calendarFragmentation > 0 &&
    tw.calendarFragmentation > sixWeekAvg.calendarFragmentation * 1.15
  ) {
    prompts.push(
      `Calendar fragmentation is ${fmtNum(tw.calendarFragmentation, 0)}/100 versus a ${fmtNum(sixWeekAvg.calendarFragmentation, 0)}/100 six-week baseline. Which meeting pattern spread the day into shorter gaps?`
    );
  }

  return prompts;
}

export async function generateWeeklyBrief(orgId) {
  const org = await Organization.findById(orgId);
  if (!org) throw new Error('Organization not found');
  const minimumTeamSize = Math.max(10, Number(org.settings?.minTeamSize) || 2);
  const sensitiveReportMinimum = minimumTeamSize;
  const teams = await Team.find({ orgId });
  const now = new Date();

  // ─── Completed, tenant-local Monday–Sunday window ───
  const reportingTimeZone = org.settings?.timezone || 'UTC';
  const {
    periodStart: thisWeekStart,
    periodEnd: reportEnd,
    previousStart: lastWeekStart,
    baselineStart: sixWeekStart,
  } = completedReportingWeek(now, reportingTimeZone);

  // ─── Data coverage: active directory size and measured activity this week ───
  const activeUserQuery = { orgId: org._id, accountStatus: { $ne: 'inactive' } };
  const totalUsers = await User.countDocuments(activeUserQuery);
  const usersWithDataThisWeek = await WorkEvent.distinct('actorUserId', {
    orgId: org._id,
    source: { $in: ['microsoft-outlook', 'google-calendar'] },
    eventType: 'meeting',
    actorUserId: { $ne: null },
    timestamp: { $gte: thisWeekStart, $lt: reportEnd },
  });
  // Use a period-specific denominator. Reusing this week's population for older
  // periods changes historical per-person results when coverage changes.
  const calendarActorsFor = (start, end) => WorkEvent.distinct('actorUserId', {
    orgId: org._id,
    source: { $in: ['microsoft-outlook', 'google-calendar'] },
    eventType: 'meeting',
    actorUserId: { $ne: null },
    timestamp: { $gte: start, $lt: end },
  });
  const [usersWithDataLastWeek, usersWithDataBaseline] = await Promise.all([
    calendarActorsFor(lastWeekStart, thisWeekStart),
    calendarActorsFor(sixWeekStart, thisWeekStart),
  ]);
  const connectedUserCount = Math.max(usersWithDataThisWeek.length, 1);
  const lastWeekConnectedUserCount = Math.max(usersWithDataLastWeek.length, 1);
  // Baseline calculations still need per-week cohorts for exact historical
  // comparability; do not call this pooled cohort a validated per-person baseline.
  const baselineConnectedUserCount = Math.max(usersWithDataBaseline.length, 1);
  const coveragePct =
    totalUsers > 0 ? Math.round((usersWithDataThisWeek.length / totalUsers) * 100) : 0;

  // ─── Fetch all data in parallel ───
  const [
    twEvents,
    lwEvents,
    sixWeekEvents,
    twMetricsArr,
    lwMetricsArr,
    sixWeekMetricsArr,
    twSignals,
    lwSignals,
    twCKSignals,
    lwCKSignals,
    contextTags,
    engagementStrainDocs,
    integrationConnections,
    recentEngagementSuppressions,
  ] = await Promise.all([
    WorkEvent.aggregate([
      { $match: { orgId: org._id, timestamp: { $gte: thisWeekStart, $lt: reportEnd } } },
      {
        $group: {
          _id: { source: '$source', eventType: '$eventType' },
          count: { $sum: 1 },
          mappedActors: { $addToSet: '$actorUserId' },
        },
      },
    ]),
    WorkEvent.aggregate([
      { $match: { orgId: org._id, timestamp: { $gte: lastWeekStart, $lt: thisWeekStart } } },
      { $group: { _id: { source: '$source', eventType: '$eventType' }, count: { $sum: 1 }, mappedActors: { $addToSet: '$actorUserId' } } },
    ]),
    WorkEvent.aggregate([
      { $match: { orgId: org._id, timestamp: { $gte: sixWeekStart, $lt: thisWeekStart } } },
      { $group: { _id: { source: '$source', eventType: '$eventType' }, count: { $sum: 1 } } },
    ]),
    IntegrationMetricsDaily.find({
      orgId: org._id,
      date: { $gte: thisWeekStart, $lt: reportEnd },
    }).lean(),
    IntegrationMetricsDaily.find({
      orgId: org._id,
      date: { $gte: lastWeekStart, $lt: thisWeekStart },
    }).lean(),
    IntegrationMetricsDaily.find({
      orgId: org._id,
      date: { $gte: sixWeekStart, $lt: thisWeekStart },
    }).lean(),
    Signal.find({ orgId: org._id, firstDetected: { $gte: thisWeekStart, $lt: reportEnd } })
      .populate('teamId', 'name')
      .lean(),
    Signal.find({ orgId: org._id, firstDetected: { $gte: lastWeekStart, $lt: thisWeekStart } })
      .populate('teamId', 'name')
      .lean(),
    CategoryKingSignal.find({
      orgId: org._id,
      detectedAt: { $gte: thisWeekStart, $lt: reportEnd },
    }).lean(),
    CategoryKingSignal.find({
      orgId: org._id,
      detectedAt: { $gte: lastWeekStart, $lt: thisWeekStart },
    }).lean(),
    WeekContext.find({
      orgId: org._id,
      weekStart: { $lt: reportEnd },
      weekEnd: { $gte: thisWeekStart },
    }).lean(),
    // Engagement Strain: current-period records that pass the privacy floor.
    EngagementStrainWeekly.aggregate([
      {
        $match: {
          orgId: org._id,
          scoringVersion: '2.1.0',
          weekStart: { $gte: thisWeekStart.toISOString().slice(0, 10) },
          activePeopleCount: { $gte: sensitiveReportMinimum },
        },
      },
      { $sort: { teamId: 1, weekStart: -1 } },
      { $group: { _id: '$teamId', doc: { $first: '$$ROOT' } } },
      { $replaceRoot: { newRoot: '$doc' } },
    ]),
    IntegrationConnection.find({ orgId: org._id }).lean(),
    TeamSizeGate.find({ orgId: org._id }).sort({ suppressedAt: -1 }).limit(20).lean(),
  ]);

  // ─── Second-stage parallel fetch: impact loop, predictions, tenure, coverage trend ───
  const [recentInterventions, priorPredictions, firstMetricRecord, lastWeekMappedActors] =
    await Promise.all([
      // Actions the org logged (decision log / impact loop) — last 60 days
      Intervention.find({
        orgId: org._id,
        startDate: { $gte: new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000) },
      })
        .populate('teamId', 'name')
        .sort({ startDate: -1 })
        .limit(10)
        .lean(),
      // Predictions made in earlier briefs (most recent first) — for grading + track record
      BriefPrediction.find({ orgId: org._id }).sort({ weekStart: -1 }).limit(30).lean(),
      // Oldest metric record → how many weeks of baseline history exist
      IntegrationMetricsDaily.findOne({ orgId: org._id }).sort({ date: 1 }).select('date').lean(),
      // Mapping coverage last week — to detect coverage regression
      WorkEvent.distinct('actorUserId', {
        orgId: org._id,
        actorUserId: { $ne: null },
        timestamp: { $gte: lastWeekStart, $lt: thisWeekStart },
      }),
    ]);
  const weeksOfHistory = firstMetricRecord?.date
    ? Math.max(0, Math.floor((now - new Date(firstMetricRecord.date)) / (7 * 24 * 60 * 60 * 1000)))
    : 0;

  // ─── BDI data ───
  const teamBDIData = [];
  for (const team of teams) {
    const latestBDI = await BehavioralDriftIndex.findOne({ team: team._id })
      .sort({ calculatedAt: -1 })
      .populate('recommendedPlaybooks')
      .limit(1)
      .lean();
    const prevBDI = await BehavioralDriftIndex.findOne({
      team: team._id,
      calculatedAt: { $lt: thisWeekStart },
    })
      .sort({ calculatedAt: -1 })
      .limit(1)
      .lean();
    if (latestBDI) teamBDIData.push({ teamName: team.name, bdi: latestBDI, prevBDI });
  }

  // ─── Engagement Strain — attach team names ───
  // Catch-all buckets ("Unassigned", "General") are never scored: a strain score
  // for a non-team is noise and undermines trust in the real team scores.
  const teamById = new Map(teams.map((team) => [String(team._id), team]));
  const teamNameMap = Object.fromEntries(teams.map((t) => [String(t._id), t.name]));
  const engagementStrainByTeam = engagementStrainDocs
    .map((doc) => ({
      ...doc,
      teamName: teamNameMap[String(doc.teamId)] ?? null,
    }))
    .filter((doc) => {
      const team = teamById.get(String(doc.teamId));
      const knownSize = team?.metadata?.actualSize;
      return (
        !isCatchAllTeam(doc.teamName) &&
        team?.analyticsEnabled !== false &&
        (knownSize == null || knownSize >= sensitiveReportMinimum)
      );
    });
  const engagementDriverLabel = (driver) =>
    ({
      recovery_debt: 'Outside-schedule activity',
      focus_erosion: 'Focus availability',
      coordination_friction: 'Coordination metadata',
      responsiveness_pressure: 'Response patterns',
      collaboration_withdrawal: 'Collaboration metadata',
      manager_support_gap: 'Recorded 1:1 time',
      workload_volatility: 'Week-to-week activity',
    })[driver] || driver;
  const engagementSnapshot =
    engagementStrainByTeam.length > 0
      ? (() => {
          const avg = (field) =>
            Math.round(
              engagementStrainByTeam.reduce((sum, team) => sum + (team[field] || 0), 0) /
                engagementStrainByTeam.length
            );
          const stateOrder = ['healthy', 'watch', 'strain', 'critical'];
          const worstState = engagementStrainByTeam.reduce(
            (worst, team) =>
              stateOrder.indexOf(team.riskState) > stateOrder.indexOf(worst)
                ? team.riskState
                : worst,
            'healthy'
          );
          const strainedTeams = engagementStrainByTeam.filter((team) =>
            ['strain', 'critical'].includes(team.riskState)
          ).length;
          const topDrivers = {};
          engagementStrainByTeam.forEach((team) => {
            (team.topDrivers || []).forEach((driver) => {
              if (!topDrivers[driver.driver]) topDrivers[driver.driver] = [];
              topDrivers[driver.driver].push(driver.score || 0);
            });
          });
          const drivers = Object.entries(topDrivers)
            .map(([driver, scores]) => ({
              driver,
              score: Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length),
            }))
            .sort((a, b) => b.score - a.score)
            .slice(0, 2);
          return {
            avgStrainRisk: avg('engagementStrainRisk'),
            avgDataReadiness: avg('confidenceScore'),
            worstState,
            strainedTeams,
            drivers,
          };
        })()
      : null;

  // ─── Derived metrics ───
  const getCount = (arr, source, eventType) =>
    arr.find((e) => e._id.source === source && e._id.eventType === eventType)?.count || 0;
  const getCountByType = (arr, eventType) =>
    arr.filter((e) => e._id.eventType === eventType).reduce((s, e) => s + e.count, 0);
  let twMeetings = getCountByType(twEvents, 'meeting');
  let lwMeetings = getCountByType(lwEvents, 'meeting');
  const twMessages = getCountByType(twEvents, 'message');
  const lwMessages = getCountByType(lwEvents, 'message');
  const sourceSetFor = (rows, eventType) =>
    rows.filter((row) => row._id.eventType === eventType && row.count > 0)
      .map((row) => row._id.source);
  const contributorsFor = (rows, eventType) =>
    new Set(rows.filter((row) => row._id.eventType === eventType)
      .flatMap((row) => row.mappedActors || []).filter(Boolean).map(String)).size;
  const messagingComparison = evaluateCountComparability({
    current: twMessages,
    previous: lwMessages,
    currentSources: sourceSetFor(twEvents, 'message'),
    previousSources: sourceSetFor(lwEvents, 'message'),
    currentContributors: contributorsFor(twEvents, 'message'),
    previousContributors: contributorsFor(lwEvents, 'message'),
  });
  // A source/cohort change can make consecutive calendar periods incomparable.
  // Preserve observations, but do not use their percentage movement to escalate.
  const calendarComparison = evaluateCountComparability({
    current: getCountByType(twEvents, 'meeting'),
    previous: getCountByType(lwEvents, 'meeting'),
    currentSources: sourceSetFor(twEvents, 'meeting'),
    previousSources: sourceSetFor(lwEvents, 'meeting'),
    currentContributors: contributorsFor(twEvents, 'meeting'),
    previousContributors: contributorsFor(lwEvents, 'meeting'),
    minimumPrevious: 10,
  });
  const twTotal = twEvents.reduce((s, e) => s + e.count, 0);
  const lwTotal = lwEvents.reduce((s, e) => s + e.count, 0);
  const sixWeekTotal = sixWeekEvents.reduce((s, e) => s + e.count, 0);
  const sixWeekRawAvg = {
    meetings: getCountByType(sixWeekEvents, 'meeting') / 6,
    messages: getCountByType(sixWeekEvents, 'message') / 6,
    total: sixWeekTotal / 6,
    outlook: getCount(sixWeekEvents, 'microsoft-outlook', 'meeting') / 6,
    gcal: getCount(sixWeekEvents, 'google-calendar', 'meeting') / 6,
    teams: getCount(sixWeekEvents, 'microsoft-teams', 'message') / 6,
    slack: getCount(sixWeekEvents, 'slack', 'message') / 6,
    gchat: getCount(sixWeekEvents, 'google-chat', 'message') / 6,
  };

  const representedUsersFor = (eventType, sources) =>
    new Set(
      twEvents
        .filter(
          (row) => row._id.eventType === eventType && (!sources || sources.includes(row._id.source))
        )
        .flatMap((row) => row.mappedActors || [])
        .filter(Boolean)
        .map(String)
    ).size;
  const calendarSources = ['microsoft-outlook', 'google-calendar'];
  const messagingSources = ['microsoft-teams', 'slack', 'google-chat'];
  const calendarMappedUsers = representedUsersFor('meeting', calendarSources);
  const messagingMappedUsers = representedUsersFor('message', messagingSources);
  const calendarEventCount = twEvents
    .filter((row) => row._id.eventType === 'meeting' && calendarSources.includes(row._id.source))
    .reduce((sum, row) => sum + row.count, 0);
  const messagingEventCount = twEvents
    .filter((row) => row._id.eventType === 'message' && messagingSources.includes(row._id.source))
    .reduce((sum, row) => sum + row.count, 0);
  const readinessFor = (metric, source, mappedUsers, eventCount) =>
    determineMetricReadiness({ metric, source, mappedUsers, totalUsers, eventCount });
  const metricReadiness = {
    meetings: readinessFor('meetings', 'calendar', calendarMappedUsers, calendarEventCount),
    meeting_hours: readinessFor(
      'meeting_participant_hours',
      'calendar',
      calendarMappedUsers,
      calendarEventCount
    ),
    back_to_back: readinessFor(
      'consecutive_meetings',
      'calendar',
      calendarMappedUsers,
      calendarEventCount
    ),
    after_hours: readinessFor(
      'after_hours_messaging',
      'collaboration-messages',
      messagingMappedUsers,
      messagingEventCount
    ),
    messages: readinessFor(
      'message_volume',
      'collaboration-messages',
      messagingMappedUsers,
      messagingEventCount
    ),
    focus_time: readinessFor(
      'uninterrupted_focus_time',
      'calendar',
      calendarMappedUsers,
      calendarEventCount
    ),
    fragmentation: readinessFor(
      'schedule_fragmentation',
      'calendar',
      calendarMappedUsers,
      calendarEventCount
    ),
    recurring_load: readinessFor(
      'recurring_meeting_load',
      'calendar',
      calendarMappedUsers,
      calendarEventCount
    ),
  };
  const isMetricBlocked = (key) =>
    ['blocked', 'blocked_low_volume'].includes(metricReadiness[key]?.readiness);
  const isMetricEligible = (key) => Boolean(metricReadiness[key]?.eligibleForStatus);
  const workPatternMetricKeys = ['meeting_hours', 'focus_time', 'after_hours', 'messages'];
  const eligibleEngagementSnapshot = workPatternMetricKeys.every(isMetricEligible)
    ? engagementSnapshot
    : null;
  const eligibleEngagementTeams = eligibleEngagementSnapshot ? engagementStrainByTeam : [];

  const twOrgMetricsArr = chooseLatestMetricRecords(twMetricsArr);
  const lwOrgMetricsArr = chooseLatestMetricRecords(lwMetricsArr);
  const sixWeekOrgMetricsArrRaw = chooseWeeklyMetricSnapshots(sixWeekMetricsArr);
  const sixWeekOrgMetricsArr = comparableRows(sixWeekOrgMetricsArrRaw);
  // Historic per-person trends must use each historical week's own population,
  // not the current-week count or a pooled six-week actor set.
  const historicalWeekWindows = Array.from({ length: 6 }, (_, i) =>
    completedReportingWeek(
      new Date(thisWeekStart.getTime() + 6 * 3600000 - i * 7 * 86400000),
      reportingTimeZone
    )
  );
  const historicalCalendarCohorts = await Promise.all(
    historicalWeekWindows.map(({ periodStart, periodEnd }) => calendarActorsFor(periodStart, periodEnd))
  );
  const historyPeople = historicalCalendarCohorts.map(users => users.length);
  const recordWeekIndex = record => Math.floor(
    (thisWeekStart.getTime() - new Date(record.date).getTime()) / (7 * 86400000)
  );
  const historicalMetricPerPerson = (weekIndex, records, field) => {
    const denominator = historyPeople[weekIndex] || 0;
    return denominator > 0 && records.length
      ? avgField(records, field) / denominator
      : null;
  };
  const sixWeekBuckets = new Map();
  for (const record of sixWeekOrgMetricsArr) {
    const weekIndex = recordWeekIndex(record);
    if (weekIndex < 0 || weekIndex >= 6) continue;
    if (!sixWeekBuckets.has(weekIndex)) sixWeekBuckets.set(weekIndex, []);
    sixWeekBuckets.get(weekIndex).push(record);
  }
  const historicalMeanPerPerson = field => {
    const values = [...sixWeekBuckets.entries()]
      .map(([weekIndex, records]) => historicalMetricPerPerson(weekIndex, records, field))
      .filter(Number.isFinite);
    return values.length >= 4
      ? values.reduce((total, value) => total + value, 0) / values.length
      : null;
  };

  const mappedActorCount = await WorkEvent.distinct('actorUserId', {
    orgId: org._id,
    actorUserId: { $ne: null },
    timestamp: { $gte: thisWeekStart, $lt: reportEnd },
  });
  const mappedTeamCount = await WorkEvent.distinct('teamId', {
    orgId: org._id,
    teamId: { $ne: null },
    timestamp: { $gte: thisWeekStart, $lt: reportEnd },
  });
  const unmappedActorEvents = await WorkEvent.countDocuments({
    orgId: org._id,
    $or: [{ actorUserId: null }, { actorUserId: { $exists: false } }],
    timestamp: { $gte: thisWeekStart, $lt: reportEnd },
  });
  const unmappedTeamEvents = await WorkEvent.countDocuments({
    orgId: org._id,
    $or: [{ teamId: null }, { teamId: { $exists: false } }],
    timestamp: { $gte: thisWeekStart, $lt: reportEnd },
  });
  const totalActivityEvents = twEvents.reduce((sum, event) => sum + event.count, 0);
  const mappedActorEventCount = Math.max(totalActivityEvents - unmappedActorEvents, 0);
  const mappedTeamEventCount = Math.max(totalActivityEvents - unmappedTeamEvents, 0);
  const userActivityCoveragePct =
    totalUsers > 0 ? Math.round((mappedActorCount.length / totalUsers) * 100) : 0;
  const teamAttributionPct =
    totalActivityEvents > 0 ? Math.round((mappedTeamEventCount / totalActivityEvents) * 100) : 0;
  const teamMemberCounts = await User.aggregate([
    { $match: activeUserQuery },
    { $group: { _id: '$teamId', count: { $sum: 1 } } },
  ]);
  const teamEventCounts = await WorkEvent.aggregate([
    {
      $match: {
        orgId: org._id,
        teamId: { $ne: null },
        timestamp: { $gte: thisWeekStart, $lt: reportEnd },
      },
    },
    { $group: { _id: '$teamId', events: { $sum: 1 }, activeUsers: { $addToSet: '$actorUserId' } } },
  ]);
  const memberCountByTeam = new Map(
    teamMemberCounts.map((row) => [String(row._id || 'unassigned'), row.count])
  );
  const eventCountByTeam = new Map(
    teamEventCounts.map((row) => [
      String(row._id),
      {
        events: row.events,
        activeUsers: row.activeUsers.filter(Boolean).length,
      },
    ])
  );
  const teamReadiness = teams.map((team) => {
    const eventInfo = eventCountByTeam.get(String(team._id)) || { events: 0, activeUsers: 0 };
    const memberCount = memberCountByTeam.get(String(team._id)) || 0;
    let status = 'Ready for scoring';
    let reason = 'Enough mapped activity is available.';
    if (isCatchAllTeam(team.name)) {
      status = 'Excluded (catch-all)';
      reason = `"${team.name}" is a catch-all bucket, not a real team — assign these people to named teams to include them in scoring.`;
      return { team, memberCount, ...eventInfo, status, reason };
    }
    if (memberCount < minimumTeamSize) {
      status = 'Suppressed';
      reason = `Team has ${memberCount} member(s); at least ${minimumTeamSize} are required for team recognition.`;
    } else if (memberCount < sensitiveReportMinimum) {
      status = 'Operational team (sensitive metrics withheld)';
      reason = `This is a valid team, but sensitive engagement scores require at least ${sensitiveReportMinimum} active people.`;
    } else if (eventInfo.activeUsers < sensitiveReportMinimum) {
      status = 'Not enough mapped activity';
      reason = `${eventInfo.activeUsers} mapped contributor(s) this week; ${sensitiveReportMinimum} required for sensitive scoring.`;
    } else if (eventInfo.events === 0) {
      status = 'No mapped events';
      reason = 'No calendar or collaboration events are mapped to this team yet.';
    }
    return { team, memberCount, ...eventInfo, status, reason };
  });

  const mappingCoveragePct =
    totalActivityEvents > 0 ? Math.round((mappedActorEventCount / totalActivityEvents) * 100) : 0;
  // A valid operational team with fewer than the sensitive disclosure floor
  // cannot be expected to pass sensitive scoring. Do not let those teams
  // falsely block the entire organisation report.
  const eligibleTeamReadiness = teamReadiness.filter(
    (item) => item.memberCount >= sensitiveReportMinimum && !isCatchAllTeam(item.team.name)
  );
  const readyTeamCount = eligibleTeamReadiness.filter(
    (item) => item.status === 'Ready for scoring'
  ).length;
  const requiredReadyTeamCount =
    eligibleTeamReadiness.length === 0
      ? 0
      : eligibleTeamReadiness.length <= 4
        ? Math.max(1, eligibleTeamReadiness.length - 1)
        : Math.ceil(eligibleTeamReadiness.length * 0.8);
  const teamCoveragePct =
    eligibleTeamReadiness.length > 0
      ? Math.round((readyTeamCount / eligibleTeamReadiness.length) * 100)
      : 0;
  // No eligible team does NOT constitute evidence of a passing score.
  const hasEnoughTeamCoverage =
    eligibleTeamReadiness.length > 0 && readyTeamCount >= requiredReadyTeamCount;
  const dataReadinessStatus =
    mappingCoveragePct >= 80 && hasEnoughTeamCoverage
      ? 'Ready'
      : mappingCoveragePct >= 80 || userActivityCoveragePct >= 40
        ? 'Partial'
        : 'Needs mapping';
  const dataReadinessColor =
    dataReadinessStatus === 'Ready'
      ? '#16a34a'
      : dataReadinessStatus === 'Partial'
        ? '#f59e0b'
        : '#dc2626';

  // Latest vs previous metrics averages — divided by connectedUserCount for per-person figures
  const tw = {
    meetings: avgField(twOrgMetricsArr, 'meetingCount7d') / connectedUserCount,
    meetingHours: avgField(twOrgMetricsArr, 'meetingDurationTotalHours7d') / connectedUserCount,
    backToBack: avgField(twOrgMetricsArr, 'backToBackMeetingBlocks') / connectedUserCount,
    messages: avgField(twOrgMetricsArr, 'messageCount7d') / connectedUserCount,
    msgsPerDay: avgField(twOrgMetricsArr, 'messagesPerDay') / connectedUserCount,
    afterHoursMsg: avgField(twOrgMetricsArr, 'afterHoursMessageCount') / connectedUserCount,
    afterHoursRatio: avgField(twOrgMetricsArr, 'afterHoursMessageRatio'), // already a ratio, no division
    channels: avgField(twOrgMetricsArr, 'uniqueChannels7d'),
    afterHoursEmail: avgField(twOrgMetricsArr, 'afterHoursSentRatio'),
    afterHoursMeetingStarts: avgField(twOrgMetricsArr, 'afterHoursMeetingCount7d'),
    focusTimeAvailability:
      avgField(twOrgMetricsArr, 'focusTimeAvailabilityHours') / connectedUserCount,
    calendarFragmentation: avgField(twOrgMetricsArr, 'calendarFragmentationScore'),
    recurringBurden: avgField(twOrgMetricsArr, 'recurringMeetingBurden'),
  };
  const lw = {
    meetings: avgField(lwOrgMetricsArr, 'meetingCount7d') / lastWeekConnectedUserCount,
    meetingHours: avgField(lwOrgMetricsArr, 'meetingDurationTotalHours7d') / lastWeekConnectedUserCount,
    backToBack: avgField(lwOrgMetricsArr, 'backToBackMeetingBlocks') / lastWeekConnectedUserCount,
    messages: avgField(lwOrgMetricsArr, 'messageCount7d') / lastWeekConnectedUserCount,
    msgsPerDay: avgField(lwOrgMetricsArr, 'messagesPerDay') / lastWeekConnectedUserCount,
    afterHoursMsg: avgField(lwOrgMetricsArr, 'afterHoursMessageCount') / lastWeekConnectedUserCount,
    afterHoursRatio: avgField(lwOrgMetricsArr, 'afterHoursMessageRatio'),
    channels: avgField(lwOrgMetricsArr, 'uniqueChannels7d'),
    afterHoursEmail: avgField(lwOrgMetricsArr, 'afterHoursSentRatio'),
    focusTimeAvailability:
      avgField(lwOrgMetricsArr, 'focusTimeAvailabilityHours') / lastWeekConnectedUserCount,
    calendarFragmentation: avgField(lwOrgMetricsArr, 'calendarFragmentationScore'),
    recurringBurden: avgField(lwOrgMetricsArr, 'recurringMeetingBurden'),
  };
  const twAfterHoursMessageCount = Math.round(
    avgField(twOrgMetricsArr, 'afterHoursMessageCount') || 0
  );
  const twObservedMessageCount = Math.round(
    avgField(twOrgMetricsArr, 'messageCount7d') || twMessages || 0
  );

  // ─── 6-week baseline averages (per-person) ───
  const sixWeekAvg = {
    meetings: avgField(sixWeekOrgMetricsArr, 'meetingCount7d') / baselineConnectedUserCount,
    meetingHours:
      avgField(sixWeekOrgMetricsArr, 'meetingDurationTotalHours7d') / baselineConnectedUserCount,
    backToBack: avgField(sixWeekOrgMetricsArr, 'backToBackMeetingBlocks') / baselineConnectedUserCount,
    messages: avgField(sixWeekOrgMetricsArr, 'messageCount7d') / baselineConnectedUserCount,
    msgsPerDay: avgField(sixWeekOrgMetricsArr, 'messagesPerDay') / baselineConnectedUserCount,
    afterHoursMsg: avgField(sixWeekOrgMetricsArr, 'afterHoursMessageCount') / baselineConnectedUserCount,
    afterHoursRatio: avgField(sixWeekOrgMetricsArr, 'afterHoursMessageRatio'),
    afterHoursRatioPct: avgField(sixWeekOrgMetricsArr, 'afterHoursMessageRatio') * 100,
    channels: avgField(sixWeekOrgMetricsArr, 'uniqueChannels7d'),
    focusTimeAvailability:
      avgField(sixWeekOrgMetricsArr, 'focusTimeAvailabilityHours') / baselineConnectedUserCount,
    calendarFragmentation: avgField(sixWeekOrgMetricsArr, 'calendarFragmentationScore'),
    recurringBurden: avgField(sixWeekOrgMetricsArr, 'recurringMeetingBurden'),
  };
  // Replace pooled-denominator approximations with comparable weekly cohorts.
  // Missing historical population produces null, never a manufactured zero.
  sixWeekAvg.meetings = historicalMeanPerPerson('meetingCount7d');
  sixWeekAvg.meetingHours = historicalMeanPerPerson('meetingDurationTotalHours7d');
  sixWeekAvg.backToBack = historicalMeanPerPerson('backToBackMeetingBlocks');
  sixWeekAvg.focusTimeAvailability = historicalMeanPerPerson('focusTimeAvailabilityHours');

  // Prefer deduplicated calendar-instance metrics. Raw WorkEvent counts are
  // attendee-expanded and therefore are not a truthful meeting count.
  twMeetings = Math.round(
    avgField(twOrgMetricsArr, 'meetingInstanceCount7d') ||
      avgField(twOrgMetricsArr, 'meetingCount7d') ||
      twMeetings
  );
  lwMeetings = Math.round(
    avgField(lwOrgMetricsArr, 'meetingInstanceCount7d') ||
      avgField(lwOrgMetricsArr, 'meetingCount7d') ||
      lwMeetings
  );
  sixWeekRawAvg.meetings =
    avgField(sixWeekOrgMetricsArr, 'meetingInstanceCount7d') ||
    avgField(sixWeekOrgMetricsArr, 'meetingCount7d') ||
    sixWeekRawAvg.meetings;

  // Per-source event counts
  const twOutlook = getCount(twEvents, 'microsoft-outlook', 'meeting');
  const lwOutlook = getCount(lwEvents, 'microsoft-outlook', 'meeting');
  const twGcal = getCount(twEvents, 'google-calendar', 'meeting');
  const lwGcal = getCount(lwEvents, 'google-calendar', 'meeting');
  const twTeamsMsg = getCount(twEvents, 'microsoft-teams', 'message');
  const lwTeamsMsg = getCount(lwEvents, 'microsoft-teams', 'message');
  const twSlack = getCount(twEvents, 'slack', 'message');
  const lwSlack = getCount(lwEvents, 'slack', 'message');
  const twGchat = getCount(twEvents, 'google-chat', 'message');
  const lwGchat = getCount(lwEvents, 'google-chat', 'message');

  // Connected integrations
  const integrations = org.integrations || {};
  const connectedSources = [];
  if (
    integrations.microsoft?.applicationConsentVerifiedAt ||
    integrations.microsoft?.applicationConsentSources?.outlook?.verifiedAt ||
    integrations.microsoft?.applicationConsentSources?.teams?.verifiedAt
  ) {
    connectedSources.push('Microsoft (Outlook + Teams)');
  }
  if (integrations.slack?.accessToken) connectedSources.push('Slack');
  if (integrations.google?.accessToken) connectedSources.push('Google Calendar');
  if (integrations.googleChat?.accessToken) connectedSources.push('Google Chat');

  // ═══ DATA SANITY LAYER — runs BEFORE any narrative is generated ═══
  const {
    anomalies: dataAnomalies,
    suspectMetrics,
    staleConnectors,
  } = detectDataAnomalies({
    tw,
    sixWeekAvg,
    twMessages,
    sixWeekRawAvg,
    integrationConnections,
    now,
  });

  // Coverage regression: the one thing that got worse should never go unflagged
  const coverageRegressed =
    mappingCoveragePct < 80 &&
    lastWeekMappedActors.length > 0 &&
    mappedActorCount.length < lastWeekMappedActors.length * 0.8;

  const predictionReadinessKey = {
    meetings: 'meetings',
    messages: 'messages',
    meetingHours: 'meeting_hours',
    afterHoursRatioPct: 'after_hours',
    focusTimeAvailability: 'focus_time',
  };

  // ─── Grade last week's prediction (self-grading track record) ───
  const gradingCtx = { tw, twMeetings, twMessages };
  let gradedPrediction = null;
  const ungraded = priorPredictions.find(
    (prediction) =>
      !prediction.outcome?.evaluated &&
      new Date(prediction.weekStart) < thisWeekStart &&
      (!predictionReadinessKey[prediction.metric] ||
        isMetricEligible(predictionReadinessKey[prediction.metric]))
  );
  if (ungraded) {
    const actual = predictionMetricValue(ungraded.metric, gradingCtx);
    if (actual != null && !isNaN(actual)) {
      const held =
        ungraded.comparator === 'gte' ? actual >= ungraded.threshold : actual <= ungraded.threshold;
      try {
        await BriefPrediction.updateOne(
          { _id: ungraded._id },
          {
            $set: {
              'outcome.evaluated': true,
              'outcome.evaluatedAt': now,
              'outcome.actualValue': Math.round(actual * 10) / 10,
              'outcome.held': held,
            },
          }
        );
        gradedPrediction = {
          ...ungraded,
          outcome: { evaluated: true, actualValue: Math.round(actual * 10) / 10, held },
        };
      } catch (err) {
        console.error('[WeeklyBrief] Failed to grade prediction:', err.message);
      }
    }
  }
  const evaluatedPredictions = [
    ...(gradedPrediction ? [gradedPrediction] : []),
    ...priorPredictions.filter((p) => p.outcome?.evaluated),
  ].slice(0, 26);
  const predictionsHeld = evaluatedPredictions.filter((p) => p.outcome.held).length;
  const forecastQuality = getForecastDisplayTier(evaluatedPredictions.length, predictionsHeld);

  // Cost is shown only when the client supplied a loaded hourly cost. The
  // comparison uses the organization's own baseline, not an invented benchmark.
  const hourlyCost = Number(org.settings?.loadedHourlyCost) || 0;
  const configuredCurrency = String(org.settings?.currency || 'EUR').toUpperCase();
  const currency = /^[A-Z]{3}$/.test(configuredCurrency) ? configuredCurrency : 'EUR';
  let costEstimate = null;
  if (
    dataReadinessStatus === 'Ready' &&
    isMetricEligible('meeting_hours') &&
    hourlyCost > 0 &&
    sixWeekAvg.meetingHours > 0 &&
    tw.meetingHours > sixWeekAvg.meetingHours * 1.15 &&
    !suspectMetrics.has('meetings')
  ) {
    const excessHoursPerPerson = tw.meetingHours - sixWeekAvg.meetingHours;
    const peopleWithData = usersWithDataThisWeek.length;
    const weeklyCost = Math.round(excessHoursPerPerson * peopleWithData * hourlyCost);
    costEstimate = {
      weeklyCost,
      excessHoursPerPerson: Math.round(excessHoursPerPerson * 10) / 10,
      peopleWithData,
      hourlyCost,
      currency,
      baselineHours: Math.round(sixWeekAvg.meetingHours * 10) / 10,
      formattedWeeklyCost: new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency,
        maximumFractionDigits: 0,
      }).format(weeklyCost),
    };
  }

  // ═══ HARD READINESS GATE ═══
  // When mapping coverage is too low to trust team-level conclusions, the report
  // SHRINKS instead of padding: a setup-focused brief with zero scores, zero AI
  // narrative, zero benchmarks. Shipping untrustworthy numbers with a "low
  // confidence" label teaches clients to ignore the product.
  const reportMode = dataReadinessStatus === 'Ready' ? 'full' : 'setup';

  if (reportMode === 'setup') {
    let html = '';
    html += `<div style="font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:680px;margin:0 auto;color:#0f172a;background:#ffffff;border:1px solid #d9e2ee;border-radius:14px;overflow:hidden;box-shadow:0 18px 45px rgba(15,23,42,.08);">`;
    html += `<div style="background:#0f172a;padding:30px 34px 24px;color:white;">`;
    html += `<div style="font-size:10px;color:#94a3b8;text-transform:uppercase;letter-spacing:1.6px;font-weight:800;margin-bottom:8px;">Weekly Brief — Setup Required</div>`;
    html += `<h1 style="margin:0 0 6px 0;font-size:26px;font-weight:750;letter-spacing:-.3px;">${org.name}</h1>`;
    html += `<p style="margin:0;font-size:13px;color:#cbd5e1;">${thisWeekStart.toLocaleDateString('en-US', { timeZone: reportingTimeZone, month: 'short', day: 'numeric' })} – ${new Date(reportEnd.getTime() - 1).toLocaleDateString('en-US', { timeZone: reportingTimeZone, month: 'short', day: 'numeric', year: 'numeric' })}</p>`;
    html += `</div>`;

    // Verdict: honest, short, no scores
    html += `<div style="padding:22px 34px;border-bottom:1px solid #e2e8f0;">`;
    html += `<h2 style="margin:0 0 8px 0;font-size:20px;font-weight:750;">Data setup is incomplete — modeled scores are paused</h2>`;
    html += `<p style="${S.p}">Only <strong>${mappedActorEventCount} of ${totalActivityEvents} activity events (${mappingCoveragePct}%)</strong> are mapped to users, and <strong>${readyTeamCount} of ${eligibleTeamReadiness.length} eligible teams</strong> have enough mapped activity this week. Modeled work-pattern conclusions are paused until activity attribution is at least 80% and enough eligible teams are ready.</p>`;
    if (coverageRegressed) {
      html += `<div style="${S.alertBox}"><p style="${S.p} margin:0;"><strong>Coverage went down:</strong> represented users dropped from ${lastWeekMappedActors.length} last period to ${mappedActorCount.length} this period while event attribution is below target. Check integrations and user mapping.</p></div>`;
    }
    html += `</div>`;

    // What broke (anomalies + stale connectors)
    if (dataAnomalies.length > 0) {
      html += `<div style="${S.card}">`;
      html += `<h3 style="${S.h3} margin-top:0;">What's broken</h3>`;
      for (const a of dataAnomalies) {
        html += `<div style="${S.alertBox}"><p style="${S.p} margin:0;">${a.text}</p></div>`;
      }
      html += `</div>`;
    }

    // Connector status with staleness
    if (integrationConnections.length > 0) {
      html += `<div style="${S.card}">`;
      html += `<h3 style="${S.h3} margin-top:0;">Connector status</h3>`;
      html += `<table style="${S.table}">`;
      html += `<thead><tr><th style="${S.th}">Source</th><th style="${S.thR}">Status</th><th style="${S.thR}">Coverage</th><th style="${S.thR}">Last sync</th></tr></thead><tbody>`;
      for (const conn of integrationConnections) {
        const isStale = staleConnectors.some((s) => String(s._id) === String(conn._id));
        const coverage =
          conn.coverage?.totalUsers > 0
            ? `${conn.coverage.mappedUsers || 0}/${conn.coverage.totalUsers}`
            : '—';
        const lastSync = conn.sync?.lastSyncAt
          ? new Date(conn.sync.lastSyncAt).toLocaleDateString('en-US', {
              month: 'short',
              day: 'numeric',
            })
          : '—';
        const statusLabel = isStale ? 'stale' : conn.status;
        const statusColor = isStale
          ? '#dc2626'
          : conn.status === 'connected'
            ? '#16a34a'
            : '#f59e0b';
        html += `<tr><td style="${S.td}">${conn.integrationType}</td><td style="${S.tdR};color:${statusColor};font-weight:700;">${statusLabel}</td><td style="${S.tdR}">${coverage}</td><td style="${S.tdR}">${lastSync}</td></tr>`;
      }
      html += `</tbody></table>`;
      html += `</div>`;
    }

    // Fix steps — the single deliverable of a setup-mode brief
    html += `<div style="${S.card}">`;
    html += `<h3 style="${S.h3} margin-top:0;">How to fix it (3 steps)</h3>`;
    const setupSteps = [];
    if (staleConnectors.length > 0) {
      setupSteps.push({
        title: 'Re-authenticate stale connectors',
        detail: `${staleConnectors.map((c) => c.integrationType).join(', ')}. Reconnect in Settings > Integrations, then confirm a fresh sync timestamp.`,
        owner: 'IT / Admin',
        reviewWindow: 'After the next sync',
      });
    }
    if (mappingCoveragePct < 80) {
      setupSteps.push({
        title: 'Map activity events',
        detail: `${unmappedActorEvents} of ${totalActivityEvents} event(s) have no user attribution. In Settings > Employees, re-run the employee sync and match integration accounts to SignalTrue users.`,
        owner: 'IT / Admin',
        reviewWindow: 'After the next sync',
      });
    }
    setupSteps.push({
      title: 'Assign teams',
      detail: `${eligibleTeamReadiness.length - readyTeamCount} eligible team(s) are not ready${unmappedTeamEvents > 0 ? `, and ${unmappedTeamEvents} event(s) have no team attribution` : ''}. Review directory departments, then use public website suggestions for remaining unassigned people. Every suggested change requires admin approval.`,
      owner: 'HR / Admin',
      reviewWindow: 'Before the next weekly run',
    });
    setupSteps.slice(0, 3).forEach((step, i) => {
      html += `<div style="${S.recBox}"><p style="${S.p} margin:0;"><strong>${i + 1}. ${step.title}:</strong> ${step.detail}</p></div>`;
    });
    html += `<p style="${S.pSmall} margin-top:10px;">Full reporting resumes automatically when activity attribution is at least 80% and enough eligible teams have mapped activity.</p>`;
    html += `<div style="text-align:center;margin-top:16px;"><a href="${process.env.FRONTEND_URL || 'https://www.signaltrue.ai'}/app/employees" style="display:inline-block;background:#0f172a;color:white;padding:11px 28px;border-radius:8px;font-weight:700;font-size:14px;text-decoration:none;">Review team setup</a></div>`;
    html += `</div>`;

    // Named team readiness — the mapping to-do list
    if (teamReadiness.length > 0) {
      html += `<div style="${S.card}">`;
      html += `<h3 style="${S.h3} margin-top:0;">Team readiness</h3>`;
      html += `<table style="${S.table}"><thead><tr><th style="${S.th}">Team</th><th style="${S.thR}">Members</th><th style="${S.thR}">Mapped active</th><th style="${S.thR}">Status</th></tr></thead><tbody>`;
      for (const item of teamReadiness) {
        const color =
          item.status === 'Ready for scoring'
            ? '#16a34a'
            : item.status === 'Excluded (catch-all)'
              ? '#9ca3af'
              : '#f59e0b';
        html += `<tr><td style="${S.td}">${item.team.name}</td><td style="${S.tdR}">${item.memberCount}</td><td style="${S.tdR}">${item.activeUsers}</td><td style="${S.tdR};color:${color};font-weight:700;">${item.status}</td></tr>`;
      }
      html += `</tbody></table></div>`;
    }

    // Footer
    html += `<div style="padding:17px 34px;background:#f8fafc;border-top:1px solid #e2e8f0;">`;
    html += `<p style="${S.pSmall}">Activity attribution: <strong>${mappingCoveragePct}%</strong> of events · ${mappedActorCount.length}/${totalUsers} directory users represented in this period · ${weeksOfHistory} week(s) of data history collected.</p>`;
    html += `<p style="${S.pSmall}">This is a shortened setup brief. SignalTrue suppresses modeled scores rather than reporting numbers built on incomplete attribution.</p>`;
    html += `<p style="${S.pSmall}">Generated by <strong>SignalTrue</strong> at ${now.toLocaleString()}</p>`;
    html += `</div></div>`;

    await persistSnapshot({
      org,
      periodStart: thisWeekStart,
      periodEnd: reportEnd,
      reportMode,
      payload: {
        status: {
          label: 'Data setup is incomplete',
          evidenceGrade: 'Low',
          summary: `Only ${mappedActorEventCount} of ${totalActivityEvents} activity events are mapped to users, and ${readyTeamCount} of ${eligibleTeamReadiness.length} eligible teams have enough mapped activity. Modeled conclusions are paused until activity attribution and team readiness improve.`,
          baselineWeeks: weeksOfHistory,
          contextTags: contextTags.map((item) => item.tag),
        },
        coverage: {
          status: dataReadinessStatus,
          mappingCoveragePct,
          eventMappingCoveragePct: mappingCoveragePct,
          teamAttributionPct,
          userActivityCoveragePct,
          teamCoveragePct,
          mappedUsers: mappedActorCount.length,
          totalUsers,
          mappedEvents: mappedActorEventCount,
          totalEvents: totalActivityEvents,
          mappedTeams: mappedTeamCount.length,
          totalTeams: teams.length,
          readyTeams: readyTeamCount,
          eligibleTeams: eligibleTeamReadiness.length,
          requiredReadyTeams: requiredReadyTeamCount,
          unmappedUserEvents: unmappedActorEvents,
          unmappedTeamEvents,
          coverageRegressed,
          minimumTeamSize,
        },
        metrics: [],
        trend: [],
        observations: dataAnomalies.map((item) => ({
          text: item.text,
          evidenceGrade: 'High',
          type: 'data_quality',
        })),
        risks: [],
        actions: {
          primary: setupSteps[0] || null,
          roleBased: { admin: setupSteps },
        },
        questions: [
          'Which users are still missing integration-account matches?',
          'Which named teams are below the minimum mapped-activity requirement?',
          'Did a connector stop syncing or did team assignments change?',
        ],
        interpretations: [],
        outlook: null,
        prediction: null,
        costEstimate: null,
        workPattern: null,
        signals: [],
        teamHealth: [],
        actionOutcomes: [],
        integrations: integrationConnections.map((item) =>
          serializeIntegration(item, staleConnectors)
        ),
        teamReadiness: teamReadiness.map(serializeTeamReadiness),
        dataQuality: {
          comparability: { calendar: calendarComparison, messaging: messagingComparison },
          anomalies: dataAnomalies,
          suspectMetrics: [...suspectMetrics],
          coverageRegressed,
        },
        connectedSources,
      },
    });
    return html;
  }

  // ─── Analyze observations (what changed) + risks + recommendations ───
  const observations = [];
  const risks = [];
  const recommendations = [];

  // Data anomalies come FIRST — a broken pipeline is declared, never interpreted
  for (const anomaly of dataAnomalies) {
    observations.push({ text: `⚠️ Data quality: ${anomaly.text}`, confidence: 'High' });
  }

  // Helper: confidence based on cross-metric reinforcement and persistence
  function obsConfidence(conditions) {
    // conditions: array of booleans representing supporting evidence
    const supporting = conditions.filter(Boolean).length;
    if (supporting >= 3) return 'High';
    if (supporting >= 2) return 'Medium';
    return 'Low';
  }

  // Meeting analysis
  // Track meeting trend so downstream checks can avoid contradictory advice
  let meetDeltaPct = 0;
  if (!isMetricBlocked('meetings') && calendarComparison.comparable && (twMeetings > 0 || lwMeetings > 0)) {
    meetDeltaPct = lwMeetings > 0 ? ((twMeetings - lwMeetings) / lwMeetings) * 100 : 0;
    const aboveSixWeek = sixWeekAvg.meetings > 0 && twMeetings > sixWeekAvg.meetings * 1.15;
    if (meetDeltaPct > 15) {
      const conf = obsConfidence([meetDeltaPct > 25, aboveSixWeek, tw.backToBack > lw.backToBack]);
      observations.push({
        text: `Meetings increased ${Math.round(meetDeltaPct)}% this week (${lwMeetings} → ${twMeetings})${aboveSixWeek ? ' and are above the six-week baseline' : ''}. This is a measured change; a planning cycle, launch, or client deadline could explain it.`,
        confidence: conf,
      });
      risks.push(
        'If meeting growth continues without a matching increase in planned coordination work, less calendar time remains available for uninterrupted tasks.'
      );
      recommendations.push(
        "Review this week's calendar with team leads: identify and cancel or shorten the 2–3 lowest-value recurring meetings. Aim to protect at least one 2-hour focus block per person per day."
      );
    } else if (meetDeltaPct < -15) {
      const conf = obsConfidence([meetDeltaPct < -25, tw.messages >= lw.messages]);
      observations.push({
        text: `Meetings dropped ${Math.abs(Math.round(meetDeltaPct))}% this week (${lwMeetings} → ${twMeetings}). Check the focus-time measure before concluding that the released calendar time became productive time.`,
        confidence: conf,
      });
    }
  }

  // Meeting duration + back-to-back
  // Only flag meeting-load issues when meetings are NOT already trending down (avoid contradictory advice)
  const meetingsTrending = meetDeltaPct; // positive = up, negative = down
  if (!isMetricBlocked('meeting_hours') && calendarComparison.comparable && tw.meetingHours > 0) {
    const hoursPerDay = tw.meetingHours / 5;
    const meetingHoursAboveBaseline =
      sixWeekAvg.meetingHours > 0 && tw.meetingHours > sixWeekAvg.meetingHours * 1.15;
    if (meetingHoursAboveBaseline) {
      const conf = obsConfidence([
        tw.meetingHours > sixWeekAvg.meetingHours * 1.25,
        tw.backToBack > sixWeekAvg.backToBack * 1.15,
        tw.afterHoursRatio > sixWeekAvg.afterHoursRatio * 1.15,
      ]);
      observations.push({
        text: `Meeting participant-hours averaged ${fmtNum(hoursPerDay, 1)} per person per day (${fmtNum(tw.meetingHours, 1)} this week), above the organization's ${fmtNum(sixWeekAvg.meetingHours, 1)}h weekly baseline.`,
        confidence: conf,
      });
      risks.push(
        'The measured increase leaves less scheduled time for non-meeting work. Check whether focus availability or after-hours activity moved in the same direction.'
      );
      // Only recommend reducing meetings if they are NOT already declining
      if (meetingsTrending >= -10) {
        recommendations.push(
          'Consider introducing meeting-free mornings or one meeting-free day per week. Try defaulting meeting lengths to 25 or 50 minutes instead of 30 or 60.'
        );
      }
    } else if (meetingsTrending > 15) {
      observations.push({
        text: `Meeting participant-hours are ${fmtNum(tw.meetingHours, 1)} per person this week and are trending upward, but have not crossed the organization's baseline escalation threshold.`,
        confidence: 'Low',
      });
    }
  }
  if (!isMetricBlocked('back_to_back') && calendarComparison.comparable && tw.backToBack > 5) {
    const b2bDelta =
      lw.backToBack > 0 ? ((tw.backToBack - lw.backToBack) / lw.backToBack) * 100 : 100;
    const conf = obsConfidence([tw.backToBack > 8, b2bDelta > 20, tw.afterHoursRatio > 0.2]);
    observations.push({
      text: `${Math.round(tw.backToBack)} instances of back-to-back meetings detected (less than 5 minutes between meetings)${b2bDelta > 20 ? `, up ${Math.round(b2bDelta)}% from last week` : ''}. This leaves no recovery time between sessions.`,
      confidence: conf,
    });
    risks.push(
      'These calendar sequences leave five minutes or less between sessions. Validate whether the affected teams had enough protected focus time elsewhere in the week.'
    );
    // Only suggest fixing back-to-back if meetings are not already declining overall
    if (meetingsTrending >= -10) {
      recommendations.push(
        'Encourage managers to add 10-minute buffers between meetings. If someone has more than 3 back-to-back meetings per day, work with them to reschedule or decline at least one.'
      );
    }
  }

  // Messaging analysis
  if (!isMetricBlocked('messages') && messagingComparison.comparable && (twMessages > 0 || lwMessages > 0)) {
    const msgDelta = lwMessages > 0 ? ((twMessages - lwMessages) / lwMessages) * 100 : 0;
    if (msgDelta > 25) {
      const conf = obsConfidence([msgDelta > 40, twMeetings >= lwMeetings]);
      observations.push({
        text: `Team messaging is up ${Math.round(msgDelta)}% (${lwMessages} → ${twMessages} messages). This may indicate increased coordination needs or an active project phase.`,
        confidence: conf,
      });
    } else if (msgDelta < -25 && lwMessages > 5) {
      const conf = obsConfidence([
        msgDelta < -40,
        twMeetings <= lwMeetings,
        tw.channels < lw.channels,
      ]);
      observations.push({
        text: `Team messaging dropped ${Math.abs(Math.round(msgDelta))}% (${lwMessages} → ${twMessages}). The metadata does not show whether this reflects workload, channel choice, leave, team connection, or a coverage change.`,
        confidence: conf,
      });
      risks.push(
        'Communication volume fell without a matching measured workload decline. Validate channel coverage and ask what changed before interpreting the pattern.'
      );
      recommendations.push(
        'Check in with team leads to understand the drop. If teams are siloing, consider reinstating a brief async standup or weekly sync.'
      );
    }
  }

  // After-hours analysis
  if (
    !isMetricBlocked('after_hours') &&
    twObservedMessageCount > 0 &&
    (twAfterHoursMessageCount > 0 || tw.afterHoursEmail > 0.15)
  ) {
    const totalAfterHours = twAfterHoursMessageCount;
    const afterHoursRatioPct = Math.round((tw.afterHoursRatio || 0) * 100);
    if (afterHoursRatioPct >= 30) {
      const conf = obsConfidence([
        afterHoursRatioPct >= 40,
        tw.afterHoursRatio > lw.afterHoursRatio,
        tw.meetingHours > 15,
      ]);
      observations.push({
        text: `${totalAfterHours} of ${twObservedMessageCount} observed messages occurred outside configured working hours (${afterHoursRatioPct}%). Coverage: ${metricReadiness.after_hours.mappedUsers} of ${totalUsers} employees.`,
        confidence: conf,
      });
      risks.push(
        'After-hours messaging is above SignalTrue’s review threshold. This describes message timing, not work duration or its cause; confirm deadlines, time zones, and working agreements.'
      );
      recommendations.push(
        'Implement "quiet hours" in Teams/Slack (e.g., schedule send for next morning). Leadership should model boundary-setting by not sending after 6pm.'
      );
    } else if (afterHoursRatioPct >= 15) {
      observations.push({
        text: `${totalAfterHours} of ${twObservedMessageCount} observed messages occurred outside configured working hours (${afterHoursRatioPct}%). The result remains a directional messaging observation.`,
        confidence: 'Low',
      });
    }
    if (messagingComparison.comparable && tw.afterHoursRatio > lw.afterHoursRatio && lw.afterHoursRatio > 0) {
      const afterHoursDrift = Math.round(
        ((tw.afterHoursRatio - lw.afterHoursRatio) / lw.afterHoursRatio) * 100
      );
      if (afterHoursDrift > 20) {
        observations.push({
          text: `After-hours ratio increased ${afterHoursDrift}% compared to last week — this is a negative trend.`,
          confidence: 'Medium',
        });
      }
    }
  }

  // Calendar-based evidence stands on its own even without Teams chat access.
  if (
    !isMetricBlocked('meeting_hours') &&
    tw.afterHoursMeetingStarts > 0
  ) {
    observations.push({
      text: `${Math.round(tw.afterHoursMeetingStarts)} observed meeting starts fell outside the configured working schedule. This does not establish overtime or duration; confirm local time zones and working arrangements.`,
      confidence: 'Low',
    });
  }

  // Observed meeting-free calendar gaps (not proof of focus or recovery)
  if (
    !isMetricBlocked('focus_time') && calendarComparison.comparable &&
    tw.focusTimeAvailability != null &&
    tw.focusTimeAvailability > 0
  ) {
    if (
      sixWeekAvg.focusTimeAvailability > 0 &&
      tw.focusTimeAvailability < sixWeekAvg.focusTimeAvailability * 0.85
    ) {
      const conf = obsConfidence([
        tw.focusTimeAvailability < 7.5,
        tw.calendarFragmentation > 60,
        tw.backToBack > 5,
      ]);
      observations.push({
        text: `Observed gaps of at least 90 minutes between meetings total ${fmtNum(tw.focusTimeAvailability, 1)} hours across calendars with events (a lower bound; not evidence of focus or rest), below the organization's ${fmtNum(sixWeekAvg.focusTimeAvailability, 1)}h weekly baseline.`,
        confidence: conf,
      });
      risks.push(
        'Observed long gaps between meetings fell below baseline. Verify source coverage and meeting patterns before interpreting this change.'
      );
    }
  }

  // Calendar fragmentation (new metric)
  if (!isMetricBlocked('fragmentation') && calendarComparison.comparable && tw.calendarFragmentation > 60) {
    const conf = obsConfidence([
      tw.calendarFragmentation > 75,
      tw.backToBack > 5,
      tw.focusTimeAvailability < 15,
    ]);
    observations.push({
      text: `Calendar fragmentation score is ${fmtNum(tw.calendarFragmentation, 0)}/100, reflecting more short gaps and meetings spread across the day.`,
      confidence: conf,
    });
  }

  const signalReadinessKey = (signalType) =>
    ({
      'meeting-load-spike': 'meeting_hours',
      'after-hours-creep': 'after_hours',
      'focus-erosion': 'focus_time',
      'recovery-deficit': 'after_hours',
      'context-switching': 'fragmentation',
      'meeting-exclusion': 'meetings',
      'message-volume-drop': 'messages',
      boundary_erosion: 'after_hours',
      recovery_collapse: 'after_hours',
      meeting_fatigue: 'meeting_hours',
      cognitive_overload: 'fragmentation',
      overcommitment_risk: 'meeting_hours',
      systemic_overload: 'meeting_hours',
      async_breakdown: 'messages',
      passive_disengagement: 'messages',
    })[signalType] || null;
  const eligibleTwSignals = twSignals.filter((signal) => {
    const key = signalReadinessKey(signal.signalType);
    return !key || (isMetricEligible(key) &&
      (['after_hours', 'messages'].includes(key) ? messagingComparison : calendarComparison).comparable);
  });
  const eligibleTwCKSignals = twCKSignals.filter((signal) => {
    const key = signalReadinessKey(signal.signalType);
    return !key || (isMetricEligible(key) &&
      (['after_hours', 'messages'].includes(key) ? messagingComparison : calendarComparison).comparable);
  });

  // Signals analysis. Any signal backed by a blocked metric is excluded from alerts and status.
  if (eligibleTwSignals.length > 0) {
    const criticalSignals = eligibleTwSignals.filter((s) => s.severity === 'Critical');
    const riskSignals = eligibleTwSignals.filter((s) => s.severity === 'Risk');

    if (criticalSignals.length > 0) {
      const signalNames = criticalSignals.map((s) => {
        const pres = SIGNAL_TYPE_PRESENTATION[s.signalType];
        return pres?.businessTitle || s.title;
      });
      observations.push({
        text: `${criticalSignals.length} strong internal review signal(s) detected: ${signalNames.join('; ')}.`,
        confidence: 'High',
      });

      for (const sig of criticalSignals) {
        const pres = SIGNAL_TYPE_PRESENTATION[sig.signalType];
        if (pres) {
          risks.push(`${pres.businessTitle}: ${pres.whatItMeans}`);
        }
        if (sig.recommendedActions?.length > 0) {
          recommendations.push(sig.recommendedActions[0].action);
        }
      }
    }
    if (riskSignals.length > 0) {
      const signalNames = riskSignals.map((s) => {
        const pres = SIGNAL_TYPE_PRESENTATION[s.signalType];
        return pres?.businessTitle || s.title;
      });
      observations.push({
        text: `${riskSignals.length} elevated internal review signal(s) detected: ${signalNames.join('; ')}.`,
        confidence: 'Medium',
      });
    }
  }

  // CK Signals analysis
  const highCK = eligibleTwCKSignals.filter((s) => s.severity >= 65);
  if (highCK.length > 0) {
    for (const ck of highCK.sort((a, b) => b.severity - a.severity).slice(0, 3)) {
      const label = CK_SIGNAL_LABELS[ck.signalType] || {};
      const conf = ck.severity >= 80 ? 'High' : 'Medium';
      observations.push({
        text: `${label.label || ck.signalType} signal detected (severity ${ck.severity}/100): ${ck.explanation || ''}`,
        confidence: conf,
      });
      if (label.rec) recommendations.push(label.rec);
    }
  }

  // Determine overall health verdict — uses escalation service (5-level)
  const critCount =
    eligibleTwSignals.filter((s) => s.severity === 'Critical').length +
    eligibleTwCKSignals.filter((s) => s.severity >= 80).length;
  const riskCount =
    eligibleTwSignals.filter((s) => s.severity === 'Risk').length +
    eligibleTwCKSignals.filter((s) => s.severity >= 65 && s.severity < 80).length;
  const statusEligibleTeamBDIData =
    Object.values(metricReadiness).filter((item) => item.eligibleForStatus).length >= 4
      ? teamBDIData
      : [];
  const driftingTeams = statusEligibleTeamBDIData.filter((t) =>
    ['Early Drift', 'Developing Drift', 'Critical Drift'].includes(t.bdi.driftState)
  );

  // ─── Real weekly history (single source: sixWeekOrgMetricsArr, same data as WoW table) ───
  const weekBuckets = new Map();
  for (const rec of sixWeekOrgMetricsArr) {
    const d = new Date(rec.date);
    const weekIdx = Math.floor((thisWeekStart - d) / (7 * 24 * 60 * 60 * 1000));
    if (weekIdx < 0 || weekIdx > 5) continue;
    if (!weekBuckets.has(weekIdx)) weekBuckets.set(weekIdx, []);
    weekBuckets.get(weekIdx).push(rec);
  }
  // Newest-first (escalation service expects this ordering)
  const weeklyHistoryNewestFirst = [...weekBuckets.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([weekIdx, recs]) => ({
      weeksAgo: weekIdx + 1,
      weekStart: new Date(thisWeekStart.getTime() - (weekIdx + 1) * 7 * 86400000).toISOString(),
      meetings: historicalMetricPerPerson(weekIdx, recs, 'meetingCount7d'),
      meetingHours: historicalMetricPerPerson(weekIdx, recs, 'meetingDurationTotalHours7d'),
      messagesPerPerson: historicalMetricPerPerson(weekIdx, recs, 'messageCount7d'),
      backToBack: historicalMetricPerPerson(weekIdx, recs, 'backToBackMeetingBlocks'),
      afterHoursRatio: avgField(recs, 'afterHoursMessageRatio'),
      afterHoursRatioPct: Math.round(avgField(recs, 'afterHoursMessageRatio') * 100),
      focusTimeAvailability: historicalMetricPerPerson(weekIdx, recs, 'focusTimeAvailabilityHours'),
      calendarFragmentation: avgField(recs, 'calendarFragmentationScore'),
    }));

  // Build organization status from eligible metrics only. Blocked and directional-only
  // metrics remain visible with their readiness, but cannot move the headline status.
  const statusReadinessKey = {
    meetingHours: 'meeting_hours',
    backToBack: 'back_to_back',
    afterHoursRatio: 'after_hours',
    focusTimeAvailability: 'focus_time',
    calendarFragmentation: 'fragmentation',
    recurringBurden: 'recurring_load',
    asyncVolume: 'messages',
  };
  const comparisonForStatusKey = (statusKey) =>
    ['afterHoursRatio', 'asyncVolume'].includes(statusKey)
      ? messagingComparison
      : calendarComparison;
  const isStatusEligible = (statusKey, readinessKey) =>
    isMetricEligible(readinessKey) && comparisonForStatusKey(statusKey).comparable;
  const statusValue = (statusKey, value) =>
    isStatusEligible(statusKey, statusReadinessKey[statusKey]) ? value : null;
  const eligibleMetricKeys = Object.entries(statusReadinessKey)
    .filter(([statusKey, readinessKey]) => isStatusEligible(statusKey, readinessKey))
    .map(([statusKey]) => statusKey);
  const blockedMetricKeys = Object.entries(statusReadinessKey)
    .filter(([statusKey, readinessKey]) => !isStatusEligible(statusKey, readinessKey))
    .map(([statusKey]) => statusKey);
  const statusMetrics = (values) =>
    Object.fromEntries(
      Object.entries(statusReadinessKey).map(([statusKey]) => [
        statusKey,
        statusValue(statusKey, values[statusKey]),
      ])
    );
  const orgStatus =
    eligibleMetricKeys.length === 0
      ? {
          status: 'Insufficient data',
          confidence: 'Low',
          reason: 'No eligible metric has enough coverage and event volume for status assessment.',
          deterioratingMetrics: [],
          weeksPersisted: 0,
          escalationAction: null,
          notifyLevel: 'report_only',
        }
      : calculateTeamStatus({
          currentMetrics: statusMetrics(tw),
          previousMetrics: statusMetrics(lw),
          weeklyHistory: [
            { ...statusMetrics(tw), weekStart: thisWeekStart.toISOString() },
            ...weeklyHistoryNewestFirst.map((week) => ({
              ...statusMetrics(week), weekStart: week.weekStart,
            })),
          ],
          baseline: {},
          contextTags,
          bdiData:
            driftingTeams.length > 0
              ? driftingTeams.sort((a, b) => b.bdi.driftScore - a.bdi.driftScore)[0].bdi
              : null,
        });
  orgStatus.eligibleMetrics = eligibleMetricKeys.length;
  orgStatus.blockedMetrics = blockedMetricKeys.length;
  orgStatus.eligibleMetricKeys = eligibleMetricKeys;
  orgStatus.blockedMetricKeys = blockedMetricKeys;

  let verdictText =
    dataReadinessStatus === 'Ready' ? orgStatus.status : 'Data mapping needs attention';
  let verdictConfidence = dataReadinessStatus === 'Ready' ? orgStatus.confidence : 'Low';
  let verdictSummary =
    dataReadinessStatus === 'Ready'
      ? orgStatus.reason
      : `SignalTrue is receiving workplace metadata, but ${mappedActorEventCount}/${totalActivityEvents} activity events are mapped to users and ${readyTeamCount}/${eligibleTeamReadiness.length} eligible teams are ready this week. Modeled work-pattern conclusions are unavailable until attribution and team readiness improve.`;
  let displayEscalationAction = orgStatus.escalationAction;

  // If no observations were generated but we have data, add a neutral one
  if (observations.length === 0 && twTotal > 0) {
    observations.push({
      text: `Overall work activity is stable with ${twTotal} events tracked across ${connectedSources.length} data source(s). No significant changes detected week-over-week.`,
      confidence: 'Low',
    });
  }

  // ─── AI Analysis Layer ───
  // Single source of truth: the AI receives EXACTLY the numbers shown in the
  // week-over-week table (raw counts + per-person figures) plus real weekly
  // history — never a separately computed dataset.
  const weeklyHistory = [...weeklyHistoryNewestFirst].reverse(); // oldest first for the prompt

  const employeeCount = totalUsers; // already fetched above for coverage
  const aiAnalysis = await generateWeeklyAIAnalysis({
    orgName: org.name,
    industry: org.industry || 'Other',
    orgSize: org.size || `${employeeCount} employees`,
    teamCount: teams.length,
    employeeCount,
    connectedUserCount, // how many users have calendar data — AI uses this for context
    coveragePct, // % of org with data — AI can flag low coverage
    metricReadiness,
    afterHoursCounts: {
      numerator: twAfterHoursMessageCount,
      denominator: twObservedMessageCount,
    },
    tw,
    lw,
    sixWeekAvg, // per-person figures (matches "Workload detail" table rows)
    sixWeekRawAvg, // raw event counts (matches "Meetings"/"Messages" table rows)
    weeklyHistory, // real 6-week trend, oldest first
    dataAnomalies: [
      ...dataAnomalies.map((a) => a.text),
      ...(calendarComparison.comparable ? [] : [
        'Calendar period comparison is not verified: ' + calendarComparison.reason +
        ' Preserve observed values but withhold deterioration or causal claims.'
      ]),
      ...(messagingComparison.comparable ? [] : [
        'Messaging period comparison is not verified: ' + messagingComparison.reason +
        ' Show observed counts only; do not interpret percentage growth or infer a cause.'
      ]),
    ],
    suspectMetrics: [...suspectMetrics],
    twMeetings,
    lwMeetings,
    twMessages,
    lwMessages,
    twSignals: eligibleTwSignals,
    lwSignals,
    twCKSignals: eligibleTwCKSignals,
    lwCKSignals,
    teamBDIData: statusEligibleTeamBDIData,
    observations: observations.map((o) => (typeof o === 'string' ? o : o.text)),
    risks,
    connectedSources,
    contextTags,
    teamStatus: orgStatus.status,
  });

  // ─── New falsifiable prediction for next week (rule-based, machine-gradable) ───
  // One concrete numeric call per week. Graded automatically in the next brief.
  let newPrediction = null;
  const alreadyPredictedThisWeek = priorPredictions.some(
    (p) => Math.abs(new Date(p.weekStart) - thisWeekStart) < 24 * 60 * 60 * 1000
  );
  if (!alreadyPredictedThisWeek) {
    const mhPerDay = tw.meetingHours / 5;
    const afterHoursPct = Math.round((tw.afterHoursRatio || 0) * 100);
    let candidate = null;
    if (
      isMetricEligible('meeting_hours') &&
      sixWeekAvg.meetingHours > 0 &&
      tw.meetingHours > sixWeekAvg.meetingHours * 1.15 &&
      tw.meetingHours >= lw.meetingHours * 0.95
    ) {
      // Sustained heavy meeting load → predict it persists unless someone intervenes
      const threshold = Math.round(tw.meetingHours * 0.9 * 10) / 10;
      candidate = {
        metric: 'meetingHours',
        comparator: 'gte',
        threshold,
        baselineValue: Math.round(tw.meetingHours * 10) / 10,
        statement: `If nothing changes, meeting hours will stay above ${threshold}h per person next week (currently ${fmtNum(tw.meetingHours, 1)}h, ~${fmtNum(mhPerDay, 1)}h/day).`,
      };
    } else if (
      isMetricEligible('after_hours') &&
      !suspectMetrics.has('afterHours') &&
      afterHoursPct >= 20
    ) {
      candidate = {
        metric: 'afterHoursRatioPct',
        comparator: 'gte',
        threshold: 15,
        baselineValue: afterHoursPct,
        statement: `After-hours messaging (${afterHoursPct}%) will remain above 15% next week unless the measured pattern changes.`,
      };
    } else if (
      isMetricEligible('meetings') &&
      twMeetings > 0 &&
      lwMeetings > 0 &&
      twMeetings < lwMeetings * 0.85
    ) {
      // Downward trend → predict it holds (falsifiable stability call)
      const threshold = Math.round(lwMeetings * 1.0);
      candidate = {
        metric: 'meetings',
        comparator: 'lte',
        threshold,
        baselineValue: twMeetings,
        statement: `The drop in meeting volume will hold: next week's meeting count stays at or below ${threshold} (this week: ${twMeetings}).`,
      };
    } else if (isMetricEligible('meetings') && twMeetings > 0) {
      // Stability call — still falsifiable
      const threshold = Math.round(twMeetings * 1.25);
      candidate = {
        metric: 'meetings',
        comparator: 'lte',
        threshold,
        baselineValue: twMeetings,
        statement: `No meeting-load spike expected: next week's meeting count stays below ${threshold} (this week: ${twMeetings}).`,
      };
    }
    if (candidate) {
      try {
        const saved = await BriefPrediction.create({
          orgId: org._id,
          weekStart: thisWeekStart,
          ...candidate,
        });
        newPrediction = saved.toObject();
      } catch (err) {
        console.error('[WeeklyBrief] Failed to save prediction:', err.message);
        newPrediction = candidate; // still render it even if persistence failed
      }
    }
  }

  const actionMetric = {
    meetingHours: {
      readinessKey: 'meeting_hours',
      label: 'Meeting participant-hours per person',
      measure: 'meeting participant-hours per person',
      question:
        'Meeting participant-hours moved this week. Was this caused by a project milestone, or has recurring coordination load changed?',
      experiment:
        'For the next two weeks, remove or shorten one recurring meeting from the affected team.',
      success:
        'Meeting participant-hours per person return toward baseline without increased after-hours messaging.',
    },
    backToBack: {
      readinessKey: 'back_to_back',
      label: 'Consecutive meeting blocks',
      measure: 'consecutive meeting blocks per person',
      question:
        'Consecutive meeting blocks increased. Was this a planned review cycle, or did calendar spacing change?',
      experiment:
        'For the next two weeks, add a ten-minute buffer to one recurring meeting sequence.',
      success: 'Consecutive meeting blocks per person return toward baseline.',
    },
    afterHoursRatio: {
      readinessKey: 'after_hours',
      label: 'After-hours messaging',
      measure: 'after-hours message count and share, with represented-user coverage',
      question:
        'After-hours messaging changed. Do time zones, a deadline, or working agreements explain the observed timing?',
      experiment:
        'For the next two weeks, test scheduled-send guidance for the affected team after configured working hours.',
      success:
        'After-hours message count returns toward baseline without a rise in unresolved coordination load.',
    },
    focusTimeAvailability: {
      readinessKey: 'focus_time',
      label: 'Uninterrupted calendar availability',
      measure: 'uninterrupted calendar availability per person',
      question:
        'Uninterrupted calendar availability declined. Was this a temporary planning cycle, or did meeting distribution change?',
      experiment:
        'For the next two weeks, protect one two-hour no-meeting block for the affected team.',
      success: 'Uninterrupted calendar availability per person returns toward baseline.',
    },
    calendarFragmentation: {
      readinessKey: 'fragmentation',
      label: 'Schedule fragmentation',
      measure: 'schedule fragmentation index',
      question:
        'Schedule fragmentation increased. Which meeting pattern spread the day into shorter gaps?',
      experiment:
        'For the next two weeks, cluster one recurring meeting sequence into a single time block.',
      success: 'The schedule fragmentation index returns toward baseline.',
    },
    recurringBurden: {
      readinessKey: 'recurring_load',
      label: 'Recurring meeting load',
      measure: 'recurring meeting load share',
      question:
        'Recurring meeting load increased. Which newly recurring commitment explains the change?',
      experiment:
        'For the next two weeks, remove or shorten one recurring meeting from the affected team.',
      success: 'Recurring meeting load share returns toward baseline.',
    },
    asyncVolume: {
      readinessKey: 'messages',
      label: 'Message volume',
      measure: 'observed message count with represented-user coverage',
      question:
        'Observed message volume changed. Did work move channels, did coverage change, or did coordination demand change?',
      experiment: 'For the next two weeks, test one agreed asynchronous update cadence.',
      success:
        'Message volume returns toward baseline without increased meeting participant-hours.',
    },
  };
  const affectedStatusKey = orgStatus.deterioratingMetrics?.[0] || null;
  const affected = actionMetric[affectedStatusKey] || null;
  const actionability = determineActionability({
    evidence: orgStatus.confidence,
    readiness: affected ? metricReadiness[affected.readinessKey]?.readiness : 'blocked',
    persistence: orgStatus.weeksPersisted,
    severity: orgStatus.status,
  });
  const observedProblem = observations.find((item) => !item.text?.startsWith('⚠️'))?.text || null;
  let gatedPrimaryAction = null;
  if (affected && actionability !== ACTIONABILITY.NO_ACTION && observedProblem) {
    const diagnostic = actionability === ACTIONABILITY.DIAGNOSTIC_QUESTION;
    gatedPrimaryAction = {
      observedProblem,
      evidenceGrade: orgStatus.confidence,
      affectedMetric: affected.label,
      action: diagnostic ? affected.question : affected.experiment,
      owner: 'Team lead',
      effort: diagnostic ? 'Low' : actionability === ACTIONABILITY.INTERVENTION ? 'Medium' : 'Low',
      reviewWindow: diagnostic ? '7 days' : '14 days',
      measure: affected.measure,
      successCondition: diagnostic
        ? 'The cause is documented and the next brief has adequate data to decide whether an experiment is justified.'
        : affected.success,
      actionability,
    };
  }
  const evidenceSignals = observations.map((item, index) => ({
    observation: item.text || String(item),
    evidence: {
      grade: item.confidence || 'Low',
      metric: index === 0 ? affected?.label || null : null,
      readiness: index === 0 && affected ? metricReadiness[affected.readinessKey] : null,
    },
    interpretation:
      risks[index] || 'The observation does not by itself establish a cause or outcome.',
    alternativeExplanation:
      'A launch, planning cycle, leave pattern, time-zone mix, channel change, or temporary project review may explain the movement.',
    actionability: index === 0 ? actionability : ACTIONABILITY.DIAGNOSTIC_QUESTION,
    recommendedNextStep:
      index === 0 && gatedPrimaryAction
        ? gatedPrimaryAction.action
        : 'Ask what changed before adjusting policy or workload.',
  }));
  const preRenderValidation = validateWeeklyBriefConsistency({
    status: {
      label: verdictText,
      evidenceGrade: verdictConfidence,
      deterioratingMetrics: orgStatus.deterioratingMetrics,
    },
    metrics: [
      {
        key: 'after_hours',
        statusKey: 'afterHoursRatio',
        unit: '%',
        current:
          twObservedMessageCount > 0 && !isMetricBlocked('after_hours')
            ? Math.round((tw.afterHoursRatio || 0) * 100)
            : null,
        numerator: twAfterHoursMessageCount,
        denominator: twObservedMessageCount,
        available: twObservedMessageCount > 0 && !isMetricBlocked('after_hours'),
        readiness: metricReadiness.after_hours,
      },
    ],
    actions: { primary: gatedPrimaryAction },
    signals: [
      ...eligibleTwSignals.map((signal) => ({ severity: signal.severity })),
      ...eligibleTwCKSignals.map((signal) => ({ severity: signal.severity })),
    ],
  });
  if (!preRenderValidation.valid) {
    console.error(
      '[WeeklyBrief] Pre-render consistency diagnostics',
      JSON.stringify(preRenderValidation.diagnostics)
    );
    gatedPrimaryAction = preRenderValidation.brief.actions.primary;
    if (preRenderValidation.brief.status?.label !== verdictText) {
      verdictText = preRenderValidation.brief.status.label;
      verdictConfidence = preRenderValidation.brief.status.evidenceGrade || 'Low';
      verdictSummary = preRenderValidation.brief.status.reason || verdictSummary;
      displayEscalationAction = null;
    }
    if (preRenderValidation.brief.metrics[0]?.available === false) {
      suspectMetrics.add('afterHours');
    }
  }

  // ════════════════════════════════════════════════════════════
  // BUILD THE HTML — Optimized for 60-second scan
  // Structure:
  //   1. Header (status + confidence + 1-line summary)
  //   2. Key Metrics Snapshot (5 metrics)
  //   3. What Changed (3 bullets max)
  //   4. Why It Matters (2 bullets max)
  //   5. Recommended Actions — role-based (HR / Manager / CTA)
  //   6. Manager Discussion Prompts
  //   7. AI Hypotheses (if available)
  //   8. Week-over-Week Comparison (with 6-week avg column)
  //   9. Drift Signals Detail (kept but compact)
  //  10. Team Health (BDI)
  //  11. Data-readiness appendix
  //  12. Footer
  // ════════════════════════════════════════════════════════════

  const confBadgeColor =
    verdictConfidence === 'High'
      ? '#10b981'
      : verdictConfidence === 'Medium'
        ? '#f59e0b'
        : '#9ca3af';

  let html = '';

  // ─── Header ───
  html += `<div style="font-family:'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:680px;margin:0 auto;color:#0f172a;background:#ffffff;border:1px solid #d9e2ee;border-radius:14px;overflow:hidden;box-shadow:0 18px 45px rgba(15,23,42,.08);">`;
  html += `<div style="background:#0f172a;padding:30px 34px 24px;color:white;">`;
  html += `<div style="font-size:10px;color:#94a3b8;text-transform:uppercase;letter-spacing:1.6px;font-weight:800;margin-bottom:8px;">Weekly Intelligence Brief</div>`;
  html += `<h1 style="margin:0 0 6px 0;font-size:26px;font-weight:750;letter-spacing:-.3px;">${org.name}</h1>`;
  html += `<p style="margin:0;font-size:13px;color:#cbd5e1;">${thisWeekStart.toLocaleDateString('en-US', { timeZone: reportingTimeZone, month: 'short', day: 'numeric' })} – ${new Date(reportEnd.getTime() - 1).toLocaleDateString('en-US', { timeZone: reportingTimeZone, month: 'short', day: 'numeric', year: 'numeric' })}</p>`;
  html += `</div>`;

  // ─── 1. Verdict Banner (status + confidence + summary) ───
  html += `<div style="padding:22px 34px;border-bottom:1px solid #e2e8f0;background:#ffffff;">`;
  html += `<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:10px;">`;
  html += `<div>`;
  html += `<p style="margin:0 0 6px 0;font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:1.3px;color:#64748b;">Executive readout</p>`;
  html += `<h2 style="margin:0;font-size:20px;color:#0f172a;font-weight:750;">${verdictText}</h2>`;
  html += `</div>`;
  html += `<p style="margin:2px 0 0 0;font-size:12px;color:#6b7280;text-align:right;">`;
  html += `<span style="${S.badge(confBadgeColor + '20', confBadgeColor)}">Evidence grade: ${verdictConfidence}</span>`;
  if (contextTags.length > 0) {
    html += ` <span style="${S.badge('#dbeafe', '#2563eb')}">Context: ${contextTags.map((t) => t.tag.replace(/_/g, ' ')).join(', ')}</span>`;
  }
  html += `</p>`;
  html += `</div>`;
  html += `<p style="${S.p} margin:0;color:#0f172a;font-size:15px;">${verdictSummary}</p>`;
  if (displayEscalationAction && verdictText !== STATUS_LEVELS.STABLE) {
    html += `<p style="${S.pSmall} margin:4px 0 0 0;"><strong>Escalation:</strong> ${displayEscalationAction}</p>`;
  }
  // Baseline tenure — comparisons against your own history get sharper every week
  html += `<p style="${S.pSmall} margin:8px 0 0 0;">Baselines built on <strong>${weeksOfHistory} week${weeksOfHistory === 1 ? '' : 's'}</strong> of your organization's history${weeksOfHistory < 6 ? ' — still calibrating; trend conclusions strengthen after 6 weeks' : ''}.</p>`;
  html += `</div>`;

  // ─── 2. Key Metrics Snapshot (5 metrics) ───
  html += `<div style="padding:18px 26px;background:#f8fafc;border-bottom:1px solid #e2e8f0;">`;
  html += `<div style="display:flex;gap:10px;flex-wrap:wrap;">`;

  const snapshotMetrics = [
    {
      label: 'Meetings',
      value: twMeetings,
      change: isMetricBlocked('meetings')
        ? 'Insufficient data'
        : pctChangeLabel(twMeetings, lwMeetings),
      readiness: `${metricReadiness.meetings.mappedUsers}/${totalUsers} people represented`,
      color: twMeetings > lwMeetings ? '#ef4444' : '#10b981',
    },
    {
      label: 'Meeting participant-hours',
      value: isMetricBlocked('meeting_hours')
        ? 'Insufficient data'
        : `${fmtNum(tw.meetingHours, 1)}h`,
      change: isMetricBlocked('meeting_hours')
        ? 'Insufficient data'
        : pctChangeLabel(tw.meetingHours, lw.meetingHours),
      readiness: `${metricReadiness.meeting_hours.mappedUsers}/${totalUsers} people represented`,
      color: tw.meetingHours > lw.meetingHours ? '#ef4444' : '#10b981',
    },
    suspectMetrics.has('afterHours') || isMetricBlocked('after_hours')
      ? {
          label: 'After-hours messaging',
          value: twObservedMessageCount === 0 ? 'No usable observations' : 'Insufficient data',
          change:
            twObservedMessageCount === 0
              ? `${metricReadiness.after_hours.mappedUsers}/${totalUsers} people represented`
              : `${twAfterHoursMessageCount} of ${twObservedMessageCount} messages · ${metricReadiness.after_hours.mappedUsers}/${totalUsers} people`,
          readiness: metricReadiness.after_hours.reason,
          color: '#f59e0b',
        }
      : {
          label: 'After-hours messaging',
          value: `${twAfterHoursMessageCount} of ${twObservedMessageCount}`,
          change: `${Math.round((tw.afterHoursRatio || 0) * 100)}% outside configured hours · ${pctChangeLabel(tw.afterHoursRatio, lw.afterHoursRatio)}`,
          readiness: `${metricReadiness.after_hours.mappedUsers}/${totalUsers} people represented`,
          color: tw.afterHoursRatio > lw.afterHoursRatio ? '#ef4444' : '#10b981',
        },
    suspectMetrics.has('focusTime') || isMetricBlocked('focus_time')
      ? {
          label: 'Uninterrupted Time',
          value: 'Insufficient data',
          change: metricReadiness.focus_time.reason,
          readiness: `${metricReadiness.focus_time.mappedUsers}/${totalUsers} people represented`,
          color: '#9ca3af',
        }
      : {
          label: 'Uninterrupted Time',
          value: tw.focusTimeAvailability ? `${fmtNum(tw.focusTimeAvailability, 1)}h` : '—',
          change:
            tw.focusTimeAvailability && lw.focusTimeAvailability
              ? pctChangeLabel(tw.focusTimeAvailability, lw.focusTimeAvailability)
              : '—',
          readiness: `${metricReadiness.focus_time.mappedUsers}/${totalUsers} people represented`,
          color: tw.focusTimeAvailability < lw.focusTimeAvailability ? '#ef4444' : '#10b981',
        },
    {
      label: 'Active Alerts',
      value: `${eligibleTwSignals.length + eligibleTwCKSignals.length}`,
      change:
        critCount > 0
          ? `${critCount} strong review`
          : riskCount > 0
            ? `${riskCount} elevated review`
            : 'No review rule fired',
      color: critCount > 0 ? '#ef4444' : '#6b7280',
      readiness: `${blockedMetricKeys.length} blocked metric(s) excluded`,
    },
  ];

  for (const m of snapshotMetrics) {
    html += `<div style="flex:1;min-width:105px;text-align:left;padding:14px 15px;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;">
      <div style="font-size:21px;font-weight:750;color:#0f172a;letter-spacing:-.2px;">${m.value}</div>
      <div style="font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:.7px;font-weight:800;margin-top:6px;">${m.label}</div>
      <div style="font-size:11px;color:${m.color};font-weight:700;margin-top:4px;">${m.change}</div>
      ${m.readiness ? `<div style="font-size:10px;color:#64748b;margin-top:4px;">${m.readiness}</div>` : ''}
    </div>`;
  }
  html += `</div>`;
  html += `</div>`;

  // (Data readiness + team readiness moved to the appendix — the HR reader gets
  //  insight first; setup detail lives at the bottom for the admin.)

  // ─── 2b. Work-pattern model snapshot ───
  html += `<div style="padding:20px 34px;border-bottom:1px solid #e2e8f0;background:#ffffff;">`;
  html += `<h3 style="${S.h3} margin:0 0 12px 0;">Work-pattern deviation model</h3>`;
  if (eligibleEngagementSnapshot) {
    const engagementColor =
      eligibleEngagementSnapshot.avgStrainRisk >= 70
        ? '#dc2626'
        : eligibleEngagementSnapshot.avgStrainRisk >= 50
          ? '#f59e0b'
          : eligibleEngagementSnapshot.avgStrainRisk >= 30
            ? '#2563eb'
            : '#16a34a';
    html += `<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px;">`;
    html += `<div style="flex:1;min-width:130px;padding:13px 15px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;"><div style="font-size:21px;font-weight:750;color:${engagementColor};">${eligibleEngagementSnapshot.avgStrainRisk}/100</div><div style="font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:.7px;font-weight:800;margin-top:6px;">Deviation index (model)</div></div>`;
    html += `<div style="flex:1;min-width:130px;padding:13px 15px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;"><div style="font-size:21px;font-weight:750;color:#0f172a;">${eligibleEngagementSnapshot.avgDataReadiness}/100</div><div style="font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:.7px;font-weight:800;margin-top:6px;">Data readiness</div></div>`;
    html += `<div style="flex:1;min-width:130px;padding:13px 15px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;"><div style="font-size:21px;font-weight:750;color:#0f172a;">${eligibleEngagementSnapshot.strainedTeams}</div><div style="font-size:10px;color:#64748b;text-transform:uppercase;letter-spacing:.7px;font-weight:800;margin-top:6px;">Teams above review band</div></div>`;
    html += `</div>`;
    const driverText =
      eligibleEngagementSnapshot.drivers.length > 0
        ? ` Main modeled drivers: ${eligibleEngagementSnapshot.drivers
            .map((driver) => `${engagementDriverLabel(driver.driver)} (${driver.score}/100)`)
            .join(', ')}.`
        : '';
    html += `<p style="${S.p} margin:0;"><strong>What it means:</strong> This internal index summarizes changes in recovery time, focus availability, responsiveness, collaboration, and coordination metadata.${driverText}</p>`;
    html += `<p style="${S.pSmall} margin-top:8px;"><strong>Review rule:</strong> an 8+ point increase or an elevated/strong band prompts a review of the underlying metrics and team context. This is a product rule, not a validated scientific threshold.</p>`;
    html += `<p style="${S.pSmall} margin-top:8px;">This model does not measure engagement and is not a probability, diagnosis, attrition predictor, or performance score.</p>`;
  } else {
    const blockedTeams = teamReadiness.filter((team) => team.status !== 'Ready for scoring');
    const suppressionReason = recentEngagementSuppressions[0]?.reason;
    html += `<p style="${S.p} margin:0;"><strong>No work-pattern model yet.</strong> The model requires team-level metadata mapped to at least ${minimumTeamSize} active ${minimumTeamSize === 1 ? 'person' : 'people'} per team. It uses calendar and collaboration patterns only; no individual names, message content, or sentiment analysis.</p>`;
    if (blockedTeams.length > 0 || suppressionReason) {
      html += `<div style="${S.warnBox}">`;
      html += `<p style="${S.p} margin:0;"><strong>Why it is blocked:</strong> ${
        suppressionReason
          ? suppressionReason.replace(/_/g, ' ')
          : 'named teams do not yet have enough mapped activity'
      }.</p>`;
      html += `</div>`;
    }
  }
  html += `</div>`;

  // ─── 3. What Changed This Week (top 3 observations) ───
  html += `<div style="${S.card}">`;
  html += `<h3 style="${S.h3} margin-top:0;">What changed</h3>`;
  const topObs = evidenceSignals.slice(0, 3);
  if (topObs.length > 0) {
    for (const obs of topObs) {
      const isWarning = obs.observation.startsWith('⚠️');
      const evidenceGrade = obs.evidence?.grade || 'Low';
      const confColor =
        evidenceGrade === 'High' ? '#10b981' : evidenceGrade === 'Medium' ? '#f59e0b' : '#9ca3af';
      html += `<div style="padding:12px 14px;margin-bottom:8px;background:${isWarning ? '#fef2f2' : '#f8fafc'};border-radius:10px;border:1px solid ${isWarning ? '#fecaca' : '#e2e8f0'};">`;
      html += `<p style="${S.p} margin:0;"><strong>Observation:</strong> ${obs.observation}</p>`;
      html += `<p style="${S.pSmall} margin:6px 0 0 0;"><strong>Interpretation:</strong> ${obs.interpretation}</p>`;
      html += `<p style="${S.pSmall} margin:4px 0 0 0;"><strong>Alternative explanation:</strong> ${obs.alternativeExplanation}</p>`;
      html += `<p style="${S.pSmall} margin:4px 0 0 0;"><strong>${obs.actionability === ACTIONABILITY.DIAGNOSTIC_QUESTION ? 'Diagnostic question' : 'Next step'}:</strong> ${obs.recommendedNextStep}</p>`;
      html += `<p style="margin:4px 0 0 0; font-size:11px;"><span style="${S.badge(confColor + '20', confColor)}">Evidence grade: ${evidenceGrade}</span></p>`;
      html += `</div>`;
    }
    if (evidenceSignals.length > 3) {
      html += `<p style="${S.pSmall}">+ ${evidenceSignals.length - 3} more observations — see full details on your SignalTrue dashboard.</p>`;
    }
  } else {
    html += `<p style="${S.p}">No significant changes detected this week.</p>`;
  }
  html += `</div>`;

  // ─── 4. Why It Matters (top 2 risks + € impact) ───
  if (risks.length > 0 || costEstimate) {
    html += `<div style="${S.card}">`;
    html += `<h3 style="${S.h3} margin-top:0;">Why it matters</h3>`;
    for (const risk of risks.slice(0, 2)) {
      html += `<div style="${S.warnBox}">`;
      html += `<p style="${S.p} margin:0;">${risk}</p>`;
      html += `</div>`;
    }
    if (costEstimate) {
      html += `<div style="${S.warnBox} border-left:3px solid #f59e0b;">`;
      html += `<p style="${S.p} margin:0 0 4px 0;"><strong>Estimated coordination cost above your baseline: ~${costEstimate.formattedWeeklyCost}</strong></p>`;
      html += `<p style="${S.pSmall} margin:0;">Basis: ${costEstimate.excessHoursPerPerson} participant-hours/person above your ${costEstimate.baselineHours}h six-week baseline × ${costEstimate.peopleWithData} people with data × ${costEstimate.hourlyCost} ${costEstimate.currency}/h. This is a directional estimate using your configured cost input.</p>`;
      html += `</div>`;
    }
    if (risks.length > 2) {
      html += `<p style="${S.pSmall}">+ ${risks.length - 2} more review patterns — see full analysis on dashboard.</p>`;
    }
    html += `</div>`;
  }

  // ─── 5. Recommended Actions — Role-Based ───
  html += `<div style="${S.card}">`;
  html += `<h3 style="${S.h3} margin-top:0;">Recommended actions</h3>`;
  if (dataReadinessStatus !== 'Ready') {
    html += `<h4 style="${S.h4}">For IT / Admin</h4>`;
    html += `<div style="${S.recBox} border-left:3px solid #dc2626;">`;
    html += `<p style="${S.p} margin:0 0 4px 0;"><strong>Fix user and team mapping before acting on health signals.</strong></p>`;
    html += `<p style="${S.pSmall} margin:0;">Microsoft/Teams/Calendar events are present, but ${mappedActorEventCount}/${totalActivityEvents} activity events are mapped to users and ${readyTeamCount}/${eligibleTeamReadiness.length} eligible teams are ready this week. Re-sync Microsoft users, confirm every user has a team, and verify event actor/team attribution.</p>`;
    html += `</div>`;
  }

  // Whether this brief proposed anything to act on, which decides if inviting
  // the reader to log an action would lead somewhere.
  let briefProposedAction = false;

  if (gatedPrimaryAction) {
    briefProposedAction = true;
    const effortColor =
      gatedPrimaryAction.effort === 'Low'
        ? '#10b981'
        : gatedPrimaryAction.effort === 'Medium'
          ? '#f59e0b'
          : '#ef4444';
    html += `<h4 style="${S.h4}">Decision for this week</h4>`;
    html += `<div style="${S.recBox} border-left:3px solid #6366f1;">`;
    html += `<p style="${S.pSmall} margin:0 0 5px 0;"><strong>Observed problem:</strong> ${gatedPrimaryAction.observedProblem}</p>`;
    html += `<p style="${S.p} margin:0 0 5px 0;"><strong>${gatedPrimaryAction.action}</strong></p>`;
    html += `<p style="${S.pSmall} margin:0;"><strong>Evidence:</strong> ${gatedPrimaryAction.evidenceGrade} · <strong>Metric:</strong> ${gatedPrimaryAction.affectedMetric} · <strong>Owner:</strong> ${gatedPrimaryAction.owner} · <strong>Review:</strong> ${gatedPrimaryAction.reviewWindow} · <span style="${S.badge(effortColor + '20', effortColor)}">${gatedPrimaryAction.effort} effort</span></p>`;
    html += `<p style="${S.pSmall} margin:5px 0 0 0;"><strong>Measure:</strong> ${gatedPrimaryAction.measure}</p>`;
    html += `<p style="${S.pSmall} margin:5px 0 0 0;"><strong>Success condition:</strong> ${gatedPrimaryAction.successCondition}</p>`;
    html += `</div>`;
  } else {
    html += `<p style="${S.p}"><strong>No action recommended this week.</strong></p>`;
    html += `<p style="${S.pSmall}">Continue monitoring. No measured pattern currently justifies intervention.</p>`;
  }

  // CTA buttons. Reading the brief is not the outcome that matters — recording
  // what was decided is, because only a logged action can be measured against
  // this week's baseline in a later brief.
  const appBase = process.env.FRONTEND_URL || 'https://www.signaltrue.ai';
  html += `<div style="text-align:center; margin-top:16px;">`;
  html += `<a href="${appBase}/app/latest-brief" style="display:inline-block;background:#0f172a;color:white;padding:11px 28px;border-radius:8px;font-weight:700;font-size:14px;text-decoration:none;">Explore this brief</a>`;
  if (briefProposedAction) {
    html += `<a href="${appBase}/app/signals?status=Open" style="display:inline-block;margin-left:10px;background:#ffffff;color:#0f172a;border:1px solid #0f172a;padding:10px 26px;border-radius:8px;font-weight:700;font-size:14px;text-decoration:none;">Log an action</a>`;
  }
  html += `</div>`;

  // Leadership summary. The person reading this brief has to justify the
  // programme upwards, so surface the sponsor-ready summary they can forward
  // rather than leaving it somewhere they would have to know to look.
  const currentCeoSummary = await CeoSummary.findOne({
    orgId,
    shareToken: { $exists: true, $ne: null },
    shareTokenExpiry: { $gt: new Date() },
  })
    .sort({ periodEnd: -1 })
    .lean();

  if (currentCeoSummary) {
    const period = new Date(currentCeoSummary.periodEnd).toLocaleDateString('en-GB', {
      month: 'long',
      year: 'numeric',
    });
    const shareUrl = `${process.env.FRONTEND_URL || 'https://signaltrue.ai'}/ceo-summary/${currentCeoSummary.shareToken}`;
    html += `<div style="${S.card}">`;
    html += `<h3 style="${S.h3}">For your leadership team</h3>`;
    html += `<p style="${S.p}">The ${period} executive summary is ready to share — what moved, what it means, and which way risk is heading, without team-level detail.</p>`;
    html += `<div style="text-align:center; margin-top:14px;">`;
    html += `<a href="${shareUrl}" style="display:inline-block;background:#ffffff;color:#0f172a;border:1px solid #0f172a;padding:10px 26px;border-radius:8px;font-weight:700;font-size:14px;text-decoration:none;">Open the executive summary</a>`;
    html += `</div>`;
    html += `<p style="${S.pSmall} text-align:center; margin-top:8px;">This link can be forwarded and works without a SignalTrue login.</p>`;
    html += `</div>`;
  }

  // One-click response. Silence from a reader is ambiguous — nothing worth
  // acting on, acted on elsewhere, or not read at all — and each needs a
  // different answer from us. These links resolve that without a login.
  const weekKey = CronLog.getCurrentWeekKey();
  const responseLink = (response, label) =>
    `<a href="${buildBriefResponseUrl(orgId, weekKey, response)}" style="display:inline-block;margin:4px 6px;padding:8px 16px;border:1px solid #cbd5e1;border-radius:8px;color:#0f172a;font-size:13px;font-weight:600;text-decoration:none;">${label}</a>`;

  html += `<div style="${S.card} text-align:center;">`;
  html += `<p style="${S.pSmall} margin:0 0 10px 0;">Was this week's brief useful?</p>`;
  html += responseLink('useful', 'Useful');
  html += responseLink('nothing_to_act_on', 'Nothing to act on');
  html += responseLink('acted_outside_tool', 'We acted on this already');
  html += responseLink('not_useful', 'Not useful');
  html += `</div>`;
  html += `</div>`;

  // ─── 5b. Action follow-through (decision log + measured impact) ───
  // The closed loop: what you decided → what changed. This is the section that
  // turns suggestions into a track record.
  const measuredInterventions = recentInterventions.filter(
    (iv) => iv.outcomeDelta?.computedAt != null
  );
  const activeInterventions = recentInterventions.filter((iv) =>
    ['planned', 'active', 'pending-recheck'].includes(iv.status)
  );
  if (measuredInterventions.length > 0 || activeInterventions.length > 0) {
    html += `<div style="${S.card} border-left:4px solid #10b981;">`;
    html += `<h3 style="${S.h3} margin-top:0;">Your actions — what changed</h3>`;
    for (const iv of measuredInterventions.slice(0, 3)) {
      const d = iv.outcomeDelta;
      const good = d.improved;
      const arrow = d.percentChange > 0 ? '+' : '';
      const reviewInterpretation = iv.reviews?.at(-1)?.interpretation;
      html += `<div style="${S.recBox} border-left:3px solid ${good ? '#10b981' : '#f59e0b'};">`;
      html += `<p style="${S.p} margin:0 0 4px 0;"><strong>${iv.title || iv.actionTaken || iv.interventionType || 'Action'}</strong>${iv.teamId?.name ? ` · ${iv.teamId.name}` : ''}</p>`;
      const material = d.percentChange != null && Math.abs(d.percentChange) >= 5;
      const outcomeLabel =
        reviewInterpretation === 'insufficient_data'
          ? 'Insufficient post-action data'
          : reviewInterpretation === 'no_material_change'
            ? 'No material change'
            : reviewInterpretation === 'improved'
              ? 'Improved'
              : reviewInterpretation === 'worsened'
                ? 'Worsened'
                : !material
                  ? 'No material change'
                  : good
                    ? 'Improved'
                    : 'Worsened';
      const measuredValue =
        outcomeLabel === 'Insufficient post-action data'
          ? outcomeLabel
          : d.percentChange == null
            ? `${d.metricBefore} → ${d.metricAfter} · ${outcomeLabel}`
            : `${arrow}${d.percentChange}% · ${outcomeLabel}`;
      html += `<p style="${S.pSmall} margin:0;">Started ${new Date(iv.startDate).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · 14-day review: <strong style="color:${good ? '#16a34a' : '#d97706'};">${measuredValue}</strong></p>`;
      html += `<p style="${S.pSmall} margin:4px 0 0 0;">${outcomeLabel === 'Insufficient post-action data' ? 'There is not enough post-action evidence to assess movement.' : `The measured pattern ${outcomeLabel === 'Improved' ? 'improved' : outcomeLabel === 'Worsened' ? 'worsened' : 'showed no material change'} after the action.`} This timing does not establish causality.</p>`;
      if (iv.outcomeSummary)
        html += `<p style="${S.pSmall} margin:4px 0 0 0;">${iv.outcomeSummary}</p>`;
      html += `</div>`;
    }
    for (const iv of activeInterventions.slice(0, 2)) {
      const daysIn = Math.round((now - new Date(iv.startDate)) / (24 * 60 * 60 * 1000));
      const reviewDue = new Date(iv.reviewDate || iv.recheckDate || 0) <= now;
      html += `<div style="${S.recBox}">`;
      html += `<p style="${S.p} margin:0;"><strong>${reviewDue ? 'Insufficient post-action data:' : 'In progress:'}</strong> ${iv.title || iv.actionTaken || iv.interventionType}${iv.teamId?.name ? ` · ${iv.teamId.name}` : ''} — day ${daysIn} of 14. ${reviewDue ? 'The review date has passed without a measured outcome.' : 'The first review runs on day 14.'}</p>`;
      html += `</div>`;
    }
    html += `</div>`;
  } else {
    // Nudge: the loop only works if decisions get logged
    html += `<div style="${S.card} border-left:4px solid #d1d5db;">`;
    html += `<h3 style="${S.h3} margin-top:0; color:#475569;">Close the loop</h3>`;
    html += `<p style="${S.p} margin:0;">When you act on a recommendation, log it as an action on the dashboard. SignalTrue then measures the before/after pattern over 14 days and reports what changed without claiming causality.</p>`;
    html += `</div>`;
  }

  // ─── 5c. Experimental forecast rule — graded last week + new call for next week ───
  if (
    forecastQuality.displayTier !== 'hidden' &&
    (gradedPrediction || evaluatedPredictions.length > 0 || newPrediction)
  ) {
    html += `<div style="${S.card} border-left:4px solid #0ea5e9;">`;
    html += `<h3 style="${S.h3} margin-top:0;">${forecastQuality.displayTier === 'main_report' ? 'Forecast rule check' : 'Experimental appendix — forecast rule check'}</h3>`;
    html += `<p style="${S.pSmall}">Experimental directional rule, not a probability or validated outcome prediction.</p>`;
    if (gradedPrediction) {
      const o = gradedPrediction.outcome;
      html += `<div style="${o.held ? S.recBox : S.warnBox}">`;
      html += `<p style="${S.p} margin:0 0 4px 0;"><strong>Last week's rule said:</strong> ${gradedPrediction.statement}</p>`;
      html += `<p style="${S.pSmall} margin:0;">Actual ${PREDICTION_METRIC_LABELS[gradedPrediction.metric] || gradedPrediction.metric}: <strong>${o.actualValue}</strong> — rule <strong style="color:${o.held ? '#16a34a' : '#d97706'};">${o.held ? 'matched' : 'did not match'}</strong>.</p>`;
      html += `</div>`;
    }
    if (evaluatedPredictions.length > 0) {
      html += `<p style="${S.pSmall} margin:6px 0;">Rule track record: <strong>${predictionsHeld} of ${evaluatedPredictions.length}</strong> directional calls matched (${forecastQuality.accuracy}%) over the last ${evaluatedPredictions.length} graded week(s).</p>`;
    }
    if (newPrediction) {
      html += `<div style="padding:10px 14px;background:#f0f9ff;border-radius:8px;border-left:3px solid #0ea5e9;">`;
      html += `<p style="${S.p} margin:0;"><strong>This week's call:</strong> ${newPrediction.statement}</p>`;
      html += `<p style="${S.pSmall} margin:4px 0 0 0;">The next brief will compare this rule with the observed value.</p>`;
      html += `</div>`;
    }
    html += `</div>`;
  }

  // ─── 6. Manager Discussion Prompts ───
  const managerPrompts = generateManagerPrompts({
    tw,
    lw,
    sixWeekAvg,
    orgStatus,
    teamBDIData: statusEligibleTeamBDIData,
    twSignals: eligibleTwSignals,
  });
  if (managerPrompts.length > 0) {
    html += `<div style="${S.card} border-left:4px solid #8b5cf6;">`;
    html += `<h3 style="${S.h3} margin-top:0;">Questions worth raising with team leads</h3>`;
    html += `<p style="${S.pSmall}">Diagnostic questions HR can bring to team leads or leadership check-ins. Based on this week's data — not prescriptive, just conversation starters.</p>`;
    for (const prompt of managerPrompts.slice(0, 2)) {
      html += `<div style="padding:8px 12px; margin-bottom:6px; background:#faf5ff; border-radius:8px;">`;
      html += `<p style="${S.p} margin:0;"><strong>Q:</strong> ${prompt}</p>`;
      html += `</div>`;
    }
    html += `</div>`;
  }

  // ─── 7. AI Hypotheses (structured) ───
  if (aiAnalysis?.hypotheses?.length > 0) {
    html += `<div style="${S.card} border-left:4px solid #6366f1;">`;
    html += `<div style="display:flex; align-items:center; margin-bottom:12px;">`;
    html += `<h3 style="${S.h3} margin:0;">Evidence and interpretation</h3>`;
    html += `</div>`;
    for (const h of aiAnalysis.hypotheses.slice(0, 1)) {
      const hConf =
        h.confidence === 'High' ? '#10b981' : h.confidence === 'Medium' ? '#f59e0b' : '#9ca3af';
      html += `<div style="padding:12px 14px; margin-bottom:10px; background:#f0f0ff; border-radius:8px;">`;
      html += `<p style="${S.p} margin:0 0 4px 0;"><strong>${h.patternObserved}</strong> <span style="${S.badge(hConf + '20', hConf)}">Evidence grade: ${h.confidence}</span></p>`;
      if (h.evidence?.length > 0) {
        html += `<p style="${S.pSmall} margin:0 0 4px 0;">Evidence: ${h.evidence.join(' · ')}</p>`;
      }
      html += `<p style="${S.p} margin:0 0 4px 0;">${h.whatThisMayMean}</p>`;
      if (h.whatCouldAlsoExplainIt) {
        html += `<p style="${S.pSmall} margin:0; color:#6b7280;"><em>Alternative explanation:</em> ${h.whatCouldAlsoExplainIt}</p>`;
      }
      html += `</div>`;
    }

    html += `</div>`;
  }

  // ─── 8. Week-over-Week Comparison Table (with 6-week avg) ───
  html += `<div style="${S.card}">`;
  html += `<h3 style="${S.h3} margin-top:0;">Week-over-week comparison</h3>`;
  html += `<table style="${S.table}">`;
  html += `<thead><tr>`;
  html += `<th style="${S.th}">Metric</th>`;
  html += `<th style="${S.thR}">6-Wk Avg</th>`;
  html += `<th style="${S.thR}">Last Week</th>`;
  html += `<th style="${S.thR}">This Week</th>`;
  html += `<th style="${S.thR}">Change</th>`;
  html += `</tr></thead><tbody>`;

  const addTableRow = (label, sixWk, lwVal, twVal, higherIsBad = true, fmt = 0, options = {}) => {
    const lowVolume =
      options.lowVolumeThreshold &&
      Math.max(Math.abs(twVal), Math.abs(lwVal)) < options.lowVolumeThreshold;
    const icon = lowVolume ? 'Neutral' : trendIcon(twVal, lwVal, higherIsBad);
    const trendColor = icon === 'Review' ? '#dc2626' : icon === 'Intended' ? '#16a34a' : '#64748b';
    const vs6wk =
      sixWk > 0 && twVal > sixWk * 1.15 && higherIsBad
        ? ' *'
        : sixWk > 0 && twVal < sixWk * 0.85 && !higherIsBad
          ? ' *'
          : '';
    html += `<tr>`;
    html += `<td style="${S.td}">${label}</td>`;
    html += `<td style="${S.tdR}; color:#9ca3af;">${fmtNum(sixWk, fmt)}</td>`;
    html += `<td style="${S.tdR}">${fmtNum(lwVal, fmt)}</td>`;
    html += `<td style="${S.tdBold}">${fmtNum(twVal, fmt)}${vs6wk}</td>`;
    html += `<td style="${S.tdR}; color:${trendColor}; font-weight:700;">${icon} · ${pctChangeLabelSafe(twVal, lwVal, options)}</td>`;
    html += `</tr>`;
  };

  // Core metrics
  addTableRow('Meetings', sixWeekRawAvg.meetings, lwMeetings, twMeetings, true);
  addTableRow('Team messages', sixWeekRawAvg.messages, lwMessages, twMessages, false);
  addTableRow('Total events', sixWeekRawAvg.total, lwTotal, twTotal, false);

  // Per-source if available
  if (twOutlook > 0 || lwOutlook > 0)
    addTableRow(
      '&nbsp;&nbsp;Outlook attendance records',
      sixWeekRawAvg.outlook,
      lwOutlook,
      twOutlook,
      true
    );
  if (twGcal > 0 || lwGcal > 0)
    addTableRow('&nbsp;&nbsp;Google Calendar records', sixWeekRawAvg.gcal, lwGcal, twGcal, true);
  if (twTeamsMsg > 0 || lwTeamsMsg > 0)
    addTableRow('&nbsp;&nbsp;Teams messages', sixWeekRawAvg.teams, lwTeamsMsg, twTeamsMsg, false);
  if (twSlack > 0 || lwSlack > 0)
    addTableRow('&nbsp;&nbsp;Slack messages', sixWeekRawAvg.slack, lwSlack, twSlack, false);
  if (twGchat > 0 || lwGchat > 0)
    addTableRow('&nbsp;&nbsp;Google Chat', sixWeekRawAvg.gchat, lwGchat, twGchat, false);

  // Detailed metrics section
  if (twMetricsArr.length > 0 || lwMetricsArr.length > 0) {
    html += `<tr><td colspan="5" style="padding:10px 10px 4px; font-weight:600; color:#6366f1; border-bottom:2px solid #e5e7eb; font-size:12px; text-transform:uppercase; letter-spacing:0.5px;">Workload Detail (rolling 7-day avg, per person)</td></tr>`;
    addTableRow(
      'Meeting participant-hours / person',
      sixWeekAvg.meetingHours,
      lw.meetingHours,
      tw.meetingHours,
      true,
      1
    );
    addTableRow(
      'Consecutive meetings',
      sixWeekAvg.backToBack,
      lw.backToBack,
      tw.backToBack,
      true,
      0
    );
    addTableRow('Messages / day', sixWeekAvg.msgsPerDay, lw.msgsPerDay, tw.msgsPerDay, false, 1, {
      minBase: 0.1,
      minDelta: 0.1,
      lowVolumeThreshold: 0.5,
    });
    const afterHoursDisplay =
      twObservedMessageCount === 0
        ? 'No usable messaging observations this week'
        : isMetricBlocked('after_hours')
          ? `${twAfterHoursMessageCount} of ${twObservedMessageCount} observed messages`
          : `${twAfterHoursMessageCount} of ${twObservedMessageCount} (${Math.round((tw.afterHoursRatio || 0) * 100)}%)`;
    html += `<tr>`;
    html += `<td style="${S.td}">After-hours messaging</td>`;
    html += `<td style="${S.tdR}; color:#9ca3af;">${isMetricBlocked('after_hours') ? 'Not comparable' : `${Math.round((sixWeekAvg.afterHoursRatio || 0) * 100)}%`}</td>`;
    html += `<td style="${S.tdR}">${isMetricBlocked('after_hours') ? 'Not comparable' : `${Math.round((lw.afterHoursRatio || 0) * 100)}%`}</td>`;
    html += `<td style="${S.tdBold}">${afterHoursDisplay}</td>`;
    html += `<td style="${S.tdR}; color:${isMetricBlocked('after_hours') ? '#d97706' : '#64748b'}; font-weight:700;">${isMetricBlocked('after_hours') ? 'Insufficient data' : pctChangeLabelSafe(tw.afterHoursRatio, lw.afterHoursRatio)}<br><span style="font-weight:400;">Coverage: ${metricReadiness.after_hours.mappedUsers} of ${totalUsers} people</span></td>`;
    html += `</tr>`;
    addTableRow(
      'Uninterrupted time (hrs)',
      sixWeekAvg.focusTimeAvailability,
      lw.focusTimeAvailability || 0,
      tw.focusTimeAvailability || 0,
      false,
      1
    );
    addTableRow(
      'Schedule fragmentation',
      sixWeekAvg.calendarFragmentation,
      lw.calendarFragmentation || 0,
      tw.calendarFragmentation || 0,
      true,
      0
    );
    addTableRow(
      'Recurring meeting load %',
      Math.round((sixWeekAvg.recurringBurden || 0) * 100),
      Math.round((lw.recurringBurden || 0) * 100),
      Math.round((tw.recurringBurden || 0) * 100),
      true
    );
    if (tw.channels > 0 || lw.channels > 0)
      addTableRow('Active channels', sixWeekAvg.channels, lw.channels, tw.channels, false, 0);
  }

  html += `</tbody></table>`;
  html += `<p style="font-size:11px; color:#9ca3af; margin:8px 0 0 0;">`;
  html += `<strong>How to read this table:</strong> `;
  html += `"This Week" values are highlighted in bold. `;
  html += `Green = moving in the intended direction &nbsp;·&nbsp; Red = moving away from the intended direction &nbsp;·&nbsp; Warning = notably above or below your 6-week average. `;
  html += `"Uninterrupted Time" and "Team Messages" are better when higher. All other metrics are better when lower.`;
  html += `</p>`;
  html += `</div>`;

  // ─── 9. Active Drift Signals (compact) ───
  if (eligibleTwSignals.length > 0 || eligibleTwCKSignals.length > 0) {
    html += `<div style="${S.card}">`;
    html += `<h3 style="${S.h3} margin-top:0;">Active drift signals</h3>`;

    const familyMap = {};
    for (const sig of eligibleTwSignals) {
      const pres = SIGNAL_TYPE_PRESENTATION[sig.signalType] || {};
      const family = pres.family || 'General';
      if (!familyMap[family]) familyMap[family] = [];
      familyMap[family].push({
        title: pres.businessTitle || sig.title,
        severity: sig.severity,
        whatItMeans: pres.whatItMeans || '',
        team: sig.teamId?.name || 'Organization',
        actions: sig.recommendedActions || [],
        consequence: sig.consequence?.statement || '',
      });
    }

    for (const [family, sigs] of Object.entries(familyMap)) {
      const familyColor =
        family === 'Capacity Drift'
          ? '#ef4444'
          : family === 'Coordination Drift'
            ? '#f59e0b'
            : family === 'Culture Drift'
              ? '#8b5cf6'
              : '#3b82f6';
      html += `<h4 style="${S.h4}"><span style="${S.badge(familyColor + '15', familyColor)}">${family}</span></h4>`;

      for (const sig of sigs.slice(0, 3)) {
        const sevColor =
          sig.severity === 'Critical' ? '#ef4444' : sig.severity === 'Risk' ? '#f59e0b' : '#6b7280';
        html += `<div style="${S.cardAlert(sevColor)}">`;
        html += `<p style="${S.p} margin:0 0 4px 0;"><strong>${sig.title}</strong> <span style="${S.badge(sevColor + '20', sevColor)}">${sig.severity}</span></p>`;
        if (sig.team !== 'Organization') html += `<p style="${S.pSmall}">Team: ${sig.team}</p>`;
        if (sig.whatItMeans) html += `<p style="${S.p}">${sig.whatItMeans}</p>`;
        if (sig.actions.length > 0) {
          html += `<p style="${S.p} margin-bottom:2px;"><strong>Action:</strong> ${sig.actions[0].action}</p>`;
        }
        html += `</div>`;
      }
    }

    // CK Signals (compact)
    if (highCK.length > 0) {
      html += `<h4 style="${S.h4}">Automated Pipeline Signals</h4>`;
      for (const ck of highCK.sort((a, b) => b.severity - a.severity).slice(0, 3)) {
        const label = CK_SIGNAL_LABELS[ck.signalType] || {};
        const sevColor = ck.severity >= 80 ? '#ef4444' : '#f59e0b';
        html += `<div style="${S.cardAlert(sevColor)}">`;
        html += `<p style="${S.p} margin:0;"><strong>${label.label || ck.signalType}</strong> <span style="${S.badge(sevColor + '20', sevColor)}">Severity ${ck.severity}</span></p>`;
        if (label.rec) html += `<p style="${S.pSmall}"><strong>Action:</strong> ${label.rec}</p>`;
        html += `</div>`;
      }
    }

    const lwSignalCount = lwSignals.length + lwCKSignals.length;
    const twSignalCount = eligibleTwSignals.length + eligibleTwCKSignals.length;
    if (lwSignalCount > 0 || twSignalCount > 0) {
      html += `<p style="${S.pSmall}">Signal count: last week ${lwSignalCount} → this week ${twSignalCount} (${pct(twSignalCount, lwSignalCount)})</p>`;
    }

    html += `</div>`;
  }

  // ─── 10. Team Health (BDI) ───
  if (statusEligibleTeamBDIData.length > 0) {
    html += `<div style="${S.card}">`;
    html += `<h3 style="${S.h3} margin-top:0;">Team health status</h3>`;

    for (const { teamName, bdi, prevBDI } of statusEligibleTeamBDIData) {
      const stateColor =
        bdi.driftState === 'Critical Drift'
          ? '#ef4444'
          : bdi.driftState === 'Developing Drift'
            ? '#f97316'
            : bdi.driftState === 'Early Drift'
              ? '#eab308'
              : '#10b981';
      const prevScore = prevBDI?.driftScore ?? '—';
      const scoreTrend = prevBDI
        ? bdi.driftScore > prevBDI.driftScore
          ? '↑'
          : bdi.driftScore < prevBDI.driftScore
            ? '↓'
            : '→'
        : '';

      html += `<div style="${S.cardAlert(stateColor)}">`;
      html += `<p style="${S.p} margin:0 0 4px 0;"><strong>${teamName}</strong> <span style="${S.badge(stateColor + '20', stateColor)}">${bdi.driftState}</span></p>`;
      html += `<p style="${S.p}">Drift model: <strong>${prevScore} → ${bdi.driftScore}/100 ${scoreTrend}</strong> | Data readiness: ${bdi.confidence}</p>`;

      if (bdi.drivers?.length > 0) {
        html += `<p style="${S.p}"><strong>Key drivers:</strong> ${bdi.drivers
          .slice(0, 3)
          .map((d) => `${d.signal} (${d.contribution}%)`)
          .join(', ')}</p>`;
      }

      if (bdi.recommendedPlaybooks?.length > 0) {
        const pb = bdi.recommendedPlaybooks[0];
        html += `<div style="${S.recBox}">`;
        html += `<p style="${S.p} margin:0;"><strong>Recommended:</strong> ${pb.action?.title || pb.title || pb.name} — ${pb.action?.description || pb.why || 'See dashboard for details'}</p>`;
        html += `</div>`;
      }
      html += `</div>`;
    }
    html += `</div>`;
  }

  // ─── 11. Team-level engagement detail ───
  if (eligibleEngagementTeams.length === 0) {
    html += `<div style="${S.card} border-left:4px solid #d1d5db;">`;
    html += `<h3 style="${S.h3} margin-top:0; color:#475569;">Engagement level</h3>`;
    html += `<div style="background:#f9fafb; border:1px solid #e5e7eb; border-radius:8px; padding:14px 16px;">`;
    html += `<p style="${S.p} margin:0 0 6px 0; color:#374151;"><strong>No work-pattern model available for this week.</strong></p>`;
    html += `<p style="${S.p} margin:0 0 6px 0; color:#6b7280;">`;
    html += `Work-pattern indices are computed weekly from team-level metadata (calendar patterns, messaging activity, and focus availability). `;
    html += `This section will populate once the first full weekly cycle completes for your teams.`;
    html += `</p>`;
    html += `<p style="${S.pSmall} margin:0; color:#9ca3af;">`;
    html += `Common reasons for missing data: the weekly scoring job hasn't run yet, a team has fewer than the minimum required members, `;
    html += `or the connected integrations haven't produced enough data for the current week.`;
    html += `</p>`;
    html += `</div>`;
    html += `</div>`;
  }

  if (eligibleEngagementTeams.length > 0) {
    const DRIVER_LABELS = {
      recovery_debt: 'Outside-schedule activity',
      focus_erosion: 'Focus availability',
      coordination_friction: 'Coordination metadata',
      responsiveness_pressure: 'Response patterns',
      collaboration_withdrawal: 'Collaboration metadata',
      manager_support_gap: 'Recorded 1:1 time',
      workload_volatility: 'Week-to-week activity',
    };

    const riskStateColor = (state) =>
      state === 'critical'
        ? '#ef4444'
        : state === 'strain'
          ? '#f97316'
          : state === 'watch'
            ? '#f59e0b'
            : '#10b981';
    const riskStateLabel = (state) =>
      state === 'critical'
        ? 'Strong deviation'
        : state === 'strain'
          ? 'Elevated deviation'
          : state === 'watch'
            ? 'Moderate deviation'
            : 'Within baseline';
    const trendLbl = (trend) =>
      trend === 'rising' ? 'Deviation rising' : trend === 'improving' ? 'Improving' : 'Stable';

    // Worst-case state across teams
    const stateOrder = ['healthy', 'watch', 'strain', 'critical'];
    const worstState = eligibleEngagementTeams.reduce(
      (worst, t) =>
        stateOrder.indexOf(t.riskState) > stateOrder.indexOf(worst) ? t.riskState : worst,
      'healthy'
    );
    const worstColor = riskStateColor(worstState);

    html += `<div style="${S.card} border-left:4px solid ${worstColor};">`;
    html += `<h3 style="${S.h3} margin-top:0; color:#0f172a;">Team condition detail</h3>`;

    // Scope and privacy note.
    html += `<div style="background:#f0f9ff; border:1px solid #bae6fd; border-radius:8px; padding:12px 16px; margin-bottom:16px;">`;
    html += `<p style="${S.p} margin:0 0 6px 0;">These are <strong>internal work-pattern indicators</strong> derived from outside-schedule activity, focus availability, response timing, and collaboration metadata. They are not survey, sentiment, performance, burnout, or attrition scores.</p>`;
    html += `<p style="${S.pSmall} margin:0;">No surveillance. No sentiment analysis. No individual names. Metadata-derived team-level patterns only.</p>`;
    html += `</div>`;

    // Score key
    html += `<p style="${S.pSmall} margin-bottom:12px;">`;
    html += `<strong>Deviation index:</strong> internal 0–100 model &nbsp;·&nbsp; `;
    html += `<strong>Data readiness:</strong> coverage and baseline stability &nbsp;·&nbsp; `;
    html += `<strong>Review bands:</strong> internal product rules, not scientific thresholds`;
    html += `</p>`;

    // Per-team blocks — "what this means" is rendered ONCE per risk state below,
    // not cloned under every team (identical boilerplate reads as templated noise).
    const renderedStates = new Set();
    for (const t of eligibleEngagementTeams.slice(0, 3)) {
      const tc = riskStateColor(t.riskState);
      html += `<div style="${S.cardAlert(tc)} margin-bottom:12px;">`;
      html += `<div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:6px;">`;
      html += `<p style="${S.p} margin:0; font-weight:700;">${t.teamName ?? 'Team'} <span style="${S.badge(tc + '20', tc)}">${riskStateLabel(t.riskState)}</span></p>`;
      html += `<p style="${S.pSmall} margin:0;">${trendLbl(t.trend)}</p>`;
      html += `</div>`;

      html += `<div style="display:flex; gap:16px; margin-bottom:8px;">`;
      html += `<div style="text-align:center;"><strong style="font-size:20px; color:${tc};">${t.engagementStrainRisk}</strong><br><span style="${S.pSmall}">Deviation index</span></div>`;
      html += `<div style="text-align:center;"><strong style="font-size:20px; color:#0f766e;">${t.confidenceScore}</strong><br><span style="${S.pSmall}">Data readiness</span></div>`;
      html += `<div style="text-align:center;"><strong style="font-size:20px;">${t.activePeopleCount}</strong><br><span style="${S.pSmall}">Members</span></div>`;
      html += `</div>`;

      // Top drivers
      if (t.topDrivers?.length > 0) {
        html += `<p style="${S.pSmall} margin-bottom:4px;"><strong>Top drivers:</strong></p>`;
        for (const d of t.topDrivers.slice(0, 3)) {
          const dLabel = DRIVER_LABELS[d.driver] ?? d.driver;
          const changeStr = d.changeVsBaseline ? ` (${d.changeVsBaseline} vs baseline)` : '';
          html += `<p style="${S.pSmall} margin:2px 0;">• ${dLabel}${changeStr} — score ${d.score}/100</p>`;
          if (d.explanation) {
            html += `<p style="${S.pSmall} margin:0 0 4px 16px; font-style:italic;">${d.explanation}</p>`;
          }
        }
      }

      // What it means for this risk state — rendered once per distinct state
      const stateKey = `${t.riskState}:${t.riskState === 'watch' ? t.trend : ''}`;
      if (!renderedStates.has(stateKey)) {
        renderedStates.add(stateKey);
        let stateMsg = '';
        if (t.riskState === 'critical') {
          stateMsg =
            'Strong modeled deviation: several work-pattern indicators are materially outside this team’s baseline. Validate the direct metrics and context before choosing an action.';
        } else if (t.riskState === 'strain') {
          stateMsg =
            'Elevated modeled deviation: recovery, focus, or responsiveness metadata moved away from baseline. Review the strongest direct metric before choosing an action.';
        } else if (t.riskState === 'watch' && t.trend === 'rising') {
          stateMsg =
            'A moderate deviation is rising. Verify the underlying direct metric and ask what changed before choosing an action.';
        } else if (t.riskState === 'watch') {
          stateMsg =
            'A moderate deviation met an internal review band. Monitor the direct metric without assigning a cause from metadata alone.';
        } else if (t.trend === 'improving') {
          stateMsg =
            'Measured patterns moved closer to the team baseline. Check whether a recent operating change plausibly contributed.';
        } else {
          stateMsg =
            'Modeled indicators remain within the available team baseline. This does not establish employee health or engagement.';
        }
        html += `<div style="margin-top:8px; padding:8px 10px; background:${tc}10; border-left:3px solid ${tc}; border-radius:4px;">`;
        html += `<p style="${S.p} margin:0;"><strong>What this means:</strong> ${stateMsg}</p>`;
        html += `</div>`;
      }

      html += `</div>`;
    }

    html += `<p style="${S.pSmall}">The work-pattern model is computed weekly. It is descriptive and has not been externally validated as an engagement, burnout, attrition, or performance measure.</p>`;
    html += `</div>`;
  }

  // ─── 11c. Appendix — data readiness (admin detail, demoted to the bottom) ───
  html += `<div style="${S.card} opacity:0.92;">`;
  html += `<h3 style="${S.h3} margin-top:0; font-size:13px; color:#64748b;">Appendix — Data readiness</h3>`;
  html += `<div style="display:flex;align-items:center;gap:10px;margin-bottom:10px;">`;
  html += `<span style="${S.badge(dataReadinessColor + '20', dataReadinessColor)}">${dataReadinessStatus}</span>`;
  html += `<span style="${S.pSmall}">Activity attribution: <strong>${mappedActorEventCount}/${totalActivityEvents}</strong> · Users represented: <strong>${mappedActorCount.length}/${totalUsers}</strong> · Team attribution: <strong>${mappedTeamEventCount}/${totalActivityEvents}</strong></span>`;
  html += `</div>`;
  if (coverageRegressed) {
    html += `<div style="${S.alertBox}"><p style="${S.p} margin:0;"><strong>Coverage regression:</strong> represented users dropped from ${lastWeekMappedActors.length} last period to ${mappedActorCount.length} this period while event attribution is below target. Check integrations and user mapping.</p></div>`;
  }
  if (dataReadinessStatus !== 'Ready') {
    html += `<p style="${S.pSmall}">${mappingCoveragePct}% of activity events are attributed to users and ${teamCoveragePct}% of eligible teams are ready. Named-team insights below full strength until Microsoft/Google/Slack events are attributed to users and teams.${unmappedTeamEvents > 0 ? ` ${unmappedTeamEvents} event(s) have no team mapping.` : ''}</p>`;
  }
  if (integrationConnections.length > 0) {
    html += `<table style="${S.table}; margin-top:8px;">`;
    html += `<thead><tr><th style="${S.th}">Source</th><th style="${S.thR}">Status</th><th style="${S.thR}">Coverage</th><th style="${S.thR}">Last sync</th></tr></thead><tbody>`;
    for (const conn of integrationConnections) {
      const isStale = staleConnectors.some((s) => String(s._id) === String(conn._id));
      const coverage =
        conn.coverage?.totalUsers > 0
          ? `${conn.coverage.mappedUsers || 0}/${conn.coverage.totalUsers}`
          : '—';
      const lastSync = conn.sync?.lastSyncAt
        ? new Date(conn.sync.lastSyncAt).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
          })
        : '—';
      const statusLabel = isStale ? 'stale' : conn.status;
      const statusColor = isStale ? '#dc2626' : conn.status === 'connected' ? '#16a34a' : '#f59e0b';
      html += `<tr><td style="${S.td}">${conn.integrationType}</td><td style="${S.tdR};color:${statusColor};font-weight:700;">${statusLabel}</td><td style="${S.tdR}">${coverage}</td><td style="${S.tdR}">${lastSync}</td></tr>`;
    }
    html += `</tbody></table>`;
  }
  if (teamReadiness.length > 0) {
    html += `<table style="${S.table}; margin-top:12px;">`;
    html += `<thead><tr><th style="${S.th}">Team</th><th style="${S.thR}">Members</th><th style="${S.thR}">Mapped active</th><th style="${S.thR}">Mapped events</th><th style="${S.thR}">Status</th></tr></thead><tbody>`;
    for (const item of teamReadiness) {
      const color =
        item.status === 'Ready for scoring'
          ? '#16a34a'
          : item.status === 'Suppressed'
            ? '#dc2626'
            : item.status === 'Excluded (catch-all)'
              ? '#9ca3af'
              : '#f59e0b';
      html += `<tr><td style="${S.td}">${item.team.name}</td><td style="${S.tdR}">${item.memberCount}</td><td style="${S.tdR}">${item.activeUsers}</td><td style="${S.tdR}">${item.events}</td><td style="${S.tdR}; color:${color}; font-weight:700;">${item.status}</td></tr>`;
    }
    html += `</tbody></table>`;
  }
  html += `</div>`;

  // ─── 11d. Annotation loop — teach SignalTrue about unusual weeks ───
  html += `<div style="${S.card} border-left:4px solid #2563eb;">`;
  html += `<p style="${S.p} margin:0;"><strong>Was this week unusual?</strong> A launch, offsite, vacation period, or client crunch changes how these numbers should be read. Tag the week on the dashboard and future briefs will interpret your data with that context.</p>`;
  html += `<p style="${S.pSmall} margin:6px 0 0 0;"><a href="${process.env.FRONTEND_URL || 'https://www.signaltrue.ai'}/app/latest-brief#context" style="color:#2563eb;font-weight:700;text-decoration:none;">Tag this week →</a></p>`;
  html += `</div>`;

  // ─── 12. Footer ───
  html += `<div style="padding:17px 34px;background:#f8fafc;border-top:1px solid #e2e8f0;">`;
  // Data coverage banner
  const coverageColor = coveragePct >= 80 ? '#16a34a' : coveragePct >= 40 ? '#d97706' : '#dc2626';
  html += `<p style="${S.pSmall}"><strong>Data coverage:</strong> <span style="color:${coverageColor}; font-weight:700;">${usersWithDataThisWeek.length} of ${totalUsers} employees (${coveragePct}%)</span> have calendar data this week. Per-person figures are based on connected accounts only.</p>`;
  html += `<p style="${S.pSmall}">Data sources: ${connectedSources.length > 0 ? connectedSources.join(' · ') : 'None connected'}</p>`;
  html += `<p style="${S.pSmall}">Report period: ${thisWeekStart.toLocaleDateString('en-US', { timeZone: reportingTimeZone, month: 'short', day: 'numeric' })} – ${new Date(reportEnd.getTime() - 1).toLocaleDateString('en-US', { timeZone: reportingTimeZone, month: 'short', day: 'numeric', year: 'numeric' })} compared with ${lastWeekStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${new Date(thisWeekStart.getTime() - 1).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</p>`;
  html += `<p style="${S.pSmall}">Generated by <strong>SignalTrue</strong> at ${now.toLocaleString()} · Status: ${verdictText} (${verdictConfidence} rule-based evidence grade)</p>`;
  html += `</div>`;

  html += `</div>`;

  const roleBasedActions = {
    leadership: [],
    hr: [],
    manager: gatedPrimaryAction ? [gatedPrimaryAction] : [],
  };
  const primaryAction = gatedPrimaryAction;

  const metrics = [
    metricRow({
      key: 'meetings',
      label: 'Meetings',
      current: twMeetings,
      previous: lwMeetings,
      baseline: sixWeekRawAvg.meetings,
      unit: 'meetings',
      decimals: 0,
      available: !isMetricBlocked('meetings'),
      measurementType: 'observed',
      note: 'Deduplicated calendar meeting instances.',
      readiness: metricReadiness.meetings,
      display: isMetricBlocked('meetings') ? `${twMeetings} observed; insufficient data` : null,
      statusKey: 'meetings',
      comparison: calendarComparison,
    }),
    metricRow({
      key: 'meeting_hours',
      label: 'Meeting participant-hours per person',
      current: tw.meetingHours,
      previous: lw.meetingHours,
      baseline: sixWeekAvg.meetingHours,
      unit: 'hours',
      available: !isMetricBlocked('meeting_hours'),
      measurementType: 'derived',
      note: 'Participant-hours divided by connected users.',
      readiness: metricReadiness.meeting_hours,
      display: isMetricBlocked('meeting_hours') ? 'Insufficient data' : null,
      statusKey: 'meetingHours',
      comparison: calendarComparison,
    }),
    metricRow({
      key: 'back_to_back',
      label: 'Consecutive meeting blocks',
      current: tw.backToBack,
      previous: lw.backToBack,
      baseline: sixWeekAvg.backToBack,
      unit: 'blocks per person',
      decimals: 0,
      available: !isMetricBlocked('back_to_back'),
      measurementType: 'derived',
      readiness: metricReadiness.back_to_back,
      display: isMetricBlocked('back_to_back') ? 'Insufficient data' : null,
      statusKey: 'backToBack',
      comparison: calendarComparison,
    }),
    metricRow({
      key: 'messages',
      label: 'Team messages',
      current: twMessages,
      previous: lwMessages,
      baseline: sixWeekRawAvg.messages,
      unit: 'messages',
      decimals: 0,
      higherIsBetter: true,
      available: !suspectMetrics.has('messages') && !isMetricBlocked('messages'),
      measurementType: 'observed',
      note: 'Volume is contextual and is not a performance measure.',
      readiness: metricReadiness.messages,
      display: isMetricBlocked('messages') ? `${twMessages} observed; insufficient data` : null,
      statusKey: 'asyncVolume',
      comparison: messagingComparison,
    }),
    metricRow({
      key: 'after_hours',
      label: 'After-hours messaging',
      current: (tw.afterHoursRatio || 0) * 100,
      previous: (lw.afterHoursRatio || 0) * 100,
      baseline: (sixWeekAvg.afterHoursRatio || 0) * 100,
      unit: '%',
      decimals: 0,
      available:
        !suspectMetrics.has('afterHours') &&
        !isMetricBlocked('after_hours') &&
        twObservedMessageCount > 0,
      measurementType: 'derived',
      note: 'Share of observed message metadata outside the configured work schedule.',
      readiness: metricReadiness.after_hours,
      numerator: twAfterHoursMessageCount,
      denominator: twObservedMessageCount,
      display:
        twObservedMessageCount === 0
          ? 'No usable messaging observations this week.'
          : isMetricBlocked('after_hours')
            ? `${twAfterHoursMessageCount} of ${twObservedMessageCount} observed messages; insufficient data`
            : null,
      statusKey: 'afterHoursRatio',
      comparison: messagingComparison,
    }),
    metricRow({
      key: 'focus_time',
      label: 'Uninterrupted time per person',
      current: tw.focusTimeAvailability,
      previous: lw.focusTimeAvailability,
      baseline: sixWeekAvg.focusTimeAvailability,
      unit: 'hours',
      higherIsBetter: true,
      available: !suspectMetrics.has('focusTime') && !isMetricBlocked('focus_time'),
      measurementType: 'derived',
      note: 'Calendar availability proxy, not measured output quality.',
      readiness: metricReadiness.focus_time,
      display: isMetricBlocked('focus_time') ? 'Insufficient data' : null,
      statusKey: 'focusTimeAvailability',
      comparison: calendarComparison,
    }),
    metricRow({
      key: 'fragmentation',
      label: 'Schedule fragmentation',
      current: tw.calendarFragmentation,
      previous: lw.calendarFragmentation,
      baseline: sixWeekAvg.calendarFragmentation,
      unit: '/100',
      decimals: 0,
      measurementType: 'internal_index',
      note: 'Internal descriptive index based on the distribution of calendar gaps.',
      available: !isMetricBlocked('fragmentation'),
      readiness: metricReadiness.fragmentation,
      display: isMetricBlocked('fragmentation') ? 'Insufficient data' : null,
      statusKey: 'calendarFragmentation',
      comparison: calendarComparison,
    }),
    metricRow({
      key: 'recurring_load',
      label: 'Recurring meeting load',
      current: (tw.recurringBurden || 0) * 100,
      previous: (lw.recurringBurden || 0) * 100,
      baseline: (sixWeekAvg.recurringBurden || 0) * 100,
      unit: '%',
      decimals: 0,
      available: !isMetricBlocked('recurring_load'),
      measurementType: 'derived',
      readiness: metricReadiness.recurring_load,
      display: isMetricBlocked('recurring_load') ? 'Insufficient data' : null,
      statusKey: 'recurringBurden',
      comparison: calendarComparison,
    }),
    metricRow({
      key: 'active_alerts',
      label: 'Active review signals',
      current: eligibleTwSignals.length + eligibleTwCKSignals.length,
      previous: lwSignals.length + lwCKSignals.length,
      baseline: null,
      unit: 'signals',
      decimals: 0,
      measurementType: 'rule_based',
      note: 'Internal review rules, not incident or outcome probabilities.',
    }),
  ];

  const trend = [
    ...weeklyHistory.map((point) => {
      const date = new Date(thisWeekStart);
      date.setUTCDate(date.getUTCDate() - point.weeksAgo * 7);
      return {
        weekStart: date,
        label: `${point.weeksAgo}w ago`,
        meetings: isMetricEligible('meetings') ? roundValue(point.meetings, 1) : null,
        meetingHours: isMetricEligible('meeting_hours') ? roundValue(point.meetingHours, 1) : null,
        messagesPerPerson: isMetricEligible('messages') ? roundValue(point.messagesPerPerson, 1) : null,
        backToBack: isMetricEligible('back_to_back') ? roundValue(point.backToBack, 1) : null,
        afterHoursPct: isMetricEligible('after_hours')
          ? roundValue(point.afterHoursRatioPct, 0)
          : null,
        focusHours: isMetricEligible('focus_time')
          ? roundValue(point.focusTimeAvailability, 1)
          : null,
        fragmentation: isMetricEligible('fragmentation')
          ? roundValue(point.calendarFragmentation, 0)
          : null,
      };
    }),
    {
      weekStart: thisWeekStart,
      label: 'Current',
      meetings: isMetricEligible('meetings') ? roundValue(tw.meetings, 1) : null,
      meetingHours: isMetricEligible('meeting_hours') ? roundValue(tw.meetingHours, 1) : null,
      messagesPerPerson: isMetricEligible('messages') ? roundValue(tw.messages, 1) : null,
      backToBack: isMetricEligible('back_to_back') ? roundValue(tw.backToBack, 1) : null,
      afterHoursPct: isMetricEligible('after_hours')
        ? roundValue((tw.afterHoursRatio || 0) * 100, 0)
        : null,
      focusHours: isMetricEligible('focus_time') ? roundValue(tw.focusTimeAvailability, 1) : null,
      fragmentation: isMetricEligible('fragmentation')
        ? roundValue(tw.calendarFragmentation, 0)
        : null,
    },
  ];

  const signals = [
    ...eligibleTwSignals.map((signal) => {
      const presentation = SIGNAL_TYPE_PRESENTATION[signal.signalType] || {};
      return {
        type: signal.signalType,
        title: presentation.businessTitle || signal.title,
        family: presentation.family || 'General',
        severity: signal.severity,
        teamName: signal.teamId?.name || 'Organization',
        evidence: presentation.whatItMeans || '',
        action: signal.recommendedActions?.[0]?.action || null,
        source: 'signal_rule',
      };
    }),
    ...highCK.map((signal) => {
      const presentation = CK_SIGNAL_LABELS[signal.signalType] || {};
      return {
        type: signal.signalType,
        title: presentation.label || signal.signalType,
        family: presentation.family || 'General',
        severity: signal.severity,
        teamName: 'Organization',
        evidence: signal.explanation || '',
        action: presentation.rec || null,
        source: 'pipeline_rule',
      };
    }),
  ];

  // Include completed or pending HR work-design reviews in the same frozen
  // snapshot as dashboard metrics and weekly email. No separate report-only math.
  const trackedWorkReviews = await WeeklyWorkReview.find({ orgId: org._id })
    .sort({ updatedAt: -1 }).limit(10).lean();

  await persistSnapshot({
    org,
    periodStart: thisWeekStart,
    periodEnd: reportEnd,
    reportMode,
    payload: {
      status: {
        label: verdictText,
        evidenceGrade: verdictConfidence,
        summary: verdictSummary,
        reason: orgStatus.reason,
        eligibleMetrics: orgStatus.eligibleMetrics,
        blockedMetrics: orgStatus.blockedMetrics,
        eligibleMetricKeys: orgStatus.eligibleMetricKeys,
        blockedMetricKeys: orgStatus.blockedMetricKeys,
        deterioratingMetrics: orgStatus.deterioratingMetrics,
        escalationAction: displayEscalationAction || null,
        baselineWeeks: weeksOfHistory,
        contextTags: contextTags.map((item) => item.tag),
      },
      coverage: {
        status: dataReadinessStatus,
        mappingCoveragePct,
        eventMappingCoveragePct: mappingCoveragePct,
        teamAttributionPct,
        userActivityCoveragePct,
        teamCoveragePct,
        mappedUsers: mappedActorCount.length,
        totalUsers,
        mappedEvents: mappedActorEventCount,
        totalEvents: totalActivityEvents,
        mappedTeams: mappedTeamCount.length,
        totalTeams: teams.length,
        readyTeams: readyTeamCount,
        eligibleTeams: eligibleTeamReadiness.length,
        requiredReadyTeams: requiredReadyTeamCount,
        unmappedUserEvents: unmappedActorEvents,
        unmappedTeamEvents,
        coverageRegressed,
        minimumTeamSize,
      },
      metrics,
      trend,
      observations: evidenceSignals.map((item) => ({
        text: item.observation,
        observation: item.observation,
        evidence: item.evidence,
        evidenceGrade: item.evidence.grade,
        interpretation: item.interpretation,
        alternativeExplanation: item.alternativeExplanation,
        actionability: item.actionability,
        recommendedNextStep: item.recommendedNextStep,
        type: item.observation?.startsWith('⚠️') ? 'data_quality' : 'measured_change',
      })),
      risks,
      actions: {
        primary: primaryAction,
        roleBased: roleBasedActions,
        ruleBased: [],
      },
      questions: managerPrompts,
      interpretations: (aiAnalysis?.hypotheses || []).map((item) => ({
        pattern: item.patternObserved,
        evidence: item.evidence || [],
        interpretation: item.whatThisMayMean,
        // Metadata supports the observation, not the causal hypothesis.
        evidenceGrade: 'Low',
        alternativeExplanation: item.whatCouldAlsoExplainIt,
        source: 'ai_interpretation',
      })),
      outlook: aiAnalysis?.trendOutlook || null,
      prediction: {
        current: newPrediction
          ? {
              statement: newPrediction.statement,
              metric: newPrediction.metric,
              comparator: newPrediction.comparator,
              threshold: newPrediction.threshold,
            }
          : null,
        lastGraded: gradedPrediction
          ? {
              statement: gradedPrediction.statement,
              metric: gradedPrediction.metric,
              actualValue: gradedPrediction.outcome?.actualValue,
              matched: gradedPrediction.outcome?.held,
            }
          : null,
        trackRecord: {
          matched: predictionsHeld,
          evaluated: evaluatedPredictions.length,
          accuracy: forecastQuality.accuracy,
        },
        displayTier: forecastQuality.displayTier,
        limitation: 'Experimental directional rule, not a probability or validated prediction.',
      },
      costEstimate,
      workPattern: eligibleEngagementSnapshot
        ? {
            ...eligibleEngagementSnapshot,
            modelVersion: '2.1.0',
            limitation:
              'Internal descriptive model. It does not measure engagement, burnout, attrition, health, intent, or performance.',
            teams: eligibleEngagementTeams.map((team) => ({
              teamId: String(team.teamId),
              teamName: team.teamName,
              deviationIndex: team.engagementStrainRisk,
              dataReadiness: team.confidenceScore,
              state: team.riskState,
              trend: team.trend,
              activePeople: team.activePeopleCount,
              drivers: (team.topDrivers || []).map((driver) => ({
                key: driver.driver,
                label: engagementDriverLabel(driver.driver),
                score: driver.score,
                changeVsBaseline: driver.changeVsBaseline,
                explanation: driver.explanation,
              })),
            })),
          }
        : null,
      signals,
      teamHealth: statusEligibleTeamBDIData.map(({ teamName, bdi, prevBDI }) => ({
        teamName,
        score: bdi.driftScore,
        previousScore: prevBDI?.driftScore ?? null,
        state: bdi.driftState,
        dataReadiness: bdi.confidence,
        drivers: (bdi.drivers || []).slice(0, 3),
        recommendation:
          bdi.recommendedPlaybooks?.[0]?.action?.title ||
          bdi.recommendedPlaybooks?.[0]?.title ||
          null,
      })),
      actionOutcomes: [
        ...recentInterventions.map((intervention) => ({
        title:
          intervention.title ||
          intervention.actionTaken ||
          intervention.interventionType ||
          'Action',
        teamName: intervention.teamId?.name || null,
        status: intervention.status,
        targetMetric: intervention.targetMetricLabel || intervention.targetMetric || null,
        baseline: intervention.baselineValue ?? intervention.outcomeDelta?.metricBefore ?? null,
        expectedDirection: intervention.expectedDirection || intervention.targetDirection || null,
        successCriterion: intervention.successCriterion || null,
        startedAt: intervention.startDate,
        reviewAt: intervention.reviewDate || intervention.recheckDate || null,
        outcome: intervention.outcomeDelta?.computedAt
          ? {
              metricBefore: intervention.outcomeDelta.metricBefore,
              metricAfter: intervention.outcomeDelta.metricAfter,
              percentChange: intervention.outcomeDelta.percentChange,
              improved: intervention.outcomeDelta.improved,
              result:
                intervention.reviews?.at(-1)?.interpretation === 'insufficient_data'
                  ? 'Insufficient post-action data'
                  : intervention.reviews?.at(-1)?.interpretation === 'no_material_change' ||
                      (intervention.outcomeDelta.percentChange != null &&
                        Math.abs(intervention.outcomeDelta.percentChange) < 5)
                    ? 'No material change'
                    : intervention.outcomeDelta.improved
                      ? 'Improved'
                      : 'Worsened',
              measuredAt: intervention.outcomeDelta.computedAt,
              summary:
                intervention.outcomeSummary ||
                `The measured pattern ${intervention.outcomeDelta.improved ? 'improved' : 'did not improve'} after the action. This does not establish causality.`,
            }
          : new Date(intervention.reviewDate || intervention.recheckDate || 0) <= now
            ? {
                result: 'Insufficient post-action data',
                summary:
                  'The review date passed without enough post-action data to assess movement.',
              }
            : null,
      })),
        ...trackedWorkReviews.map((item) => {
          const latest = item.reviews?.at(-1) || null;
          return {
            title: item.title, teamName: item.teamName, status: item.status,
            targetMetric: item.metricKey, baseline: item.baselineValue,
            successCriterion: item.successCondition, startedAt: item.startDate,
            reviewAt: item.reviewDate, ownerName: item.ownerName,
            sourceReportVersion: item.reportVersion,
            outcome: latest ? {
              metricBefore: item.baselineValue,
              metricAfter: latest.comparability === 'measured' ? latest.currentValue : null,
              result: latest.comparability === 'measured'
                ? 'Juhi hinnang vajalik'
                : latest.reason || 'Võrdlus ei ole kinnitatud',
              measuredAt: latest.measuredPeriod,
              summary: latest.note || 'Mõõdetud muutus ei tõenda põhjuslikku seost.',
            } : null,
          };
        }),
      ],
      integrations: integrationConnections.map((item) =>
        serializeIntegration(item, staleConnectors)
      ),
      teamReadiness: teamReadiness.map(serializeTeamReadiness),
      dataQuality: {
        anomalies: dataAnomalies,
        suspectMetrics: [...suspectMetrics],
        coverageRegressed,
      },
      connectedSources,
    },
  });

  return html;
}

// Public-facing email and authenticated preview use the same saved metrics and
// timeline data. Keep the underlying detailed generator for audits/dashboard.
export async function generateClientWeeklyEmail(orgId, { withAssets = false, issueDate = new Date() } = {}) {
  const pilot = await rollingBriefOrg(orgId);
  if (pilot) {
    const report = withAssets ? await saveRollingBrief(pilot, issueDate) : await getLatestRollingBrief(pilot);
    const email = renderWorkPatternBrief28Email(publishable(report,Math.max(10,pilot.settings?.minTeamSize||10)), {
      appUrl: process.env.FRONTEND_URL || 'https://www.signaltrue.ai',
    });
    email.html=await supplement(email.html,orgId,'hr',report.locale,report.timezone,null,issueDate);
    return withAssets ? email : email.html;
  }
  await generateWeeklyBrief(orgId);
  const [snapshot, trends] = await Promise.all([
    getLatestWeeklyBriefSnapshot(orgId),
    getReportTrendSeries(orgId),
  ]);
  if (!snapshot) throw new Error('Weekly snapshot was not persisted');
  const options = { appUrl: process.env.FRONTEND_URL || 'https://www.signaltrue.ai' };
  const result=withAssets?renderVisualWeeklyEmailPackage(snapshot,trends,options):{html:renderVisualWeeklyEmail(snapshot,trends,options)};
  result.html=await supplement(result.html,orgId,'hr',snapshot.locale,snapshot.timezone||'UTC',null,issueDate);
  return withAssets?result:result.html;
}

export async function sendWeeklyBrief(orgId) {
  const org = await Organization.findById(orgId);
  if (!org) throw new Error(`Organization ${orgId} not found`);

  const issueDate = new Date();
  const { periodStart,periodEnd } = completedReportingWeek(issueDate, org.settings?.timezone || 'UTC');
  const dispatchId = 'weekly:' + String(org._id) + ':' + periodStart.toISOString();
  const priorDispatch = await WeeklyBriefDispatch.findById(dispatchId).lean();
  if (priorDispatch?.status === 'sent') return {
    skipped: true, reason: 'already_sent', dispatchId,
    qaCopyStatus: priorDispatch.qaCopyStatus || 'unknown',
  };
  if (priorDispatch) throw new Error('Previous weekly delivery must be reconciled before retrying.');
  const weekLabel = issueDate.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: org.settings?.timezone || 'UTC',
  });
  const et=org.settings?.reportLanguage==='et'||(!org.settings?.reportLanguage&&org.settings?.timezone==='Europe/Tallinn');
  const subject=et?'Nädalaaruanne | '+org.name+' | '+new Date(+periodEnd-1).toLocaleDateString('et-EE',{timeZone:org.settings?.timezone||'UTC'}):'Weekly Intelligence Brief | '+org.name+' | '+weekLabel;


  // Automated SignalTrue reports are restricted to HR/admin account owners.
  // Employees, managers, executives and arbitrary override recipients must not receive them.
  // Organisation-wide reports are not sent to every admin by default. HR may
  // approve explicit active administrator addresses; otherwise only hr_admin
  // accounts receive the brief. An approved empty list pauses delivery.
  const recipients = await currentReportRecipients(orgId);

  if (!recipients.length) {
    throw new Error('No active authorised HR/admin recipient for org ' + org.name + '; delivery blocked.');
  }

  const { html, attachments, reportId } = await generateClientWeeklyEmail(orgId, {
    withAssets: true, issueDate:periodEnd,
  });
  const envelope = buildWeeklyBriefEnvelope({ recipients, subject, html });
  try {
    // The _id unique constraint prevents parallel and repeated sends.
    await WeeklyBriefDispatch.create({
      _id: dispatchId, orgId: org._id, periodStart,
      status: 'sending', recipientCount: recipients.length,
      qaCopyStatus: envelope.qaCopyStatus,
      ...(reportId ? { workPatternBriefId: reportId } : {}),
    });
  } catch (error) {
    if (error?.code !== 11000) throw error;
    const existing = await WeeklyBriefDispatch.findById(dispatchId).lean();
    if (existing?.status === 'sent') return {
      skipped: true, reason: 'already_sent', dispatchId,
      qaCopyStatus: existing.qaCopyStatus || 'unknown',
    };
    throw new Error('Previous weekly send may be in progress or unconfirmed. Reconcile dispatch ' + dispatchId);
  }

  await verifyClaimRecipients(orgId,dispatchId,recipients);
  let providerMessageId;
  try {
    console.log('[WeeklyBrief] Sending authorised report for org ' + String(org._id));
    if (process.env.RESEND_API_KEY) {
      const resend = new Resend(process.env.RESEND_API_KEY);
      const send = () => resend.emails.send({
        from: 'SignalTrue <brief@signaltrue.ai>',
        to: envelope.to,
        bcc: envelope.bcc,
        subject: envelope.subject,
        html: envelope.html,
        attachments: attachments.map(({ filename, content, contentId }) => ({
          filename, content, contentId,
        })),
        tags: [
          { name: 'email_type', value: 'weekly-brief' },
          { name: 'org_id', value: String(orgId) },
        ],
      },{idempotencyKey:dispatchId});
      providerMessageId=await sendWeeklyWithRetry(send,()=>verifyClaimRecipients(orgId,dispatchId,recipients));
    } else {
      const info = await transporter.sendMail({
        from: process.env.SMTP_FROM || 'noreply@signaltrue.ai',
        to: envelope.to.join(','),
        bcc: envelope.bcc.join(','),
        subject: envelope.subject,
        html: envelope.html,
        attachments: attachments.map(({ filename, content, contentId }) => ({
          filename,
          content: Buffer.from(content, 'base64'),
          contentType: 'image/png',
          cid: contentId,
        })),
      });
      providerMessageId = info?.messageId;
    }
    await WeeklyBriefDispatch.updateOne({ _id: dispatchId }, {
      $set: { status: 'sent', sentAt: new Date(), providerMessageId },
    });
    if (envelope.qaCopyStatus === 'disabled') {
      // Do not misrepresent the customer send as evidence of an admin copy.
      // Never resend a customer email to repair the missing QA copy.
      console.error(`[WeeklyBrief] Customer email accepted for ${org.name}; admin QA copy disabled`);
    }
    return { sent: true, dispatchId, providerMessageId, qaCopyStatus: envelope.qaCopyStatus };
  } catch (error) {
    // Email may have been accepted before the failure. Never automatically send it again.
    await WeeklyBriefDispatch.updateOne({ _id: dispatchId }, {
      $set: { status: 'unknown', lastError: String(error?.message || 'send_failed').slice(0, 200) },
    }).catch(() => {});
    throw error;
  }

}

export default { sendWeeklyBrief, generateWeeklyBrief };
