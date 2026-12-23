import { approvedPair, pairedReports } from './leadershipReports.js';
import { buildAssignedWeeklyReport } from './workPatternBrief28.js';
import { renderWorkPatternBrief28Email } from './workPatternBrief28Email.js';
import { reportingMinimum } from '../utils/reportingMinimum.js';
import { supplement } from './v5/report.js';
import { Resend } from 'resend';
import User from '../models/user.js';
import Team from '../models/team.js';
import ManagerAssignment from '../models/managerAssignment.js';
import ManagerReportDelivery from '../models/managerReportDelivery.js';
import Organization,{ACTIVE_ORG_FILTER} from '../models/organizationModel.js';
import { getScopedTeamMeasurements, validateTeamPermission,resolveOrgMinimum } from './managerIntelligenceService.js';

import {accountAccess,accessFields} from './organisationAccess.js';
const TEMPLATE='manager-intelligence-v1';
const id=x=>String(x?._id||x||'');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function managerLocalClock(now,timezone='UTC'){
 try{
  const items=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:timezone,
    weekday:'short',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
    .formatToParts(now).map(i=>[i.type,i.value]));
  return {weekday:items.weekday,day:items.day,month:items.month,year:items.year,hour:Number(items.hour),minute:Number(items.minute)};
 }catch{return null}
}
export function isManagerDeliveryWindow(now,timezone,rolling=false){
 const clock=managerLocalClock(now,timezone);
 return clock?.weekday==='Mon'&&clock.hour===(rolling?9:8)&&clock.minute===(rolling?0:30);
}
export function managerReportWeek(now, timezone = 'UTC'){
 const local=managerLocalClock(now,timezone);
 if(!local)return null;
 const localDate=new Date(Date.UTC(Number(local.year),Number(local.month)-1,Number(local.day)));
 localDate.setUTCDate(localDate.getUTCDate() - ((localDate.getUTCDay()+6)%7) - 7);
 return localDate.toISOString().slice(0,10);
}
export function managerDigestWeekRange(weekKey) {
 const key=String(weekKey||'');
 if(!/^\d{4}-\d{2}-\d{2}$/.test(key))return null;
 const monday=new Date(key+'T00:00:00.000Z');
 if(!Number.isFinite(+monday)||monday.toISOString().slice(0,10)!==key||monday.getUTCDay()!==1)return null;
 const sunday=new Date(+monday+6*86400000);
 return {start:key,end:sunday.toISOString().slice(0,10)};
}

export function managerDigestTeam(data, scope, locale='en') {
 const findings=(data.findings||[]).filter(f=>Number.isFinite(f.baseline)&&Number.isFinite(f.current))
   .map(({label,unit,baseline,current,question})=>({label,unit,baseline,current,question}));
 const figures=(data.trendSeries||[]).flatMap(series=>{
   const point=series.points.at(-1);
   return point?.verified && Number.isFinite(point.value)
     ? [{label:series.label,unit:series.unit,value:point.value}] : [];
 });
 if(Number.isFinite(data.teamsWeekend28)) figures.push({
    label:locale==='et'?'Teamsi nädalavahetuse sõnumid kokku nelja nädalaga':'Weekend Teams messages over four weeks',
    value:data.teamsWeekend28,unit:''
 });
 if(!figures.length && Number.isFinite(data.current)){
   figures.push({label:locale==='et'?'Koosolekuid kalendrikasutaja kohta':'Meetings per calendar participant',value:data.current,unit:''});
 }
 return {assignmentId:scope?._id,teamId:scope?.teamId,teamName:data.teamName,findings,figures};
}

export function renderManagerWeeklyDigest({reportWeek,eligible=[],missing=0,locale='en',snapshot,link='https://www.signaltrue.ai/app/manager'}){
 const teams=snapshot?.teams || eligible.map(data=>managerDigestTeam(data,null,locale));
 const missingCount=snapshot ? snapshot.missingScopes.length : missing;
 const et=(snapshot?.locale || locale)==='et';
 const t=(en,estonian)=>et?estonian:en;
 const fmt=value=>new Intl.NumberFormat(et?'et-EE':'en-GB',{maximumFractionDigits:2}).format(value);
 const period=managerDigestWeekRange(reportWeek);
 const blocks=teams.map(data=>{
   const findings=data.findings.map(f=>'<p><strong>'+esc(f.label)+'</strong>: '+esc(fmt(f.baseline))+
     ' → '+esc(fmt(f.current))+' '+esc(f.unit)+'</p><p>'+esc(f.question)+'</p>');
   const latest=data.figures.map(f=>'<li>'+esc(f.label)+': '+esc(fmt(f.value))+
     (f.unit?' '+esc(f.unit):'')+'</li>');
   return '<section><h2>'+esc(data.teamName)+'</h2>'+findings.join('')+
     (findings.length?'':'<p>'+t('There is insufficient evidence to rank a change.','Muutuse esiletõstmiseks napib võrreldavaid andmeid.')+'</p>')+
     (latest.length?'<ul>'+latest.join('')+'</ul>':'')+'</section>';
 }).join('');
 return '<!doctype html><html lang="'+(et?'et':'en')+'"><body style="max-width:580px;margin:20px auto;font-family:Arial,sans-serif;color:#17293c">'+
 '<h1>'+t('Your team this week','Sinu tiimi nädal')+'</h1><p>'+esc(reportWeek)+(period?' – '+esc(period.end):'')+'</p>'+blocks+
 (!teams.length?'<p>'+t('This week no authorized team met the evidence thresholds.','Sel nädalal ei olnud üheski kinnitatud tiimis aruandeks piisavalt andmeid.')+'</p>':'')+
 (missingCount?'<p>'+t('Some team measurements were unavailable.','Osa tiimide mõõtmistest puudub.')+'</p>':'')+
 '<p>'+t('Discuss possible explanations with the team.','Arutage võimalikke selgitusi tiimiga.')+'</p>'+
 '<a href="'+esc(link)+'">'+t('Open this report','Ava see aruanne')+'</a></body></html>';
}
function isAssignedReport(report){
 return report?.groups?.length===1 && report.groups[0].key==='team';
}
export function managerWeeklyPackage(snapshot,link) {
 if(!snapshot.teams.length || !snapshot.teams.every(t=>isAssignedReport(t.weekly)))return null;
 const parts=snapshot.teams.map(({teamName,weekly},i)=>renderWorkPatternBrief28Email(weekly,{
   teamName,teamLink:link,prefix:'team-'+i,
 }));
 const missing=snapshot.missingScopes.length ? '<p>'+(snapshot.locale==='et'?
   'Osa tiimide mõõtmistest puudub.':'Some team measurements were unavailable.')+'</p>' : '';
 return {attachments:parts.flatMap(p=>p.attachments),
   html:'<!doctype html><html lang="'+(snapshot.locale==='et'?'et':'en')+'"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0">'+
    parts.map(p=>p.fragment).join('')+missing+'</body></html>'};
}
export function projectCurrentManagerDigest({record,user,assignments,teams,pairedIds=new Set(),now=new Date()}){
 const period=managerDigestWeekRange(record?.weekKey);
 const snapshot=record?.digestSnapshot;
 if(!period||!snapshot||!['sent','delivered'].includes(record.status)||
   !record.sentAt||id(record.orgId)!==id(user?.orgId)||id(record.managerUserId)!==id(user?._id))return null;
 const byAssignment=new Map(assignments.map(assignment=>[id(assignment),assignment]));
 const byTeam=new Map(teams.map(team=>[id(team),team]));
 const valid=scope=>{
   const assignment=byAssignment.get(id(scope.assignmentId));
   // Re-acceptance after this email does not restore access to this old grant.
   return Boolean(assignment?.acceptedAt &&
     Number.isFinite(+new Date(assignment.acceptedAt)) &&
     +new Date(assignment.acceptedAt)<=+new Date(record.sentAt) &&
     (scope.reportTeamId
       ? pairedIds.has(id(assignment)) && id(assignment.teamId)===id(scope.teamId) &&
         id(assignment.reportTeamId)===id(scope.reportTeamId) && ['heads','department'].includes(scope.reportSection)
       : validateTeamPermission({user,assignment,team:byTeam.get(id(scope.teamId)),
         orgId:user.orgId,teamId:scope.teamId,now})));
 };
 const teamReports=snapshot.teams.map((scope,index)=>({...scope,index})).filter(valid).map(({teamName,findings,figures,weekly,index})=>({
   ...(isAssignedReport(weekly) && weekly.groups[0].plan && managerReportWeek(now,weekly.timezone)===record.weekKey ?
     {decisionIndex:index,decisionStatus:record.decisions?.[String(index)]?.status||'unconfirmed'}:{}),
   ...(isAssignedReport(weekly)?{weeklyHtml:renderWorkPatternBrief28Email(weekly,{teamName,embedded:false,hideLink:true}).html}:{}),
   teamName,findings:findings.map(({label,unit,baseline,current,question})=>({label,unit,baseline,current,question})),
   figures:figures.map(({label,unit,value})=>({label,unit,value})),
 }));
 const missing=snapshot.missingScopes.filter(valid).length;
 return teamReports.length||missing ? {period,locale:snapshot.locale,teams:teamReports,missing} : null;
}

export async function readManagerDigest({user,weekKey}){
 if(!managerDigestWeekRange(weekKey))return null;
 const [record,org]=await Promise.all([
   ManagerReportDelivery.findOne({orgId:user.orgId,managerUserId:user._id,weekKey,
     status:{$in:['sent','delivered']},digestSnapshot:{$exists:true}})
     .select('orgId managerUserId weekKey status sentAt digestSnapshot decisions').sort({sentAt:-1}).lean(),
   Organization.findOne({_id:user.orgId,...ACTIVE_ORG_FILTER}).select('settings.minTeamSize').lean(),
 ]);
 if(!record?.digestSnapshot||!org||!(record.digestSnapshot.protectedMinimum>=reportingMinimum(org.settings?.minTeamSize)))return null;
 const scopes=[...record.digestSnapshot.teams,...record.digestSnapshot.missingScopes];
 const [assignments,teams]=await Promise.all([
   ManagerAssignment.find({_id:{$in:scopes.map(s=>s.assignmentId)},orgId:user.orgId,
     managerUserId:user._id,status:'active',revokedAt:null,acceptedAt:{$ne:null}}).lean(),
   Team.find({_id:{$in:scopes.map(s=>s.teamId)},orgId:user.orgId})
     .select('_id orgId isActive analyticsEnabled structure').lean(),
 ]);
 const pairedIds=new Set();
 for(const assignment of assignments){
   if(assignment.reportTeamId && (!assignment.expiresAt || assignment.expiresAt>new Date()) &&
     user.accountStatus==='active' && await approvedPair(assignment))pairedIds.add(id(assignment));
 }
 return projectCurrentManagerDigest({record,user,assignments,teams,pairedIds});
}
export async function deliverManagerDigestsForOrg(orgId, now=new Date(), options={}) {
 if(process.env.MANAGER_INTELLIGENCE_EMAIL_ENABLED!=='true'&&!options.forceDryRun)
   return {enabled:false,reason:'Waiting for customer HR sign-off and email QA'};
 const [org,config]=await Promise.all([Organization.findOne({_id:orgId,...ACTIVE_ORG_FILTER}).select(accessFields+' settings.timezone settings.rollingWorkPatternBriefEnabled').lean(),resolveOrgMinimum(orgId)]);
 if(!accountAccess(org,now).canAccessFeatures)return {enabled:false,reason:'No current subscription, pilot or trial'};
 const rolling=org.settings?.rollingWorkPatternBriefEnabled===true;
 if(!options.forceDryRun&&!isManagerDeliveryWindow(now,config.timezone,rolling))return {skipped:'outside tenant-local Monday '+(rolling?'09:00':'08:30')};
 const assignments=await ManagerAssignment.find({orgId,status:'active',weeklyEmailEnabled:true,acceptedAt:{$ne:null},
   revokedAt:null,$or:[{expiresAt:null},{expiresAt:{$gt:now}}]}).lean();
 const byUser=new Map();
 for(const a of assignments){const key=id(a.managerUserId);byUser.set(key,[...(byUser.get(key)||[]),a])}
 const weekKey=managerReportWeek(now,config.timezone),results=[];
 for(const [managerUserId,scopes] of byUser) {
  const user=await User.findOne({_id:managerUserId,orgId,accountStatus:'active'}).select('_id orgId email accountStatus').lean();
  if(!user?.email)continue;
  const previous=rolling ? await ManagerReportDelivery.findOne({
   orgId,managerUserId,weekKey:managerReportWeek(new Date(+now-7*86400000),config.timezone),
   status:{$in:['sent','delivered']},
  }).select('digestSnapshot sentAt decisions').lean() : null;
  const eligible=[],acceptedIds=[],missingIds=[],missingScopes=[];
  for(const scope of scopes){
   if(scope.reportTeamId){
     const pair=rolling && await approvedPair(scope);
     if(!pair)continue;
     for(const report of await pairedReports(scope,pair,config.locale,now,previous)){
       if(report.weekly){eligible.push(report);acceptedIds.push(id(scope))}
       else {missingScopes.push(report);missingIds.push(id(scope))}
     }
     continue;
   }
   const team=await Team.findOne({_id:scope.teamId,orgId,isActive:{$ne:false}}).select('_id orgId name isActive metadata analyticsEnabled structure').lean();
   if(!validateTeamPermission({user,assignment:scope,team,orgId,teamId:scope.teamId,now}))continue;
   let prepared;
   if(rolling){
    const index=previous?.digestSnapshot?.teams.findIndex(t=>id(t.assignmentId)===id(scope._id) &&
      id(t.teamId)===id(team._id) && +previous.sentAt>=+scope.acceptedAt);
    const prior=index>=0 ? previous.digestSnapshot.teams[index].weekly : null;
    const priorStatus=index>=0 ? previous.decisions?.[String(index)]?.status : null;
    const weekly=await buildAssignedWeeklyReport({orgId,teamId:team._id,managerUserId,now,locale:config.locale,prior,priorStatus});
    if(weekly)prepared={assignmentId:scope._id,teamId:team._id,teamName:team.name,findings:[],figures:[],weekly};
   }else{
   const data=await getScopedTeamMeasurements({orgId,team,minimum:config.minimum,locale:config.locale,now});
   // The measurement service groups by UTC, but delivery is scheduled in the
   // tenant's zone. Never attach a previous UTC week's values to a newer label.
   prepared=data.eligible && data.points?.at(-1)?.date===weekKey
     ? managerDigestTeam(data,scope,config.locale) : null;
   }
   if(prepared?.weekly||prepared?.figures.length){eligible.push(prepared);acceptedIds.push(id(scope._id))}
   else {missingIds.push(id(scope._id));missingScopes.push({assignmentId:scope._id,teamId:scope.teamId})}
  }
  if(!acceptedIds.length&&!missingIds.length)continue;
  if(options.forceDryRun){results.push({managerUserId,eligible:eligible.length,suppressed:missingIds.length,status:'dry_run'});continue}
  if(!eligible.length){results.push({managerUserId,status:'no_current_measurements'});continue}
  if(!process.env.RESEND_API_KEY){results.push({managerUserId,status:'transport_not_configured'});continue}
  const snapshot={protectedMinimum:config.minimum,locale:config.locale,teams:eligible,missingScopes};
  let claim;
  try{
   claim=await ManagerReportDelivery.create({orgId,managerUserId,weekKey,templateVersion:TEMPLATE,
     claimedAt:new Date(),attemptCount:1,status:'claimed',digestSnapshot:snapshot});
  }catch(e){if(e?.code===11000){results.push({managerUserId,status:'already_claimed'});continue}throw e}
  // Revocation and opt-out are verified a second time just before network send.
  const still=await ManagerAssignment.find({orgId,_id:{$in:scopes.map(s=>s._id)},managerUserId,
    status:'active',weeklyEmailEnabled:true,acceptedAt:{$ne:null},revokedAt:null,
    $or:[{expiresAt:null},{expiresAt:{$gt:new Date()}}]}).lean();
  const [recipient,currentTeams,activeOrg] = await Promise.all([
    User.findOne({_id:managerUserId,orgId,accountStatus:'active'}).select('_id orgId email accountStatus').lean(),
    Team.find({orgId,_id:{$in:scopes.map(s=>s.teamId)}}).select('_id orgId isActive analyticsEnabled structure').lean(),
    Organization.findOne({_id:orgId,...ACTIVE_ORG_FILTER}).select(accessFields).lean(),
  ]);
  const byTeam = new Map(currentTeams.map(t=>[id(t),t]));
  const validIds = new Set(still.filter(s=>validateTeamPermission({user:recipient,assignment:s,team:byTeam.get(id(s.teamId)),orgId,teamId:s.teamId,now:new Date()})).map(s=>id(s)));
  for(const item of still){
    const original=scopes.find(s=>id(s)===id(item));
    if(item.reportTeamId && id(item.reportTeamId)===id(original?.reportTeamId) &&
       id(item.teamId)===id(original?.teamId) && +item.acceptedAt===+original.acceptedAt &&
       await approvedPair(item))validIds.add(id(item));
  }
  if(!accountAccess(activeOrg).canAccessFeatures || !recipient?.email || recipient.email!==user.email || [...acceptedIds,...missingIds].some(a=>!validIds.has(a))){
   await ManagerReportDelivery.updateOne({_id:claim._id},{$set:{status:'cancelled',lastErrorCode:'scope_changed'}});
   results.push({managerUserId,status:'scope_changed'});continue;
  }
  const link=(process.env.FRONTEND_URL||'https://www.signaltrue.ai').replace(/\/$/,'')+'/app/manager?week='+encodeURIComponent(weekKey)+'#saved-report';
  const packet=rolling?managerWeeklyPackage(snapshot,link):null;
  const digest=packet?.html||renderManagerWeeklyDigest({reportWeek:weekKey,snapshot,link});
  try{
   const html=eligible.some(t=>t.reportTeamId) ? digest : await supplement(digest,orgId,'manager',config.locale,config.timezone,eligible.map(s=>s.teamId),now);
   const resend=new Resend(process.env.RESEND_API_KEY);
   const result=await resend.emails.send({from:'SignalTrue <brief@signaltrue.ai>',to:recipient.email,
    ...(packet?{attachments:packet.attachments}:{}),
    subject:config.locale==='et'?'SignalTrue | Sinu tiimi nädal':'SignalTrue | Your team this week',html,tags:[{name:'email_type',value:'manager-weekly-digest'},{name:'org_id',value:String(orgId)}]});
   if(result.error||!result.data?.id)throw new Error('provider_unconfirmed');
   await ManagerReportDelivery.updateOne({_id:claim._id},{$set:{status:'sent',providerMessageId:result.data?.id,sentAt:new Date()}});
   results.push({managerUserId,status:'sent'});
  }catch(e){
   // Unknown provider status: do not resend blindly or risk duplicate disclosure.
   await ManagerReportDelivery.updateOne({_id:claim._id},{$set:{status:'unknown',lastErrorCode:'provider_result_uncertain'}});
   results.push({managerUserId,status:'unknown'});
  }
 }
 return {weekKey,results};
}
// Monday 08:30 local can only occur between Sunday 18:30 UTC (UTC+14)
// and Monday 20:30 UTC (UTC-12). Keep a conservative half-hour margin.
export function couldBeManagerDeliveryWindow(now=new Date()) {
 const day=now.getUTCDay(), hour=now.getUTCHours();
 return (day===0&&hour>=18)||(day===1&&hour<21);
}
export async function runScheduledManagerDigests(now=new Date()) {
 if(process.env.MANAGER_INTELLIGENCE_EMAIL_ENABLED!=='true')return {enabled:false};
 if(!couldBeManagerDeliveryWindow(now)&&!couldBeManagerDeliveryWindow(new Date(+now-1800000)))return {results:[]};
 const orgs=await Organization.find(ACTIVE_ORG_FILTER).select(accessFields+' settings.timezone settings.rollingWorkPatternBriefEnabled').lean();
 const results=[];
 for(const org of orgs){
  if(isManagerDeliveryWindow(now,org.settings?.timezone||'UTC',org.settings?.rollingWorkPatternBriefEnabled))
   results.push({orgId:id(org._id),result:await deliverManagerDigestsForOrg(org._id,now)});
 }
 return {results};
}
