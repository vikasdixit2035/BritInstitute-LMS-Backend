import mongoose, { Document, Schema } from 'mongoose';

export interface IZoomRegistration extends Document {
  liveClass: mongoose.Types.ObjectId;
  student: mongoose.Types.ObjectId;
  zoomMeetingId: string;
  zoomRegistrantId: string;
  joinUrl?: string;
  registrationLeaseUntil?: Date;
  registrationToken?: string;
  createdAt: Date;
  updatedAt: Date;
}

const zoomRegistrationSchema = new Schema<IZoomRegistration>(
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
    zoomMeetingId: {
      type: String,
      required: true,
      trim: true,
    },
    joinUrl: { type: String, select: false },
    registrationLeaseUntil: Date,
    registrationToken: { type: String, select: false },
    zoomRegistrantId: {
      type: String,
      required: true,
      trim: true,
    },
  },
  { timestamps: true }
);

// One Zoom registration per LMS student per class.
zoomRegistrationSchema.index(
  { liveClass: 1, student: 1 },
  { unique: true }
);

// A registrant cannot be assigned to two students in the same class.
zoomRegistrationSchema.index(
  { liveClass: 1, zoomRegistrantId: 1 },
  { unique: true }
);

export const ZoomRegistration =
  mongoose.model<IZoomRegistration>(
    'ZoomRegistration',
    zoomRegistrationSchema
  );