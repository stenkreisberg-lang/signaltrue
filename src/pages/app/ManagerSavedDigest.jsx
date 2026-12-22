import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import AppShell from '../../components/app/AppShell';
import api from '../../utils/api';

export default function ManagerSavedDigest({ week }) {
  const [report, setReport] = useState(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [decisionError, setDecisionError] = useState(false);
  async function recordDecision(index, status) {
    setSaving(true);
    setDecisionError(false);
    try {
      await api.post('/manager-intelligence/me/digests/' + encodeURIComponent(week) + '/decision', {
        index,
        status,
      });
      setReport((prev) => ({
        ...prev,
        teams: prev.teams.map((row) =>
          row.decisionIndex === index ? { ...row, decisionStatus: status } : row
        ),
      }));
    } catch {
      setDecisionError(true);
    } finally {
      setSaving(false);
    }
  }
  const validWeek = /^\d{4}-\d{2}-\d{2}$/.test(week);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!validWeek) return;
    let active = true;
    api
      .get('/manager-intelligence/me/digests/' + encodeURIComponent(week))
      .then(({ data }) => {
        if (active) setReport(data);
      })
      .catch((error) => {
        if (active) setFailed(error?.response?.status === 404 ? 'not-found' : 'error');
      });
    return () => {
      active = false;
    };
  }, [week, validWeek, attempt]);

  const et = report ? report.locale === 'et' : navigator.language.startsWith('et');
  const t = (en, estonian) => (et ? estonian : en);
  const fmt = (value) =>
    new Intl.NumberFormat(et ? 'et-EE' : 'en-GB', { maximumFractionDigits: 2 }).format(value);
  let user = null;
  try {
    user = JSON.parse(localStorage.getItem('user'));
  } catch {
    // Invalid cached display profile; the API still authenticates the request.
  }

  return (
    <AppShell
      mode="manager"
      user={user}
      locale={et ? 'et' : 'en'}
      section={t('Saved weekly report', 'Salvestatud nädalaaruanne')}
    >
      <div id="saved-report" className="mx-auto max-w-3xl space-y-4">
        <h1 className="text-3xl font-bold">{t('Your team this week', 'Sinu tiimi nädal')}</h1>
        {report ? (
          <>
            <p className="font-semibold">
              {report.period.start} – {report.period.end}
            </p>
            {report.teams.map((team, index) =>
              team.weeklyHtml ? (
                <section key={index} className="space-y-3">
                  <iframe
                    srcDoc={team.weeklyHtml}
                    title={team.teamName}
                    sandbox=""
                    className="w-full border-0"
                    style={{ height: '82vh' }}
                  />
                  {Number.isInteger(team.decisionIndex) && (
                    <div className="app-panel space-y-3">
                      <h3 className="font-semibold">
                        {t(
                          'Did you start this week’s recommendation?',
                          'Kas alustasid selle nädala soovituse rakendamist?'
                        )}
                      </h3>
                      <div className="flex flex-wrap gap-3">
                        {['started', 'skipped'].map((status) => (
                          <button
                            type="button"
                            className="rounded-lg border px-4 py-2 aria-pressed:bg-teal-800 aria-pressed:text-white"
                            key={status}
                            disabled={saving}
                            aria-pressed={team.decisionStatus === status}
                            onClick={() => recordDecision(team.decisionIndex, status)}
                          >
                            {status === 'started'
                              ? t('Started', 'Alustasin')
                              : t('Skipped', 'Jätsin vahele')}
                          </button>
                        ))}
                      </div>
                      <p role="status">
                        {decisionError
                          ? t('Could not save your decision.', 'Otsuse salvestamine ebaõnnestus.')
                          : team.decisionStatus === 'started'
                            ? t(
                                'Saved. We’ll compare the next measured week.',
                                'Salvestatud. Võrdleme järgmise nädala näitajaid.'
                              )
                            : team.decisionStatus === 'skipped'
                              ? t('Saved as skipped.', 'Salvestatud vahelejäetuna.')
                              : null}
                      </p>
                    </div>
                  )}
                </section>
              ) : (
                <section key={index} className="app-panel space-y-3">
                  <h2 className="text-xl font-bold">{team.teamName}</h2>
                  {team.findings.length ? (
                    team.findings.map((finding, i) => (
                      <div key={i}>
                        <p>
                          <strong>{finding.label}</strong>: {fmt(finding.baseline)} →{' '}
                          {fmt(finding.current)} {finding.unit}
                        </p>
                        <p>{finding.question}</p>
                      </div>
                    ))
                  ) : (
                    <p>
                      {t(
                        'There is insufficient evidence to rank a change.',
                        'Muutuse esiletõstmiseks napib võrreldavaid andmeid.'
                      )}
                    </p>
                  )}
                  {team.figures.length > 0 && (
                    <ul className="list-disc space-y-1 pl-5">
                      {team.figures.map((figure, i) => (
                        <li key={i}>
                          {figure.label}: {fmt(figure.value)}
                          {figure.unit ? ' ' + figure.unit : ''}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              )
            )}
            {!report.teams.length && (
              <p>
                {t(
                  'This week no authorized team met the evidence thresholds.',
                  'Sel nädalal ei olnud üheski kinnitatud tiimis aruandeks piisavalt andmeid.'
                )}
              </p>
            )}
            {report.missing > 0 && (
              <p>
                {t('Some team measurements were unavailable.', 'Osa tiimide mõõtmistest puudub.')}
              </p>
            )}
            <p>
              {t(
                'Discuss possible explanations with the team.',
                'Arutage võimalikke selgitusi tiimiga.'
              )}
            </p>
          </>
        ) : !validWeek || failed ? (
          <div className="app-panel">
            <p role="alert">
              {t(
                'This saved report could not be opened.',
                'Seda salvestatud aruannet ei saanud avada.'
              )}
            </p>
            {failed === 'error' && (
              <button
                type="button"
                className="font-semibold underline"
                onClick={() => {
                  setFailed(false);
                  setAttempt((n) => n + 1);
                }}
              >
                {t('Try again', 'Proovi uuesti')}
              </button>
            )}
          </div>
        ) : (
          <p role="status">{t('Loading the saved report…', 'Laadin salvestatud aruannet…')}</p>
        )}
        <Link to="/app/manager" className="font-semibold text-blue-800 underline">
          {t('Open the latest team view', 'Ava tiimi värske ülevaade')}
        </Link>
      </div>
    </AppShell>
  );
}
