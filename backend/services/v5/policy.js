// Reviewed exceptions apply only to the V5 engine. Old settings never confer approval.
export function policy(orgId, env = process.env.WORK_DESIGN_V5) {
  try {
    const item = JSON.parse(env || '{}')[String(orgId)];
    if (
      !item ||
      ![item.customerApproval, item.privacyApproval, item.purpose, item.from, item.until].every(
        (value) => typeof value === 'string' && value.trim()
      ) ||
      !(Date.parse(item.from) <= Date.now() && Date.now() < Date.parse(item.until)) ||
      ['reports', 'mail', 'validation', 'controlSample'].some(
        (key) => item[key] !== undefined && typeof item[key] !== 'boolean'
      ) ||
      !['organisation', 'teams'].includes(item.partition)
    )
      return null;
    const floor =
      Number.isSafeInteger(item.floor) &&
      typeof item.smallGroupReview === 'string' &&
      item.smallGroupReview.trim()
        ? Math.max(5, item.floor)
        : 10;
    for (const [key, min, max] of [
      ['gap', 0, 30],
      ['block', 15, 480],
    ]) {
      if (
        item[key] !== undefined &&
        (!Number.isInteger(item[key]) || item[key] < min || item[key] > max)
      )
        return null;
    }
    for (const effect of Object.values(item.effects || {}))
      for (const val of Object.values(effect)) if (!Number.isFinite(val) || val <= 0) return null;
    return { ...item, floor, coverage: Math.min(1, Math.max(0.8, Number(item.coverage) || 0.8)) };
  } catch {
    return null;
  }
}
export function concentrated(values) {
  const total = values.reduce((a, b) => a + b, 0);
  return total > 0 && values.some((v) => v > 0.4 * total);
}
export function privateCell(events, minimum) {
  const weights = new Map();
  for (const e of events) {
    const k = String(e.actorUserId);
    weights.set(
      k,
      (weights.get(k) || 0) +
        (e.eventType === 'meeting' ? Number(e.metadata?.durationMinutes) || 1 : 1)
    );
  }
  return (
    events.length > 0 &&
    (weights.size < minimum || (minimum >= 5 && concentrated([...weights.values()])))
  );
}
export function publishable(report, minimum = 10) {
  if (!report) return report;
  const safe = report.groups.filter(
    (g) => g.key === 'organisation' && g.protectedMinimum >= minimum
  );
  if (safe.length) return { ...report, groups: safe };
  // Legacy archives lack subgroup / complement proof. Keep dates and links, never
  // reconstruct historical values with today's roster or mutate the saved issue.
  const metrics = (report.groups.find((g) => g.key === 'organisation')?.metrics || []).map(
    ({ key, unit, points }) => ({
      key,
      unit,
      current: null,
      previous: null,
      baseline: null,
      points: (points || []).map(({ start, end }) => ({
        start,
        end,
        value: null,
        continuous: false,
      })),
      sources: [],
      contributors: null,
      population: null,
      status: 'unavailable',
    })
  );
  const { calendarExclusions: _diagnostics, calculationCheck: _check, ...base } = report;
  return {
    ...base,
    groups: [{ key: 'organisation', metrics, nextStep: 'verify_coverage' }],
    privacyRestricted: true,
  };
}
