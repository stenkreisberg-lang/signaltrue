import Stripe from 'stripe';
import Organization from '../models/organizationModel.js';
import Analytics from '../models/analytics.js';

export function stripeClient() {
  const key = process.env.STRIPE_SECRET_KEY;
  return key ? new Stripe(key, { maxNetworkRetries: 2, timeout: 10000 }) : null;
}
export function checkoutEnabled(env = process.env) {
  // Free preview and existing pilots never initiate a subscription implicitly.
  return (
    env.SIGNALTRUE_PAID_CHECKOUT_ENABLED === 'true' &&
    !!env.STRIPE_SECRET_KEY &&
    !!env.STRIPE_WEBHOOK_SECRET
  );
}
export function products(env = process.env) {
  return [
    { key: 'visibility', plan: 'team', price: env.STRIPE_PRICE_VISIBILITY },
    { key: 'interpretation', plan: 'leadership', price: env.STRIPE_PRICE_INTERPRETATION },
    { key: 'per_manager', plan: 'team', price: env.STRIPE_PRICE_PER_MANAGER },
  ].filter((p) => p.price?.startsWith('price_'));
}
const idOf = (value) => (typeof value === 'string' ? value : value?.id);
const terminal = new Set(['canceled', 'incomplete_expired']);
const checkoutEvents = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
]);
const invoiceEvents = new Set(['invoice.paid', 'invoice.payment_failed']);
const subEvents = new Set([
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
]);

export function subscriptionPatch(sub, prices, event, invoice) {
  const items = sub.items?.data || [];
  const matches = prices.filter((p) => p.price === idOf(items[0]?.price));
  if (items.length !== 1 || matches.length !== 1 || !sub.id) return null;
  const price = matches[0];
  const paid = sub.status === 'active' && invoice?.status === 'paid';
  const endsAt =
    sub.cancel_at ||
    (sub.cancel_at_period_end ? items[0].current_period_end || sub.current_period_end : null);
  const fields = {
    stripeSubscriptionId: sub.id,
    stripeLastEventId: event.id,
    stripeLastEventTime: event.created,
    subscriptionPlanId: paid ? price.plan : null,
    'subscription.plan': paid ? price.plan : 'free',
    'subscription.status': paid
      ? 'active'
      : sub.status === 'active'
        ? 'pending_payment'
        : sub.status,
    'subscription.expiresAt': endsAt ? new Date(endsAt * 1000) : null,
  };
  if (paid) fields['trial.convertedToPaid'] = true;
  return fields;
}

// Reconcile against current Stripe state, including on late or repeated events.
// Never create an organisation from a Checkout session, slug or customer email.
export async function reconcileStripe(event, stripe, orgs = Organization, analytics = Analytics) {
  const obj = event.data.object,
    customer = idOf(obj.customer);
  if (!customer) return 'unrelated';
  if (event.type === 'payment_method.attached' && obj.card) {
    await orgs.updateOne(
      { stripeCustomerId: customer, lifecycleStatus: { $ne: 'retired' } },
      {
        $set: {
          'paymentMethod.last4': obj.card.last4,
          'paymentMethod.brand': obj.card.brand,
          'paymentMethod.expiryMonth': obj.card.exp_month,
          'paymentMethod.expiryYear': obj.card.exp_year,
        },
        $unset: { 'paymentMethod.expiryReminderSent': 1 },
      }
    );
    return 'card';
  }
  const checkout = checkoutEvents.has(event.type);
  if (checkout && obj.mode !== 'subscription') return 'unrelated';
  const subId = subEvents.has(event.type)
    ? obj.id
    : checkout
      ? idOf(obj.subscription)
      : invoiceEvents.has(event.type)
        ? idOf(obj.parent?.subscription_details?.subscription || obj.subscription)
        : null;
  if (!subId) return 'unrelated';
  const sub = await stripe.subscriptions.retrieve(subId, { expand: ['latest_invoice'] });
  if (idOf(sub.customer) !== customer || sub.id !== subId || sub.livemode !== event.livemode)
    throw new Error('Stripe subscription scope mismatch');
  const orgId = sub.metadata?.orgId || (checkout && obj.metadata?.orgId);
  if (!orgId || !/^[a-f0-9]{24}$/i.test(orgId)) return 'unrelated';
  if (checkout && obj.metadata?.orgId !== orgId) throw new Error('Checkout scope mismatch');
  const filter = { _id: orgId, stripeCustomerId: customer, lifecycleStatus: { $ne: 'retired' } };
  const org = await orgs
    .findOne(filter)
    .select('stripeSubscriptionId stripeLastEventTime stripeLastEventId subscription')
    .lean();
  if (!org) return 'unmatched';
  const old = org.stripeSubscriptionId;
  if (old && old !== subId && (!terminal.has(org.subscription?.status) || terminal.has(sub.status)))
    return 'different_subscription';
  if (org.stripeLastEventTime > event.created) return 'older_event';
  const patch = subscriptionPatch(sub, products(), event, sub.latest_invoice);
  if (!patch) throw new Error('Unknown Stripe subscription price');
  if (org.stripeLastEventId !== event.id) {
    const changed = await orgs.updateOne(
      {
        ...filter,
        stripeSubscriptionId: old || null,
        stripeLastEventId: org.stripeLastEventId || null,
      },
      { $set: patch },
      { runValidators: true }
    );
    if (!changed.matchedCount) throw new Error('Concurrent subscription update');
  }
  if (patch.subscriptionPlanId) {
    await analytics.updateOne(
      { dedupeKey: 'subscription:' + sub.id },
      {
        $setOnInsert: {
          eventName: 'subscription_started',
          payload: {
            subscriptionId: sub.id,
            organizationId: orgId,
            plan: patch.subscriptionPlanId,
            timestamp: new Date(event.created * 1000).toISOString(),
          },
        },
      },
      { upsert: true }
    );
  }
  return 'reconciled';
}

// Non-mutating deployment diagnostic. Never emit key material, customer or invoice data.
export async function billingCheck() {
  const stripe = stripeClient();
  const result = {
    client: !!stripe,
    signingSecret: !!process.env.STRIPE_WEBHOOK_SECRET,
    checkout: checkoutEnabled(),
  };
  if (!stripe) return result;
  try {
    const prices = products();
    result.prices = (
      await Promise.all(
        prices.map(async (p) => {
          const price = await stripe.prices.retrieve(p.price);
          return price.active && price.recurring?.interval === 'month' ? p.key : null;
        })
      )
    ).filter(Boolean);
    const configs = await stripe.billingPortal.configurations.list({ active: true, limit: 10 });
    result.portal = configs.data.some((p) => p.is_default);
    const hooks = await stripe.webhookEndpoints.list({ limit: 50 });
    result.endpoint = hooks.data.some(
      (h) =>
        h.status === 'enabled' &&
        h.url === 'https://signaltrue-backend-frankfurt.onrender.com/api/stripe/webhook'
    );
  } catch (err) {
    result.checkError = err.type || 'configuration_unverified';
  }
  return result;
}
