import {beforeAll,afterAll,beforeEach,describe,test,expect,jest} from '@jest/globals';
import mongoose from 'mongoose';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import {MongoMemoryServer} from 'mongodb-memory-server';
import Organization from '../models/organizationModel.js';
import Team from '../models/team.js';
import User from '../models/user.js';
import ManagerAssignment from '../models/managerAssignment.js';
import ManagerInvitation from '../models/managerInvitation.js';
import WorkEvent from '../models/workEvent.js';
import {completedReportingWeek} from '../utils/reportingPeriods.js';
import {hashSecret,hashInvitedEmail} from '../services/managerIntelligenceService.js';

jest.setTimeout(120000);
let mongod,router,app;
const SECRET='test-manager-invitation-security-secret';
const oid=()=>new mongoose.Types.ObjectId();
const bearer=user=>({Authorization:'Bearer '+jwt.sign({userId:String(user._id),role:user.role,
 orgId:String(user.orgId)},SECRET,{expiresIn:'1h'})});
async function employee(orgId,teamId,email,role='viewer'){
 return User.create({orgId,teamId,email,name:email.split('@')[0],password:'test-pass-1234',role,accountStatus:'active'});
}
beforeAll(async()=>{
 process.env.JWT_SECRET=SECRET;
 // Allow cold CI workers time to start. Tests use loopback TCP only.
 mongod=await MongoMemoryServer.create({instance:{launchTimeout:60000,args:['--nounixsocket']}});
 await mongoose.connect(mongod.getUri());
 router=(await import('../routes/managerIntelligence.js')).default;
 app=express();app.use(express.json());app.use('/api/manager-intelligence',router);
});
afterAll(async()=>{await mongoose.disconnect();if(mongod)await mongod.stop()});
beforeEach(async()=>{
 await Promise.all(Object.values(mongoose.connection.collections).map(c=>c.deleteMany({})));
});
describe('manager invitation and exact team scope',()=>{
 test('a forwarded token cannot activate for another employee, and revoked role immediately loses access',async()=>{
  const org=await Organization.create({name:'Acme'});
  const team=await Team.create({name:'Operations',orgId:org._id});
  const other=await Team.create({name:'Design',orgId:org._id});
  const admin=await employee(org._id,team._id,'admin-acme@example.com','hr_admin');
  const invited=await employee(org._id,team._id,'manager-acme@example.com');
  const forwarded=await employee(org._id,team._id,'forwarded-acme@example.com');
  const assignment=await ManagerAssignment.create({orgId:org._id,managerUserId:invited._id,teamId:team._id,
   status:'invited',invitedBy:admin._id,expiresAt:new Date(Date.now()+86400000)});
  const token='a'.repeat(50);
  await ManagerInvitation.create({orgId:org._id,assignmentId:assignment._id,recipientUserId:invited._id,
    recipientEmailHash:hashInvitedEmail(invited.email),tokenHash:hashSecret(token),expiresAt:new Date(Date.now()+86400000)});
  await request(app).post('/api/manager-intelligence/invitations/inspect').set(bearer(forwarded)).send({token}).expect(403);
  await request(app).post('/api/manager-intelligence/invitations/respond').set(bearer(forwarded)).send({token,accept:true}).expect(403);
  await request(app).get('/api/manager-intelligence/teams/'+team.id+'/trends').set(bearer(invited)).expect(403);
  await request(app).post('/api/manager-intelligence/invitations/inspect').set(bearer(invited)).send({token}).expect(200);
  await request(app).post('/api/manager-intelligence/invitations/respond').set(bearer(invited)).send({token,accept:true}).expect(200);
  await request(app).post('/api/manager-intelligence/invitations/respond').set(bearer(invited)).send({token,accept:true}).expect(403);
  const activated=await ManagerAssignment.findById(assignment._id).lean();
  expect(activated.status).toBe('active');
  expect(activated.expiresAt).toBeNull();
  // Seven days applies to *unaccepted invitations*, not an ongoing HR approval.
  // Eight days after acceptance, a role still requires explicit revocation.
  const {validateTeamPermission}=await import('../services/managerIntelligenceService.js');
  expect(validateTeamPermission({user:invited,assignment:activated,team,
    orgId:org._id,teamId:team._id,now:new Date(Date.now()+8*86400000)})).toBe(true);
  const list=await request(app).get('/api/manager-intelligence/me/teams').set(bearer(invited)).expect(200);
  expect(list.body.teams.map(x=>x.teamId)).toEqual([team.id]);
  await request(app).get('/api/manager-intelligence/teams/'+other.id+'/trends').set(bearer(invited)).expect(403);
  const data=await request(app).get('/api/manager-intelligence/teams/'+team.id+'/trends').set(bearer(invited)).expect(200);
  expect(data.body.eligible).toBe(false);
  expect(JSON.stringify(data.body)).not.toContain('Design');
  await request(app).get('/api/manager-intelligence/teams/'+team.id+'/report.pdf').set(bearer(invited)).expect(403);
  await request(app).post('/api/manager-intelligence/admin/assignments/'+assignment.id+'/revoke').set(bearer(admin)).expect(200);
  await request(app).get('/api/manager-intelligence/teams/'+team.id+'/trends').set(bearer(invited)).expect(403);
 });
 test('HR cannot grant a manager access across organizations, inactive manager is blocked',async()=>{
  const orgA=await Organization.create({name:'Ten A'}),orgB=await Organization.create({name:'Ten B'});
  const teamA=await Team.create({name:'A',orgId:orgA.id}),teamB=await Team.create({name:'B',orgId:orgB.id});
  const adminA=await employee(orgA.id,teamA.id,'admin-a@example.com','hr_admin');
  const mgrA=await employee(orgA.id,teamA.id,'m-a@example.com');
  await request(app).post('/api/manager-intelligence/admin/assignments').set(bearer(adminA))
    .send({managerUserId:mgrA.id,teamId:teamB.id}).expect(400);
  const created=await request(app).post('/api/manager-intelligence/admin/assignments').set(bearer(adminA))
    .send({managerUserId:mgrA.id,teamId:teamA.id}).expect(201);
  expect(created.body.status).toBe('pending');
  await User.updateOne({_id:adminA._id},{$set:{role:'viewer'}});
  await request(app).get('/api/manager-intelligence/admin/directory').set(bearer(adminA)).expect(403);
  await User.updateOne({_id:mgrA._id},{$set:{accountStatus:'inactive'}});
  const scope=await request(app).get('/api/manager-intelligence/me/teams').set(bearer(mgrA)).expect(200);
  expect(scope.body.teams).toEqual([]);
 });
});


describe('directory-synced manager onboarding', () => {
 test('HR can appoint a pending directory account, which must claim and accept before access', async () => {
  const org = await Organization.create({ name: 'Example HR' });
  const team = await Team.create({ name: 'Delivery', orgId: org._id });
  const hr = await employee(org.id,team.id,'hr-claim@example.com','hr_admin');
  const pending = await User.create({
    name: 'Invited Manager', email: 'pending-manager@example.com', orgId: org._id,
    teamId: team._id, role: 'team_member', accountStatus: 'pending', source: 'microsoft',
  });
  const listing = await request(app).get('/api/manager-intelligence/admin/directory')
    .set(bearer(hr)).expect(200);
  expect(listing.body).toMatchObject({ minimum: 2, locale: 'en' });
  expect(listing.body.users.find(u => u.id === pending.id)?.accountStatus).toBe('pending');
  const approved = await request(app).post('/api/manager-intelligence/admin/assignments')
    .set(bearer(hr)).send({ managerUserId: pending.id, teamId: team.id, weeklyEmailEnabled: false }).expect(201);
  const token = 'secure-manager-claim-token-'.repeat(3);
  const expires = new Date(Date.now() + 86400000);
  await ManagerAssignment.updateOne({ _id: approved.body.id }, { $set: { status: 'invited', expiresAt: expires } });
  await ManagerInvitation.create({
    orgId: org.id, assignmentId: approved.body.id, recipientUserId: pending.id,
    recipientEmailHash: hashInvitedEmail(pending.email), tokenHash: hashSecret(token), expiresAt: expires,
  });
  await request(app).get('/api/manager-intelligence/me/teams').set(bearer(pending)).expect(200)
    .then(r => expect(r.body.teams).toEqual([]));
  await request(app).post('/api/manager-intelligence/invitations/claim')
    .send({ token, password: 'short' }).expect(400);
  await request(app).post('/api/manager-intelligence/invitations/claim')
    .send({ token, password: 'long-safe-invitation-password-2026' }).expect(200);
  const claimed = await User.findById(pending._id).select('+password');
  expect(claimed.accountStatus).toBe('active');
  expect(await claimed.comparePassword('long-safe-invitation-password-2026')).toBe(true);
  await request(app).post('/api/manager-intelligence/invitations/claim')
    .send({ token, password: 'another-long-password-2026' }).expect(409);
  await request(app).get('/api/manager-intelligence/teams/' + team.id + '/trends')
    .set(bearer(claimed)).expect(403);
  await request(app).post('/api/manager-intelligence/invitations/respond')
    .set(bearer(claimed)).send({ token, accept: true }).expect(200);
  const teams = await request(app).get('/api/manager-intelligence/me/teams').set(bearer(claimed)).expect(200);
  expect(teams.body.teams.map(t => t.teamId)).toEqual([team.id]);
  const assignment = await ManagerAssignment.findById(approved.body.id);
  expect(assignment.weeklyEmailEnabled).toBe(false);
 });
 test('revoked invitation cannot activate a pending user', async () => {
  const org = await Organization.create({ name: 'Revoked' });
  const team = await Team.create({ name: 'People', orgId: org._id });
  const hr = await employee(org.id,team.id,'hr-revoked@example.com','hr_admin');
  const pending = await User.create({ name: 'Pending', email: 'pending-revoked@example.com', orgId: org.id,
    teamId: team.id, accountStatus: 'pending', source: 'microsoft' });
  const assignment = await ManagerAssignment.create({ orgId: org.id, managerUserId: pending.id,
    teamId: team.id, invitedBy: hr.id, status: 'revoked', revokedAt: new Date(),
    expiresAt: new Date(Date.now() + 86400000) });
  const token = 'revoked-claim-token-'.repeat(4);
  await ManagerInvitation.create({ orgId: org.id, assignmentId: assignment.id, recipientUserId: pending.id,
    recipientEmailHash: hashInvitedEmail(pending.email), tokenHash: hashSecret(token),
    expiresAt: new Date(Date.now() + 86400000) });
  await request(app).post('/api/manager-intelligence/invitations/claim')
    .send({ token, password: 'long-safe-invitation-password-2026' }).expect(403);
  expect((await User.findById(pending.id)).accountStatus).toBe('pending');
 });
});


 test('manager email preferences affect only the explicitly authorised team', async () => {
  const org = await Organization.create({ name: 'Two Teams' });
  const first = await Team.create({ name: 'First', orgId: org.id });
  const second = await Team.create({ name: 'Second', orgId: org.id });
  const manager = await employee(org.id,first.id,'two-team-manager@example.com');
  const admin = await employee(org.id,first.id,'two-team-hr@example.com','hr_admin');
  const valid = { orgId: org.id, managerUserId: manager.id, invitedBy: admin.id,
    status: 'active', acceptedAt: new Date(), activatedAt: new Date(),
    weeklyEmailEnabled: true };
  await ManagerAssignment.create([{ ...valid, teamId: first.id },{ ...valid, teamId: second.id }]);
  await request(app).patch('/api/manager-intelligence/me/preferences')
    .set(bearer(manager)).send({ weeklyEmailEnabled: false }).expect(400);
  await request(app).patch('/api/manager-intelligence/me/preferences')
    .set(bearer(manager)).send({ teamId: first.id, weeklyEmailEnabled: false }).expect(200);
  const appointments = await ManagerAssignment.find({ orgId: org.id }).sort({ teamId: 1 }).lean();
  expect(appointments.find(a => String(a.teamId) === first.id).weeklyEmailEnabled).toBe(false);
  expect(appointments.find(a => String(a.teamId) === second.id).weeklyEmailEnabled).toBe(true);
 });


describe('opt-in pilot workload views', () => {
 test('applies exact live scope, no individual metrics, CEO access, and source privacy floors', async () => {
  const org=await Organization.create({name:'Pilot'});
  const otherOrg=await Organization.create({name:'Other'});
  const dept=await Team.create({name:'Operations',orgId:org._id});
  const otherDept=await Team.create({name:'Finance',orgId:org._id});
  const manager=await employee(org._id,dept._id,'pilot-manager@example.com');
  const second=await employee(org._id,dept._id,'pilot-other-manager@example.com');
  const analyst=await employee(org._id,dept._id,'pilot-analyst@example.com');
  const analyst2=await employee(org._id,dept._id,'pilot-analyst2@example.com');
  const executive=await employee(org._id,otherDept._id,'pilot-ceo@example.com');
  const outsider=await employee(otherOrg._id,oid(),'pilot-outsider@example.com');
  await Organization.updateOne({_id:org._id},{$set:{'settings.pilotWorkload':{
    enabled:true, executiveUserId:executive._id,
  }}});
  for (const [member,team] of [[manager,dept],[second,otherDept]]) {
    await Team.updateOne({_id:team._id},{$set:{structure:{
      managerUserId:member._id,source:'hr',verifiedAt:new Date(),verifiedBy:executive._id,
    }}});
  }
  const assignment=await ManagerAssignment.create({orgId:org._id,teamId:dept._id,
    managerUserId:manager._id,status:'pending',invitedBy:executive._id});
  const timestamp=completedReportingWeek().periodStart;
  for (const [user,minutes] of [[manager,240],[second,360],[analyst,60],[analyst2,180],[executive,240],[outsider,500]]) {
    await WorkEvent.create({orgId:user.orgId,teamId:user.teamId,actorUserId:user._id,
      eventType:'meeting',source:'microsoft-outlook',externalId:'meeting-'+user.id,
      timestamp,metadata:{durationMinutes:minutes}});
  }
  const root='/api/manager-intelligence';
  const deptPath=root+'/teams/'+dept.id+'/workload';
  const execPath=root+'/me/leadership-workload';
  await request(app).get(deptPath).set(bearer(manager)).expect(403);
  await ManagerAssignment.updateOne({_id:assignment._id},{$set:{status:'active',acceptedAt:new Date()}});
  const deptResult=await request(app).get(deptPath).set(bearer(manager)).expect(200);
  expect(deptResult.headers['cache-control']).toMatch(/no-store/);
  expect(deptResult.body).toMatchObject({
    team:{meetingHours:2,messages:null},
  });
  expect(deptResult.body.weeks).toHaveLength(4);
  expect(deptResult.body.weeks.at(-1)).toMatchObject({
    start: deptResult.body.periodStart, end: deptResult.body.periodEnd,
    groups: {team:{meetingHours:2,messages:null}},
    comparisons:{team:{meetingHours:'no_baseline',messages:'unavailable'}},
  });
  const serializedWorkload=JSON.stringify(deptResult.body);
  for(const person of [manager,second,analyst,analyst2,executive,outsider]) {
    expect(serializedWorkload).not.toContain(person.id);
  }
  await request(app).get(root+'/teams/'+otherDept.id+'/workload').set(bearer(manager)).expect(403);
  for (const user of [manager,analyst,outsider]) {
    await request(app).get(execPath).set(bearer(user)).expect(403);
  }
  const supportSession=jwt.sign({userId:executive.id,orgId:org.id,impersonatedBy:manager.id},SECRET);
  await request(app).get(execPath).set({Authorization:'Bearer '+supportSession}).expect(403);
  const leadership=await request(app).get(execPath).set(bearer(executive)).expect(200);
  expect(leadership.body).toMatchObject({company:{meetingHours:3.6}});
  expect(leadership.body.personal).toBeUndefined();
  expect(leadership.body.weeks).toHaveLength(4);
  expect(leadership.body.weeks.at(-1).groups).toEqual({company:leadership.body.company});
  for (const week of leadership.body.weeks) expect(week.groups.personal).toBeUndefined();
  for (const person of [analyst,analyst2,manager,second,outsider]) {
    await WorkEvent.create({orgId:person.orgId,teamId:person.teamId,actorUserId:person._id,
      eventType:'message',source:'microsoft-teams',externalId:'chat-'+person.id,timestamp});
  }
  const extended=await request(app).get(deptPath).set(bearer(manager)).expect(200);
  expect(extended.body.activity.metrics.find(m=>m.key==='teams_sent').current).toBe(2);
  expect(JSON.stringify(extended.body)).not.toContain(analyst.id);
  await User.updateOne({_id:analyst2._id},{$set:{accountStatus:'inactive'}});
  const masked=await request(app).get(deptPath).set(bearer(manager)).expect(200);
  expect(masked.body.activity).toBeUndefined();
  expect(masked.body.team.meetingHours).toBeNull();
  expect(masked.body.teamIncludingMe).toBeUndefined();
  expect(masked.body.personal).toBeUndefined();
  await User.updateOne({_id:executive._id},{$set:{accountStatus:'pending'}});
  await request(app).get(execPath).set(bearer(executive)).expect(403);
 });
});

test('one-person leadership appointment invites only the approved pair, checks consent, privacy and revocation',async()=>{
 const {Resend}=await import('resend');
 const {deliverManagerDigestsForOrg,readManagerDigest,managerReportWeek}=await import('../services/managerWeeklyDeliveryService.js');
 const transport=jest.spyOn(Resend.prototype,'post').mockResolvedValue({data:{id:'local-only'}});
 const env={...process.env};
 process.env.RESEND_API_KEY='local-test-only';
 try{
  const org=await Organization.create({name:'Paired test',settings:{rollingWorkPatternBriefEnabled:true,reportLanguage:'et'},
    pilot:{isActive:true,endDate:new Date(Date.now()+30*86400000)}});
  const orgId=org._id;
  const anchor=await Team.create({orgId,name:'Director only',analyticsEnabled:false});
  const department=await Team.create({orgId,name:'Administratsioon',analyticsEnabled:true,operationalTeamEligible:true});
  const admin=await employee(orgId,department.id,'hr-pair@example.com','hr_admin');
  const staff=await employee(orgId,department.id,'staff-pair@example.com');
  const exec=await User.create({orgId,name:'Director',email:'director@example.com',teamId:anchor.id,role:'team_member',accountStatus:'pending'});
  const approve=async(team,u)=>Team.updateOne({_id:team._id},{$set:{structure:{source:'hr',verifiedBy:admin._id,verifiedAt:new Date(),managerUserId:u._id}}});
  await approve(anchor,exec);
  await Organization.updateOne({_id:orgId},{$set:{'settings.pilotWorkload':{enabled:true,executiveUserId:exec._id}}});
  const participants=[admin,staff,exec];
  for(const name of ['First','Second']){
    const team=await Team.create({orgId,name,operationalTeamEligible:true,analyticsEnabled:true});
    const manager=await employee(orgId,team.id,name+'@example.com');
    await approve(team,manager);
    participants.push(manager);
  }
  const assignment=await ManagerAssignment.create({orgId,managerUserId:exec._id,teamId:anchor.id,invitedBy:admin._id,status:'pending'});
  const root='/api/manager-intelligence',path=root+'/admin/assignments/'+assignment.id,view=root+'/me/leadership-workload';
  const directory=await request(app).get(root+'/admin/directory').set(bearer(admin)).expect(200);
  expect(directory.body.assignments[0].leadershipDepartments).toEqual([{id:department.id,name:department.name}]);
  await request(app).post(path+'/invite').set(bearer(admin)).send({}).expect(409);
  await request(app).post(path+'/invite').set(bearer(admin)).send({reportTeamId:String(oid())}).expect(409);
  await request(app).post(path+'/invite').set(bearer(admin)).send({reportTeamId:participants[3].teamId.toString()}).expect(409);
  expect(transport).not.toHaveBeenCalled();
  await request(app).post(path+'/invite').set(bearer(admin)).send({reportTeamId:department.id}).expect(200);
  const html=transport.mock.calls[0][1].html;
  expect(html).toContain('Osakonnajuhid + Administratsioon');
  expect(html).not.toContain('Director only');
  const token=html.match(/#token=([\w-]+)/)[1];
  await request(app).post(root+'/invitations/entry').send({token}).expect(200,{needsPassword:true});
  await request(app).post(root+'/invitations/inspect').set(bearer(staff)).send({token}).expect(403);
  await request(app).post(root+'/invitations/claim').send({token,password:'password-for-test-only'}).expect(200)
    .then(r=>expect(r.body.email).toBe(exec.email));
  await request(app).post(root+'/invitations/entry').send({token}).expect(200,{needsPassword:false});
  await request(app).get(view).set(bearer(exec)).expect(403);
  await request(app).post(root+'/invitations/inspect').set(bearer(exec)).send({token}).expect(200)
    .then(r=>expect(r.body.teamName).toBe('Osakonnajuhid + Administratsioon'));
  await request(app).post(root+'/invitations/respond').set(bearer(exec)).send({token,accept:true}).expect(200);
  await request(app).post(root+'/invitations/entry').send({token}).expect(403);
  await request(app).get(root+'/me/teams').set(bearer(exec)).expect(200)
    .then(r=>expect(r.body).toMatchObject({teams:[],pilotWorkload:{executive:true,paired:true}}));
  await request(app).get(root+'/teams/'+anchor.id+'/trends').set(bearer(exec)).expect(403);
  await request(app).get(root+'/teams/'+department.id+'/trends').set(bearer(exec)).expect(403);
  const timestamp=new Date(+completedReportingWeek().periodStart+10*3600000);
  for (const [i,u] of participants.entries()){
    await WorkEvent.create({orgId,teamId:u.teamId,actorUserId:u._id,eventType:'meeting',source:'microsoft-outlook',
      timestamp,externalId:'pair-'+u.id,metadata:{durationMinutes:[60,60,480,120,120][i],attendeeCount:3}});
  }
  const live=await request(app).get(view).set(bearer(exec)).expect(200);
  expect(live.body.reports.map(r=>r.teamName)).toEqual(['Osakonnajuhid','Administratsioon']);
  expect(live.body.reports.every(r=>r.html?.includes('html'))).toBe(true);
  for (const u of participants) expect(JSON.stringify(live.body)).not.toContain(u.id);
  const current=await ManagerAssignment.findById(assignment.id);
  expect(current.weeklyEmailEnabled).toBe(false);
  await request(app).patch(path+'/permissions').set(bearer(admin)).send({weeklyEmailEnabled:true}).expect(200);
  const now=new Date();
  const result=await deliverManagerDigestsForOrg(orgId,now,{forceDryRun:true});
  expect(result.results[0]).toMatchObject({eligible:2,suppressed:0,status:'dry_run'});
  const {approvedPair,pairedReports}=await import('../services/leadershipReports.js');
  const reports=await pairedReports(current,await approvedPair(current),'et',now);
  expect(reports.map(t=>t.weekly.groups[0].metrics.find(m=>m.key==='meeting_hours').current)).toEqual([2,1]);
  const Delivery=(await import('../models/managerReportDelivery.js')).default;
  const weekKey=managerReportWeek(now);
  await Delivery.create({managerUserId:exec._id,orgId,sentAt:now,weekKey,status:'sent',digestSnapshot:{protectedMinimum:2,locale:'et',teams:reports,missingScopes:[]}});
  const user=await User.findById(exec.id).lean();
  expect((await readManagerDigest({user,weekKey})).teams).toHaveLength(2);
  await User.updateOne({_id:staff._id},{$set:{accountStatus:'inactive'}});
  await request(app).get(view).set(bearer(exec)).expect(403);
  expect(await readManagerDigest({user,weekKey})).toBeNull();
  await User.updateOne({_id:staff._id},{$set:{accountStatus:'active'}});
  await request(app).post(path+'/revoke').set(bearer(admin)).expect(200);
  await request(app).get(view).set(bearer(exec)).expect(403);
  expect(await readManagerDigest({user,weekKey})).toBeNull();
  expect(transport).toHaveBeenCalledTimes(1);
 }finally{transport.mockRestore();process.env=env}
});

test('resend preserves the current link on provider failure and retires it only on success',async()=>{
 const {Resend}=await import('resend');
 const transport=jest.spyOn(Resend.prototype,'post').mockResolvedValueOnce({error:{message:'unavailable'}})
   .mockResolvedValue({data:{id:'local-only'}});
 const env={...process.env};
 process.env.RESEND_API_KEY='local-test-only';
 try{
  const org=await Organization.create({name:'Resend test'});
  const orgId=org._id;
  const team=await Team.create({orgId,name:'Operations'});
  const hr=await employee(orgId,team.id,'hr-resend@example.com','hr_admin');
  const user=await employee(orgId,team.id,'manager-resend@example.com');
  const expiresAt=new Date(Date.now()+86400000);
  const a=await ManagerAssignment.create({orgId,managerUserId:user.id,teamId:team.id,invitedBy:hr.id,status:'invited',expiresAt});
  const token='prior-invitation-'.repeat(3);
  await ManagerInvitation.create({orgId,recipientUserId:user.id,recipientEmailHash:hashInvitedEmail(user.email),tokenHash:hashSecret(token),assignmentId:a.id,expiresAt});
  const send=()=>request(app).post('/api/manager-intelligence/admin/assignments/'+a.id+'/invite').set(bearer(hr));
  const check=()=>request(app).post('/api/manager-intelligence/invitations/entry').send({token});
  await send().expect(503);
  await check().expect(200,{needsPassword:false});
  await send().expect(200);
  await check().expect(403);
  expect(await ManagerInvitation.countDocuments({assignmentId:a.id})).toBe(1);
 }finally{transport.mockRestore();process.env=env}
});
