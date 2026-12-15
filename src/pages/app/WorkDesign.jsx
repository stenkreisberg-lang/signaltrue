import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import api from '../../utils/api';
import { vocabulary, menus } from './reviewLabels';
import './workDesign.css';
const alias = { noAction: 'none', newAction: 'new', adjust: 'change' };
function Response({ card, role, t, label, refresh, demo }) {
  const r = card.review;
  const [error, setError] = useState(false),
    [busy, setBusy] = useState(false),
    [done, setDone] = useState(false);
  const [mode, select] = useState('review');
  if (!r || role === 'leadership') return null;
  const fields = {
    review: ['novelty', 'interpretation', 'decision', 'context'],
    consult: ['method'],
    independent: ['conclusion'],
    action: ['template', 'owner', 'direction'],
    close: ['outcome'],
  };
  const modes = {
    review: t('Review', 'Hinnang'),
    consult: t('Consultation', 'Kaasamine'),
    ...(role === 'hr' ? { independent: t('HR review', 'Sõltumatu hinnang') } : {}),
    ...(r.reviewed && !r.action ? { action: t('Plan action', 'Lisa tegevus') } : {}),
    ...(r.action || r.independent ? { close: t('Conclude', 'Kokkuvõte') } : {}),
  };
  async function save(event) {
    event.preventDefault();
    setError(false);
    setBusy(true);
    const values = Object.fromEntries(new FormData(event.currentTarget).entries());
    for (const name of ['useful', 'minutes'])
      if (values[name]) values[name] = Number(values[name]);
      else delete values[name];
    try {
      if (!demo) {
        await api.post('/work-design/' + r.id, { ...values, type: mode, revision: r.revision });
        await refresh();
      }
      setDone(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="wd-form">
      <summary>{t('Record your assessment', 'Lisa oma hinnang')}</summary>
      <div className="wd-row">
        {Object.entries(modes).map(([v, name]) => (
          <button
            type="button"
            aria-pressed={mode === v}
            onClick={() => {
              select(v);
              setDone(false);
            }}
            key={v}
          >
            {name}
          </button>
        ))}
      </div>
      <form onSubmit={save} key={mode}>
        {fields[mode]
          .filter((k) => k !== 'outcome' || r.action)
          .map((k) => (
            <label key={k}>
              {label(k)}
              <select name={k} required={k !== 'context'} defaultValue="">
                <option value="">{t('Choose', 'Vali')}</option>
                {menus[k].split(' ').map((value) => (
                  <option key={value} value={alias[value] || value}>
                    {label(value)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        {mode === 'review' && (
          <>
            <label>
              {t('Usefulness, 1–5 (optional)', 'Kasulikkus, 1–5 (soovi korral)')}
              <input type="number" min="1" max="5" name="useful" />
            </label>
            <label>
              {t('Review minutes (optional)', 'Hindamisele kulunud minutid (soovi korral)')}
              <input type="number" min="0" max="120" name="minutes" />
            </label>
          </>
        )}
        {mode === 'action' && (
          <>
            <label>
              {t('Start', 'Algus')}
              <input name="start" type="date" required />
            </label>
            <label>
              {t('Review date', 'Ülevaatuse kuupäev')}
              <input name="review" type="date" required />
            </label>
          </>
        )}
        {['action', 'review', 'close'].includes(mode) && (
          <label>
            {mode === 'close'
              ? t('Operational result', 'Töökorralduse tulemus')
              : t('Short process note', 'Lühike märkus töökorralduse kohta')}
            <input
              maxLength={180}
              name={mode === 'close' ? 'operational' : mode === 'review' ? 'notes' : 'description'}
            />
          </label>
        )}
        <p>
          {t(
            'No names, health details or individual responses. Record only agreed changes or context.',
            'Ära lisa nimesid, terviseandmeid ega isiklikke vastuseid. Kirjelda vaid töökorraldust.'
          )}
        </p>
        <button className="wd-primary" disabled={busy}>
          {demo
            ? t('Try review (no saving)', 'Proovi hindamist (ei salvestata)')
            : t('Save', 'Salvesta')}
        </button>
        {done && (
          <p role="status">
            {demo
              ? t('Example only. Nothing was saved.', 'Näidis. Andmeid ei salvestatud.')
              : t('Saved', 'Salvestatud')}
          </p>
        )}
        {error && (
          <p role="alert">
            {t(
              'Check the dates, description and current permissions. Reload if another reviewer updated this.',
              'Kontrolli kuupäevi, kirjeldust ja ligipääsu. Kui teine hindaja tegi muudatuse, laadi leht uuesti.'
            )}
          </p>
        )}
      </form>
    </details>
  );
}
function Card(props) {
  const { card: c, group: g, t, label, lang, range } = props;
  const m = g.definitions[c.key],
    history = c.series.slice(-range),
    r = c.review,
    action = r?.action;
  const format = (n) =>
    new Intl.NumberFormat(lang === 'et' ? 'et-EE' : 'en-GB', { maximumFractionDigits: 1 }).format(
      n
    );
  const unit = m.unit === 'count' ? '' : ' ' + m.unit;
  const date = (d) =>
    new Intl.DateTimeFormat(lang === 'et' ? 'et-EE' : 'en-GB', {
      timeZone: g.timezone,
      month: 'short',
      day: 'numeric',
    }).format(new Date(d));
  const max = Math.max(1, ...history.map((p) => p.value));
  useEffect(() => {
    if (!props.demo && r && !r.unflagged && ['manager', 'hr'].includes(props.role))
      api.post('/work-design/' + r.id, { type: 'seen' }).catch(() => {});
  }, [props.demo, props.role, r]);
  const name = m.name[lang];
  const calendar = m.source === 'calendar';
  const related = g.cards.filter((v) => v.key !== c.key && v.status === 'persistent').slice(0, 2);
  return (
    <article>
      <span className="wd-tag">{label(r?.status || c.status)}</span>
      <h3>{name}</h3>
      <div className="wd-number">
        {format(c.value)}
        {unit}
      </div>
      <p>{m.definition[lang]}</p>
      {c.baseline && (
        <p>
          {t('Median', 'Mediaan')}{' '}
          <b>
            {format(c.baseline.center)}
            {unit}
          </b>{' '}
          · {c.delta > 0 ? '+' : ''}
          {format(c.delta)}
          {unit}
          {c.relative != null ? ' (' + format(c.relative) + '%)' : ''}
          <br />
          {date(c.baseline.start)} – {date(+new Date(c.baseline.end) - 1)} · {c.baseline.n}{' '}
          {t('weeks', 'nädalat')}
        </p>
      )}
      <div
        className="wd-chart"
        role="img"
        aria-label={
          name + ' ' + history.map((p) => date(p.start) + ' ' + format(p.value)).join(', ')
        }
      >
        {history.map((p) => (
          <span
            key={p.start}
            style={{
              height: Math.max(1, (p.value / max) * 100) + '%',
              background:
                action && new Date(p.start) >= new Date(action.start) ? '#bd681f' : undefined,
            }}
            title={date(p.start) + ' · ' + format(p.value) + unit}
          />
        ))}
      </div>
      <div className="wd-between">
        <span>{date(history[0].start)}</span>
        <span>{date(+new Date(history.at(-1).end) - 1)}</span>
      </div>
      <p>
        {t('Coverage', 'Kaetus')} {c.quality.observed}/{c.quality.eligible} ·{' '}
        {format(c.quality.coverage)}% · {c.comparable}{' '}
        {t('comparable prior weeks', 'võrreldavat varasemat nädalat')}
      </p>
      {c.interrupted && (
        <p>
          {t(
            'Earlier weeks excluded because coverage or group changed.',
            'Varasemad nädalad jäid võrdlusest välja, sest kaetus või rühm muutus.'
          )}
        </p>
      )}
      {c.condition && (
        <p>
          {t(
            'Outside the agreed target for three weeks',
            'Kolm nädalat väljaspool kokkulepitud sihti'
          )}{' '}
          · {c.target.value}
          {unit}
        </p>
      )}
      {action && (
        <div className="wd-note">
          <b>
            {label(action.template)} · {label(action.owner)}
          </b>
          <p>
            {action.start} → {action.review} · {label(action.direction)}
          </p>
          <p>
            {t('Before', 'Enne')} {format(r.evaluation.pre)}
            {unit}
          </p>
          {['two', 'four'].map((k, i) => (
            <p key={k}>
              {2 + i * 2} {t('weeks', 'nädalat')} · {label(r.evaluation[k].result)}
            </p>
          ))}
          <p>
            {t(
              'Timing alone cannot establish cause.',
              'Ajaline kokkulangevus ei tõenda põhjuslikku seost.'
            )}
          </p>
        </div>
      )}
      {r?.consultation && <p>{label(r.consultation)}</p>}
      {r?.independent && (
        <p>
          {label('conclusion')} · {label(r.independent)}
        </p>
      )}
      <details>
        <summary>{t('What should we check?', 'Mida tasub uurida?')}</summary>
        {related.length > 0 && (
          <p>
            {t('Also changed', 'Muutusid ka')} ·{' '}
            {related.map((p) => g.definitions[p.key].name[lang]).join(', ')}.{' '}
            {t('These measures can overlap.', 'Need näitajad võivad kattuda.')}
          </p>
        )}
        <p>
          {calendar
            ? t(
                'A project launch or a recurring series could explain this. Which meeting changed, and who needs to attend next time?',
                'Põhjus võib olla projekti algus või korduv koosolek. Milline koosolek muutus ja kes peab järgmisel korral osalema?'
              )
            : t(
                'A deadline, flexible schedule or channel switch could explain this. Did anyone expect a reply before the next working day?',
                'Põhjus võib olla tähtaeg, paindlik tööaeg või kanali vahetus. Kas vastust oodati enne järgmist tööpäeva?'
              )}
        </p>
        <p>
          {t(
            'Ask the team before changing a process. These records cannot tell us why.',
            'Küsi enne töökorralduse muutmist tiimilt selgitust. Andmetest ei selgu põhjus.'
          )}
        </p>
        <p>
          {t('Last refresh', 'Viimane värskendus')} · {date(c.quality.refresh)} · V{m.version}
        </p>
        <table>
          <tbody>
            {history.map((p) => (
              <tr key={p.start}>
                <th>{date(p.start)}</th>
                <td>
                  {format(p.value)}
                  {unit}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      <Response {...props} />
    </article>
  );
}
export default function WorkDesign({ demo = false, staff = false }) {
  const { teamId } = useParams();
  const [data, setData] = useState(null),
    [error, setError] = useState(false),
    [lang, setLang] = useState(
      new URLSearchParams(location.search).get('lang') === 'et' ? 'et' : 'en'
    );
  const [role, setRole] = useState('hr'),
    [range, change] = useState(13),
    [page, setPage] = useState('overview');
  const t = (en, et) => (lang === 'et' ? et : en),
    label = (k) => vocabulary[k]?.[lang === 'et' ? 1 : 0] || k;
  const load = useCallback(async () => {
    try {
      const result = demo
        ? (await import('./reviewExample.json')).default
        : (
            await api.get(staff ? '/work-design/validation' : '/work-design', {
              params: staff
                ? { tenant: new URLSearchParams(location.search).get('tenant') }
                : undefined,
            })
          ).data;
      setData(result);
      if (!demo) {
        setRole(result.role);
        if (result.locale === 'et') setLang('et');
      }
    } catch {
      setError(true);
    }
  }, [demo, staff]);
  useEffect(() => {
    load();
  }, [load]);
  // A bookmarked team must never silently show another team or an organisation total.
  // The backend has already enforced tenant, role and membership boundaries.
  const groups = (data?.groups || []).filter(
      (g) => !teamId || (g.id !== 'organisation' && g.id === teamId)
    ),
    all = groups.flatMap((g) => g.cards);
  const navigation = {
    overview: t('Overview', 'Ülevaade'),
    findings: t('Findings', 'Tähelepanekud'),
    actions: t('Improvements', 'Muudatused'),
    sources: t('Data sources', 'Andmeallikad'),
  };
  const themes = new Map();
  groups.forEach((g) =>
    g.cards.forEach((c) => {
      if (c.status === 'persistent')
        themes.set(
          g.definitions[c.key].name[lang],
          (themes.get(g.definitions[c.key].name[lang]) || 0) + 1
        );
    })
  );
  const stats = [
    [t('Groups with data', 'Andmetega rühmad'), groups.filter((g) => g.cards.length).length],
    [
      t('Repeated changes', 'Korduvad muutused'),
      all.filter((c) => c.status === 'persistent').length,
    ],
    [
      t('Confirmed concerns', 'Kinnitatud probleemid'),
      all.filter((c) => c.review?.independent === 'confirmed').length,
    ],
    [t('Active actions', 'Tegevused'), all.filter((c) => c.review?.action).length],
    [t('Overdue', 'Tähtaja ületanud'), all.filter((c) => c.review?.evaluation?.due).length],
    [t('Insufficient data', 'Andmeid ei piisa'), groups.filter((g) => !g.cards.length).length],
  ];
  return (
    <main className="wd" lang={lang}>
      <header className="wd-between">
        <a href={demo ? '/' : '/app/overview'}>SignalTrue</a>
        <button onClick={() => setLang(lang === 'en' ? 'et' : 'en')}>
          {lang === 'et' ? 'English' : 'Eesti'}
        </button>
      </header>
      {demo && (
        <div className="wd-row">
          <b>{t('Illustrative data', 'Näidisandmed')}</b>
          {['hr', 'manager', 'leadership'].map((k) => (
            <button key={k} aria-pressed={role === k} onClick={() => setRole(k)}>
              {label(k)}
            </button>
          ))}
        </div>
      )}
      <h1>
        {staff
          ? 'Product validation · 90 days'
          : role === 'manager'
            ? t('Your team this week', 'Sinu tiimi nädal')
            : role === 'leadership'
              ? t('Changes and results', 'Muudatused ja tulemused')
              : t('Work design review', 'Töökorralduse ülevaade')}
      </h1>
      {error || (teamId && data && !groups.length) ? (
        <section>
          <p role="alert">
            {t(
              'This review is unavailable for this account or organisation.',
              'Sellel kontol või organisatsioonil pole ülevaatele ligipääsu.'
            )}{' '}
            <a href={'/work-design-example?lang=' + lang}>
              {t('View an example', 'Vaata näidist')}
            </a>
          </p>
          {!staff && !demo && (
            <>
              <h2>
                {t(
                  'What to ask at the next team meeting',
                  'Mida järgmisel tiimikoosolekul küsida?'
                )}
              </h2>
              <p>
                {t(
                  'Which requests could wait until the next workday? Agree on one change and ask in a week whether it helped.',
                  'Millised sõnumid võiksid oodata järgmise tööpäevani? Leppige kokku üks muudatus ja küsige nädala pärast, kas sellest oli abi.'
                )}
              </p>
              <a href="/app/overview">{t('Return to the overview', 'Tagasi ülevaatesse')}</a>
            </>
          )}
        </section>
      ) : !data ? (
        <p role="status">{t('Loading…', 'Laadin…')}</p>
      ) : staff ? (
        <section>
          {data.suppressed ? (
            'Insufficient evidence'
          ) : (
            <table>
              <tbody>
                {Object.entries(data.statistics).map(([k, v]) => (
                  <tr key={k}>
                    <th>{k}</th>
                    <td>
                      {!v
                        ? 'Unavailable'
                        : v.median !== undefined
                          ? (v.median ?? '—') + ' min · n=' + v.total
                          : v.count +
                            ' / ' +
                            v.total +
                            ' · ' +
                            (v.percent == null ? '—' : v.percent + '%')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p>
            Descriptive pilot evidence only. Small cohorts and missing responses limit
            interpretation.
          </p>
        </section>
      ) : (
        <>
          <p>
            {t(
              'A stable week can still be difficult. Ask about workload, resources and expectations.',
              'Ka muutusteta nädal võib olla keeruline. Uuri töökoormust, võimalusi ja ootusi.'
            )}
          </p>
          {role !== 'manager' && (
            <section className="wd-stats">
              {stats.map(([k, v]) => (
                <div key={k}>
                  <b>{v}</b>
                  {k}
                </div>
              ))}
            </section>
          )}
          {role !== 'manager' && (
            <details>
              <summary>{t('Reviews and recurring themes', 'Hinnangud ja korduvad teemad')}</summary>
              <p>
                {t('Groups in scope', 'Rühmi kokku')} · {groups.length} /{' '}
                {t('Awaiting review', 'Ootab hinnangut')} ·{' '}
                {all.filter((c) => c.review && !c.review.reviewed).length}
              </p>
              <p>
                {t('Consultations recorded', 'Kaasamisi registreeritud')} ·{' '}
                {all.filter((c) => c.review?.consultation).length} /{' '}
                {t('Completed evaluations', 'Lõpetatud hindamisi')} ·{' '}
                {groups.reduce((n, g) => n + (g.completed || 0), 0)}
              </p>
              {[...themes.entries()]
                .filter(([, n]) => n > 1)
                .map(([name, n]) => (
                  <p key={name}>
                    {name} · {n} {t('groups', 'rühma')}
                  </p>
                ))}
            </details>
          )}
          <nav className="wd-row">
            {Object.entries(navigation).map(([k, v]) => (
              <button key={k} aria-pressed={page === k} onClick={() => setPage(k)}>
                {v}
              </button>
            ))}
            <a href={'/methodology?lang=' + lang}>{t('Method', 'Metoodika')}</a>
          </nav>
          <div className="wd-row">
            {[1, 4, 13, 26].map((n) => (
              <button aria-pressed={n === range} key={n} onClick={() => change(n)}>
                {n} {t(n === 1 ? 'week' : 'weeks', n === 1 ? 'nädal' : 'nädalat')}
              </button>
            ))}
          </div>
          {groups.map((g) => {
            const cards =
              page === 'actions'
                ? g.cards.filter((c) => c.review?.action)
                : page === 'overview'
                  ? g.cards.slice(0, 3)
                  : g.cards;
            return (
              <section key={g.id}>
                <h2>
                  {g.name || t('Organisation', 'Organisatsioon')} · {g.start}{' '}
                  {g.end ? '– ' + g.end : ''}
                </h2>
                {page === 'sources' ? (
                  <>
                    <p>
                      {t('Minimum coverage', 'Minimaalne kaetus')} {g.threshold}% ·{' '}
                      {t('Short gap', 'Lühike paus')} ≤ {g.gap} min · {t('Free block', 'Vaba aeg')}{' '}
                      ≥ {g.block} min
                    </p>
                    {Object.entries({
                      scheduled: t('Calendar', 'Kalender'),
                      teams: 'Teams · ' + t('chat', 'vestlus'),
                      channel: 'Teams · ' + t('channels', 'kanalid'),
                      mail: 'Outlook',
                      slack: 'Slack',
                      teamsOutside: t('Outside hours · Teams', 'Väljaspool tööaega · Teams'),
                    }).map(([k, v]) => (
                      <p key={k}>
                        {v} · {label(g.quality[k]?.reason || 'missing')}{' '}
                        {g.quality[k]?.coverage != null ? g.quality[k].coverage + '%' : ''}
                      </p>
                    ))}
                  </>
                ) : cards.length ? (
                  <div className="wd-grid">
                    {cards.map((c) => (
                      <Card
                        key={c.key}
                        {...{ card: c, group: g, t, label, lang, role, range, demo, refresh: load }}
                      />
                    ))}
                  </div>
                ) : (
                  <p>
                    {page === 'actions'
                      ? t('No active changes to review.', 'Pooleliolevaid muudatusi pole.')
                      : t(
                          'Insufficient comparable data.',
                          'Võrreldavaid andmeid ei ole piisavalt.'
                        )}
                  </p>
                )}
              </section>
            );
          })}
        </>
      )}
      <footer>
        {t(
          'Discuss bullying, harassment, discrimination, job insecurity, emotional demands, role clarity, autonomy, management support and conflict separately. Calendar and communication records cannot establish these conditions or measure productivity.',
          'Kiusamine, ahistamine, diskrimineerimine, töökoha ebakindlus, emotsionaalne koormus, rolli selgus, otsustusvabadus, juhi tugi ja konfliktid vajavad eraldi hindamist. Kalender ja suhtlusandmed ei näita neid ega töö tulemuslikkust.'
        )}
      </footer>
    </main>
  );
}
