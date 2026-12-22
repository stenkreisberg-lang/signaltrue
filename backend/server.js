import { MIN_CONTRIBUTORS } from './utils/reportingMinimum.js';
import { retireScoreRoutes } from './middleware/retireScoreRoutes.js';
import workDesignRoutes from './routes/workDesign.js';
import { runWeekly } from './services/v5/weekly.js';
// Force redeploy
import 'dotenv/config';
import { createLegacyGateway, restoreClientAddress } from './legacyGateway.js';
import cron from 'node-cron';
import cors from 'cors';
import compression from 'compression';
import mongoose from 'mongoose';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import dotenv from 'dotenv';
import { assertEncryptionConfigured } from './utils/crypto.js';
// mongodb-memory-server is now loaded dynamically only when USE_IN_MEMORY_DB=1

// --- ESM-friendly __dirname and __filename ---
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// --- Load Environment Variables (backup — primary load is via import 'dotenv/config' at top) ---
dotenv.config({ path: path.resolve(__dirname, '.env') });

// --- Global Error Handlers (must be set up early) ---
process.on('uncaughtException', (error) => {
  console.error('❌ Uncaught Exception:', error);
  // Give time for logs to flush before exiting
  setTimeout(() => process.exit(1), 1000);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
});

// --- Environment Variable Validation ---
const REQUIRED_ENV_VARS = ['JWT_SECRET'];
if (process.env.NODE_ENV === 'production') {
  REQUIRED_ENV_VARS.push('TOKEN_ENCRYPTION_KEY', 'INTERNAL_SERVICE_TOKEN');
}
if (process.env.USE_IN_MEMORY_DB !== '1') {
  REQUIRED_ENV_VARS.push('MONGO_URI');
}

const missingRequired = REQUIRED_ENV_VARS.filter((key) => !process.env[key]);
if (missingRequired.length > 0) {
  console.error(
    '❌ Missing REQUIRED environment variables, server cannot start:',
    missingRequired.join(', ')
  );
  process.exit(1);
}
assertEncryptionConfigured();

const OPTIONAL_ENV_VARS = [
  'SMTP_HOST',
  'SMTP_USER',
  'SMTP_PASS',
  'SLACK_BOT_TOKEN',
  'GOOGLE_SERVICE_ACCOUNT',
  'STRIPE_SECRET_KEY',
  'FRONTEND_URL',
];
const missingOptional = OPTIONAL_ENV_VARS.filter((key) => !process.env[key]);
if (missingOptional.length > 0) {
  console.warn(
    '⚠️ Missing OPTIONAL environment variables, some features may be disabled:',
    missingOptional.join(', ')
  );
}

// --- Route Imports ---
import consentAuditRoutes from './routes/consentAudit.js';
import driftEventsRoutes from './routes/driftEvents.js';
import benchmarksRoutes from './routes/benchmarks.js';
import narrativeRoutes from './routes/narrativeRoutes.js';
import focusRoutes from './routes/focusRoutes.js';
import forecastRoutes from './routes/forecastRoutes.js';
import leaderRoutes from './routes/leaderRoutes.js';
import outcomesRoutes from './routes/outcomesRoutes.js';
import resilienceRoutes from './routes/resilienceRoutes.js';
import integrationsRoutes from './routes/integrations.js';
import {billingCheck} from './services/stripeBilling.js';
import billingRoutes from './routes/billing.js';
import stripeWebhookRoutes from './routes/stripe-webhook.js';
import emailWebhookRoutes from './routes/emailWebhook.js';
import calendlyWebhookRoutes from './routes/calendlyWebhook.js';
import briefResponseRoutes from './routes/briefResponse.js';
import adminRoutes from './routes/adminRoutes.js';
import exportRoutes from './routes/exportRoutes.js';
import adminExportRoutes from './routes/adminExport.js';
import adminCleanupRoutes from './routes/adminCleanup.js';
import programRoutes from './routes/programRoutes.js';
import timelineRoutes from './routes/timelineRoutes.js';
import onboardingRoutes from './routes/onboarding.js';
import oauthRoutes from './routes/oauth.js';
import invitesRoutes from './routes/invites.js';
import playbookRoutes from './routes/playbook.js';
import oneOnOneRoutes from './routes/oneOnOne.js';
import weeklyBriefRoutes from './routes/weeklyBrief.js';
import workNetworkRoutes from './routes/workNetwork.js';
import weekContextRoutes from './routes/weekContextRoutes.js';
import authRoutes from './routes/auth.js';
import teamMembersRoutes from './routes/teamMembers.js';
import organizationRoutes from './routes/organizations.js';
import projectRoutes from './routes/projects.js';
import analyticsRoutes from './routes/analytics.js';
import teamRoutes from './routes/teamRoutes.js';
import teamManagementRoutes from './routes/teams.js';
import employeeSyncRoutes from './routes/employeeSync.js';
import teamEnrichmentRoutes from './routes/teamEnrichment.js';
import slackRoutes from './routes/slackRoutes.js';
import googleChatRoutes from './routes/googleChatRoutes.js';
import historyRoutes from './routes/historyRoutes.js';
import calibrationRoutes from './routes/calibration.js';
import signalsRoutes from './routes/signals.js';
import actionsRoutes from './routes/actions.js';
import dcrRoutes from './routes/dcr.js';
import firstSignalRoutes from './routes/firstSignal.js';
import interventionsRoutes from './routes/interventions.js';
import privacyRoutes from './routes/privacy.js';
import comparisonsRoutes from './routes/comparisons.js';
import bdiRoutes from './routes/bdiRoutes.js';
import insightsRoutes from './routes/insights.js';
import loopClosingRoutes from './routes/loopClosingRoutes.js';
import learningRoutes from './routes/learning.js';
import behavioralIntelligenceRoutes from './routes/behavioralIntelligence.js';
import reportsRoutes from './routes/reports.js';
import subscriptionRoutes from './routes/subscriptions.js';
import fitQuestionnaireRoutes from './routes/fitQuestionnaire.js';
import chatRoutes from './routes/chat.js';
import assessmentRoutes from './routes/assessment.js';
import trialRoutes from './routes/trial.js';
import superadminRoutes from './routes/superadmin.js';
import passwordResetRoutes from './routes/passwordReset.js';
import calendarRoutes from './routes/calendarRoutes.js';
import costOfDriftRoutes from './routes/costOfDrift.js';
import blogRoutes from './routes/blog.js';
import managerCoachingRoutes from './routes/managerCoaching.js';
import managerIntelligenceRoutes from './routes/managerIntelligence.js';
import organisationStructureRoutes from './routes/organisationStructure.js';
import driftDiagnosticRoutes from './routes/drift.js';
import teamStateRoutes from './routes/teamStateRoutes.js';
import reminderCronRoutes from './routes/reminderCron.js';
import leadsRoutes from './routes/leads.js';
import engagementStrainRoutes from './routes/engagementStrainRoutes.js';
import managerOverloadRoutes from './routes/managerOverloadRoutes.js';
import validationProgramRoutes from './routes/validationProgram.js';

// --- Category-King Integration Routes ---
import categoryKingIntegrationsRoutes from './routes/categoryKingIntegrations.js';
import integrationDashboardRoutes from './routes/integrationDashboard.js';
import aiCopilotRoutes from './routes/aiCopilot.js';
import integrationDebugRoutes from './routes/integrationDebug.js';

// --- Privacy, DSAR & Internal Scoring Routes ---
import privacyDSARRoutes from './routes/privacyDSARRoutes.js';
import internalScoringRoutes from './routes/internalScoringRoutes.js';

// --- New Feature Routes (OAR, ROI, Goals, Notifications, Journey) ---
import oarRoutes from './routes/oarRoutes.js';
import roiRoutes from './routes/roiRoutes.js';
import goalRoutes from './routes/goalRoutes.js';
import bellNotificationRoutes from './routes/bellNotificationRoutes.js';
import journeyRoutes from './routes/journeyRoutes.js';
// Control-verification module (Developer Implementation Specification v3.0)
import controlReviewRoutes from './routes/controlReviews.js';
import workPatternRoutes from './routes/workPatterns.js';
import hsDashboardRoutes from './routes/hsDashboard.js';

// --- Middleware Imports ---
import { authenticateToken } from './middleware/auth.js';
import auditConsent from './middleware/consentAudit.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import requestContext from './middleware/requestContext.js';
import {
  applySecurityMiddleware,
  authLimiter,
  intelligenceLimiter,
  adminLimiter,
  apiLimiter,
  internalServiceLimiter,
} from './middleware/security.js';

// --- Service Imports ---
import { refreshAllTeamsFromSlack } from './services/slackService.js';
import { refreshAllTeamsCalendars } from './services/calendarService.js';
import { seedMasterAdmin } from './scripts/seed.js';
import { scheduleWeeklyJob } from './services/weeklySchedulerService.js';
import { scheduleIntegrationJobs } from './services/integrationSyncScheduler.js';
import { pullAllConnectedOrgs } from './services/integrationPullService.js';
import { syncCalendlyCommercialBookings } from './services/calendlyCommercialSyncService.js';
import { purgeAllOrgs } from './services/retentionPurgeService.js';
import { runOrgScoring } from './services/scoringEngineService.js';
import Team from './models/team.js';
import Organization from './models/organizationModel.js';
import { logTehnopolProductionDiagnostic } from './services/tehnopolProductionDiagnostic.js';
import { prepareTehnopolManagerScopes } from './services/tehnopolManagerPreparationService.js';
import { repairTehnopolCanonicalOrganization, TEHNOPOL_CANONICAL_ORG_ID } from './services/tehnopolCanonicalRepair.js';
import { generateWeeklyBrief } from './services/weeklyBriefService.js';
import { runTehnopolMeasurementRecovery } from './services/tehnopolMeasurementRecovery.js';
import { reconcileTehnopolTeamsSenderIdentities } from './services/tehnopolSenderIdentityReconciliation.js';
import { computeDailyMetrics } from './services/integrationMetricsService.js';
import { repairTehnopolNovemberSnapshot, reconcileTehnopolWeeklyTransitions } from './services/tehnopolSnapshotParityRepair.js';
import { refreshTeamSizes } from './services/employeeSyncService.js';
import { backfillTehnopolTeamHistory } from './services/tehnopolTeamHistoryBackfill.js';
import { rebuildSevenDayReportHistory } from './services/historicalMetricRebuildService.js';

import {eligibleIds} from './services/organisationAccess.js';
const app = express();
const PORT = process.env.PORT || 8081;

async function main() {
  try {
    if (process.env.SIGNALTRUE_LEGACY_GATEWAY === '1') {
      createLegacyGateway().listen(PORT, '0.0.0.0');
      return;
    }
    if (process.env.SIGNALTRUE_DEPLOYMENT === 'active') {
      const dbUrl = new URL(process.env.MONGO_URI);
      if (!process.env.SIGNALTRUE_EXPECTED_DB_HOST ||
          dbUrl.hostname !== process.env.SIGNALTRUE_EXPECTED_DB_HOST ||
          dbUrl.pathname !== '/signaltrue') {
        throw new Error('Unexpected database destination. Refusing to start.');
      }
    }
    // --- Database Connection ---
    if (process.env.NODE_ENV !== 'test') {
      if (process.env.USE_IN_MEMORY_DB === '1') {
        console.log('Attempting to start in-memory MongoDB...');
        // Dynamic import - only loads the package when actually needed
        const { MongoMemoryServer } = await import('mongodb-memory-server');
        const mem = await MongoMemoryServer.create();
        const uri = mem.getUri();
        await mongoose.connect(uri);
        console.log('✅ In-memory MongoDB started and connected.');
        mongoose.connection.on('error', (err) => {
          console.error('Mongoose connection error:', err);
        });
      } else if (process.env.MONGO_URI) {
        console.log('Attempting to connect to MongoDB Atlas...');
        await mongoose.connect(process.env.MONGO_URI);
        console.log('✅ MongoDB connected');
        void billingCheck().then(summary=>console.info('[BillingReadiness]',JSON.stringify(summary)))
          .catch(()=>console.warn('[BillingReadiness] unavailable'));
        // Historical repairs are explicit operator tasks. A normal release must not
        // change report history, reopen onboarding or rescan a customer's directory.
        if(process.env.RUN_APPROVED_HISTORICAL_REPAIR === 'true') {
          await repairTehnopolCanonicalOrganization();
          // Recompute existing team eligibility. Teams of two may have been
          // marked ineligible by the previous reporting minimum.
          await refreshTeamSizes(TEHNOPOL_CANONICAL_ORG_ID, MIN_CONTRIBUTORS);
          // HR-approved manager scopes are prepared as pending only.
          // No invitations, access grants, exports or customer emails.
          try {
            const managerPreparation = await prepareTehnopolManagerScopes();
            console.log('[TehnopolManagerPreparation]', JSON.stringify(managerPreparation));
          } catch (error) {
            // Do not take down customer reporting because invitation preparation failed.
            // A failed preparation never grants manager access.
            console.error('[TehnopolManagerPreparation] Failed:', error.message);
          }
          await logTehnopolProductionDiagnostic();
          // The one-time canonical data repair/backfill was completed on 2026-10-06.
          // On startup, refresh only the saved HR dashboard brief from the canonical data.
          // Do not re-run a multi-day backfill on every deploy.
          setTimeout(() => {
            void generateWeeklyBrief(TEHNOPOL_CANONICAL_ORG_ID)
              .then(() => logTehnopolProductionDiagnostic())
              .catch((err) =>
                console.error('[TehnopolRepair] canonical brief refresh failed:', err?.message || err)
              );
          }, 15_000);
          // Recover the newly granted Teams chat baseline and re-evaluate
          // local-time measurements exactly once, guarded by an atomic DB lease.
          // This updates saved metrics/report snapshots only, never sends emails.
          setTimeout(() => {
            void runTehnopolMeasurementRecovery()
              .then(async () => {
                // Recheck the dated calendar discrepancies identified against stored events.
                await repairTehnopolNovemberSnapshot();
                await reconcileTehnopolWeeklyTransitions();
                await logTehnopolProductionDiagnostic();
              })
              .catch(() => {
                console.error('[TehnopolRecovery] Unexpected recovery or parity job error');
              });
          }, 35_000);
          // Classify currently unmatched Teams senders using Graph directory
          // metadata, without guessing identities or reading message bodies.
          // The job is idempotent and never grants access or sends emails.
          setTimeout(() => {
            void reconcileTehnopolTeamsSenderIdentities()
              .then(async (result) => {
                if (result.matchedInternalEvents > 0) {
                  // Exact provider-verified mappings changed team attribution.
                  // Refresh the seven closed UTC days and saved HR brief.
                  const today = new Date();
                  today.setUTCHours(0, 0, 0, 0);
                  for (let offset = 7; offset >= 1; offset--) {
                    const day = new Date(today.getTime() - offset * 86400000);
                    await computeDailyMetrics(TEHNOPOL_CANONICAL_ORG_ID, day);
                  }
                  await generateWeeklyBrief(TEHNOPOL_CANONICAL_ORG_ID);
                }
                // Source-backed historical team metrics, never demo values.
                const history = await backfillTehnopolTeamHistory();
                console.info('[TehnopolTeamHistoryStatus]', JSON.stringify(history));
                await logTehnopolProductionDiagnostic();
              })
              .catch((err) => console.error(
                '[TehnopolSenderReconciliation] Unexpected failure:', err.message));
          }, 240_000);
          // One-off historical calculation correction after the rolling 7-day fix.
          // Resumable in MongoDB, does not send emails or expose client measurements.
          setTimeout(() => {
            void rebuildSevenDayReportHistory().catch((err) =>
              console.error('[HistoryRebuild] Unhandled error:', err.message)
            );
          }, 150_000);
        }
        mongoose.connection.on('error', (err) => {
          console.error('Mongoose connection error:', err);
        });
      } else {
        console.error(
          "❌ No MONGO_URI provided and USE_IN_MEMORY_DB is not '1'. Database connection failed."
        );
        process.exit(1);
      }
    }

    // --- Seed Database (for development) ---
    if (process.env.NODE_ENV !== 'production') {
      await seedMasterAdmin();
    }

    // --- Express Middleware ---
    const whitelist = new Set(
      [
        'https://signaltrue.ai',
        'https://www.signaltrue.ai',
        process.env.FRONTEND_URL,
        ...(process.env.CORS_ALLOWED_ORIGINS || '').split(','),
      ]
        .map((value) => value?.trim())
        .filter(Boolean)
    );
    const corsOptions = {
      origin: function (origin, callback) {
        if (process.env.NODE_ENV !== 'production' || !origin || whitelist.has(origin)) {
          callback(null, true);
        } else {
          const denied = new Error('Request origin not authorised');
          denied.statusCode = 403;
          callback(denied);
        }
      },
    };
    app.use(cors(corsOptions));
    app.set('trust proxy', 1);
    app.use(restoreClientAddress);
    app.use(requestContext);

    // --- Response Compression (gzip) ---
    app.use(
      compression({
        filter: (req, res) => {
          if (req.headers['x-no-compression']) return false;
          return compression.filter(req, res);
        },
        level: 6, // Balance between speed and compression ratio
      })
    );

    // --- Security Middleware ---
    // Apply core security (headers, sanitization, monitoring)
    applySecurityMiddleware(app);

    // Apply rate limiting to auth endpoints
    app.use('/api/auth/login', authLimiter);
    app.use('/api/auth/register', authLimiter);

    // Apply rate limiting to intelligence endpoints
    app.use('/api/intelligence', intelligenceLimiter);

    // Apply rate limiting to admin endpoints
    app.use('/api/admin', adminLimiter);

    // Apply general rate limiting to all API routes
    app.use('/api/', apiLimiter);

    app.use('/api/stripe/webhook', express.raw({ type: 'application/json' }), stripeWebhookRoutes);
    // Signature verification needs the exact bytes, so this is mounted raw
    // before the JSON parser too.
    app.use('/api/webhooks/email', express.raw({ type: 'application/json' }), emailWebhookRoutes);
    app.use(
      '/api/webhooks/calendly',
      express.raw({ type: 'application/json' }),
      calendlyWebhookRoutes
    );
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));

    // --- Static Assets ---
    const uploadsDir = path.join(__dirname, 'uploads');
    await fs.mkdir(uploadsDir, { recursive: true });
    app.use('/uploads', express.static(uploadsDir));

    // --- API Routes ---
    app.get('/', (req, res) => res.send('SignalTrue backend is running 🚀'));

    app.get('/api/health/live', (req, res) => {
      res.json({ status: 'alive', timestamp: new Date().toISOString(), uptime: process.uptime() });
    });

    app.get('/api/health/ready', async (req, res) => {
      try {
        if (mongoose.connection.readyState !== 1) {
          return res.status(503).json({ status: 'not-ready', database: 'disconnected' });
        }
        await mongoose.connection.db.admin().ping();
        return res.json({
          status: 'ready',
          database: 'connected',
          version: process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || null,
          automaticWorkPatternInsights: {
            enabled: process.env.AUTOMATED_WORK_PATTERN_INSIGHTS_ENABLED === 'true',
            pilotOrganization: process.env.AUTOMATED_WORK_PATTERN_INSIGHTS_ORG_SLUG || null,
          },
        });
      } catch {
        return res.status(503).json({ status: 'not-ready', database: 'unavailable' });
      }
    });

    // Backward-compatible health summary for monitoring and diagnostics.
    app.get('/api/health', async (req, res) => {
      try {
        const dbState = mongoose.connection.readyState;
        const dbStatus =
          dbState === 1 ? 'connected' : dbState === 2 ? 'connecting' : 'disconnected';

        res.json({
          status: dbState === 1 ? 'healthy' : 'degraded',
          timestamp: new Date().toISOString(),
          uptime: process.uptime(),
          version: process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || null,
          database: dbStatus,
          memory: {
            used: Math.round(process.memoryUsage().heapUsed / 1024 / 1024) + 'MB',
            total: Math.round(process.memoryUsage().heapTotal / 1024 / 1024) + 'MB',
          },
        });
      } catch (error) {
        res.status(503).json({ status: 'unhealthy', error: error.message });
      }
    });

    retireScoreRoutes(app, authenticateToken);
    app.use('/api/admin-export', adminExportRoutes);
    app.use('/api/benchmarks', benchmarksRoutes);
    app.use('/api/oneonone', authenticateToken, oneOnOneRoutes);
    app.use('/api/playbook', playbookRoutes);
    app.use('/api/work-design',authenticateToken,workDesignRoutes);
    app.use('/api/weekly-brief', authenticateToken, weeklyBriefRoutes);
    app.use('/api/week-context', weekContextRoutes);
    app.use('/api', oauthRoutes);
    app.use('/api/invites', invitesRoutes);
    app.use('/api/auth', authRoutes);
    app.use('/api/team-members', teamMembersRoutes);
    app.use('/api/organizations', organizationRoutes);
    app.use('/api/projects', authenticateToken, projectRoutes);
    app.use('/api/analytics', analyticsRoutes);
    app.use('/api/teams', authenticateToken, teamRoutes);
    app.use('/api/team-management', teamManagementRoutes);
    app.use('/api/employee-sync', employeeSyncRoutes);
    app.use('/api/team-enrichment', teamEnrichmentRoutes);
    app.use('/api/slack', authenticateToken, slackRoutes);
    app.use('/api/google-chat', authenticateToken, googleChatRoutes);
    app.use('/api/history', authenticateToken, historyRoutes);
    app.use('/api/calibration', calibrationRoutes);
    app.use('/api/signals', signalsRoutes);
    app.use('/api/actions', actionsRoutes);
    app.use('/api/dcr', dcrRoutes);
    app.use('/api/first-signal', firstSignalRoutes);
    app.use('/api/interventions', interventionsRoutes);
    app.use('/api/privacy', privacyRoutes);
    app.use('/api/comparisons', comparisonsRoutes);
    app.use('/api', bdiRoutes);
    app.use('/api/narrative', narrativeRoutes);
    app.use('/api/focus', focusRoutes);
    app.use('/api/forecast', forecastRoutes);
    app.use('/api/leader', leaderRoutes);
    app.use('/api/outcomes', outcomesRoutes);
    app.use('/api/resilience', resilienceRoutes);
    app.use('/api', integrationsRoutes);
    app.use('/api', billingRoutes);
    app.use('/api', adminRoutes);
    app.use('/api', exportRoutes);
    app.use('/api', adminCleanupRoutes);
    app.use('/api', programRoutes);
    app.use('/api', timelineRoutes);
    app.use('/api', onboardingRoutes);
    app.use('/api/drift-events', driftEventsRoutes);
    app.use('/api/consent-audit', authenticateToken, auditConsent, consentAuditRoutes);
    app.use('/api/insights', insightsRoutes);
    app.use('/api/loop-closing', loopClosingRoutes);
    app.use('/api/learning', learningRoutes);
    app.use('/api/intelligence', behavioralIntelligenceRoutes);
    app.use('/api/reports', reportsRoutes);
    app.use('/api/subscriptions', subscriptionRoutes);
    app.use('/api/fit-questionnaire', fitQuestionnaireRoutes);
    app.use('/api/team-state', teamStateRoutes);
    app.use('/api/reminders', reminderCronRoutes);
    app.use('/api/brief-response', briefResponseRoutes);

    // --- AI Chat Assistant (public, no auth required) ---
    app.use('/api/chat', chatRoutes);

    // --- Assessment & Cost Calculator (public, no auth required) ---
    app.use('/api/assessment', assessmentRoutes);

    // --- Drift Diagnostic Routes (public, no auth required) ---
    app.use('/api/drift', driftDiagnosticRoutes);

    // --- Trial Management (mixed auth - some public, some protected) ---
    app.use('/api/trial', trialRoutes);

    // --- Superadmin Routes (master_admin only) ---
    app.use('/api/superadmin', superadminRoutes);

    // --- Integration Debug Routes (superadmin only) ---
    app.use('/api/debug', integrationDebugRoutes);

    // --- Password Reset Routes (public, no auth required) ---
    app.use('/api/auth', passwordResetRoutes);

    // --- Calendar Routes ---
    app.use('/api', calendarRoutes);

    // --- Cost of Drift Routes (Executive ROI view) ---
    app.use('/api/cost-of-drift', costOfDriftRoutes);

    // --- Blog Routes (public read, API key for write) ---
    app.use('/api/blog', blogRoutes);

    // --- Leads Routes (public, no auth required - landing page forms) ---
    app.use('/api/leads', leadsRoutes);

    // --- Manager Coaching Routes ---
    app.use('/api/manager-coaching', managerCoachingRoutes);
    app.use('/api/manager-intelligence', managerIntelligenceRoutes);
    app.use('/api/organisation-structure', organisationStructureRoutes);

    // --- Category-King Integration Routes ---
    app.use('/api/integrations-v2', categoryKingIntegrationsRoutes);
    app.use('/api/integration-dashboard', integrationDashboardRoutes);
    app.use('/api/ai', aiCopilotRoutes);

    // --- Privacy DSAR Routes ---
    app.use('/api/privacy', privacyDSARRoutes);

    // --- Internal Scoring Routes (service-token protected) ---
    app.use('/internal/scoring', internalServiceLimiter, internalScoringRoutes);

    // --- New Feature Routes (OAR, ROI, Goals, Notifications, Journey) ---
    app.use('/api/oar', oarRoutes);
    app.use('/api/roi', roiRoutes);
    app.use('/api/goals', goalRoutes);
    app.use('/api/notifications', bellNotificationRoutes);
    app.use('/api/journey', journeyRoutes);

    // --- Engagement Strain Risk Routes ---
    app.use('/api/engagement-strain', engagementStrainRoutes);
    app.use('/api/manager-overload', managerOverloadRoutes);
    app.use('/api/work-network', workNetworkRoutes);
    app.use('/api/validation-program', validationProgramRoutes);

    // --- Control Verification (H&S / psychosocial risk) ---
    // Verifies whether a control changed how work happens, whether the change
    // lasted, and whether demand migrated elsewhere. Spec v3.0 §5–§21.
    app.use('/api/control-review', controlReviewRoutes);
    app.use('/api/work-patterns', workPatternRoutes);
    app.use('/api/hs', hsDashboardRoutes);

    // --- 404 Handler - Must come after all route definitions ---
    app.use(notFoundHandler);

    // --- Global Error Handler - Must be last middleware ---
    app.use(errorHandler);

    // --- Cron Jobs ---
    if (process.env.NODE_ENV !== 'test') {
      if (process.env.SLACK_BOT_TOKEN) {
        cron.schedule('0 2 * * *', async () => {
          console.log('⏰ Running scheduled Slack data refresh...');
          try {
            await refreshAllTeamsFromSlack();
          } catch (err) {
            console.error('❌ Scheduled Slack refresh failed:', err.message);
          }
        });
        console.log('⏰ Cron job scheduled: Slack refresh daily at 2 AM');
      }

      // Calendar data sync - daily at 2:30 AM
      cron.schedule('30 2 * * *', async () => {
        console.log('⏰ Running scheduled Calendar data refresh...');
        try {
          await refreshAllTeamsCalendars();
          console.log('✅ Calendar refresh completed');
        } catch (err) {
          console.error('❌ Scheduled Calendar refresh failed:', err.message);
        }
      });
      console.log('⏰ Cron job scheduled: Calendar refresh daily at 2:30 AM');

      // Microsoft/Google integration sync - every 15 minutes from 6am-10pm
      cron.schedule('*/15 6-22 * * *', async () => {
        console.log('⏰ Running scheduled integration data pull (Google/Microsoft)...');
        try {
          await pullAllConnectedOrgs();
          console.log('✅ Integration data pull completed');
        } catch (err) {
          console.error('❌ Integration data pull failed:', err.message);
        }
      });
      console.log('⏰ Cron job scheduled: Integration data pull every 15 minutes (6am-10pm)');

      cron.schedule('10 * * * *', async () => {
        try {
          const { runIntegrationHealthMonitor } =
            await import('./services/integrationHealthMonitorService.js');
          const result = await runIntegrationHealthMonitor();
          if (result.notificationsCreated) console.log('Integration health alerts:', result);
        } catch (err) {
          console.error('Integration health monitor failed:', err.message);
        }
      });
      console.log('⏰ Cron job scheduled: integration health monitor hourly');

      // Approved privacy jobs are durable. Recover those interrupted by a restart.
      const recoverDSAR = async () => {
        try {
          const { recoverStaleDSARRequests } = await import('./routes/privacyDSARRoutes.js');
          const result = await recoverStaleDSARRequests();
          if (result.recovered) console.log('DSAR work recovered:', result.recovered);
        } catch (error) {
          console.error('DSAR recovery failed:', error.message);
        }
      };
      cron.schedule('32 * * * *', runWeekly);
      cron.schedule('20,50 * * * *', recoverDSAR);
      void recoverDSAR();

      // Alert on uncertain report sends. No automatic replay of a potentially delivered email.
      cron.schedule('12 * * * *', async () => {
        try {
          const { runReportDeliveryHealthMonitor } =
            await import('./services/reportDeliveryHealthService.js');
          const result = await runReportDeliveryHealthMonitor();
          if (result.notificationsCreated) {
            console.log('Report delivery alerts:', result.notificationsCreated);
          }
        } catch (error) {
          console.error('Report delivery monitor failed:', error.message);
        }
      });

      if (process.env.CALENDLY_ACCESS_TOKEN) {
        const runCalendlyCommercialSync = async () => {
          try {
            const result = await syncCalendlyCommercialBookings();
            console.log(
              `✅ Calendly commercial sync: ${result.eventsSeen} events, ${result.inviteesSeen} invitees, ${result.accepted} new conversion events`
            );
          } catch (err) {
            console.error('❌ Calendly commercial sync failed:', err.message);
          }
        };

        cron.schedule('17 * * * *', runCalendlyCommercialSync);
        void runCalendlyCommercialSync();
        console.log('⏰ Cron job scheduled: Calendly commercial conversion sync hourly');
      }

      cron.schedule('15 6 * * *', async () => {
        try {
          const { runDueManagerReviews } = await import('./services/managerActionReviewService.js');
          await runDueManagerReviews();
        } catch (err) {
          console.error('[ManagerIntelligence] Action review failed:', err.message);
        }
      });

      // Work Network action outcomes - daily after the first integration sync
      cron.schedule('20 6 * * *', async () => {
        console.log('⏰ Rechecking due Work Network actions...');
        try {
          const { recheckDueWorkNetworkInterventions } =
            await import('./services/workNetworkActionService.js');
          const result = await recheckDueWorkNetworkInterventions();
          console.log(
            `✅ Work Network rechecks: ${result.computed} measured, ${result.suppressed} privacy-suppressed, ${result.waiting} waiting, ${result.failed} failed`
          );
        } catch (err) {
          console.error('❌ Work Network recheck failed:', err.message);
        }
      });
      console.log('⏰ Cron job scheduled: Work Network rechecks daily at 6:20 AM');

      cron.schedule('35 6 * * *', async () => {
        console.log('⏰ Sending due action-review reminders...');
        try {
          const { sendDueInterventionReminders } =
            await import('./services/interventionReminderService.js');
          const result = await sendDueInterventionReminders();
          console.log(`✅ Action-review reminders: ${result.sent} sent, ${result.failed} failed`);
        } catch (err) {
          console.error('❌ Action-review reminder run failed:', err.message);
        }
      });
      console.log('⏰ Cron job scheduled: Action-review reminders daily at 6:35 AM');

      // Start weekly diagnosis scheduler (runs every Monday at 1 AM)
      scheduleWeeklyJob();

      // Start Category-King integration sync scheduler
      scheduleIntegrationJobs();

      // ── WEEKLY REPORTS + EMAILS: Self-healing scheduler ──
      // Replaces the old fragile cron jobs with a persistent, watchdog-backed system.
      // See backend/services/weeklyEmailScheduler.js for full documentation.
      const { initWeeklyEmailScheduler } = await import('./services/weeklyEmailScheduler.js');
      initWeeklyEmailScheduler();
      // Monday local time: 09:00 for rolling reports, 08:30 for legacy digests. The
      // delivery service enforces appointment, opt-in, coverage, privacy and
      // idempotency; it remains disabled until explicitly feature-flagged.
      cron.schedule('* * * * *', async () => {
        if (process.env.MANAGER_INTELLIGENCE_EMAIL_ENABLED !== 'true') return;
        try {
          const { runScheduledManagerDigests } = await import('./services/managerWeeklyDeliveryService.js');
          await runScheduledManagerDigests();
        } catch (err) {
          console.error('[ManagerIntelligence] Scheduled digest check failed:', err.message);
        }
      });


      // Monthly reports generation + email - 1st of month at 4:00 AM
      cron.schedule('0 4 1 * *', async () => {
        console.log('⏰ Generating monthly reports for all organizations...');
        try {
          const { generateMonthlyReportForOrg, sendMonthlyReportEmail } =
            await import('./services/monthlyReportService.js');
          const Organization = (await import('./models/organizationModel.js')).default;
          const orgs = await Organization.find({_id:{$in:await eligibleIds()}});

          for (const org of orgs) {
            try {
              const report = await generateMonthlyReportForOrg(org._id);
              if (report) {
                console.log(
                  `  Monthly ${report.reportMode} report generated for ${org.name}`
                );
                await sendMonthlyReportEmail(org._id, report);
              }
            } catch (err) {
              console.error(`  ❌ Failed for ${org.name}:`, err.message);
            }
          }
          console.log('✅ Monthly reports generation + email completed');

          // The sponsor-facing summary is built from the monthly report, so it
          // is produced here rather than waiting for someone to request it.
          const { generateCeoSummariesForAllOrgs } =
            await import('./services/ceoSummaryService.js');
          const ceoResults = await generateCeoSummariesForAllOrgs();
          console.log(
            `✅ CEO summaries: ${ceoResults.generated} generated, ${ceoResults.existing} already current, ${ceoResults.skipped} without a monthly report, ${ceoResults.errors} failed`
          );
        } catch (err) {
          console.error('❌ Monthly reports generation failed:', err.message);
        }
      });
      console.log('⏰ Cron job scheduled: Monthly reports + email 1st of month at 4:00 AM');

      // Card expiry reminder - daily at 9 AM
      cron.schedule('0 9 * * *', async () => {
        console.log('⏰ Checking for expiring payment methods...');
        try {
          const { checkExpiringCards } = await import('./services/cardExpiryReminderService.js');
          const result = await checkExpiringCards();
          console.log(`✅ Card expiry check completed: ${result.reminded} reminders sent`);
        } catch (err) {
          console.error('❌ Card expiry check failed:', err.message);
        }
      });
      console.log('⏰ Cron job scheduled: Card expiry reminder daily at 9 AM');

      // ── Retention purge — every Sunday at 03:00 UTC ──
      cron.schedule('0 3 * * 0', async () => {
        console.log('⏰ Running retention data purge for all orgs...');
        try {
          const results = await purgeAllOrgs();
          const total = results.reduce(
            (s, r) =>
              s +
              Object.values(r)
                .filter((v) => typeof v === 'number')
                .reduce((a, b) => a + b, 0),
            0
          );
          const incomplete = results.filter((row) => row.status !== 'success');
          if (incomplete.length) {
            console.warn('[RetentionPurge] Retention verification or errors remain for',
              incomplete.length, 'scope(s). Raw WorkEvent purge may require backlog approval.');
          }
          console.log(`Retention purge finished: ${total} deletions; ${incomplete.length} scopes require attention.`);
        } catch (err) {
          console.error('❌ Retention purge failed:', err.message);
        }
      });
      console.log('⏰ Cron job scheduled: Retention purge every Sunday at 3 AM UTC');

      // ── Full scoring run — every Monday at 02:00 UTC ──
      cron.schedule('0 2 * * 1', async () => {
        console.log('⏰ Running weekly full scoring for all orgs...');
        try {
          const orgs = await Organization.find({_id:{$in:await eligibleIds()}}).select('_id').lean();
          const weekStart = (() => {
            const now = new Date();
            const day = now.getUTCDay();
            const diff = day === 0 ? -6 : 1 - day;
            return new Date(
              Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + diff - 7)
            );
          })();
          for (const org of orgs) {
            try {
              await runOrgScoring(org._id, weekStart, 'cron');
              console.log(`  ✅ Scoring completed for org ${org._id}`);
            } catch (err) {
              console.error(`  ❌ Scoring failed for org ${org._id}:`, err.message);
            }
          }
          console.log('✅ Weekly full scoring run completed');
        } catch (err) {
          console.error('❌ Weekly full scoring run failed:', err.message);
        }
      });
      console.log('⏰ Cron job scheduled: Full scoring run every Monday at 2 AM UTC');

      // ── Nightly BDI-only run — every night at 01:00 UTC ──
      cron.schedule('0 1 * * *', async () => {
        console.log('⏰ Running nightly BDI scoring...');
        try {
          const { runBDI } = await import('./services/scoringEngineService.js');
          const orgs = await Organization.find({_id:{$in:await eligibleIds()}}).select('_id').lean();
          const weekStart = (() => {
            const now = new Date();
            const day = now.getUTCDay();
            const diff = day === 0 ? -6 : 1 - day;
            return new Date(
              Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + diff - 7)
            );
          })();
          for (const org of orgs) {
            const teams = await Team.find({ orgId: org._id }).select('_id').lean();
            for (const team of teams) {
              await runBDI(team._id, weekStart, 'cron').catch(() => {});
            }
          }
          console.log('✅ Nightly BDI scoring completed');
        } catch (err) {
          console.error('❌ Nightly BDI scoring failed:', err.message);
        }
      });
      console.log('⏰ Cron job scheduled: Nightly BDI run at 1 AM UTC');
    }

    // --- Start Server ---
    if (process.env.NODE_ENV !== 'test') {
      app.listen(PORT, () => {
        console.log(`🚀 Server running on http://localhost:${PORT}`);
      });
    }
  } catch (error) {
    console.error('❌ Server startup failed:', error);
    process.exit(1);
  }
}

main();

export default app;
