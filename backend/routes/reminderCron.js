/**
 * Reminder Cron Routes
 * Endpoints to trigger follow-up reminder emails
 * Can be called by external cron services (Render, GitHub Actions, cron-job.org)
 */

import express from 'express';
import { eligibleIds } from '../services/organisationAccess.js';
import IntegrationConnection from '../models/integrationConnection.js';
import Invite from '../models/invite.js';
import Organization from '../models/organizationModel.js';
import User from '../models/user.js';
import ReminderEmail from '../models/reminderEmail.js';
import {
  sendUserFollowUpReminder,
  sendUserWeek2Reminder,
  sendUserWeek3Reminder,
  sendITAdminUrgentReminder,
  sendITAdminWeek2Reminder,
  sendITAdminWeek3Reminder,
} from '../services/reminderEmailService.js';

const router = express.Router();

/**
 * Middleware to verify cron secret
 */
function verifyCronSecret(req, res, next) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return res.status(503).json({ message: 'Reminder cron is not configured' });
  }

  const secret = req.body?.secret || req.query.secret || req.headers['x-cron-secret'];
  if (secret !== cronSecret) {
    return res.status(401).json({ message: 'Invalid cron secret' });
  }
  next();
}

/**
 * POST /api/reminders/check-followups
 * Check for users who need follow-up reminders
 * Should be called daily by a cron job
 */
router.post('/check-followups', verifyCronSecret, async (req, res) => {
  try {
    const results = {
      usersChecked: 0,
      invitesChecked: 0,
      eligibleAccounts: 0,
      connectedAccounts: 0,
      alreadySent: 0,
      eligibleReminders: 0,
      providerAccepted: 0,
      dryRun: req.body?.dryRun === true,
      followupsSent24h: 0,
      followupsSent48h: 0,
      userWeek2Sent: 0,
      userWeek3Sent: 0,
      itAdminFollowups: 0,
      itAdminWeek2Sent: 0,
      itAdminWeek3Sent: 0,
      errors: [],
    };

    // Time thresholds
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const fortyEightHoursAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const eligible = await eligibleIds();
    results.eligibleAccounts = eligible.length;
    const connected = await IntegrationConnection.find({
      orgId: { $in: eligible },
      status: 'connected',
    }).distinct('orgId');

    // Get all orgs to check integration status
    const orgsWithIntegrations = await Organization.find({
      _id: { $in: eligible },
      $or: [
        { _id: { $in: connected } },
        { 'integrations.microsoft.applicationConsentStatus': 'connected' },
        { 'integrations.slack.installed': true },
        { 'integrations.google.refreshToken': { $exists: true, $ne: null } },
        { 'integrations.googleChat.refreshToken': { $exists: true, $ne: null } },
        { 'integrations.microsoft.refreshToken': { $exists: true, $ne: null } },
      ],
    }).select('_id');

    const connectedOrgIds = new Set(orgsWithIntegrations.map((o) => String(o._id)));
    results.connectedAccounts = connectedOrgIds.size;
    const pending = eligible.filter((id) => !connectedOrgIds.has(String(id)));

    // Find users in orgs WITHOUT integrations who registered 24+ hours ago
    const usersNeedingReminder = await User.find({
      createdAt: { $lt: twentyFourHoursAgo },
      orgId: { $in: pending },
      accountStatus: 'active',
      role: { $in: ['master_admin', 'admin', 'hr_admin', 'org_admin'] },
      email: { $exists: true, $ne: null },
    });

    results.usersChecked = usersNeedingReminder.length;

    for (const user of usersNeedingReminder) {
      try {
        // Calculate days since registration
        const daysSinceRegistration = Math.floor(
          (Date.now() - new Date(user.createdAt).getTime()) / (1000 * 60 * 60 * 24)
        );
        const hoursSinceRegistration = Math.floor(
          (Date.now() - new Date(user.createdAt).getTime()) / (1000 * 60 * 60)
        );

        // Determine which reminder to send based on age
        let reminderType;
        let sendFunction;
        let subject;

        if (daysSinceRegistration >= 14) {
          // Week 3 - Final reminder
          reminderType = 'user-week3';
          sendFunction = sendUserWeek3Reminder;
          subject = 'Your early-warning system is still inactive';
        } else if (daysSinceRegistration >= 7) {
          // Week 2
          reminderType = 'user-week2';
          sendFunction = sendUserWeek2Reminder;
          subject = 'Still no signals detected';
        } else if (hoursSinceRegistration >= 48) {
          // 48h follow-up
          reminderType = 'new-user-followup-48h';
          sendFunction = (u) => sendUserFollowUpReminder(u, 48);
          subject = '48 hours in — your SignalTrue dashboard is still empty';
        } else if (hoursSinceRegistration >= 24) {
          // 24h follow-up
          reminderType = 'new-user-followup-24h';
          sendFunction = (u) => sendUserFollowUpReminder(u, 24);
          subject = '24 hours in — your SignalTrue dashboard is still empty';
        } else {
          continue; // Too early
        }

        // Check if already sent
        const alreadySent = await ReminderEmail.wasAlreadySent(user.email, reminderType);
        if (alreadySent) {
          results.alreadySent++;
          continue;
        }
        results.eligibleReminders++;
        if (results.dryRun) continue;

        // Send the appropriate reminder
        const result = await sendFunction(user);

        if (!result.success) {
          results.errors.push({ reminderType, error: 'provider_unconfirmed' });
          continue;
        }
        results.providerAccepted++;
        await ReminderEmail.recordSent({
          recipientEmail: user.email,
          userId: user._id,
          orgId: user.orgId,
          reminderType,
          subject,
          emailId: result.emailId,
        });

        // Track which type was sent
        if (reminderType === 'new-user-followup-24h') results.followupsSent24h++;
        else if (reminderType === 'new-user-followup-48h') results.followupsSent48h++;
        else if (reminderType === 'user-week2') results.userWeek2Sent++;
        else if (reminderType === 'user-week3') results.userWeek3Sent++;
      } catch (err) {
        results.errors.push({ scope: 'user', error: err.name });
      }
    }

    // ========================================
    // IT ADMIN REMINDERS
    // ========================================
    const pendingITInvites = await Invite.find({
      role: 'it_admin',
      orgId: { $in: pending },
      expiry: { $gt: new Date() },
      status: 'pending',
      createdAt: { $lt: fortyEightHoursAgo },
    });

    results.invitesChecked = pendingITInvites.length;
    for (const invite of pendingITInvites) {
      try {
        const daysSinceInvite = Math.floor(
          (Date.now() - new Date(invite.createdAt).getTime()) / (1000 * 60 * 60 * 24)
        );

        let reminderType;
        let sendFunction;
        let subject;
        const setupUrl = `https://www.signaltrue.ai/onboarding?token=${invite.token}`;
        const itAdminName = invite.email.split('@')[0];

        if (daysSinceInvite >= 14) {
          // Week 3 - Final escalation
          reminderType = 'it-admin-week3';
          sendFunction = () =>
            sendITAdminWeek3Reminder(invite.email, itAdminName, invite.inviterName, setupUrl, invite.orgId);
          subject = 'SignalTrue is not active in your organization';
        } else if (daysSinceInvite >= 7) {
          // Week 2
          reminderType = 'it-admin-week2';
          sendFunction = () =>
            sendITAdminWeek2Reminder(invite.email, itAdminName, invite.inviterName, setupUrl, invite.orgId);
          subject = 'Integration setup still pending';
        } else if (daysSinceInvite >= 2) {
          // 48h urgent
          reminderType = 'it-admin-followup-48h';
          sendFunction = () =>
            sendITAdminUrgentReminder(invite.email, itAdminName, invite.inviterName, setupUrl, invite.orgId);
          subject = 'Urgent: Teams waiting for SignalTrue data — complete setup';
        } else {
          continue;
        }

        // Check if already sent
        const alreadySent = await ReminderEmail.wasAlreadySent(invite.email, reminderType);
        if (alreadySent) {
          results.alreadySent++;
          continue;
        }
        results.eligibleReminders++;
        if (results.dryRun) continue;

        const result = await sendFunction();

        if (!result.success) {
          results.errors.push({ reminderType, error: 'provider_unconfirmed' });
          continue;
        }
        results.providerAccepted++;
        await ReminderEmail.recordSent({
          orgId: invite.orgId,
          recipientEmail: invite.email,
          reminderType,
          subject,
          emailId: result.emailId,
          invitedBy: { name: invite.inviterName },
        });

        if (reminderType === 'it-admin-followup-48h') results.itAdminFollowups++;
        else if (reminderType === 'it-admin-week2') results.itAdminWeek2Sent++;
        else if (reminderType === 'it-admin-week3') results.itAdminWeek3Sent++;
      } catch (err) {
        results.errors.push({ scope: 'invite', error: err.name });
      }
    }

    console.log('[Reminder Cron] Results:', results);
    res.status(results.errors.length ? 502 : 200).json({
      success: !results.errors.length,
      message: 'Follow-up check complete',
      results,
    });
  } catch (error) {
    console.error('[Reminder Cron] Error:', error);
    res.status(500).json({ message: error.message });
  }
});

/**
 * GET /api/reminders/stats
 * Get reminder email statistics
 */
router.get('/stats', verifyCronSecret, async (req, res) => {
  try {
    const stats = await ReminderEmail.aggregate([
      {
        $group: {
          _id: '$reminderType',
          count: { $sum: 1 },
          lastSent: { $max: '$sentAt' },
        },
      },
    ]);

    const totalSent = await ReminderEmail.countDocuments({ status: 'sent' });
    const last24h = await ReminderEmail.countDocuments({
      sentAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
    });

    res.json({
      totalSent,
      last24Hours: last24h,
      byType: stats,
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

/**
 * POST /api/reminders/send-test
 * Send a test reminder email (for debugging)
 */
router.post('/send-test', verifyCronSecret, async (req, res) => {
  try {
    const { email, type } = req.body;

    if (!email || !type) {
      return res.status(400).json({ message: 'Email and type required' });
    }

    let result;
    const testUser = {
      _id: 'test123',
      email,
      name: email.split('@')[0],
    };

    switch (type) {
      case 'new-user':
        const { sendNewUserReminder } = await import('../services/reminderEmailService.js');
        result = await sendNewUserReminder(testUser);
        break;
      case 'followup':
        result = await sendUserFollowUpReminder(testUser, 24);
        break;
      case 'user-week2':
        result = await sendUserWeek2Reminder(testUser);
        break;
      case 'user-week3':
        result = await sendUserWeek3Reminder(testUser);
        break;
      case 'it-admin':
        const { sendITAdminReminder } = await import('../services/reminderEmailService.js');
        result = await sendITAdminReminder(
          email,
          'Test Admin',
          'HR Manager',
          'https://www.signaltrue.ai/integrations'
        );
        break;
      case 'it-admin-urgent':
        result = await sendITAdminUrgentReminder(
          email,
          'Test Admin',
          'HR Manager',
          'https://www.signaltrue.ai/integrations'
        );
        break;
      case 'it-admin-week2':
        result = await sendITAdminWeek2Reminder(
          email,
          'Test Admin',
          'HR Manager',
          'https://www.signaltrue.ai/integrations'
        );
        break;
      case 'it-admin-week3':
        result = await sendITAdminWeek3Reminder(
          email,
          'Test Admin',
          'HR Manager',
          'https://www.signaltrue.ai/integrations'
        );
        break;
      default:
        return res.status(400).json({
          message: 'Invalid type. Use: it-admin, it-admin-urgent, it-admin-week2, it-admin-week3',
        });
    }

    res.json({ success: result.success, result });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

export default router;
