import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Clock3, FlaskConical, Play, RefreshCw, Users, XCircle } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import AppShell, { PageHeader } from '../../components/app/AppShell';
import api from '../../utils/api';
import { getAuthenticatedContext, normalizeId } from '../../utils/authContext';

const ORG_ROLES = new Set(['master_admin', 'admin', 'hr_admin', 'org_admin', 'executive']);
const ACTIVE_STATUSES = new Set(['planned', 'active', 'pending-recheck']);
const COMPLETE_STATUSES = new Set(['completed', 'resolved']);

function actionTitle(action) {
  return action.title || action.actionTaken || action.action || 'Work-pattern action';
}

function formatDate(value, et = false) {
  const date = value ? new Date(value) : null;
  if (!date || !Number.isFinite(date.getTime())) return et ? 'Kuupäev määramata' : 'Not scheduled';
  return new Intl.DateTimeFormat(et ? 'et-EE' : 'en-GB', {
    dateStyle: 'medium',
    ...(et ? { timeZone: 'Europe/Tallinn' } : {}),
  }).format(date);
}

export function reviewIsDue(item, now = new Date()) {
  if (item.status === 'pending-recheck') return true;
  return Boolean(item.recheckDate) && new Date(item.recheckDate).getTime() <= now.getTime();
}

function reviewResult(item, et) {
  const review = item.reviews?.[item.reviews.length - 1];
  const result = review?.result || review?.interpretation;
  return (
    {
      improved: et ? 'Paranes' : 'Improved',
      no_material_change: et ? 'Olulist muutust ei olnud' : 'No meaningful change',
      unchanged: et ? 'Olulist muutust ei olnud' : 'No meaningful change',
      worsened: et ? 'Halvenes' : 'Worsened',
      insufficient_data: et ? 'Andmeid ei piisa hindamiseks' : 'Not enough data to assess',
      mixed: et ? 'Näitajad muutusid eri suundades' : 'Mixed results',
    }[result] || (et ? 'Tulemus pole kinnitatud' : 'Outcome not confirmed')
  );
}

function comparison(item, et) {
  const { metricBefore, metricAfter, percentChange } = item.outcomeDelta || {};
  const f = (value) =>
    new Intl.NumberFormat(et ? 'et-EE' : 'en-GB', { maximumFractionDigits: 2 }).format(value);
  if (!Number.isFinite(metricBefore)) return null;
  return Number.isFinite(metricAfter)
    ? f(metricBefore) +
        ' → ' +
        f(metricAfter) +
        (Number.isFinite(percentChange)
          ? ` (${percentChange > 0 ? '+' : ''}${f(percentChange)}%)`
          : '')
    : f(metricBefore);
}

function normalizeRecommendation(signal, action, index) {
  return {
    ...action,
    key: `${signal._id}:${action.actionId || index}`,
    signalId: signal._id,
    teamId: normalizeId(signal.teamId),
    teamName: signal.teamId?.name,
    signalTitle: signal.title,
    signalType: signal.signalType,
    severity: signal.severity,
    title: action.title || action.action,
    description: action.description,
    expectedEffect: action.expectedEffect,
    actionType: action.actionId,
  };
}

function statusLabel(status, et) {
  return (
    (et
      ? {
          planned: 'Plaanis',
          active: 'Pooleli',
          'pending-recheck': 'Ootab ülevaatust',
          completed: 'Üle vaadatud',
          abandoned: 'Lõpetatud',
        }
      : {
          planned: 'Planned',
          active: 'In progress',
          'pending-recheck': 'Review ready',
          completed: 'Reviewed',
          abandoned: 'Stopped',
        })[status] || status
  );
}

export default function Actions() {
  const location = useLocation();
  const prefillOpened = useRef(null);
  const [context, setContext] = useState(null);
  const et = context?.user?.reportLanguage === 'et';
  const t = (en, est) => (et ? est : en);
  const [interventions, setInterventions] = useState([]);
  const [recommendations, setRecommendations] = useState([]);
  const [teams, setTeams] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [draft, setDraft] = useState(null);
  const [ownerRole, setOwnerRole] = useState('Team lead');
  const [ownerName, setOwnerName] = useState('');
  const [rationale, setRationale] = useState('');
  const [consultationStatus, setConsultationStatus] = useState('planned');
  const [consultationNotes, setConsultationNotes] = useState('');
  const [consultationParticipantCount, setConsultationParticipantCount] = useState('');
  const [reviewNotes, setReviewNotes] = useState({});
  const [consultationUpdates, setConsultationUpdates] = useState({});
  const [busyId, setBusyId] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const nextContext = await getAuthenticatedContext();
      setContext(nextContext);
      if (!nextContext.orgId) throw new Error('No organization context available.');

      const orgView = ORG_ROLES.has(nextContext.user?.role);
      if (!orgView && !nextContext.teamId) throw new Error('No team context available.');
      const interventionPath = orgView
        ? `/interventions/org/${nextContext.orgId}`
        : `/interventions/team/${nextContext.teamId}`;

      const [interventionRes, signalRes, teamRes] = await Promise.all([
        api.get(interventionPath),
        api.get(`/signals/org/${nextContext.orgId}`),
        orgView
          ? api.get('/team-management/organization').catch(() => ({ data: [] }))
          : Promise.resolve({
              data: nextContext.teamId ? [{ _id: nextContext.teamId, name: 'My team' }] : [],
            }),
      ]);
      setTeams(teamRes.data || []);
      const nextInterventions = interventionRes.data.interventions || [];
      setInterventions(nextInterventions);

      const activeSignalIds = new Set(
        nextInterventions
          .filter((item) => ACTIVE_STATUSES.has(item.status))
          .map((item) => normalizeId(item.signalId))
          .filter(Boolean)
      );
      const nextRecommendations = (signalRes.data.signals || [])
        .filter((signal) => ['Open', 'Acknowledged'].includes(signal.status))
        .flatMap((signal) =>
          (signal.recommendedActions || signal.actions || []).map((action, index) =>
            normalizeRecommendation(signal, action, index)
          )
        )
        .filter((action) => action.title && !activeSignalIds.has(action.signalId))
        .slice(0, 12);
      setRecommendations(nextRecommendations);
    } catch (err) {
      console.error('[Actions] Error:', err);
      setError(err.response?.data?.message || err.message || 'Actions are currently unavailable.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const active = useMemo(
    () => interventions.filter((item) => ACTIVE_STATUSES.has(item.status)),
    [interventions]
  );
  const completed = useMemo(
    () => interventions.filter((item) => COMPLETE_STATUSES.has(item.status)),
    [interventions]
  );
  const dueCount = active.filter((item) => reviewIsDue(item)).length;
  useEffect(() => {
    if (context && !loading && ['#start', '#reviews'].includes(window.location.hash)) {
      document.getElementById(window.location.hash.slice(1))?.scrollIntoView?.({ block: 'start' });
    }
  }, [context, loading]);

  const openStartForm = (action) => {
    setDraft(action);
    setOwnerRole('Team lead');
    setOwnerName('');
    setRationale(t('Selected in response to: ', 'Seotud tähelepanek: ') + action.signalTitle);
    setConsultationStatus('planned');
    setConsultationNotes('');
    setConsultationParticipantCount('');
    setNotice(null);
  };

  const openManualForm = () => {
    setDraft({
      key: 'manual',
      manual: true,
      teamId: context?.teamId || teams[0]?._id || '',
      title: '',
      description: '',
      signalType: 'meeting_load',
      expectedEffect: '',
      timeframe: '2 weeks',
    });
    setOwnerRole('Team lead');
    setOwnerName('');
    setRationale('');
    setConsultationStatus('planned');
    setConsultationNotes('');
    setConsultationParticipantCount('');
    setNotice(null);
  };

  useEffect(() => {
    const source = location.state?.reportDecision;
    if (
      !context?.orgId ||
      loading ||
      error ||
      location.hash !== '#start' ||
      prefillOpened.current === location.key ||
      !source ||
      !['meeting_hours', 'focus_time', 'after_hours'].includes(source.kind) ||
      typeof source.action !== 'string' ||
      typeof source.evidence !== 'string'
    )
      return;
    prefillOpened.current = location.key;
    // The rolling report is organisation/cohort evidence. The owner chooses a
    // real team and a remeasurement metric; never import the cohort baseline.
    setDraft({
      key: 'report-decision',
      manual: true,
      fromReport: true,
      teamId: '',
      signalType: '',
      title: source.action.trim().slice(0, 200),
      description: '',
      expectedEffect: '',
      timeframe: '2 weeks',
    });
    setRationale(source.evidence.trim().slice(0, 450));
    setOwnerRole('Team lead');
    setOwnerName('');
    setConsultationStatus('planned');
    setConsultationNotes('');
    setConsultationParticipantCount('');
    setNotice(null);
  }, [context, loading, error, location.hash, location.key, location.state]);

  const startAction = async (event) => {
    event.preventDefault();
    if (!draft) return;
    setBusyId(draft.key);
    try {
      await api.post('/interventions', {
        signalId: draft.signalId,
        teamId: draft.teamId,
        orgId: context.orgId,
        signalType: draft.signalType,
        title: draft.title,
        description: draft.description,
        actionTaken: draft.title,
        actionType: draft.actionType,
        expectedEffect: draft.expectedEffect,
        effort: normalizeEffort(draft.effort),
        timeframe: draft.timeframe || '2 weeks',
        ownerRole,
        ownerName,
        decisionRationale: rationale,
        consultationStatus,
        consultationNotes,
        consultationParticipantCount,
      });
      setDraft(null);
      setNotice(
        t(
          'Action started. The first review is due in 14 days.',
          'Tegevus on alustatud. Esimene järelkontroll on 14 päeva pärast.'
        )
      );
      await loadData();
    } catch (err) {
      setError(err.response?.data?.message || 'The action could not be started.');
    } finally {
      setBusyId(null);
    }
  };

  const completeConsultation = async (intervention) => {
    const update = consultationUpdates[intervention._id] || {};
    setBusyId(intervention._id);
    setError(null);
    try {
      await api.put(`/interventions/${intervention._id}/consultation`, {
        participantCount: update.participantCount,
        notes: update.notes,
      });
      setNotice('Worker consultation was added to the action record.');
      await loadData();
    } catch (err) {
      setError(err.response?.data?.message || 'The consultation record could not be saved.');
    } finally {
      setBusyId(null);
    }
  };

  const measureAction = async (intervention) => {
    setBusyId(intervention._id);
    setError(null);
    try {
      await api.post(`/interventions/${intervention._id}/auto-compute`);
      setNotice('The review was measured against the same recorded metric.');
      await loadData();
    } catch (err) {
      setError(err.response?.data?.message || 'The review could not be measured yet.');
    } finally {
      setBusyId(null);
    }
  };

  const acknowledgeReview = async (intervention) => {
    setBusyId(intervention._id);
    setError(null);
    try {
      await api.put(`/interventions/${intervention._id}/outcome`, {
        userNotes: reviewNotes[intervention._id] || '',
      });
      setNotice('Review acknowledged and added to the organization evidence register.');
      await loadData();
    } catch (err) {
      setError(err.response?.data?.message || 'The review could not be acknowledged.');
    } finally {
      setBusyId(null);
    }
  };

  const stopAction = async (intervention) => {
    setBusyId(intervention._id);
    setError(null);
    try {
      await api.delete(`/interventions/${intervention._id}`);
      setNotice('Action stopped. Its history remains available for audit.');
      await loadData();
    } catch (err) {
      setError(err.response?.data?.message || 'The action could not be stopped.');
    } finally {
      setBusyId(null);
    }
  };

  if (loading && !context) {
    return <div className="app-loading">Loading action reviews...</div>;
  }

  return (
    <AppShell
      user={context?.user}
      locale={et ? 'et' : 'en'}
      section={t('Actions', 'Tegevused')}
      width="wide"
    >
      <PageHeader
        eyebrow={t('Observe, act, re-measure', 'Vaata, muuda ja kontrolli')}
        title={t('Action reviews', 'Tegevused ja järelkontroll')}
        description={t(
          'Agree one change, name an owner, and check the same figure after 14 days. A change in the figure does not prove what caused it.',
          'Leppige kokku üks muudatus, määrake vastutaja ja kontrollige sama näitajat 14 päeva pärast. Näitaja muutus üksi ei tõesta selle põhjust.'
        )}
        action={
          <div className="flex gap-2">
            <button
              id="start"
              type="button"
              className="action-primary-button scroll-mt-24"
              onClick={openManualForm}
            >
              <Play size={16} aria-hidden="true" />
              {t('Start an action', 'Lisa tegevus')}
            </button>
            <button type="button" className="action-icon-button" onClick={loadData} title="Refresh">
              <RefreshCw size={17} aria-hidden="true" />
              <span>{t('Refresh', 'Värskenda')}</span>
            </button>
          </div>
        }
      />

      <div className="action-summary" aria-label="Action review summary">
        <SummaryMetric value={active.length} label={t('Active actions', 'Pooleli')} icon={Play} />
        <SummaryMetric
          value={dueCount}
          label={t('Reviews due', 'Vajab järelkontrolli')}
          icon={Clock3}
        />
        <SummaryMetric
          value={completed.length}
          label={t('Measured reviews', 'Vaadatud üle')}
          icon={FlaskConical}
        />
        <SummaryMetric
          value={recommendations.length}
          label={t('Ready to consider', 'Soovitused')}
          icon={Users}
        />
      </div>

      {error && <div className="action-notice is-error">{error}</div>}
      {notice && <div className="action-notice is-success">{notice}</div>}

      {draft && (
        <form className="action-start-form" onSubmit={startAction}>
          <div className="action-start-heading">
            <div>
              <p className="app-eyebrow">
                {t('Start a measured change', 'Lisa mõõdetav muudatus')}
              </p>
              <h2>{draft.manual ? t('Plan a change', 'Plaani muudatus') : draft.title}</h2>
              <p>
                {draft.fromReport
                  ? t(
                      'Adapt this suggestion to one team. Choose what to remeasure and name an owner.',
                      'Kohanda soovitus ühele tiimile. Vali, mida uuesti mõõdad, ja määra vastutaja.'
                    )
                  : draft.manual
                    ? t('Describe what the team will try.', 'Kirjelda, mida tiim proovib.')
                    : draft.expectedEffect || draft.description}
              </p>
            </div>
            <button
              type="button"
              className="action-close-button"
              onClick={() => setDraft(null)}
              title="Close"
            >
              <XCircle size={20} aria-hidden="true" />
            </button>
          </div>
          <div className="action-form-grid">
            {draft.manual && (
              <>
                <label className="action-form-wide">
                  {t('Action title', 'Tegevuse nimi')}
                  <input
                    value={draft.title}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, title: event.target.value }))
                    }
                    placeholder="For example: Protect Tuesday focus blocks"
                    required
                  />
                </label>
                <label>
                  {t('Team', 'Tiim')}
                  <select
                    value={draft.teamId}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, teamId: event.target.value }))
                    }
                    required
                  >
                    <option value="">{t('Select a team', 'Vali tiim')}</option>
                    {teams.map((team) => (
                      <option key={team._id} value={team._id}>
                        {team.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {t('Metric to re-measure', 'Mida uuesti mõõta?')}
                  <select
                    value={draft.signalType}
                    required
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, signalType: event.target.value }))
                    }
                  >
                    <option value="">{t('Select a metric', 'Vali näitaja')}</option>
                    <option value="meeting_load">{t('Meeting load', 'Koosolekukoormus')}</option>
                    <option value="boundary-erosion">
                      {t('After-hours activity', 'Tööväline aktiivsus')}
                    </option>
                    <option value="focus-erosion">
                      {t('Focus-time ratio', 'Keskendumisaja osakaal')}
                    </option>
                    <option value="execution-drag">
                      {t('Median response time', 'Vastamisaja mediaan')}
                    </option>
                  </select>
                </label>
                <label className="action-form-wide">
                  {t('Expected effect', 'Oodatav muutus')}
                  <input
                    value={draft.expectedEffect}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, expectedEffect: event.target.value }))
                    }
                    placeholder="What should change if this action helps?"
                    required
                  />
                </label>
              </>
            )}
            <label>
              {t('Named owner', 'Vastutaja')}
              <input
                value={ownerName}
                onChange={(event) => setOwnerName(event.target.value)}
                placeholder="Person responsible"
                required
              />
            </label>
            <label>
              {t('Owner role', 'Vastutaja roll')}
              <select value={ownerRole} onChange={(event) => setOwnerRole(event.target.value)}>
                <option value="Team lead">{t('Team lead', 'Tiimijuht')}</option>
                <option value="HR">{t('HR', 'Personalijuht')}</option>
                <option value="Executive sponsor">
                  {t('Executive sponsor', 'Juhatuse liige')}
                </option>
                <option value="Operations">{t('Operations', 'Tegevjuhtimine')}</option>
              </select>
            </label>
            <label>
              {t('Team consultation', 'Arutelu tiimiga')}
              <select
                value={consultationStatus}
                onChange={(event) => setConsultationStatus(event.target.value)}
              >
                <option value="planned">{t('Planned', 'Plaanis')}</option>
                <option value="completed">{t('Completed', 'Toimunud')}</option>
                <option value="not_needed">
                  {t('Not required for this action', 'Selle tegevuse puhul pole vajalik')}
                </option>
              </select>
            </label>
            {consultationStatus === 'completed' && (
              <label>
                {t('People consulted', 'Arutelus osalenute arv')}
                <input
                  type="number"
                  min="1"
                  value={consultationParticipantCount}
                  onChange={(event) => setConsultationParticipantCount(event.target.value)}
                  required
                />
              </label>
            )}
            <label className="action-form-wide">
              {consultationStatus === 'not_needed'
                ? 'Reason consultation is not required'
                : 'Consultation plan or notes'}
              <textarea
                value={consultationNotes}
                onChange={(event) => setConsultationNotes(event.target.value)}
                rows={3}
                required
                placeholder="Who will be consulted, what will be verified, and how feedback will affect the control?"
              />
            </label>
            <label className="action-form-wide">
              {t('Decision rationale', 'Miks selle muudatuse valisite?')}
              <textarea
                value={rationale}
                onChange={(event) => setRationale(event.target.value)}
                rows={3}
                required
              />
            </label>
          </div>
          <div className="action-form-footer">
            <span>
              {t(
                'Reviews are scheduled for day 14 and day 28.',
                'Järelkontroll on plaanitud 14. ja 28. päeval.'
              )}
            </span>
            <button type="submit" className="action-primary-button" disabled={busyId === draft.key}>
              <Play size={16} aria-hidden="true" />
              {t('Start review', 'Salvesta tegevus')}
            </button>
          </div>
        </form>
      )}

      <section id="reviews" className="action-section scroll-mt-24">
        <div className="app-section-heading">
          <div>
            <h2>{t('In progress', 'Pooleliolevad tegevused')}</h2>
            <p>
              {t(
                'Changes with a named owner, a comparison metric and a review date.',
                'Igal muudatusel on vastutaja, võrreldav näitaja ja järelkontrolli kuupäev.'
              )}
            </p>
          </div>
        </div>
        {active.length === 0 ? (
          <EmptyRow
            text={t(
              'No actions are currently being measured.',
              'Praegu ei ole ühtki tegevust järelkontrollis.'
            )}
          />
        ) : (
          <div className="action-list">
            {active.map((item) => (
              <InterventionRow
                key={item._id}
                item={item}
                et={et}
                busy={busyId === item._id}
                notes={reviewNotes[item._id] || ''}
                onNotes={(value) =>
                  setReviewNotes((current) => ({ ...current, [item._id]: value }))
                }
                onMeasure={() => measureAction(item)}
                onAcknowledge={() => acknowledgeReview(item)}
                onStop={() => stopAction(item)}
                consultationUpdate={consultationUpdates[item._id] || {}}
                onConsultationUpdate={(value) =>
                  setConsultationUpdates((current) => ({
                    ...current,
                    [item._id]: { ...(current[item._id] || {}), ...value },
                  }))
                }
                onCompleteConsultation={() => completeConsultation(item)}
              />
            ))}
          </div>
        )}
      </section>

      <section className="action-section">
        <div className="app-section-heading">
          <div>
            <h2>{t('Ready to consider', 'Soovitused')}</h2>
            <p>
              {t(
                'Recommendations tied to currently visible, privacy-gated signals.',
                'Soovitused põhinevad praegu nähtavatel koondandmetel.'
              )}
            </p>
          </div>
        </div>
        {recommendations.length === 0 ? (
          <div className="action-empty">
            <CheckCircle2 size={20} aria-hidden="true" />
            <span>
              {t(
                'No evidence-backed actions are ready. Check data coverage and signals first.',
                'Praegu pole andmetel põhinevaid soovitusi. Kontrolli esmalt andmete katvust.'
              )}
            </span>
            <a href="/app/signal-coverage#source-status">
              {t('Open data coverage', 'Ava andmete katvus')}
            </a>
          </div>
        ) : (
          <div className="action-list">
            {recommendations.map((item) => (
              <article className="action-row" key={item.key}>
                <div className="action-row-main">
                  <div className="action-row-heading">
                    <h3>{item.title}</h3>
                    <span className="action-status">{t('Suggested', 'Soovitus')}</span>
                  </div>
                  <p>{item.description || item.expectedEffect}</p>
                  <div className="action-meta">
                    <span>{item.teamName || 'Team'}</span>
                    <span>{item.signalTitle}</span>
                    {item.effort && <span>{normalizeEffort(item.effort)} effort</span>}
                  </div>
                </div>
                <button
                  type="button"
                  className="action-primary-button"
                  onClick={() => openStartForm(item)}
                >
                  <Play size={16} aria-hidden="true" />
                  {t('Review action', 'Vaata soovitust')}
                </button>
              </article>
            ))}
          </div>
        )}
      </section>

      {completed.length > 0 && (
        <section className="action-section">
          <div className="app-section-heading">
            <div>
              <h2>{t('Evidence register', 'Lõppenud tegevused')}</h2>
              <p>
                {t(
                  'Observed before-and-after changes retained for organizational learning.',
                  'Siin on enne ja pärast mõõdetud näitajad ning tehtud otsused.'
                )}
              </p>
            </div>
          </div>
          <div className="action-list">
            {completed.slice(0, 12).map((item) => (
              <CompletedRow key={item._id} item={item} et={et} />
            ))}
          </div>
        </section>
      )}
    </AppShell>
  );
}

function SummaryMetric({ value, label, icon: Icon }) {
  return (
    <div className="action-summary-item">
      <Icon size={18} aria-hidden="true" />
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

function EmptyRow({ text }) {
  return (
    <div className="action-empty">
      <CheckCircle2 size={20} aria-hidden="true" />
      <span>{text}</span>
    </div>
  );
}

function InterventionRow({
  item,
  et,
  busy,
  notes,
  onNotes,
  onMeasure,
  onAcknowledge,
  onStop,
  consultationUpdate,
  onConsultationUpdate,
  onCompleteConsultation,
}) {
  const t = (en, est) => (et ? est : en);
  const due = reviewIsDue(item);
  const reviewReady = item.status === 'pending-recheck' && item.outcomeDelta?.metricAfter != null;
  const compared = comparison(item, et);
  return (
    <article className="action-row is-active">
      <div className="action-row-main">
        <div className="action-row-heading">
          <h3>{actionTitle(item)}</h3>
          <span className={`action-status status-${item.status}`}>
            {statusLabel(item.status, et)}
          </span>
        </div>
        <p>{item.description || item.expectedEffect}</p>
        <div className="action-meta">
          <span>{item.teamId?.name || t('Team', 'Tiim')}</span>
          <span>
            {t('Owner', 'Vastutaja')}:{' '}
            {item.decision?.ownerName || item.decision?.ownerRole || t('Not recorded', 'Määramata')}
          </span>
          <span>
            {t('Review', 'Järelkontroll')}: {formatDate(item.recheckDate, et)}
          </span>
          {item.targetMetricLabel && (
            <span>
              {t('Metric', 'Näitaja')}: {item.targetMetricLabel}
            </span>
          )}
        </div>
        {!reviewReady && (compared !== null || item.evidenceSnapshot?.value != null) && (
          <div className="action-evidence">
            <strong>{t('Before the change', 'Enne muudatust')}</strong>
            <span>{compared ?? item.evidenceSnapshot?.value}</span>
            {item.evidenceSnapshot?.baselineValue != null && (
              <span>
                {t('Earlier team reference', 'Tiimi varasem võrdlusnäitaja')}:{' '}
                {item.evidenceSnapshot.baselineValue}
              </span>
            )}
          </div>
        )}
        {item.consultation?.status === 'planned' && (
          <div className="action-review">
            <div>
              <strong>{t('Worker consultation required', 'Vajab tiimiga arutamist')}</strong>
              <span>
                {t(
                  'Record context and participation before the effectiveness decision.',
                  'Pane arutelu tulemus kirja enne, kui hindad muudatuse mõju.'
                )}
              </span>
            </div>
            <label>
              {t('People consulted', 'Arutelus osalenute arv')}
              <input
                type="number"
                min="1"
                value={consultationUpdate.participantCount || ''}
                onChange={(event) => onConsultationUpdate({ participantCount: event.target.value })}
              />
            </label>
            <label>
              {t('Consultation outcome', 'Arutelu tulemus')}
              <textarea
                value={consultationUpdate.notes || ''}
                onChange={(event) => onConsultationUpdate({ notes: event.target.value })}
                rows={2}
              />
            </label>
            <button
              type="button"
              className="action-secondary-button"
              onClick={onCompleteConsultation}
              disabled={
                busy || !consultationUpdate.participantCount || !consultationUpdate.notes?.trim()
              }
            >
              <Users size={16} aria-hidden="true" /> Record consultation
            </button>
          </div>
        )}
        {reviewReady && (
          <div className="action-review">
            <div>
              <strong>{reviewResult(item, et)}</strong>
              {compared && (
                <span>
                  {t('Before → after', 'Enne → pärast')}: {compared}
                </span>
              )}
            </div>
            <label>
              {t('Context or confounding events', 'Kontekst või muud võimalikud põhjused')}
              <textarea value={notes} onChange={(event) => onNotes(event.target.value)} rows={2} />
            </label>
          </div>
        )}
      </div>
      <div className="action-row-controls">
        {reviewReady ? (
          <button
            type="button"
            className="action-primary-button"
            onClick={onAcknowledge}
            disabled={busy || item.consultation?.status === 'planned'}
            title={
              item.consultation?.status === 'planned'
                ? 'Record worker consultation first'
                : undefined
            }
          >
            <CheckCircle2 size={16} aria-hidden="true" />
            {t('Acknowledge', 'Kinnita ülevaatus')}
          </button>
        ) : (
          <button
            type="button"
            className="action-primary-button"
            onClick={onMeasure}
            disabled={!due || busy}
            title={
              due ? 'Measure the same metric now' : `Available ${formatDate(item.recheckDate)}`
            }
          >
            <FlaskConical size={16} aria-hidden="true" />
            {due ? t('Measure now', 'Mõõda nüüd') : t('Await review', 'Ootab järelkontrolli')}
          </button>
        )}
        <button type="button" className="action-secondary-button" onClick={onStop} disabled={busy}>
          {t('Stop', 'Lõpeta')}
        </button>
      </div>
    </article>
  );
}

function CompletedRow({ item, et }) {
  const t = (en, est) => (et ? est : en);
  const review = item.reviews?.[item.reviews.length - 1];
  const compared = comparison(item, et);
  return (
    <article className="action-row is-complete">
      <div className="action-row-main">
        <div className="action-row-heading">
          <h3>{actionTitle(item)}</h3>
          <span className="action-status status-completed">{reviewResult(item, et)}</span>
        </div>
        <p>
          {item.outcomeSummary ||
            item.userNotes ||
            t('No additional context recorded.', 'Lisakonteksti pole kirjas.')}
        </p>
        <div className="action-meta">
          <span>{item.teamId?.name || t('Team', 'Tiim')}</span>
          <span>
            {t('Owner', 'Vastutaja')}:{' '}
            {item.decision?.ownerName || item.decision?.ownerRole || t('Not recorded', 'Määramata')}
          </span>
          {review?.measuredAt && (
            <span>
              {t('Reviewed', 'Kontrollitud')}: {formatDate(review.measuredAt, et)}
            </span>
          )}
          {item.targetMetricLabel && <span>{item.targetMetricLabel}</span>}
          {compared && (
            <span>
              {t('Comparison', 'Võrdlus')}: {compared}
            </span>
          )}
        </div>
      </div>
    </article>
  );
}

function normalizeEffort(value) {
  const normalized = String(value || 'Medium').toLowerCase();
  if (normalized === 'low') return 'Low';
  if (normalized === 'high') return 'High';
  return 'Medium';
}
