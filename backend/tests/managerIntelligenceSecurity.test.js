import {describe,test,expect} from '@jest/globals';
import {validateTeamPermission,hashSecret,secureToken,validateActionBody,evaluateActionOutcome} from '../services/managerIntelligenceService.js';
import {couldBeManagerDeliveryWindow,isManagerDeliveryWindow,managerLocalClock,managerReportWeek,renderManagerWeeklyDigest} from '../services/managerWeeklyDeliveryService.js';
const now=new Date('2026-10-26T10:30:00Z');
const org='507f191e810c19729de86001',otherOrg='507f191e810c19729de86002';
const person='507f191e810c19729de86003',teamId='507f191e810c19729de86004';
const valid={
 user:{_id:person,orgId:org,accountStatus:'active'},
 team:{_id:teamId,orgId:org,isActive:true,analyticsEnabled:true},
 assignment:{orgId:org,managerUserId:person,teamId,status:'active',acceptedAt:new Date('2026-10-20')},
 orgId:org,teamId,now,
};
describe('manager assignment authorization invariant',()=>{
 test('allows only explicitly active verified in-tenant team permission',()=>expect(validateTeamPermission(valid)).toBe(true));
 test('denies unrelated tenant, team, and user',()=>{
  expect(validateTeamPermission({...valid,orgId:otherOrg})).toBe(false);
  expect(validateTeamPermission({...valid,teamId:'507f191e810c19729de86005'})).toBe(false);
  expect(validateTeamPermission({...valid,user:{...valid.user,_id:'507f191e810c19729de86006'}})).toBe(false);
 });
 test('denies invited, revoked, expired, inactive and non-accepted',()=>{
  expect(validateTeamPermission({...valid,assignment:{...valid.assignment,status:'invited'}})).toBe(false);
  expect(validateTeamPermission({...valid,assignment:{...valid.assignment,revokedAt:new Date()}})).toBe(false);
  expect(validateTeamPermission({...valid,assignment:{...valid.assignment,expiresAt:new Date('2026-10-25')}})).toBe(false);
  expect(validateTeamPermission({...valid,assignment:{...valid.assignment,acceptedAt:null}})).toBe(false);
  expect(validateTeamPermission({...valid,user:{...valid.user,accountStatus:'inactive'}})).toBe(false);
  expect(validateTeamPermission({...valid,team:{...valid.team,analyticsEnabled:false}})).toBe(false);
 });
 test('HR-verified structure immediately removes access from a former manager',()=>{
  const hrStructure = {source:'hr',verifiedAt:new Date('2026-10-25'),managerUserId:person};
  expect(validateTeamPermission({...valid,team:{...valid.team,structure:hrStructure}})).toBe(true);
  expect(validateTeamPermission({...valid,team:{...valid.team,structure:{...hrStructure,managerUserId:'507f191e810c19729de86099'}}})).toBe(false);
  expect(validateTeamPermission({...valid,team:{...valid.team,structure:{...hrStructure,verifiedAt:null}}})).toBe(false);
 });
  test('one-time secret is generated with enough entropy and stored as a digest',()=>{
  const a=secureToken(),b=secureToken();
  expect(a).not.toBe(b);
  expect(a.length).toBeGreaterThan(40);
  expect(hashSecret(a)).toMatch(/^[a-f0-9]{64}$/);
  expect(hashSecret(a)).not.toContain(a);
 });
 test('rejects invalid and excessively long action input',()=>{
  expect(validateActionBody({title:'Change status meeting',direction:'decrease',hypothesis:'Try asynchronous update'})).toMatchObject({metric:'meetingsPerRepresentedPerson'});
  expect(validateActionBody({title:'',direction:'decrease'})).toBeNull();
  expect(validateActionBody({title:'x',direction:'increase',hypothesis:'x'.repeat(1100)})).toBeNull();
  expect(validateActionBody({title:'x',direction:'watch'})).toBeNull();
 });
});
describe('manager digest confidentiality and scheduling',()=>{
 test('honors local Monday window including Europe/Tallinn timezone',()=>{
  expect(managerLocalClock(now,'Europe/Tallinn')).toMatchObject({weekday:'Mon',hour:12,minute:30});
  expect(isManagerDeliveryWindow(now,'UTC')).toBe(false);
  expect(isManagerDeliveryWindow(new Date('2026-10-26T06:30:00Z'),'Europe/Tallinn')).toBe(true);
  expect(managerReportWeek(now)).toBe('2026-10-19');
 });
 test('skips database polling only outside the global Monday delivery window',()=>{
  const cases=[['2026-10-25T18:30:00Z','Pacific/Kiritimati'],['2026-10-26T20:30:00Z','Etc/GMT+12'],['2026-10-26T06:30:00Z','Europe/Tallinn'],['2026-10-26T02:45:00Z','Asia/Kathmandu'],['2026-10-25T21:30:00Z','Australia/Sydney']];
  for(const [instant,zone] of cases){
   const time=new Date(instant);
   expect(isManagerDeliveryWindow(time,zone)).toBe(true);
   expect(couldBeManagerDeliveryWindow(time)).toBe(true);
  }
  for(const instant of ['2026-10-25T17:59:00Z','2026-10-26T21:00:00Z','2026-10-27T08:30:00Z']){
   expect(couldBeManagerDeliveryWindow(new Date(instant))).toBe(false);
  }
 });
 test('email with no eligible group sends no team name or metrics',()=>{
  const html=renderManagerWeeklyDigest({reportWeek:'2026-10-19',eligible:[],missing:1});
  expect(html).toContain('no authorized team met');
  expect(html).not.toContain('Private small team');
  expect(html).not.toContain('Meeting instances per mapped team contributor');
 });
 test('email is HTML-only aggregate and link needs authentication',()=>{
  const html=renderManagerWeeklyDigest({reportWeek:'2026-10-19',
   eligible:[{teamName:'Operations',current:1.2,baseline:1.5,changePct:-20,points:[{date:'2026-10-12',value:1.5},{date:'2026-10-19',value:1.2}]}]});
  expect(html).toContain('Operations');
  expect(html).toContain('1.2');
  expect(html).toContain('/app/manager');
  expect(html).not.toContain('mailto:');
 });
});

describe('manager action metric integrity',()=>{
 test('accepts a measured focus metric and rejects arbitrary metrics',()=>{
  expect(validateActionBody({title:'Protect focus',direction:'increase',metric:'focus_time'}).metric).toBe('focus_time');
  expect(validateActionBody({title:'Score people',direction:'increase',metric:'productivity'})).toBeNull();
 });
 test('reviews the chosen metric rather than meeting frequency',()=>{
  const action={metric:'focus_time',baseline:4,baselineKey:'same',baselineWeek:'2026-10-05',startDate:new Date('2026-10-12'),due14:new Date('2026-10-26'),due28:new Date('2026-11-09'),direction:'increase'};
  const data={eligible:true,points:[{date:'2026-10-19',value:1}],trendSeries:[{key:'focus_time',points:[{date:'2026-10-05',value:4,verified:true,comparisonKey:'same'},{date:'2026-10-19',comparisonKey:'same',sampledOn:'2026-10-25',value:5,verified:true}]}]};
  expect(evaluateActionOutcome(action,data,new Date('2026-10-26'))).toMatchObject({day:14,value:5,status:'improved'});
  expect(evaluateActionOutcome(action,{...data,trendSeries:[]},new Date('2026-10-26'))).toBeNull();
 });
});
