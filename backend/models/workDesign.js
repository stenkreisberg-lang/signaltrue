import mongoose from 'mongoose';
const { Schema } = mongoose;
function collection(name, fields, unique) {
  const schema = new Schema(
    {
      orgId: { type: Schema.Types.ObjectId, required: true },
      expiresAt: { type: Date, required: true },
      ...fields,
    },
    { strict: 'throw', versionKey: false, autoCreate: false, autoIndex: false }
  );
  schema.index({ orgId: 1, ...unique }, { unique: true });
  schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
  return mongoose.models[name] || mongoose.model(name, schema);
}
export const Receipt = collection(
  'DesignReceipt',
  {
    source: String,
    start: Date,
    end: Date,
    at: Date,
    success: [String],
    tenantHash: String,
    complete: Boolean,
  },
  { source: 1, end: 1, start: 1 }
);
export const Weekly = collection(
  'DesignWeek',
  {
    scope: String,
    version: String,
    start: Date,
    end: Date,
    localStart: String,
    threshold: Number,
    floor: Number,
    timezone: String,
    metrics: Schema.Types.Mixed,
  },
  { scope: 1, version: 1, end: 1 }
);
export const Finding = collection(
  'DesignFinding',
  {
    scope: String,
    version: String,
    key: String,
    opened: Date,
    revision: Number,
    data: Schema.Types.Mixed,
  },
  { scope: 1, version: 1, key: 1, opened: 1 }
);
let ready;
export function migrate() {
  ready ??= Promise.all([Receipt, Weekly, Finding].map((m) => m.createIndexes())).catch((e) => {
    ready = null;
    throw e;
  });
  return ready;
}
export async function eraseTenant(orgId) {
  if (!mongoose.isObjectIdOrHexString(orgId)) throw Error('Missing tenant');
  for (const m of [Receipt, Weekly, Finding]) await m.deleteMany({ orgId });
}
