import { mailLabels } from './outlookMailEvidence.js';
const text = (locale, et, en) => (locale === 'et' ? et : en);

export const workPatternLabels = {
  ...mailLabels,
  teams_sent: ['Teamsis saadetud sõnumid', 'Teams messages sent'],
  teams_after_hours: [
    'Teamsis väljaspool tööaega saadetud sõnumid',
    'Teams messages sent after hours',
  ],
  back_to_back: [
    'Järjestikused koosolekud (vahe kuni 5 minutit)',
    'Back-to-back transitions (0–5 minutes)',
  ],
  recurring_hours: [
    'Korduvate koosolekute tunnid kasutaja kohta',
    'Recurring meeting hours per calendar contributor',
  ],
  meeting_hours: [
    'Kalendrisse märgitud koosolekuaeg kasutaja kohta',
    'Scheduled meeting time per calendar contributor',
  ],
  focus_time: ['Vähemalt 90-minutilised koosolekuvabad ajad', 'Meeting-free blocks of 90+ minutes'],
  after_hours: ['Tööväliste sõnumite osakaal', 'Share of after-hours messages'],
};

// One interpretation for the email, overview and archive. Use only a previous
// value that the data builder has explicitly marked as comparable.
export function describeWorkPatternDecision(group, locale, legacy = false) {
  const t = (et, en) => text(locale, et, en);
  const number = new Intl.NumberFormat(locale === 'et' ? 'et-EE' : 'en-GB', {
    maximumFractionDigits: 1,
  });
  const fmt = (n, unit) => number.format(n) + (unit === '%' ? '%' : ' h');
  const metrics = (group.metrics || []).filter((m) =>
    ['meeting_hours', 'focus_time', 'after_hours', 'email_after_hours'].includes(m.key)
  );
  const review = group.calendarReview;
  if (Number.isFinite(review?.longestMinutes) && review.longestMinutes > 0) {
    const minutes = Math.round(review.longestMinutes);
    const duration = Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min';
    return {
      kind: 'calendar_check',
      headline: t(
        'Kontrolli koosolekuaega enne järeldust',
        'Check the calendar before drawing a conclusion'
      ),
      evidence: t(
        'Pikim arvesse läinud kalendrikirje kestis ' + duration + '.',
        'The longest recorded calendar entry lasted ' + duration + '.'
      ),
      meaning: t(
        'Kalender näitab planeeritud aega. Pikk kirje võib näitajat mõjutada, kuid ei kinnita osalemist ega suuremat töökoormust.',
        'The calendar shows scheduled time. A long entry can affect the result, but does not confirm attendance or higher workload.'
      ),
      action: t(
        'Personalijuht kontrollib Outlookis kirje kestust ja liiki enne, kui tiim töökorraldust muudab.',
        'HR checks the entry’s duration and type in Outlook before the team changes how it works.'
      ),
    };
  }
  const comparableMetric = (key) =>
    group.metrics?.find(
      (m) =>
        m.key === key &&
        m.status === 'comparable' &&
        Number.isFinite(m.previous) &&
        Number.isFinite(m.current)
    );
  const sent = comparableMetric('teams_sent'),
    late = comparableMetric('teams_after_hours');
  if (
    sent &&
    late &&
    sent.current < sent.previous &&
    late.current > late.previous &&
    sent.current > 0 &&
    late.current / sent.current - late.previous / sent.previous >= 0.02
  ) {
    const change = (m) => number.format(m.previous) + ' → ' + number.format(m.current);
    const shares = change({
      previous: (100 * late.previous) / sent.previous,
      current: (100 * late.current) / sent.current,
    });
    return {
      kind: 'teams_after_hours',
      metricKey: 'teams_after_hours',
      headline: t(
        'Teamsis saadeti kokku vähem sõnumeid, aga väljaspool tööaega rohkem',
        'Fewer Teams messages overall, more after hours'
      ),
      evidence:
        t('Kokku ', 'Total ') +
        change(sent) +
        t(', neist töövälisel ajal ', ', including after hours ') +
        change(late) +
        ' (' +
        shares.replace(' → ', '% → ') +
        '%).',
      meaning: t(
        'Suhtlus nihkus rohkem töövälisele ajale. Sõnumite arvust ei selgu, kas kiiret vastust oodati.',
        'More conversations took place outside working hours. Message counts cannot show whether a quick reply was expected.'
      ),
      action: t(
        'Leppige tiimides kokku, millised sõnumid võivad oodata järgmise tööpäevani. Võrrelge nädala pärast nii sõnumite arvu kui ka töövälise suhtluse osakaalu.',
        'Agree which messages can wait until the next workday. Review the count and after-hours share next week.'
      ),
    };
  }
  const comparable = metrics.filter(
    (m) => m.status === 'comparable' && Number.isFinite(m.current) && Number.isFinite(m.previous)
  );
  const thresholds = { meeting_hours: 1, focus_time: 0.5, after_hours: 2, email_after_hours: 2 };
  const meeting = comparable.find((m) => m.key === 'meeting_hours');
  const gaps = comparable.find((m) => m.key === 'focus_time');
  const lateShare = comparable.find((m) => m.key === 'after_hours' && m.current - m.previous >= 2);
  if (
    !legacy &&
    meeting &&
    gaps &&
    gaps.previous - gaps.current >= thresholds.focus_time &&
    Math.abs(meeting.current - meeting.previous) >= thresholds.meeting_hours
  ) {
    const rising = meeting.current > meeting.previous;
    const describe = (m) => fmt(m.previous, m.unit) + ' → ' + fmt(m.current, m.unit);
    return {
      kind: 'focus_time',
      metricKey: 'focus_time',
      headline: rising
        ? t(
            'Koosolekud võtavad rohkem aega ja pikki vabu aegu jääb vähemaks',
            'More meeting time and less time in long open blocks'
          )
        : t(
            'Koosolekuaeg vähenes, kuid ka pikki vabu aegu jäi vähemaks',
            'Meeting time fell, but so did time in long open blocks'
          ),
      evidence:
        t('Koosolekud ', 'Meetings ') +
        describe(meeting) +
        t(' · 90 min ja pikemad ajad ', ' · 90+ min blocks ') +
        describe(gaps) +
        (lateShare
          ? t(' · Töövälised sõnumid ', ' · After-hours share ') + describe(lateShare)
          : ''),
      meaning: lateShare
        ? t(
            'Ka tööväliste sõnumite osakaal kasvas. Küsige, kas päevased katkestused lükkasid mõne töö õhtusse.',
            'The after-hours share also rose. Ask whether daytime interruptions pushed any work into the evening.'
          )
        : t(
            'Kas koosolekud hajusid päeva peale või muutus töönädala pikkus? Kalender üksi põhjust ei näita.',
            'Were meetings spread across the day, or was it a shorter working week? Check with the team.'
          ),
      action: t(
        'Tiimijuht tõstab kaks koosolekut lähestikku, et tiimile jääks järjest vähemalt 90 minutit koosolekuvaba aega.',
        'The team lead moves two scattered meetings into the same part of the day to protect one 90-minute block.'
      ),
    };
  }
  const transitions = comparableMetric('back_to_back');
  const moreShortGaps =
    transitions &&
    transitions.current - transitions.previous >= Math.max(2, transitions.previous * 0.1);
  // A substantial drop in hours can hide a schedule that is still fragmented.
  // Never interpret a missing count, or a single remaining transition, as a pattern.
  const steadyShortGaps =
    transitions &&
    transitions.previous >= 10 &&
    Math.abs(transitions.current - transitions.previous) < transitions.previous * 0.1;
  if (
    !legacy &&
    meeting &&
    meeting.previous - meeting.current >= thresholds.meeting_hours &&
    (moreShortGaps || steadyShortGaps)
  ) {
    return {
      kind: 'back_to_back',
      metricKey: 'back_to_back',
      headline: steadyShortGaps
        ? t(
            'Koosolekuaeg vähenes, kuid lühikesi pause oli peaaegu sama palju',
            'Meeting hours fell, yet back-to-back meetings barely changed'
          )
        : t(
            'Koosolekutele kulus vähem kalendriaega, kuid neid oli sagedamini järjest',
            'Fewer meeting hours, more back-to-back meetings'
          ),
      evidence:
        t('Koosolekud inimese kohta ', 'Meetings per person ') +
        fmt(meeting.previous, 'h') +
        ' → ' +
        fmt(meeting.current, 'h') +
        t(' · Kuni viieminutilisi vahesid ', ' · Gaps of five minutes or less ') +
        transitions.previous +
        ' → ' +
        transitions.current,
      meaning: steadyShortGaps
        ? t(
            'Kuigi koosolekud võtsid vähem aega, jäi peaaegu sama sageli järgmise kohtumiseni kuni viis minutit.',
            'People still had five minutes or less between meetings almost as often as last week.'
          )
        : t(
            'Kas ühelt kohtumiselt teisele liikudes jäi aega märkmete tegemiseks?',
            'Did people have time to make notes before the next meeting?'
          ),
      action: t(
        'Tiimijuht valib sel nädalal kaks järjestikust koosolekut ja märgib kalendris esimese lõpu kümme minutit varasemaks.',
        'This week, the team lead picks two back-to-back meetings and moves the first meeting’s end time ten minutes earlier in the calendar.'
      ),
    };
  }
  const ranked = comparable
    .map((m) => ({ ...m, delta: m.current - m.previous }))
    .filter((m) => Math.abs(m.delta) + 1e-8 >= thresholds[m.key])
    .sort((a, b) => Math.abs(b.delta) / thresholds[b.key] - Math.abs(a.delta) / thresholds[a.key]);
  const m = ranked[0];
  const actionable = m && (m.key === 'focus_time' ? m.delta < 0 : m.delta > 0);
  if (m) {
    const label = workPatternLabels[m.key][locale === 'et' ? 0 : 1];
    const byKey = {
      meeting_hours: {
        meaning: t(
          'Muudatus puudutab kalendris planeeritud aega, mitte tegelikku osalemist.',
          'This change is in scheduled calendar time, not actual attendance.'
        ),
        action: t(
          'Tiimijuht vaatab koos tiimiga üle korduvad koosolekud, valib ühe, mida lühendada või harvem teha, ja kontrollib tulemust järgmisel nädalal.',
          'The team lead reviews recurring meetings with the team, picks one to shorten or run less often, and checks again next week.'
        ),
      },
      focus_time: {
        meaning: t(
          'Kas tööpäeva jooksul jäi pikemate ülesannete jaoks piisavalt aega? Kalendrist ei selgu, kuidas vaba aega kasutati.',
          'Was there enough time for longer tasks? The calendar cannot show how people used these blocks.'
        ),
        action: legacy
          ? t(
              'Tiimijuht proovib koos tiimiga üht ühist koosolekuvaba aega ja vaatab järgmises aruandes, kas pikemaid vahesid tekkis juurde.',
              'The team lead tries one shared meeting-free block and checks next week for longer calendar gaps.'
            )
          : t(
              'Tiimijuht lepib tiimiga kokku ühe vähemalt 90-minutilise koosolekuvaba aja.',
              'The team lead protects one shared meeting-free block of at least 90 minutes.'
            ),
      },
      email_after_hours: {
        meaning: t(
          'Suurem osa kirjadest saadeti töövälisel ajal. Saabuvad kirjad ei lähe arvesse.',
          'A larger share of mail was sent outside working hours. Incoming messages are excluded.'
        ),
        action: t(
          'Leppige kokku, millised kirjad vajavad õhtul vastust. Vaadake osakaal nädala pärast uuesti üle.',
          'Agree which emails need evening replies and review the share next week.'
        ),
      },
      after_hours: {
        meaning: t(
          'Suurem osa mõõdetud sõnumitest saadeti väljaspool tööaega. See ei näita tööpäeva pikkust ega seda, millal vastust oodati.',
          'A larger share of measured messages was sent outside working hours. This does not show hours worked or when a reply was expected.'
        ),
        action: t(
          'Tiimijuht lepib tiimiga kokku, millal vastust oodatakse, ja vaatab järgmisel nädalal, kas tööväliste sõnumite osakaal muutus.',
          'The team lead agrees when replies are expected and checks the after-hours share next week.'
        ),
      },
    };
    return {
      kind: actionable ? m.key : 'watch',
      ...(actionable ? { metricKey: m.key } : {}),
      headline:
        m.key === 'focus_time'
          ? m.delta > 0
            ? t(
                'Pikemateks ülesanneteks jäi kalendris rohkem aega',
                'More time in long meeting-free blocks'
              )
            : t(
                'Pikemateks ülesanneteks jäi kalendris vähem aega',
                'Less time in long meeting-free blocks'
              )
          : label + (m.delta > 0 ? t(' kasvas', ' increased') : t(' vähenes', ' decreased')),
      evidence:
        t('Eelmisel nädalal: ', 'Previous week: ') +
        fmt(m.previous, m.unit) +
        ' · ' +
        t('Viimasel nädalal: ', 'Latest week: ') +
        fmt(m.current, m.unit),
      meaning: actionable
        ? byKey[m.key].meaning
        : t(
            'Muutus on nähtav võrreldavates andmetes, kuid nende põhjal ei saa öelda, mis selle põhjustas.',
            'The change is visible in comparable data, but these data do not establish its cause.'
          ),
      action: actionable
        ? byKey[m.key].action
        : t(
            'Vaadake järgmises aruandes, kas muutus püsib. Ärge muutke töökorraldust ühe nädala põhjal.',
            'Check whether the change persists in the next report. Do not change working practices based on one week alone.'
          ),
    };
  }
  const limited = comparable.length < metrics.length;
  return comparable.length > 0
    ? {
        kind: 'stable',
        headline: t(
          'Võrreldavates näitajates polnud suurt muutust',
          'No large change in comparable measures'
        ),
        evidence:
          t('Võrreldavad näitajad: ', 'Comparable measures: ') +
          comparable.length +
          '/' +
          metrics.length,
        meaning: limited
          ? t(
              'Osa näitajaid ei saa võrrelda. Nende põhjal ei saa töökorralduse kohta järeldust teha.',
              'Some measures could not be compared. They do not support a conclusion about work patterns.'
            )
          : t(
              'Viimane nädal oli mõõdetud töömustrite poolest eelmisega sarnane.',
              'Measured work patterns were similar to the previous week.'
            ),
        action: limited
          ? t(
              'Ülejäänud näitajad ilmuvad, kui andmeid on piisavalt.',
              'The remaining measures will appear when enough data is available.'
            )
          : t(
              'Praegu pole nende näitajate põhjal vaja uut muudatust teha.',
              'No new change is needed on the basis of these measures.'
            ),
      }
    : {
        kind: 'verify_coverage',
        headline: t('Nädalaid ei saa veel võrrelda', 'The weeks cannot yet be compared'),
        evidence: t('Võrreldavaid näitajaid ei ole.', 'There are no comparable measures.'),
        meaning: t(
          'Andmeid ei pruugi olla piisavalt või nädalate allikad või mõõdetud rühmad erinevad.',
          'There may be insufficient data, or the weeks may differ in sources or the people measured.'
        ),
        action: t(
          'Praegu pole nende näitajate põhjal vaja töökorraldust muuta.',
          'No change to working practices is recommended on the basis of these measures.'
        ),
      };
}

// Publishing boundary for the dashboard and email. Historical reports created
// before automatic validation may still contain flagged measurements; retain
// their saved source, but never render those values or tell clients to fix them.
export function clientWorkPatternGroup(group, locale) {
  const clean = {
    key: group.key,
    ...(group.key === 'organisation' && group.comparison ? { comparison: group.comparison } : {}),
    ...(['organisation', 'team'].includes(group.key) && group.followUp
      ? { followUp: group.followUp }
      : {}),
    ...(Number.isSafeInteger(group.teamsWeekend28) && group.teamsWeekend28 >= 0
      ? { teamsWeekend28: group.teamsWeekend28 }
      : {}),
    metrics: (group.metrics || []).map((metric) => {
      const flaggedPoints = metric.points || [];
      const withheld = metric.status === 'review' || flaggedPoints.at(-1)?.flagged === true;
      const points = flaggedPoints.map((point, index) => {
        const unsafe = point.flagged || (withheld && index === flaggedPoints.length - 1);
        return {
          start: point.start,
          end: point.end,
          value: unsafe || !Number.isFinite(point.value) ? null : point.value,
          continuous: !unsafe && point.continuous === true,
        };
      });
      const comparisonValid =
        metric.status === 'comparable' && !withheld && metric.points?.at(-2)?.flagged !== true;
      return {
        key: metric.key,
        unit: metric.unit,
        points,
        current: withheld || !Number.isFinite(metric.current) ? null : metric.current,
        previous: comparisonValid && Number.isFinite(metric.previous) ? metric.previous : null,
        baseline: withheld ? null : metric.baseline,
        ...(!withheld && comparisonValid && metric.comparison28
          ? { comparison28: metric.comparison28 }
          : {}),
        ...(!withheld && metric.current != null && metric.availability
          ? {
              availability: {
                ...metric.availability,
                previous: comparisonValid ? metric.availability.previous : null,
              },
            }
          : {}),
        contributors: withheld ? null : metric.contributors,
        population: metric.population,
        sources: withheld ? [] : metric.sources || [],
        status: withheld
          ? 'unavailable'
          : comparisonValid
            ? 'comparable'
            : metric.status === 'comparable'
              ? 'different_coverage'
              : metric.status,
        ...(!withheld && metric.teamsBreakdown && metric.current != null
          ? {
              teamsBreakdown: {
                chat: metric.teamsBreakdown.chat,
                channel: metric.teamsBreakdown.channel,
              },
            }
          : {}),
        ...(!withheld && metric.meetingBreakdown
          ? { meetingBreakdown: metric.meetingBreakdown }
          : {}),
      };
    }),
  };
  // The earlier renderer ranked individual signals. Opening a dated link
  // must not replace the recommendation with a newly introduced rule.
  const legacy =
    group.key === 'organisation' && !!group.nextAction && !group.comparison && !group.plan;
  return { ...clean, decision: describeWorkPatternDecision(clean, locale, legacy) };
}

export function clientWorkPatternReport(report) {
  const { id, orgName, timezone, locale, periodStart, periodEnd, latestWeekStart } = report;
  return {
    id,
    orgName,
    timezone,
    locale,
    periodStart,
    periodEnd,
    latestWeekStart,
    groups: report.groups.map((group) => {
      const clean = clientWorkPatternGroup(group, locale);
      if (clean.decision.metricKey) {
        clean.decision.goal = planGoal(clean.decision.metricKey, locale);
        clean.decision.reviewDate = nextReview(periodEnd, timezone);
      }
      return clean;
    }),
  };
}

export function nextReview(periodEnd, timezone) {
  // Resolve the next local Monday label from the middle of the local day.
  const day = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: timezone }).format(
    new Date(periodEnd)
  );
  const offset = 7 - ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(day);
  return new Date(+new Date(periodEnd) + (offset * 24 + 12) * 3600000);
}
export function planGoal(key, locale) {
  const t = (a, b) => text(locale, a, b);
  if (key === 'back_to_back')
    return t(
      'Kontrollige, kas kuni viieminutilisi vahesid oli vähem.',
      'Check whether the number of short gaps fell.'
    );
  if (key === 'meeting_hours')
    return t(
      'Eesmärk on vähendada koosolekuaega inimese kohta vähemalt 30 minutit.',
      'Aim to reduce weekly meeting time by at least 30 minutes per person.'
    );
  if (key === 'focus_time')
    return t(
      'Eesmärk on suurendada pikkade koosolekuvabade ajavahemike kogukestust 90 minuti võrra inimese kohta.',
      'Aim for 90 more minutes per person in long open blocks.'
    );
  if (key === 'teams_after_hours')
    return t(
      'Kontrollige, kas tööväliste Teamsi sõnumite arv vähenes.',
      'Check whether fewer Teams messages were sent after hours.'
    );
  return t(
    'Kontrollige, kas töövälise suhtluse osakaal vähenes.',
    'Check whether the after-hours share fell.'
  );
}
