import mongoose from 'mongoose';

const schema = new mongoose.Schema(
  {
    orgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true },
    periodEnd: { type: Date, required: true },
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
    actionStatus: { type:String, enum:['started','skipped'] },
    actionRecordedAt: Date,
    calendarRevision: Number,
    calendarExclusions: mongoose.Schema.Types.Mixed,
    // Corrections are write-once for the given revision and scoped to the
    // original document. Never replace the originally saved report payload.
    projection: {
      type: new mongoose.Schema(
        {
          revision: { type: Number, required: true },
          payload: { type: mongoose.Schema.Types.Mixed, required: true },
          calendarExclusions: mongoose.Schema.Types.Mixed,
        },
        { _id: false }
      ),
      default: undefined,
    },
  },
  { timestamps: true }
);
schema.index({ orgId: 1, periodEnd: -1 }, { unique: true });

export default mongoose.model('WorkPatternBrief28', schema);
