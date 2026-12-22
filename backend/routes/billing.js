import express from 'express';
import { createHash } from 'node:crypto';
import { stripeClient as getStripe, products, checkoutEnabled } from '../services/stripeBilling.js';
import { accountAccess } from '../services/organisationAccess.js';
import { authenticateToken, requireCurrentUserRoles } from '../middleware/auth.js';
import Analytics from '../models/analytics.js';

const router = express.Router();

router.post(
  '/billing/create-checkout-session',
  authenticateToken,
  requireCurrentUserRoles(['master_admin', 'admin', 'hr_admin', 'org_admin', 'executive']),
  async (req, res) => {
    try {
      const stripe = getStripe();
      if (!stripe) {
        return res.status(503).json({ message: 'Billing not configured. Set STRIPE_SECRET_KEY.' });
      }

      if (!checkoutEnabled())
        return res
          .status(409)
          .json({ message: 'Your preview is free. Paid subscriptions are arranged separately.' });
      const { plan } = req.body || {};
      const priceId = products().find((p) => p.key === plan)?.price;
      if (!priceId) return res.status(400).json({ message: 'Unavailable subscription plan.' });

      // Per-manager plans bill by the number of monitored managers (OrgUnit).
      let quantity = 1;
      if (plan === 'per_manager') {
        const { default: OrgUnit } = await import('../models/orgUnit.js');
        const managerCount = await OrgUnit.countDocuments({
          orgId: req.user.orgId,
          isManager: true,
          effectiveTo: null,
        });
        if (!managerCount) return res.status(409).json({ message: 'No active managers to bill.' });
        quantity = managerCount;
      }

      // Get user's org info
      const { default: Organization } = await import('../models/organizationModel.js');
      const org = await Organization.findById(req.user.orgId);

      if (!org || org.lifecycleStatus === 'retired') return res.sendStatus(403);
      if (accountAccess(org).isPilot)
        return res.status(409).json({ message: 'Your pilot is free.' });
      if (
        org.stripeSubscriptionId &&
        !['canceled', 'incomplete_expired'].includes(org.subscription.status)
      )
        return res.status(409).json({ message: 'Use the billing portal for this subscription.' });
      // Create or get customer
      let customerId = org?.stripeCustomerId;
      if (!customerId) {
        const customer = await stripe.customers.create(
          {
            email: req.user.email,
            name: org?.name || req.user.name,
            metadata: {
              orgId: req.user.orgId?.toString() || '',
              orgSlug: org?.slug || '',
            },
          },
          { idempotencyKey: 'customer-' + String(org._id) }
        );
        customerId = customer.id;

        // Save customer ID to org
        if (org) {
          await Organization.findByIdAndUpdate(org._id, { stripeCustomerId: customerId });
        }
      }

      const idempotencyKey = [
        'subscribe',
        String(org._id),
        priceId,
        quantity,
        Math.floor(Date.now() / 1800000),
      ].join('-');
      const session = await stripe.checkout.sessions.create(
        {
          customer: customerId,
          mode: 'subscription',
          allow_promotion_codes: true,
          integration_identifier:
            'signaltrue_workspace_' +
            Array.from(createHash('sha256').update(idempotencyKey).digest().subarray(0, 8), (n) =>
              String.fromCharCode(97 + (n % 26))
            ).join(''),
          line_items: [{ price: priceId, quantity }],
          metadata: {
            plan: String(plan),
            orgSlug: org?.slug || '',
            orgId: req.user.orgId?.toString() || '',
          },
          subscription_data: {
            metadata: {
              plan: String(plan),
              orgSlug: org?.slug || '',
              orgId: req.user.orgId?.toString() || '',
            },
          },
          success_url: `${process.env.FRONTEND_URL || 'https://signaltrue.ai'}/dashboard?payment=success`,
          cancel_url: `${process.env.FRONTEND_URL || 'https://signaltrue.ai'}/pricing?payment=cancelled`,
        },
        { idempotencyKey }
      );

      Analytics.create({
        eventName: 'checkout_started',
        payload: {
          plan: String(plan),
          organizationId: req.user.orgId?.toString() || '',
          checkoutSessionId: session.id,
          timestamp: new Date().toISOString(),
        },
      }).catch((error) => console.error('Checkout analytics error:', error.message));

      return res.json({ url: session.url, sessionId: session.id });
    } catch (err) {
      console.error('Stripe checkout error:', err.type || err.name);
      return res.status(500).json({ message: 'Billing is unavailable. Please try again later.' });
    }
  }
);

/**
 * POST /api/billing/portal-session
 * Creates Stripe Customer Portal for managing subscription
 */
router.post(
  '/billing/portal-session',
  authenticateToken,
  requireCurrentUserRoles(['master_admin', 'admin', 'hr_admin', 'org_admin', 'executive']),
  async (req, res) => {
    try {
      const stripe = getStripe();
      if (!stripe) {
        return res.status(503).json({ message: 'Billing not configured.' });
      }

      const { default: Organization } = await import('../models/organizationModel.js');
      const org = await Organization.findById(req.user.orgId);

      if (!org?.stripeCustomerId || org.lifecycleStatus === 'retired') {
        return res.status(400).json({ message: 'No billing account found. Subscribe first.' });
      }

      const session = await stripe.billingPortal.sessions.create({
        customer: org.stripeCustomerId,
        return_url: `${process.env.FRONTEND_URL || 'https://signaltrue.ai'}/dashboard`,
      });

      return res.json({ url: session.url });
    } catch (err) {
      console.error('Stripe portal error:', err.type || err.name);
      return res.status(500).json({ message: 'Billing is unavailable. Please try again later.' });
    }
  }
);

/**
 * GET /api/billing/status
 * Get current subscription status for the user's org
 */
router.get('/billing/status', authenticateToken, requireCurrentUserRoles(), async (req, res) => {
  try {
    const { default: Organization } = await import('../models/organizationModel.js');
    const org = await Organization.findById(req.user.orgId);

    if (!org) return res.sendStatus(404);
    res.json({
      ...accountAccess(org),
      checkoutEnabled: checkoutEnabled() && !accountAccess(org).isPilot,
      billingPortalAvailable: !!org.stripeCustomerId && org.lifecycleStatus !== 'retired',
    });
  } catch (err) {
    console.error('Billing status error:', err.type || err.name);
    return res.status(500).json({ message: 'Billing is unavailable. Please try again later.' });
  }
});

export default router;
