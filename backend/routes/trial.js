import { completedReportingWeek } from '../utils/reportingPeriods.js';
import { executiveActivity, reportIndex } from '../services/reportPublication.js';
import { rollingBriefOrg, previewRollingBrief } from '../services/workPatternBrief28.js';
/**
 * Trial Management Routes
 *
 * Handles 30-day trial lifecycle:
 * - Trial status and phase management
 * - Monthly report delivery (free)
 * - CEO summary generation
 * - Paywall activation
 *
 * Global Trial Rules:
 * - 30 days, no credit card required
 * - Full dashboard access during trial
 * - First monthly report is always free
 * - After trial: dashboard read-only, forward-looking insights locked
 */

import express from 'express';
import Organization from '../models/organizationModel.js';
import MonthlyReport from '../models/monthlyReport.js';
import Intervention from '../models/intervention.js';
import { authenticateToken, requireHROrAdmin, requireCurrentUserRoles } from '../middleware/auth.js';

const router = express.Router();

/**
 * Trial Phase Definitions
 *
 * Day 0-3:   baseline         - "Establishing your baseline"
 * Day 7-10:  first_signals    - "Early patterns detected"
 * Day 14-18: pattern_recognition - Dashboard labels active
 * Day 21-24: pre_close        - "Your first monthly report is coming soon"
 * Day 30:    report_delivered - Monthly report available (FREE)
 * Day 30+:   expired          - Paywall activated
 */

const TRIAL_PHASES = {
  baseline: {
    dayRange: [0, 3],
    banner: {
      title: 'Establishing your baseline',
      message: 'SignalTrue is observing patterns to understand normal workload behavior.',
      type: 'info',
    },
  },
  first_signals: {
    dayRange: [7, 10],
    banner: {
      title: 'Early patterns detected',
      message: 'Accuracy improves as baseline stabilizes.',
      type: 'info',
    },
    emailSubject: 'Your first SignalTrue signals are forming',
  },
  pattern_recognition: {
    dayRange: [14, 18],
    banner: {
      title: 'Patterns recognized',
      message: 'SignalTrue is now detecting trends and anomalies.',
      type: 'success',
    },
    labels: ['Consistently increasing', 'Emerging pattern', 'Stable but elevated'],
  },
  pre_close: {
    dayRange: [21, 24],
    banner: {
      title: 'Your first monthly SignalTrue report is coming soon',
      message:
        'Many HR leaders use this report to brief leadership on workload and coordination risks.',
      type: 'highlight',
    },
    emailSubject: 'Preparing your first SignalTrue monthly report',
    emailBody:
      'This report summarizes real workload patterns observed across the organization and is often reviewed together with leadership.',
  },
  report_delivered: {
    dayRange: [25, 30],
    banner: {
      title: 'Your monthly report is ready',
      message: 'Review your first free monthly report and share with leadership.',
      type: 'success',
      ctaText: 'View Report',
      ctaLink: '/app/monthly-report',
    },
  },
  expired: {
    dayRange: [31, Infinity],
    banner: {
      title: 'Your trial has ended',
      message: 'Upgrade to continue receiving insights and recommendations.',
      type: 'warning',
      ctaText: 'Choose a Plan',
      ctaLink: '/pricing',
    },
    paywallActive: true,
  },
};

/**
 * GET /api/trial/status
 * Get current trial status and phase
 */
router.get('/status', authenticateToken, async (req, res) => {
  try {
    // Handle users without an organization (not yet onboarded)
    if (!req.user.orgId) {
      return res.json({
        trial: {
          isActive: false,
          isPaid: false,
          currentDay: 0,
          daysRemaining: 30,
          phase: 'pending',
          banner: null,
          needsOnboarding: true,
        },
      });
    }

    const organization = await Organization.findById(req.user.orgId);

    if (!organization) {
      // Org ID is set but org not found - return safe default
      return res.json({
        trial: {
          isActive: false,
          isPaid: false,
          currentDay: 0,
          daysRemaining: 30,
          phase: 'pending',
          banner: null,
          needsOnboarding: true,
        },
      });
    }

    // Calculate current trial day
    const startDate = organization.trial?.startDate || organization.createdAt;
    const now = new Date();
    const daysDiff = Math.floor((now - new Date(startDate)) / (24 * 60 * 60 * 1000));
    const currentDay = Math.max(0, daysDiff);

    // Determine phase
    const currentPhase =
      currentDay > 30
        ? 'expired'
        : currentDay >= 25
          ? 'report_delivered'
          : currentDay >= 21
            ? 'pre_close'
            : currentDay >= 14
              ? 'pattern_recognition'
              : currentDay >= 7
                ? 'first_signals'
                : 'baseline';

    // Check if converted to paid or on active pilot
    const isPilot =
      organization.pilot?.isActive &&
      (!organization.pilot?.endDate || new Date(organization.pilot.endDate) > new Date());
    const isPaid =
      isPilot ||
      organization.trial?.convertedToPaid ||
      (organization.subscriptionPlanId && organization.subscriptionPlanId !== null);

    // Pilot users always get full access — override expired phase
    const effectivePhase = isPilot && currentPhase === 'expired' ? 'baseline' : currentPhase;

    const phaseConfig = TRIAL_PHASES[effectivePhase] || TRIAL_PHASES['baseline'];

    res.json({
      trial: {
        isActive: (currentDay <= 30 && !isPaid) || isPilot,
        isPaid,
        isPilot,
        startDate,
        endDate: organization.trial?.endDate,
        currentDay,
        daysRemaining: isPilot
          ? Math.max(
              0,
              Math.ceil((new Date(organization.pilot.endDate) - new Date()) / (1000 * 60 * 60 * 24))
            )
          : Math.max(0, 30 - currentDay),
        phase: effectivePhase,
        banner: !isPaid && !isPilot ? phaseConfig.banner : null,

        // Milestones
        milestones: {
          firstSignalsShown: organization.trial?.firstSignalsShown,
          patternRecognitionStarted: organization.trial?.patternRecognitionStarted,
          preCloseNotificationSent: organization.trial?.preCloseNotificationSent,
          monthlyReportGenerated: organization.trial?.monthlyReportGenerated,
          monthlyReportViewed: organization.trial?.monthlyReportViewed,
          ceoSummaryGenerated: organization.trial?.ceoSummaryGenerated,
          ceoSummaryShared: organization.trial?.ceoSummaryShared,
        },

        // Paywall status
        paywall: {
          isActive: currentPhase === 'expired' && !isPaid && !isPilot,
          activatedAt: organization.trial?.paywallActivatedAt,
          lockedFeatures:
            currentPhase === 'expired' && !isPaid && !isPilot
              ? [
                  'forward_looking_insights',
                  'ai_recommendations',
                  'alerts_thresholds',
                  'trend_continuation',
                  'leadership_prompts',
                ]
              : [],
        },
      },
    });
  } catch (error) {
    console.error('[Trial] Status error:', error);
    res.status(500).json({ error: 'Failed to get trial status' });
  }
});

/**
 * GET /api/trial/executive-summary/:orgId
 * Get executive summary data for CEO view
 * Returns protected organisation activity and the shared action review queue
 */
router.get('/executive-summary/:orgId', authenticateToken, requireCurrentUserRoles(['admin','hr_admin','master_admin','executive']), async (req, res) => {
  try {
    res.set('Cache-Control','private, no-store');
    const { orgId } = req.params;

    // Verify user has access to this org
    if (req.user.orgId?.toString() !== orgId && req.user.role !== 'master_admin') {
      return res.status(403).json({ error: 'Access denied' });
    }

    const organization = await Organization.findById(orgId).select('name settings.timezone settings.reportLanguage lifecycleStatus isActive').lean();
    if (!organization || organization.isActive === false || organization.lifecycleStatus === 'retired') {
      return res.status(404).json({ error: 'Organization not found' });
    }

    const timezone = organization.settings?.timezone || 'UTC';
    const locale = organization.settings?.reportLanguage || (timezone==='Europe/Tallinn'?'et':'en');
    const now = new Date();
    const [org, interventions] = await Promise.all([
      rollingBriefOrg(orgId),
      Intervention.find({ orgId, privateToManager:{$ne:true},source:{$ne:'manager_coaching'} })
        .select('status recheckDate outcomeDelta.computedAt outcomeDelta.improved consultation.status')
        .sort({ createdAt: -1 }).limit(100).lean(),
    ]);
    const current = org && await previewRollingBrief(org, completedReportingWeek(now, timezone).periodEnd);
    const workPatterns = executiveActivity(current, org?.settings, now);

    const activeControls = interventions.filter((item) =>
      ['planned', 'active', 'pending-recheck'].includes(item.status)
    );
    const completedControls = interventions.filter((item) => item.status === 'completed');
    const overdueControls = activeControls.filter(
      (item) => item.recheckDate && new Date(item.recheckDate) <= now
    );
    const improvedControls = completedControls.filter(
      (item) => item.outcomeDelta?.computedAt && item.outcomeDelta.improved === true
    );
    const consultedControls = interventions.filter(
      (item) => item.consultation?.status === 'completed'
    );

    res.json({
      locale, timezone, workPatterns,
      controlSummary: {
        active: activeControls.length,
        due: overdueControls.length,
        completed: completedControls.length,
        improved: improvedControls.length,
        consulted: consultedControls.length,
      },
      limitations: [
        'Team-level metadata does not diagnose health or establish cause.',
        'Executives should use this brief to remove barriers and review control effectiveness—not assess individual performance.',
      ],
      generatedAt: new Date().toISOString(),
      orgName: organization.name,
    });
  } catch (error) {
    console.error('[Trial] Executive summary error:', error);
    res.status(500).json({ error: 'Failed to generate executive summary' });
  }
});

/**
 * POST /api/trial/mark-milestone
 * Mark a trial milestone as completed
 */
router.post('/mark-milestone', authenticateToken, async (req, res) => {
  try {
    const { milestone } = req.body;

    const validMilestones = [
      'firstSignalsShown',
      'patternRecognitionStarted',
      'preCloseNotificationSent',
      'monthlyReportGenerated',
      'monthlyReportViewed',
      'ceoSummaryGenerated',
      'ceoSummaryShared',
      'upgradeCtaClicked',
    ];

    if (!validMilestones.includes(milestone)) {
      return res.status(400).json({ error: 'Invalid milestone' });
    }

    const updateField = `trial.${milestone}`;
    const organization = await Organization.findByIdAndUpdate(
      req.user.orgId,
      { $set: { [updateField]: new Date() } },
      { returnDocument: 'after' }
    );

    if (!organization) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    // Special handling for paywall activation when report is viewed
    if (milestone === 'monthlyReportViewed' && !organization.trial?.paywallActivated) {
      await Organization.findByIdAndUpdate(req.user.orgId, {
        $set: {
          'trial.paywallActivated': true,
          'trial.paywallActivatedAt': new Date(),
        },
      });
    }

    res.json({ success: true, milestone, timestamp: new Date() });
  } catch (error) {
    console.error('[Trial] Mark milestone error:', error);
    res.status(500).json({ error: 'Failed to mark milestone' });
  }
});

/**
 * GET /api/trial/monthly-report
 * Get the first free monthly report
 */
router.get('/monthly-report', authenticateToken, requireHROrAdmin, async (req, res) => {
  try {
    const organization = await Organization.findById(req.user.orgId);

    if (!organization) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    // Find the most recent monthly report
    const report = await MonthlyReport.findOne({ orgId: req.user.orgId })
      .select('_id periodStart periodEnd generatedAt createdAt emailSentAt')
      .sort({ periodEnd: -1 })
      .lean();

    if (!report) {
      // Generate a placeholder report for trial users
      return res.json({
        report: null,
        message: 'Your first monthly report will be available on day 30 of your trial.',
        estimatedDate:
          organization.trial?.endDate || new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      });
    }

    // Mark as viewed
    if (!organization.trial?.monthlyReportViewed) {
      await Organization.findByIdAndUpdate(req.user.orgId, {
        $set: { 'trial.monthlyReportViewed': new Date() },
      });
    }

    res.set('Cache-Control','private, no-store');
    res.json({
      report: { ...reportIndex(report), id: report._id },
      isFirstReport: true,
      isFree: true,
    });
  } catch (error) {
    console.error('[Trial] Monthly report error:', error);
    res.status(500).json({ error: 'Failed to get monthly report' });
  }
});

// Old anonymous links must never be treated as proof of organisation access.
// Make every token indistinguishable and never look up or mutate stored issues.
router.get('/ceo-summary/:token', (_req,res) => {
  res.set('Cache-Control', 'private, no-store');
  return res.status(410).json({available:false, requiresSignIn:true, path:'/app/executive-summary'});
});
router.post(['/generate-ceo-summary','/share-ceo-summary'], authenticateToken,
  requireCurrentUserRoles(['admin','master_admin','hr_admin']), (_req,res) => {
    res.set('Cache-Control', 'private, no-store');
    return res.json({requiresSignIn:true, shareUrl:'/app/executive-summary'});
  });

/**
 * GET /api/trial/paywall-status
 * Check what features are locked behind paywall
 */
router.get('/paywall-status', authenticateToken, async (req, res) => {
  try {
    const organization = await Organization.findById(req.user.orgId);

    if (!organization) {
      return res.status(404).json({ error: 'Organization not found' });
    }

    const isPilot =
      organization.pilot?.isActive &&
      (!organization.pilot?.endDate || new Date(organization.pilot.endDate) > new Date());
    const isPaid =
      isPilot ||
      organization.trial?.convertedToPaid ||
      (organization.subscriptionPlanId && organization.subscriptionPlanId !== null);

    // Calculate current trial day
    const startDate = organization.trial?.startDate || organization.createdAt;
    const daysDiff = Math.floor((new Date() - new Date(startDate)) / (24 * 60 * 60 * 1000));
    const isExpired = daysDiff > 30;

    // Paywall activates after monthly report is viewed OR trial expires (pilots are never paywalled)
    const paywallActive =
      !isPaid && !isPilot && (organization.trial?.paywallActivated || isExpired);

    res.json({
      paywall: {
        isActive: paywallActive,
        isPilot,
        reason: isPilot
          ? 'pilot_active'
          : isExpired
            ? 'trial_expired'
            : organization.trial?.paywallActivated
              ? 'report_viewed'
              : null,

        // What's still accessible
        accessible: ['historical_data', 'dashboard_read_only', 'monthly_report_first'],

        // What requires payment
        locked: paywallActive
          ? [
              {
                feature: 'forward_looking_insights',
                label: 'Forward-looking risk indicators',
                description: 'Predictive signals about emerging workload patterns',
              },
              {
                feature: 'ai_recommendations',
                label: 'AI recommendations',
                description: 'Prioritized action recommendations based on patterns',
              },
              {
                feature: 'alerts_thresholds',
                label: 'Alerts & thresholds',
                description: 'Custom alerts when patterns exceed thresholds',
              },
              {
                feature: 'trend_continuation',
                label: 'Trend continuation',
                description: 'Ongoing trend analysis and projections',
              },
              {
                feature: 'leadership_prompts',
                label: 'Leadership prompts',
                description: 'Strategic decision prompts for executives',
              },
            ]
          : [],

        // CTA
        cta:
          paywallActive && !isPilot
            ? {
                headline: 'Continue receiving early signals and recommendations',
                buttonText: 'Choose a plan',
                subtext: 'Historical data remains available. New insights require an active plan.',
                link: '/pricing',
              }
            : null,
      },
    });
  } catch (error) {
    console.error('[Trial] Paywall status error:', error);
    res.status(500).json({ error: 'Failed to get paywall status' });
  }
});

export default router;
