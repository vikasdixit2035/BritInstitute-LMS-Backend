import { Schema, model } from 'mongoose';

const expiry = { type: Date, required: true, expires: 0 };
export const Conversation = model(
  'AIConversation',
  new Schema(
    {
      owner: String,
      course: String,
      approvedDocuments: [String],
      batch: String,
      title: String,
      expiresAt: expiry,
      turns: [{ question: String, answer: String, mode: String, feedback: Boolean, sources: [String] }],
    },
    { timestamps: true },
  ),
);

export const Knowledge = model(
  'AIKnowledge',
  new Schema(
    {
      batch: String,
      course: String,
      title: String,
      kind: String,
      share: Boolean,
      enabled: Boolean,
      status: String,
      chunks: [{ text: String, terms: [String] }],
    },
    { timestamps: true },
  ),
);

export const Usage = model(
  'AIUsage',
  new Schema(
    {
      learner: String,
      batch: String,
      mode: String,
      topic: String,
      status: String,
      tokens: Number,
      errorCode: Number,
      hints: Schema.Types.Mixed,
      expiresAt: expiry,
    },
    { timestamps: true },
  ),
);

export const Settings = model(
  'AISettings',
  new Schema({
    _id: String,
    enabled: Boolean,
    global: Number,
    student: Number,
    output: Number,
    modes: [String],
    batches: [String],
    blocked: [String],
    learners: [String],
    audit: [{ actor: String, action: String, time: Date, changes: Schema.Types.Mixed }],
  }),
);

// A single versioned document serializes reservations across server processes.
export const Ledger = model(
  'AIQuota',
  new Schema({
    _id: String,
    revision: Number,
    pause: Number,
    entries: [{ id: String, learner: String, time: Number, tokens: Number, active: Boolean }],
  }),
);
