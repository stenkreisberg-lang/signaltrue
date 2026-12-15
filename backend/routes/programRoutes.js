import express from 'express';
import { authenticateToken, requireCurrentUserRoles } from '../middleware/auth.js';
import ProgramImpact from '../models/programImpact.js';
import Team from '../models/team.js';

const router = express.Router();
const fields = '_id name description startDate endDate teams';
const validId = (value) => typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value);

// Programmes are an organisation-level register. Never calculate an impact
// from default team values or return old scores, including on create/close.
const access = [
  authenticateToken,
  requireCurrentUserRoles(['hr_admin', 'admin', 'master_admin']),
  (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (!req.user.orgId) return res.status(403).json({ message: 'Organisation required' });
    return next();
  },
];

function publicRecord({ _id, name, description, startDate, endDate, teams }) {
  return { _id, name, description, startDate, endDate, teams };
}

function teamNames(orgId) {
  return { path: 'teams', select: '_id name', match: { orgId, isActive: true } };
}

router.get('/programs', ...access, async (req, res, next) => {
  try {
    const { orgId } = req.user;
    const records = await ProgramImpact.find({ orgId })
      .select(fields)
      .sort({ startDate: -1 })
      .populate(teamNames(orgId))
      .lean();
    res.json(records.map(publicRecord));
  } catch (error) {
    next(error);
  }
});

router.post('/programs', ...access, async (req, res, next) => {
  try {
    const { orgId } = req.user;
    const { name, description, startDate, endDate, teams = [] } = req.body || {};
    if (
      typeof name !== 'string' ||
      !name.trim() ||
      !startDate ||
      (description != null && typeof description !== 'string') ||
      !Array.isArray(teams) ||
      !teams.every(validId)
    ) {
      return res.status(400).json({ message: 'Invalid programme details' });
    }
    const ids = [...new Set(teams.map((id) => id.toLowerCase()))];
    if (ids.length) {
      const count = await Team.countDocuments({ _id: { $in: ids }, orgId, isActive: true });
      if (count !== ids.length) return res.status(400).json({ message: 'Invalid team selection' });
    }
    const row = await ProgramImpact.create({
      orgId,
      name: name.trim(),
      description,
      startDate,
      endDate,
      teams: ids,
    });
    res.json(publicRecord(row));
  } catch (error) {
    if (error.name === 'ValidationError') {
      return res.status(400).json({ message: 'Invalid programme details' });
    }
    next(error);
  }
});

router.put('/programs/:id/close', ...access, async (req, res, next) => {
  try {
    const { orgId } = req.user;
    if (!validId(req.params.id)) return res.status(404).json({ message: 'Program not found' });
    const row = await ProgramImpact.findOneAndUpdate(
      { _id: req.params.id, orgId },
      { $set: { endDate: new Date() } },
      { new: true }
    )
      .select(fields)
      .populate(teamNames(orgId))
      .lean();
    if (!row) return res.status(404).json({ message: 'Program not found' });
    res.json(publicRecord(row));
  } catch (error) {
    next(error);
  }
});

export default router;
