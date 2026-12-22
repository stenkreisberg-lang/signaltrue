import mongoose from 'mongoose';
const { Schema, model } = mongoose;
const oid = Schema.Types.ObjectId;
// Intentionally separate: the calendar source and its checkpoints cannot be
// polluted by a mailbox backfill. No free-form metadata or raw Graph IDs.
const item = new Schema(
  {
    _id: String,
    orgId: { type: oid, required: true },
    actorUserId: { type: oid, required: true },
    teamId: oid,
    expiresAt: Date,
    tenantHash: String,
    timestamp: { type: Date, required: true },
    eventType: { type: String, enum: ['email_sent', 'email_received'], required: true },
    messageIdHash: String,
    threadIdHash: String,
    responseKey: String,
    isExternal: Boolean,
  },
  { strict: 'throw', versionKey: false }
);
item.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
item.index({ orgId: 1, tenantHash: 1, timestamp: 1 });
item.index({ orgId: 1, teamId: 1, timestamp: 1 });
const cursor = new Schema(
  {
    _id: String,
    orgId: oid,
    tenantHash: String,
    actorUserId: oid,
    teamId: oid,
    from: Date,
    until: Date,
    attempt: Date,
    lease: Date,
    failed: Boolean,
    eligible: Boolean,
    checked: Date,
  },
  { versionKey: false }
);
cursor.index({ orgId: 1, tenantHash: 1 });
export const MailItem = mongoose.models.OutlookMailItem || model('OutlookMailItem', item);
export const MailCursor = mongoose.models.OutlookMailCursor || model('OutlookMailCursor', cursor);

// Output of the same publication checks as the weekly report. No mailbox,
// message, address, subject, roster or event-level identifiers are persisted.
const aggregate = new Schema({
  _id:String,orgId:{type:oid,required:true,index:true},start:Date,end:Date,
  expiresAt:{type:Date,required:true,expires:0},
  points:[{_id:false,key:String,value:Number,basis:String,contributors:Number}]
},{strict:'throw',versionKey:false});
export const ClosedMailWeek=mongoose.models.ClosedMailWeek || model('ClosedMailWeek',aggregate);
