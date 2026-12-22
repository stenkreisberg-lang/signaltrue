import express from 'express';
import { stripeClient, reconcileStripe } from '../services/stripeBilling.js';

const router = express.Router();
export function stripeHandler(client = stripeClient, reconcile = reconcileStripe) {
  return async (req, res) => {
    const stripe = client();
    const secret = process.env.STRIPE_WEBHOOK_SECRET;
    if (!stripe || !secret) return res.sendStatus(503);
    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], secret);
    } catch {
      return res.status(400).json({ error: 'Invalid Stripe signature' });
    }
    try {
      const result = await reconcile(event, stripe);
      if (result === 'unmatched')
        console.warn('[Billing] Unmatched organisation for signed subscription event');
      return res.json({ received: true });
    } catch (error) {
      console.error('[Billing] Subscription reconciliation failed', error.type || error.name);
      return res.status(500).json({ received: false });
    }
  };
}
router.post(['/', '/stripe/webhook'], stripeHandler());
export default router;
