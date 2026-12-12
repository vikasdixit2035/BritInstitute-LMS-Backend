import mongoose, { Schema } from 'mongoose';

const schema = new Schema({
  _id: { type: String, required: true },
  initiatingUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  recipientDigest: { type: String, required: true },
  status: { type: String, enum: ['claimed', 'accepted', 'unconfirmed'], required: true },
  providerId: String,
  reason: String,
}, { timestamps: true });

export const TestEmail = mongoose.model('TestEmail', schema);
