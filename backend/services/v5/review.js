import { registry, round, version } from './metrics.js';
export function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s[Math.floor(s.length / 2)] + s[Math.floor((s.length - 1) / 2)]) / 2 : null;
}
export function compare(key, rows, options = {}, fixed = null) {
  const current = rows.at(-1),
    m = registry[key],
    settings = options.effects?.[key] || {};
  const result = {
    key,
    status: 'insufficient',
    value: current?.value ?? null,
    quality: current?.quality,
    period: current?.end,
    condition: false,
    comparable: 0,
    version,
  };
  if (!Number.isFinite(current?.value)) return result;
  const series = [];
  for (const point of [...rows].reverse()) {
    if (
      !Number.isFinite(point.value) ||
      point.cohort !== current.cohort ||
      (series.length && +new Date(point.end) !== +new Date(series[0].start))
    )
      break;
    series.unshift(point);
  }
  result.comparable = series.length - 1;
  result.interrupted = series.length < rows.length;
  result.series = series.slice(-26).map(({ start, end, value }) => ({ start, end, value }));
  if (fixed && fixed.cohort !== current.cohort)
    return { ...result, status: 'insufficient', invalid: true };
  const recent = series.slice(-3);
  const target = options.targets?.[key];
  if (
    Number.isFinite(target?.value) &&
    recent.length === 3 &&
    recent.every((p) =>
      target.direction === 'below' ? p.value < target.value : p.value > target.value
    )
  ) {
    result.condition = true;
    result.target = target;
  }
  const n = Math.min(3, Math.max(1, series.length - 8));
  const history = series.slice(-12 - n, -n);
  if (!fixed && history.length < 8) return { ...result, status: 'establishing' };
  const values = history.map((p) => p.value);
  const center = fixed?.center ?? median(values);
  const mad = fixed?.mad ?? median(values.map((v) => Math.abs(center - v)));
  const baseline = fixed || {
    center,
    mad,
    start: history[0].start,
    end: history.at(-1).end,
    n: history.length,
    cohort: current.cohort,
    limit: Math.max(
      settings.absolute ?? m.absolute,
      center * (settings.relative ?? m.relative),
      3 * 1.4826 * mad
    ),
  };
  const delta = current.value - center;
  const hits = recent
    .slice(-n)
    .filter(
      (p) =>
        Math.sign(p.value - center) === Math.sign(delta) &&
        Math.abs(p.value - center) >= baseline.limit
    ).length;
  return {
    ...result,
    baseline,
    delta: round(delta),
    relative: center === 0 ? null : round((100 * delta) / center),
    status: Math.abs(delta) < baseline.limit ? 'stable' : hits >= 2 ? 'persistent' : 'change',
  };
}
export const choices = {
  novelty: ['known', 'suspected', 'new', 'unsure'],
  interpretation: ['temporary', 'concern', 'none', 'misleading', 'investigate'],
  decision: ['none', 'discuss', 'investigate', 'ongoing', 'new'],
  context: [
    'deadline',
    'incident',
    'staffing',
    'restructure',
    'project',
    'flex',
    'tools',
    'holiday',
    'other',
  ],
  method: ['discussion', 'questionnaire', 'occupational'],
  conclusion: ['confirmed', 'explained', 'unresolved', 'misleading'],
  template: [
    'meetings',
    'ownership',
    'approvals',
    'async',
    'distribution',
    'capacity',
    'protect',
    'expectations',
    'priorities',
    'handover',
    'custom',
  ],
  owner: ['manager', 'hr', 'leadership', 'team'],
  direction: ['up', 'down'],
  outcome: ['continue', 'change', 'stop', 'complete'],
};
function check(ok) {
  if (!ok) throw new Error('Invalid review');
}
const pick = (data, key) => {
  check(choices[key]?.includes(data[key]));
  return data[key];
};
function note(value) {
  if (!value) return '';
  check(typeof value === 'string' && value.length <= 180 && !/[<>@\r\n]|\d{6}/.test(value));
  return value.trim();
}
function iso(day) {
  check(
    typeof day === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(day) &&
      Number.isFinite(Date.parse(day)) &&
      new Date(day).toISOString().slice(0, 10) === day
  );
  return day;
}
export function revise(previous, input, role, rows, now = new Date()) {
  check(
    ['manager', 'hr'].includes(role) &&
      previous.status !== 'closed' &&
      rows.at(-1)?.cohort === previous.baseline.cohort
  );
  const c = global.structuredClone(previous),
    { type } = input;
  const audit = { type, role, at: now };
  if (type === 'review') {
    const feedback = { role, at: now };
    for (const key of ['novelty', 'interpretation', 'decision']) feedback[key] = pick(input, key);
    if (input.context) feedback.context = pick(input, 'context');
    if (input.notes) feedback.notes = note(input.notes);
    for (const [key, min, max] of [
      ['useful', 1, 5],
      ['minutes', 0, 120],
    ]) {
      if (input[key] != null) {
        check(Number.isInteger(input[key]) && input[key] >= min && input[key] <= max);
        feedback[key] = input[key];
      }
    }
    c.feedback = feedback;
    c.firstFeedback ??= feedback;
    audit.feedback = feedback;
    if (!c.action && !c.independent) c.status = 'review';
  } else if (type === 'consult') {
    c.consultation = audit.method = pick(input, 'method');
    c.consultedAt = now;
  } else if (type === 'independent') {
    check(role === 'hr');
    const conclusion = pick(input, 'conclusion');
    c.independent = { conclusion, at: now };
    audit.conclusion = conclusion;
    if (!c.action)
      c.status =
        conclusion === 'confirmed'
          ? 'confirmed'
          : conclusion === 'explained'
            ? 'explained'
            : 'review';
  } else if (type === 'action') {
    check(!c.action && c.feedback);
    const start = iso(input.start),
      review = iso(input.review);
    check(start >= now.toISOString().slice(0, 10) && review > start);
    const template = pick(input, 'template'),
      description = note(input.description);
    check(template !== 'custom' || description.length >= 5);
    const pre = rows.slice(-4);
    check(
      pre.length === 4 &&
        pre.every((r) => Number.isFinite(r.value) && r.cohort === c.baseline.cohort)
    );
    c.action = {
      template,
      description,
      owner: pick(input, 'owner'),
      direction: pick(input, 'direction'),
      start,
      review,
      pre: pre.map(({ value, start, end }) => ({ value, start, end })),
      reason: c.feedback.interpretation,
      created: now,
    };
    audit.action = c.action;
    c.status = 'action';
  } else if (type === 'close') {
    check(c.independent || c.action);
    if (c.action) {
      check(now >= new Date(c.action.review));
      c.action.operational = note(input.operational);
      c.action.outcome = audit.outcome = pick(input, 'outcome');
    }
    c.status = 'closed';
    c.closed = now;
  } else check(false);
  check((c.audit?.length || 0) < 100);
  c.audit = [...(c.audit || []), audit];
  return c;
}
export function evaluate(c, rows, now = new Date()) {
  const a = c.action;
  if (!a) return null;
  const after = rows.filter((p) => p.localStart >= a.start && new Date(p.end) <= now);
  const pre = median(a.pre.map((p) => p.value));
  function check(count) {
    const window = after.slice(0, count);
    if (
      window.some(
        (p, i) =>
          p.cohort !== c.baseline.cohort ||
          (i && +new Date(p.start) !== +new Date(window[i - 1].end))
      )
    )
      return { result: 'invalid' };
    if (window.length < count || window.some((p) => !Number.isFinite(p.value)))
      return { result: 'insufficient' };
    const delta = median(window.map((p) => p.value)) - pre;
    return {
      delta: round(delta),
      result:
        Math.abs(delta) < c.baseline.limit
          ? 'unclear'
          : (a.direction === 'up') === delta > 0
            ? 'improved'
            : 'deteriorated',
    };
  }
  return {
    pre,
    two: check(2),
    four: check(4),
    due: a.review <= now.toISOString().slice(0, 10),
    complete: !!a.outcome,
  };
}
export function validateValue(cases, now = new Date()) {
  const delivered = cases.filter((c) => c.delivered && !c.unflagged);
  const reviewed = delivered.filter((c) => c.firstFeedback);
  const known = reviewed.filter((c) => c.firstFeedback.novelty !== 'unsure');
  const judged = reviewed.filter(
    (c) =>
      c.independent?.conclusion !== 'unresolved' &&
      (c.independent || c.feedback.interpretation !== 'investigate')
  );
  const due = delivered.filter((c) => c.action?.review <= now.toISOString().slice(0, 10));
  const rate = (set, fn) => {
    const count = set.filter(fn).length;
    return {
      count,
      total: set.length,
      percent: set.length ? round((count * 100) / set.length) : null,
    };
  };
  const confirmed = (c) => c.independent?.conclusion === 'confirmed';
  const novel = (c) => c.firstFeedback?.novelty === 'new';
  const rated = reviewed.filter((c) => Number.isInteger(c.feedback.useful));
  const efforts = reviewed.map((c) => c.feedback.minutes).filter(Number.isFinite);
  return {
    response: rate(delivered, (c) => c.firstFeedback),
    missing: rate(delivered, (c) => !c.firstFeedback),
    novelty: rate(known, novel),
    known: rate(known, (c) => c.firstFeedback.novelty === 'known'),
    discovery: rate(
      delivered,
      (c) =>
        novel(c) &&
        confirmed(c) &&
        c.action &&
        c.firstFeedback.decision === 'new' &&
        new Date(c.action.created) >= new Date(c.independent.at)
    ),
    confirmation: rate(judged, confirmed),
    misleading: rate(judged, (c) =>
      c.independent
        ? c.independent.conclusion === 'misleading'
        : c.feedback.interpretation === 'misleading'
    ),
    action: rate(reviewed, (c) => c.action),
    evaluation: rate(due, (c) => c.action.outcome),
    usefulness: rate(rated, (c) => c.feedback.useful >= 4),
    minutes: { median: median(efforts), total: efforts.length },
    controls: rate(
      cases.filter((c) => c.unflagged),
      confirmed
    ),
    leadTime: null,
  };
}
