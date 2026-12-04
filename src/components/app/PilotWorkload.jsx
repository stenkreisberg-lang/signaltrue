import React, { useEffect, useId, useState } from 'react';
import api from '../../utils/api';

const METRICS = ['meetingHours', 'messages'];
const QUALITY = {
  review: ['Calendar data needs checking', 'Kalendriandmed vajavad kontrolli'],
  different_coverage: [
    'Different people or sources across weeks',
    'Nädalate inimesed või allikad erinevad',
  ],
  no_baseline: ['No comparable previous week', 'Eelmine nädal ei ole võrreldav'],
  unavailable: ['Not enough data', 'Andmeid pole piisavalt'],
};

function mainFinding(results, groups) {
  const latest = results.weeks?.at(-1);
  const previous = results.weeks?.at(-2);
  if (!latest || !previous) return { kind: 'verify' };
  const quality = (key, metric) => latest.comparisons?.[key]?.[metric];
  const delta = (key, metric) => latest.groups?.[key]?.[metric] - previous.groups?.[key]?.[metric];
  const suspect = groups.find((group) => quality(group, 'meetingHours') === 'review');
  if (suspect) return { kind: 'review', group: suspect };
  const comparable = groups.flatMap((group) =>
    METRICS.filter((metric) => quality(group, metric) === 'comparable').map((metric) => ({
      group,
      metric,
      delta: delta(group, metric),
      previous: previous.groups?.[group]?.[metric],
      latest: latest.groups?.[group]?.[metric],
    }))
  );
  const meeting = comparable.find(
    (point) => point.metric === 'meetingHours' && Math.abs(point.delta) >= 1
  );
  if (meeting) return { kind: 'meetings', ...meeting };
  const messages = comparable.find(
    (point) =>
      point.metric === 'messages' &&
      Math.abs(point.delta) >= 5 &&
      Math.abs(point.delta) >= point.previous * 0.2
  );
  if (messages) return { kind: 'messages', ...messages };
  return { kind: comparable.length ? 'stable' : 'verify' };
}

export default function PilotWorkload({ teamId, executive = false, locale, onOpenTeamActions }) {
  const et = locale === 'et';
  const t = (en, estonian) => (et ? estonian : en);
  const [results, setResults] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [includeMe, setIncludeMe] = useState(false);
  const summaryId = useId();
  const scopeId = useId();
  const endpoint = executive
    ? '/manager-intelligence/me/leadership-workload'
    : '/manager-intelligence/teams/' + teamId + '/workload';
  useEffect(() => {
    let current = true;
    setFailed(false);
    setResults(null);
    api
      .get(endpoint)
      .then(({ data }) => {
        if (current) setResults(data);
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return () => {
      current = false;
    };
  }, [endpoint, attempt]);

  const format = (n) => new Intl.NumberFormat(et ? 'et-EE' : 'en-GB').format(n);
  const date = (value, withYear = true) =>
    new Intl.DateTimeFormat(et ? 'et-EE' : 'en-GB', {
      timeZone: results.timezone,
      month: 'short',
      day: 'numeric',
      ...(withYear ? { year: 'numeric' } : {}),
    }).format(new Date(value));
  const period = (start, end, withYear = true) =>
    date(start, withYear) + ' – ' + date(+new Date(end) - 1, withYear);

  const groups = {
    team: t('My team excluding me', 'Minu tiim ilma minuta'),
    teamIncludingMe: t('My team including me', 'Minu tiim koos minuga'),
    personal: t('My results (visible only to me)', 'Minu näitajad (ainult mulle)'),
    company: t('Whole organisation', 'Kogu organisatsioon'),
    managers: t('Managers as one team', 'Juhtide tiim'),
  };
  const teamGroup = includeMe ? 'teamIncludingMe' : 'team';
  const finding =
    results && mainFinding(results, executive ? ['managers', 'company'] : [teamGroup]);
  const noData = t('Not enough data', 'Andmeid pole piisavalt');

  const metricLabel = (metric, personal, short = false) => {
    if (metric === 'meetingHours') {
      if (short) return t('Calendar meeting time', 'Koosolekuaeg kalendris');
      return personal
        ? t('My calendar meeting hours', 'Minu koosolekuaeg kalendris')
        : t('Calendar meeting hours per person with data', 'Koosolekuaeg kalendris kasutaja kohta');
    }
    if (short) return t('Messages sent', 'Saadetud sõnumid');
    return personal
      ? t('My recorded messages sent', 'Minu saadetud sõnumid')
      : t('Messages per sender with data', 'Sõnumeid saatja kohta');
  };

  const findingText = () => {
    const { kind, group, delta, previous, latest } = finding;
    if (kind === 'review')
      return {
        title: t(
          'Check the calendar data before changing meetings',
          'Enne koosolekute muutmist kontrolli kalendriandmeid'
        ),
        meaning: t(
          'A long calendar entry makes the meeting-time comparison uncertain.',
          'Pikk kalendrikirje võib koosolekuaja võrdlust moonutada.'
        ),
        action: executive
          ? t(
              'Ask HR to verify the entry before making a decision about workload.',
              'Palu personalijuhil kirje üle kontrollida, enne kui teed töökoormust puudutava otsuse.'
            )
          : t(
              'Ask HR to check the entry. Review recurring meetings only if the change remains after that check.',
              'Palu personalijuhil kirje üle kontrollida. Vaata korduvad koosolekud üle siis, kui muutus jääb pärast kontrolli alles.'
            ),
      };
    if (kind === 'meetings')
      return {
        title:
          delta > 0
            ? t('More time was set aside for meetings', 'Kalendrisse märgiti rohkem koosolekuaega')
            : t('Less time was set aside for meetings', 'Kalendrisse märgiti vähem koosolekuaega'),
        meaning: t(
          'Calendar hours per person with data: ' +
            format(previous) +
            ' → ' +
            format(latest) +
            ' h. This is planned time, not attendance.',
          'Koosolekuaeg kalendrikasutaja kohta: ' +
            format(previous) +
            ' → ' +
            format(latest) +
            ' h. See on planeeritud aeg, mitte tegelik osalemine.'
        ),
        action:
          delta > 0
            ? group === 'company'
              ? t(
                  'Ask HR which team or recurring meeting explains the increase before setting a company-wide rule.',
                  'Palu personalijuhil uurida, millises tiimis või milliste korduvate koosolekute arvelt aeg kasvas. Alles siis otsusta, kas kogu organisatsioonis on muudatust vaja.'
                )
              : t(
                  'Check with the team which recurring meeting could be shorter or less frequent. Compare again next week.',
                  'Vaata tiimiga üle, millist korduvat koosolekut saaks lühendada või harvem teha. Võrdle tulemust järgmise nädala andmetega.'
                )
            : t(
                'Check what changed and ask whether people had more time for other work. Look again next week.',
                'Uuri, mis muutus, ja küsi, kas tiimile jäi muuks tööks rohkem aega. Vaata järgmise nädala tulemust.'
              ),
      };
    if (kind === 'messages')
      return {
        title:
          delta > 0
            ? t('Recorded message activity increased', 'Saadetud sõnumeid oli rohkem')
            : t('Recorded message activity decreased', 'Saadetud sõnumeid oli vähem'),
        meaning:
          t('Messages per sender with data: ', 'Sõnumeid saatja kohta: ') +
          format(previous) +
          ' → ' +
          format(latest) +
          '.',
        action: t(
          'Ask whether a deadline or a switch in communication channels explains it. Volume alone does not call for a change.',
          'Uuri, kas muutust selgitab tähtaeg või suhtluskanali vahetus. Ainult sõnumite arvu põhjal pole vaja töökorraldust muuta.'
        ),
      };
    if (kind === 'stable')
      return {
        title: t(
          'No large shift in the comparable figures',
          'Võrreldavates näitajates ei ole suurt muutust'
        ),
        meaning: t(
          'Only weeks with comparable data were used.',
          'Arvesse läksid ainult võrreldavate andmetega nädalad.'
        ),
        action: t(
          'Check again in the next report; no change is suggested from these figures alone.',
          'Vaata tulemusi uuesti järgmises aruandes. Nende arvude põhjal ei ole vaja muudatust teha.'
        ),
      };
    return {
      title: t(
        'No reliable comparison with the previous week yet',
        'Eelmise nädalaga ei saa veel usaldusväärselt võrrelda'
      ),
      meaning: t(
        'There may not be enough data, or different people or sources may be represented.',
        'Andmeid võib olla liiga vähe või võivad nädalate inimesed või allikad erineda.'
      ),
      action: t(
        'If data is missing when you expect it, ask HR to check coverage before drawing conclusions.',
        'Kui oodatud andmed puuduvad, palu personalijuhil enne järelduste tegemist andmekatvust kontrollida.'
      ),
    };
  };

  const workloadCard = (key) => {
    const figures = results[key];
    const weeks = results.weeks || [];
    const latest = weeks.at(-1);
    const personal = key === 'personal';
    return (
      <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-4">
        <h3 className="font-bold">{groups[key]}</h3>
        <dl className="mt-3 grid gap-3 sm:grid-cols-2">
          {METRICS.map((metric) => {
            const value = figures?.[metric];
            const status = latest?.comparisons?.[key]?.[metric];
            return (
              <div key={metric}>
                <dt className="text-sm">{metricLabel(metric, personal)}</dt>
                <dd className={Number.isFinite(value) ? 'text-2xl font-semibold' : 'font-semibold'}>
                  {Number.isFinite(value) ? (
                    <>
                      {format(value)}
                      {metric === 'meetingHours' && <span className="text-base"> h</span>}
                    </>
                  ) : (
                    noData
                  )}
                </dd>
                {Number.isFinite(value) && QUALITY[status] && (
                  <dd
                    className={
                      status === 'review'
                        ? 'text-sm font-semibold text-amber-900'
                        : 'text-sm text-slate-600'
                    }
                  >
                    {t(...QUALITY[status])}
                  </dd>
                )}
              </div>
            );
          })}
        </dl>
        {weeks.length > 1 && (
          <div className="mt-4 border-t border-slate-200 pt-3">
            <h4 className="text-sm font-semibold">
              {t('Last four completed weeks', 'Viimased neli lõppenud nädalat')}
            </h4>
            <table className="mt-2 w-full table-fixed text-left text-sm">
              <caption className="sr-only">
                {groups[key]}: {t('weekly figures', 'nädalate näitajad')}
              </caption>
              <colgroup>
                <col className="w-5/12" />
                <col className="w-4/12" />
                <col className="w-3/12" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className="pb-2 pr-1">
                    {t('Week', 'Nädal')}
                  </th>
                  <th scope="col" className="pb-2 pr-1">
                    {metricLabel('meetingHours', personal, true)}
                  </th>
                  <th scope="col" className="pb-2">
                    {metricLabel('messages', personal, true)}
                  </th>
                </tr>
              </thead>
              <tbody>
                {weeks.map((week) => (
                  <tr key={week.start} className="border-t border-slate-100">
                    <th scope="row" className="py-2 pr-1 font-normal">
                      {period(week.start, week.end, false)}
                    </th>
                    {METRICS.map((metric) => {
                      const value = week.groups?.[key]?.[metric];
                      const flagged = week.comparisons?.[key]?.[metric] === 'review';
                      return (
                        <td key={metric} className="py-2 pr-1">
                          {Number.isFinite(value) ? (
                            <>
                              {format(value)}
                              {metric === 'meetingHours' ? ' h' : ''}
                              {flagged && <span aria-label={t(...QUALITY.review)}> *</span>}
                            </>
                          ) : (
                            <span aria-label={noData}>—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            {weeks.some((week) => week.comparisons?.[key]?.meetingHours === 'review') && (
              <p className="mt-1 text-xs text-amber-900">* {t(...QUALITY.review)}</p>
            )}
          </div>
        )}
      </div>
    );
  };

  const takeaway = finding && findingText();
  return (
    <section className="app-panel space-y-4" aria-labelledby={summaryId}>
      <h2 id={summaryId} className="text-xl font-bold">
        {t('Workload', 'Töökoormus')}
      </h2>
      {failed ? (
        <div role="alert">
          <p>{t('Could not load workload.', 'Töökoormuse vaadet ei saanud laadida.')}</p>
          <button
            type="button"
            className="mt-2 rounded-lg border px-3 py-2"
            onClick={() => setAttempt((n) => n + 1)}
          >
            {t('Retry', 'Proovi uuesti')}
          </button>
        </div>
      ) : !results ? (
        <p role="status">{t('Loading workload…', 'Laadin töökoormust…')}</p>
      ) : (
        <>
          <p className="text-sm">
            {t('Latest completed week', 'Viimane lõppenud nädal')}:{' '}
            {period(results.periodStart, results.periodEnd)}
          </p>
          {!executive && (
            <div className="space-y-1">
              <label className="flex items-center gap-2 font-semibold">
                <input
                  type="checkbox"
                  checked={includeMe}
                  aria-describedby={scopeId}
                  onChange={(event) => setIncludeMe(event.target.checked)}
                />
                {t('Include me in the team workload cards', 'Arvesta mind tiimi töökoormuses')}
              </label>
              <p id={scopeId} className="text-sm text-slate-600">
                {t(
                  'Applies to this workload section and its four weeks. It does not change your private figures or the separate team reports below.',
                  'Muudab ainult siinset tiimi töökoormust ja nelja nädala vaadet. Sinu isiklikud näitajad ning allpool olevad eraldi tiimiaruanded ei muutu.'
                )}
              </p>
            </div>
          )}
          <div
            className={
              finding.kind === 'review'
                ? 'rounded-lg border border-amber-200 bg-amber-50 p-4'
                : 'rounded-lg border border-teal-200 bg-teal-50 p-4'
            }
          >
            <p className="text-sm font-semibold">
              {finding.group
                ? groups[finding.group]
                : executive
                  ? t('Leadership summary', 'Juhtkonna kokkuvõte')
                  : groups[teamGroup]}
            </p>
            <p className="mt-1 text-lg font-bold" role="status">
              {takeaway.title}
            </p>
            <p className="mt-1">{takeaway.meaning}</p>
            <p className="mt-2">
              <strong>{t('Next step:', 'Järgmine samm:')}</strong> {takeaway.action}
            </p>
            {!executive && onOpenTeamActions && ['meetings', 'messages'].includes(finding.kind) && (
              <button
                type="button"
                onClick={onOpenTeamActions}
                className="mt-2 font-semibold text-teal-900 underline"
              >
                {t('Open team reports and decisions', 'Ava tiimiaruanded ja otsused')}
              </button>
            )}
          </div>
          {executive && (
            <p className="text-sm text-slate-600">
              {t(
                'The managers are also included in the whole-organisation figures.',
                'Juhid kuuluvad ka kogu organisatsiooni koondisse.'
              )}
            </p>
          )}
          <div className="grid gap-3 lg:grid-cols-2">
            {executive ? (
              <>
                {workloadCard('company')}
                {workloadCard('managers')}
              </>
            ) : (
              <>
                {workloadCard(teamGroup)}
                {workloadCard('personal')}
              </>
            )}
          </div>
          <p className="text-sm text-slate-600">
            {t(
              'Weeks use the current team roster. Missing or hidden data is not zero. Calendar entries show planned time, not hours worked or performance.',
              'Nädalate arvestus lähtub tiimi praegusest koosseisust. Puuduvad või peidetud andmed ei tähenda nulli. Kalendrikirjed näitavad planeeritud aega, mitte töötunde ega töösooritust.'
            )}
          </p>
        </>
      )}
    </section>
  );
}
