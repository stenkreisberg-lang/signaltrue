import mongoose from 'mongoose';

const digestScopeSchema = new mongoose.Schema({
  reportTeamId: { type: mongoose.Schema.Types.ObjectId, ref: 'Team' },
  reportSection: { type:String, enum:['heads','department'] },
  assignmentId: { type: mongoose.Schema.Types.ObjectId, required: true },
  teamId: { type: mongoose.Schema.Types.ObjectId, required: true },
}, { _id: false });

const digestFigureSchema = new mongoose.Schema({
  label: String, unit: String, value: Number,
}, { _id: false });

const digestFindingSchema = new mongoose.Schema({
  label: String, unit: String, baseline: Number, current: Number, question: String,
}, { _id: false });

const digestTeamSchema = new mongoose.Schema({
  ...digestScopeSchema.obj,
  teamName: String,
  weekly: { type: mongoose.Schema.Types.Mixed, default: undefined },
  findings: { type: [digestFindingSchema], default: undefined },
  figures: { type: [digestFigureSchema], default: undefined },
}, { _id: false });

const digestSnapshotSchema = new mongoose.Schema({
  protectedMinimum:Number,
  locale: { type: String, enum: ['en', 'et'], required: true },
  teams: { type: [digestTeamSchema], default: [] },
  missingScopes: { type: [digestScopeSchema], default: [] },
}, { _id: false });

const managerReportDeliverySchema = new mongoose.Schema({
  orgId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  managerUserId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  weekKey: { type: String, required: true },
  templateVersion: { type: String, default: 'manager-intelligence-1' },
  status: { type: String, enum: ['claimed', 'sent', 'delivered', 'bounced', 'failed', 'cancelled', 'unknown'], default: 'claimed' },
  // Responses are separate from the immutable, delivered report.
  decisions: {type:Map,of:new mongoose.Schema({
    status:{type:String,enum:['started','skipped'],required:true},recordedAt:{type:Date,required:true}
  },{_id:false})},
  digestSnapshot: { type: digestSnapshotSchema, default: undefined },
  providerMessageId: String, attemptCount: { type: Number, default: 0 },
  lastErrorCode: String, sentAt: Date, claimedAt: Date,
}, { timestamps: true });
managerReportDeliverySchema.index({ orgId: 1, managerUserId: 1, weekKey: 1, templateVersion: 1 }, { unique: true });
export default mongoose.models.ManagerReportDelivery || mongoose.model('ManagerReportDelivery', managerReportDeliverySchema);
