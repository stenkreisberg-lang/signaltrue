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
import WeeklyComparisons, { WeeklyResponse } from './WeeklyComparisons';

const names = {
  teams_sent: [
    'Teamsis saadetud sõnumid',
    'Teams messages sent',
    'Arvesse lähevad mõõdetud vestluste ja kanalite sõnumid, mille saatja on tuvastatud. Sama sõnum läheb arvesse üks kord.',
    'Counts observed chat and channel messages from identified contributors once each.',
  ],
  teams_after_hours: [
    'Teamsis väljaspool tööaega saadetud sõnumid',
    'Teams messages sent after hours',
    'Töövälisel ajal ja nädalavahetusel saadetud sõnumid organisatsiooni kohaliku aja järgi.',
    'Messages sent outside scheduled hours, including weekends, in the organisation’s time zone.',
  ],
  recurring_hours: [
    'Korduvate koosolekute tunnid kasutaja kohta',
    'Recurring meeting hours per calendar contributor',
    'Korduvatele koosolekutele planeeritud aeg jagatud mõõdetud kalendrikasutajate arvuga. See aeg sisaldub koosolekute kogumahus.',
    'Scheduled recurring meeting hours divided by all measured calendar contributors. Already included in meeting time.',
  ],
  back_to_back: [
    'Järjestikused koosolekud',
    'Back-to-back transitions',
    'Mitu korda algas järgmine koosolek kuni viis minutit pärast eelmise lõppu. Iga kalendrit arvestatakse eraldi. Kattuvate aegade korral loeb hilisem lõpp.',
    'Total transitions with 0–5 minutes between meetings per calendar, using the latest end of overlapping meetings.',
  ],
  email_response_minutes: [
    'Outlook · esimese vastuse mediaanaeg',
    'Outlook · median time to first reply',
    'Aeg kirja saabumisest esimese otsese vastuseni kuni seitsme päeva jooksul. Arvestame ainult usaldusväärselt seotud kirju.',
    'Elapsed minutes to the first directly linked response within seven days. Only reliably matched messages are included.',
  ],
  email_sent: [
    'Outlook · saadetud kirjad',
    'Outlook · sent emails',
    'Tiimi saadetud kirjade arv.',
    'Number of messages sent.',
  ],
  email_received: [
    'Outlook · saabunud kirjad',
    'Outlook · received emails',
    'Saabunud kirjad ei näita töötamist.',
    'Incoming mail is not evidence of work.',
  ],
  email_after_hours_count: [
    'Outlook · töövälisel ajal saadetud kirjad',
    'Outlook · emails sent after hours',
    'Töövälisel ajal saadetud kirjade arv. Saabunud kirju ei arvestata.',
    'Sent outside working hours. Incoming messages are excluded.',
  ],
  email_after_hours: [
    'Töövälisel ajal saadetud kirjade osakaal',
    'After-hours share of sent mail',
    'Töövälisel ajal saadetud kirjade osakaal kõigist saadetud kirjadest.',
    'Share of sent mail outside working hours.',
  ],
  email_weekend: [
    'Nädalavahetusel saadetud kirjad',
    'Weekend mail',
    'Laupäeval ja pühapäeval saadetud kirjad.',
    'Emails sent on Saturday and Sunday.',
  ],
  email_external: [
    'Välisaadressile saadetud kirjade osakaal',
    'External share of sent mail',
    'Vähemalt üks saaja oli väljaspool organisatsiooni domeeni.',
    'At least one visible recipient outside the organisation domain.',
  ],
  meeting_hours: [
    'Kalendrisse märgitud koosolekuaeg kasutaja kohta',
    'Scheduled meeting time per calendar contributor',
    'Koosolekuaeg kalendrikasutaja kohta. Ühe osalejaga kirjed jäävad välja, kattuv aeg läheb arvesse üks kord. Tegelik osalemine pole teada.',
    'Scheduled time per calendar contributor. Single-participant entries are excluded and overlaps count once. Attendance is unknown.',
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

function Chart({ metric, date, format, title }) {
  const points = metric.points.map((point, index) =>
    point.flagged || (metric.status === 'review' && index === metric.points.length - 1)
      ? { ...point, value: null }
      : point
  );
  const values = points.map((point) => point.value).filter(Number.isFinite);
  const max = Math.max(1, ...values, metric.baseline ?? 0);
  const x = (i) => 32 + i * 87;
  const y = (v) => 69 - (v / max) * 55;
  return (
    <svg className="wp28-chart" viewBox="0 0 323 94" role="img" aria-label={title}>
      <title>{title}</title>
      <desc>
        {points
          .map((point) => `${date(point.start)}: ${format(point.value, metric.unit)}`)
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
      {points.map((point, i) => {
        const previous = points[i - 1];
        const shown = Number.isFinite(point.value);
        return (
          <g key={point.start}>
            {shown && previous && Number.isFinite(previous.value) && (
              <line
                x1={x(i - 1)}
                y1={y(previous.value)}
                x2={x(i)}
                y2={y(point.value)}
                stroke="#236ca9"
                strokeWidth="2.5"
                strokeDasharray={point.continuous ? undefined : '5 4'}
                data-trend-segment={point.continuous ? 'comparable' : 'different-coverage'}
              />
            )}
            {shown && (
              <circle cx={x(i)} cy={y(point.value)} r={3.5} fill="#236ca9">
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

export function WorkPatternBrief28({
  report,
  history,
  overview = false,
  supportPreview = false,
  privacyRestricted = false,
  activityAvailable = false,
  archiveRestricted = false,
  activity = false,
  calendarDiagnostics,
  actionStatus,
}) {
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
        (unit === '%' ? '%' : unit === 'count' ? '' : unit === 'min' ? ' min' : ' h')
      : '—';
  const selected =
    report.groups.find((group) => group.key === params.get('group')) || report.groups[0];
  const set = (key, value) => {
    const next = new URLSearchParams(params);
    if (key === 'report') next.delete('view');
    next.set(key, value);
    setParams(next);
  };
  const labels = {
    organisation: t('Kogu organisatsioon', 'Whole organization'),
    managers: t('Juhtide tiim', 'Management team'),
  };
  const status = (metric) =>
    ({
      review: t('Andmeid pole piisavalt', 'Insufficient data'),
      unavailable: t('Andmeid pole piisavalt', 'Insufficient data'),
      different_coverage: t('Eelmine nädal ei ole võrreldav', 'Prior week is not comparable'),
    })[metric.status];
  const tabs = [
    ['', Activity, t('Töökorraldus', 'Work patterns')],
    ['meeting_hours', CalendarDays, t('Koosolekud', 'Meetings')],
    ['focus_time', Timer, t('Kalendriaeg', 'Calendar time')],
    ['after_hours', MessageSquare, t('Sõnumid', 'Messages')],
    ...(selected.metrics.some((m) => m.key.startsWith('email_'))
      ? [['email', Mail, t('E-kirjad', 'Email')]]
      : []),
  ];
  // The backend owns validation. Do not surface legacy operational instructions
  // if the old backend is still serving during a deployment.
  const decision =
    selected.decision && !['calendar_check', 'verify_coverage'].includes(selected.decision.kind)
      ? selected.decision
      : {
          kind: 'limited',
          headline: t('Vaata viimase nädala näitajaid', 'Review the latest week’s measures'),
          evidence: t(
            'Allpool on viimase nädala näitajad ja nelja nädala vaade.',
            'See the latest measures and four-week trends below.'
          ),
          meaning: t(
            'Kui andmeid pole piisavalt, jääb näitaja kuvamata.',
            'A measure is left blank if there is not enough data.'
          ),
          action: t(
            'Vaata, mis on järgmiseks nädalaks muutunud.',
            'See what has changed in the next report.'
          ),
        };
  const currentChart =
    selected.metrics.find((metric) => metric.key === decision.kind) ||
    selected.metrics.find(
      (metric) =>
        Number.isFinite(metric.current) &&
        metric.status !== 'review' &&
        metric.points.at(-1)?.flagged !== true
    );
  const metrics = overview
    ? currentChart
      ? [currentChart]
      : []
    : selected.metrics.filter(
        ({ key }) =>
          !filter ||
          key === filter ||
          (filter === 'after_hours' && key.startsWith('teams_')) ||
          (filter === 'meeting_hours' && ['recurring_hours', 'back_to_back'].includes(key)) ||
          (filter === 'email' && key.startsWith('email_'))
      );
  const mail = metrics.find(
    (m) =>
      m.key.startsWith('email_') &&
      Number.isFinite(m.current) &&
      m.status !== 'review' &&
      !m.points.at(-1)?.flagged
  );
  const scope = labels[selected.key];
  const pageLink =
    '/app/latest-brief?' +
    new URLSearchParams({
      report: report.id,
      group: selected.key,
    });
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
        {supportPreview && calendarDiagnostics?.periods?.some((week) => week.entryCount > 0) && (
          <details className="wp28-notice">
            <summary>
              {t(
                'Automaatne andmekontroll · kogu organisatsioon',
                'Automatic data checks · whole organisation'
              )}
            </summary>
            <p>
              {t(
                'Kuvatakse automaatselt arvestusest välja jäetud pikki kalendrikirjeid. Seda vaadet kliendile ei kuvata.',
                'Long calendar entries were excluded automatically. This section is not shown to clients.'
              )}
            </p>
            <ul>
              {calendarDiagnostics.periods
                .filter((week) => week.entryCount > 0)
                .map((week) => (
                  <li key={week.start}>
                    {date(week.start)} – {until(week.end)}: {week.entryCount}{' '}
                    {t('kirjet', 'entries')}
                  </li>
                ))}
            </ul>
          </details>
        )}
        <header className="wp28-title">
          <h1>
            {overview
              ? t('Ülevaade', 'Overview')
              : t('Kuidas töökorraldus muutus?', 'How did work patterns change?')}
          </h1>
          <p>
            <strong>{scope}</strong> · {t('Viimane nädal', 'Latest week')}:{' '}
            {date(report.latestWeekStart)} – {until(report.periodEnd)}
          </p>
          <p>
            {t('Neli nädalat', 'Four weeks')}: {date(report.periodStart)} –{' '}
            {until(report.periodEnd, true)}
          </p>
        </header>
        {privacyRestricted && (
          <p role="status">
            {t(
              'Selle varasema aruande näitajaid ei kuvata, sest rühma suurust ei saa uute privaatsusreeglite järgi kinnitada.',
              'This archive has no evidence that the figures meet current privacy requirements.'
            )}
          </p>
        )}
        {activityAvailable && (
          <div className="wp28-activity">
            <span>
              {activity
                ? t(
                    'Lisamõõdikud on arvutatud sama perioodi praeguste andmetega. Saadetud aruanne on muutmata.',
                    'Recalculated for the same dates using current data. The delivered report remains unchanged.'
                  )
                : t(
                    'Vaata ka Teamsi sõnumite arvu ja järjestikuseid koosolekuid.',
                    'See Teams message counts and back-to-back meetings.'
                  )}
            </span>
            {archiveRestricted ? (
              <span>
                {t(
                  'Algse aruande rühmade suurust ei saa praeguste privaatsusreeglite järgi kinnitada. Seetõttu näed siin ainult uuesti arvutatud koondandmeid.',
                  'The original group sizes cannot be verified under current privacy rules. Only recalculated totals are shown here.'
                )}
              </span>
            ) : (
              <Link to={activity ? pageLink : pageLink + '&view=activity'}>
                {activity
                  ? t('Ava saadetud aruanne', 'Open saved report')
                  : t('Vaata lisamõõdikuid', 'View additional metrics')}
              </Link>
            )}
          </div>
        )}
        {(!overview || report.groups.length > 1) && (
          <div className="wp28-controls">
            {report.groups.length > 1 && (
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
            )}
            {!overview && (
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
            )}
          </div>
        )}
        <section className="wp28-decision" aria-labelledby="wp28-decision-heading">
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
              {decision.goal && (
                <dd>
                  {decision.goal} · {t('Kontroll', 'Review')} {date(decision.reviewDate, true)}
                </dd>
              )}
            </div>
          </dl>
          {actionStatus && !supportPreview && !activity && selected.key === 'organisation' && (
            <WeeklyResponse key={report.id} id={report.id} initial={actionStatus} t={t} />
          )}
          <div className="wp28-decision-links">
            {!['stable', 'watch', 'limited'].includes(decision.kind) && (
              <Link
                to={actionLink}
                state={{
                  reportDecision: {
                    kind: decision.kind,
                    action: decision.action,
                    evidence:
                      scope +
                      ' · ' +
                      date(report.latestWeekStart) +
                      ' – ' +
                      until(report.periodEnd) +
                      ': ' +
                      decision.evidence,
                  },
                }}
              >
                {t('Pane järgmine samm kirja', 'Record the next step')}
              </Link>
            )}
            <Link to="/app/actions#reviews">
              {t('Vaata pooleliolevaid tegevusi', 'Review ongoing actions')}
            </Link>
            {overview && (
              <Link className="wp28-primary-link" to={pageLink}>
                {t('Ava sama nelja nädala aruanne', 'Open this exact four-week report')}
              </Link>
            )}
          </div>
        </section>
        {!overview && !filter && <WeeklyComparisons group={selected} t={t} fmt={fmt} />}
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
        {metrics.length > 0 && (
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
              const withheld = metric.status === 'review' || metric.points.at(-1)?.flagged === true;
              const [labelEt, labelEn, helpEt, helpEn] = names[metric.key] || [
                metric.key,
                metric.key,
                '',
                '',
              ];
              const label = metric.availability
                ? t('Koosolekuvaba aeg (90+ min)', 'Meeting-free time (90+ min)')
                : t(labelEt, labelEn);
              return (
                <article className="wp28-row" key={metric.key}>
                  <div>
                    <h2>{label}</h2>
                    <details>
                      <summary>
                        <Info size={14} aria-hidden />
                        {t('Mida see tähendab?', 'What does this mean?')}
                      </summary>
                      <p>
                        {metric.availability
                          ? t(
                              'Tööajal on arvestatud ka esimesele koosolekule eelnevat ja viimasele järgnevat aega. See ei mõõda keskendumist.',
                              'Includes open time before the first and after the last meeting in working hours. This does not measure focus.'
                            )
                          : t(helpEt, helpEn)}
                      </p>
                      {metric.availability && !metric.availability.full && (
                        <p>
                          {t('Ainult koosolekutega päevad.', 'Only days with observed meetings.')}
                        </p>
                      )}
                      {!withheld &&
                        !metric.key.startsWith('email_') &&
                        metric.contributors != null && (
                          <p>
                            {t('Andmed olemas', 'Data available')}: {metric.contributors}/
                            {metric.population}
                            {metric.sources.length ? ' · ' + metric.sources.join(' / ') : ''}
                          </p>
                        )}
                      {!withheld && metric.teamsBreakdown && (
                        <p>
                          {t('Vestlused', 'Chats')} {fmt(metric.teamsBreakdown.chat, 'count')} ·{' '}
                          {t('Kanalid', 'Channels')} {fmt(metric.teamsBreakdown.channel, 'count')}
                          {t(
                            '. Kriips tähendab, et andmeid pole piisavalt.',
                            '. A dash means insufficient data.'
                          )}
                        </p>
                      )}
                      {!withheld && metric.meetingBreakdown && (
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
                  <div className="wp28-value">
                    <strong>{fmt(withheld ? null : metric.current, metric.unit)}</strong>
                    {!withheld && metric.previous != null && (
                      <span>
                        {t('Eelmisel nädalal', 'Prior week')}: {fmt(metric.previous, metric.unit)}
                      </span>
                    )}
                    {status(metric) && <span>{status(metric)}</span>}
                    {!withheld && metric.comparison28 && (
                      <span>
                        {t('4 nädala keskmised', 'Four-week averages')}:{' '}
                        {fmt(metric.comparison28.previous, metric.unit)} →{' '}
                        {fmt(metric.comparison28.current, metric.unit)}
                      </span>
                    )}
                    {!withheld && metric.baseline != null && (
                      <span>
                        {t('Oma võrdlus', 'Own baseline')}: {fmt(metric.baseline, metric.unit)}
                      </span>
                    )}
                  </div>
                  <Chart metric={metric} date={date} format={fmt} title={label} />
                </article>
              );
            })}
          </section>
        )}
        {!overview &&
          (!filter || filter === 'after_hours') &&
          Number.isFinite(selected.teamsWeekend28) && (
            <p className="wp28-activity">
              {t(
                'Teamsis nädalavahetustel saadetud sõnumeid nelja nädala jooksul kokku',
                'Weekend Teams messages over all four weeks'
              )}{' '}
              <strong>{selected.teamsWeekend28}</strong>
            </p>
          )}
        {!overview && mail && (
          <p className="wp28-activity">
            {Number.isSafeInteger(mail.population) && mail.population > 0 && (
              <strong>
                {t('Outlooki postkaste ', 'Outlook mailboxes ') + mail.population + '. '}
              </strong>
            )}
            {t(
              'E-kirjade arvu näitame ainult siis, kui kõigi arvestusse kaasatud postkastide andmed on olemas terve nädala kohta. Kriips tähistab puuduvat või privaatsuse kaitseks peidetud näitajat.',
              'Email figures cover only weeks with complete data for every eligible mailbox. A dash means the figure is unavailable or withheld for privacy.'
            )}
          </p>
        )}
        {!overview && !filter && !selected.metrics.some((m) => m.key.startsWith('email_')) && (
          <p>
            {t(
              'Outlooki e-kirjade kohta andmed puuduvad. Teamsi sõnumite arv ei sisalda e-kirju.',
              'Outlook email data is unavailable. Teams counts exclude email.'
            )}
          </p>
        )}
        {!overview && !activity && !privacyRestricted && selected.key === 'organisation' && (
          <div className="wp28-footer">
            <Link to={pageLink + '&format=email'}>
              <Mail size={14} aria-hidden />
              {t('E-kirja eelvaade', 'Email preview')}
            </Link>
          </div>
        )}
      </div>
    </AppShell>
  );
}

export default function WeeklyBriefEntry({ Legacy, overview = false }) {
  const [params] = useSearchParams();
  const reportId = params.get('report') || '';
  const archived = params.get('view') === 'legacy' && !reportId;
  const email = params.get('format') === 'email';
  const previewOrg = params.get('previewOrg');
  const activity = params.get('view') === 'activity' && !email && Boolean(reportId);
  const request = archived
    ? ''
    : reportId + ':' + email + ':' + (previewOrg || '') + ':' + activity;
  const [result, setResult] = useState(null);
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    if (!request) return undefined;
    let active = true;
    api
      .get('/weekly-brief/work-patterns-28', {
        params: {
          ...(activity ? { view: 'activity' } : {}),
          ...(reportId ? { report: reportId } : {}),
          ...(previewOrg ? { previewOrg } : {}),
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
  }, [request, reportId, email, overview, previewOrg, activity]);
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
      <main className="p-6">
        <p role="alert">See aruanne ei ole saadaval. / This saved report is unavailable.</p>
        <Link
          className="underline"
          to={displayUser()?.role === 'master_admin' ? '/superadmin' : '/dashboard'}
        >
          Tagasi ülevaatesse / Return to dashboard
        </Link>
      </main>
    );
  if (previewOrg && result.data?.preview) {
    const c = result.data.checks,
      g = c.unmapped;
    return (
      <main className="p-3 text-slate-900 bg-white">
        <Link to="/superadmin" className="underline">
          Superadmin
        </Link>
        <h1 className="font-bold">Weekly email preview · live data · no dispatch</h1>
        <p>
          Approved recipients {c.recipients} · Founder QA{' '}
          {c.qaConfigured ? 'configured' : 'check settings'} · Previous delivery{' '}
          {c.previousDelivery} · Previous QA copy {c.previousCopy}
        </p>
        <p>
          Mail.ReadBasic.All {c.mailPermission} · Collection{' '}
          {c.mailEnabled ? 'enabled' : 'disabled'} · Enabled directory members{' '}
          {c.enabledMembers ?? '?'}/{c.mapped ?? '?'}
        </p>
        {c.mailEnabled && (
          <p>
            Outlook mailboxes checked in the last day {c.mailCoverage?.checked ?? '?'} · Full week
            collected {c.mailCoverage?.complete ?? '?'}
          </p>
        )}
        {c.calculation && (
          <p>
            Current calculation · Unique meetings {c.calculation.meetings ?? '—'} · Scheduled
            participant-hours {c.calculation.scheduled ?? '—'} · Recurring participant-hours{' '}
            {c.calculation.recurring ?? '—'} · Back-to-back transitions{' '}
            {c.calculation.transitions ?? '—'} · Open time (90+ min) per contributor{' '}
            {c.calculation.gaps ?? '—'} h · Messages {c.calculation.messages ?? '—'} · After hours{' '}
            {c.calculation.late ?? '—'}
          </p>
        )}
        {g ? (
          <p>
            Unassigned Teams messages · Guests {g.guest} · Disabled {g.disabled} · Unmapped members{' '}
            {g.memberGap} · Absent from directory {g.absent} · Missing sender ID {g.missingId} ·
            Other {g.unknown}
          </p>
        ) : (
          <p>Directory check unavailable</p>
        )}
        <button
          type="button"
          className="my-2 rounded border border-slate-400 px-3 py-2"
          aria-pressed={mobile}
          onClick={() => setMobile(!mobile)}
        >
          Mobile preview · 360 px
        </button>
        <iframe
          title="Weekly email"
          sandbox=""
          srcDoc={result.data.html}
          style={{
            width: '100%',
            maxWidth: mobile ? '360px' : '100%',
            height: '82vh',
            border: 0,
            display: 'block',
            margin: '0 auto',
          }}
        />
      </main>
    );
  }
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
