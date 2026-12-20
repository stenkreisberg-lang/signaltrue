import { MIN_CONTRIBUTORS } from '../../utils/reportingMinimum.js';
import { measure } from './metrics.js';
import { compare, revise, validateValue } from './review.js';
import { present, pointsFor } from './weekly.js';
import { rollingReportingWeeks } from '../../utils/reportingPeriods.js';
import { renderReport } from './report.js';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
export function example() {
  const now = new Date('2026-12-14T09:00:00Z'),
    timezone = 'Europe/Tallinn';
  const options = { floor: MIN_CONTRIBUTORS, coverage: 0.8 };
  const schedule = {
    timezone,
    days: Array.from({ length: 5 }, (_, i) => ({
      dayOfWeek: i + 1,
      startMinute: 540,
      endMinute: 1020,
      working: true,
    })),
  };
  const people = Array.from({ length: 16 }, (_, i) => ({
    id: String(i),
    team: 'sample',
    schedule,
  }));
  const weeks = rollingReportingWeeks(new Date('2026-12-13T22:00:00Z'), timezone, 26).map(
    ({ start, end }, index) => {
      const week = {
          start,
          end,
          timezone,
          localStart: new Intl.DateTimeFormat('sv-SE', { timeZone: timezone }).format(start),
        },
        events = [];
      for (const p of people) {
        const add = (stream, hour, minute, id, metadata = {}) =>
          events.push({
            stream,
            eventType:
              stream === 'calendar' ? 'meeting' : stream === 'teams' ? 'message' : 'email_sent',
            externalId: id,
            actorUserId: p.id,
            metadata,
            timestamp: new Date(+start + (hour * 60 + minute) * 60000),
          });
        for (let d = 0; d < 5; d++) {
          for (let i = 0; i < 2; i++)
            add('calendar', d * 24 + 9 + i, 0, d + '-' + i, {
              durationMinutes: 50 + (index % 3) * 3,
              attendeeCount: 4,
            });
          if (index >= 20)
            add('calendar', d * 24 + 13, 0, 'extra' + d, {
              durationMinutes: index >= 24 ? 30 : 60,
              attendeeCount: 5,
            });
          for (let j = 0; j < 12 + (index % 4); j++)
            add('teams', d * 24 + (j < (index >= 24 ? 4 : 1) ? 19 : 12), j, 'chat' + d + '-' + j);
          for (let j = 0; j < (index >= 23 ? 10 : 6) + (index % 2); j++)
            add('mail', d * 24 + 14, j, 'mail' + d + '-' + j);
        }
      }
      const proof = Object.fromEntries(
        ['calendar', 'teams', 'mail'].map((k) => [
          k,
          { at: end, permission: true, complete: true, scope: k, success: people.map((p) => p.id) },
        ])
      );
      return { ...week, metrics: measure({ week, people, events, proof, options, now: end }) };
    }
  );
  const records = ['scheduled', 'teamsOutside', 'mail', 'teamsShare', 'gaps', 'free']
    .map((key, i) => {
      const rows = pointsFor(weeks, key).slice(0, i === 0 ? 22 : 26);
      const item = compare(key, rows, options);
      let data = {
        key,
        baseline: item.baseline,
        evidence: item,
        status: item.status,
        detected: rows.at(-1).end,
        delivered: rows.at(-1).end,
      };
      if (!i) {
        const when = new Date('2026-11-16T08:00:00Z');
        data = revise(
          data,
          {
            type: 'review',
            novelty: 'new',
            interpretation: 'concern',
            decision: 'new',
            useful: 4,
            minutes: 3,
            context: 'project',
          },
          'manager',
          rows,
          when
        );
        data = revise(data, { type: 'independent', conclusion: 'confirmed' }, 'hr', rows, when);
        data = revise(
          data,
          {
            type: 'action',
            template: 'meetings',
            owner: 'manager',
            direction: 'down',
            start: '2026-11-16',
            review: '2026-12-21',
          },
          'manager',
          rows,
          when
        );
      }
      return { _id: 'example' + i, key, revision: 0, data };
    })
    .filter((r) => r.data.status !== 'stable');
  const groups = [{ id: 'sample', name: 'Atlas', ...present(weeks, records, options, 'hr', now) }];
  return {
    groups,
    role: 'hr',
    locale: 'en',
    statistics: validateValue(
      records.map((r) => r.data),
      now
    ),
  };
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const data = example();
  writeFileSync('../src/pages/app/reviewExample.json', JSON.stringify(data));
  for (const role of ['manager', 'hr', 'leadership'])
    for (const locale of ['en', 'et'])
      writeFileSync(
        '../docs/v5/' + role + '-' + locale + '.html',
        renderReport(data.groups, role, locale, true)
      );
}
