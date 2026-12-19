import { ClientSession, Schema, model } from 'mongoose';
import { recordingBatchLimit } from './studentRecordingAccess';

export const features = ['full', 'recordings', 'live', 'assignments', 'materials', 'resources'] as const;
export type Feature = (typeof features)[number];
export type Rights = Record<Feature, boolean>;
const rights = new Schema(
  Object.fromEntries(features.map((key) => [key, { type: Boolean, required: true }])),
  { _id: false },
);

export const LearnerAccess = model(
  'LearnerAccess',
  new Schema(
    {
      revision: { type: Number, required: true },
      recordingWhitelist: [Schema.Types.ObjectId],
      rules: { type: Map, of: rights },
    },
    { timestamps: true },
  ),
);

export const AccessChange = model(
  'AccessChange',
  new Schema(
    {
      student: { type: Schema.Types.ObjectId, required: true },
      batch: Schema.Types.ObjectId,
      actor: { type: Schema.Types.ObjectId, ref: 'User' },
      revision: Number,
      before: rights,
      after: rights,
      migration: String,
    },
    { timestamps: true },
  ).index({ student: 1, revision: -1 }, { unique: true }),
);

// Permissions refine active membership. A grant never silently creates an enrollment.
export async function loadAccess(student: string, session?: ClientSession) {
  const query = LearnerAccess.findById(student);
  if (session) query.session(session);
  const policy = await query.lean();
  const legacy = recordingBatchLimit(student);
  const migrated = Boolean(policy?.recordingWhitelist?.length);
  const whitelist = migrated ? policy!.recordingWhitelist!.map(String) : legacy ? [legacy] : null;
  const rules = (policy?.rules ?? {}) as unknown as Record<string, Rights>;
  function get(batch: unknown): Rights {
    const id = String(batch);
    const defaults = {
      full: true,
      recordings: !whitelist || whitelist.includes(id),
      live: true,
      assignments: true,
      materials: true,
      resources: true,
    };
    const result = { ...defaults, ...rules[id] };
    if (legacy && !migrated) result.recordings = id === legacy;
    return result;
  }
  function allows(batch: unknown, key: Feature) {
    const rule = get(batch);
    return rule.full && rule[key];
  }
  return {
    get,
    allows,
    revision: policy?.revision ?? 0,
    needsMigration: Boolean(legacy && !migrated),
    baselineRecordings: whitelist,
  };
}
