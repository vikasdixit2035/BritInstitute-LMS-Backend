import mongoose, { Document, Schema } from 'mongoose';

export type AttendanceStatus = 'present' | 'absent';

export type AttendanceSource =
  | 'live'
  | 'recorded'
  | 'legacy'
  | 'manual';

export interface IAttendance extends Document {
  liveClass: mongoose.Types.ObjectId;
  student: mongoose.Types.ObjectId;
  batch: mongoose.Types.ObjectId;

  status: AttendanceStatus;
  attendanceSource?: AttendanceSource;
  historicalRecordedCredit?: boolean;
  zoomVerifiedAbsentAt?: Date;

  isManualOverride: boolean;
  manuallyMarkedBy?: mongoose.Types.ObjectId;
  manualMarkedAt?: Date;
  manualReason?: string;
  manualCorrections?: Array<{
    status: AttendanceStatus;
    reason: string;
    evidence?: string;
    markedBy: mongoose.Types.ObjectId;
    markedAt: Date;
    previousLiveStatus?: string;
    previous?: { status: AttendanceStatus; source?: AttendanceSource; markedAt?: Date; reason?: string; markedBy?: mongoose.Types.ObjectId };
  }>;

  markedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const attendanceSchema = new Schema<IAttendance>(
  {
    liveClass: {
      type: Schema.Types.ObjectId,
      ref: 'LiveClass',
      required: true,
    },

    student: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },

    batch: {
      type: Schema.Types.ObjectId,
      ref: 'Batch',
      required: true,
    },

    status: {
      type: String,
      enum: ['present', 'absent'],
      required: true,
    },

    attendanceSource: {
      type: String,
      enum: ['live', 'recorded', 'legacy', 'manual'],
    },
    historicalRecordedCredit: Boolean,
    zoomVerifiedAbsentAt: Date,

    isManualOverride: {
      type: Boolean,
      default: false,
    },

    manuallyMarkedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },

    manualMarkedAt: {
      type: Date,
    },

    manualReason: {
      type: String,
      trim: true,
    },

    manualCorrections: {
      type: [{ _id: false, status: { type: String, enum: ['present', 'absent'] },
        reason: String, evidence: String, markedBy: { type: Schema.Types.ObjectId, ref: 'User' }, markedAt: Date,
        previousLiveStatus: String,
        previous: {
          status: String, source: String, markedAt: Date, reason: String,
          markedBy: { type: Schema.Types.ObjectId, ref: 'User' },
        } }],
      select: false,
      default: undefined,
    },
    markedAt: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

attendanceSchema.index(
  { liveClass: 1, student: 1 },
  { unique: true }
);

attendanceSchema.index({
  batch: 1,
  student: 1,
  status: 1,
});

attendanceSchema.index({ student: 1, updatedAt: -1 });

export const Attendance = mongoose.model<IAttendance>(
  'Attendance',
  attendanceSchema
);
