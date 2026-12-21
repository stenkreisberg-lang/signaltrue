// Release a single, disjoint employee partition. A manager is never counted
// as an employee of a department. Avoid exposing a small residual by subtraction.
const keys = ['meeting_hours', 'focus_time', 'after_hours', 'email_after_hours'];
const metric = (row, key) => row?.metrics.find((m) => m.key === key);
function observed(row, key, minimum) {
  const m = metric(row, key);
  return (
    Number.isFinite(m?.current) &&
    ['comparable', 'different_coverage'].includes(m.status) &&
    m.contributors >= minimum &&
    !m.points.at(-1)?.flagged
  );
}
export function comparisonRows(org, leaders, employees, teams, minimum) {
  const roles = [],
    departments = teams.map((t) => ({ name: t.name, values: {} }));
  for (const key of keys) {
    if (!observed(org, key, minimum)) continue;
    const total = metric(org, key);
    const split =
      [leaders, employees].every((r) => observed(r, key, minimum)) &&
      metric(leaders, key).contributors + metric(employees, key).contributors ===
        total.contributors;
    if (split) {
      roles.push({
        key,
        unit: total.unit,
        managers: metric(leaders, key).current,
        employees: metric(employees, key).current,
        organisation: total.current,
      });
    }
    // Email and message rates have small numerators. Do not cross-tabulate
    // department rates alongside the leadership split.
    if (!['meeting_hours', 'focus_time'].includes(key)) continue;
    const base = metric(employees, key);
    if (!observed(employees, key, minimum) || (!split && base.contributors !== total.contributors))
      continue;
    const allowed = teams.map((t) => (observed(t, key, minimum) ? metric(t, key) : null));
    const remaining = base.contributors - allowed.reduce((n, m) => n + (m?.contributors || 0), 0);
    if (remaining < 0) continue;
    if (remaining > 0 && remaining < minimum) {
      const smallest = allowed.filter(Boolean).sort((a, b) => a.contributors - b.contributors)[0];
      if (smallest) allowed[allowed.indexOf(smallest)] = null;
    }
    allowed.forEach((m, index) => {
      if (m) departments[index].values[key] = m.current;
    });
  }
  return { roles, departments: departments.filter((d) => Object.keys(d.values).length) };
}

// Carry forward only a previously issued recommendation. Never print notes,
// personal identifiers or a claimed outcome for an unconfirmed action.
export function followUp(previous, current, minimum, locale) {
  const group = previous?.payload?.groups?.find(
    (g) => g.key === (current.key === 'team' ? 'team' : 'organisation')
  );
  if (
    !group ||
    group.protectedMinimum < minimum ||
    !group.protectedMinimum ||
    previous.payload.locale !== locale ||
    !group.plan
  )
    return null;
  const { key, action } = group.plan;
  const now = metric(current, key),
    before = metric(group, key);
  const match =
    now?.status === 'comparable' &&
    Number.isFinite(now.previous) &&
    before?.current === now.previous &&
    before?.contributors === now.contributors &&
    before?.unit === now.unit &&
    JSON.stringify(before.sources) === JSON.stringify(now.sources) &&
    before?.basisKey &&
    before.basisKey === now.previousBasisKey &&
    now.contributors >= minimum &&
    Number.isFinite(now.current);
  const result = { action, key, status: previous.actionStatus || 'unconfirmed' };
  if (!match) return result;
  const delta = Math.round((now.current - now.previous) * 10) / 10;
  if (result.status === 'started') {
    result.goalMet =
      key === 'focus_time' ? delta >= 1.5 : key === 'meeting_hours' ? delta <= -0.5 : delta < 0;
  }
  return { ...result, before: now.previous, after: now.current, unit: now.unit };
}
