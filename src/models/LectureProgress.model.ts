import mongoose, { Document, Schema } from 'mongoose';
export interface ILectureProgress extends Document {
 lecture: mongoose.Types.ObjectId; student: mongoose.Types.ObjectId; batch: mongoose.Types.ObjectId;
 watchDuration: number; lastPosition: number; isCompleted: boolean;
 verifiedWatchSeconds: number; lastHeartbeatAt?: Date; lastHeartbeatPosition?: number; playbackSessionId?: string; heartbeatPlaying?: boolean;
 attendanceClass?: mongoose.Types.ObjectId;
 recordingAttendanceEarnedAt?: Date;
 attendanceRevisionAt?: Date;
 lastWatchedAt?: Date;
 coverageMediaVersion?: string;
 coverageDurationUs?: number;
 watchedRanges?: number[][];
 coveredContentUs?: number;
 verifiedPlaybackProtocol?: boolean;
 createdAt: Date; updatedAt: Date;
}
const lectureProgressSchema = new Schema<ILectureProgress>({
 lecture: {type: Schema.Types.ObjectId, ref: 'RecordedLecture', required: true},
 student: {type: Schema.Types.ObjectId, ref: 'User', required: true},
 batch: {type: Schema.Types.ObjectId, ref: 'Batch', required: true},
 watchDuration: {type: Number, default: 0}, lastPosition: {type: Number, default: 0}, isCompleted: {type: Boolean, default: false},
 verifiedWatchSeconds: {type: Number, default: 0}, lastHeartbeatAt: Date, lastHeartbeatPosition: Number, playbackSessionId: String, heartbeatPlaying: Boolean,
 attendanceClass: {type: Schema.Types.ObjectId, ref: 'LiveClass'},
 recordingAttendanceEarnedAt: Date,
 attendanceRevisionAt: Date,
 lastWatchedAt: Date,
 coverageMediaVersion: String,
 coverageDurationUs: Number,
 watchedRanges: {type: [[Number]], default: undefined},
 coveredContentUs: Number,
 verifiedPlaybackProtocol: Boolean,
}, {timestamps: true});
lectureProgressSchema.index({lecture: 1, student: 1}, {unique: true});
lectureProgressSchema.index({batch: 1, student: 1});
lectureProgressSchema.index({ student: 1, attendanceRevisionAt: -1 });

export const LectureProgress = mongoose.model<ILectureProgress>('LectureProgress', lectureProgressSchema);