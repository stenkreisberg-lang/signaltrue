import React, { useEffect, useState } from 'react';
import {
  Activity,
  CalendarDays,
  ChevronDown,
  Info,
  Mail,
  MessageSquare,
  Network,
  Timer,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import api from '../../utils/api';
import './WorkPatternBrief28.css';

const names = {
  meeting_hours: [
    'Koosolekutunnid kalendrikasutaja kohta',
    'Meeting hours per calendar contributor',
    'Kalendris kirjas olnud koosolekutunnid, jagatud mõõdetud kalendrikasutajate arvuga. Ei mõõda tegelikku osalemist.',
    'Recorded calendar meeting hours divided by the number of contributors. Does not measure attendance.',
  ],
  focus_time: [
    'Vaba kalendriaeg kasutaja kohta',
    'Available calendar time per contributor',
    'Tööaja jooksul nähtud pikemad vahed koosolekute vahel. Ei mõõda keskendumist ega tegelikke töötunde.',
    'Observed longer gaps between calendar events during working hours. Does not measure focus or hours worked.',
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

export function WorkPatternBrief28({ report, history }) {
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
  return (
    <div className="wp28">
      <aside className="wp28-side">
        <Link to="/app/overview" className="wp28-brand">
          <Activity size={20} /> SignalTrue
        </Link>
        <p>{report.orgName}</p>
        <nav aria-label={t('Analüüs', 'Analytics')}>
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
          <Link to="/app/work-network">
            <Network size={16} aria-hidden />
            {t('Tiimide koostöö', 'Team collaboration')}
          </Link>
          <Link to="/app/latest-brief?view=legacy#action-reviews">
            <CalendarDays size={16} aria-hidden />
            {t('Tegevuste järelkontroll', 'Action follow-up')}
          </Link>
        </nav>
      </aside>
      <main className="wp28-main">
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
          <div className="wp28-reference">
            <span>{t('Võrdlusjoon graafikul', 'Chart reference')}</span>
            <strong>
              {t('Oma kuni 6 nädala keskmine', 'Own comparable history, up to 6 weeks')}
            </strong>
          </div>
        </div>
        <header className="wp28-title">
          <h1>{t('Kuidas töökorraldus muutus?', 'How did work patterns change?')}</h1>
          <p>
            {date(report.periodStart)} – {until(report.periodEnd, true)} ·{' '}
            {t('Viimane nädal', 'Latest week')}: {date(report.latestWeekStart)} –{' '}
            {until(report.periodEnd)}
          </p>
        </header>
        {review && (
          <section className="wp28-notice" id="data-check">
            <strong>{labels.flag}</strong>
            <p>
              {t('Pikim arvesse läinud kalendrikirje', 'Longest recorded calendar entry')}:{' '}
              {Math.floor(review.longestMinutes / 60)} h {Math.round(review.longestMinutes % 60)}{' '}
              min.{' '}
              {t(
                'Enne järeldust kontrolli, mis kirje see oli.',
                'Check what this entry represents before drawing a conclusion.'
              )}
            </p>
          </section>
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
                  <p>
                    {metric.sources.join(' / ')}{' '}
                    {metric.contributors != null &&
                      ' · ' +
                        t('Katvus', 'Coverage') +
                        ': ' +
                        metric.contributors +
                        '/' +
                        metric.population}
                  </p>
                  <details>
                    <summary>
                      <Info size={14} aria-hidden />
                      {t('Mida see tähendab?', 'What does this mean?')}
                    </summary>
                    <p>{t(helpEt, helpEn)}</p>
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
        <section className="wp28-next">
          <div>
            <h2>{t('Järgmine samm', 'Next step')}</h2>
            <p>
              {selected.nextAction ||
                (review
                  ? t(
                      'Personalijuht kontrollib pikki kalendrikirjeid enne töökorralduse muutmist.',
                      'HR should check long calendar entries before changing how teams work.'
                    )
                  : t(
                      'Valige üks võrreldav muutus ning leppige kokku tegevus ja kontrollkuupäev.',
                      'Pick one comparable change and agree an action and review date.'
                    ))}
            </p>
          </div>
          {review ? (
            <a href="#data-check">{t('Ava kontroll', 'Review the evidence')}</a>
          ) : (
            <Link to="/app/latest-brief?view=legacy#action-reviews">
              {t('Ava järelkontroll', 'Open action follow-up')}
            </Link>
          )}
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
      </main>
    </div>
  );
}

export default function WeeklyBriefEntry({ Legacy }) {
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
            fallback: !reportId && [403, 404].includes(error.response?.status),
            error: true,
          });
      });
    return () => {
      active = false;
    };
  }, [request, reportId, email]);
  if (archived || (result?.request === request && result.fallback)) return <Legacy />;
  if (result?.request !== request)
    return (
      <p className="p-6" role="status">
        Laadin aruannet… / Loading report…
      </p>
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
  return <WorkPatternBrief28 {...result.data} />;
}
