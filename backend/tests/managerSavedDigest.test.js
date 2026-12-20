import { describe, expect, jest, test } from '@jest/globals';
import Organization from '../models/organizationModel.js';
import ManagerAssignment from '../models/managerAssignment.js';
import Team from '../models/team.js';
import mongoose from 'mongoose';
import ManagerReportDelivery from '../models/managerReportDelivery.js';
import {
  readManagerDigest,
  managerDigestTeam,
  managerDigestWeekRange,
  projectCurrentManagerDigest,
  renderManagerWeeklyDigest,
} from '../services/managerWeeklyDeliveryService.js';

const user = { _id: new mongoose.Types.ObjectId(), orgId: new mongoose.Types.ObjectId(), accountStatus: 'active' };
const team = { _id: new mongoose.Types.ObjectId(), orgId: user.orgId, isActive: true };
const assignment = {
  _id: new mongoose.Types.ObjectId(), teamId: team._id, orgId: user.orgId, managerUserId: user._id,
  status: 'active', acceptedAt: new Date('2026-11-18'),
};
const otherTeam = { ...team, _id: new mongoose.Types.ObjectId() };
const otherAssignment = { ...assignment, _id: new mongoose.Types.ObjectId(), teamId: otherTeam._id };
const summary = {
  teamName: 'Tiim <A>', personal: { userEmail: 'not-for-a-report@example.com' },
  findings: [{ label: 'Koosolekud', unit:'h/in', baseline: 5.2, current: 7.3, question: 'Mis muutus?', privateKey: 'secret' }],
  trendSeries: [{ label: 'Vaba kalendriaeg', unit: 'h/in', points: [{ value: 8.45, verified: true }] }],
  actions: [{ title: 'Private action' }],
};
const digestSnapshot = {
  locale: 'et',
  teams: [managerDigestTeam(summary, assignment, 'et'),
    managerDigestTeam({ ...summary, teamName: 'Other team' }, otherAssignment, 'et')],
  missingScopes: [],
};
const record = {
  status:'sent', orgId:user.orgId, managerUserId:user._id,
  weekKey:'2026-11-23', sentAt:new Date('2026-11-30T06:30:00Z'), digestSnapshot,
};
const project = (overrides = {}) => projectCurrentManagerDigest({
  record, user, assignments:[assignment,otherAssignment], teams:[team,otherTeam], ...overrides,
});

describe('saved manager report integrity', () => {
  test('accepts only canonical Mondays and uses the same fixed dates in email and app', () => {
    expect(managerDigestWeekRange('2026-11-23')).toEqual({start:'2026-11-23',end:'2026-11-29'});
    expect(managerDigestWeekRange('2026-11-24')).toBeNull();
    expect(managerDigestWeekRange('2026-02-30')).toBeNull();
    expect(managerDigestWeekRange('2026-1-5')).toBeNull();
    const html = renderManagerWeeklyDigest({ reportWeek:record.weekKey, snapshot:digestSnapshot });
    expect(html).toContain('2026-11-23 – 2026-11-29');
    expect(html).toContain('Tiim &lt;A&gt;');
    expect(html).toContain('5,2 → 7,3 h/in');
    expect(html).toContain('Vaba kalendriaeg: 8,45 h/in');
    expect(project()?.teams[0]).toMatchObject({
      teamName:'Tiim <A>', findings:[{baseline:5.2,current:7.3}],
      figures:[{value:8.45,unit:'h/in'}],
    });
  });
  test('only email-visible aggregate rows are persisted and projected', () => {
    const saved = new ManagerReportDelivery(record);
    expect(saved.validateSync()).toBeUndefined();
    const serialized = JSON.stringify(saved.digestSnapshot);
    expect(serialized).not.toMatch(/Private action|example\.com|privateKey/);
    const client = JSON.stringify(project());
    expect(client).not.toMatch(/assignmentId|teamId|Private action|example\.com|privateKey/);
  });
  test('rejects other recipients/orgs, revoked, reassigned or inactive data and old/uncertain sends', () => {
    expect(project({user:{...user,_id:otherTeam._id}})).toBeNull();
    expect(project({user:{...user,orgId:otherTeam._id}})).toBeNull();
    expect(project({record:{...record,status:'unknown'}})).toBeNull();
    expect(project({record:{...record,digestSnapshot:undefined}})).toBeNull();
    expect(project({assignments:[{...assignment,status:'revoked'},otherAssignment]}).teams.map(t=>t.teamName))
      .toEqual(['Other team']);
    expect(project({assignments:[{...assignment,acceptedAt:new Date('2026-12-01')}]})).toBeNull();
    expect(project({assignments:[assignment],teams:[{...team,isActive:false}]})).toBeNull();
    expect(project({assignments:[assignment],teams:[{...team,orgId:otherTeam._id}]})).toBeNull();
  });
});

test('saved manager reports require proof of the current organisation minimum', async () => {
  let minTeamSize = 2;
  const snapshot = { ...digestSnapshot, protectedMinimum: 2 };
  const chain = (read) => ({ select() { return this; }, sort() { return this; }, lean: read });
  try {
    jest.spyOn(ManagerReportDelivery, 'findOne').mockReturnValue(chain(() => ({ ...record, digestSnapshot: snapshot })));
    jest.spyOn(Organization, 'findOne').mockReturnValue(chain(() => ({ settings: { minTeamSize } })));
    jest.spyOn(ManagerAssignment, 'find').mockReturnValue(chain(() => [assignment, otherAssignment]));
    jest.spyOn(Team, 'find').mockReturnValue(chain(() => [team, otherTeam]));
    const read = () => readManagerDigest({ user, weekKey: record.weekKey });
    expect((await read()).teams).toHaveLength(2);
    minTeamSize = 3;
    expect(await read()).toBeNull();
    minTeamSize = 2;
    delete snapshot.protectedMinimum;
    expect(await read()).toBeNull();
  } finally {
    jest.restoreAllMocks();
  }
});
