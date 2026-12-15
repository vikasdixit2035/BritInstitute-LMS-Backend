import mongoose, { Schema } from 'mongoose';

const imageSchema = new Schema({
  data: {
    type: Buffer,
    required: true,
    select: false
  },
  contentType: {
    type: String,
    required: true
  },
}, { _id: false });

const storySchema = new Schema({
  name: {
    type: String,
    required: true,
    trim: true,
    maxlength: 120
  },

  role: {
    type: String,
    required: true,
    trim: true,
    maxlength: 120
  },

  company: {
    type: String,
    required: true,
    trim: true,
    maxlength: 120
  },

  course: {
    type: String,
    required: true,
    trim: true,
    maxlength: 150
  },

  order: {
    type: Number,
    default: 0,
    min: 0,
    max: 9999
  },

  consentApproved: {
    type: Boolean,
    default: false
  },

  published: {
    type: Boolean,
    default: false
  },

  photo: {
    type: imageSchema,
    default: undefined
  },

}, {
  timestamps: true,
  optimisticConcurrency: true
});

storySchema.index({
  published: 1,
  consentApproved: 1,
  order: 1
});

export const StudentSuccessStory =
  mongoose.model('StudentSuccessStory', storySchema);
