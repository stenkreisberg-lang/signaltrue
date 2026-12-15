import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import AppShell, { PageHeader } from '../../components/app/AppShell';
import api from '../../utils/api';
import { getAuthenticatedContext } from '../../utils/authContext';

const labels = {
  meeting_hours: [
    'Scheduled meeting time per calendar contributor',
    'Koosolekutunde kalendrikasutaja kohta',
  ],
  focus_time: [
    'Available calendar hours per calendar participant',
    'Vaba kalendriaega kalendrikasutaja kohta',
  ],
  after_hours: ['After-hours message share', 'Tööväliste sõnumite osakaal'],
  teams_sent: ['Observed Teams messages sent', 'Teamsis saadetud sõnumid'],
  teams_after_hours: [
    'Teams messages sent outside working hours',
    'Töövälisel ajal Teamsis saadetud sõnumid',
  ],
  recurring_hours: [
    'Recurring meeting hours per calendar contributor',
    'Korduvate koosolekute tunnid kalendrikasutaja kohta',
  ],
  back_to_back: [
    'Meeting transitions within five minutes',
    'Kuni viieminutilise vahega koosolekud',
  ],
  email_sent: ['Outlook emails sent', 'Outlookis saadetud kirjad'],
  email_received: ['Outlook emails received', 'Outlookis saabunud kirjad'],
  email_after_hours: [
    'Share of emails sent outside hours',
    'Töövälisel ajal saadetud kirjade osakaal',
  ],
  email_weekend: ['Emails sent on weekends', 'Nädalavahetusel saadetud kirjad'],
  email_response_minutes: [
    'Median time to a first direct reply within seven days',
    'Esimese otsese vastuse mediaanaeg seitsme päeva jooksul',
  ],
  email_external: [
    'Share of sent mail with external recipients',
    'Välisaadressile saadetud kirjade osakaal',
  ],
  email_after_hours_count: ['Emails sent outside hours', 'Töövälisel ajal saadetud kirjad'],
};

export default function ExecutiveSummary() {
  const [user, setUser] = useState(null),
    [summary, setSummary] = useState(null),
    [loading, setLoading] = useState(true);
  const [error, setError] = useState(false),
    [shareStatus, setShareStatus] = useState(''),
    [sharing, setSharing] = useState(false);
  const load = useCallback(async () => {
    setLoading(true);
    setError(false);
    setSummary(null);
    setShareStatus('');
    try {
      const context = await getAuthenticatedContext();
      setUser(context.user);
      if (!context.orgId) throw new Error('Missing tenant');
      const r = await api.get('/trial/executive-summary/' + context.orgId);
      setSummary(r.data);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const et = summary?.locale === 'et',
    t = (en, estonian) => (et ? estonian : en);
  const fmt = (n) =>
    Number.isFinite(n)
      ? new Intl.NumberFormat(et ? 'et-EE' : 'en-GB', { maximumFractionDigits: 2 }).format(n)
      : t('Unavailable', 'Andmed puuduvad');
  const share = async () => {
    setSharing(true);
    try {
      await navigator.clipboard.writeText(window.location.origin + '/app/executive-summary');
      setShareStatus(
        t(
          'Link copied. Recipients need an authorised account.',
          'Link on kopeeritud. Avamiseks on vaja ligipääsuõigust.'
        )
      );
    } catch {
      setShareStatus(t('Could not copy a share link.', 'Lingi kopeerimine ebaõnnestus.'));
    } finally {
      setSharing(false);
    }
  };
  const work = summary?.workPatterns,
    controls = summary?.controlSummary;
  const title = t('Executive decision brief', 'Juhtkonna kokkuvõte');
  const decision =
    controls?.due > 0
      ? t(
          'Assign an owner to the overdue reviews and agree a decision date.',
          'Määrake tähtaja ületanud järelkontrollidele vastutaja ja leppige kokku otsustamise aeg.'
        )
      : work?.state !== 'observed'
        ? t(
            'Check source coverage before drawing conclusions. Ask the team what changed this week.',
            'Enne järelduste tegemist kontrollige andmete katvust. Küsige tiimilt, mis sel nädalal muutus.'
          )
        : work?.metrics?.find((m) => m.key === 'teams_after_hours')?.delta > 0
          ? t(
              'More Teams messages were sent outside working hours. Ask which requests needed a same-day reply. Agree when replies can wait and review in a week.',
              'Töövälisel ajal saadeti Teamsis rohkem sõnumeid. Uurige, mis vajas vastust samal päeval. Leppige kokku, millal vastus võib oodata, ja vaadake olukord nädala pärast üle.'
            )
          : work?.metrics?.find((m) => m.key === 'focus_time')?.delta < 0
            ? t(
                'Calendar availability fell. Ask teams whether meeting placement explains the reduction.',
                'Vaba kalendriaega jäi vähem. Uurige tiimidelt, kas muutust selgitab koosolekute paigutus.'
              )
            : t(
                'Check the measured changes with the teams before choosing a new action.',
                'Enne uue tegevuse valimist arutage mõõdetud muutusi tiimidega.'
              );
  return (
    <AppShell user={user} locale={summary?.locale} section={title}>
      <PageHeader
        title={title}
        description={summary?.orgName}
        action={
          <button className="app-secondary-button" onClick={load} disabled={loading}>
            {t('Refresh', 'Värskenda')}
          </button>
        }
      />
      {loading ? (
        <p role="status">{t('Loading…', 'Laadin…')}</p>
      ) : error ? (
        <p role="alert">
          {t(
            'Could not load the executive brief. Check access and try again.',
            'Kokkuvõtet ei saanud laadida. Kontrolli ligipääsu ja proovi uuesti.'
          )}
        </p>
      ) : (
        summary && (
          <>
            <section className="app-panel mb-5">
              <h2>{t('What needs a leadership decision?', 'Mis vajab juhtkonna otsust?')}</h2>
              <p className="mt-2 text-lg">{decision}</p>
              <p className="app-muted">
                {t(
                  'Check the context with the team. Calendar gaps show availability. Messages do not tell us when a reply was expected.',
                  'Arutage olukorda tiimiga. Kalendri vahed näitavad vaba aega ning sõnumitest ei selgu, millal vastust oodati.'
                )}
              </p>
            </section>
            <section className="app-panel mb-5">
              <h2>{t('Organisational work patterns', 'Organisatsiooni töömustrid')}</h2>
              {work?.state === 'observed' ? (
                <>
                  <p className="app-muted">
                    {t('Latest completed reporting week', 'Viimane lõppenud aruandenädal')} ·{' '}
                    {new Date(work.periodStart).toLocaleDateString(et ? 'et-EE' : 'en-GB', {
                      timeZone: summary.timezone || 'UTC',
                    })}{' '}
                    –{' '}
                    {new Date(new Date(work.periodEnd) - 1).toLocaleDateString(
                      et ? 'et-EE' : 'en-GB',
                      { timeZone: summary.timezone || 'UTC' }
                    )}
                  </p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    {work.metrics.map((m) => (
                      <div className="rounded-lg border p-3" key={m.key}>
                        <h3 className="font-semibold">{labels[m.key]?.[et ? 1 : 0]}</h3>
                        <p className="text-2xl font-bold">
                          {fmt(m.current)}
                          {m.current !== null &&
                            (m.unit === 'hours'
                              ? ' h'
                              : m.unit === '%'
                                ? '%'
                                : m.unit === 'min'
                                  ? ' min'
                                  : '')}
                        </p>
                        <p className="app-muted">
                          {m.delta == null
                            ? t('No comparable previous value', 'Võrreldav eelmine mõõtmine puudub')
                            : t('Change from previous week', 'Muutus võrreldes eelmise nädalaga') +
                              ': ' +
                              (m.delta > 0 ? '+' : '') +
                              fmt(m.delta) +
                              (m.unit === '%'
                                ? t(' percentage points', ' protsendipunkti')
                                : m.unit === 'hours'
                                  ? ' h'
                                  : m.unit === 'min'
                                    ? ' min'
                                    : '')}
                        </p>
                      </div>
                    ))}
                  </div>
                  <p className="mt-3">
                    {t(
                      'Calculated for the last completed week using currently available records. A missing value can reflect limited coverage or privacy protection.',
                      'Viimase lõppenud nädala näitajad põhinevad praegu olemasolevatel andmetel. Väärtus võib puududa andmete vähesuse või privaatsusnõuete tõttu.'
                    )}
                  </p>
                </>
              ) : (
                <p>
                  {t(
                    'A current organisational report with sufficient measurements is unavailable.',
                    'Selle nädala kohta puudub piisavate mõõtmistega organisatsiooni aruanne.'
                  )}
                </p>
              )}
            </section>
            <section className="app-panel mb-5">
              <h2>{t('Management actions and reviews', 'Juhtimistegevused ja järelkontrollid')}</h2>
              <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ['Active', 'Pooleli', controls?.active],
                  ['Overdue', 'Üle tähtaja', controls?.due],
                  ['Completed', 'Lõpetatud', controls?.completed],
                  [
                    'Changes in the intended direction',
                    'Soovitud suunas liikunud näitajad',
                    controls?.improved,
                  ],
                ].map(([en, ee, value]) => (
                  <div key={en}>
                    <dt>{t(en, ee)}</dt>
                    <dd className="text-2xl font-bold">{fmt(value)}</dd>
                  </div>
                ))}
              </dl>
              <p className="app-muted">
                {t(
                  'A before-and-after comparison can show a change. Other factors may explain it.',
                  'Võrdlus näitab, mis pärast otsust muutus. Muutusel võib olla ka teisi põhjuseid.'
                )}
              </p>
              {user?.role !== 'executive' && (
                <Link to="/app/actions">
                  {t('Review action records', 'Vaata tegevuste ülevaadet')}
                </Link>
              )}
            </section>
            <p className="app-muted mb-4">
              {t(
                'Only the latest 100 shared action records are included. Private manager notes are excluded.',
                'Ülevaade hõlmab kuni 100 viimast jagatud tegevust. Juhi isiklikke märkmeid ei kuvata.'
              )}
            </p>
            {user?.role !== 'executive' && (
              <button onClick={share} disabled={sharing} className="app-secondary-button">
                {t('Copy sign-in link for leadership', 'Kopeeri juhtkonna kokkuvõtte link')}
              </button>
            )}
            {shareStatus && <p role="status">{shareStatus}</p>}
          </>
        )
      )}
    </AppShell>
  );
}
