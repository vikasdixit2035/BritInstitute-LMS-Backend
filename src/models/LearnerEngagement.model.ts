import { Schema, model } from 'mongoose';

export const engagementStatuses = ['active', 'inactive', 'highly_inactive', 'critical', 'pending_verification'] as const;
export const inactiveReasons = ['no_activity', 'low_attendance', 'both'] as const;
export type EngagementStatus = typeof engagementStatuses[number];

const batch = new Schema({ id: String, name: String }, { _id: false });
const schema = new Schema({
  _id: { type: Schema.Types.ObjectId, ref: 'User' },
  name: String, email: String, phone: String,
  currentBatches: [batch], previousBatches: [batch],
  lastTransferAt: Date, lastLoginAt: Date, lastLiveAt: Date, lastRecordingAt: Date, lastMentoringAt: Date,
  missedClasses: Number, overallCoveragePercentage: Number,
  liveAttendancePercentage: Number, recordedAttendancePercentage: Number,
  status: { type: String, enum: engagementStatuses, required: true },
  inactiveReason: { type: String, enum: inactiveReasons, default: null },
  inactiveDays: Number, inactiveSince: Date,
  evaluatedAt: { type: Date, required: true },
  notificationLevel: Number,
  notifications: [{ _id: false, status: String, at: Date }],
});
schema.index({ status: 1, inactiveDays: -1, _id: 1 });
schema.index({ 'currentBatches.id': 1, status: 1, inactiveDays: -1, _id: 1 });

schema.index({ inactiveReason: 1, inactiveDays: -1, _id: 1 });

export const LearnerEngagement = model('LearnerEngagement', schema);

// Verified attendance is independent of whether a mentoring booking was completed.
const mentoringSchema = new Schema({
  _id: { type: Schema.Types.ObjectId, ref: 'Booking' },
  student: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  attendedAt: { type: Date, required: true },
  verifiedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  source: { type: String, enum: ['manual', 'zoom'] },
  zoomOccurrence: String,
}, { timestamps: true });
export const MentoringAttendanceEvidence = model('MentoringAttendanceEvidence', mentoringSchema);
export const MentoringAttendanceAttempt = model('MentoringAttendanceAttempt', new Schema({
  _id: { type: Schema.Types.ObjectId, ref: 'Booking' },
  retryAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true, expires: 0 },
}));
