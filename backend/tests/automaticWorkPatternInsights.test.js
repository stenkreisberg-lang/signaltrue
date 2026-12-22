import { describe, expect, it } from '@jest/globals';
import { buildBaseline } from '../services/controlReview/baselineDeviationService.js';
import { isAdverse } from '../services/controlReview/patternDetectionService.js';
import { pilotOrganizationFilter } from '../services/controlReview/automaticWorkPatternAnalysisService.js';

const week = (n) => new Date(Date.UTC(2026, 0, 5 + n * 7));

describe('automatic work-pattern insight gates', () => {
  it('excludes low-quality weeks from a baseline', () => {
    const baseline = buildBaseline([
      { periodStart: week(0), periodEnd: week(1), value: 10, dataQuality: 'GOOD' },
      { periodStart: week(1), periodEnd: week(2), value: 10, dataQuality: 'LOW' },
      { periodStart: week(2), periodEnd: week(3), value: 11, dataQuality: 'ACCEPTABLE' },
      { periodStart: week(3), periodEnd: week(4), value: 9, dataQuality: 'GOOD' },
    ]);

    expect(baseline.available).toBe(false);
    expect(baseline.sampleSize).toBe(3);
  });

  it('only treats adverse metric directions as reportable', () => {
    expect(
      isAdverse({ status: 'DEVIATION_OBSERVED', metric: 'MEETING_LOAD', direction: 'UP' })
    ).toBe(true);
    expect(
      isAdverse({ status: 'DEVIATION_OBSERVED', metric: 'MEETING_LOAD', direction: 'DOWN' })
    ).toBe(false);
    expect(
      isAdverse({
        status: 'DEVIATION_OBSERVED',
        metric: 'UNINTERRUPTED_CALENDAR_AVAILABILITY',
        direction: 'DOWN',
      })
    ).toBe(true);
    expect(
      isAdverse({
        status: 'DEVIATION_OBSERVED',
        metric: 'UNINTERRUPTED_CALENDAR_AVAILABILITY',
        direction: 'UP',
      })
    ).toBe(false);
  });

  it('supports a tenant-scoped pilot instead of enabling every organization', () => {
    const previous = process.env.AUTOMATED_WORK_PATTERN_INSIGHTS_ORG_SLUG;
    process.env.AUTOMATED_WORK_PATTERN_INSIGHTS_ORG_SLUG = 'tehnopol';
    expect(pilotOrganizationFilter()).toEqual({ _id: '6a509c2e85ba56cdc945b3c7' });
    if (previous === undefined) delete process.env.AUTOMATED_WORK_PATTERN_INSIGHTS_ORG_SLUG;
    else process.env.AUTOMATED_WORK_PATTERN_INSIGHTS_ORG_SLUG = previous;
  });
});

import {
  calendarEvidence,
  verifiedTeamFilter,
} from '../services/controlReview/rollingPilotMetrics.js';
import { comparableWeeks } from '../services/controlReview/baselineDeviationService.js';
import { completedReportingWeek } from '../utils/reportingPeriods.js';

describe('rolling pilot calendar evidence', () => {
  const period = completedReportingWeek(new Date('2026-12-22T13:00:00Z'), 'Europe/Tallinn');
  const sample = {
    key: 'meeting_hours',
    unit: 'h',
    basisKey: 'verified',
    contributors: 3,
    population: 4,
    current: 0,
    status: 'different_coverage',
    sources: ['Outlook'],
  };
  const brief = (metric) => ({
    latestWeekStart: period.periodStart,
    periodEnd: period.periodEnd,
    groups: [{ key: 'team', protectedMinimum: 2, metrics: [metric] }],
  });
  it('requires an HR-verified scope as of the local Monday and preserves observed zero', () => {
    expect(period.periodStart.toISOString()).toBe('2026-12-13T22:00:00.000Z');
    expect(verifiedTeamFilter(period.periodStart)['structure.verifiedAt'].$lte).toBe(
      period.periodStart
    );
    expect(calendarEvidence(brief(sample), period, 2)).toMatchObject([
      {
        metric: 'MEETING_LOAD',
        value: 0,
        contributorCount: 3,
        dataCoverage: 0.75,
        dataQuality: 'ACCEPTABLE',
      },
    ]);
    expect(calendarEvidence(brief(sample), period, 4)).toHaveLength(0);
    expect(calendarEvidence({ ...brief(sample), periodEnd: new Date(0) }, period, 2)).toHaveLength(
      0
    );
  });
  it('rejects missing evidence and unrelated signals', () => {
    for (const fields of [
      { current: null },
      { contributors: 1 },
      { basisKey: null },
      { status: 'review' },
      { key: 'after_hours' },
      { sources: ['Teams'] },
      { points: [{ flagged: true }] },
      { population: 15 },
    ])
      expect(calendarEvidence(brief({ ...sample, ...fields }), period, 2)).toEqual([]);
  });
  it('stops baseline history at a missing week, roster change, or version change', () => {
    const row = {
      ...calendarEvidence(brief(sample), period, 2)[0],
      periodStart: period.periodStart,
    };
    const prev = { ...row, periodStart: period.previousStart, periodEnd: period.periodStart };
    expect(comparableWeeks(row, [prev])).toHaveLength(1);
    for (const fields of [
      { algorithmVersion: 'legacy' },
      { analysisBasis: 'other' },
      { periodEnd: new Date(0) },
      { groupSize: 5 },
    ])
      expect(comparableWeeks(row, [{ ...prev, ...fields }, prev])).toEqual([]);
  });
});
