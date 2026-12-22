// Access depends on dated grants or a verified subscription. Organisation
// defaults (active, free) are not evidence of an open trial or a payment.
export function accountAccess(org, now = new Date()) {
  const valid = (grant) =>
    grant?.isActive === true &&
    !grant.revokedAt &&
    (!grant.startDate || new Date(grant.startDate) <= now) &&
    new Date(grant.endDate) > now;
  const eligible = !!org && org.lifecycleStatus !== 'retired';
  const sub = org?.subscription;
  const paid =
    eligible &&
    !!org.stripeSubscriptionId &&
    !!org.subscriptionPlanId &&
    sub?.status === 'active' &&
    (!sub.expiresAt || new Date(sub.expiresAt) > now);
  const pilot = eligible && valid(org.pilot);
  const trial = eligible && !pilot && !paid && valid(org.trial) && !org.trial.convertedToPaid;
  const state = !eligible
    ? 'retired'
    : paid
      ? 'paid'
      : pilot
        ? 'pilot'
        : trial
          ? 'trial'
          : 'expired';
  const end = pilot ? org.pilot.endDate : trial ? org.trial.endDate : null;
  return {
    state,
    plan: paid ? org.subscriptionPlanId : state,
    status: paid || pilot || trial ? 'active' : 'inactive',
    hasActiveSubscription: paid,
    isPilot: pilot,
    isTrialActive: trial,
    canAccessFeatures: paid || pilot || trial,
    trialEndDate: end,
    trialDaysRemaining: end ? Math.ceil((+new Date(end) - now) / 86400000) : 0,
  };
}
export const accessFields =
  'lifecycleStatus stripeSubscriptionId subscriptionPlanId subscription pilot trial';
export async function eligibleIds() {
  const { default: Organization } = await import('../models/organizationModel.js');
  const orgs = await Organization.find({ lifecycleStatus: { $ne: 'retired' } })
    .select(accessFields)
    .lean();
  return orgs.filter((org) => accountAccess(org).canAccessFeatures).map((org) => org._id);
}
export function hasMeasurements(snapshot, rolling) {
  if (rolling)
    return !!snapshot?.groups
      ?.find((g) => g.key === 'organisation')
      ?.metrics?.some(
        (m) => Number.isFinite(m.current) && !['unavailable', 'review'].includes(m.status)
      );
  return snapshot?.coverage?.mappedEvents > 0 && snapshot?.coverage?.readyTeams > 0;
}
