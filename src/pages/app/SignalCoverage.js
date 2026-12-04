import { adminTranslator } from '../../utils/adminLanguage';
import React, { useEffect, useState } from 'react';
import { CheckCircle2, Database, Lock, ShieldCheck } from 'lucide-react';
import AppShell, { PageHeader } from '../../components/app/AppShell';
import api from '../../utils/api';
import { getAuthenticatedContext } from '../../utils/authContext';
import { Link, useLocation } from 'react-router-dom';

export const sourceNextStep = (state) => {
  if (state === 'measuring')
    return [
      'Check your report for the team and dates you want to compare.',
      'Kontrolli aruandest, kas valitud tiimi ja perioodi andmeid saab võrrelda.',
    ];
  if (['unmapped', 'unattributed_events'].includes(state))
    return [
      'Check whether people are linked to the right teams.',
      'Kontrolli, kas töötajad on seotud õige tiimiga.',
    ];
  if (state === 'needs_admin')
    return [
      'Ask your Microsoft administrator to verify the permissions.',
      'Palu Microsofti administraatoril õigused üle kontrollida.',
    ];
  if (state === 'disconnected')
    return [
      'Connect the source in settings if you expect it in reports.',
      'Kui allikas peaks aruandes kajastuma, ühenda see seadetes.',
    ];
  return [
    'Check the last sync and whether new events are arriving.',
    'Kontrolli viimast andmete uuendust ja seda, kas allikast saabub uusi sündmusi.',
  ];
};

export default function SignalCoverage() {
  const [user, setUser] = useState(null);
  const [status, setStatus] = useState({
    loading: true,
    sources: [],
    minimumSize: null,
    error: false,
  });

  useEffect(() => {
    let active = true;

    const load = async () => {
      try {
        const context = await getAuthenticatedContext();
        if (!active) return;
        setUser(context.user);
        const integration = await api.get('/integration-dashboard/status');
        const data = integration.data;
        if (!Array.isArray(data?.integrations)) throw new Error('Invalid integration response');
        if (!active) return;
        setStatus({
          loading: false,
          sources: data.integrations,
          minimumSize: data.setup?.teams?.minimumSize ?? null,
          error: false,
        });
      } catch {
        if (active) setStatus({ loading: false, sources: [], minimumSize: null, error: true });
      }
    };
    load();
    return () => {
      active = false;
    };
  }, []);

  const { hash } = useLocation();
  useEffect(() => {
    const id = hash.slice(1);
    if (!status.loading && ['source-status'].includes(id)) {
      document.getElementById(id)?.scrollIntoView?.({ block: 'start' });
    }
  }, [hash, status.loading]);

  const locale = user?.reportLanguage || 'en';
  const t = adminTranslator(locale);
  const tr = (en, et) => (locale === 'et' ? et : en);
  const format = locale === 'et' ? 'et-EE' : 'en-GB';
  const count = (value) =>
    Number.isFinite(value) ? value.toLocaleString(format) : t('Unavailable');
  const connected = status.sources.filter((source) => {
    return (
      source.measurementStatus?.verified === true ||
      ['connected', 'measuring'].includes(source.status)
    );
  }).length;
  const measuredSources = status.sources.filter(
    (source) => source.measurementStatus?.verified === true
  ).length;

  const connectedWithoutEvidence = status.sources.filter(
    (source) =>
      ['connected', 'measuring'].includes(source.status) &&
      source.measurementStatus?.verified !== true
  ).length;

  const getSourceStatus = (source) => {
    const measurement = source.measurementStatus;
    if (measurement?.verified) {
      return { label: t(measurement.label), className: 'status-ok' };
    }
    if (measurement?.state === 'disconnected') {
      return { label: t('Not connected'), className: 'status-muted' };
    }
    return { label: t(measurement?.label || 'Not verified'), className: 'status-warn' };
  };

  return (
    <AppShell locale={locale} user={user} section={t('Data Coverage')}>
      <PageHeader
        eyebrow={t('Governance')}
        title={t('Data coverage and privacy')}
        description={t(
          'Understand which sources contribute to signals, how coverage matures, and the safeguards applied before any insight is shown.'
        )}
      />
      <section className="app-metric-grid">
        <div className="app-metric">
          <Database size={20} />
          <div>
            <strong>{status.loading ? '...' : status.error ? t('Unavailable') : connected}</strong>
            <span>{t('Sources connected')}</span>
          </div>
        </div>
        <div className="app-metric">
          <ShieldCheck size={20} />
          <div>
            <strong>
              {status.loading ? '...' : status.error ? t('Unavailable') : measuredSources}
            </strong>
            <span>{t('Sources with verified events')}</span>
          </div>
        </div>
        <div className="app-metric">
          <Lock size={20} />
          <div>
            <strong>{status.loading ? '...' : (status.minimumSize ?? t('Unavailable'))}</strong>
            <span>{t('Minimum team size for reporting')}</span>
          </div>
        </div>
      </section>
      <section className="app-panel border-teal-200" aria-labelledby="team-report-coverage">
        <h2 id="team-report-coverage">
          {tr('Can I use these figures in my report?', 'Kas neid arve saab aruandes kasutada?')}
        </h2>
        <p className="app-muted">
          {tr(
            'This page checks sources across the organisation in the last seven days. It does not confirm that a particular team or four-week report has enough comparable data. Missing or hidden figures do not mean zero activity.',
            'Siin kontrollitakse kogu organisatsiooni andmeallikaid viimase seitsme päeva kohta. See ei kinnita, et kindla tiimi või nelja nädala aruande andmeid saab võrrelda. Kuvamata näitaja ei tähenda, et tegevusi polnud.'
          )}
        </p>
        {!status.loading && !status.error && connectedWithoutEvidence > 0 && (
          <p className="mt-2 font-semibold text-amber-900">
            {tr(
              'Connected sources without verified recent activity: ',
              'Ühendatud allikaid, mille hiljutised andmed pole kinnitatud: '
            )}
            {connectedWithoutEvidence}
          </p>
        )}
        <Link
          className="mt-2 inline-block font-semibold text-teal-800 underline"
          to="/app/latest-brief"
        >
          {tr('Check figures for your report', 'Kontrolli oma aruande näitajaid')}
        </Link>
      </section>
      <section id="source-status" className="coverage-grid scroll-mt-24">
        <div className="app-panel">
          <h2>{t('Source verification')}</h2>
          <p className="app-muted">
            {t(
              'Connection alone does not confirm usable activity. Missing, stale or unmapped data must never be treated as zero work.'
            )}
          </p>
          {status.loading ? (
            <p className="coverage-empty">{t('Checking source status…')}</p>
          ) : status.error ? (
            <p className="coverage-empty" role="alert">
              {t(
                'Source status could not be loaded. Refresh to retry. This does not mean sources are disconnected.'
              )}
            </p>
          ) : status.sources.length === 0 ? (
            <p className="coverage-empty">{t('No connected sources are available yet.')}</p>
          ) : (
            <div className="coverage-list">
              {status.sources.map((source) => {
                const sourceStatus = getSourceStatus(source);
                const mapped = source.coverage?.mapped;
                const total = source.coverage?.total;
                return (
                  <div key={source.type} className="coverage-source">
                    <div className="coverage-source-main">
                      <span>{source.name || source.type}</span>
                      <small>
                        {Number.isFinite(mapped) && Number.isFinite(total) && total > 0
                          ? mapped + '/' + total + ' ' + t('mapped people')
                          : t('Employee coverage unavailable')}
                        {source.lastSync
                          ? ` · ${t('last sync')} ${new Date(source.lastSync).toLocaleDateString(format)}`
                          : ''}
                      </small>
                      {source.statusMessage && <small>{t(source.statusMessage)}</small>}
                      {source.sourceEvidence && !source.sourceEvidence.evidenceQueryFailed && (
                        <small>
                          {t('Last seven days:')} {count(source.sourceEvidence.storedEvents7d)}{' '}
                          {t('stored events,')} {count(source.sourceEvidence.attributedEvents7d)}{' '}
                          {t('assigned to employees')}
                          {source.sourceEvidence.lastEventReceived
                            ? ` · ${t('latest event')} ${new Date(source.sourceEvidence.lastEventReceived).toLocaleDateString(format)}`
                            : ''}
                        </small>
                      )}
                      {source.measurementStatus?.reason && (
                        <small>{t(source.measurementStatus.reason)}</small>
                      )}
                      <small className="mt-1 font-semibold">
                        {tr(...sourceNextStep(source.measurementStatus?.state))}
                        {['unmapped', 'unattributed_events'].includes(
                          source.measurementStatus?.state
                        ) && (
                          <>
                            {' '}
                            <Link to="/app/employees#employee-mapping" className="underline">
                              {tr('Employee mapping', 'Töötajate tiimid')}
                            </Link>
                          </>
                        )}
                      </small>
                    </div>
                    <span className={sourceStatus.className}>{sourceStatus.label}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="app-panel">
          <h2>{t('Privacy controls')}</h2>
          {[
            t('No message, email or document content is stored or analyzed.'),
            t('No individual employee scores are exposed.'),
            t(
              'Reporting uses the configured minimum team size and requires adequate mapped activity. Small-team aggregates may permit individual inference.'
            ),
            t('Role-based access protects organization data.'),
          ].map((line) => (
            <div className="coverage-rule" key={line}>
              <CheckCircle2 size={18} />
              <span>{line}</span>
            </div>
          ))}
        </div>
      </section>
    </AppShell>
  );
}
