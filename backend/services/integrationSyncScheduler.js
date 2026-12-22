import { refreshDirectories } from './workloadDirectory.js';
import { syncApprovedMail } from './outlookMailSync.js';
/**
 * Integration Sync Scheduler Service
 *
 * Handles scheduled synchronization of all integrations
 * and metric computation for the Category-King stack.
 */

import cron from 'node-cron';
import crypto from 'node:crypto';
import { syncAllIntegrations, getAdapter } from './integrationAdapters.js';
import {
  syncCoreIntegrations,
  SlackAdapter,
  MicrosoftAdapter,
  GoogleCalendarAdapter,
  GoogleChatAdapter,
} from './coreIntegrationAdapters.js';
import { computeDailyMetrics, computeWeeklyRollups } from './integrationMetricsService.js';
import { detectSignals } from './signalGenerationService.js';
import { bridgeAllOrgSignals } from './signalBridgeService.js';
import { computeDayForOrg } from './engagementDailyAggregationService.js';
import { classifyManagerOneOnOnesForOrgDay } from './managerOneOnOneClassifier.js';
import {eligibleIds} from './organisationAccess.js';
import IntegrationConnection from '../models/integrationConnection.js';
import IntegrationMetricsDaily from '../models/integrationMetricsDaily.js';
import CategoryKingSignal from '../models/categoryKingSignal.js';
import Organization, { ACTIVE_ORG_FILTER } from '../models/organizationModel.js';
import { syncEmployeesFromMicrosoft } from './employeeSyncService.js';
import { getMicrosoftAppToken } from './tokenService.js';
import { notifyHRIntegrationsComplete } from './integrationNotifyService.js';
import { notifyIntegrationConnected } from './superadminNotifyService.js';
import {
  getGrantedApplicationRoles,
  verifyMicrosoftCompanyWideAccess,
} from './microsoftAdminConsentService.js';
import {
  MICROSOFT_OUTLOOK_APPLICATION_ROLES,
  MICROSOFT_TEAMS_APPLICATION_ROLES,
} from '../config/microsoftPermissions.js';

const MICROSOFT_BACKFILL_LEASE_MS = 2 * 60 * 60 * 1000;
const microsoftBackfillsInFlight = new Map();
let microsoftReconciliationInFlight = null;

// ============================================================
// SYNC SCHEDULER
// ============================================================

/**
 * Schedule all integration sync jobs
 * Call this from server.js startup
 */
async function runPilotAnalysis() {
  try {
    const { runAutomaticWorkPatternAnalysis } = await import(
      './controlReview/automaticWorkPatternAnalysisService.js'
    );
    const result = await runAutomaticWorkPatternAnalysis();
    for (const run of result.results || []) {
      const counts = {};
      for (const team of Object.values(run.teams || {})) {
        counts[team.status] = (counts[team.status] || 0) + 1;
      }
      console.info('[PilotAnalysis]', run.status || run.reason, JSON.stringify(counts));
    }
  } catch (error) {
    console.error('Automatic work-pattern analysis failed:', error.message);
  }
}

export function scheduleIntegrationJobs() {
  // Recover the last closed week if Monday's pilot selection was missed. The
  // unique tenant/week lease prevents reprocessing a completed period.
  if (process.env.AUTOMATED_WORK_PATTERN_INSIGHTS_ENABLED === 'true') {
    setTimeout(runPilotAnalysis, 70000).unref();
  }
  setTimeout(refreshDirectories, 10000).unref();
  cron.schedule('47 * * * *', refreshDirectories);
  if (process.env.OUTLOOK_MAIL_METADATA_ORG_IDS) setTimeout(syncApprovedMail, 30000).unref();
  cron.schedule('4-59/5 * * * *', syncApprovedMail);
  console.log('📅 Scheduling integration sync and metric jobs...');

  // Incremental sync every 15 minutes (6am-10pm)
  cron.schedule('*/15 6-22 * * *', async () => {
    console.log('⏰ Running incremental integration sync...');
    await runIncrementalSync();
  });

  // Re-check tenants that previously needed consent or hit a transient Graph
  // verification failure. Admin consent can be granted out of band, so a new
  // OAuth round trip must not be required for recovery.
  cron.schedule('*/15 * * * *', async () => {
    await runMicrosoftAccessReconciliation();
  });

  // Full backfill sync daily at 3am
  cron.schedule('0 3 * * *', async () => {
    console.log('⏰ Running daily full integration backfill...');
    await runDailyBackfill();
  });

  // Compute daily metrics at 4am
  cron.schedule('0 4 * * *', async () => {
    console.log('⏰ Computing daily integration metrics...');
    await runDailyMetricsComputation();
  });

  // Build team-level engagement snapshots after daily integration metrics.
  cron.schedule('15 4 * * *', async () => {
    console.log('⏰ Computing daily engagement snapshots...');
    await runDailyEngagementComputation();
  });

  // Generate signals at 4:30am
  cron.schedule('30 4 * * *', async () => {
    console.log('⏰ Generating Category-King signals...');
    await runSignalGeneration();
    // Bridge CK signals to the Signal collection used by dashboards
    console.log('⏰ Bridging Category-King signals to dashboard Signal model...');
    try {
      await bridgeAllOrgSignals();
    } catch (err) {
      console.error('❌ Signal bridge failed:', err.message);
    }
  });

  // Weekly rollups on Monday at 5am
  cron.schedule('0 5 * * 1', async () => {
    console.log('⏰ Computing weekly metric rollups...');
    await runWeeklyRollups();
    await runPilotAnalysis();
  });

  console.log('✅ Integration jobs scheduled');

  setTimeout(() => {
    void runMicrosoftAccessReconciliation();
  }, 5_000);
}

export function runMicrosoftAccessReconciliation() {
  if (microsoftReconciliationInFlight) return microsoftReconciliationInFlight;
  microsoftReconciliationInFlight = reconcilePendingMicrosoftCompanyAccess()
    .catch((error) => {
      console.error('[Microsoft Consent] Scheduled reconciliation failed:', error.message);
      return { checked: 0, error: error.message };
    })
    .finally(() => {
      microsoftReconciliationInFlight = null;
    });
  return microsoftReconciliationInFlight;
}

export async function runMicrosoftCompanyBackfill(orgId, daysBack = 60, startedAt = new Date()) {
  const runId = crypto.randomUUID();
  const leaseExpiresAt = new Date(startedAt.getTime() + MICROSOFT_BACKFILL_LEASE_MS);
  const since = new Date(Date.now() - daysBack * 24 * 60 * 60 * 1000);

  const claim = await IntegrationConnection.updateMany(
    {
      orgId,
      integrationType: { $in: ['microsoft-outlook', 'microsoft-teams'] },
      status: 'connected',
      'sync.backfillComplete': { $ne: true },
      $or: [
        { 'sync.backfillLeaseExpiresAt': { $exists: false } },
        { 'sync.backfillLeaseExpiresAt': null },
        { 'sync.backfillLeaseExpiresAt': { $lte: startedAt } },
      ],
    },
    {
      $set: {
        'sync.backfillRunId': runId,
        'sync.backfillLeaseExpiresAt': leaseExpiresAt,
        'sync.backfillComplete': false,
        'sync.backfillStartedAt': startedAt,
        'sync.backfillCompletedAt': null,
        'sync.backfillProgress': 0,
        'sync.lastSyncMessage': `${daysBack}-day company-wide backfill started`,
      },
    }
  );
  if ((claim.modifiedCount || 0) === 0) {
    return { started: false, alreadyRunningOrComplete: true, startedAt, daysBack };
  }

  try {
    const org = await Organization.findById(orgId).select('integrations.microsoft.tenantId').lean();
    const tenantId = org?.integrations?.microsoft?.tenantId;
    const appToken = tenantId ? await getMicrosoftAppToken(tenantId) : null;
    if (!appToken) throw new Error('Microsoft application token is unavailable for backfill.');
    const directory = await syncEmployeesFromMicrosoft(orgId, appToken);
    if (!directory.success)
      throw new Error(directory.message || 'Microsoft directory sync failed.');
    const results = await triggerImmediateSync(orgId, { since, until: new Date() });
    const microsoft = results.find((result) => result.source === 'microsoft');
    const completedAt = new Date();
    const refreshedOrg = await Organization.findById(orgId)
      .select('integrations.microsoft.tenantId integrations.microsoft.scope')
      .lean();
    const roles = await getGrantedApplicationRoles(refreshedOrg?.integrations?.microsoft?.tenantId);
    const scope = refreshedOrg?.integrations?.microsoft?.scope || 'both';
    const sourceDefinitions = [
      {
        integrationType: 'microsoft-outlook',
        detailKey: 'outlook',
        configured: ['outlook', 'both'].includes(scope),
        requiredRoles: MICROSOFT_OUTLOOK_APPLICATION_ROLES,
      },
      {
        integrationType: 'microsoft-teams',
        detailKey: 'teams',
        configured: ['teams', 'both'].includes(scope),
        requiredRoles: MICROSOFT_TEAMS_APPLICATION_ROLES,
      },
    ];

    await Promise.all(
      sourceDefinitions
        .filter((definition) => definition.configured)
        .map(async (definition) => {
          const missingRoles = definition.requiredRoles.filter((role) => !roles.includes(role));
          const detail = microsoft?.details?.sources?.[definition.detailKey];
          const complete = Boolean(detail?.success === true && missingRoles.length === 0);
          const message = complete
            ? `${daysBack}-day company-wide backfill completed`
            : missingRoles.length > 0
              ? `Backfill requires Microsoft administrator consent for: ${missingRoles.join(', ')}`
              : String(
                  detail?.errorMessage || microsoft?.error || 'Microsoft backfill did not complete'
                ).slice(0, 500);
          await IntegrationConnection.findOneAndUpdate(
            {
              orgId,
              integrationType: definition.integrationType,
              'sync.backfillRunId': runId,
            },
            {
              $set: {
                ...(!complete
                  ? {
                      status: missingRoles.length > 0 ? 'needs_admin' : 'error',
                      statusMessage: message,
                      statusUpdatedAt: completedAt,
                    }
                  : {}),
                'sync.backfillComplete': complete,
                'sync.backfillCompletedAt': complete ? completedAt : null,
                'sync.backfillProgress': complete ? 100 : 0,
                'sync.lastSyncStatus': complete ? 'success' : 'failed',
                'sync.lastSyncMessage': message,
              },
              $unset: {
                'sync.backfillRunId': 1,
                'sync.backfillLeaseExpiresAt': 1,
              },
            },
            { upsert: false }
          );
        })
    );

    // Release any stale connected source that was claimed but is no longer in
    // the configured Microsoft scope.
    await IntegrationConnection.updateMany(
      { orgId, 'sync.backfillRunId': runId },
      {
        $set: {
          'sync.backfillComplete': false,
          'sync.backfillProgress': 0,
          'sync.lastSyncStatus': 'failed',
          'sync.lastSyncMessage': 'Microsoft source is not configured for this organization',
        },
        $unset: {
          'sync.backfillRunId': 1,
          'sync.backfillLeaseExpiresAt': 1,
        },
      }
    );

    return { started: true, completed: true, startedAt, completedAt, daysBack, results };
  } catch (error) {
    await IntegrationConnection.updateMany(
      { orgId, 'sync.backfillRunId': runId },
      {
        $set: {
          'sync.backfillComplete': false,
          'sync.backfillProgress': 0,
          'sync.lastSyncStatus': 'failed',
          'sync.lastSyncMessage': String(error.message).slice(0, 500),
        },
        $unset: {
          'sync.backfillRunId': 1,
          'sync.backfillLeaseExpiresAt': 1,
        },
      }
    ).catch(() => {});
    console.error('Microsoft company-wide backfill failed:', error.message);
    return { started: true, completed: false, startedAt, daysBack, error: error.message };
  }
}

export function startMicrosoftCompanyBackfill(orgId, daysBack = 60) {
  const key = String(orgId);
  const existing = microsoftBackfillsInFlight.get(key);
  if (existing) {
    return { started: false, alreadyRunning: true, startedAt: existing.startedAt, daysBack };
  }

  const startedAt = new Date();
  const completion = runMicrosoftCompanyBackfill(orgId, daysBack, startedAt).finally(() => {
    if (microsoftBackfillsInFlight.get(key)?.completion === completion) {
      microsoftBackfillsInFlight.delete(key);
    }
  });
  microsoftBackfillsInFlight.set(key, { startedAt, completion });
  // The route response stays JSON-safe; the durable lease and source status
  // carry progress while the background operation runs.
  return { started: true, startedAt, daysBack };
}

export async function reconcilePendingMicrosoftCompanyAccess({
  startBackfill = startMicrosoftCompanyBackfill,
} = {}) {
  const now = new Date();
  const retryableConnectionOrgIds = await IntegrationConnection.find({
    integrationType: { $in: ['microsoft-outlook', 'microsoft-teams'] },
    $or: [
      { status: { $in: ['needs_admin', 'error'] } },
      {
        status: 'connected',
        'sync.backfillComplete': { $ne: true },
        $or: [
          { 'sync.backfillLeaseExpiresAt': { $exists: false } },
          { 'sync.backfillLeaseExpiresAt': null },
          { 'sync.backfillLeaseExpiresAt': { $lte: now } },
        ],
      },
    ],
  }).distinct('orgId');
  const organizations = await Organization.find({
    ...ACTIVE_ORG_FILTER,
    _id: {$in:await eligibleIds()},
    'integrations.microsoft.tenantId': { $exists: true, $ne: null },
    $and: [
      {
        $or: [
          { 'integrations.microsoft.delegatedConnectedAt': { $exists: true, $ne: null } },
          { 'integrations.microsoft.accessToken': { $exists: true, $ne: null } },
        ],
      },
      {
        $or: [
          { 'integrations.microsoft.applicationConsentVerifiedAt': { $exists: false } },
          { 'integrations.microsoft.applicationConsentVerifiedAt': null },
          { 'integrations.microsoft.applicationConsentLastError': { $exists: true, $ne: null } },
          { 'integrations.microsoft.sync.enabled': false },
          { _id: { $in: retryableConnectionOrgIds } },
        ],
      },
    ],
  })
    .select('_id name')
    .lean();

  for (const organization of organizations) {
    try {
      const verification = await verifyMicrosoftCompanyWideAccess(organization._id);
      if (verification.transitions.length > 0) {
        const org = await Organization.findById(organization._id);
        await Promise.all([
          notifyHRIntegrationsComplete(organization._id),
          notifyIntegrationConnected(org, 'microsoft', 'company-wide', {
            idempotencyKey: `company-wide:${verification.tenantId}`,
          }),
        ]);
      }
      const incompleteSource = await IntegrationConnection.exists({
        orgId: organization._id,
        integrationType: { $in: ['microsoft-outlook', 'microsoft-teams'] },
        status: 'connected',
        'sync.backfillComplete': { $ne: true },
        $or: [
          { 'sync.backfillLeaseExpiresAt': { $exists: false } },
          { 'sync.backfillLeaseExpiresAt': null },
          { 'sync.backfillLeaseExpiresAt': { $lte: now } },
        ],
      });
      if (verification.transitions.length > 0 || incompleteSource) {
        startBackfill(organization._id, 60);
      }
      console.log(`[Microsoft Consent] Verified company-wide access for ${organization.name}`);
    } catch (error) {
      console.warn(
        `[Microsoft Consent] Company-wide access is not verified for ${organization.name}: ${error.message}`
      );

      // Consent often arrives one permission at a time. Calendar access alone
      // is enough to build history, and withholding the backfill until Teams
      // access also lands leaves the organization with only the 30-minute
      // increments the recurring sync collects — months of calendar evidence
      // that already exists would never be read.
      try {
        if (!error.verification?.sources?.outlook?.verified) continue;

        // Kept as an operator-visible timestamp only. The per-connection lease
        // is the idempotency guard, so an incomplete/failed run remains
        // eligible for the next reconciliation.
        await Organization.findByIdAndUpdate(organization._id, {
          $set: { 'integrations.microsoft.calendarBackfillStartedAt': new Date() },
        });
        startBackfill(organization._id, 60);
        console.log(
          `[Microsoft Consent] ${organization.name} has calendar access only — starting a 60-day calendar backfill while the remaining permissions are outstanding`
        );
      } catch (partialError) {
        console.warn(
          `[Microsoft Consent] Could not start a calendar-only backfill for ${organization.name}: ${partialError.message}`
        );
      }
    }
  }

  return { checked: organizations.length };
}

/**
 * Run incremental sync for all active integrations
 * Syncs last 30 minutes of data
 */
async function runIncrementalSync() {
  const orgs = await getActiveOrgs();
  const since = new Date(Date.now() - 30 * 60 * 1000); // 30 mins ago
  const until = new Date();

  for (const orgId of orgs) {
    try {
      // Sync IntegrationConnection-based integrations (Jira, Asana, etc.)
      const results = await syncAllIntegrations(orgId, since, until);

      // Sync core integrations (Slack, Microsoft, Google)
      const coreResults = await syncCoreIntegrations(orgId, since, until);

      const allResults = [...results, ...coreResults];
      const successCount = allResults.filter((r) => r.success).length;
      console.log(`[Sync] Org ${orgId}: ${successCount}/${allResults.length} integrations synced`);
    } catch (error) {
      console.error(`[Sync Error] Org ${orgId}:`, error.message);
    }
  }
}

/**
 * Run daily backfill for all integrations
 * Syncs last 24 hours of data (catches any missed events)
 */
async function runDailyBackfill() {
  const orgs = await getActiveOrgs();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000); // 24 hours ago
  const until = new Date();

  for (const orgId of orgs) {
    try {
      // Sync IntegrationConnection-based integrations
      const results = await syncAllIntegrations(orgId, since, until);

      // Sync core integrations (Slack, Microsoft, Google)
      const coreResults = await syncCoreIntegrations(orgId, since, until);

      const allResults = [...results, ...coreResults];

      // Log results
      for (const result of allResults) {
        if (result.success) {
          console.log(
            `[Backfill] Org ${orgId} - ${result.source}: ${result.eventsProcessed || 0} events`
          );
        } else {
          console.error(`[Backfill Error] Org ${orgId} - ${result.source}: ${result.error}`);
        }
      }
    } catch (error) {
      console.error(`[Backfill Error] Org ${orgId}:`, error.message);
    }
  }
}

/**
 * Compute daily metrics for all orgs
 */
async function runDailyMetricsComputation() {
  const orgs = await getActiveOrgs();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(0, 0, 0, 0);

  for (const orgId of orgs) {
    try {
      await computeDailyMetrics(orgId, yesterday);
      console.log(
        `[Metrics] Org ${orgId}: Daily metrics computed for ${yesterday.toISOString().split('T')[0]}`
      );
    } catch (error) {
      console.error(`[Metrics Error] Org ${orgId}:`, error.message);
    }
  }
}

/**
 * Compute daily team-level engagement snapshots for all orgs.
 */
async function runDailyEngagementComputation() {
  const orgs = await getActiveOrgs();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(0, 0, 0, 0);

  for (const orgId of orgs) {
    try {
      await classifyManagerOneOnOnesForOrgDay(orgId, yesterday);
      const snapshots = await computeDayForOrg(orgId, yesterday);
      console.log(
        `[Engagement] Org ${orgId}: ${snapshots.length} team snapshots computed for ${yesterday.toISOString().split('T')[0]}`
      );
    } catch (error) {
      console.error(`[Engagement Error] Org ${orgId}:`, error.message);
    }
  }
}

/**
 * Generate signals for all orgs
 */
async function runSignalGeneration() {
  const orgs = await getActiveOrgs();

  for (const orgId of orgs) {
    try {
      const signals = await detectSignals(orgId);
      const highSeverity = signals.filter((s) => s.severity >= 70).length;
      console.log(
        `[Signals] Org ${orgId}: ${signals.length} signals generated (${highSeverity} high severity)`
      );
    } catch (error) {
      console.error(`[Signals Error] Org ${orgId}:`, error.message);
    }
  }
}

/**
 * Compute weekly rollups
 */
async function runWeeklyRollups() {
  const orgs = await getActiveOrgs();

  for (const orgId of orgs) {
    try {
      const records=await computeWeeklyRollups(orgId);
      console.log(`[Weekly] Org ${orgId}: ${records.length} completed rolling snapshots for ${records[0].date.toISOString().slice(0,10)}`);
    } catch (error) {
      console.error(`[Weekly Error] Org ${orgId}:`, error.message);
    }
  }
}

// ============================================================
// MANUAL SYNC FUNCTIONS
// ============================================================

/**
 * Trigger manual sync for a specific org and integration
 * Works with IntegrationConnection-based integrations (Jira, Asana, etc.)
 */
export async function triggerManualSync(orgId, integrationType, options = {}) {
  const {
    since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000), // Default 7 days
    until = new Date(),
    computeMetrics = true,
    generateSignals: genSignals = true,
  } = options;

  console.log(`[Manual Sync] Starting ${integrationType} sync for org ${orgId}`);

  const coreAdapters = {
    slack: SlackAdapter,
    'microsoft-outlook': MicrosoftAdapter,
    'microsoft-teams': MicrosoftAdapter,
    'google-calendar': GoogleCalendarAdapter,
    'google-chat': GoogleChatAdapter,
  };
  const CoreAdapter = coreAdapters[integrationType];
  const adapter = CoreAdapter ? new CoreAdapter() : getAdapter(integrationType);
  const syncResult = await adapter.sync(orgId, since, until);

  if (computeMetrics && syncResult.success) {
    console.log(`[Manual Sync] Computing metrics...`);

    // Compute metrics for each day in range
    const current = new Date(since);
    while (current < until) {
      await computeDailyMetrics(orgId, current);
      current.setDate(current.getDate() + 1);
    }
  }

  if (genSignals && syncResult.success) {
    console.log(`[Manual Sync] Generating signals...`);
    await detectSignals(orgId);
    // Bridge to dashboard Signal model
    try {
      const { bridgeSignalsForOrg } = await import('./signalBridgeService.js');
      await bridgeSignalsForOrg(orgId);
    } catch (err) {
      console.error('[Manual Sync] Signal bridge error:', err.message);
    }
  }

  return syncResult;
}

/**
 * Trigger immediate sync for core integrations (Slack, Microsoft, Google)
 * Call this after OAuth completes to populate initial data
 */
export async function triggerImmediateSync(orgId, options = {}) {
  const {
    since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000), // Default 7 days back
    until = new Date(),
  } = options;

  console.log(`[Immediate Sync] Starting core integration sync for org ${orgId}`);

  try {
    const results = await syncCoreIntegrations(orgId, since, until);

    for (const result of results) {
      if (result.success) {
        console.log(
          `[Immediate Sync] ${result.source}: ${result.eventsProcessed || 0} events synced`
        );
      } else {
        console.warn(`[Immediate Sync] ${result.source} failed: ${result.error}`);
      }
    }

    // After syncing events, compute metrics and generate signals so the
    // customer sees data immediately (rather than waiting for the 4am cron)
    const anySuccess = results.some((r) => r.success && (r.eventsProcessed || 0) > 0);
    if (anySuccess) {
      try {
        console.log(`[Immediate Sync] Computing metrics for org ${orgId}...`);
        const current = new Date(since);
        while (current < until) {
          await computeDailyMetrics(orgId, current);
          await computeDayForOrg(orgId, current);
          current.setDate(current.getDate() + 1);
        }

        console.log(`[Immediate Sync] Generating signals for org ${orgId}...`);
        await detectSignals(orgId);

        console.log(`[Immediate Sync] Bridging signals for org ${orgId}...`);
        await bridgeAllOrgSignals();

        console.log(`[Immediate Sync] Full pipeline complete for org ${orgId}`);
      } catch (pipelineErr) {
        console.error(
          `[Immediate Sync] Post-sync pipeline error for org ${orgId}:`,
          pipelineErr.message
        );
        // Don't fail the overall sync — events are already saved
      }
    }

    return results;
  } catch (error) {
    console.error(`[Immediate Sync] Error for org ${orgId}:`, error.message);
    return [{ success: false, error: error.message }];
  }
}

/**
 * Trigger backfill for all integrations
 * Use for initial setup or recovery
 */
export async function triggerFullBackfill(orgId, daysBack = 28) {
  const since = new Date();
  since.setDate(since.getDate() - daysBack);
  const until = new Date();

  console.log(`[Full Backfill] Starting ${daysBack}-day backfill for org ${orgId}`);

  const connections = await IntegrationConnection.find({
    orgId,
    status: 'connected',
    integrationType: {
      $nin: ['slack', 'microsoft-outlook', 'microsoft-teams', 'google-calendar', 'google-chat'],
    },
  });

  const results = [];

  for (const connection of connections) {
    try {
      const result = await triggerManualSync(orgId, connection.integrationType, {
        since,
        until,
        computeMetrics: false, // Will compute all at once below
        generateSignals: false,
      });
      results.push(result);
    } catch (error) {
      results.push({
        success: false,
        source: connection.integrationType,
        error: error.message,
      });
    }
  }

  const coreResults = await syncCoreIntegrations(orgId, since, until);
  results.push(...coreResults);

  // Compute metrics for the full range
  console.log(`[Full Backfill] Computing metrics for ${daysBack} days...`);
  const current = new Date(since);
  while (current < until) {
    await computeDailyMetrics(orgId, current);
    await computeDayForOrg(orgId, current);
    current.setDate(current.getDate() + 1);
  }

  // Generate signals
  console.log(`[Full Backfill] Generating signals...`);
  await detectSignals(orgId);

  return {
    results,
    daysBackfilled: daysBack,
    metricsComputed: true,
    signalsGenerated: true,
  };
}

// ============================================================
// UTILITIES
// ============================================================

/**
 * Get list of orgs with active integrations
 * Includes both IntegrationConnection-based and Organization.integrations-based
 */
async function getActiveOrgs() {
  // Get orgs with IntegrationConnection entries, then exclude retired organizations.
  // A retired duplicate can otherwise keep syncing forever because IntegrationConnection
  // records live outside the Organization document.
  const connectionOrgCandidates = await IntegrationConnection.find({
    status: 'connected',
  }).distinct('orgId');
  const allowed = await eligibleIds();
  const connectionOrgs = await Organization.find({
    ...ACTIVE_ORG_FILTER,
    _id: { $in: connectionOrgCandidates.filter(id=>allowed.some(x=>String(x)===String(id))) },
  }).distinct('_id');

  // Get orgs with core integrations (Slack, Microsoft, Google) stored directly
  const coreIntegrationOrgs = await Organization.find({
    _id: {$in:allowed},
    ...ACTIVE_ORG_FILTER,
    $or: [
      {
        'integrations.slack.accessToken': { $exists: true, $ne: null },
        'integrations.slack.sync.enabled': { $ne: false },
      },
      {
        'integrations.microsoft.tenantId': { $exists: true, $ne: null },
        $or: [
          {
            'integrations.microsoft.applicationConsentSources.outlook.verifiedAt': {
              $exists: true,
              $ne: null,
            },
          },
          {
            'integrations.microsoft.applicationConsentSources.teams.verifiedAt': {
              $exists: true,
              $ne: null,
            },
          },
          {
            'integrations.microsoft.applicationConsentVerifiedAt': { $exists: true, $ne: null },
          },
        ],
        'integrations.microsoft.sync.enabled': { $ne: false },
      },
      {
        'integrations.google.accessToken': { $exists: true, $ne: null },
        'integrations.google.sync.enabled': { $ne: false },
      },
      {
        'integrations.googleChat.accessToken': { $exists: true, $ne: null },
        'integrations.googleChat.sync.enabled': { $ne: false },
      },
    ],
  }).distinct('_id');

  // Merge and dedupe
  const allOrgIds = new Set([
    ...connectionOrgs.map((id) => id.toString()),
    ...coreIntegrationOrgs.map((id) => id.toString()),
  ]);

  return Array.from(allOrgIds);
}

/**
 * Get sync status for all integrations for an org
 */
export async function getSyncStatus(orgId) {
  const connections = await IntegrationConnection.find({
    orgId,
    status: 'connected',
  });

  return connections.map((conn) => ({
    integration: conn.integrationType,
    status: conn.sync.lastSyncStatus,
    lastSync: conn.sync.lastSyncAt,
    error: conn.sync.lastSyncStatus === 'failed' ? conn.sync.lastSyncMessage : null,
    coverage: calculateCoverageSync(conn),
  }));
}

function calculateCoverageSync(connection) {
  const mapped = Number(connection.coverage?.mappedUsers || 0);
  const total = Number(connection.coverage?.totalUsers || 0);
  return total > 0 ? Math.round((mapped / total) * 100) : 0;
}

/**
 * Get latest metrics summary for an org
 */
export async function getLatestMetricsSummary(orgId) {
  const latestDate = await IntegrationMetricsDaily.findOne({ orgId })
    .sort({ date: -1 })
    .select('date');

  if (!latestDate) {
    return { hasData: false };
  }

  const metrics = await IntegrationMetricsDaily.find({
    orgId,
    date: latestDate.date,
  });

  // Aggregate across users
  const summary = {
    hasData: true,
    date: latestDate.date,
    users: metrics.length,
    avgTaskCompletionRate: average(metrics.map((m) => m.taskCompletionRate)),
    avgWip: average(metrics.map((m) => m.wipCurrent)),
    avgAfterHoursRatio: average(metrics.map((m) => m.afterHoursRatio)),
    avgMeetingMinutes: average(metrics.map((m) => m.meetingMinutesTotal)),
    avgRecoveryTime: average(metrics.map((m) => m.avgRecoveryMinutes)),
    cvir: average(metrics.map((m) => m.categoryKingMetrics?.cvir)),
    rci: average(metrics.map((m) => m.categoryKingMetrics?.rci)),
    wap: average(metrics.map((m) => m.categoryKingMetrics?.wap)),
    pis: average(metrics.map((m) => m.categoryKingMetrics?.pis)),
  };

  return summary;
}

function average(arr) {
  const valid = arr.filter((v) => v != null && !isNaN(v));
  if (valid.length === 0) return null;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

/**
 * Get active signals count for an org
 */
export async function getActiveSignalsCount(orgId) {
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const counts = await CategoryKingSignal.aggregate([
    {
      $match: {
        orgId,
        detectedAt: { $gte: weekAgo },
        status: 'open',
      },
    },
    {
      $group: {
        _id: {
          severity: {
            $cond: [
              { $gte: ['$severity', 70] },
              'high',
              { $cond: [{ $gte: ['$severity', 40] }, 'medium', 'low'] },
            ],
          },
        },
        count: { $sum: 1 },
      },
    },
  ]);

  const result = { total: 0, high: 0, medium: 0, low: 0 };
  for (const item of counts) {
    result[item._id.severity] = item.count;
    result.total += item.count;
  }

  return result;
}

export default {
  scheduleIntegrationJobs,
  triggerManualSync,
  triggerFullBackfill,
  getSyncStatus,
  getLatestMetricsSummary,
  getActiveSignalsCount,
};
