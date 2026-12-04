import React, { useEffect, useState } from 'react';
import {
  Activity,
  CalendarDays,
  ChevronDown,
  Info,
  Mail,
  MessageSquare,
  Timer,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../../utils/api';
import AppShell from '../../components/app/AppShell';
import './WorkPatternBrief28.css';

const names = {
  meeting_hours: [
    'Kalendrisse märgitud koosolekuaeg kasutaja kohta',
    'Scheduled meeting time per calendar contributor',
    'Kalendris kirjas olnud koosolekutunnid, jagatud mõõdetud kalendrikasutajate arvuga. Ei mõõda tegelikku osalemist.',
    'Recorded calendar meeting hours divided by the number of contributors. Does not measure attendance.',
  ],
  focus_time: [
    'Pikemad koosolekuteta ajad kalendris',
    'Long calendar gaps between meetings',
    'Keskmine ajakulu vähemalt 90-minutilistes vahedes koosolekute vahel tööajal. See ei mõõda keskendumist ega tegelikke töötunde.',
    'Average time in observed gaps of at least 90 minutes between meetings during working hours. This does not measure focus or hours worked.',
  ],
  after_hours: [
    'Tööväliste sõnumite osakaal',
    'Share of after-hours messages',
    'Väljaspool määratud tööaega ja nädalavahetusel saadetud sõnumite osakaal. Sõnumite sisu ei kasutata.',
    'Share of measured messages sent outside configured working hours. Message content is not used.',
  ],
};

function Chart({ metric, date, format, title, labels }) {
  const values = metric.points.map((point) => point.value).filter(Number.isFinite);
  const max = Math.max(1, ...values, metric.baseline ?? 0);
  const x = (i) => 32 + i * 87;
  const y = (v) => 69 - (v / max) * 55;
  return (
    <svg className="wp28-chart" viewBox="0 0 323 94" role="img" aria-label={title}>
      <title>{title}</title>
      <desc>
        {metric.points
          .map(
            (point) =>
              `${date(point.start)}: ${format(point.value, metric.unit)}${point.flagged ? ' (' + labels.flag + ')' : ''}`
          )
          .join('; ')}
      </desc>
      {[0, 0.5, 1].map((step) => (
        <line
          key={step}
          x1={x(0)}
          y1={y(step * max)}
          x2={x(3)}
          y2={y(step * max)}
          stroke="#e6eef2"
        />
      ))}
      {Number.isFinite(metric.baseline) && (
        <line
          x1={x(0)}
          y1={y(metric.baseline)}
          x2={x(3)}
          y2={y(metric.baseline)}
          stroke="#829ba7"
          strokeDasharray="4 4"
        />
      )}
      {metric.points.map((point, i) => {
        const previous = metric.points[i - 1];
        const shown = Number.isFinite(point.value);
        return (
          <g key={point.start}>
            {shown && previous && Number.isFinite(previous.value) && point.continuous && (
              <line
                x1={x(i - 1)}
                y1={y(previous.value)}
                x2={x(i)}
                y2={y(point.value)}
                stroke="#236ca9"
                strokeWidth="2.5"
              />
            )}
            {shown && (
              <circle
                cx={x(i)}
                cy={y(point.value)}
                r={point.flagged ? 4.3 : 3.5}
                fill={point.flagged ? '#fff4db' : '#236ca9'}
                stroke={point.flagged ? '#98631a' : 'none'}
                strokeWidth={2}
              >
                <title>
                  {date(point.start)}: {format(point.value, metric.unit)}
                </title>
              </circle>
            )}
            <text x={x(i)} y={87} textAnchor="middle" fill="#516773" fontSize="10">
              {date(point.start)}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function displayUser() {
  try {
    return JSON.parse(localStorage.getItem('user'));
  } catch {
    return null;
  }
}

export function WorkPatternBrief28({ report, history, overview = false, supportPreview = false }) {
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState('');
  const et = report.locale === 'et';
  const t = (a, b) => (et ? a : b);
  const locale = et ? 'et-EE' : 'en-GB';
  const date = (value, full = false) =>
    new Date(value).toLocaleDateString(locale, {
      day: 'numeric',
      month: full ? 'long' : 'numeric',
      ...(full ? { year: 'numeric' } : {}),
      timeZone: report.timezone,
    });
  const until = (value, full = false) => date(+new Date(value) - 1, full);
  const fmt = (n, unit) =>
    Number.isFinite(n)
      ? new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(n) +
        (unit === '%' ? '%' : ' h')
      : '—';
  const selected =
    report.groups.find((group) => group.key === params.get('group')) || report.groups[0];
  const set = (key, value) => {
    const next = new URLSearchParams(params);
    next.set(key, value);
    setParams(next);
  };
  const labels = {
    organisation: t('Kogu organisatsioon', 'Whole organization'),
    managers: t('Juhtide tiim', 'Management team'),
    flag: t('Vajab andmekontrolli', 'Needs data review'),
  };
  const status = (metric) =>
    ({
      review: labels.flag,
      unavailable: t('Andmeid pole piisavalt', 'Insufficient data'),
      different_coverage: t('Eelmine nädal ei ole võrreldav', 'Prior week is not comparable'),
    })[metric.status];
  const tabs = [
    ['', Activity, t('Töökorraldus', 'Work patterns')],
    ['meeting_hours', CalendarDays, t('Koosolekud', 'Meetings')],
    ['focus_time', Timer, t('Kalendriaeg', 'Calendar time')],
    ['after_hours', MessageSquare, t('Tööväline suhtlus', 'After-hours messages')],
  ];
  const metrics = selected.metrics.filter((item) => !filter || item.key === filter);
  const review = selected.calendarReview;
  const decision = selected.decision || {
    kind: review ? 'calendar_check' : 'verify_coverage',
    headline: review
      ? t(
          'Kontrolli koosolekuaega enne järeldust',
          'Check the calendar before drawing a conclusion'
        )
      : t('Vaata viimase nädala näitajaid', 'Review the latest week’s measures'),
    evidence: review
      ? t('Pikim kalendrikirje: ', 'Longest calendar entry: ') +
        Math.floor(review.longestMinutes / 60) +
        ' h ' +
        Math.round(review.longestMinutes % 60) +
        ' min.'
      : t('Võrdle viimast nädalat eelmisega.', 'Compare the latest week with the previous week.'),
    meaning: t(
      'Kalender näitab planeeritud aega, mitte tegelikku osalemist.',
      'Calendar data shows scheduled time, not actual attendance.'
    ),
    action:
      selected.nextAction ||
      t('Kontrolli enne otsust andmeallikaid.', 'Check the data sources before deciding.'),
  };
  const pageLink = '/app/latest-brief?report=' + report.id + '&group=' + selected.key;
  const needsCheck = decision.kind === 'calendar_check' || decision.kind === 'verify_coverage';
  const reviewLink =
    decision.kind === 'calendar_check' ? '#data-check' : '/app/signal-coverage#source-status';
  const actionLink = '/app/actions#start';
  return (
    <AppShell
      user={displayUser()}
      width="wide"
      locale={report.locale}
      section={overview ? t('Ülevaade', 'Overview') : t('Aruanded', 'Reports')}
    >
      <div className="wp28-main">
        {supportPreview && (
          <p className="wp28-notice" role="note">
            {t(
              'Superadmini eelvaade. Siin näed organisatsiooni koondandmeid. Vaade ei kinnita, mida üksik tiimijuht oma kontoga näeb.',
              'Superadmin preview. This shows organisation-level results. It does not confirm what an individual team manager can see.'
            )}
          </p>
        )}
        <div className="wp28-controls">
          <label>
            {t('Rühm', 'Group')}
            <div className="wp28-select">
              <select value={selected.key} onChange={(e) => set('group', e.target.value)}>
                {report.groups.map((group) => (
                  <option key={group.key} value={group.key}>
                    {labels[group.key]}
                  </option>
                ))}
              </select>
              <ChevronDown size={16} aria-hidden />
            </div>
          </label>
          <label>
            {t('Periood · viimased 4 nädalat', 'Period · last four weeks')}
            <div className="wp28-select">
              <select value={report.id} onChange={(e) => set('report', e.target.value)}>
                {history.map((item) => (
                  <option value={item.id} key={item.id}>
                    {item.periodStart ? date(item.periodStart) + ' – ' : ''}
                    {until(item.periodEnd, true)}
                  </option>
                ))}
              </select>
              <ChevronDown size={16} aria-hidden />
            </div>
          </label>
        </div>
        <header className="wp28-title">
          <h1>
            {overview
              ? t('Ülevaade', 'Overview')
              : t('Kuidas töökorraldus muutus?', 'How did work patterns change?')}
          </h1>
          <p>
            {date(report.periodStart)} – {until(report.periodEnd, true)} ·{' '}
            {t('Viimane nädal', 'Latest week')}: {date(report.latestWeekStart)} –{' '}
            {until(report.periodEnd)}
          </p>
        </header>
        <section
          className={'wp28-decision' + (needsCheck ? ' wp28-decision-check' : '')}
          aria-labelledby="wp28-decision-heading"
        >
          <h2 id="wp28-decision-heading">{decision.headline}</h2>
          <dl>
            <div>
              <dt>{t('Mis muutus?', 'What changed?')}</dt>
              <dd>{decision.evidence}</dd>
            </div>
            <div>
              <dt>{t('Mida see tähendab?', 'What does it mean?')}</dt>
              <dd>{decision.meaning}</dd>
            </div>
            <div>
              <dt>{t('Järgmine samm', 'Next step')}</dt>
              <dd>{decision.action}</dd>
            </div>
          </dl>
          <div className="wp28-decision-links">
            {needsCheck ? (
              decision.kind === 'calendar_check' ? (
                <a href={reviewLink}>{t('Vaata, mida kontrollida', 'See what to check')}</a>
              ) : (
                <Link to={reviewLink}>{t('Kontrolli andmeallikaid', 'Check data sources')}</Link>
              )
            ) : decision.kind !== 'stable' && decision.kind !== 'watch' ? (
              <Link to={actionLink}>{t('Pane järgmine samm kirja', 'Record the next step')}</Link>
            ) : (
              <Link to="/app/actions#reviews">
                {t('Vaata pooleliolevaid tegevusi', 'See actions in progress')}
              </Link>
            )}
            {overview && (
              <Link to={pageLink}>
                {t('Ava sama nelja nädala aruanne', 'Open this exact four-week report')}
              </Link>
            )}
          </div>
        </section>
        {review && (
          <details className="wp28-notice" id="data-check" open>
            <summary>{labels.flag}</summary>
            <p>
              {t(
                'Outlookis vaata ebatavaliselt pikki kirjeid: kas tegu oli koosoleku, mitmepäevase sündmuse või kalendribroneeringuga?',
                'In Outlook, check unusually long entries: was it a meeting, a multiday event, or a calendar reservation?'
              )}
            </p>
            <Link to="/app/signal-coverage#source-status">
              {t('Vaata andmeallikate seisu', 'Check source status')}
            </Link>
          </details>
        )}
        {!overview && (
          <nav className="wp28-filters" aria-label={t('Mõõdikute valik', 'Choose metrics')}>
            {tabs.map(([key, Icon, label]) => (
              <button
                type="button"
                key={key}
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
              >
                <Icon size={16} aria-hidden />
                {label}
              </button>
            ))}
          </nav>
        )}
        <section
          className="wp28-evidence"
          aria-label={t('Nädalate mõõdikud', 'Weekly measurements')}
        >
          <div className="wp28-row wp28-head" aria-hidden="true">
            <span>{t('Mõõdik', 'Metric')}</span>
            <span>{t('Viimane nädal', 'Latest week')}</span>
            <span>{t('4 nädala ajalugu', 'Four-week history')}</span>
          </div>
          {metrics.map((metric) => {
            const [labelEt, labelEn, helpEt, helpEn] = names[metric.key];
            const label = t(labelEt, labelEn);
            return (
              <article className="wp28-row" key={metric.key}>
                <div>
                  <h2>{label}</h2>
                  <details>
                    <summary>
                      <Info size={14} aria-hidden />
                      {t('Mida see tähendab?', 'What does this mean?')}
                    </summary>
                    <p>{t(helpEt, helpEn)}</p>
                    {metric.contributors != null && (
                      <p>
                        {t('Andmed olemas', 'Data available')}: {metric.contributors}/
                        {metric.population}
                        {metric.sources.length ? ' · ' + metric.sources.join(' / ') : ''}
                      </p>
                    )}
                    {metric.meetingBreakdown && (
                      <p>
                        {t('Viimase nädala kalendriajast', 'Scheduled time last week')}:{' '}
                        {fmt(metric.meetingBreakdown.recurring, 'h')}{' '}
                        {t('korduvad koosolekud', 'recurring meetings')} ·{' '}
                        {fmt(metric.meetingBreakdown.other, 'h')}{' '}
                        {t('muud kirjed', 'other entries')}
                      </p>
                    )}
                  </details>
                </div>
                <div className={'wp28-value' + (metric.status === 'review' ? ' wp28-review' : '')}>
                  <strong>{fmt(metric.current, metric.unit)}</strong>
                  {metric.previous != null && (
                    <span>
                      {t('Eelmisel nädalal', 'Prior week')}: {fmt(metric.previous, metric.unit)}
                    </span>
                  )}
                  {status(metric) && <span>{status(metric)}</span>}
                  {metric.baseline != null && (
                    <span>
                      {t('Oma võrdlus', 'Own baseline')}: {fmt(metric.baseline, metric.unit)}
                    </span>
                  )}
                </div>
                <Chart metric={metric} date={date} format={fmt} title={label} labels={labels} />
              </article>
            );
          })}
        </section>
        <div className="wp28-footer">
          <Link to="/app/latest-brief?view=legacy">
            {t('Vaata senist aruannet', 'View the previous report layout')}
          </Link>
          <Link to={'/app/latest-brief?report=' + report.id + '&format=email'}>
            <Mail size={14} aria-hidden />
            {t('E-kirja eelvaade', 'Email preview')}
          </Link>
        </div>
      </div>
    </AppShell>
  );
}

export default function WeeklyBriefEntry({ Legacy, overview = false }) {
  const [params] = useSearchParams();
  const reportId = params.get('report') || '';
  const archived = params.get('view') === 'legacy' && !reportId;
  const email = params.get('format') === 'email';
  const request = archived ? '' : reportId + ':' + email;
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!request) return undefined;
    let active = true;
    api
      .get('/weekly-brief/work-patterns-28', {
        params: {
          ...(reportId ? { report: reportId } : {}),
          ...(email ? { format: 'email' } : {}),
        },
      })
      .then(({ data }) => {
        if (active) setResult({ request, data });
      })
      .catch((error) => {
        if (active)
          setResult({
            request,
            fallback:
              (!reportId &&
                error.response?.status === 404 &&
                (error.response.data?.code === 'ROLLING_BRIEF_DISABLED' ||
                  error.response.data?.message === 'Four-week dashboard is not enabled')) ||
              (overview &&
                error.response?.status === 403 &&
                error.response.data?.message === 'Insufficient current role'),
            support:
              error.response?.data?.code === 'SUPPORT_PREVIEW_ONLY' ||
              (error.response?.status === 403 &&
                error.response?.data?.message === 'Not authorized'),
            error: true,
          });
      });
    return () => {
      active = false;
    };
  }, [request, reportId, email, overview]);
  if (archived || (result?.request === request && result.fallback)) return <Legacy />;
  if (result?.request !== request)
    return (
      <p className="p-6" role="status">
        Laadin aruannet… / Loading report…
      </p>
    );
  if (result?.support)
    return (
      <AppShell user={displayUser()} width="wide" section="Tehnilise toe vaade" locale="et">
        <section className="app-panel" role="status">
          <h1 className="text-xl font-semibold">Tehnilise toe vaade</h1>
          <p>
            Uut privaatset aruannet näeb ainult volitatud töökontoga, mitte tehnilise toe vaates.
          </p>
          {!reportId && (
            <Link
              className="mt-4 inline-block underline"
              to={overview ? '/app/overview?view=legacy' : '/app/latest-brief?view=legacy'}
            >
              Ava varasem ülevaade
            </Link>
          )}
        </section>
      </AppShell>
    );
  if (result?.error)
    return (
      <p className="p-6" role="alert">
        See aruanne ei ole saadaval. / This saved report is unavailable.
      </p>
    );
  if (email)
    return (
      <iframe
        className="wp28-email-preview"
        title="E-kirja eelvaade / Email preview"
        srcDoc={result.data}
        sandbox=""
      />
    );
  return <WorkPatternBrief28 {...result.data} overview={overview} />;
}
