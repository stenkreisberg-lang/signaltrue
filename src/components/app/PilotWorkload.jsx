import React, { useEffect, useId, useState } from 'react';
import api from '../../utils/api';

const METRICS = ['meetingHours', 'messages'];
const QUALITY = {
  different_coverage: [
    'Different people or sources across weeks',
    'Nädalate inimesed või allikad erinevad',
  ],
  no_baseline: ['No comparable previous week', 'Eelmine nädal ei ole võrreldav'],
  unavailable: ['Not enough data', 'Andmeid pole piisavalt'],
};

const SERIES_STYLES = [
  { color: '#0f766e', symbol: '●' },
  { color: '#3730a3', symbol: '◆' },
];

// On a rolling deploy the previous API may still mark quarantined bins as review.
const plottedValue = (week, group, metric) => {
  const value = week?.groups?.[group]?.[metric];
  return week?.comparisons?.[group]?.[metric] !== 'review' && Number.isFinite(value) ? value : null;
};

function WorkloadTrend({ weeks, groupKeys, groups, metric, label, date, format, t, executive }) {
  const titleId = useId();
  const descriptionId = useId();
  const series = groupKeys.map((group, i) => ({
    ...SERIES_STYLES[i],
    group,
    points: weeks.map((week) => plottedValue(week, group, metric)),
  }));
  const samples = series.flatMap(({ points }) => points).filter(Number.isFinite);
  const x = (index) => 57 + (index * 286) / Math.max(weeks.length - 1, 1);
  const maximum = Math.max(1, ...samples);
  const magnitude = 10 ** Math.floor(Math.log10(maximum));
  const top =
    ([1, 2, 5, 10].find((candidate) => candidate * magnitude >= maximum) || 10) * magnitude;
  const y = (value) => 128 - (value / top) * 102;
  const unit = metric === 'meetingHours' ? ' h' : '';
  return (
    <figure
      className="min-w-0 rounded-lg border border-slate-200 bg-white p-3"
      aria-labelledby={titleId}
    >
      <h4 id={titleId} className="font-bold">
        {label}
      </h4>
      <p className="mt-1 text-sm text-slate-600">
        {executive
          ? t('Group averages per person with data.', 'Rühma keskmine kasutaja kohta.')
          : t(
              'Team average per person with data; own results are your totals.',
              'Tiimi keskmine kasutaja kohta; sinu näitajad on sinu koguarvud.'
            )}
      </p>
      <ul className="my-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {series.map(({ group, color, symbol }) => (
          <li key={group}>
            <span aria-hidden="true" style={{ color }}>
              {symbol}
            </span>{' '}
            {groups[group]}
          </li>
        ))}
      </ul>
      {samples.length > 0 ? (
        <svg
          className="block h-auto w-full"
          viewBox="0 0 384 160"
          role="img"
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
        >
          <desc id={descriptionId}>
            {t(
              'Exact weekly values are available in the table below.',
              'Täpsed nädalate väärtused on allolevas tabelis.'
            )}
          </desc>
          {[0, top / 2, top].map((tick) => (
            <g key={tick}>
              <line x1="44" x2="351" y1={y(tick)} y2={y(tick)} stroke="#e2e8f0" />
              <text x="40" y={y(tick) + 4} textAnchor="end" fill="#334155" fontSize="11">
                {format(tick)}
                {unit}
              </text>
            </g>
          ))}
          {weeks.map((week, i) => (
            <text
              key={week.start}
              x={x(i)}
              y="151"
              textAnchor="middle"
              fill="#334155"
              fontSize="12"
            >
              {date(week.start, false)}
            </text>
          ))}
          {series.map(({ group, color, points }, seriesIndex) => (
            <g key={group} data-series={group}>
              {points.slice(1).map((current, pair) => {
                const previous = points[pair];
                if (!Number.isFinite(previous) || !Number.isFinite(current)) return null;
                const end = pair + 1;
                return (
                  <line
                    key={weeks[end].start}
                    data-connection
                    x1={x(pair)}
                    y1={y(previous)}
                    x2={x(end)}
                    y2={y(current)}
                    stroke={color}
                    strokeWidth="2.5"
                    strokeDasharray={
                      weeks[end].comparisons?.[group]?.[metric] === 'comparable' ? undefined : '5 4'
                    }
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}
              {points.map((value, i) => {
                if (!Number.isFinite(value)) return null;
                const pointTitle =
                  groups[group] + ' · ' + date(weeks[i].start, false) + ': ' + format(value) + unit;
                return seriesIndex === 0 ? (
                  <circle
                    key={weeks[i].start}
                    data-point
                    cx={x(i)}
                    cy={y(value)}
                    r="4.3"
                    fill={color}
                  >
                    <title>{pointTitle}</title>
                  </circle>
                ) : (
                  <path
                    key={weeks[i].start}
                    data-point
                    d={`M${x(i)} ${y(value) - 5.2} l 5.2 5.2 -5.2 5.2 -5.2 -5.2 z`}
                    fill="white"
                    stroke={color}
                    strokeWidth="2"
                  >
                    <title>{pointTitle}</title>
                  </path>
                );
              })}
            </g>
          ))}
        </svg>
      ) : (
        <p className="border-t border-slate-200 pt-3 text-sm text-slate-600">
          {t('Not enough data to show a trend.', 'Trendi näitamiseks pole piisavalt andmeid.')}
        </p>
      )}
    </figure>
  );
}

function mainFinding(results, groups) {
  const latest = results.weeks?.at(-1);
  const previous = results.weeks?.at(-2);
  if (!latest || !previous) return { kind: 'verify' };
  const quality = (key, metric) => latest.comparisons?.[key]?.[metric];
  const delta = (key, metric) => latest.groups?.[key]?.[metric] - previous.groups?.[key]?.[metric];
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
    personal: t('My results', 'Minu näitajad'),
    company: t('Whole organisation', 'Kogu organisatsioon'),
    managers: t('Managers as one team', 'Juhtide tiim'),
  };
  const teamGroup = includeMe ? 'teamIncludingMe' : 'team';
  const finding = results && mainFinding(results, executive ? ['company', 'managers'] : ['team']);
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
        'Hold off on conclusions about the change. The four-week view shows which weeks have figures.',
        'Ära tee muutuse kohta veel järeldust. Nelja nädala vaates näed, milliste nädalate kohta on arvud olemas.'
      ),
    };
  };

  const weeks = results?.weeks || [];
  const groupKeys = executive ? ['company', 'managers'] : [teamGroup, 'personal'];
  const workloadCard = (key) => {
    const latest = weeks.at(-1);
    const personal = key === 'personal';
    return (
      <div className="min-w-0 rounded-lg border border-slate-200 bg-white p-4">
        <h3 className="font-bold">{groups[key]}</h3>
        <dl className="mt-3 grid gap-3 sm:grid-cols-2">
          {METRICS.map((metric) => {
            const value = latest ? plottedValue(latest, key, metric) : results[key]?.[metric];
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
                  <dd className="text-sm text-slate-600">{t(...QUALITY[status])}</dd>
                )}
              </div>
            );
          })}
        </dl>
      </div>
    );
  };

  const takeaway = finding && findingText();
  return (
    <section className="app-panel space-y-4" aria-labelledby={summaryId}>
      <h2 id={summaryId} className="text-xl font-bold">
        {executive
          ? t('Workload', 'Töökoormus')
          : t('This week in your team', 'Mis tiimis sel nädalal muutus?')}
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
          <div className="rounded-lg border border-teal-200 bg-teal-50 p-4">
            <p className="text-sm font-semibold">
              {finding.group
                ? groups[finding.group]
                : executive
                  ? t('Leadership summary', 'Juhtkonna kokkuvõte')
                  : groups.team}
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
                {t('Record a decision', 'Salvesta otsus')}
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
          {!executive && (
            <div className="space-y-1 rounded-lg border border-slate-200 p-3">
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
                  'Changes the team figures and team trend below. Your own figures and the weekly summary stay the same.',
                  'Muudab allpool tiimi arve ja joont. Sinu näitajad ja nädala kokkuvõte jäävad samaks.'
                )}
              </p>
            </div>
          )}
          <div className="grid gap-3 lg:grid-cols-2">
            {groupKeys.map((key) => (
              <React.Fragment key={key}>{workloadCard(key)}</React.Fragment>
            ))}
          </div>
          {weeks.length > 1 && (
            <div className="space-y-3">
              <h3 className="font-bold">
                {t('Last four completed weeks', 'Viimased neli lõppenud nädalat')}
              </h3>
              <div className="grid gap-3 xl:grid-cols-2">
                {METRICS.map((metric) => (
                  <WorkloadTrend
                    key={metric}
                    weeks={weeks}
                    groupKeys={groupKeys}
                    groups={groups}
                    metric={metric}
                    label={metricLabel(metric, false, true)}
                    date={date}
                    format={format}
                    t={t}
                    executive={executive}
                  />
                ))}
              </div>
              <p className="text-sm text-slate-600">
                {t(
                  'Solid line: comparable weeks. Dashed line: not directly comparable. A gap means there is no value to plot.',
                  'Pidev joon: võrreldavad nädalad. Katkendjoon: nädalad pole otse võrreldavad. Lünk: väärtus puudub.'
                )}
              </p>
              <details className="rounded-lg border border-slate-200 p-3">
                <summary className="cursor-pointer font-semibold">
                  {t('Exact weekly figures', 'Vaata numbreid')}
                </summary>
                <div className="mt-2 grid gap-3 lg:grid-cols-2">
                  {groupKeys.map((key) => (
                    <table key={key} className="w-full table-fixed text-left text-sm">
                      <caption className="mb-1 text-left font-semibold">{groups[key]}</caption>
                      <thead>
                        <tr>
                          <th scope="col" className="w-5/12 pb-2 pr-1">
                            {t('Week', 'Nädal')}
                          </th>
                          {METRICS.map((metric) => (
                            <th scope="col" key={metric} className="pb-2 pr-1">
                              {metricLabel(metric, key === 'personal', true)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {weeks.map((week) => (
                          <tr key={week.start} className="border-t border-slate-100">
                            <th scope="row" className="py-2 pr-1 font-normal">
                              {period(week.start, week.end, false)}
                            </th>
                            {METRICS.map((metric) => {
                              const value = plottedValue(week, key, metric);
                              return (
                                <td key={metric} className="py-2 pr-1">
                                  {value == null ? (
                                    <span aria-label={noData}>—</span>
                                  ) : (
                                    format(value) + (metric === 'meetingHours' ? ' h' : '')
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  ))}
                </div>
              </details>
            </div>
          )}
          {!!results.activity?.metrics?.length && (
            <section className="rounded-lg border border-slate-200 bg-white p-3">
              <h3 className="font-bold">
                {executive
                  ? t('Organisation · last complete week', 'Organisatsioon · viimane täisnädal')
                  : t(
                      'Team excluding managers · last complete week',
                      'Tiim ilma juhtideta · viimane täisnädal'
                    )}
              </h3>
              <dl className="grid gap-3 sm:grid-cols-2">
                {results.activity.metrics.map((m) => (
                  <div key={m.key}>
                    <dt>
                      {
                        {
                          teams_sent: t('Teams messages sent', 'Teamsis saadetud sõnumid'),
                          teams_after_hours: t(
                            'Teams messages sent after hours',
                            'Teamsis töövälisel ajal saadetud sõnumid'
                          ),
                          recurring_hours: t(
                            'Recurring meeting hours per calendar contributor',
                            'Korduvate koosolekute tunnid kalendrikasutaja kohta'
                          ),
                          back_to_back: t(
                            'Back-to-back transitions (0–5 min)',
                            'Järjestikused koosolekud (vahe 0–5 min)'
                          ),
                        }[m.key]
                      }
                    </dt>
                    <dd>
                      <strong>
                        {m.current == null
                          ? noData
                          : format(m.current) + (m.unit === 'h' ? ' h' : '')}
                      </strong>
                      {m.previous != null && (
                        <span className="text-sm text-slate-600">
                          {' '}
                          · {t('Previous week', 'Eelmisel nädalal')} {format(m.previous)}
                          {m.unit === 'h' ? ' h' : ''}
                        </span>
                      )}
                    </dd>
                  </div>
                ))}
                {Number.isFinite(results.activity.teamsWeekend28) && (
                  <div>
                    <dt>
                      {t(
                        'Weekend Teams messages over four weeks',
                        'Teamsi nädalavahetuse sõnumid kokku nelja nädalaga'
                      )}
                    </dt>
                    <dd>
                      <strong>{format(results.activity.teamsWeekend28)}</strong>
                    </dd>
                  </div>
                )}
              </dl>
            </section>
          )}
          {!!results.mail?.length && (
            <section className="rounded-lg border border-slate-200 bg-white p-3">
              <h3 className="font-bold">
                {t('Outlook · last complete week', 'Outlook · viimane täisnädal')}
              </h3>
              {!executive && <p>{t('Team excluding managers', 'Tiim ilma juhtideta')}</p>}
              {results.mail.map((m) => (
                <p key={m.key}>
                  {
                    {
                      email_sent: t('Sent', 'Saadetud'),
                      email_received: t('Received', 'Saabunud'),
                      email_after_hours: t(
                        'After-hours share of sent mail',
                        'Töövälisel ajal saadetud kirjade osakaal'
                      ),
                      email_weekend: t('Weekend sends', 'Nädalavahetusel saadetud kirjad'),
                      email_response_minutes: t(
                        'Median time to first reply',
                        'Esimese vastuse mediaanaeg'
                      ),
                      email_external: t(
                        'External share of sent mail',
                        'Välisaadressile saadetud kirjade osakaal'
                      ),
                    }[m.key]
                  }
                  :{' '}
                  {m.current == null
                    ? noData
                    : format(m.current) + (m.unit === '%' ? '%' : m.unit === 'min' ? ' min' : '')}
                </p>
              ))}
            </section>
          )}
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
