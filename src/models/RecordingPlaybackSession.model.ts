import { Schema, Types, model } from 'mongoose';

export interface IRecordingPlaybackSession {
  _id: Types.ObjectId; // one active session per student, across all recordings
  lecture: Types.ObjectId;
  tokenHash: string;
  mediaVersion: string;
  durationUs?: number;
  attendanceClass?: Types.ObjectId;
  issuedAt: Date;
  expiresAt: Date;
  sequence: number;
  sampledAtMs: number;
  position: number;
  rate: number;
  playing: boolean;
}

const schema = new Schema<IRecordingPlaybackSession>({
  _id: { type: Schema.Types.ObjectId, ref: 'User' },
  lecture: { type: Schema.Types.ObjectId, ref: 'RecordedLecture', required: true },
  tokenHash: { type: String, required: true },
  mediaVersion: { type: String, required: true },
  durationUs: Number,
  attendanceClass: { type: Schema.Types.ObjectId, ref: 'LiveClass' },
  issuedAt: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
  sequence: { type: Number, required: true },
  sampledAtMs: { type: Number, required: true },
  position: { type: Number, required: true },
  rate: { type: Number, required: true },
  playing: { type: Boolean, required: true },
});
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const RecordingPlaybackSession = model<IRecordingPlaybackSession>('RecordingPlaybackSession', schema);
