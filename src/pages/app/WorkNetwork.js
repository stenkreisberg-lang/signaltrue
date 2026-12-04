import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import AppShell, { PageHeader } from '../../components/app/AppShell';
import api from '../../utils/api';
import { getAuthenticatedContext } from '../../utils/authContext';

const LEADERSHIP_ROLES = ['master_admin', 'admin', 'hr_admin', 'org_admin', 'executive'];

function pct(value) {
  return `${Math.round((Number(value) || 0) * 100)}%`;
}

function trend(value, et) {
  if (value == null) return et ? 'Varasem võrdlus puudub' : 'No comparable earlier data';
  return `${value > 0 ? '+' : ''}${value}% ${et ? 'võrreldes eelmise perioodiga' : 'vs prior period'}`;
}

function number(value) {
  return Math.round(Number(value) || 0).toLocaleString();
}

function hours(value) {
  const numeric = Number(value) || 0;
  return `${numeric % 1 === 0 ? numeric.toFixed(0) : numeric.toFixed(1)}h`;
}

function badgeClass(severity) {
  if (severity === 'high') return 'bg-red-100 text-red-800';
  if (severity === 'medium') return 'bg-amber-100 text-amber-800';
  return 'bg-slate-100 text-slate-700';
}

function LeadershipQuestions({ questions = [] }) {
  if (!questions.length) return null;
  return (
    <section>
      <div className="mb-4">
        <p className="app-eyebrow">Leadership questions</p>
        <h2 className="text-lead font-bold text-slate-900">What the pattern says</h2>
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        {questions.map((item) => (
          <article key={item.id} className="app-panel">
            <div className="flex items-start justify-between gap-3">
              <h3 className="text-body font-bold text-slate-900">{item.question}</h3>
              <span
                className={`rounded-full px-2.5 py-1 text-caption font-bold ${badgeClass(item.severity)}`}
              >
                {item.status === 'ready' ? 'measured' : item.status.replaceAll('_', ' ')}
              </span>
            </div>
            <p className="mt-3 text-caption leading-6 text-slate-700">{item.answer}</p>
            {item.sourceBasis && (
              <p className="mt-3 inline-flex rounded-full bg-slate-100 px-3 py-1 text-caption font-semibold text-slate-600">
                Based on {item.sourceBasis}
              </p>
            )}
            <ul className="mt-4 space-y-2 text-caption text-slate-600">
              {item.evidence.map((line) => (
                <li key={line} className="flex gap-2">
                  <span className="mt-2 h-1.5 w-1.5 flex-none rounded-full bg-teal-700" />
                  <span>{line}</span>
                </li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </section>
  );
}

function RankedLinks({ edges, days, et }) {
  const t = (en, est) => (et ? est : en);
  const format = (n) =>
    new Intl.NumberFormat(et ? 'et-EE' : 'en', {
      maximumFractionDigits: 1,
    }).format(n);
  const groups = [
    {
      key: 'meetingEvidence',
      title: t('Scheduled meetings', 'Kalendrisse märgitud koosolekud'),
      suffix: ' h',
      empty: t(
        'There is not enough reportable calendar data for any team pair.',
        'Ühegi tiimipaari kohta pole piisavalt avaldatavaid kalendriandmeid.'
      ),
      description: t(
        'Shared meeting duration recorded in calendars. This is not attendance or time spent by every participant.',
        'Ühiste koosolekute kestus kalendri järgi. See ei näita, kes osales või mitu töötundi koosolek kokku võttis.'
      ),
    },
    {
      key: 'messageEvidence',
      title: t('Cross-team messages', 'Tiimidevahelised sõnumid'),
      suffix: '',
      empty: t(
        'There is not enough reportable message data linking two teams. This does not mean they sent no messages.',
        'Tiimide sidumiseks pole piisavalt avaldatavaid sõnumiandmeid. See ei tähenda, et sõnumeid ei saadetud.'
      ),
      description: t(
        'Recorded chat activity between teams or in shared conversations. No message content is used.',
        'Mõõdetud sõnumid tiimide vahel või ühistes vestlustes. Sõnumite sisu ei kasutata.'
      ),
    },
  ];

  return (
    <section className="app-panel" aria-labelledby="team-links-heading">
      <h2 id="team-links-heading" className="text-xl font-bold text-slate-950">
        {t('Which teams work together most?', 'Millised tiimid teevad kõige rohkem koostööd?')}
      </h2>
      <p className="mt-2 text-sm leading-6 text-slate-700">
        {t(
          'Read meetings and messages separately. A strong link is a place to ask how work gets done, not a score for either team.',
          'Vaata koosolekuid ja sõnumeid eraldi. Tugev seos annab põhjust küsida, kuidas töö käib, ega ole hinnang kummalegi tiimile.'
        )}
      </p>
      <div className="mt-5 grid gap-5 xl:grid-cols-2">
        {groups.map(({ key, title, suffix, empty, description }) => {
          const links = edges
            .filter((edge) => Number.isFinite(edge[key]?.value) && edge[key].value > 0)
            .sort((a, b) => b[key].value - a[key].value || a.id.localeCompare(b.id));
          return (
            <article key={key} className="rounded-container border border-slate-200 p-4">
              <h3 className="text-base font-bold text-slate-900">{title}</h3>
              <p className="mt-2 text-sm leading-6 text-slate-700">{description}</p>
              {links.length ? (
                <>
                  <ol className="mt-3 divide-y divide-slate-200">
                    {links.slice(0, 5).map((edge) => {
                      const { value, difference, sourceLabels } = edge[key];
                      return (
                        <li key={edge.id} className="grid gap-1 py-3 sm:grid-cols-[1fr_auto]">
                          <div>
                            <p className="break-words text-sm font-semibold text-slate-900">
                              {edge.teamAName} ↔ {edge.teamBName}
                            </p>
                            <p className="mt-1 text-xs text-slate-600">
                              {sourceLabels?.join(', ')}
                            </p>
                          </div>
                          <div className="sm:text-right">
                            <p className="text-base font-bold tabular-nums text-slate-900">
                              {format(value)}
                              {suffix}
                            </p>
                            <p className="mt-1 text-xs text-slate-600">
                              {Number.isFinite(difference)
                                ? `${difference > 0 ? '+' : ''}${format(difference)}${suffix} ${t(
                                    'vs previous period',
                                    'võrreldes eelmise perioodiga'
                                  )}`
                                : t(
                                    'No comparable earlier data',
                                    'Võrreldavad varasemad andmed puuduvad'
                                  )}
                            </p>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                  {links.length > 5 && (
                    <p className="mt-2 text-xs text-slate-600">
                      {t(
                        'Top five reportable links shown.',
                        'Näidatud on viis suurima näitajaga tiimipaari.'
                      )}
                    </p>
                  )}
                </>
              ) : (
                <p className="mt-4 rounded-control bg-slate-50 p-3 text-sm text-slate-700">
                  {empty}
                </p>
              )}
            </article>
          );
        })}
      </div>
      <p className="mt-4 text-xs leading-5 text-slate-600">
        {t(
          `Compared with the preceding ${days} days only where both periods used the same sources and people. Unshown pairs may have missing data or may be protected for privacy.`,
          `Võrdlus on eelneva ${days} päevaga, kui mõlemal perioodil olid samad allikad ja inimesed. Kuvamata tiimipaaril võib olla liiga vähe andmeid või andmeid ei näidata privaatsuse kaitseks.`
        )}
      </p>
    </section>
  );
}

function CollaborationMatrix({ edges = [], et }) {
  const t = (en, est) => (et ? est : en);
  if (!edges.length) return null;
  const names = [
    ...new Set(edges.flatMap((edge) => [edge.teamAName, edge.teamBName]).filter(Boolean)),
  ].sort();
  if (names.length < 2) return null;
  const displayed = names.slice(0, 12);
  const maxHours = Math.max(1, ...edges.map((edge) => Number(edge.meetingHours) || 0));
  return (
    <section className="app-panel">
      <h3 className="text-lead font-bold text-slate-900">
        {t('Cross-team meeting matrix', 'Tiimidevaheliste koosolekute tabel')}
      </h3>
      <p className="mt-2 text-caption text-slate-600">
        {t(
          'Reportable scheduled meeting hours. A blank cell does not mean there was no collaboration.',
          'Kalendris kirjas olnud koosolekutunnid, mida saab näidata. Tühi lahter ei tähenda, et koostööd polnud.'
        )}
      </p>
      <div className="mt-4 overflow-x-auto">
        <table className="border-collapse text-caption">
          <thead>
            <tr>
              <th className="p-2 text-left">{t('Team', 'Tiim')}</th>
              {displayed.map((name) => (
                <th key={name} className="p-2 text-left">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {displayed.map((row) => (
              <tr key={row}>
                <th className="border-t border-slate-200 p-2 text-left">{row}</th>
                {displayed.map((col) => {
                  const edge = edges.find(
                    (item) =>
                      (item.teamAName === row && item.teamBName === col) ||
                      (item.teamAName === col && item.teamBName === row)
                  );
                  const value = edge?.meetingHours;
                  return (
                    <td key={col} className="border-t border-slate-200 p-1">
                      {row === col ? (
                        <span className="block bg-slate-100 p-2 text-center">—</span>
                      ) : value == null ? (
                        <span className="block p-2 text-center text-slate-400">·</span>
                      ) : (
                        <span
                          className="block rounded p-2 text-center font-semibold text-slate-900"
                          style={{
                            backgroundColor: `rgba(13,148,136,${0.12 + 0.42 * (Number(value) / maxHours)})`,
                          }}
                        >
                          {value}h
                        </span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {names.length > displayed.length && (
        <p className="mt-2 text-caption text-slate-600">
          {t(
            'Showing the first 12 eligible teams alphabetically.',
            'Kuvatud on 12 esimest tiimi tähestiku järjekorras.'
          )}
        </p>
      )}
    </section>
  );
}

function SourceCoveragePanel({ coverage }) {
  if (!coverage?.items?.length) return null;
  return (
    <section className="app-panel">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="app-eyebrow">Evidence sources</p>
          <h2 className="text-lead font-bold text-slate-900">What is actually measured</h2>
        </div>
        <span className="rounded-full bg-teal-50 px-3 py-1 text-caption font-bold text-teal-800">
          {coverage.basisLabel}
        </span>
      </div>
      <div className="mt-5 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {coverage.items.map((item) => (
          <div key={item.type} className="rounded-control border border-slate-200 p-4">
            <div className="flex items-center justify-between gap-3">
              <p className="font-bold text-slate-900">{item.label}</p>
              <span
                className={`rounded-full px-2.5 py-1 text-caption font-bold ${
                  item.status === 'measured'
                    ? 'bg-green-100 text-green-800'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                {item.status === 'measured' ? 'Measured' : 'Not measured'}
              </span>
            </div>
            <p className="mt-3 text-caption text-slate-600">
              {number(item.mappedEvents)} mapped of {number(item.events)} events
            </p>
            <p className="mt-2 text-caption text-slate-500">
              {item.sourceLabels?.length ? item.sourceLabels.join(', ') : 'No source in period'}
            </p>
          </div>
        ))}
      </div>
      {coverage.limitations?.length > 0 && (
        <ul className="mt-4 space-y-1 text-caption text-slate-600">
          {coverage.limitations.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function TeamDemandTable({ teams = [], et }) {
  const t = (en, est) => (et ? est : en);
  if (!teams.length) return null;
  return (
    <section className="app-panel">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="app-eyebrow">{t('Meeting invitations', 'Koosolekukutsed')}</p>
          <h3 className="text-lead font-bold text-slate-900">
            {t(
              'Invitations to and from other teams',
              'Koosolekukutsed teistele tiimidele ja teistelt tiimidelt'
            )}
          </h3>
        </div>
        <span className="text-caption text-slate-500">
          {t('Team-level only', 'Ainult tiimi tasemel')}
        </span>
      </div>
      <details className="mt-3 rounded-control bg-slate-50 p-3 text-sm text-slate-700">
        <summary className="cursor-pointer font-semibold">
          {t('How is the difference calculated?', 'Kuidas vahet arvutatakse?')}
        </summary>
        <p className="mt-2 leading-6">
          {t(
            'Time other teams invited this team to spend, minus time this team invited others to spend. A positive or negative number shows direction, not good or bad performance. For example, 10 hours received minus 6 hours sent equals +4 hours.',
            'Teistelt tiimidelt saadud kutsete tunnid miinus teistele tiimidele saadetud kutsete tunnid. Näiteks 10 saadud tundi miinus 6 saadetud tundi on +4 tundi. Pluss või miinus näitab kutsete suunda, mitte seda, kas tiim töötab hästi või halvasti.'
          )}
        </p>
        <p className="mt-2 leading-6">
          {t(
            'An hour-long meeting invitation to two people counts as two invite hours. This is scheduled time, not attendance.',
            'Tunnine koosolekukutse kahele inimesele annab kaks kutsetundi. See on planeeritud aeg, mitte tegelik osalemine.'
          )}
        </p>
      </details>
      <div className="mt-5 overflow-x-auto">
        <table className="min-w-full text-left text-caption">
          <thead className="border-b border-slate-200 text-caption uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-3 py-3">{t('Team', 'Tiim')}</th>
              <th className="px-3 py-3">{t('Sends to others', 'Teistele saadetud')}</th>
              <th className="px-3 py-3">{t('Receives from others', 'Teistelt saadud')}</th>
              <th className="px-3 py-3">
                {t('Received minus sent invite hours', 'Saadud ja saadetud kutsetundide vahe')}
              </th>
              <th className="px-3 py-3">{t('Declined invitations', 'Kutsest loobumine')}</th>
              <th className="px-3 py-3">{t('Reach', 'Teised tiimid')}</th>
            </tr>
          </thead>
          <tbody>
            {teams.map((team) => (
              <tr key={team.id} className="border-b border-slate-100 text-slate-700">
                <td className="px-3 py-4">
                  <p className="font-semibold text-slate-900">{team.name}</p>
                  <p className="mt-1 text-caption text-slate-500">
                    {team.memberCount} {t('mapped members', 'tiimi arvatud inimest')}
                  </p>
                </td>
                <td className="px-3 py-4">
                  <p className="font-semibold text-slate-900">{hours(team.sentAttendeeHours)}</p>
                  <p className="mt-1 text-caption text-slate-500">
                    {number(team.sentInviteCount)} {t('invited places', 'kutset')} ·{' '}
                    {trend(team.sentTrendPct, et)}
                  </p>
                </td>
                <td className="px-3 py-4">
                  <p className="font-semibold text-slate-900">
                    {hours(team.receivedAttendeeHours)}
                  </p>
                  <p className="mt-1 text-caption text-slate-500">
                    {number(team.receivedInviteCount)} {t('received places', 'kutset')} ·{' '}
                    {trend(team.receivedTrendPct, et)}
                  </p>
                </td>
                <td className="px-3 py-4">
                  <span className="font-semibold tabular-nums text-slate-900">
                    {team.netReceivedAttendeeHours > 0 ? '+' : ''}
                    {hours(team.netReceivedAttendeeHours)}
                  </span>
                </td>
                <td className="px-3 py-4">
                  {team.declineRate == null ? (
                    <span className="text-slate-500">
                      {team.responseCount > 0
                        ? t('Not shown for privacy', 'Privaatsuse tõttu ei kuvata')
                        : t('No response data', 'Vastuste kohta pole andmeid')}
                    </span>
                  ) : (
                    <>
                      <p className="font-semibold text-slate-900">
                        {pct(team.declineRate)} {t('declined', 'loobus')}
                      </p>
                      <p className="mt-1 text-caption text-slate-500">
                        {number(team.responseCount)} {t('responses', 'vastust')} ·{' '}
                        {pct(team.responseCoverage)} {t('coverage', 'katvus')}
                      </p>
                    </>
                  )}
                </td>
                <td className="px-3 py-4">{number(team.partnerCount)} partner teams</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function buildPositions(nodes) {
  const width = 920;
  const height = 520;
  const centerX = width / 2;
  const centerY = height / 2;
  const radiusX = Math.min(350, 220 + nodes.length * 7);
  const radiusY = Math.min(190, 130 + nodes.length * 5);
  return new Map(
    nodes.map((node, index) => {
      const angle = -Math.PI / 2 + (index * Math.PI * 2) / Math.max(nodes.length, 1);
      return [
        node.id,
        {
          x: centerX + radiusX * Math.cos(angle),
          y: centerY + radiusY * Math.sin(angle),
        },
      ];
    })
  );
}

function NetworkMap({ nodes, formalEdges, actualEdges, ready, et }) {
  const t = (en, est) => (et ? est : en);
  const visibleNodes = useMemo(() => nodes.slice(0, 16), [nodes]);
  const positions = useMemo(() => buildPositions(visibleNodes), [visibleNodes]);
  const visibleIds = useMemo(() => new Set(visibleNodes.map((node) => node.id)), [visibleNodes]);

  if (!visibleNodes.length) {
    return <p className="app-muted">No privacy-eligible teams are available for the map.</p>;
  }

  return (
    <div className="overflow-x-auto">
      <svg
        viewBox="0 0 920 520"
        className="min-w-[760px] w-full"
        role="img"
        aria-label={t(
          'Formal reporting and observed coordination links between teams',
          'Tiimide ametlikud ja andmetes nähtavad seosed'
        )}
      >
        <rect x="0" y="0" width="920" height="520" rx="24" fill="#f8fafc" />
        {formalEdges
          .filter((edge) => visibleIds.has(edge.teamAId) && visibleIds.has(edge.teamBId))
          .map((edge) => {
            const from = positions.get(edge.teamAId);
            const to = positions.get(edge.teamBId);
            return (
              <line
                key={edge.id}
                x1={from.x}
                y1={from.y}
                x2={to.x}
                y2={to.y}
                stroke="#94a3b8"
                strokeWidth="2"
                strokeDasharray="7 7"
              />
            );
          })}
        {ready &&
          actualEdges
            .filter((edge) => visibleIds.has(edge.teamAId) && visibleIds.has(edge.teamBId))
            .map((edge) => {
              const from = positions.get(edge.teamAId);
              const to = positions.get(edge.teamBId);
              return (
                <line
                  key={edge.id}
                  x1={from.x}
                  y1={from.y}
                  x2={to.x}
                  y2={to.y}
                  stroke={edge.formalConnection ? 'var(--color-brand)' : '#d97706'}
                  strokeWidth="4"
                  strokeLinecap="round"
                  opacity="0.72"
                >
                  <title>
                    {edge.teamAName} ↔ {edge.teamBName}.{' '}
                    {edge.meetingEvidence && t('Calendar evidence. ', 'Kalendriandmed. ')}
                    {edge.messageEvidence && t('Chat evidence.', 'Sõnumiandmed.')}
                  </title>
                </line>
              );
            })}
        {visibleNodes.map((node) => {
          const position = positions.get(node.id);
          const load = Math.min(1, node.outsideTeamShare || 0);
          const fill = load >= 0.6 ? 'var(--color-brand)' : load >= 0.3 ? '#0e7490' : '#334155';
          const shortName = node.name.length > 20 ? `${node.name.slice(0, 18)}...` : node.name;
          return (
            <g key={node.id} transform={`translate(${position.x} ${position.y})`}>
              <circle r="43" fill="#ffffff" stroke={fill} strokeWidth="4" />
              <text textAnchor="middle" y="-7" fontSize="13" fontWeight="700" fill="#0f172a">
                {shortName}
              </text>
              <text textAnchor="middle" y="12" fontSize="11" fill="#475569">
                {t('Team', 'Tiim')}
              </text>
              <title>{node.name}</title>
            </g>
          );
        })}
      </svg>
      {nodes.length > visibleNodes.length && (
        <p className="mt-2 text-caption text-slate-500">
          {t('The map shows up to 16 teams.', 'Kaardil kuvatakse kuni 16 tiimi.')}
        </p>
      )}
    </div>
  );
}

function ReadinessNotice({ readiness, et }) {
  const t = (en, est) => (et ? est : en);
  return (
    <div className="rounded-container border border-amber-200 bg-amber-50 p-5">
      <p className="text-caption font-bold uppercase tracking-wider text-amber-800">
        {t('Data check required', 'Andmed vajavad kontrolli')}
      </p>
      <h2 className="mt-2 text-lead font-bold text-slate-900">
        {t(
          'Not enough data to show team links',
          'Tiimide seoste kuvamiseks pole piisavalt andmeid'
        )}
      </h2>
      <p className="mt-2 text-caption text-slate-700">
        {t(
          'Check team assignments and which sources contributed data before drawing conclusions about collaboration.',
          'Enne koostöö kohta järelduste tegemist kontrolli tiimide koosseisu ja seda, millistest allikatest andmed pärinevad.'
        )}
      </p>
      <div className="mt-4 flex flex-wrap gap-3 text-caption">
        <span className="rounded-full bg-white px-3 py-1 font-semibold text-slate-700">
          User mapping {pct(readiness.mappingCoverage)}
        </span>
        <span className="rounded-full bg-white px-3 py-1 font-semibold text-slate-700">
          Event mapping {pct(readiness.eventMappingCoverage)}
        </span>
        <span className="rounded-full bg-white px-3 py-1 font-semibold text-slate-700">
          {readiness.interactionEvents} events
        </span>
      </div>
      {readiness.reasons?.length > 0 && (
        <ul className="mt-4 list-disc space-y-1 pl-5 text-caption text-slate-700">
          {readiness.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      )}
      <Link
        to="/app/employees"
        className="mt-4 inline-flex rounded-control bg-amber-900 px-4 py-2 text-caption font-semibold text-white no-underline hover:bg-amber-800"
      >
        {t('Check team assignments', 'Kontrolli tiimide koosseisu')}
      </Link>
    </div>
  );
}

export default function WorkNetwork() {
  const [user, setUser] = useState(null);
  const [network, setNetwork] = useState(null);
  const [days, setDays] = useState(28);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [tracked, setTracked] = useState({});
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    Promise.all([getAuthenticatedContext(), api.get('/work-network', { params: { days } })])
      .then(([context, response]) => {
        if (!active) return;
        setUser(context.user);
        setNetwork(response.data);
      })
      .catch((requestError) => {
        if (active) {
          setError(requestError.response?.data?.message || 'The Work Network is unavailable.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [days, attempt]);

  const actionKey = (insight) => `${days}:${insight.id}`;
  const trackAction = async (insight) => {
    const key = actionKey(insight);
    setTracked((current) => ({ ...current, [key]: 'saving' }));
    try {
      await api.post('/work-network/actions', { insightId: insight.id, days });
      setTracked((current) => ({ ...current, [key]: 'saved' }));
    } catch (requestError) {
      // The server supplies the ID only when this action already exists.
      setTracked((current) => ({
        ...current,
        [key]: requestError.response?.data?.interventionId ? 'saved' : 'error',
      }));
    }
  };

  const et = user?.reportLanguage === 'et';
  const t = (en, est) => (et ? est : en);
  const canView = LEADERSHIP_ROLES.includes(user?.role);
  const readiness = network?.readiness;
  const measuredEdges = (network?.actualEdges || []).filter(
    (edge) => edge.meetingEvidence?.value > 0 || edge.messageEvidence?.value > 0
  );
  const meetingEdges = measuredEdges
    .filter(
      (edge) => Number.isFinite(edge.meetingEvidence?.value) && edge.meetingEvidence.value > 0
    )
    .map((edge) => ({ ...edge, meetingHours: edge.meetingEvidence.value }));
  const formatDate = (value) =>
    new Intl.DateTimeFormat(et ? 'et-EE' : 'en', {
      dateStyle: 'medium',
      ...(et ? { timeZone: 'Europe/Tallinn' } : {}),
    }).format(new Date(value));

  return (
    <AppShell
      user={user}
      section={t('Team collaboration', 'Tiimide koostöö')}
      locale={et ? 'et' : 'en'}
    >
      <PageHeader
        title={t('Team collaboration', 'Tiimide koostöö')}
        description={t(
          'See where teams meet and exchange messages, and where you might improve how they coordinate.',
          'Vaata, millised tiimid kohtuvad või vahetavad sõnumeid ja kus tasub koostöökorraldust arutada.'
        )}
        action={
          <label className="flex items-center gap-2 text-caption font-semibold text-slate-700">
            {t('Period', 'Periood')}
            <select
              value={days}
              onChange={(event) => setDays(Number(event.target.value))}
              className="rounded-control border border-slate-300 bg-white px-3 py-2"
            >
              <option value={14}>{t('14 days', '14 päeva')}</option>
              <option value={28}>{t('28 days', '28 päeva')}</option>
              <option value={42}>{t('42 days', '42 päeva')}</option>
              <option value={90}>{t('90 days', '90 päeva')}</option>
            </select>
          </label>
        }
      />

      {loading && (
        <div className="app-panel">
          {t('Loading team collaboration…', 'Laadin tiimide koostöö andmeid…')}
        </div>
      )}
      {!loading && error && (
        <div className="rounded-container border border-red-200 bg-red-50 p-5 text-red-800">
          <p role="alert">
            {t(
              'Could not load team collaboration data.',
              'Tiimide koostöö andmeid ei saanud laadida.'
            )}
          </p>
          <button
            type="button"
            className="mt-2 font-semibold underline"
            onClick={() => setAttempt((n) => n + 1)}
          >
            {t('Try again', 'Proovi uuesti')}
          </button>
        </div>
      )}
      {!loading && !error && !canView && (
        <div className="app-panel">
          <h2>{t('Leadership access required', 'Vajalik on juhtimisõigus')}</h2>
          <p className="app-muted">
            {t(
              'The organization-level work network is restricted.',
              'Kogu organisatsiooni koostöövaade on piiratud ligipääsuga.'
            )}
          </p>
        </div>
      )}

      {!loading && !error && canView && network && readiness && (
        <div className="space-y-6">
          {network.period?.currentStart && network.period?.currentEnd && (
            <p className="text-sm font-semibold text-slate-700">
              {t('Rolling period', 'Jooksev periood')}: {formatDate(network.period.currentStart)} –{' '}
              {formatDate(network.period.currentEnd)}
            </p>
          )}
          {readiness.ready ? (
            <RankedLinks edges={network.actualEdges || []} days={days} et={et} />
          ) : (
            <ReadinessNotice readiness={readiness} et={et} />
          )}
          <details className="app-panel space-y-5">
            <summary className="cursor-pointer font-semibold text-slate-900">
              {t('View sources and coverage', 'Vaata allikaid ja andmete katvust')}
            </summary>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
              {[
                ['Measured teams', network.summary.measuredTeams],
                ['Organizer links', network.summary.measurableOrganizerLinks],
                ['Invite responses', network.summary.measurableInviteResponses],
                ['Concentrated', network.summary.concentratedInterfaces],
                ['Data readiness', readiness.label],
              ].map(([label, value]) => (
                <div key={label} className="app-dashboard-card">
                  <span className="app-dashboard-card-value">{value}</span>
                  <span className="app-dashboard-card-label">{label}</span>
                </div>
              ))}
            </div>

            {readiness.ready && (network.actualEdges || []).length === 0 && (
              <section className="app-panel border-amber-200 bg-amber-50">
                <h2 className="text-lead font-bold text-amber-950">
                  No reportable cross-team connections
                </h2>
                <p className="mt-2 text-caption leading-6 text-amber-900">
                  This does not mean teams are not collaborating. No observed team pair met the
                  evidence and privacy rules for this reporting period.
                  {network.summary?.suppressedConnections > 0
                    ? ` ${network.summary.suppressedConnections} observed connection(s) were excluded by reporting rules.`
                    : ' No qualifying observed connection was available in the returned network evidence.'}
                </p>
                <div className="mt-3 grid gap-2 sm:grid-cols-3 text-caption text-amber-950">
                  <p>
                    <strong>Eligible teams:</strong> {readiness.eligibleTeams ?? 'Not available'}
                  </p>
                  <p>
                    <strong>Observed interaction events:</strong>{' '}
                    {readiness.interactionEvents ?? 'Not available'}
                  </p>
                  <p>
                    <strong>Period:</strong> {network.period?.days ?? 'Unknown'} days
                  </p>
                </div>
                <p className="mt-3 text-caption text-amber-900">
                  Check the source coverage immediately below. Calendar, Teams and email metadata
                  only contribute when ingested, mapped and supported by this analysis.
                </p>
              </section>
            )}

            <SourceCoveragePanel coverage={network.sourceCoverage || readiness.sourceCoverage} />
          </details>

          {readiness.ready && <TeamDemandTable teams={network.teamDemand || []} et={et} />}

          <details className="app-panel">
            <summary className="cursor-pointer font-semibold text-slate-900">
              {t(
                'View the collaboration map and meeting matrix',
                'Vaata koostöökaarti ja koosolekute tabelit'
              )}
            </summary>
            {readiness.ready && <CollaborationMatrix edges={meetingEdges} et={et} />}
            <section className="mt-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <p className="app-eyebrow">{t('Map', 'Kaart')}</p>
                  <h3 className="text-lead font-bold text-slate-900">
                    {t('Formal and observed links', 'Ametlikud ja andmetes nähtavad seosed')}
                  </h3>
                  <p className="mt-2 max-w-3xl text-caption text-slate-600">
                    {t(
                      'Dashed lines show formal reporting. Solid lines show measured team links. Colour distinguishes whether the link also appears in the formal structure.',
                      'Katkendjoon näitab ametlikku alluvussuhet. Pidevjoon näitab andmetes nähtavat tiimide seost. Värv eristab, kas seos on näha ka ametlikus struktuuris.'
                    )}
                  </p>
                </div>
                <div className="rounded-control bg-slate-100 px-3 py-2 text-caption font-semibold text-slate-600">
                  {network.period?.days ?? days} {t('days', 'päeva')}
                </div>
              </div>
              {measuredEdges.length > 0 || network.formalEdges?.length > 0 ? (
                <>
                  <div className="mt-5 flex flex-wrap gap-4 text-caption font-semibold text-slate-600">
                    <span>
                      <span className="mr-2 inline-block w-8 border-t-2 border-dashed border-slate-400" />
                      {t('Formal', 'Ametlik')}
                    </span>
                    <span>
                      <span className="mr-2 inline-block h-1 w-8 rounded bg-teal-700" />
                      {t('Observed and formal', 'Nähtav ka ametlikus struktuuris')}
                    </span>
                    <span>
                      <span className="mr-2 inline-block h-1 w-8 rounded bg-amber-600" />
                      {t('Observed only', 'Nähtav ainult andmetes')}
                    </span>
                  </div>
                  <div className="mt-4">
                    <NetworkMap
                      nodes={network.nodes}
                      formalEdges={network.formalEdges}
                      actualEdges={measuredEdges}
                      ready={readiness.ready}
                      et={et}
                    />
                  </div>
                </>
              ) : (
                <div className="mt-5 rounded-container border border-dashed border-amber-300 bg-amber-50/60 p-5">
                  <p className="text-caption font-bold uppercase tracking-wider text-amber-800">
                    {t('Data coverage', 'Andmete katvus')}
                  </p>
                  <p className="mt-2 text-caption leading-6 text-amber-950">
                    {t(
                      'No team links can be shown yet. Check sources and assignments above.',
                      'Tiimide seoseid ei saa veel kuvada. Kontrolli eespool andmeallikaid ja tiimide koosseisu.'
                    )}
                  </p>
                  {readiness.reasons?.length > 0 && (
                    <ul className="mt-3 list-disc space-y-1 pl-5 text-caption text-amber-950">
                      {readiness.reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>
          </details>

          {readiness.ready && (network.leadershipQuestions || []).length > 0 && (
            <details className="app-panel">
              <summary className="cursor-pointer font-semibold text-slate-900">
                {t('View detailed findings', 'Vaata tähelepanekuid lähemalt')}
              </summary>
              <LeadershipQuestions questions={network.leadershipQuestions} />
            </details>
          )}

          {readiness.ready && (
            <section>
              <div className="mb-4">
                <p className="app-eyebrow">Decision queue</p>
                <h2 className="text-lead font-bold text-slate-900">Patterns worth reviewing</h2>
                <p className="mt-2 text-caption text-slate-600">
                  Review the pattern, choose one reversible action, and check again after 14 days.
                </p>
              </div>
              {network.insights.length === 0 ? (
                <div className="app-panel">
                  <h3 className="text-body font-semibold text-slate-900">
                    No pattern crossed an internal review rule
                  </h3>
                  <p className="mt-2 text-caption text-slate-600">
                    Measured interfaces do not currently meet the evidence rules for action.
                  </p>
                </div>
              ) : (
                <div className="grid gap-4 xl:grid-cols-2">
                  {network.insights.map((insight) => (
                    <article key={insight.id} className="app-panel">
                      <div className="flex items-start justify-between gap-3">
                        <h3 className="text-body font-bold text-slate-900">{insight.title}</h3>
                        <span
                          className={`rounded-full px-2.5 py-1 text-caption font-bold ${badgeClass(insight.severity)}`}
                        >
                          {insight.severity} review priority
                        </span>
                      </div>
                      <p className="mt-3 text-caption leading-6 text-slate-700">
                        {insight.summary}
                      </p>
                      <div className="mt-4 rounded-control bg-slate-50 p-4">
                        <p className="text-caption font-bold uppercase tracking-wider text-slate-500">
                          Evidence
                        </p>
                        {insight.sourceBasis && (
                          <p className="mt-2 text-caption font-semibold text-slate-500">
                            Based on {insight.sourceBasis}
                          </p>
                        )}
                        <ul className="mt-2 list-disc space-y-1 pl-5 text-caption text-slate-700">
                          {insight.evidence.map((item) => (
                            <li key={item}>{item}</li>
                          ))}
                        </ul>
                      </div>
                      <div className="mt-4 border-l-4 border-teal-600 pl-4">
                        <p className="text-caption font-bold uppercase tracking-wider text-teal-800">
                          14-day action
                        </p>
                        <p className="mt-1 text-caption font-semibold text-slate-900">
                          {insight.action.action}
                        </p>
                        <p className="mt-2 text-caption text-slate-600">
                          <strong>Owner:</strong> {insight.action.owner}
                        </p>
                        <p className="mt-1 text-caption text-slate-600">
                          <strong>Measure:</strong> {insight.action.measure}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => trackAction(insight)}
                        disabled={
                          tracked[actionKey(insight)] === 'saving' ||
                          tracked[actionKey(insight)] === 'saved' ||
                          Boolean(insight.tracking)
                        }
                        className="mt-5 rounded-control bg-teal-700 px-4 py-2 text-caption font-semibold text-white hover:bg-teal-800 disabled:cursor-default disabled:bg-slate-400"
                      >
                        {tracked[actionKey(insight)] === 'saving'
                          ? t('Adding…', 'Lisamine…')
                          : tracked[actionKey(insight)] === 'saved' || insight.tracking
                            ? t('Action tracked', 'Tegevus on jälgimisel')
                            : tracked[actionKey(insight)] === 'error'
                              ? t(
                                  'Could not save. Try again',
                                  'Ei saanud salvestada. Proovi uuesti'
                                )
                              : t('Track this action', 'Jälgi seda tegevust')}
                      </button>
                    </article>
                  ))}
                </div>
              )}
            </section>
          )}

          {network.trackedActions?.length > 0 && (
            <section className="app-panel">
              <div>
                <p className="app-eyebrow">Measured actions</p>
                <h2 className="text-lead font-bold text-slate-900">What changed after action</h2>
                <p className="mt-2 text-caption text-slate-600">
                  Due actions are rechecked daily against the same privacy-gated metric used at the
                  start.
                </p>
              </div>
              <div className="mt-5 overflow-x-auto">
                <table className="min-w-full text-left text-caption">
                  <thead className="border-b border-slate-200 text-caption uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="px-3 py-3">Action</th>
                      <th className="px-3 py-3">Status</th>
                      <th className="px-3 py-3">Review</th>
                      <th className="px-3 py-3">Measured result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {network.trackedActions.map((action) => {
                      const outcome = action.outcome;
                      const hasResult = Number.isFinite(outcome?.metricAfter);
                      return (
                        <tr key={action.id} className="border-b border-slate-100 text-slate-700">
                          <td className="px-3 py-4">
                            <p className="font-semibold text-slate-900">{action.title}</p>
                            <p className="mt-1 text-caption text-slate-500">
                              Owner: {action.owner}
                            </p>
                          </td>
                          <td className="px-3 py-4 capitalize">
                            {action.recheckStatus === 'privacy_suppressed'
                              ? 'Inconclusive (privacy threshold)'
                              : action.status.replaceAll('-', ' ')}
                          </td>
                          <td className="px-3 py-4">
                            {new Date(action.recheckDate).toLocaleDateString()}
                          </td>
                          <td className="px-3 py-4">
                            {hasResult ? (
                              <span
                                className={
                                  outcome.improved
                                    ? 'font-semibold text-teal-700'
                                    : 'text-slate-700'
                                }
                              >
                                {outcome.metricBefore} to {outcome.metricAfter} (
                                {outcome.percentChange > 0 ? '+' : ''}
                                {outcome.percentChange ?? 'n/a'}%)
                              </span>
                            ) : (
                              <span className="text-slate-500">Awaiting the 14-day recheck</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="rounded-container border border-slate-200 bg-slate-50 p-5 text-caption text-slate-600">
            <strong className="text-slate-900">
              {t('Privacy and interpretation:', 'Privaatsus ja tõlgendamine:')}
            </strong>{' '}
            {t(
              'Team-pair results are only shown when there is enough data to protect privacy. A link does not establish work quality, sentiment, or causation.',
              'Tiimipaari andmeid kuvatakse ainult siis, kui neid on privaatsuse kaitsmiseks piisavalt. Seos ei näita töö kvaliteeti, osaliste hoiakuid ega muutuse põhjust.'
            )}
          </section>
        </div>
      )}
    </AppShell>
  );
}
