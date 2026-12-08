
import mongoose, { Document, Schema } from 'mongoose';

export interface IZoomIdentity extends Document {
  student: mongoose.Types.ObjectId;
  batch: mongoose.Types.ObjectId;
  zoomName: string;
  normalizedEmail?: string;
  normalizedName: string;
  isVerified: boolean;
  verifiedBy?: mongoose.Types.ObjectId;
  verifiedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const zoomIdentitySchema = new Schema<IZoomIdentity>(
  {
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

    zoomName: {
      type: String,
      required: true,
      trim: true,
    },

    normalizedEmail: { type: String, trim: true, lowercase: true },
    normalizedName: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },

    isVerified: {
      type: Boolean,
      default: false,
    },

    verifiedBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },

    verifiedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

zoomIdentitySchema.index(
  { batch: 1, normalizedName: 1 },
  { unique: true }
);

export const ZoomIdentity = mongoose.model<IZoomIdentity>(
  'ZoomIdentity',
  zoomIdentitySchema
);
