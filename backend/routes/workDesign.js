import { reportingMinimum } from '../utils/reportingMinimum.js';
import express from 'express';
import mongoose from 'mongoose';
const valid = mongoose.isObjectIdOrHexString;
import User from '../models/user.js';
import Team from '../models/team.js';
import Organization, { ACTIVE_ORG_FILTER } from '../models/organizationModel.js';
import ManagerAssignment from '../models/managerAssignment.js';
import { Finding } from '../models/workDesign.js';
import { assertScopedManager } from '../services/managerIntelligenceService.js';
import { policy } from '../services/v5/policy.js';
import { snapshots, present, pointsFor } from '../services/v5/weekly.js';
import { validateValue, revise } from '../services/v5/review.js';
import { version } from '../services/v5/metrics.js';
import { completedReportingWeek } from '../utils/reportingPeriods.js';
const router = express.Router();
const active = () => ({ expiresAt: { $gt: new Date() }, version });
const denied = (res) => res.status(403).json({ code: 'UNAVAILABLE' });
router.use(async (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  try {
    if (req.user?.impersonatedBy || !valid(req.user?.userId)) return denied(res);
    const u = await User.findOne({ _id: req.user.userId, accountStatus: 'active' })
      .select('role orgId isMasterAdmin')
      .lean();
    if (!u) return denied(res);
    if (u.isMasterAdmin || u.role === 'master_admin') {
      if (
        !u.isMasterAdmin ||
        u.role !== 'master_admin' ||
        req.path !== '/validation' ||
        !valid(req.query.tenant)
      )
        return denied(res);
      req.design = { orgId: req.query.tenant, role: 'staff' };
    } else {
      if (!u.orgId || String(u.orgId) !== String(req.user.orgId)) return denied(res);
      const role = ['hr_admin', 'admin', 'org_admin'].includes(u.role)
        ? 'hr'
        : u.role === 'executive'
          ? 'leadership'
          : 'manager';
      req.design = { orgId: u.orgId, role };
    }
    const { orgId, role } = req.design;
    const config = policy(orgId);
    if (!config || (role === 'staff' && !config.validation)) return denied(res);
    const org = await Organization.findOne({ _id: orgId, ...ACTIVE_ORG_FILTER })
      .select('settings.timezone settings.reportLanguage settings.minTeamSize')
      .lean();
    if (!org?.settings?.timezone) return denied(res);
    config.floor = reportingMinimum(config.floor, org.settings.minTeamSize);
    const teamMode = config.partition === 'teams';
    let scopes = [];
    if (teamMode) {
      const filter = {
        orgId,
        isActive: { $ne: false },
        analyticsEnabled: { $ne: false },
        'structure.source': 'hr',
        'structure.verifiedAt': { $ne: null },
      };
      if (role === 'manager')
        filter._id = {
          $in: await ManagerAssignment.distinct('teamId', {
            orgId,
            managerUserId: u._id,
            status: 'active',
          }),
        };
      const teams = await Team.find(filter).select('name').lean();
      for (const t of teams) {
        if (role === 'manager' && !(await assertScopedManager(req, String(t._id)))) continue;
        scopes.push({ id: String(t._id), name: t.name });
      }
    } else if (role !== 'manager') scopes = [{ id: 'organisation' }];
    if (!scopes.length) return denied(res);
    Object.assign(req.design, {
      scopes,
      config,
      timezone: org.settings.timezone,
      locale: org.settings.reportLanguage || 'en',
    });
    next();
  } catch {
    res.status(503).json({ code: 'UNAVAILABLE' });
  }
});
export async function view(orgId, scope, config, role, timezone, now = new Date()) {
  const weeks = await snapshots(orgId, scope);
  const current = weeks.at(-1);
  if (!current || +current.end !== +completedReportingWeek(now, timezone).periodEnd)
    return present([], [], config, role);
  const records = await Finding.find({ orgId, scope, ...active() })
    .sort({ opened: -1 })
    .lean();
  return present(weeks, records, config, role, now);
}
router.get('/', async (req, res) => {
  try {
    const { orgId, role, config, timezone, scopes, locale } = req.design;
    if (role === 'staff' || Object.keys(req.query).length) return denied(res);
    const groups = [];
    for (const scope of scopes)
      groups.push({ ...scope, ...(await view(orgId, scope.id, config, role, timezone)) });
    res.json({ locale, role, groups });
  } catch {
    res.status(503).json({ code: 'UNAVAILABLE' });
  }
});
router.get('/validation', async (req, res) => {
  try {
    const { orgId, role, scopes, config } = req.design;
    if (role !== 'staff' || !config.validation) return denied(res);
    const since = new Date(Date.now() - 90 * 86400000);
    const records = await Finding.find({
      orgId,
      scope: { $in: scopes.map((s) => s.id) },
      ...active(),
      opened: { $gte: since },
    })
      .select('data')
      .lean();
    const data = records.map((r) => r.data);
    if (data.filter((c) => c.delivered).length < config.floor)
      return res.json({ suppressed: true });
    res.json({ since, statistics: validateValue(data) });
  } catch {
    res.status(503).json({ code: 'UNAVAILABLE' });
  }
});
router.post('/:id', async (req, res) => {
  try {
    const { role, orgId, scopes, config, timezone } = req.design;
    if (!['hr', 'manager'].includes(role) || !valid(req.params.id) || !req.is('application/json'))
      return denied(res);
    const filter = {
      orgId,
      _id: req.params.id,
      scope: { $in: scopes.map((s) => s.id) },
      ...active(),
    };
    const record = await Finding.findOne(filter).lean();
    if (!record || (record.data.unflagged && role !== 'hr')) return denied(res);
    const weeks = await snapshots(orgId, record.scope);
    const visible = present(weeks, [record], config, role).cards.some(
      (c) => c.review?.id === req.params.id
    );
    if (!visible || +weeks.at(-1).end !== +completedReportingWeek(new Date(), timezone).periodEnd)
      return denied(res);
    const conflict = () => res.status(409).json({ code: 'CHANGED' });
    if (req.body.type === 'seen') {
      if (!record.data.delivered && !record.data.unflagged)
        await Finding.updateOne(
          { ...filter, 'data.delivered': { $exists: false } },
          { $set: { 'data.delivered': new Date() } }
        );
      return res.json({ ok: true });
    }
    if (record.revision !== req.body.revision) return conflict();
    const data = revise(record.data, req.body, role, pointsFor(weeks, record.key));
    if (!data.unflagged) data.delivered ??= new Date();
    const result = await Finding.updateOne(
      { ...filter, revision: record.revision },
      { $set: { data }, $inc: { revision: 1 } }
    );
    if (result.modifiedCount !== 1) return conflict();
    return res.json({ ok: true });
  } catch {
    return res.status(400).json({ code: 'INVALID' });
  }
});
export default router;
