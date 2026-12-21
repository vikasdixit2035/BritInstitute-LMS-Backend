import mongoose, { Document, Schema } from 'mongoose';

export type LiveClassStatus = 'scheduled' | 'live' | 'ended' | 'cancelled';

export type ZoomAttendanceSyncStatus = 'pending' | 'syncing' | 'failed' | 'review' | 'completed';

export interface ILiveClass extends Document {
  batch: mongoose.Types.ObjectId;
  classNumber: string;
  topic: string;
  meetingLink: string;
  zoomMeetingId?: string;
  zoomMeetingUuid?: string;
  zoomAttendanceSyncStatus?: ZoomAttendanceSyncStatus;
  zoomAttendanceLastAttemptAt?: Date;
  zoomAttendanceFinalizedAt?: Date;
  zoomAttendancePreviouslyCompleted?: boolean;
  zoomAttendanceManualRetryAt?: Date;
  zoomAttendanceNextAttemptAt?: Date;
  zoomAttendanceAttempts?: number;
  zoomAttendancePolicyAttempts?: number;
  zoomAttendanceReconciliationAttempts?: number;
  zoomAttendanceReportAttempts?: number;
  zoomActualDurationSeconds?: number;
  attendanceThresholdPercent?: number;
  zoomAttendanceLearnerReview?: Array<{ student: string; reason: string; possibleSeconds?: number }>;
  zoomAttendanceFailure?: string;
  zoomAttendanceLeaseUntil?: Date;
  zoomAttendanceLeaseToken?: string;
  zoomAttendanceReview?: Array<{ name: string; reason: string }>;
  zoomAttendanceUnresolvedCount?: number;
  zoomOccurrenceVerifiedAt?: Date;
  zoomRegistrationEnabled?: boolean;
  zoomRegistrationAttempts?: number;
  archivedAt?: Date;
  zoomStartUrl?: string;
  scheduledAt: Date;
  duration: number; // minutes
  instructor?: mongoose.Types.ObjectId;
  startedAt?: Date;
  endedAt?: Date;
  status: LiveClassStatus;
  createdBy: mongoose.Types.ObjectId;
  testMode?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const liveClassSchema = new Schema<ILiveClass>(
  {
    batch: {
      type: Schema.Types.ObjectId,
      ref: 'Batch',
      required: true,
    },
    classNumber: {
      type: String,
      required: true,
      trim: true,
    },
    topic: {
      type: String,
      required: true,
      trim: true,
    },
    meetingLink: {
      type: String,
      required: true,
    },
    zoomMeetingId: {
      type: String,
      trim: true,
    },
    zoomMeetingUuid: {
      type: String,
      trim: true,
    },
    zoomAttendanceSyncStatus: {
      type: String,
      enum: ['pending', 'syncing', 'failed', 'review', 'completed'],
      default: 'pending',
    },
    zoomAttendanceLastAttemptAt: {
      type: Date,
    },
    zoomAttendanceNextAttemptAt: Date,
    zoomAttendanceFinalizedAt: Date,
    zoomAttendancePreviouslyCompleted: Boolean,
    zoomAttendanceManualRetryAt: Date,
    zoomAttendanceAttempts: Number,
    zoomAttendancePolicyAttempts: Number,
    zoomAttendanceReconciliationAttempts: Number,
    zoomAttendanceReportAttempts: Number,
    zoomActualDurationSeconds: Number,
    attendanceThresholdPercent: Number,
    zoomAttendanceLearnerReview: { type: [{ _id: false, student: String, reason: String, possibleSeconds: Number }], select: false },
    zoomAttendanceFailure: String,
    zoomAttendanceLeaseUntil: Date,
    zoomAttendanceLeaseToken: { type: String, select: false },
    zoomAttendanceReview: { type: [{ _id: false, name: String, reason: String }], select: false },
    zoomAttendanceUnresolvedCount: Number,
    zoomOccurrenceVerifiedAt: Date,
    zoomRegistrationEnabled: Boolean,
    zoomRegistrationAttempts: Number,
    archivedAt: Date,
    zoomStartUrl: {
      type: String,
    },
    scheduledAt: {
      type: Date,
      required: true,
    },
    duration: {
      type: Number,
      required: true,
      default: 60,
    },
    instructor: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    startedAt: {
      type: Date,
    },
    endedAt: {
      type: Date,
    },
    status: {
      type: String,
      enum: ['scheduled', 'live', 'ended', 'cancelled'],
      default: 'scheduled',
    },
    testMode: Boolean,
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  { timestamps: true }
);

liveClassSchema.index({ zoomMeetingId: 1, scheduledAt: 1 });
liveClassSchema.index({ status: 1, zoomAttendanceSyncStatus: 1, zoomAttendanceNextAttemptAt: 1 });
liveClassSchema.index({ status: 1, zoomAttendanceFinalizedAt: 1, endedAt: 1 });
liveClassSchema.index({ batch: 1, scheduledAt: -1 });
liveClassSchema.index({ scheduledAt: 1, status: 1 });

liveClassSchema.index({ updatedAt: -1 });

export const LiveClass = mongoose.model<ILiveClass>(
  'LiveClass',
  liveClassSchema
);
