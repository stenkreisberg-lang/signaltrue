import { adminTranslator } from '../../utils/adminLanguage';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import api from '../../utils/api';
import { PageHeader } from '../../components/app/AppShell';

const emptyPeople = [];
const input = 'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm';
const action =
  'rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50';

const inviteDirectoryPath = '/manager-intelligence/admin/directory';
const invitePage = '/app/admin/manager-reporting#invitations';
const assignmentKey = (teamId, managerId) => JSON.stringify([teamId, managerId]);

function InvitationAction({ assignment, manager, tr, sending, blocked, onInvite }) {
  if (!manager) return null;
  if (
    assignment?.leadershipDepartments ||
    assignment?.reportTeamId ||
    (assignment?.status === 'invited' && Date.parse(assignment.expiresAt) <= Date.now())
  ) {
    return (
      <Link className="text-sm font-semibold underline" to={invitePage}>
        {assignment.leadershipDepartments || assignment.reportTeamId
          ? tr(
              'Review department head reports and invitation',
              'Kontrolli osakonnajuhtide aruandeid ja kutset'
            )
          : tr('Expired. Review and resend', 'Kutse aegus. Kontrolli ja saada uuesti')}
      </Link>
    );
  }
  if (assignment?.status === 'pending') {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-slate-600">{tr('Not sent', 'Saatmata')}</span>
        <button
          type="button"
          className={action}
          disabled={blocked}
          onClick={() => onInvite(assignment.id)}
        >
          {sending ? tr('Sending…', 'Saadan…') : tr('Send invitation', 'Saada kutse')}
        </button>
      </div>
    );
  }
  if (assignment?.status === 'invited' || assignment?.status === 'active') {
    return (
      <p className="text-sm font-semibold text-slate-700">
        {assignment.status === 'active'
          ? tr('Access active', 'Ligipääs aktiivne')
          : tr('Awaiting acceptance', 'Ootab vastuvõtmist')}
      </p>
    );
  }
  return (
    <Link className="text-sm font-semibold underline" to={invitePage}>
      {tr('Manage manager access', 'Halda tiimijuhi ligipääsu')}
    </Link>
  );
}

function Hierarchy({
  teams,
  people,
  selected,
  onSelect,
  t,
  tr,
  assignments,
  pendingInvite,
  onInvite,
}) {
  const known = new Set(teams.map((t) => t.id));
  const children = (parent) =>
    teams.filter((t) => (known.has(t.parentTeamId) ? t.parentTeamId : null) === parent);
  const render = (team, seen = new Set(), level = 0) => {
    if (seen.has(team.id)) return null;
    const next = new Set(seen);
    next.add(team.id);
    const manager = people.find((p) => p.id === team.formalManagerUserId);
    const assignment = manager && assignments?.get(assignmentKey(team.id, manager.id));
    return (
      <div key={team.id} className={level > 0 ? 'ml-4 border-l border-slate-200 pl-3' : ''}>
        <div
          role="group"
          aria-label={team.name}
          className={
            'mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 ' +
            (selected === team.id ? 'border-blue-500 bg-blue-50' : 'border-slate-200 bg-white')
          }
        >
          <button
            type="button"
            onClick={() => onSelect(team.id)}
            aria-pressed={selected === team.id}
            className="grow rounded text-left hover:underline"
          >
            <span className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-slate-900">{team.name}</span>
              <span className="text-xs text-slate-500">
                {team.memberCount} {t('employees')}
              </span>
            </span>
            <span className="mt-1 block text-xs text-slate-600">
              {manager
                ? t('Formal manager:') + ' ' + manager.name
                : t('Formal manager not verified')}
              {' · '}
              {team.verifiedAt ? t('HR-reviewed structure') : t('Structure needs verification')}
            </span>
          </button>
          {assignments && (
            <InvitationAction
              assignment={assignment}
              manager={manager}
              blocked={Boolean(pendingInvite)}
              sending={Boolean(assignment && pendingInvite === assignment.id)}
              onInvite={onInvite}
              tr={tr}
            />
          )}
        </div>
        {children(team.id).map((child) => render(child, next, level + 1))}
      </div>
    );
  };
  return <div>{children(null).map((team) => render(team))}</div>;
}

export default function OrganisationWorkspace({ locale = 'en' }) {
  const t = adminTranslator(locale);
  const tr = (en, et) => (locale === 'et' ? et : en);
  const [data, setData] = useState(null);
  const [selected, setSelected] = useState('');
  const [personId, setPersonId] = useState('');
  const [personTeam, setPersonTeam] = useState('');
  const [personManager, setPersonManager] = useState('');
  const [parent, setParent] = useState('');
  const [formalManager, setFormalManager] = useState('');
  const [search, setSearch] = useState('');
  const [onlyUnmapped, setOnlyUnmapped] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [recipientEmails, setRecipientEmails] = useState([]);
  const [inviteAssignments, setInviteAssignments] = useState(null);
  const [inviteLoadFailed, setInviteLoadFailed] = useState(false);
  const [pendingInvite, setPendingInvite] = useState('');
  const inviteLock = useRef(false);
  const refreshInvites = useCallback(async () => {
    try {
      const { data: directory } = await api.get(inviteDirectoryPath);
      if (!Array.isArray(directory?.assignments)) throw new Error('Invalid invitation directory');
      setInviteAssignments(directory.assignments);
      setInviteLoadFailed(false);
    } catch {
      setInviteAssignments(null);
      setInviteLoadFailed(true);
    }
  }, []);
  const refresh = useCallback(async () => {
    try {
      const response = await api.get('/organisation-structure');
      setData(response.data);
      setRecipientEmails(response.data.organisation?.approvedReportRecipients || []);
      setError('');
    } catch (e) {
      setError(t(e.response?.data?.message || 'Organisation structure unavailable'));
    }
  }, [t]);
  useEffect(() => {
    refresh();
  }, [refresh]);
  useEffect(() => {
    refreshInvites();
  }, [refreshInvites]);
  const { hash } = useLocation();
  useEffect(() => {
    const id = hash.slice(1);
    if (data && ['team-structure', 'employee-mapping', 'report-recipients'].includes(id)) {
      document.getElementById(id)?.scrollIntoView?.({ block: 'start' });
    }
  }, [hash, data]);

  const teams = data?.teams || emptyPeople;
  const people = data?.people || emptyPeople;
  const invitationsByPair = useMemo(() => {
    if (!inviteAssignments) return null;
    const matched = new Map();
    for (const assignment of inviteAssignments) {
      if (!assignment.id || !assignment.teamId || !assignment.managerUserId) continue;
      const key = assignmentKey(assignment.teamId, assignment.managerUserId);
      // An ambiguous pair must be managed on the invitations page, not sent here.
      matched.set(key, matched.has(key) ? null : assignment);
    }
    return matched;
  }, [inviteAssignments]);
  const invite = async (assignmentId) => {
    if (inviteLock.current) return;
    inviteLock.current = true;
    setPendingInvite(assignmentId);
    setError('');
    setNotice('');
    try {
      const { data: result } = await api.post(
        '/manager-intelligence/admin/assignments/' + encodeURIComponent(assignmentId) + '/invite'
      );
      if (result?.status !== 'invited') throw new Error('Unconfirmed invitation');
      setInviteAssignments(
        (previous) =>
          previous?.map((row) => (row.id === assignmentId ? { ...row, status: 'invited' } : row)) ??
          null
      );
      setNotice(
        tr(
          'The invitation was sent. Access starts after the manager accepts.',
          'Kutse on saadetud. Juht saab ligipääsu pärast kutse vastuvõtmist.'
        )
      );
    } catch {
      setError(
        tr(
          'We could not confirm the invitation was sent. Check its status before trying again.',
          'Kutse saatmist ei õnnestunud kinnitada. Enne uuesti proovimist vaata kutse seisu.'
        )
      );
      await refreshInvites();
    } finally {
      inviteLock.current = false;
      setPendingInvite('');
    }
  };
  const team = teams.find((t) => t.id === selected);
  const person = people.find((p) => p.id === personId);
  useEffect(() => {
    if (!team) return;
    setParent(team.parentTeamId || '');
    setFormalManager(team.formalManagerUserId || '');
  }, [team]);
  useEffect(() => {
    if (!person) return;
    setPersonTeam(person.teamId || '');
    setPersonManager(person.managerUserId || '');
  }, [person]);
  const eligibleRecipients = people.filter(
    (p) =>
      p.accountStatus === 'active' &&
      ['hr_admin', 'admin', 'org_admin', 'master_admin', 'executive'].includes(p.role)
  );
  const saveRecipients = () =>
    execute(
      () => api.put('/organisation-structure/report-recipients', { emails: recipientEmails }),
      recipientEmails.length
        ? t('HR weekly report recipients approved.')
        : t('Weekly organisation report delivery paused.')
    );
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return people.filter(
      (p) =>
        (!onlyUnmapped || !teams.some((item) => item.id === p.teamId)) &&
        (!q ||
          [p.name, p.email, p.directoryDepartment].some((v) =>
            String(v || '')
              .toLowerCase()
              .includes(q)
          ))
    );
  }, [onlyUnmapped, people, search, teams]);
  const execute = async (task, message) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await task();
      await refresh();
      setNotice(message);
    } catch (e) {
      setError(t(e.response?.data?.message || 'Change could not be saved'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow={t('HR / ORGANISATION')}
        title={t('Organisation & teams')}
        description={tr(
          'Send invitations from the team list, update team assignments and choose who receives the HR report.',
          'Saada kutsed tiimide nimekirjast, muuda tiimide koosseisu ja vali personaliaruande saajad.'
        )}
        action={
          <div className="flex flex-wrap items-center gap-3">
            <a href="#team-structure" className={action}>
              {tr('Invite team managers', 'Saada tiimijuhtidele kutsed')}
            </a>
            <Link to={invitePage} className="text-sm font-semibold underline">
              {tr('All manager invitations', 'Kõik tiimijuhtide kutsed')}
            </Link>
          </div>
        }
      />
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"
        >
          {error}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800"
        >
          {notice}
        </p>
      )}
      {!data ? (
        <div className="app-panel">{t('Loading the verified workforce and teams…')}</div>
      ) : (
        <>
          <section className="app-panel border-teal-200" aria-labelledby="rollout-checklist">
            <h2 id="rollout-checklist" className="text-xl font-bold">
              {tr('Checks before sharing results', 'Kontrollid enne tulemuste jagamist')}
            </h2>
            <ol className="mt-3 grid gap-3 text-sm sm:grid-cols-2">
              <li>
                <a className="font-semibold text-teal-800 underline" href="#team-structure">
                  {tr('1. Check teams and their managers', '1. Kontrolli tiime ja nende juhte')}
                </a>
                <p>
                  {tr('Teams not yet verified: ', 'Kinnitamata tiime: ')}
                  {data.summary.unverifiedTeams}
                </p>
              </li>
              <li>
                <a
                  className="font-semibold text-teal-800 underline"
                  href="#employee-mapping"
                  onClick={() => setOnlyUnmapped(true)}
                >
                  {tr('2. Assign employees to teams', '2. Kontrolli töötajate tiime')}
                </a>
                <p>
                  {tr('Employees without an active team: ', 'Aktiivse tiimita töötajaid: ')}
                  {data.summary.unassigned}
                </p>
              </li>
              <li>
                <Link
                  className="font-semibold text-teal-800 underline"
                  to="/app/admin/manager-reporting#invitations"
                >
                  {tr('3. Check invitations separately', '3. Kontrolli juhtide kutseid eraldi')}
                </Link>
                <p>
                  {tr(
                    'Confirm that the right people can open the right team view.',
                    'Veendu, et õige inimene saab avada õige tiimi vaate.'
                  )}
                </p>
              </li>
              <li>
                <a className="font-semibold text-teal-800 underline" href="#report-recipients">
                  {tr(
                    '4. Verify the weekly email recipients',
                    '4. Kontrolli nädalaaruande saajaid'
                  )}
                </a>
                <p>
                  {data.organisation.recipientsReviewedAt
                    ? tr('Saved recipients: ', 'Kinnitatud saajaid: ') +
                      (data.organisation.approvedReportRecipients || []).length
                    : tr(
                        'Recipients have not been explicitly reviewed.',
                        'Saajaid pole eraldi kinnitatud.'
                      )}
                </p>
              </li>
            </ol>
          </section>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            <section
              className="app-panel space-y-3 scroll-mt-24"
              id="team-structure"
              aria-label={t('Formal organisation structure')}
            >
              <h2 className="text-xl font-bold">{t('Formal structure')}</h2>
              <p className="text-sm text-slate-600">
                {tr(
                  'Send an invitation beside the manager’s name. Select a team to change its details.',
                  'Kutse saad saata juhi nime kõrvalt. Tiimi andmete muutmiseks vali tiim.'
                )}
              </p>
              {inviteLoadFailed && (
                <p role="status" className="text-sm text-slate-600">
                  {tr('Could not load invitation statuses.', 'Kutsete seisu ei saanud laadida.')}{' '}
                  <Link to={invitePage} className="font-semibold underline">
                    {tr('Open all invitations', 'Ava kõik kutsed')}
                  </Link>
                </p>
              )}
              <Hierarchy
                teams={teams}
                people={people}
                selected={selected}
                onSelect={setSelected}
                t={t}
                tr={tr}
                assignments={invitationsByPair}
                pendingInvite={pendingInvite}
                onInvite={invite}
              />
              {!teams.length && (
                <p className="text-sm text-slate-600">
                  {t('No active teams. Review the employee import.')}
                </p>
              )}
            </section>
            <section className="app-panel space-y-4" aria-label={t('Verify team structure')}>
              <h2 className="text-xl font-bold">{t('Verify a team')}</h2>
              {team ? (
                <>
                  <p className="font-semibold">{team.name}</p>
                  <p className="text-sm text-slate-600">
                    {t('People on the current roster')} {team.memberCount}.
                  </p>
                  <p className="text-sm text-slate-600">
                    {team.reportingEligibleBySize
                      ? t('Meets the size requirement. Source coverage must still be verified.')
                      : t(
                          'Below the minimum cohort or team reporting disabled. Analytics remain suppressed.'
                        )}
                  </p>
                  <Link className="text-sm font-semibold underline" to={'/app/insights/' + team.id}>
                    {t('Open team investigation')}
                  </Link>
                  <label className="block text-sm font-semibold">
                    {t('Parent department or team')}
                    <select
                      className={input}
                      value={parent}
                      onChange={(e) => setParent(e.target.value)}
                    >
                      <option value="">{t('Top-level team')}</option>
                      {teams
                        .filter((t) => t.id !== team.id)
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                    </select>
                  </label>
                  <label className="block text-sm font-semibold">
                    {t('Formal reporting manager')}
                    <select
                      className={input}
                      value={formalManager}
                      onChange={(e) => setFormalManager(e.target.value)}
                    >
                      <option value="">{t('Not verified yet')}</option>
                      {people.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {p.email}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className={action}
                    disabled={busy}
                    onClick={() =>
                      execute(
                        () =>
                          api.patch('/organisation-structure/teams/' + team.id, {
                            parentTeamId: parent || null,
                            formalManagerUserId: formalManager || null,
                          }),
                        t('Team structure verified by HR.')
                      )
                    }
                  >
                    {t('Save verified structure')}
                  </button>
                  <p className="text-xs text-slate-500">
                    {t(
                      'Assigning a formal manager does not give them SignalTrue reporting access.'
                    )}
                    <Link className="ml-1 underline" to="/app/admin/manager-reporting">
                      {t('Approve access separately')}
                    </Link>
                    .
                  </p>
                </>
              ) : (
                <p className="text-sm text-slate-600">
                  {t('Select a team from the organisation tree.')}
                </p>
              )}
            </section>
          </div>
          <section
            id="report-recipients"
            className="app-panel space-y-3 scroll-mt-24"
            aria-label={t('HR weekly report recipients')}
          >
            <h2 className="text-xl font-bold">{t('Who receives the weekly HR report?')}</h2>
            <p className="text-sm text-slate-600">
              {t(
                'Choose the active administrators and executives who receive the weekly organisation report. Team managers receive separate reports for the teams they have accepted.'
              )}
              {data.organisation.weeklyQualityCopyEnabled && (
                <>
                  {' '}
                  {t(
                    'When the organisation report is sent, the designated SignalTrue administrator also receives a copy for quality review.'
                  )}
                </>
              )}
            </p>
            <div className="grid gap-2 md:grid-cols-2">
              {eligibleRecipients.map((person) => (
                <label
                  key={person.id}
                  className="flex items-start gap-3 rounded-lg border border-slate-200 p-3 text-sm"
                >
                  <input
                    type="checkbox"
                    checked={recipientEmails.includes(person.email.toLowerCase())}
                    onChange={(event) => {
                      const email = person.email.toLowerCase();
                      setRecipientEmails((previous) =>
                        event.target.checked
                          ? [...new Set([...previous, email])]
                          : previous.filter((value) => value !== email)
                      );
                    }}
                  />
                  <span>
                    <strong>{person.name}</strong>
                    <span className="block text-xs text-slate-600">{person.email}</span>
                  </span>
                </label>
              ))}
            </div>
            {!eligibleRecipients.length && (
              <p className="text-sm text-amber-800">
                {t(
                  'No active administrators or executives are eligible. Confirm HR access before enabling delivery.'
                )}
              </p>
            )}
            <p className="text-xs text-slate-600">
              {data.organisation.recipientsReviewedAt
                ? t('Recipients reviewed') +
                  ' ' +
                  new Date(data.organisation.recipientsReviewedAt).toLocaleDateString(
                    locale === 'et' ? 'et-EE' : 'en-GB'
                  )
                : t(
                    'Not explicitly reviewed. Delivery falls back to active HR administrator accounts only.'
                  )}{' '}
              {t('Saving an empty approved list pauses automatic organisation email.')}
            </p>
            <button type="button" className={action} disabled={busy} onClick={saveRecipients}>
              {t('Save approved recipients')}
            </button>
          </section>
          <section
            id="employee-mapping"
            className="app-panel space-y-3 scroll-mt-24"
            aria-label={t('HR employee mapping')}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold">{t('Employee mapping')}</h2>
                <p className="text-sm text-slate-600">
                  {t('Review imported employees. This roster excludes accounts marked inactive.')}
                </p>
              </div>
              <input
                className={input + ' max-w-sm'}
                aria-label={t('Search employees')}
                placeholder={t('Search employee or department')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={onlyUnmapped}
                onChange={(e) => setOnlyUnmapped(e.target.checked)}
              />
              {tr(
                'Show only employees without an active team',
                'Näita ainult aktiivse tiimita töötajaid'
              )}
            </label>
            {!filtered.length && (
              <p className="text-sm text-slate-600">
                {tr('No employees match.', 'Ükski töötaja ei vasta valikule.')}
              </p>
            )}
            <div className="max-h-64 overflow-y-auto rounded-lg border">
              {filtered.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setPersonId(p.id)}
                  className={
                    'flex w-full flex-wrap justify-between gap-3 border-b p-3 text-left text-sm ' +
                    (personId === p.id ? 'bg-blue-50' : 'hover:bg-slate-50')
                  }
                >
                  <span>
                    <strong>{p.name}</strong>
                    <span className="ml-2 text-slate-600">{p.email}</span>
                  </span>
                  <span className="text-xs text-slate-500">
                    {teams.find((t) => t.id === p.teamId)?.name || t('Unmapped')} ·{' '}
                    {t(p.accountStatus)} ·{' '}
                    {p.verifiedTeam ? t('HR verified') : t('Directory mapping')}
                  </span>
                </button>
              ))}
            </div>
            {person && (
              <div className="grid gap-3 rounded-lg border bg-slate-50 p-4 md:grid-cols-3">
                <div className="md:col-span-3">
                  <strong>{person.name}</strong> {' · '}
                  {t('Directory department')} {person.directoryDepartment || t('Not provided')}
                </div>
                <label className="text-sm font-semibold">
                  {t('Verified team')}
                  <select
                    className={input}
                    value={personTeam}
                    onChange={(e) => setPersonTeam(e.target.value)}
                  >
                    <option value="">{t('Choose team')}</option>
                    {teams.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-sm font-semibold">
                  {t('Reports to')}
                  <select
                    className={input}
                    value={personManager}
                    onChange={(e) => setPersonManager(e.target.value)}
                  >
                    <option value="">{t('Unknown / no manager')}</option>
                    {people
                      .filter((p) => p.id !== person.id)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                </label>
                <div className="flex items-end">
                  <button
                    disabled={!personTeam || busy}
                    className={action}
                    onClick={() =>
                      execute(
                        () =>
                          api.patch('/organisation-structure/people/' + person.id, {
                            teamId: personTeam,
                            managerUserId: personManager || null,
                          }),
                        t('Employee reporting line verified by HR.')
                      )
                    }
                  >
                    {t('Save employee mapping')}
                  </button>
                </div>
                <p className="md:col-span-3 text-xs text-slate-500">
                  {t(
                    'Changes take effect now and are retained during subsequent directory syncs. Earlier work events keep their original historical team attribution.'
                  )}
                </p>
              </div>
            )}
          </section>
          <details className="app-panel">
            <summary className="cursor-pointer font-semibold">
              {tr('Organisation details', 'Organisatsiooni lisainfo')}
            </summary>
            <div className="mt-4 space-y-3">
              <div className="grid gap-3 md:grid-cols-4">
                {[
                  [t('Employees'), data.summary.employees],
                  [t('Teams'), data.summary.teams],
                  [t('Accounts to claim'), data.summary.pendingAccounts],
                  [t('Unverified teams'), data.summary.unverifiedTeams],
                ].map(([label, value]) => (
                  <div key={label} className="app-panel">
                    <p className="text-xs text-slate-500">{label}</p>
                    <p className="mt-1 text-2xl font-bold text-slate-900">{value}</p>
                  </div>
                ))}
              </div>
              <div className="app-panel border-amber-200 bg-amber-50">
                <p className="font-semibold">
                  {t('An organisational chart is not a communication map.')}
                </p>
                <p className="mt-1 text-sm">
                  {t(
                    'HR verifies reporting lines. Meeting organisers and Teams channels cannot grant manager access.'
                  )}{' '}
                  {t('Minimum contributors for reporting')} {data.organisation.minimum}.{' '}
                  {t('Reporting also requires adequate source coverage.')}
                  <Link to="/app/signal-coverage" className="ml-1 underline">
                    {t('Check data coverage')}
                  </Link>
                  .
                </p>
              </div>
              <section
                className="app-panel"
                aria-label={t('Formal organisation compared with coordination patterns')}
              >
                <h2 className="text-xl font-bold">
                  {t('Formal structure vs. how teams coordinate')}
                </h2>
                <p className="mt-2 text-sm text-slate-600">
                  {t(
                    'Formal reporting relationships come from HR verification. A separate work-network view can show privacy-eligible links based on meetings and available message metadata. It does not infer who reports to whom, and an absent link does not mean that teams never collaborate.'
                  )}
                </p>
                <div className="mt-4 flex flex-wrap gap-3">
                  <Link
                    to="/app/work-network"
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold"
                  >
                    {t('Review measured cross-team coordination')}
                  </Link>
                  <Link
                    to="/app/signal-coverage"
                    className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold"
                  >
                    {t('Check messaging and calendar coverage')}
                  </Link>
                </div>
              </section>
            </div>
          </details>
        </>
      )}
    </div>
  );
}
