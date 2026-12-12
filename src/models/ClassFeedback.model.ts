import mongoose, { Schema } from 'mongoose';
const schema = new Schema({
  liveClass: { type: Schema.Types.ObjectId, ref: 'LiveClass', required: true },
  batch: { type: Schema.Types.ObjectId, ref: 'Batch', required: true },
  student: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  instructor: { type: Schema.Types.ObjectId, ref: 'User' },
  topic: { type: String, required: true },
  classNumber: String,
  classDate: Date,
  duration: Number,
  teacherRating: { type: Number, min: 1, max: 5 },
  practicalRating: { type: Number, min: 1, max: 5 },
  doubtsRating: { type: Number, min: 1, max: 5 },
  paceRating: { type: Number, min: 1, max: 5 },
  additional: { type: String, maxlength: 2000 },
  rating: { type: Number, min: 1, max: 5 },
  explanation: { type: String, enum: ['excellent','good','average','poor'] },
  doubts: { type: String, enum: ['yes','partly','no'] },
  difficulties: { type: String, maxlength: 2000 },
  suggestions: { type: String, maxlength: 2000 },
  submittedAt: Date,
  emailSentAt: Date,
  emailAttempts: Number,
  emailPayload: { type: Schema.Types.Mixed, select: false },
  emailProviderId: String,
  emailFirstAttemptAt: Date,
  emailNextAttemptAt: Date,
  emailLockedUntil: Date,
  emailLockToken: String,
  emailLastError: String,
  emailFailedAt: Date,
}, { timestamps: true });
schema.index({ liveClass: 1, student: 1 }, { unique: true });
schema.index({ submittedAt: -1 });
schema.index({ student: 1, submittedAt: 1 });
export const ClassFeedback = mongoose.model('ClassFeedback', schema);