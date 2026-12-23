import { recordDueManagerReviews } from '../services/managerActionReviewService.js';
import express from 'express';
import mongoose from 'mongoose';
import { Resend } from 'resend';
import PDFDocument from 'pdfkit';
import ManagerReportDelivery from '../models/managerReportDelivery.js';
import ManagerTeamContext from '../models/managerTeamContext.js';
import { authenticateToken } from '../middleware/auth.js';
import User from '../models/user.js';
import Team from '../models/team.js';
import ManagerAssignment from '../models/managerAssignment.js';
import ManagerInvitation from '../models/managerInvitation.js';
import ManagerWorkAction from '../models/managerWorkAction.js';
import { managerDigestWeekRange, readManagerDigest } from '../services/managerWeeklyDeliveryService.js';
import { managerInvitationEmail } from '../services/managerInvitationEmail.js';
import { loadPilotWorkload, pilotWorkloadConfig } from '../services/pilotWorkloadService.js';
import { assertScopedManager, createScopedAction, getScopedTeamMeasurements, hashSecret, loadManagerRoster,
  managerAudit, normalizeEmail, hashInvitedEmail,
  resolveOrgMinimum, secureToken, MANAGER_TERMS_VERSION } from '../services/managerIntelligenceService.js';

const router = express.Router();

// A directory-synced employee can claim an account only with a high-entropy,
// single-use token delivered to the HR-approved company mailbox. Claiming the
// account does not grant any manager access until the user signs in and accepts.
router.post('/invitations/claim', async (req, res) => {
  const token = String(req.body?.token || '');
  const password = String(req.body?.password || '');
  if (token.length < 32 || password.length < 12 || password.length > 128) {
    return noStore(res).status(400).json({ message: 'A valid invitation and password of at least 12 characters are required' });
  }
  try {
    const invitation = await ManagerInvitation.findOne({
      tokenHash: hashSecret(token), usedAt: null, declinedAt: null,
      expiresAt: { $gt: new Date() },
    }).lean();
    if (!invitation) return noStore(res).status(403).json({ message: 'Invitation unavailable or expired' });
    const assignment = await ManagerAssignment.findOne({
      _id: invitation.assignmentId, orgId: invitation.orgId,
      managerUserId: invitation.recipientUserId, status: 'invited', revokedAt: null,
      expiresAt: { $gt: new Date() },
    }).lean();
    if (!assignment) return noStore(res).status(403).json({ message: 'Invitation is no longer authorised' });
    const user = await User.findOne({
      _id: invitation.recipientUserId, orgId: invitation.orgId, accountStatus: 'pending',
    });
    if (!user) return noStore(res).status(409).json({ message: 'Account already active or unavailable. Sign in using the invited account.' });
    if (invitation.recipientEmailHash !== hashInvitedEmail(user.email)) {
      return noStore(res).status(403).json({ message: 'Invitation identity mismatch' });
    }
    user.password = password;
    user.accountStatus = 'active';
    await user.save();
    await managerAudit({ orgId: user.orgId, actorUserId: user._id,
      managerUserId: user._id, teamId: assignment.teamId,
      assignmentId: assignment._id, action: 'manager_account_claimed' });
    return noStore(res).json({ status: 'account_claimed', message: 'Account ready. Sign in with your company email and accept the invitation.' });
  } catch (error) {
    console.error('[ManagerInvitation] Claim failed:', error.message);
    return noStore(res).status(500).json({ message: 'Account setup could not be completed' });
  }
});
router.use(authenticateToken);
const ADMIN_ROLES = new Set(['master_admin','admin','hr_admin','org_admin']);
const id = x => String(x?._id || x || '');
const validId = x => mongoose.isValidObjectId(x);

function noStore(res) { res.set('Cache-Control','no-store, private'); res.set('Pragma','no-cache'); return res; }
async function loadOrgUser(req) {
  if (!validId(req.user?.userId)) return null;
  const user=await User.findById(req.user.userId).select('_id email role orgId accountStatus').lean();
  return user?.accountStatus==='active' && user.orgId ? user : null;
}
async function requireAdmin(req,res,next) {
  try {
    const user=await loadOrgUser(req);
    if(!user||!ADMIN_ROLES.has(user.role)) return noStore(res).status(403).json({message:'HR administrator access required'});
    req.managerAdmin=user; next();
  } catch(e){next(e)}
}
async function sendInvite(email, teamName, token, locale, orgId, inviteId) {
  if(!process.env.RESEND_API_KEY) throw new Error('Invitation email transport is not configured');
  const url=(process.env.FRONTEND_URL || 'https://www.signaltrue.ai').replace(/\/$/,'') +
    '/app/manager/invite#token='+encodeURIComponent(token)+'&lang='+locale;
  const message=managerInvitationEmail(teamName,url,locale);
  const resend=new Resend(process.env.RESEND_API_KEY);
  const response=await resend.emails.send({
    from:'SignalTrue <brief@signaltrue.ai>',to:email,subject:message.subject, html:message.html,
    tags:[{name:'email_type',value:'manager-invitation'},
      {name:'org_id',value:String(orgId)},{name:'invitation_id',value:String(inviteId)}]
  });
  if(response.error||!response.data?.id) throw new Error('Invitation email provider did not acknowledge the request');
  return response.data?.id;
}
router.get('/admin/directory',requireAdmin,async(req,res)=>{
  const orgId=req.managerAdmin.orgId;
  const [users,teams,assignments,policy] = await Promise.all([
    User.find({orgId,accountStatus:{$in:['active','pending']},email:{$exists:true,$ne:''}})
      .select('_id name email role accountStatus teamId').sort({name:1}).limit(250).lean(),
    Team.find({orgId,isActive:{$ne:false}}).select('_id name analyticsEnabled').sort({name:1}).lean(),
    ManagerAssignment.find({orgId}).select('managerUserId teamId status weeklyEmailEnabled exportEnabled activatedAt invitedAt revokedAt').lean(),
    resolveOrgMinimum(orgId),
  ]);
  noStore(res).json({users:users.map(u=>({id:id(u._id),name:u.name,email:u.email,role:u.role,accountStatus:u.accountStatus,teamId:id(u.teamId)})),
    teams:teams.map(t=>({id:id(t._id),name:t.name,analyticsEnabled:t.analyticsEnabled!==false})),
    assignments:assignments.map(a=>({id:id(a._id),managerUserId:id(a.managerUserId),teamId:id(a.teamId),
      status:a.status,weeklyEmailEnabled:a.weeklyEmailEnabled,exportEnabled:a.exportEnabled,activatedAt:a.activatedAt,invitedAt:a.invitedAt,revokedAt:a.revokedAt})),
    ...policy});
});
router.post('/admin/assignments',requireAdmin,async(req,res)=>{
  const managerUserId=String(req.body?.managerUserId||'');
  const teamId=String(req.body?.teamId||'');
  if(!validId(managerUserId)||!validId(teamId))return noStore(res).status(400).json({message:'Choose an existing employee and team'});
  const orgId=req.managerAdmin.orgId;
  const [user,team]=await Promise.all([
    User.findOne({_id:managerUserId,orgId,accountStatus:{$in:['active','pending']}}).select('_id email').lean(),
    Team.findOne({_id:teamId,orgId,isActive:{$ne:false},analyticsEnabled:{$ne:false}}).select('_id name structure').lean()
  ]);
  if(!user?.email||!team)return noStore(res).status(400).json({message:'Inactive or cross-organization employee/team'});
  if (team.structure?.source === 'hr' &&
    (!team.structure.verifiedAt || id(team.structure.managerUserId) !== id(managerUserId)))
    return noStore(res).status(409).json({message:'Manager is not approved for this team in the HR roster'});
  let assignment=await ManagerAssignment.findOne({orgId,managerUserId,teamId});
  if(assignment && !['revoked','declined','expired'].includes(assignment.status))
    return noStore(res).status(409).json({message:'Assignment already exists; use Resend or Revoke'});
  if(assignment) {
    assignment.status='pending'; assignment.revokedAt=null;assignment.acceptedAt=null;
    assignment.activatedAt=null;assignment.expiresAt=null;assignment.invitedBy=req.managerAdmin._id;
    assignment.weeklyEmailEnabled=req.body?.weeklyEmailEnabled!==false;
    await assignment.save();
  } else {
    assignment=await ManagerAssignment.create({orgId,managerUserId,teamId,invitedBy:req.managerAdmin._id,
      weeklyEmailEnabled:req.body?.weeklyEmailEnabled!==false});
  }
  await managerAudit({orgId,actorUserId:req.managerAdmin._id,managerUserId,teamId,assignmentId:assignment._id,action:'manager_approved_pending'});
  noStore(res).status(201).json({id:id(assignment._id),status:'pending'});
});
router.post('/admin/assignments/:assignmentId/invite',requireAdmin,async(req,res)=>{
  const orgId=req.managerAdmin.orgId;
  const assignment=await ManagerAssignment.findOne({_id:req.params.assignmentId,orgId,
    status:{$in:['pending','invited']},revokedAt:null});
  if(!assignment)return noStore(res).status(404).json({message:'No pending authorization'});
  if(assignment.lastInviteSentAt && Date.now()-new Date(assignment.lastInviteSentAt)<60000)
    return noStore(res).status(429).json({message:'Please allow at least one minute between invitations'});
  const [user,team]=await Promise.all([
    User.findOne({_id:assignment.managerUserId,orgId,accountStatus:{$in:['active','pending']}}).select('_id email').lean(),
    Team.findOne({_id:assignment.teamId,orgId,isActive:{$ne:false},analyticsEnabled:{$ne:false}}).select('name structure').lean(),
  ]);
  if(!user?.email||!team)return noStore(res).status(409).json({message:'Recipient is no longer employed or team is inactive'});
  if (team.structure?.source === 'hr' &&
      (!team.structure.verifiedAt || id(team.structure.managerUserId) !== id(assignment.managerUserId)))
    return noStore(res).status(409).json({message:'HR-approved manager identity changed. Reconcile the assignment first.'});
  const policy=await resolveOrgMinimum(orgId);
  const token=secureToken(), tokenHash=hashSecret(token), expires=new Date(Date.now()+7*86400000);
  // Invalidate previous links when a new invitation is issued.
  await ManagerInvitation.deleteMany({assignmentId:assignment._id,usedAt:null});
  const invite=await ManagerInvitation.create({orgId,assignmentId:assignment._id,
    recipientUserId:user._id,recipientEmailHash:hashInvitedEmail(user.email),
    tokenHash,expiresAt:expires});
  let providerMessageId;
  try {
    providerMessageId=await sendInvite(user.email,team.name,token,policy.locale,orgId,invite._id);
  } catch(e) {
    await ManagerInvitation.deleteOne({_id:invite._id});
    return noStore(res).status(503).json({message:'Invitation could not be sent. Verify mail transport.'});
  }
  await ManagerInvitation.updateOne({_id:invite._id,orgId},{$set:{providerMessageId,providerAcceptedAt:new Date()}});
  assignment.status='invited';assignment.invitedAt=new Date();assignment.lastInviteSentAt=new Date();assignment.expiresAt=expires;
  await assignment.save();
  await managerAudit({orgId,actorUserId:req.managerAdmin._id,managerUserId:user._id,
    teamId:assignment.teamId,assignmentId:assignment._id,action:'manager_invitation_sent'});
  noStore(res).json({status:'invited',expiresAt:expires});
});
router.post('/admin/assignments/:assignmentId/revoke',requireAdmin,async(req,res)=>{
  const orgId=req.managerAdmin.orgId;
  const assignment=await ManagerAssignment.findOneAndUpdate({_id:req.params.assignmentId,orgId,status:{$ne:'revoked'}},
    {$set:{status:'revoked',revokedAt:new Date(),weeklyEmailEnabled:false}},{new:true});
  if(!assignment)return noStore(res).status(404).json({message:'Assignment not found'});
  await ManagerInvitation.deleteMany({assignmentId:assignment._id,usedAt:null});
  await managerAudit({orgId,actorUserId:req.managerAdmin._id,managerUserId:assignment.managerUserId,
    teamId:assignment.teamId,assignmentId:assignment._id,action:'manager_access_revoked'});
  noStore(res).json({status:'revoked'});
});
router.post('/invitations/inspect',async(req,res)=>{
  const user=await loadOrgUser(req),token=String(req.body?.token||'');
  if(!user||token.length<32)return noStore(res).status(403).json({message:'Sign in using the invited company account'});
  const invitation=await ManagerInvitation.findOne({tokenHash:hashSecret(token),recipientUserId:user._id,
    usedAt:null,declinedAt:null,expiresAt:{$gt:new Date()}}).lean();
  if(!invitation||String(invitation.orgId)!==id(user.orgId)||
    invitation.recipientEmailHash!==hashInvitedEmail(user.email))
    return noStore(res).status(403).json({message:'Invitation unavailable or identity mismatch'});
  const assignment=await ManagerAssignment.findOne({_id:invitation.assignmentId,orgId:user.orgId,
    managerUserId:user._id,status:'invited',revokedAt:null}).lean();
  if(!assignment)return noStore(res).status(403).json({message:'Invitation no longer authorized'});
  const team=await Team.findOne({_id:assignment.teamId,orgId:user.orgId,isActive:{$ne:false}}).select('name').lean();
  if(!team)return noStore(res).status(403).json({message:'Team no longer active'});
  const {locale}=await resolveOrgMinimum(user.orgId);
  noStore(res).json({teamName:team.name,expiresAt:invitation.expiresAt,locale,
    termsVersion:MANAGER_TERMS_VERSION,purpose:locale==='et' ? 'Tiimi töökorraldust kirjeldavad koondnäitajad' : 'Aggregate team work patterns',
    restrictions:locale==='et' ? 'Ligipääs kehtib ainult määratud tiimile. Üksikisiku sisu ei kuvata. Kehtivad andmekatvuse nõuded' : 'Access is limited to your assigned team. Source coverage and privacy thresholds apply'});
});
router.post('/invitations/respond',async(req,res)=>{
  const user=await loadOrgUser(req),token=String(req.body?.token||''),accept=req.body?.accept===true;
  if(!user||token.length<32)return noStore(res).status(403).json({message:'Invited verified account required'});
  const filter={tokenHash:hashSecret(token),recipientUserId:user._id,recipientEmailHash:hashInvitedEmail(user.email),
    orgId:user.orgId,usedAt:null,declinedAt:null,expiresAt:{$gt:new Date()}};
  const invitation=await ManagerInvitation.findOne(filter);
  if(!invitation)return noStore(res).status(403).json({message:'Invitation unavailable'});
  const assignment=await ManagerAssignment.findOne({_id:invitation.assignmentId,orgId:user.orgId,
    managerUserId:user._id,status:'invited',revokedAt:null,expiresAt:{$gt:new Date()}});
  const team=assignment?await Team.findOne({_id:assignment.teamId,orgId:user.orgId,isActive:{$ne:false}}):null;
  if(!assignment||!team)return noStore(res).status(403).json({message:'Authorization no longer active'});
  if (team.structure?.source === 'hr' &&
      (!team.structure.verifiedAt || id(team.structure.managerUserId) !== id(assignment.managerUserId)))
    return noStore(res).status(403).json({message:'HR-approved team manager changed'});
  const marked=await ManagerInvitation.findOneAndUpdate(filter,{$set:accept?{usedAt:new Date()}:{declinedAt:new Date()}});
  if(!marked)return noStore(res).status(409).json({message:'Invitation already used'});
  const when=new Date();
  const status=accept?'active':'declined';
  const updated=await ManagerAssignment.findOneAndUpdate({_id:assignment._id,status:'invited',revokedAt:null,expiresAt:{$gt:when}},
    {$set:{status,...(accept?{acceptedAt:when,activatedAt:when,expiresAt:null,acceptedTermsVersion:MANAGER_TERMS_VERSION}:{weeklyEmailEnabled:false})}},
    {new:true});
  if(!updated)return noStore(res).status(409).json({message:'Authorization changed; contact HR'});
  await managerAudit({orgId:user.orgId,actorUserId:user._id,managerUserId:user._id,
    teamId:assignment.teamId,assignmentId:assignment._id,action:accept?'manager_accepted':'manager_declined'});
  noStore(res).json({status,teamId:accept?id(assignment.teamId):undefined});
});
router.get('/me/teams',async(req,res)=>{
  const user=await loadOrgUser(req);
  if (!user) return noStore(res).json({teams:[]});
  const [teams,config,pilot]=await Promise.all([
    loadManagerRoster(req),resolveOrgMinimum(user.orgId),pilotWorkloadConfig(user.orgId),
  ]);
  noStore(res).json({teams,locale:config.locale,
    ...(pilot && !req.user.impersonatedBy ? {pilotWorkload:{teams: true, executive:pilot.executiveUserId===id(user._id)}} : {})});
});
router.patch('/me/preferences',async(req,res)=>{
  const user=await loadOrgUser(req);
  const on=req.body?.weeklyEmailEnabled;
  const teamId=String(req.body?.teamId||'');
  if(!user||typeof on!=='boolean'||!validId(teamId))
    return noStore(res).status(400).json({message:'Valid team and email preference required'});
  const changed=await ManagerAssignment.findOneAndUpdate({
    orgId:user.orgId,managerUserId:user._id,teamId,
    status:'active',revokedAt:null,acceptedAt:{$ne:null},
  },{$set:{weeklyEmailEnabled:on,preferenceUpdatedAt:new Date()}},{new:true});
  if(!changed)return noStore(res).status(403).json({message:'No active manager assignment for this team'});
  await managerAudit({orgId:user.orgId,actorUserId:user._id,managerUserId:user._id,
    teamId,assignmentId:changed._id,action:'manager_email_preference_changed'});
  noStore(res).json({teamId,weeklyEmailEnabled:changed.weeklyEmailEnabled});
});
async function scopedManagerData(scope, forReview = false) {
  const { minimum, locale } = await resolveOrgMinimum(scope.user.orgId);
  return getScopedTeamMeasurements({
    orgId:scope.user.orgId, team:scope.team, minimum, locale, forReview,
  });
}
router.get('/admin/teams/:teamId/trends', requireAdmin, async(req,res) => {
  if (req.managerAdmin.role !== 'hr_admin')
    return noStore(res).status(403).json({message:'Customer HR review required'});
  const team=await Team.findOne({ _id:req.params.teamId, orgId:req.managerAdmin.orgId,
    isActive:{ $ne:false } }).select('name orgId metadata isActive analyticsEnabled structure').lean();
  if (!team) return noStore(res).status(404).json({message:'Team not found'});
  const { minimum, locale } = await resolveOrgMinimum(req.managerAdmin.orgId);
  const data=await getScopedTeamMeasurements({orgId:req.managerAdmin.orgId,
    team, minimum, locale});
  return noStore(res).json(data);
});
router.get('/me/leadership-workload', async (req, res) => {
  noStore(res);
  if (req.user.impersonatedBy) return res.status(403).json({ message: 'Not authorized' });
  const user = await loadOrgUser(req);
  if (!user || id(req.user.orgId) !== id(user.orgId))
    return res.status(403).json({ message: 'Not authorized' });
  const config = await pilotWorkloadConfig(user.orgId);
  if (!config || config.executiveUserId !== id(user._id))
    return res.status(403).json({ message: 'Not authorized' });
  return res.json(await loadPilotWorkload({ orgId: user.orgId, config, viewerId: user._id }));
});
router.get('/teams/:teamId/workload', async (req, res) => {
  noStore(res);
  if (req.user.impersonatedBy) return res.status(403).json({ message: 'Not authorized' });
  const scope = await assertScopedManager(req, req.params.teamId);
  if (!scope || id(req.user.orgId) !== id(scope.user.orgId))
    return res.status(403).json({ message: 'Not authorized for this team' });
  const config = await pilotWorkloadConfig(scope.user.orgId);
  if (!config || scope.team.structure?.source !== 'hr' || !scope.team.structure?.verifiedAt)
    return res.status(403).json({ message: 'Not authorized for this workload view' });
  return res.json(await loadPilotWorkload({ orgId: scope.user.orgId, config, scope, viewerId: scope.user._id }));
});
router.get('/teams/:teamId/trends',async(req,res)=>{
  const scope=await assertScopedManager(req,req.params.teamId);
  if(!scope)return noStore(res).status(403).json({message:'Not authorized for this team'});
  const data=await scopedManagerData(scope);
  noStore(res).json(data);
});
router.post('/teams/:teamId/actions',async(req,res)=>{
  const scope=await assertScopedManager(req,req.params.teamId);
  if(!scope)return noStore(res).status(403).json({message:'Not authorized for this team'});
  const data=await scopedManagerData(scope, true);
  const action=await createScopedAction({user:scope.user,team:scope.team,data,body:req.body});
  if(!action)return noStore(res).status(400).json({message:'Action requires eligible evidence, title and valid expected direction'});
  noStore(res).status(201).json(action);
});
router.post('/teams/:teamId/actions/:actionId/review',async(req,res)=>{
  const scope=await assertScopedManager(req,req.params.teamId);
  if(!scope)return noStore(res).status(403).json({message:'Not authorized for this team'});
  if (!validId(req.params.actionId)) return noStore(res).status(400).json({message:'Invalid action'});
  const action=await ManagerWorkAction.findOne({_id:req.params.actionId,orgId:scope.user.orgId,teamId:scope.team._id,status:'active'}).lean();
  if(!action)return noStore(res).status(404).json({message:'Action not found'});
  const data=await scopedManagerData(scope, true);
  const outcome=await recordDueManagerReviews(action,data);
  if(!outcome)return noStore(res).status(409).json({message:'No review due for this action'});
  await managerAudit({orgId:scope.user.orgId,actorUserId:scope.user._id,managerUserId:scope.user._id,
    teamId:scope.team._id,action:'manager_followup_review'});
  noStore(res).json({day:outcome.day,baseline:action.baseline,current:outcome.value,status:outcome.status,
    note:'Observed before/after association with unchanged metric definition, not proof of causal improvement'});
});

router.patch('/admin/assignments/:assignmentId/permissions',requireAdmin,async(req,res)=>{
  const allowed={};
  if(typeof req.body?.exportEnabled==='boolean')allowed.exportEnabled=req.body.exportEnabled;
  if(typeof req.body?.weeklyEmailEnabled==='boolean')allowed.weeklyEmailEnabled=req.body.weeklyEmailEnabled;
  if(!Object.keys(allowed).length)return noStore(res).status(400).json({message:'Choose a permission to update'});
  const assignment=await ManagerAssignment.findOneAndUpdate({_id:req.params.assignmentId,orgId:req.managerAdmin.orgId,
    status:{$ne:'revoked'}},{$set:allowed},{new:true});
  if(!assignment)return noStore(res).status(404).json({message:'No active assignment'});
  await managerAudit({orgId:req.managerAdmin.orgId,actorUserId:req.managerAdmin._id,managerUserId:assignment.managerUserId,
    teamId:assignment.teamId,assignmentId:assignment._id,action:'manager_permission_changed'});
  noStore(res).json({exportEnabled:assignment.exportEnabled,weeklyEmailEnabled:assignment.weeklyEmailEnabled});
});
router.post('/me/digests/:week/decision',async(req,res,next)=>{
  noStore(res);
  const {status,index}=req.body||{};
  const weekKey=req.params.week;
  if(req.user.impersonatedBy)return res.sendStatus(403);
  if(!managerDigestWeekRange(weekKey)||!['started','skipped'].includes(status)||!Number.isSafeInteger(index)||index<0)
    return res.sendStatus(400);
  try{
    const user=await loadOrgUser(req);
    if(!user||id(req.user.orgId)!==id(user.orgId))return res.sendStatus(403);
    const report=await readManagerDigest({user,weekKey});
    if(!report?.teams.some(t=>t.decisionIndex===index))return res.sendStatus(404);
    const updated=await ManagerReportDelivery.updateOne({orgId:user.orgId,managerUserId:user._id,weekKey,
      templateVersion:'manager-intelligence-v1',status:{$in:['sent','delivered']},
      ['digestSnapshot.teams.'+index+'.weekly.groups.0.plan.key']:{$exists:true}},
      {$set:{['decisions.'+index]:{status,recordedAt:new Date()}}},{runValidators:true});
    if(!updated.matchedCount)return res.sendStatus(404);
    return res.json({status,index});
  }catch(error){return next(error);}
});
router.get('/me/digests/:week', async(req,res,next)=>{
  noStore(res);
  if(!managerDigestWeekRange(req.params.week))
    return res.status(400).json({message:'Invalid report week'});
  if(req.user.impersonatedBy)return res.status(403).json({message:'Not authorized'});
  try {
    const user=await loadOrgUser(req);
    if(!user||id(req.user.orgId)!==id(user.orgId))
      return res.status(403).json({message:'Not authorized'});
    const report=await readManagerDigest({user,weekKey:req.params.week});
    return report ? res.json(report) : res.status(404).json({message:'Saved report unavailable'});
  } catch(error) { return next(error); }
});
router.get('/me/deliveries',async(req,res)=>{
  const user=await loadOrgUser(req);
  if(!user)return noStore(res).status(403).json({message:'Account inactive'});
  const records=await ManagerReportDelivery.find({orgId:user.orgId,managerUserId:user._id})
    .select('weekKey status sentAt createdAt').sort({createdAt:-1}).limit(26).lean();
  noStore(res).json({deliveries:records.map(d=>({weekKey:d.weekKey,status:d.status,sentAt:d.sentAt}))});
});
router.post('/teams/:teamId/context',async(req,res)=>{
  const scope=await assertScopedManager(req,req.params.teamId);
  if(!scope)return noStore(res).status(403).json({message:'Not authorized'});
  const validTags=['launch','planning','offsite','holiday','deadline','reorganization','other'];
  const tag=String(req.body?.tag||'');
  const note=String(req.body?.note||'').trim();
  const requested=new Date(req.body?.weekStart);
  if(!validTags.includes(tag)||note.length>500||!Number.isFinite(requested.getTime())||
    requested>new Date()||requested<new Date(Date.now()-190*86400000))
    return noStore(res).status(400).json({message:'Valid recent week, context type and short note required'});
  requested.setUTCHours(0,0,0,0);
  requested.setUTCDate(requested.getUTCDate()-((requested.getUTCDay()+6)%7));
  const context=await ManagerTeamContext.create({orgId:scope.user.orgId,teamId:scope.team._id,
    createdBy:scope.user._id,weekStart:requested,tag,note});
  await managerAudit({orgId:scope.user.orgId,actorUserId:scope.user._id,managerUserId:scope.user._id,
    teamId:scope.team._id,action:'manager_context_added'});
  noStore(res).status(201).json({id:id(context._id),tag,weekStart:requested});
});
router.get('/teams/:teamId/report.pdf',async(req,res)=>{
  const scope=await assertScopedManager(req,req.params.teamId);
  if(!scope||scope.assignment.exportEnabled!==true)
    return noStore(res).status(403).json({message:'Export not authorized by HR'});
  const data=await scopedManagerData(scope);
  if(!data.eligible)return noStore(res).status(409).json({message:'No privacy-eligible measurement available for export'});
  const et=data.locale==='et';
  const heading=et?'Tiimi töömustrite aruanne':'Team work-pattern report';
  const fmt=n=>new Intl.NumberFormat(et?'et-EE':'en-GB',{maximumFractionDigits:2}).format(n);
  noStore(res).type('application/pdf').set('Content-Disposition','attachment; filename="signaltrue-private-team-report.pdf"');
  const pdf=new PDFDocument({size:'A4',margin:48,info:{Title:heading,Author:'SignalTrue'}});
  pdf.pipe(res);
  pdf.fontSize(20).text(heading).moveDown().fontSize(14).text(data.teamName);
  for(const f of data.findings){
    pdf.moveDown().fontSize(12).text(f.label).fontSize(10).text(
      (et?'Varasem mediaan: ':'Earlier median: ')+fmt(f.baseline)+' '+f.unit+' | '+f.sampledOn+': '+fmt(f.current)+' '+f.unit
    ).text(f.question);
  }
  for(const series of data.trendSeries){
    pdf.moveDown().fontSize(12).text(series.label+' ('+series.unit+')');
    for(const point of series.points.slice(-13)){
      pdf.fontSize(9).text(point.sampledOn+'    '+(point.verified?fmt(point.value):(et?'Andmed puuduvad':'Unavailable')));
    }
  }
  pdf.moveDown().text(et?'Üks punkt hõlmab seitset päeva. Töömustrite muutusel võib olla mitu põhjust.':'Each observation covers seven days. Several factors may explain a change.');
  pdf.end();
});

export default router;
