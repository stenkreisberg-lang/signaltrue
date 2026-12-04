import mongoose from 'mongoose';

const schema = new mongoose.Schema(
  {
    orgId: { type: mongoose.Schema.Types.ObjectId, ref: 'Organization', required: true },
    periodEnd: { type: Date, required: true },
    payload: { type: mongoose.Schema.Types.Mixed, required: true },
  },
  { timestamps: true }
);
schema.index({ orgId: 1, periodEnd: -1 }, { unique: true });

export default mongoose.model('WorkPatternBrief28', schema);
