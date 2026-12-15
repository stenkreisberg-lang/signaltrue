import { teamsPollEvidence } from '../services/teamsCoverage.js';
import express from 'express';
import Organization from '../models/organizationModel.js';
import IntegrationConnection from '../models/integrationConnection.js';
import IntegrationMetricsDaily from '../models/integrationMetricsDaily.js';
import CategoryKingSignal from '../models/categoryKingSignal.js';
import WorkEvent from '../models/workEvent.js';
import { authenticateToken } from '../middleware/auth.js';
import { getOrganizationReadiness } from '../services/onboardingReadinessService.js';
import { getOrganizationIntegrationHealth } from '../services/integrationHealthMonitorService.js';
import { triggerManualSync } from '../services/integrationSyncScheduler.js';
import { REQUIRED_MICROSOFT_APPLICATION_ROLES } from '../services/microsoftAdminConsentService.js';
import { deriveMicrosoftIntegrationStatus } from '../services/microsoftIntegrationStatusService.js';
import { deriveSourceMeasurementStatus } from '../services/sourceMeasurementStatus.js';
import { buildMicrosoftSourceEvidencePipeline } from '../services/sourceEventEvidence.js';

const router = express.Router();

// ============================================================
// INTEGRATION DASHBOARD API
// ============================================================

/**
 * GET /api/integration-dashboard/status
 * Returns consolidated status for all integrations per spec:
 * - Status: Connected / Error / Needs admin
 * - Scope summary: "metadata only"
 * - Last sync timestamp
 * - Coverage: "X users mapped / Y total"
 */
router.get('/status', authenticateToken, async (req, res) => {
  try {
    const { orgId } = req.user;

    if (!orgId) {
      return res.status(400).json({ message: 'Organization ID required' });
    }

    const setup = await getOrganizationReadiness(orgId);
    const [organization, connections, healthIssues] = await Promise.all([
      Organization.findById(orgId)
        .select(
          'integrations.microsoft.accessToken integrations.microsoft.delegatedConnectedAt integrations.microsoft.delegatedScopes integrations.microsoft.tenantId integrations.microsoft.applicationConsentCallbackAt integrations.microsoft.applicationConsentGrantedAt integrations.microsoft.applicationConsentVerifiedAt integrations.microsoft.applicationConsentLastCheckedAt integrations.microsoft.applicationConsentLastError integrations.microsoft.applicationConsentRoles integrations.microsoft.applicationConsentSources'
        )
        .lean(),
      IntegrationConnection.find({ orgId }).lean(),
      getOrganizationIntegrationHealth(orgId),
    ]);

    // Build response for all integration types
    const integrationTypes = [
      { type: 'microsoft-outlook', name: 'Microsoft Outlook', category: 'Meetings & Email' },
      { type: 'microsoft-teams', name: 'Microsoft Teams', category: 'Communication' },
      { type: 'slack', name: 'Slack', category: 'Communication' },
      { type: 'google-calendar', name: 'Google Calendar', category: 'Meetings' },
      { type: 'google-chat', name: 'Google Chat', category: 'Communication' },
      { type: 'jira', name: 'Jira', category: 'Project Management' },
      { type: 'asana', name: 'Asana', category: 'Project Management' },
      { type: 'gmail', name: 'Gmail', category: 'Communication' },
      { type: 'meet', name: 'Google Meet', category: 'Meetings' },
      { type: 'notion', name: 'Notion', category: 'Documentation' },
      { type: 'hubspot', name: 'HubSpot', category: 'CRM' },
      { type: 'pipedrive', name: 'Pipedrive', category: 'CRM' },
      { type: 'basecamp', name: 'Basecamp', category: 'Project Management' },
    ];

    const integrations = integrationTypes.map(({ type, name, category }) => {
      const canonical = setup.sources.find((source) => source.type === type);
      const conn = connections.find((connection) => connection.integrationType === type);
      if (canonical) {
        return {
          ...canonical,
          coverage: {
            ...canonical.coverage,
            available: conn?.coverage?.availableUsers || 0,
            unavailable: conn?.coverage?.unavailableUsers || 0,
            failed: conn?.coverage?.failedUsers || 0,
          },
          backfillProgress: conn?.sync?.backfillProgress || 0,
          backfillComplete: conn?.sync?.backfillComplete || false,
          available: isIntegrationAvailable(type),
          whatWeMeasure: getWhatWeMeasure(type),
        };
      }

      // Check if this integration is available (env vars configured)
      const available = isIntegrationAvailable(type);

      if (!conn || conn.status === 'disconnected') {
        return {
          type,
          name,
          category,
          available,
          status: 'disconnected',
          statusMessage: null,
          scopeSummary: 'metadata only',
          lastSync: null,
          coverage: { mapped: 0, total: 0, percent: 0 },
          connectedAt: null,
          whatWeMeasure: getWhatWeMeasure(type),
        };
      }

      return {
        type,
        name,
        category,
        available,
        status: conn.status,
        statusMessage: conn.statusMessage,
        scopeSummary: conn.measurementScope || 'metadata only',
        lastSync: conn.sync?.lastSuccessfulSyncAt || conn.sync?.lastSyncAt,
        lastSyncStatus: conn.sync?.lastSyncStatus,
        coverage: {
          mapped: conn.coverage?.mappedUsers || 0,
          total: conn.coverage?.totalUsers || 0,
          available: conn.coverage?.availableUsers || 0,
          unavailable: conn.coverage?.unavailableUsers || 0,
          failed: conn.coverage?.failedUsers || 0,
          percent:
            conn.coverage?.totalUsers > 0
              ? Math.round((conn.coverage.mappedUsers / conn.coverage.totalUsers) * 100)
              : 0,
        },
        connectedAt: conn.connectedAt,
        backfillProgress: conn.sync?.backfillProgress || 0,
        backfillComplete: conn.sync?.backfillComplete || false,
        whatWeMeasure: getWhatWeMeasure(type),
      };
    });

    // Calculate overall data coverage
    const connectedCount = setup.readiness.connectedSources;
    const overallCoverage = {
      connectedIntegrations: connectedCount,
      totalIntegrations: integrationTypes.length,
      dataQualityScore: calculateDataQualityScore(connections),
    };

    const microsoft = organization?.integrations?.microsoft;
    const microsoftState = deriveMicrosoftIntegrationStatus(microsoft, connections);
    const microsoftCompanyAccess = {
      ...microsoftState,
      // Kept for older clients: this means the tenant identity is linked, not
      // that both data sources passed live verification.
      connected: microsoftState.identityLinked,
      configured: Boolean(
        process.env.MS_APP_CLIENT_ID &&
        process.env.MS_APP_CLIENT_SECRET &&
        process.env.MS_APP_REDIRECT_URI
      ),
      grantedAt: microsoft?.applicationConsentGrantedAt || null,
      verifiedAt: microsoft?.applicationConsentVerifiedAt || null,
      lastCheckedAt: microsoft?.applicationConsentLastCheckedAt || null,
      lastError:
        ['error', 'partial'].includes(microsoftState.status) && !microsoftState.requiresAdminConsent
          ? microsoftState.statusMessage
          : null,
      grantedRoles: microsoftState.grantedRoles,
      requiredRoles: REQUIRED_MICROSOFT_APPLICATION_ROLES,
      delegatedScopes: microsoft?.delegatedScopes || [],
      sources: microsoftState.sources,
    };

    const microsoftDiagnostics = await buildMicrosoftDiagnostics(
      orgId,
      microsoft,
      connections,
      microsoftState
    );

    const measuredIntegrations = integrations.map((integration) => {
      const sourceKey = integration.type === 'microsoft-outlook'
        ? 'outlook' : integration.type === 'microsoft-teams' ? 'teams' : null;
      const diagnostic = sourceKey ? microsoftDiagnostics.sources?.[sourceKey] : null;
      return {
        ...integration,
        measurementStatus: deriveSourceMeasurementStatus(integration, diagnostic),
        sourceEvidence: diagnostic ? {
          storedEvents7d: diagnostic.storedEvents7d,
          attributedEvents7d: diagnostic.attributedEvents7d,
          lastEventReceived: diagnostic.latestEventReceived,
          evidenceQueryFailed: diagnostic.evidenceQueryFailed,
        } : null,
      };
    });
    const evidenceSummary = {
      verifiedSources: measuredIntegrations.filter((item) => item.measurementStatus.verified).length,
      unverifiedSources: measuredIntegrations.filter((item) =>
        item.status === 'connected' && !item.measurementStatus.verified).length,
      generatedAt: new Date().toISOString(),
    };

    res.json({
      integrations: measuredIntegrations,
      evidenceSummary,
      overallCoverage,
      setup,
      healthIssues,
      microsoftCompanyAccess,
      microsoftDiagnostics,
      oauthBaseUrl: '/api/integrations',
    });
  } catch (err) {
    console.error('Integration dashboard status error:', err);
    res.status(500).json({ message: 'Failed to fetch integration status' });
  }
});

async function buildMicrosoftDiagnostics(orgId, microsoft, connections, microsoftState) {
  const sourceTypes = ['microsoft-outlook', 'microsoft-teams'];
  let evidenceRows = [];
  let evidenceQueryFailed = false;
  try {
    // Explicit ObjectId cast is essential here: aggregations do not cast JWT strings.
    // Count actual accepted WorkEvent documents for the last seven days, rather
    // than using the latest incremental poll's count as a proof of all-time absence.
    evidenceRows = await WorkEvent.aggregate(buildMicrosoftSourceEvidencePipeline(orgId));
  } catch (error) {
    evidenceQueryFailed = true;
    console.error('[IntegrationDashboard] Unable to verify stored Microsoft events:', error.message);
  }
  const evidenceBySource = new Map(evidenceRows.map((item) => [item._id, item]));
  const grantedRoles = microsoftState?.grantedRoles || [];

  return {
    generatedAt: new Date().toISOString(),
    tenantLinked: Boolean(microsoftState?.identityLinked),
    tenantIdPresent: Boolean(microsoft?.tenantId),
    grantedRoles,
    sources: Object.fromEntries(
      sourceTypes.map((type) => {
        const name = type === 'microsoft-outlook' ? 'outlook' : 'teams';
        const connection = connections.find((item) => item.integrationType === type);
        const state = microsoftState?.sources?.[name] || {};
        const coverage = connection?.coverage || {};
        const sync = connection?.sync || {};
        const current = sync.lastSyncStatus !== 'failed' && connection?.status !== 'error'
          && sync.lastSyncAt && coverage.lastCoverageUpdatedAt
          && +new Date(coverage.lastCoverageUpdatedAt) >= +new Date(sync.lastSyncAt);
        const poll = name === 'teams' ? teamsPollEvidence(current ? coverage : {}) : null;
        const incomplete = poll && (poll.channels !== 'complete' || poll.chat !== 'complete');
        const fetched = sync.lastSyncEventsCount ?? null;
        const mappedUsers = Number(coverage.mappedUsers ?? coverage.syncedUsers ?? 0);
        const totalUsers = Number(coverage.totalUsers ?? coverage.attemptedUsers ?? 0);
        const stored = evidenceBySource.get(type);
        const accepted = evidenceQueryFailed ? null : Number(stored?.storedEvents7d ?? 0);
        const attributedEvents7d = evidenceQueryFailed ? null : Number(stored?.attributedEvents7d ?? 0);
        // The last sync counter covers one poll, whereas accepted covers the
        // stored seven-day evidence window. Do not subtract unlike periods.
        const rejected = Number.isFinite(coverage.eventsRejected)
          ? Number(coverage.eventsRejected) : null;
        const latestEventReceived = stored?.latestEventReceived || null;
        const missingPermissions = state.missingRoles || [];
        const missingRequirements = [];
        if (!microsoftState?.identityLinked) missingRequirements.push('Microsoft tenant sign-in');
        missingPermissions.forEach((role) => missingRequirements.push(`Admin consent: ${role}`));
        if (connection?.status === 'error' || sync.lastSyncStatus === 'failed') {
          missingRequirements.push('A successful source sync');
        } else if (!sync.lastSuccessfulSyncAt && !latestEventReceived) {
          missingRequirements.push('First source sync and event arrival');
        }
        if (totalUsers > 0 && mappedUsers === 0) {
          missingRequirements.push('Employee-to-directory identity mapping');
        }
        let nextAction = 'No action required; continue monitoring the next sync.';
        if (missingPermissions.length)
          nextAction =
            'Ask a Microsoft tenant administrator to grant the missing application permissions.';
        else if (connection?.status === 'error' || sync.lastSyncStatus === 'failed')
          nextAction =
            'Open the source error, correct the Graph or mailbox issue, then rerun verification.';
        else if (incomplete)
          nextAction = 'Review the latest chat and channel reads separately. Do not infer inactivity from missing reads.';
        else if (!latestEventReceived)
          nextAction = 'Run a manual sync and confirm that the source produces metadata events.';
        else if (totalUsers > 0 && mappedUsers === 0)
          nextAction = 'Map Microsoft directory identities to active SignalTrue employees.';

        return [
          name,
          {
            source: name,
            label: name === 'outlook' ? 'Outlook calendar' : 'Teams collaboration',
            status: state.status || connection?.status || 'disconnected',
            connectionStatus: connection?.status || 'disconnected',
            lastAttemptedSync: sync.lastSyncAt || null,
            lastSuccessfulSync: poll?.partial && sync.lastSyncStatus === 'success'
              ? null : sync.lastSuccessfulSyncAt || null,
            lastSyncStatus: poll?.partial && sync.lastSyncStatus === 'success' ? 'partial' : sync.lastSyncStatus || null,
            ...(poll ? { teamsPoll: poll } : {}),
            lastSyncMessage: sync.lastSyncMessage || connection?.statusMessage || null,
            latestEventReceived,
            fetched,
            accepted,
            storedEvents7d: accepted,
            attributedEvents7d,
            evidenceQueryFailed,
            rejected,
            totalUsers,
            mappedUsers,
            availableUsers: coverage.availableUsers ?? null,
            unavailableUsers: coverage.unavailableUsers ?? null,
            failedUsers: coverage.failedUsers ?? null,
            teamsDiscovered: current && coverage.teamsDiscovered > 0 ? coverage.teamsDiscovered ?? null : null,
            teamsRead: current && coverage.teamsDiscovered > 0 ? coverage.teamsRead ?? null : null,
            teamsSkipped: current && coverage.teamsDiscovered > 0 ? coverage.teamsSkipped ?? null : null,
            requiredPermissions: state.requiredRoles || [],
            grantedPermissions: grantedRoles,
            missingPermissions,
            missingRequirements: [...new Set(missingRequirements)],
            nextAction,
          },
        ];
      })
    ),
  };
}

/**
 * GET /api/integration-dashboard/data-dictionary
 * Admin "Data Dictionary" page showing exactly stored fields per connector
 */
router.get('/data-dictionary', authenticateToken, async (req, res) => {
  try {
    const dictionary = {
      jira: {
        name: 'Jira',
        eventTypes: [
          'task_created',
          'task_status_changed',
          'task_assigned',
          'task_comment_added',
          'task_reopened',
          'task_due_date_changed',
          'task_priority_changed',
        ],
        metadataFields: [
          { field: 'issueId', description: 'Jira issue ID (internal)' },
          { field: 'issueKey', description: 'Jira issue key (e.g., PROJ-123)' },
          { field: 'projectId', description: 'Project identifier' },
          { field: 'issueType', description: 'Type (Bug, Story, Task, etc.)' },
          { field: 'priority', description: 'Priority level' },
          { field: 'statusCurrent', description: 'Current status' },
          { field: 'statusPrevious', description: 'Previous status (for transitions)' },
          { field: 'reopenCount', description: 'Number of times task was reopened' },
          { field: 'commentCountDelta', description: 'Number of new comments (count only)' },
          { field: 'cycleTimeStartedAt', description: 'When work started (for cycle time)' },
          { field: 'cycleTimeCompletedAt', description: 'When work completed' },
        ],
        notStored: [
          'Issue summary/title',
          'Description text',
          'Comment content',
          'Attachment content',
        ],
      },
      asana: {
        name: 'Asana',
        eventTypes: [
          'task_created',
          'task_completed',
          'task_assigned',
          'task_due_date_changed',
          'task_moved_sections',
          'task_reopened',
          'comment_added',
        ],
        metadataFields: [
          { field: 'taskId', description: 'Asana task ID' },
          { field: 'projectId', description: 'Project identifier' },
          { field: 'dueOn', description: 'Due date' },
          { field: 'sectionName', description: 'Section/column name (for status)' },
          { field: 'reopenCount', description: 'Number of times task was reopened' },
          { field: 'commentCountDelta', description: 'Number of new comments (count only)' },
        ],
        notStored: ['Task name', 'Task description', 'Comment content', 'Attachment content'],
      },
      gmail: {
        name: 'Gmail',
        eventTypes: ['email_sent', 'email_received'],
        metadataFields: [
          { field: 'messageIdHash', description: 'Hashed message ID (for deduplication)' },
          { field: 'threadIdHash', description: 'Hashed thread ID (for grouping)' },
          { field: 'timestamp', description: 'When email was sent/received' },
          { field: 'toCount', description: 'Number of recipients (count only)' },
          { field: 'ccCount', description: 'Number of CC recipients (count only)' },
          { field: 'isExternal', description: 'Whether any recipient is outside domain' },
          { field: 'isAfterHours', description: 'Whether sent outside core hours' },
          { field: 'replyLatencySeconds', description: 'Time to reply (derived from thread)' },
        ],
        notStored: [
          'Email subject',
          'Email body',
          'Recipient email addresses',
          'Attachment content',
        ],
      },
      meet: {
        name: 'Google Meet',
        eventTypes: ['meet_started', 'meet_ended', 'meet_participant_joined'],
        metadataFields: [
          { field: 'meetingIdHash', description: 'Hashed meeting ID' },
          { field: 'startTime', description: 'Meeting start time' },
          { field: 'endTime', description: 'Meeting end time' },
          { field: 'durationMinutes', description: 'Meeting duration in minutes' },
          { field: 'participantCountPeak', description: 'Peak number of participants' },
          { field: 'isExternalParticipant', description: 'Whether external guests attended' },
          { field: 'isAdHoc', description: 'Whether meeting was ad-hoc vs scheduled' },
        ],
        notStored: [
          'Meeting title',
          'Meeting description',
          'Participant names',
          'Recording content',
        ],
      },
      notion: {
        name: 'Notion',
        eventTypes: [
          'page_created',
          'page_updated',
          'comment_added',
          'database_updated',
          'page_shared',
        ],
        metadataFields: [
          { field: 'pageIdHash', description: 'Hashed page ID' },
          { field: 'parentDbId', description: 'Parent database ID (if in DB)' },
          { field: 'collaboratorCount', description: 'Number of collaborators' },
          { field: 'editChurn', description: 'Edit frequency without closure' },
          { field: 'timestamp', description: 'When page was created/updated' },
        ],
        notStored: ['Page title', 'Page content', 'Comment text', 'Rich text content'],
      },
      hubspot: {
        name: 'HubSpot',
        eventTypes: [
          'deal_created',
          'deal_stage_changed',
          'deal_close_date_changed',
          'ticket_created',
        ],
        metadataFields: [
          { field: 'dealIdHash', description: 'Hashed deal ID' },
          { field: 'stage', description: 'Current deal stage' },
          { field: 'stagePrevious', description: 'Previous deal stage' },
          { field: 'stageChangeCount', description: 'Number of stage changes' },
          { field: 'closeDateCurrent', description: 'Current expected close date' },
          { field: 'closeDatePrevious', description: 'Previous expected close date' },
          { field: 'amount', description: 'Deal amount (optional, configurable)' },
        ],
        notStored: [
          'Deal name',
          'Contact names',
          'Company names',
          'Notes content',
          'Email content',
        ],
      },
      pipedrive: {
        name: 'Pipedrive',
        eventTypes: [
          'deal_created',
          'deal_stage_changed',
          'deal_close_date_changed',
          'activity_created',
        ],
        metadataFields: [
          { field: 'dealIdHash', description: 'Hashed deal ID' },
          { field: 'stage', description: 'Current deal stage' },
          { field: 'stagePrevious', description: 'Previous deal stage' },
          { field: 'stageChangeCount', description: 'Number of stage changes' },
          { field: 'activityType', description: 'Activity type (call/meeting/email)' },
        ],
        notStored: ['Deal title', 'Person names', 'Organization names', 'Notes content'],
      },
      basecamp: {
        name: 'Basecamp',
        eventTypes: [
          'post_created',
          'todo_created',
          'todo_completed',
          'checkin_response',
          'comment_added',
        ],
        metadataFields: [
          { field: 'postIdHash', description: 'Hashed post ID' },
          { field: 'todoIdHash', description: 'Hashed to-do ID' },
          { field: 'responseGapSeconds', description: 'Time to first response' },
          { field: 'timestamp', description: 'When event occurred' },
        ],
        notStored: [
          'Post title',
          'Post content',
          'To-do title',
          'Comment content',
          'Check-in answers',
        ],
      },
    };

    res.json({
      privacyStatement:
        'SignalTrue stores only metadata. We never store email bodies, document content, message text, or any sensitive content.',
      dictionary,
    });
  } catch (err) {
    console.error('Data dictionary error:', err);
    res.status(500).json({ message: 'Failed to fetch data dictionary' });
  }
});

/**
 * GET /api/integration-dashboard/signals
 * Returns Category-King signals with severity, confidence, and recommendations
 */
router.get('/signals', authenticateToken, async (req, res) => {
  try {
    const { orgId } = req.user;
    const { teamId, status = 'active', limit = 20 } = req.query;

    const query = { orgId, status };
    if (teamId) query.teamId = teamId;

    const signals = await CategoryKingSignal.find(query)
      .sort({ severity: -1, confidence: -1 })
      .limit(parseInt(limit))
      .lean();

    // Format signals for dashboard display
    const formattedSignals = signals.map((signal) => ({
      id: signal._id,
      type: signal.signalType,
      category: signal.signalCategory,
      title: signal.title,
      severity: signal.severity,
      severityLevel: signal.severityLevel,
      confidence: signal.confidence,
      explanation: signal.explanation,
      whatChanged: signal.whatChanged,
      drivers: signal.drivers,
      recommendedActions: signal.recommendedActions,
      watchlist: signal.watchlist,
      sources: signal.sources,
      status: signal.status,
      trendDays: signal.trendDays,
      isSustained: signal.isSustained,
      firstDetectedAt: signal.firstDetectedAt,
      researchBacking: signal.researchBacking,
    }));

    res.json({ signals: formattedSignals });
  } catch (err) {
    console.error('Signals fetch error:', err);
    res.status(500).json({ message: 'Failed to fetch signals' });
  }
});

/**
 * GET /api/integration-dashboard/metrics
 * Returns Category-King composite metrics (CVIR, RCI, WAP, PIS)
 */
router.get('/metrics', authenticateToken, async (req, res) => {
  try {
    const { orgId } = req.user;
    const { teamId, days = 7 } = req.query;

    const startDate = new Date();
    startDate.setDate(startDate.getDate() - parseInt(days));

    const query = { orgId, date: { $gte: startDate } };
    if (teamId) query.teamId = teamId;

    const metrics = await IntegrationMetricsDaily.find(query)
      .sort({ date: -1 })
      .limit(parseInt(days))
      .lean();

    // Calculate summary metrics
    const latestMetrics = metrics[0] || {};

    res.json({
      categoryKingMetrics: {
        cvir: {
          value: latestMetrics.cvir || 0,
          trend7d: latestMetrics.cvirTrend7d ?? null,
          description: 'Completion vs Interruption Ratio',
          interpretation: getCVIRInterpretation(latestMetrics.cvir, latestMetrics.cvirTrend7d),
        },
        rci: {
          value: latestMetrics.rci || 0,
          components: latestMetrics.rciComponents || {},
          description: 'Recovery Collapse Index',
          interpretation: getRCIInterpretation(latestMetrics.rci),
        },
        wap: {
          value: latestMetrics.wap || 0,
          components: latestMetrics.wapComponents || {},
          description: 'Work Aging Pressure',
          interpretation: getWAPInterpretation(latestMetrics.wap),
        },
        pis: {
          value: latestMetrics.pis || 0,
          components: latestMetrics.pisComponents || {},
          description: 'Pressure Injection Score',
          interpretation: getPISInterpretation(latestMetrics.pis),
        },
      },
      taskMetrics: {
        wipOpenTasks: latestMetrics.wipOpenTasks || 0,
        wipGrowth7d: latestMetrics.wipGrowth7d || 0,
        avgTaskAgeDays: latestMetrics.avgTaskAgeDays || 0,
        tasksCompleted7d: latestMetrics.tasksCompleted7d || 0,
        completionChange7d: latestMetrics.completionChange7d || 0,
        reopenRate7d: latestMetrics.reopenRate7d || 0,
        cycleTimeMedianDays: latestMetrics.cycleTimeMedianDays || 0,
      },
      communicationMetrics: {
        afterHoursSentRatio: latestMetrics.afterHoursSentRatio || 0,
        afterHoursDrift: latestMetrics.afterHoursDrift || 0,
        replyLatencyDrift: latestMetrics.replyLatencyDrift || 0,
        emailSent7d: latestMetrics.emailSent7d || 0,
      },
      meetingMetrics: {
        meetingDurationTotalHours7d: latestMetrics.meetingDurationTotalHours7d || 0,
        adHocMeetingRate7d: latestMetrics.adHocMeetingRate7d || 0,
        backToBackMeetingBlocks: latestMetrics.backToBackMeetingBlocks || 0,
        meetingFragmentationIndex: latestMetrics.meetingFragmentationIndex || 0,
      },
      crmMetrics: {
        escalationRate7d: latestMetrics.escalationRate7d || 0,
        closeDateSlipRate7d: latestMetrics.closeDateSlipRate7d || 0,
        handoffSpike48h: latestMetrics.handoffSpike48h || 0,
      },
      confidence: latestMetrics.confidence || 0,
      sources: latestMetrics.sources || [],
      date: latestMetrics.date,
    });
  } catch (err) {
    console.error('Metrics fetch error:', err);
    res.status(500).json({ message: 'Failed to fetch metrics' });
  }
});

/**
 * POST /api/integration-dashboard/signals/:id/acknowledge
 */
router.post('/signals/:id/acknowledge', authenticateToken, async (req, res) => {
  try {
    if (!req.user?.orgId) {
      return res.status(403).json({ message: 'Organization access required' });
    }
    const signal = await CategoryKingSignal.findOneAndUpdate(
      { _id: req.params.id, orgId: req.user.orgId },
      {
        status: 'acknowledged',
        acknowledgedAt: new Date(),
        acknowledgedBy: req.user.userId,
      },
      { returnDocument: 'after' }
    );

    if (!signal) {
      return res.status(404).json({ message: 'Signal not found' });
    }

    res.json({ signal });
  } catch (err) {
    console.error('Signal acknowledge error:', err);
    res.status(500).json({ message: 'Failed to acknowledge signal' });
  }
});

/**
 * POST /api/integration-dashboard/signals/:id/dismiss
 */
router.post('/signals/:id/dismiss', authenticateToken, async (req, res) => {
  try {
    if (!req.user?.orgId) {
      return res.status(403).json({ message: 'Organization access required' });
    }
    const { reason } = req.body;

    const signal = await CategoryKingSignal.findOneAndUpdate(
      { _id: req.params.id, orgId: req.user.orgId },
      {
        status: 'dismissed',
        dismissedAt: new Date(),
        dismissedBy: req.user.userId,
        dismissedReason: reason,
      },
      { returnDocument: 'after' }
    );

    if (!signal) {
      return res.status(404).json({ message: 'Signal not found' });
    }

    res.json({ signal });
  } catch (err) {
    console.error('Signal dismiss error:', err);
    res.status(500).json({ message: 'Failed to dismiss signal' });
  }
});

/**
 * GET /api/integration-dashboard/sync-history
 * Returns sync history for integrations
 */
router.get('/sync-history', authenticateToken, async (req, res) => {
  try {
    const { orgId } = req.user;
    const { type } = req.query;

    const query = { orgId };
    if (type) query.integrationType = type;

    const connections = await IntegrationConnection.find(query)
      .select('integrationType sync status statusMessage')
      .lean();

    res.json({ connections });
  } catch (err) {
    console.error('Sync history error:', err);
    res.status(500).json({ message: 'Failed to fetch sync history' });
  }
});

/**
 * POST /api/integration-dashboard/:type/sync
 * Trigger manual sync for an integration
 */
router.post('/:type/sync', authenticateToken, async (req, res) => {
  try {
    const { type } = req.params;
    const { orgId } = req.user;
    const supportedTypes = new Set([
      'jira',
      'asana',
      'gmail',
      'meet',
      'notion',
      'hubspot',
      'pipedrive',
      'slack',
      'microsoft-outlook',
      'microsoft-teams',
      'google-calendar',
      'google-chat',
    ]);

    if (!supportedTypes.has(type)) {
      return res.status(501).json({
        message: `Manual sync is not supported for ${type}.`,
        status: 'unavailable',
      });
    }

    const connection = await IntegrationConnection.findOne({
      orgId,
      integrationType: type,
      status: 'connected',
    });

    if (!connection) {
      return res.status(404).json({ message: 'Integration not connected' });
    }

    // Mark sync as in progress before handing off the potentially long-running job.
    connection.sync.lastSyncAt = new Date();
    connection.sync.lastSyncStatus = 'in_progress';
    await connection.save();

    res.status(202).json({
      message: 'Sync initiated',
      status: 'in_progress',
    });

    setImmediate(async () => {
      try {
        const result = await triggerManualSync(orgId, type);
        const success = Boolean(result?.success);
        await IntegrationConnection.updateOne(
          { _id: connection._id },
          {
            $set: {
              'sync.lastSyncStatus': success ? 'success' : 'failed',
              'sync.lastSuccessfulSyncAt': success
                ? new Date()
                : connection.sync.lastSuccessfulSyncAt,
              'sync.lastSyncMessage': success
                ? `${result.eventsProcessed || 0} events processed`
                : String(result?.error || 'Sync failed').slice(0, 500),
            },
          }
        );
      } catch (error) {
        console.error('Manual sync background error:', error);
        await IntegrationConnection.updateOne(
          { _id: connection._id },
          {
            $set: {
              'sync.lastSyncStatus': 'failed',
              'sync.lastSyncMessage': String(error.message).slice(0, 500),
            },
          }
        ).catch(() => {});
      }
    });
  } catch (err) {
    console.error('Manual sync error:', err);
    res.status(500).json({ message: 'Failed to initiate sync' });
  }
});

// ============================================================
// HELPER FUNCTIONS
// ============================================================

function isIntegrationAvailable(type) {
  if (type === 'basecamp') return false;
  const envVars = {
    'microsoft-outlook': 'MS_APP_CLIENT_ID',
    'microsoft-teams': 'MS_APP_CLIENT_ID',
    slack: 'SLACK_CLIENT_ID',
    'google-calendar': 'GOOGLE_CLIENT_ID',
    'google-chat': 'GOOGLE_CLIENT_ID',
    jira: 'JIRA_CLIENT_ID',
    asana: 'ASANA_CLIENT_ID',
    gmail: 'GOOGLE_CLIENT_ID',
    meet: 'GOOGLE_CLIENT_ID',
    notion: 'NOTION_CLIENT_ID',
    hubspot: 'HUBSPOT_CLIENT_ID',
    pipedrive: 'PIPEDRIVE_CLIENT_ID',
    basecamp: 'BASECAMP_CLIENT_ID',
  };

  return !!process.env[envVars[type]];
}

function getWhatWeMeasure(type) {
  const measures = {
    'microsoft-outlook': [
      'Scheduled meeting counts and duration',
      'Participant-hour load by eligible team',
      'Calendar gap and after-hours meeting patterns',
      'Coverage of mapped internal attendees',
    ],
    'microsoft-teams': [
      'Message volume and timing patterns',
      'After-hours collaboration metadata',
      'Team/channel activity changes',
      'Coverage of mapped internal participants',
    ],
    slack: [
      'Message volume and timing patterns',
      'After-hours collaboration metadata',
      'Channel activity changes',
      'Coverage of mapped internal participants',
    ],
    'google-calendar': [
      'Scheduled meeting counts and duration',
      'Participant-hour load by eligible team',
      'Calendar gap and after-hours meeting patterns',
      'Coverage of mapped internal attendees',
    ],
    'google-chat': [
      'Message volume and timing patterns',
      'After-hours collaboration metadata',
      'Space activity changes',
      'Coverage of mapped internal participants',
    ],
    jira: [
      'Task completion rates and cycle time',
      'Work-in-progress saturation',
      'Task aging and overdue patterns',
      'Reopen/rework frequency',
    ],
    asana: [
      'Task completion and aging',
      'Overdue task accumulation',
      'Assignment churn patterns',
      'Section/status flow efficiency',
    ],
    gmail: [
      'After-hours email patterns',
      'Response time trends',
      'Email volume changes',
      'Thread complexity indicators',
    ],
    meet: [
      'Meeting duration and frequency',
      'Ad-hoc vs scheduled meeting ratio',
      'Back-to-back meeting pressure',
      'Meeting fragmentation patterns',
    ],
    notion: [
      'Documentation edit frequency',
      'Page collaboration patterns',
      'Decision closure indicators',
      'Orphaned page detection',
    ],
    hubspot: [
      'Deal stage change velocity',
      'Close date slip patterns',
      'Ticket escalation rates',
      'Handoff to execution correlation',
    ],
    pipedrive: [
      'Deal progression patterns',
      'Stage change frequency',
      'Activity volume trends',
      'Pipeline pressure indicators',
    ],
    basecamp: [
      'Post engagement patterns',
      'To-do completion rates',
      'Response gap trends',
      'Check-in participation',
    ],
  };

  return measures[type] || [];
}

function calculateDataQualityScore(connections) {
  const connected = connections.filter((c) => c.status === 'connected');
  if (connected.length === 0) return 0;

  let score = 0;

  // Points for connected integrations
  score += connected.length * 10;

  // Points for successful syncs
  const successfulSyncs = connected.filter((c) => c.sync?.lastSyncStatus === 'success').length;
  score += successfulSyncs * 5;

  // Points for user coverage
  const avgCoverage =
    connected.reduce((acc, c) => {
      return acc + (c.coverage?.mappedUsers || 0) / Math.max(c.coverage?.totalUsers || 1, 1);
    }, 0) / connected.length;
  score += avgCoverage * 20;

  return Math.min(Math.round(score), 100);
}

function getCVIRInterpretation(value, trend) {
  if (!value) return 'Insufficient data';

  if (value < 0.5) {
    return 'Low completion ratio - work is accumulating faster than completing';
  } else if (value < 1.0) {
    return 'Moderate completion ratio - interruptions may be impacting delivery';
  } else {
    return 'Healthy completion ratio - work is completing at a sustainable pace';
  }
}

function getRCIInterpretation(value) {
  if (!value) return 'Insufficient data';

  if (value >= 70) {
    return 'Critical: Recovery time is severely compromised. Risk of burnout is elevated.';
  } else if (value >= 50) {
    return 'Elevated: Recovery gaps are narrowing. Monitor for sustained patterns.';
  } else if (value >= 30) {
    return 'Moderate: Some recovery pressure detected but within manageable range.';
  } else {
    return 'Healthy: Adequate recovery time between high-demand periods.';
  }
}

function getWAPInterpretation(value) {
  if (!value) return 'Insufficient data';

  if (value >= 70) {
    return 'Critical: Work backlog is aging rapidly. Chronic pressure is building.';
  } else if (value >= 50) {
    return 'Elevated: Task aging is accelerating. May indicate capacity constraints.';
  } else if (value >= 30) {
    return 'Moderate: Some work aging detected but manageable.';
  } else {
    return 'Healthy: Work is flowing through at sustainable pace.';
  }
}

function getPISInterpretation(value) {
  if (!value) return 'Insufficient data';

  if (value >= 70) {
    return 'Critical: External pressure is cascading into execution overload.';
  } else if (value >= 50) {
    return 'Elevated: Customer/sales pressure is increasing demand on delivery teams.';
  } else if (value >= 30) {
    return 'Moderate: Some external pressure detected but not yet cascading.';
  } else {
    return 'Healthy: External demands are being absorbed without overload.';
  }
}

export default router;
