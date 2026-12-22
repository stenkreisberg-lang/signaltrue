import { reportingMinimum } from '../utils/reportingMinimum.js';
import { resolveMinimumTeamSize } from '../utils/privacyGate.js';
import SavedBrief from '../models/workPatternBrief28.js';
import {previewRollingBrief} from '../services/workPatternBrief28.js';
import {inspectReportReadiness} from '../services/reportReadiness.js';
import {completedReportingWeek} from '../utils/reportingPeriods.js';
import express from 'express';
import { sendWeeklyBrief, generateWeeklyBrief, generateClientWeeklyEmail } from '../services/weeklyBriefService.js';
import { publishable } from '../services/v5/policy.js';
import { requireHROrAdmin, requireOrganizationAccess, requireRoles, requireCurrentUserRoles, isMasterAdmin } from '../middleware/auth.js';
import {
  getLatestWeeklyBriefSnapshot,
  getWeeklyBriefSnapshotHistory,
} from '../services/weeklyBriefSnapshotService.js';
import { askWeeklyBrief } from '../services/weeklyBriefAssistantService.js';
import WeekContext from '../models/weekContext.js';
import User from '../models/user.js';
import ManagerAuditEvent from '../models/managerAuditEvent.js';
import mongoose from 'mongoose';
import WeeklyBriefFeedback from '../models/weeklyBriefFeedback.js';
import WeeklyBriefSnapshot from '../models/weeklyBriefSnapshot.js';
import { getReportTrendSeries } from '../services/reportTrendService.js';
import WeeklyWorkReview from '../models/weeklyWorkReview.js';
import { reportVersion } from '../services/weeklyReportPresentationService.js';
import { renderWeeklyHRPdf } from '../services/weeklyReportPdfService.js';
import { pickTeamMeasurement, evaluateFollowUpMeasurement } from '../services/weeklyReportReviewService.js';
import { renderVisualWeeklyEmail } from '../services/visualWeeklyEmailService.js';
import { rollingBriefOrg, getSavedRollingBrief, getLatestRollingBrief, listRollingBriefs } from '../services/workPatternBrief28.js';
import { renderWorkPatternBrief28Email } from '../services/workPatternBrief28Email.js';
import { clientWorkPatternReport } from '../services/workPatternDecision.js';
import { currentReportRecipients } from '../services/reportRecipients.js';


const router = express.Router();
const DASHBOARD_ROLES = ['master_admin', 'admin', 'hr_admin'];
const SNAPSHOT_MAX_AGE_MS = 6 * 60 * 60 * 1000;

function requireOrgContext(req, res, next) {
  if (!req.user?.orgId) {
    return res.status(403).json({ message: 'Organization context required' });
  }
  next();
}

async function loadOrGenerateLatest(orgId) {
  let snapshot = await getLatestWeeklyBriefSnapshot(orgId);
  const generatedAt = snapshot?.generatedAt || snapshot?.updatedAt || snapshot?.createdAt;
  const stale = !generatedAt || Date.now() - new Date(generatedAt).getTime() > SNAPSHOT_MAX_AGE_MS;
  if (!snapshot || stale) {
    try {
      await generateWeeklyBrief(orgId);
      snapshot = await getLatestWeeklyBriefSnapshot(orgId);
    } catch (err) {
      if (!snapshot) throw err;
      console.warn(
        '[WeeklyBrief] Saved report refresh failed; explicitly marking the prior period as stale:',
        err.message
      );
      snapshot = { ...snapshot, refreshFailed: true };
    }
  }
  return snapshot;
}

async function addSnapshotFreshness(orgId, snapshot) {
  if (!snapshot) return snapshot;
  const currentTotalUsers = await User.countDocuments({
    orgId,
    accountStatus: { $ne: 'inactive' },
  });
  const snapshotTotalUsers = Number(snapshot.coverage?.totalUsers || 0);
  const directoryDelta = currentTotalUsers - snapshotTotalUsers;
  return {
    ...snapshot,
    reportVersion: reportVersion(snapshot),
    freshness: {
      currentTotalUsers,
      snapshotTotalUsers,
      directoryDelta,
      userCountChanged: snapshotTotalUsers > 0 && directoryDelta !== 0,
      refreshFailed: snapshot.refreshFailed === true,
      stale: Boolean(snapshot.refreshFailed) || new Date(snapshot.generatedAt).getTime() < Date.now() - SNAPSHOT_MAX_AGE_MS,
      generatedAt: snapshot.generatedAt,
    },
  };
}

// Rolling report snapshots are immutable and always looked up within the
// current authorised tenant. A historic email never redirects to a new report.
router.get('/work-patterns-28', requireCurrentUserRoles([...DASHBOARD_ROLES,'org_admin','executive']), async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    const requested = req.query.report;
    if (requested != null && (typeof requested !== 'string' || !/^[a-f0-9]{24}$/i.test(requested)))
      return res.status(400).json({ message: 'Invalid report reference' });
    const directSupport=isMasterAdmin(req.user)&&!req.user.orgId&&!req.user.impersonatedBy;
    const preview=req.query.previewOrg;
    if(preview!=null&&(!directSupport||requested!=null||typeof preview!=='string'||!/^[a-f0-9]{24}$/i.test(preview)))
      return res.status(403).json({message:'Not authorized'});
    let tenant=req.user.orgId;
    // Only the active, DB-revalidated global support account may resolve
    // an archived email link. Tenant users always keep their own org filter.
    if(directSupport&&requested)tenant=(await SavedBrief.findById(requested).select('orgId').lean())?.orgId;
    if(preview)tenant=preview;
    if(!tenant)return res.status(directSupport&&requested?404:403).json({message:'Organization context required'});
    if(['executive','org_admin'].includes(req.user.role)){
      const account=await User.findOne({_id:req.user.userId,orgId:tenant,accountStatus:'active'}).select('email').lean();
      const recipients=await currentReportRecipients(tenant);
      if(req.user.impersonatedBy||!account?.email||!recipients.includes(account.email.trim().toLowerCase()))
        return res.status(403).json({message:'Report access not approved'});
    }
    const org = await rollingBriefOrg(tenant);
    if (!org) return res.status(404).json({ code: 'ROLLING_BRIEF_DISABLED', message: 'Four-week dashboard is not enabled' });
    const supportPreview = directSupport||Boolean(req.user.impersonatedBy);
    if (req.user.impersonatedBy) {
      // Only the explicit organization support session may preview reports.
      // Revalidate the initiating administrator, not just the effective HR user.
      const supportId = req.user.impersonatedBy;
      const actor =
        /^[a-f0-9]{24}$/i.test(String(supportId)) &&
        String(supportId) !== String(req.user.userId) &&
        req.user.impersonatingOrg === org.name
          ? await User.findById(supportId).select('role isMasterAdmin accountStatus').lean()
          : null;
      if (actor?.accountStatus !== 'active' || !isMasterAdmin(actor)) {
        return res.status(403).json({ code: 'SUPPORT_PREVIEW_ONLY', message: 'Not authorized' });
      }
    }
    const options = { includeCalendarDiagnostics: supportPreview && req.query.format !== 'email' };
    // On Sunday preview the upcoming Monday cut-off. On Monday use the
    // current issue. Never run the save path or dispatch code for this view.
    const reference=preview?completedReportingWeek(new Date(Date.now()+86400000),org.settings?.timezone||'UTC').periodEnd:null;
    let activity = req.query.view === 'activity';
    if (activity && (!requested || preview || req.query.format))
      return res.status(400).json({message:'A saved report is required'});
    let report = preview ? await previewRollingBrief(org,reference,true) : requested
      ? await getSavedRollingBrief(org, requested, options)
      : await getLatestRollingBrief(org, options);
    if (!report) return res.status(404).json({ message: 'Saved report unavailable' });
    const currentPeriod = +new Date(report.periodEnd) ===
      +completedReportingWeek(new Date(),org.settings?.timezone || 'UTC').periodEnd;
    // A separate read-only view anchored to an already authorised issue.
    // Never reinterpret older reports using the current employee directory.
    const minimum=reportingMinimum(org.settings?.minTeamSize);
    const archiveRestricted = currentPeriod && !preview && !req.query.format &&
      publishable(report,minimum).privacyRestricted === true;
    // The bare dashboard can show the new breakdowns for an older-format
    // current issue. Explicit report links and email exports stay archived.
    const needsLatestBreakdown = currentPeriod && !requested && !preview && !req.query.format &&
      report.groups?.[0]?.key === 'organisation' && !report.groups[0].comparison;
    if (!activity && (archiveRestricted || needsLatestBreakdown)) {
      // A clearly marked fresh view, never write over the signed issue.
      activity=true;
    }
    if (activity) {
      if (!currentPeriod) return res.status(409).json({message:'Activity is available for the latest completed week only'});
      const snapshotId = report.id;
      report = await previewRollingBrief(org,new Date(report.periodEnd));
      report.id = snapshotId;
    }
    report=publishable(report,minimum);
    if (supportPreview) {
      await ManagerAuditEvent.create({
        orgId: org._id,
        actorUserId: directSupport?req.user.userId:req.user.impersonatedBy,
        action: 'support_preview_work_pattern_report',
      });
    }
    if(preview){
      const {html}=renderWorkPatternBrief28Email(report,{embedded:false,appUrl:process.env.FRONTEND_URL||'https://www.signaltrue.ai'});
      const checks=await inspectReportReadiness(org._id,report.latestWeekStart,report.periodEnd);
      return res.json({html,checks:{...checks,calculation:report.calculationCheck},preview:true});
    }
    if (req.query.format === 'email') {
      const {html} = renderWorkPatternBrief28Email(report, {
        embedded:false,
        appUrl: process.env.FRONTEND_URL || 'https://www.signaltrue.ai',
      });
      return res.type('html').send(html);
    }
    return res.json({
      report: clientWorkPatternReport(report),
      ...(currentPeriod && !supportPreview && !activity && DASHBOARD_ROLES.includes(req.user.role) &&
          report.groups[0].plan ? {actionStatus:report.actionStatus||'unconfirmed'} : {}),
      ...(report.privacyRestricted ? { privacyRestricted:true } : {}),
      ...(currentPeriod ? {activityAvailable:true,activity,archiveRestricted} : {}),
      history: await listRollingBriefs(org),
      ...(supportPreview ? {
        supportPreview,
        ...(report.calendarExclusions ? { calendarDiagnostics: report.calendarExclusions } : {}),
      } : {}),
    });
  } catch (error) {
    console.error('[WeeklyBrief] Four-week view unavailable:', error.message);
    return res.status(500).json({ message: 'Unable to load four-week report' });
  }
});

// The response is stored separately so it can never rewrite a delivered payload.
router.post('/work-patterns-28/:id/action',requireCurrentUserRoles(DASHBOARD_ROLES),requireOrgContext,async(req,res,next)=>{
  try{
    if(req.user.impersonatedBy)return res.sendStatus(403);
    const status=req.body?.status;
    if(!['started','skipped'].includes(status)||!/^[a-f0-9]{24}$/i.test(req.params.id))return res.sendStatus(400);
    const org=await rollingBriefOrg(req.user.orgId);
    if(!org)return res.sendStatus(404);
    const {periodEnd}=completedReportingWeek(new Date(),org.settings.timezone||'UTC');
    const saved=await SavedBrief.findOneAndUpdate({
      orgId:org._id,_id:req.params.id,periodEnd,
      'payload.groups.0.key':'organisation',
      'payload.groups.0.protectedMinimum':{$gte:reportingMinimum(org.settings.minTeamSize)},
      'payload.groups.0.plan.key':{$exists:true},
    },{$set:{actionStatus:status,actionRecordedAt:new Date()}},{timestamps:false}).select('_id').lean();
    if(!saved)return res.sendStatus(404);
    res.json({status});
  }catch(error){next(error);}
});

// GET /api/weekly-brief/latest - exact structured snapshot behind the emailed brief
router.get('/latest', requireRoles(DASHBOARD_ROLES), requireOrgContext, async (req, res) => {
  try {
    const snapshot = await loadOrGenerateLatest(req.user.orgId);
    if (!snapshot) return res.status(404).json({ message: 'No weekly brief is available yet' });
    res.json(await addSnapshotFreshness(req.user.orgId, snapshot));
  } catch (err) {
    console.error('[WeeklyBrief] Failed to load latest dashboard snapshot:', err.message);
    res.status(500).json({ message: 'Unable to load the latest weekly brief' });
  }
});

// GET /api/weekly-brief/history - tenant-scoped report history
router.get('/history', requireRoles(DASHBOARD_ROLES), requireOrgContext, async (req, res) => {
  try {
    const snapshots = await getWeeklyBriefSnapshotHistory(req.user.orgId, req.query.limit);
    res.json({ count: snapshots.length, snapshots });
  } catch (err) {
    console.error('[WeeklyBrief] Failed to load snapshot history:', err.message);
    res.status(500).json({ message: 'Unable to load weekly brief history' });
  }
});

// GET /api/weekly-brief/trends — tenant-scoped historical rolling snapshots.
router.get('/trends', requireRoles(DASHBOARD_ROLES), requireOrgContext, async (req, res) => {
  try {
    const snapshot = await getLatestWeeklyBriefSnapshot(req.user.orgId);
    const trends = await getReportTrendSeries(req.user.orgId, new Date(), {
      includeTeams: true,
      minimumGroupSize: await resolveMinimumTeamSize(req.user.orgId),
    });
    const availability = Object.fromEntries((snapshot?.metrics || []).map(m => [
      m.key, {
        available: m.available === true,
        represented: m.readiness?.mappedUsers ?? null,
        population: m.readiness?.totalUsers ?? null,
        reason: m.readiness?.reason ?? null,
      },
    ]));
    res.json({ ...trends, availability });
  } catch (err) {
    console.error('[WeeklyBrief] Failed to load report trends:', err.message);
    res.status(500).json({ message: 'Unable to load measured time series' });
  }
});

// POST /api/weekly-brief/refresh - regenerate from current measured data
router.post('/refresh', requireHROrAdmin, requireOrgContext, async (req, res) => {
  try {
    await generateWeeklyBrief(req.user.orgId);
    const snapshot = await getLatestWeeklyBriefSnapshot(req.user.orgId);
    res.json(await addSnapshotFreshness(req.user.orgId, snapshot));
  } catch (err) {
    console.error('[WeeklyBrief] Failed to refresh dashboard snapshot:', err.message);
    res.status(500).json({ message: 'Unable to refresh the weekly brief' });
  }
});

// POST /api/weekly-brief/ask - report-grounded AI follow-up
router.post('/ask', requireRoles(DASHBOARD_ROLES), requireOrgContext, async (req, res) => {
  try {
    const question = String(req.body?.question || '').trim();
    if (question.length < 4 || question.length > 500) {
      return res.status(400).json({ message: 'Question must be between 4 and 500 characters' });
    }

    const snapshot = await loadOrGenerateLatest(req.user.orgId);
    if (!snapshot) return res.status(404).json({ message: 'No weekly brief is available yet' });
    const contextTags = await WeekContext.find({
      orgId: req.user.orgId,
      weekStart: { $lte: new Date(snapshot.periodEnd) },
      weekEnd: { $gte: new Date(snapshot.periodStart) },
    })
      .select('tag description confidenceReduction')
      .lean();
    const answer = await askWeeklyBrief({ snapshot, question, contextTags });
    res.json(answer);
  } catch (err) {
    console.error('[WeeklyBrief] Follow-up analysis failed:', err.message);
    res.status(500).json({ message: 'Unable to answer from the latest weekly brief' });
  }
});


// HR feedback is tied to a real saved snapshot. It is not treated as source
// telemetry and cannot overwrite factual measurements.
router.get('/feedback/latest', requireHROrAdmin, requireOrgContext, async (req, res) => {
  try {
    const snapshot = await getLatestWeeklyBriefSnapshot(req.user.orgId);
    if (!snapshot) return res.status(404).json({ message: 'No saved report available' });
    const entry = await WeeklyBriefFeedback.findOne({
      orgId: req.user.orgId, userId: req.user.userId, snapshotId: snapshot.id,
    }).select('useful novel action note updatedAt').lean();
    return res.json({ feedback: entry || null });
  } catch (error) {
    console.error('[WeeklyFeedback] Read failed:', error.message);
    return res.status(500).json({ message: 'Could not load report feedback' });
  }
});

router.post('/feedback', requireHROrAdmin, requireOrgContext, async (req, res) => {
  try {
    const snapshotId = req.body?.snapshotId;
    const useful = req.body?.useful;
    const novel = req.body?.novel;
    const action = req.body?.action;
    const note = String(req.body?.note || '').trim();
    if (!mongoose.isValidObjectId(snapshotId) ||
      !['yes', 'no', 'unclear'].includes(useful) ||
      typeof novel !== 'boolean' ||
      !['investigate', 'record', 'none'].includes(action) || note.length > 500) {
      return res.status(400).json({ message: 'Select usefulness, novelty, action and an optional short note' });
    }
    const saved = await WeeklyBriefSnapshot.findOne({ _id: snapshotId, orgId: req.user.orgId })
      .select('_id').lean();
    if (!saved) return res.status(404).json({ message: 'Report does not belong to your organisation' });
    const entry = await WeeklyBriefFeedback.findOneAndUpdate({
      orgId: req.user.orgId, userId: req.user.userId, snapshotId: saved._id,
    }, { $set: { useful, novel, action, note } }, { upsert: true, new: true, runValidators: true });
    return res.json({ status: 'recorded', updatedAt: entry.updatedAt });
  } catch (error) {
    console.error('[WeeklyFeedback] Save failed:', error.message);
    return res.status(500).json({ message: 'Could not save report feedback' });
  }
});

// POST /api/weekly-brief/:orgId/send — trigger manual send
router.post('/:orgId/send', requireHROrAdmin, requireOrganizationAccess(), async (req, res) => {
  try {
    const result=await sendWeeklyBrief(req.params.orgId);
    if(result?.skipped)return res.json(result);
    res.json({ message: 'Weekly HR brief sent.' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// GET /api/weekly-brief/:orgId/preview — preview the email content
router.get('/:orgId/preview', requireHROrAdmin, requireOrganizationAccess(), async (req, res) => {
  try {
    const html = await generateClientWeeklyEmail(req.params.orgId);
    res.send(html);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});


// Download the exact saved HR report seen on the dashboard and referenced by HR email.
// Only authorised HR/admin accounts can request the full-organisation PDF.
router.get('/report.pdf', requireHROrAdmin, requireOrgContext, async (req, res) => {
  try {
    const snapshot = await getLatestWeeklyBriefSnapshot(req.user.orgId);
    if (!snapshot) return res.status(404).json({ message: 'Salvestatud aruanne puudub.' });
    const version = reportVersion(snapshot);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="signaltrue-' + version + '.pdf"');
    res.setHeader('Cache-Control', 'private, no-store');
    renderWeeklyHRPdf(snapshot, res);
  } catch (error) {
    console.error('[WeeklyBrief] PDF export failed:', error.message);
    if (!res.headersSent) res.status(500).json({ message: 'Aruande PDF-i loomine ebaõnnestus.' });
    else res.end();
  }
});

// This preview never regenerates the report or sends an email.
router.get('/email-preview', requireHROrAdmin, requireOrgContext, async (req, res) => {
  try {
    const snapshot = await getLatestWeeklyBriefSnapshot(req.user.orgId);
    if (!snapshot) return res.status(404).json({ message: 'Salvestatud aruanne puudub.' });
    const html = renderVisualWeeklyEmail(snapshot, null, {
      appUrl: process.env.FRONTEND_URL || 'https://www.signaltrue.ai',
    });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(html);
  } catch (error) {
    console.error('[WeeklyBrief] Email preview failed:', error.message);
    res.status(500).json({ message: 'E-kirja eelvaade ei ole saadaval.' });
  }
});

// HR can record a time-limited work-design change only against a measured
// team-specific baseline. A whole-organisation metric is never silently
// presented as a team baseline.
router.get('/action-reviews', requireHROrAdmin, requireOrgContext, async (req, res) => {
  try {
    const reviews = await WeeklyWorkReview.find({ orgId: req.user.orgId })
      .sort({ createdAt: -1 }).limit(50).lean();
    res.json({ reviews });
  } catch (error) {
    console.error('[WeeklyBrief] Could not list action reviews:', error.message);
    res.status(500).json({ message: 'Järelkontrollide laadimine ebaõnnestus.' });
  }
});

router.post('/action-reviews', requireHROrAdmin, requireOrgContext, async (req, res) => {
  try {
    const snapshot = await getLatestWeeklyBriefSnapshot(req.user.orgId);
    if (!snapshot) return res.status(409).json({ message: 'Enne tegevust on vaja salvestatud aruannet.' });
    const { teamId, metricKey } = req.body || {};
    const title = String(req.body?.title || '').trim();
    const hypothesis = String(req.body?.hypothesis || '').trim();
    const ownerName = String(req.body?.ownerName || '').trim();
    const successCondition = String(req.body?.successCondition || '').trim();
    const reviewDays = Number(req.body?.reviewDays || 14);
    if (![14, 28].includes(reviewDays) || !title || title.length > 160 ||
        !hypothesis || hypothesis.length > 600 || !ownerName || ownerName.length > 120 ||
        !successCondition || successCondition.length > 360) {
      return res.status(400).json({ message: 'Täida tegevus, vastutaja, hüpotees ja kontrollikriteerium.' });
    }
    const trends = await getReportTrendSeries(req.user.orgId, new Date(), {
      includeTeams: true, minimumGroupSize: await resolveMinimumTeamSize(req.user.orgId),
    });
    const team = (trends.teams || []).find(item => item.id === String(teamId));
    const observation = pickTeamMeasurement(team, metricKey);
    if (!observation) {
      return res.status(409).json({ message: 'Selle tiimi ja mõõdiku kontrollitud lähteväärtus puudub.' });
    }
    const now = new Date();
    const reviewDate = new Date(now.getTime() + reviewDays * 86400000);
    const created = await WeeklyWorkReview.create({
      orgId: req.user.orgId, teamId: team.id, teamName: team.name,
      snapshotId: snapshot.id, reportVersion: reportVersion(snapshot),
      metricKey, metricUnit: observation.unit,
      baselineValue: observation.value, baselinePeriod: observation.date,
      baselineContributors: observation.contributors, title, hypothesis,
      ownerName, successCondition, startDate: now, reviewDate,
      createdBy: req.user.userId,
    });
    res.status(201).json({ review: created });
  } catch (error) {
    console.error('[WeeklyBrief] Could not create action review:', error.message);
    res.status(500).json({ message: 'Tegevuse salvestamine ebaõnnestus.' });
  }
});

router.post('/action-reviews/:id/review', requireHROrAdmin, requireOrgContext, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Vigane tegevuse tunnus.' });
    const record = await WeeklyWorkReview.findOne({ _id: req.params.id, orgId: req.user.orgId });
    if (!record) return res.status(404).json({ message: 'Tegevust ei leitud.' });
    const decision = String(req.body?.decision || '');
    const note = String(req.body?.note || '').trim();
    if (!['continue', 'adjust', 'close', 'investigate'].includes(decision) || note.length > 600)
      return res.status(400).json({ message: 'Vali otsus ja lisa soovi korral selgitus.' });
    if (new Date() < new Date(record.reviewDate)) {
      return res.status(409).json({ message: 'Kokkulepitud kontrollkuupäev ei ole veel saabunud.' });
    }
    const trends = await getReportTrendSeries(req.user.orgId, new Date(), {
      includeTeams: true, minimumGroupSize: await resolveMinimumTeamSize(req.user.orgId),
    });
    const team = (trends.teams || []).find(item => item.id === String(record.teamId));
    const evidence = evaluateFollowUpMeasurement(record, team);
    record.reviews.push({
      reviewedAt: new Date(), ...evidence, baselineValue: record.baselineValue,
      decision, note, reviewedBy: req.user.userId,
    });
    if (decision === 'close') record.status = 'completed';
    else {
      record.status = 'active';
      record.reviewDate = new Date(Date.now() + 14 * 86400000);
    }
    await record.save();
    res.json({ review: record, evidence });
  } catch (error) {
    console.error('[WeeklyBrief] Follow-up review failed:', error.message);
    res.status(500).json({ message: 'Järelkontrolli salvestamine ebaõnnestus.' });
  }
});

export default router;
