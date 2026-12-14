import { compare } from './review.js';
import { rollingReportingWeeks } from '../../utils/reportingPeriods.js';
const end = new Date('2026-12-14T00:00:00Z');
const weeks = rollingReportingWeeks(end, 'UTC', 26);
let labels = 0,
  misses = 0,
  alerts = 0,
  unexpected = 0;
for (const kind of ['stable', 'step', 'spike', 'changed cohort', 'missing', 'sustained drop']) {
  const points = weeks.map((w, i) => ({
    ...w,
    cohort: kind === 'changed cohort' && i >= 20 ? 'b' : 'a',
    value:
      kind === 'missing' && i >= 20
        ? null
        : 100 +
          (i % 3) +
          (i >= 20 && kind === 'sustained drop'
            ? -40
            : (i >= 20 && ['step', 'changed cohort'].includes(kind)) ||
                (kind === 'spike' && i === 20)
              ? 40
              : 0),
  }));
  for (let i = 8; i < points.length; i++) {
    const seeded = ['step', 'sustained drop'].includes(kind) && i >= 21;
    const predicted = compare('teams', points.slice(0, i + 1)).status === 'persistent';
    labels++;
    if (predicted) alerts++;
    if (seeded && !predicted) misses++;
    if (!seeded && predicted) unexpected++;
  }
}
console.log({ labels, alerts, misses, unexpected });
