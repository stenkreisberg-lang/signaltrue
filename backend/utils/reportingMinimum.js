// Distinct, mapped contributors per metric and reporting window. Headcount alone
// never establishes that a measurement is publishable. Keep this module free
// of model imports so schema defaults and runtime checks share the same rule.
export const MIN_CONTRIBUTORS = 2;

export function reportingMinimum(...configured) {
  let minimum = MIN_CONTRIBUTORS;
  for (const value of configured) {
    const n = Number(value);
    if (Number.isFinite(n)) minimum = Math.max(minimum, Math.ceil(n));
  }
  return minimum;
}
