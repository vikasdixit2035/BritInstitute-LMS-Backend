import mongoose, { Document, Schema } from 'mongoose';

export interface IBatchEnrollment extends Document {
  student: mongoose.Types.ObjectId;
  batch: mongoose.Types.ObjectId;

  joinedAt?: Date;
  leftAt?: Date;

  isActive: boolean;

  source: 'system' | 'migration' | 'manual';

  addedBy?: mongoose.Types.ObjectId;
  removedBy?: mongoose.Types.ObjectId;
  transferFrom?: mongoose.Types.ObjectId;
  transferFromName?: string;
  transferToName?: string;

  createdAt: Date;
  updatedAt: Date;
}

const batchEnrollmentSchema =
  new Schema<IBatchEnrollment>(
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

      joinedAt: {
        type: Date,
      },

      leftAt: {
        type: Date,
      },

      isActive: {
        type: Boolean,
        default: true,
      },

      source: {
        type: String,
        enum: ['system', 'migration', 'manual'],
        default: 'system',
      },

      addedBy: {
        type: Schema.Types.ObjectId,
        ref: 'User',
      },

      removedBy: {
        type: Schema.Types.ObjectId,
        ref: 'User',
      },
      transferFrom: { type: Schema.Types.ObjectId, ref: 'Batch' },
      transferFromName: String,
      transferToName: String,
    },
    {
      timestamps: true,
    }
  );

// Prevent duplicate active enrollment.
batchEnrollmentSchema.index(
  {
    student: 1,
    batch: 1,
  },
  {
    unique: true,
    partialFilterExpression: {
      isActive: true,
    },
  }
);

// Student historical attendance lookup.
batchEnrollmentSchema.index({
  student: 1,
  joinedAt: 1,
  leftAt: 1,
});

// Batch historical enrollment lookup.
batchEnrollmentSchema.index({
  batch: 1,
  joinedAt: 1,
  leftAt: 1,
});

export const BatchEnrollment =
  mongoose.model<IBatchEnrollment>(
    'BatchEnrollment',
    batchEnrollmentSchema
  );
