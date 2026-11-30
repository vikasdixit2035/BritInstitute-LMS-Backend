import mongoose, { Document, Schema } from 'mongoose';

export type LiveClassStatus = 'scheduled' | 'live' | 'ended';

export type ZoomAttendanceSyncStatus = 'pending' | 'completed';

export interface ILiveClass extends Document {
  batch: mongoose.Types.ObjectId;
  classNumber: string;
  topic: string;
  meetingLink: string;
  zoomMeetingId?: string;
  zoomMeetingUuid?: string;
  zoomAttendanceSyncStatus?: ZoomAttendanceSyncStatus;
  zoomAttendanceLastAttemptAt?: Date;
  zoomStartUrl?: string;
  scheduledAt: Date;
  duration: number; // minutes
  instructor?: mongoose.Types.ObjectId;
  startedAt?: Date;
  endedAt?: Date;
  status: LiveClassStatus;
  createdBy: mongoose.Types.ObjectId;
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
      enum: ['pending', 'completed'],
      default: 'pending',
    },
    zoomAttendanceLastAttemptAt: {
      type: Date,
    },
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
      enum: ['scheduled', 'live', 'ended'],
      default: 'scheduled',
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
  },
  { timestamps: true }
);

liveClassSchema.index({ batch: 1, scheduledAt: -1 });
liveClassSchema.index({ scheduledAt: 1, status: 1 });

export const LiveClass = mongoose.model<ILiveClass>(
  'LiveClass',
  liveClassSchema
);