import ManagerInvitation from '../models/managerInvitation.js';
import ReminderEmail from '../models/reminderEmail.js';
import WeeklyBriefDispatch from '../models/weeklyBriefDispatch.js';
import ManagerReportDelivery from '../models/managerReportDelivery.js';
/**
 * Email delivery/engagement webhook (Resend).
 *
 * Turns "we sent it" into "it was delivered, opened, clicked, or bounced".
 * Without this, a brief nobody reads is indistinguishable from one that was
 * read and found unhelpful — which are opposite problems.
 *
 * Mounted with express.raw so the exact bytes are available for signature
 * verification. Requires RESEND_WEBHOOK_SECRET; without it the endpoint
 * rejects everything rather than trusting unsigned input.
 */
import express from 'express';
import crypto from 'crypto';
import EmailEvent from '../models/emailEvent.js';

const router = express.Router();

// Resend signs with Svix: base64 HMAC-SHA256 over "<id>.<timestamp>.<body>".
function verifySignature(req, rawBody) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return { ok: false, reason: 'RESEND_WEBHOOK_SECRET is not configured' };

  const id = req.headers['svix-id'];
  const timestamp = req.headers['svix-timestamp'];
  const signatureHeader = req.headers['svix-signature'];
  if (!id || !timestamp || !signatureHeader) {
    return { ok: false, reason: 'missing signature headers' };
  }

  // Reject stale deliveries so a captured request cannot be replayed later.
  const ageSeconds = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (!Number.isFinite(ageSeconds) || ageSeconds > 300) {
    return { ok: false, reason: 'timestamp outside tolerance' };
  }

  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = crypto
    .createHmac('sha256', key)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest('base64');

  // The header may carry several space-separated "v1,<signature>" values.
  const provided = String(signatureHeader)
    .split(' ')
    .map((part) => part.split(',')[1])
    .filter(Boolean);

  const expectedBuffer = Buffer.from(expected);
  const matches = provided.some((candidate) => {
    const candidateBuffer = Buffer.from(candidate);
    return (
      candidateBuffer.length === expectedBuffer.length &&
      crypto.timingSafeEqual(candidateBuffer, expectedBuffer)
    );
  });

  return matches ? { ok: true } : { ok: false, reason: 'signature mismatch' };
}

const EVENT_MAP = {
  'email.sent': 'sent',
  'email.delivered': 'delivered',
  'email.delivery_delayed': 'delivery_delayed',
  'email.opened': 'opened',
  'email.clicked': 'clicked',
  'email.bounced': 'bounced',
  'email.complained': 'complained',
  'email.failed': 'failed',
};

function hashRecipient(email) {
  if (!email) return null;
  return crypto.createHash('sha256').update(String(email).toLowerCase()).digest('hex').slice(0, 32);
}

router.post('/resend', async (req, res) => {
  const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body);

  const verification = verifySignature(req, rawBody);
  if (!verification.ok) {
    console.warn(`[EmailWebhook] Rejected delivery: ${verification.reason}`);
    return res.status(401).json({ received: false });
  }

  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return res.status(400).json({ received: false });
  }

  const event = EVENT_MAP[payload?.type];
  if (!event) {
    // Unknown event types are acknowledged so the provider stops retrying.
    return res.json({ received: true, ignored: payload?.type || 'unknown' });
  }

  try {
    const data = payload.data || {};
    const tags = Array.isArray(data.tags)
      ? Object.fromEntries(data.tags.map((t) => [t.name, t.value]))
      : data.tags || {};
    const providerMessageId = data.email_id || data.id || null;
    const providerEventId = req.headers['svix-id'];
    const recipient = Array.isArray(data.to) ? data.to[0] : data.to;
    const dispatch = providerMessageId
      ? await WeeklyBriefDispatch.findOne({ providerMessageId }).select('_id orgId').lean()
      : null;
    const manager =
      providerMessageId && !dispatch
        ? await ManagerReportDelivery.findOne({ providerMessageId }).select('_id orgId').lean()
        : null;
    // Tags cover the race where the provider delivers before the send
    // returns. Prefer the persisted receipt to tags when one exists.
    const unlinked = providerMessageId && !dispatch && !manager;
    const invitation = unlinked
      ? await ManagerInvitation.findOne({ providerMessageId }).select('_id orgId').lean()
      : null;
    const reminder =
      unlinked && !invitation && !tags.org_id && (!tags.email_type || tags.category === 'reminder')
        ? await ReminderEmail.findOne({ emailId: providerMessageId })
            .select('orgId reminderType')
            .lean()
        : null;
    const emailType = dispatch
      ? String(dispatch._id).startsWith('monthly:')
        ? 'monthly-report'
        : 'weekly-brief'
      : manager
        ? 'manager-weekly-digest'
        : invitation
          ? 'manager-invitation'
          : tags.email_type || reminder?.reminderType || tags.type || null;
    const orgId =
      dispatch?.orgId ||
      manager?.orgId ||
      invitation?.orgId ||
      reminder?.orgId ||
      (/^[a-f0-9]{24}$/i.test(tags.org_id) ? tags.org_id : null);
    await EmailEvent.updateOne(
      { providerEventId },
      {
        $setOnInsert: {
          providerEventId,
          providerMessageId,
          recipientHash: hashRecipient(recipient),
          event,
          occurredAt: payload.created_at ? new Date(payload.created_at) : new Date(),
        },
        $set: { emailType, orgId },
      },
      { upsert: true, runValidators: true }
    );
    const inviteId = invitation?._id || tags.invitation_id;
    if (
      emailType === 'manager-invitation' &&
      event === 'delivered' &&
      orgId &&
      providerMessageId &&
      /^[a-f0-9]{24}$/i.test(String(inviteId))
    ) {
      await ManagerInvitation.updateOne(
        {
          _id: inviteId,
          orgId,
          deliveredAt: null,
          $or: [{ providerMessageId }, { providerMessageId: null }],
        },
        {
          $set: {
            providerMessageId,
            deliveredAt: payload.created_at ? new Date(payload.created_at) : new Date(),
          },
        }
      );
    }
    if (manager && ['delivered', 'bounced'].includes(event)) {
      await ManagerReportDelivery.updateOne(
        {
          _id: manager._id,
          status: { $in: event === 'delivered' ? ['sent'] : ['sent', 'delivered'] },
        },
        { $set: { status: event } }
      );
    }
  } catch (error) {
    console.error('[EmailWebhook] Event persistence failed', error.name);
    return res.status(503).json({ received: false });
  }

  res.json({ received: true });
});

export default router;
