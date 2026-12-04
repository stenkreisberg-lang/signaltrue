import React, { useEffect, useState } from 'react';
import api from '../../utils/api';

export default function PilotWorkload({ teamId, executive = false, locale }) {
  const et = locale === 'et';
  const t = (en, estonian) => (et ? estonian : en);
  const [results, setResults] = useState(null);
  const [failed, setFailed] = useState(false);
  const [includeMe, setIncludeMe] = useState(false);
  const endpoint = executive
    ? '/manager-intelligence/me/leadership-workload'
    : '/manager-intelligence/teams/' + teamId + '/workload';
  useEffect(() => {
    let current = true;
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
  }, [endpoint]);

  const format = (n) => new Intl.NumberFormat(et ? 'et-EE' : 'en-GB').format(n);
  const date = (value) =>
    new Intl.DateTimeFormat(et ? 'et-EE' : 'en-GB', {
      timeZone: results.timezone,
      month: 'short',
      day: 'numeric',
    }).format(new Date(value));
  const group = (title, figures, own = false) => (
    <div className="rounded-lg border p-4">
      <h3 className="font-semibold">{title}</h3>
      <dl className="mt-2 grid gap-2 sm:grid-cols-2">
        {[
          [
            'meetingHours',
            own
              ? t('My calendar meeting hours', 'Minu koosolekutunnid')
              : t('Meeting hours per contributing person', 'Koosolekutunde kalendrikasutaja kohta'),
          ],
          [
            'messages',
            own
              ? t('My recorded messages', 'Minu registreeritud sõnumid')
              : t('Messages per contributing sender', 'Sõnumeid saatja kohta'),
          ],
        ].map(([key, label]) => (
          <div key={key}>
            <dt>{label}</dt>
            <dd className="text-xl font-semibold">
              {Number.isFinite(figures?.[key])
                ? format(figures[key])
                : t('Not enough data', 'Andmeid pole piisavalt')}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );

  return (
    <section className="app-panel space-y-3">
      <h2 className="text-xl font-bold">{t('Workload', 'Töökoormus')}</h2>
      {failed ? (
        <p role="alert">{t('Could not load workload.', 'Töökoormuse vaadet ei saanud laadida.')}</p>
      ) : !results ? (
        <p role="status">{t('Loading workload…', 'Laadin töökoormust…')}</p>
      ) : (
        <>
          <p>
            {t('Last completed week', 'Viimane lõppenud nädal')}: {date(results.periodStart)}
            {' – '}
            {date(new Date(results.periodEnd).getTime() - 1)}
          </p>
          {executive ? (
            <>
              {group(t('Whole organisation', 'Kogu organisatsioon'), results.company)}
              {group(t('Managers as one team', 'Juhtide tiim'), results.managers)}
            </>
          ) : (
            <>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={includeMe}
                  onChange={(event) => setIncludeMe(event.target.checked)}
                />
                {t('Include me in the team results', 'Arvesta mind tiimi koondnäitajates')}
              </label>
              {group(
                includeMe
                  ? t('My team including me', 'Minu tiim koos minuga')
                  : t('My team excluding me', 'Minu tiim ilma minuta'),
                includeMe ? results.teamIncludingMe : results.team
              )}
              {group(
                t('My results (visible only to me)', 'Minu näitajad (ainult mulle)'),
                results.personal,
                true
              )}
            </>
          )}
          <p className="app-muted">
            {t(
              'Based on recorded calendar and messaging activity. Missing coverage is not shown as zero. These are not hours worked or measures of performance.',
              'Näitajad põhinevad kalendri- ja sõnumiandmetel. Puuduvaid andmeid ei loeta nulliks. Need ei näita töötunde ega töösooritust.'
            )}
          </p>
        </>
      )}
    </section>
  );
}
