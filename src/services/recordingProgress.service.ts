import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import { ILectureProgress, LectureProgress } from '../models/LectureProgress.model';
import { IRecordedLecture, RecordedLecture } from '../models/RecordedLecture.model';
import { IRecordingPlaybackSession, RecordingPlaybackSession } from '../models/RecordingPlaybackSession.model';

import { getTrustedRecordingDurationUs } from './recordingDuration.service';
import { meetsAttendanceThreshold } from './attendancePolicy';
import { CONTENT_UNITS_PER_SECOND, mergeWatchedRanges, recordingCoverage, WatchedRange } from './recordingCoverage.service';

const maxWatchedRanges = 2048;
const leaseMs = 90_000;
const maxIntervalMs = 18_000;
const sampleToleranceMs = 250;
const maxEvents = 24;
const supportedEvents = new Set(['play', 'tick', 'pause', 'seek', 'end']);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

export const recordingMediaVersion = (lecture: Pick<IRecordedLecture, 'recordingSource' | 'videoType' | 'zoomRecordingFileId' | 'videoUrl' | 'mediaRevision' | 'batch' | 'liveClass'>): string => digest(JSON.stringify([
  lecture.recordingSource, lecture.videoType,
  lecture.recordingSource === 'zoom' && lecture.zoomRecordingFileId ? lecture.zoomRecordingFileId : lecture.videoUrl,
  lecture.mediaRevision, String(lecture.batch),
  lecture.liveClass ? String((lecture.liveClass as { _id?: unknown })._id ?? lecture.liveClass) : null,
]));

export class PlaybackProgressError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

const conflict = (code: string, message: string) => new PlaybackProgressError(409, code, message);

interface PlaybackEvent {
  sequence: number;
  sampledAtMs: number;
  position: number;
  rate: number;
  type: 'play' | 'tick' | 'pause' | 'seek' | 'end';
}

type Cursor = Pick<IRecordingPlaybackSession, 'sequence' | 'sampledAtMs' | 'position' | 'rate' | 'playing'>;

export const parsePlaybackEvents = (value: unknown): PlaybackEvent[] => {
  if (!Array.isArray(value) || !value.length || value.length > maxEvents) {
    throw new PlaybackProgressError(400, 'INVALID_EVENTS', 'Invalid playback event batch');
  }
  let lastSequence = 0;
  for (const event of value) {
    if (!event || !supportedEvents.has(event.type) ||
        !Number.isSafeInteger(event.sequence) || event.sequence <= lastSequence ||
        !Number.isFinite(event.sampledAtMs) || event.sampledAtMs < 0 ||
        !Number.isFinite(event.position) || event.position < 0 || event.position > 86_400 ||
        !Number.isFinite(event.rate) || event.rate < 0.0625 || event.rate > 16) {
      throw new PlaybackProgressError(400, 'INVALID_EVENTS', 'Invalid playback event');
    }
    lastSequence = event.sequence;
  }
  return value;
};

export const applyPlaybackEvents = (previous: Cursor, events: PlaybackEvent[], serverElapsedMs: number) => {
  let cursor = previous;
  const ranges: WatchedRange[] = [];
  for (const event of events) {
    if (event.sequence <= cursor.sequence) continue; // retry of an acknowledged event
    if (event.sequence !== cursor.sequence + 1) {
      throw conflict('EVENT_GAP', 'A playback event is missing. Resume playback to reconnect tracking.');
    }
    if (event.sampledAtMs < cursor.sampledAtMs || event.sampledAtMs > serverElapsedMs + sampleToleranceMs) {
      throw conflict('EVENT_CLOCK', 'Playback timing changed. Resume playback to reconnect tracking.');
    }

    // Client sample time allows bounded queued retries. The server clock still caps the interval.
    const elapsedMs = Math.max(0, Math.min(event.sampledAtMs, serverElapsedMs) - cursor.sampledAtMs);
    const movementMs = cursor.rate > 0 ? 1000 * (event.position - cursor.position) / cursor.rate : 0;
    const interval = event.type === 'tick' || event.type === 'pause' || event.type === 'end';
    if (cursor.playing && interval && cursor.rate >= 0.5 && cursor.rate <= 2 &&
        cursor.rate === event.rate && elapsedMs > 0 && elapsedMs <= maxIntervalMs &&
        movementMs > 0 && movementMs <= elapsedMs + Math.min(sampleToleranceMs, elapsedMs * 0.05)) {
      ranges.push([
        Math.round(cursor.position * CONTENT_UNITS_PER_SECOND),
        Math.round(event.position * CONTENT_UNITS_PER_SECOND),
      ]);
    }

    cursor = {
      sequence: event.sequence,
      sampledAtMs: event.sampledAtMs,
      position: event.position,
      rate: event.rate,
      playing: event.type === 'play' || (event.type === 'tick' && cursor.playing),
    };
  }
  return { cursor, ranges };
};

export const recordingTotals = (
  previous: Pick<ILectureProgress,
    'verifiedWatchSeconds' | 'watchDuration' | 'isCompleted' | 'coverageMediaVersion' |
    'coverageDurationUs' | 'watchedRanges'> | null,
  ranges: WatchedRange[],
  mediaVersion: string,
  durationUs?: number
) => {
  if (!durationUs) return {
    verifiedWatchSeconds: previous?.verifiedWatchSeconds ?? 0,
    watchDuration: previous?.watchDuration ?? 0,
    isCompleted: previous?.isCompleted === true,
    fullVideoCompleted: false,
  };
  const existing = previous?.coverageMediaVersion === mediaVersion && previous.coverageDurationUs === durationUs
    ? previous.watchedRanges ?? [] : [];
  const watchedRanges = mergeWatchedRanges([...existing, ...ranges], durationUs);
  if (watchedRanges.length > maxWatchedRanges) {
    throw conflict('COVERAGE_FRAGMENTED', 'Resume a continuous section of the recording to consolidate playback progress.');
  }
  const coveredContentUs = watchedRanges.reduce((total, [start, end]) => total + end - start, 0);
  const fullVideoCompleted = watchedRanges.length === 1 && watchedRanges[0][0] === 0 && watchedRanges[0][1] === durationUs;
  const uniqueSeconds = coveredContentUs / CONTENT_UNITS_PER_SECOND;
  return {
    coverageMediaVersion: mediaVersion, coverageDurationUs: durationUs, watchedRanges, coveredContentUs,
    verifiedWatchSeconds: Math.max(previous?.verifiedWatchSeconds ?? 0, uniqueSeconds),
    watchDuration: Math.max(previous?.watchDuration ?? 0, Math.floor(uniqueSeconds)),
    isCompleted: previous?.isCompleted === true || fullVideoCompleted,
    fullVideoCompleted,
  };
};

export const startRecordingPlayback = async (
  studentId: string, lecture: IRecordedLecture, attendanceClass?: string, takeOver = false
) => {
  const mediaVersion = recordingMediaVersion(lecture);
  const key = { lecture: lecture._id, student: studentId };
  const progress = await LectureProgress.findOne(key).lean();
  const savedDuration = progress?.coverageMediaVersion === mediaVersion ? progress.coverageDurationUs : undefined;
  const durationUs = savedDuration ?? await getTrustedRecordingDurationUs(lecture, mediaVersion);
  const issuedAt = new Date();
  const token = randomBytes(32).toString('base64url');
  // A paused player can resume by explicitly taking over; a new tab cannot silently steal a playing lease.
  const filter = takeOver ? { _id: studentId } : {
    _id: studentId,
    $or: [
      { expiresAt: { $lte: issuedAt } },
      { playing: false, sequence: { $gt: 0 } },
      { playing: false, issuedAt: { $lte: new Date(+issuedAt - 10_000) } },
    ],
  };
  try {
    await RecordingPlaybackSession.updateOne(filter, {
      $set: {
        lecture: lecture._id, tokenHash: digest(token), mediaVersion,
        ...(durationUs ? { durationUs } : {}),
        issuedAt, expiresAt: new Date(+issuedAt + leaseMs), sequence: 0, sampledAtMs: 0,
        position: 0, rate: 1, playing: false,
        ...(attendanceClass ? { attendanceClass } : {}),
      },
      ...(!attendanceClass || !durationUs ? {
        $unset: { ...(!attendanceClass ? { attendanceClass: 1 } : {}), ...(!durationUs ? { durationUs: 1 } : {}) },
      } : {}),
    }, { upsert: true });
  } catch (error) {
    if ((error as { code?: number }).code !== 11000) throw error;
    throw conflict('SESSION_ACTIVE', 'Playback is being tracked in another player. Pause it or switch tracking to this player.');
  }

  return { playbackToken: token, progress, coverage: recordingCoverage(progress, mediaVersion, durationUs, lecture.attendanceThresholdPercent) };
};

export const saveRecordingPlayback = async (
  studentId: string, lectureId: string, token: string, events: PlaybackEvent[]
) => {
  const tokenHash = digest(token);
  const now = new Date();
  const txn = await mongoose.startSession();
  try {
    return await txn.withTransaction(async () => {
      const lease = await RecordingPlaybackSession.findOne({
        _id: studentId, lecture: lectureId, tokenHash,
      }).session(txn).lean();
      if (!lease || +lease.expiresAt <= +now) {
        throw conflict('SESSION_EXPIRED', 'Playback tracking expired or moved to another player.');
      }

      const lecture = await RecordedLecture.findById(lectureId).session(txn);
      if (!lecture || lecture.archivedAt || lecture.recordingStatus !== 'available' ||
          recordingMediaVersion(lecture) !== lease.mediaVersion) {
        throw conflict('RECORDING_CHANGED', 'The recording changed. Reopen the player to continue.');
      }

      const key = { lecture: lectureId, student: studentId };
      const previous = await LectureProgress.findOne(key).session(txn).lean();
      const { cursor, ranges } = applyPlaybackEvents(lease, events, +now - +lease.issuedAt);
      if (cursor.sequence === lease.sequence) {
        return { progress: previous, coverage: recordingCoverage(previous, lease.mediaVersion, lease.durationUs ?? null, lecture.attendanceThresholdPercent),
          acknowledgedSequence: lease.sequence };
      }

      // Updating the same lease document serializes other tabs, retries, and explicit handoffs.
      const updated = await RecordingPlaybackSession.updateOne(
        { _id: studentId, tokenHash, sequence: lease.sequence },
        { $set: { ...cursor, expiresAt: new Date(+now + leaseMs) } }, { session: txn }
      );
      if (updated.matchedCount !== 1) throw conflict('SESSION_EXPIRED', 'Playback tracking moved to another player.');

      const { fullVideoCompleted, ...totals } = recordingTotals(previous, ranges, lease.mediaVersion, lease.durationUs);
      const qualifies = lecture.attendanceThresholdPercent
        ? meetsAttendanceThreshold(totals.coveredContentUs ?? 0, lease.durationUs ?? 0, lecture.attendanceThresholdPercent)
        : fullVideoCompleted;
      const legacyClass = previous?.isCompleted && !previous.verifiedPlaybackProtocol && !lecture.fullVideoCreditRequired
        ? lecture.liveClass : undefined;
      const attendanceClass = previous?.attendanceClass ?? legacyClass ?? (qualifies ? lease.attendanceClass : undefined);
      const earnedAt = previous?.recordingAttendanceEarnedAt ?? (attendanceClass ||
        (qualifies && lecture.attendanceThresholdPercent) ? now : undefined);
      const progress = await LectureProgress.findOneAndUpdate(key, { $set: {
        ...totals,
        batch: lecture.batch,
        lastPosition: cursor.position,
        verifiedPlaybackProtocol: true,
        ...(ranges.length ? { lastWatchedAt: now } : {}),
        ...((totals.isCompleted && !previous?.isCompleted) ||
          (earnedAt && !previous?.recordingAttendanceEarnedAt) ||
          (attendanceClass && !previous?.attendanceClass) ? { attendanceRevisionAt: now } : {}),
        ...(attendanceClass ? { attendanceClass } : {}),
        ...(earnedAt ? { recordingAttendanceEarnedAt: earnedAt } : {}),
      } }, { session: txn, upsert: true, new: true, runValidators: true }).lean();

      return { progress, coverage: recordingCoverage(progress, lease.mediaVersion, lease.durationUs ?? null, lecture.attendanceThresholdPercent),
        acknowledgedSequence: cursor.sequence };
    });
  } finally {
    await txn.endSession();
  }
};
