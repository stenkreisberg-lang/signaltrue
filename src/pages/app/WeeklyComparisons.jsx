import React, { useState } from 'react';
import api from '../../utils/api';

export function WeeklyResponse({ id, initial, t }) {
  const [value, setValue] = useState(initial);
  const [status, setStatus] = useState('');
  async function save(next) {
    setStatus('saving');
    try {
      const response = await api.post('/weekly-brief/work-patterns-28/' + id + '/action', {
        status: next,
      });
      setValue(response.data.status);
      setStatus('saved');
    } catch {
      setStatus('failed');
    }
  }
  return (
    <div className="wp28-response">
      <strong>{t('Kas alustasite soovitatud tegevust?', 'Did you try the recommendation?')}</strong>
      {[
        ['started', t('Jah, alustasime', 'Yes, started')],
        ['skipped', t('Sel nädalal mitte', 'Skipped this week')],
      ].map(([key, title]) => (
        <button
          key={key}
          type="button"
          onClick={() => save(key)}
          disabled={status === 'saving'}
          aria-pressed={value === key}
        >
          {title}
        </button>
      ))}
      <span role="status">
        {status === 'saved'
          ? t('Salvestatud', 'Saved')
          : status === 'failed'
            ? t('Salvestamine ebaõnnestus. Proovi uuesti.', 'Could not save. Try again.')
            : ''}
      </span>
    </div>
  );
}

export default function WeeklyComparisons({ group, t, fmt }) {
  const { comparison, followUp } = group;
  const labels = {
    back_to_back: t('Järjestikused koosolekud', 'Back-to-back meetings'),
    meeting_hours: t('Koosolekud', 'Meeting time'),
    focus_time: t('Koosolekuvaba aeg (90+ min)', 'Meeting-free time (90+ min)'),
    after_hours: t('Töövälised sõnumid', 'After-hours share'),
    email_after_hours: t('Töövälised e-kirjad', 'After-hours email'),
    teams_after_hours: t('Töövälised Teamsi sõnumid', 'After-hours Teams messages'),
  };
  const roles = [
    ['employees', t('Töötajad ilma juhtideta', 'Employees excluding managers'), '#2360b9'],
    ['managers', t('Juhid', 'Managers'), '#be562c'],
    ['organisation', t('Kogu organisatsioon', 'Whole organisation'), '#465f72'],
  ];
  const free = group.metrics.find((m) => m.key === 'focus_time')?.availability;
  const colors = ['#d57950', '#dce6ee', '#9bcad1', '#55a69d', '#107d70'];
  const names = [t('Koosolekud', 'Meetings'), '<30 min', '30–59 min', '60–89 min', '90+ min'];
  return (
    <>
      {!followUp && group.decision?.metricKey && (
        <section className="wp28-panel">
          <h2>{t('Eelmise nädala soovitus', 'Last week’s recommendation')}</h2>
          <p>
            {t(
              'Varasema soovituse kohta pole võrreldavat tulemust. Selle nädala soovitus annab aluse järgmiseks võrdluseks.',
              'No comparable result is available for a prior recommendation. This week’s action sets the baseline for the next report.'
            )}
          </p>
        </section>
      )}
      {followUp && (
        <section className="wp28-panel">
          <h2>{t('Eelmise nädala soovitus', 'Last week’s recommendation')}</h2>
          <p>{followUp.action}</p>
          {typeof followUp.goalMet === 'boolean' && (
            <p>
              {followUp.goalMet
                ? t('Eesmärk täitus.', 'Target met.')
                : t('Eesmärk jäi saavutamata.', 'Target missed.')}
            </p>
          )}
          <p>
            {followUp.status === 'started'
              ? t('Tegevus algas.', 'Action started.')
              : followUp.status === 'skipped'
                ? t('Tegevust ei alustatud.', 'Action skipped.')
                : t('Alustamine kinnitamata.', 'Action not confirmed.')}
          </p>
          {followUp.recalculated && (
            <p>
              {t(
                'Mõlema nädala näitajad on arvutatud sama rühma kohta. Varasema aruande arvud võivad erineda.',
                'Both weeks were recalculated for the same group. The figures may differ from the earlier report.'
              )}
            </p>
          )}
          {Number.isFinite(followUp.after) ? (
            <p>
              <strong>
                {labels[followUp.key]} · {fmt(followUp.before, followUp.unit)} →{' '}
                {fmt(followUp.after, followUp.unit)}
              </strong>{' '}
              {t(
                'Muutus üksi ei tõenda tegevuse mõju.',
                'The change alone does not establish an effect.'
              )}
            </p>
          ) : (
            <p>{t('Võrreldav tulemus veel puudub.', 'No comparable result yet.')}</p>
          )}
        </section>
      )}
      {free?.current && (
        <section className="wp28-panel">
          <h2>{t('Kuidas tööaeg jagunes?', 'How was the working day divided?')}</h2>
          {[
            ['previous', t('Eelmine nädal', 'Prior week')],
            ['current', t('Viimane nädal', 'Latest week')],
          ].map(([key, title]) => {
            const minutes = free[key]?.minutes;
            if (!minutes) return null;
            const total = minutes.reduce((sum, n) => sum + n, 0);
            if (!total) return null;
            return (
              <div key={key}>
                <h3>{title}</h3>
                <div className="wp28-band" aria-hidden="true">
                  {minutes.map((n, i) =>
                    n > 0 ? (
                      <span
                        key={i}
                        style={{ width: (100 * n) / total + '%', background: colors[i] }}
                      />
                    ) : null
                  )}
                </div>
                <div className="wp28-key">
                  {minutes.map((n, i) => (
                    <span key={i}>
                      <b style={{ color: colors[i] }}>■</b> {names[i]} {fmt((100 * n) / total, '%')}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
          <p>
            {free.full
              ? t(
                  'Arvestatud on kontrollitud kalendriga tööpäevi.',
                  'Includes working days with confirmed calendar coverage.'
                )
              : t(
                  'Arvestatud on ainult päevi, mil kalendris oli koosolek.',
                  'Only days with observed meetings are included.'
                )}
          </p>
        </section>
      )}
      {!!comparison?.roles.length && (
        <section className="wp28-panel">
          <h2>{t('Juhtide ja töötajate võrdlus', 'Managers and employees')}</h2>
          {comparison.roles.map((m) => {
            const max = m.unit === '%' ? 100 : Math.max(1, ...roles.map(([key]) => m[key]));
            return (
              <div key={m.key}>
                <h3>
                  {labels[m.key]} {m.unit === 'h' ? t('inimese kohta', 'per person') : ''}
                </h3>
                {roles.map(([key, title, color]) => (
                  <div key={key} className="wp28-group">
                    <span>{title}</span>
                    <strong>{fmt(m[key], m.unit)}</strong>
                    <div>
                      <div style={{ background: color, width: (m[key] / max) * 100 + '%' }} />
                    </div>
                  </div>
                ))}
              </div>
            );
          })}
        </section>
      )}
      {!!comparison?.departments.length && (
        <section className="wp28-panel">
          <h2>{t('Osakonnad', 'Departments')}</h2>
          <p>
            {t(
              'Nädala keskmine töötaja kohta, juhid välja arvatud.',
              'Latest weekly average per employee, excluding managers.'
            )}
          </p>
          <table>
            <thead>
              <tr>
                <th>{t('Osakond', 'Department')}</th>
                <th>{t('Koosolekud', 'Meetings')}</th>
                <th>{t('Vaba 90+ min', 'Open 90+ min')}</th>
              </tr>
            </thead>
            <tbody>
              {comparison.departments.map((d, i) => (
                <tr key={i}>
                  <td>{d.name}</td>
                  <td>{fmt(d.values.meeting_hours, 'h')}</td>
                  <td>{fmt(d.values.focus_time, 'h')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
