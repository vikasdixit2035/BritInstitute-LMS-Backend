import { loadAccess } from '../services/learnerAccess';
import { randomUUID } from 'node:crypto';
import { NEW_ATTENDANCE_PERCENT } from '../services/attendancePolicy';
import mongoose from 'mongoose';
import { Response } from 'express';
import jwt from 'jsonwebtoken';
import { Readable } from 'stream';
import { AuthRequest } from '../middleware/auth.middleware';
import { RecordedLecture, VideoType } from '../models/RecordedLecture.model';
import { recordingCoverage } from '../services/recordingCoverage.service';
import { LectureProgress } from '../models/LectureProgress.model';
import { Batch } from '../models/Batch.model';
import { User } from '../models/User.model';
import { config } from '../config/env';
import { fetchZoomRecordingFile, ZoomApiError } from '../services/zoom.service';
import { syncPendingZoomRecordings, syncZoomRecordingForLiveClass } from '../services/recordedLectureSync.service';
import { LiveClass } from '../models/LiveClass.model';
import { getAttendanceRoster } from '../services/attendanceRoster.service';
import { finishedForAttendance } from '../services/attendanceScope.service';
import {
  parsePlaybackEvents, PlaybackProgressError, recordingMediaVersion, saveRecordingPlayback, startRecordingPlayback,
} from '../services/recordingProgress.service';
import { findLocalZoomRecording, isVideoStreamResponse } from '../services/recordingPlayback.service';

type RequestUser = NonNullable<AuthRequest['user']>;
type PlaybackMode = 'protected_stream' | 'blocked_external';
type StreamTokenPayload = {
  id: string;
  role: RequestUser['role'];
  username: string;
  lectureId: string;
  purpose: 'recorded-stream';
};

const staffRoles = ['teacher', 'admin', 'superadmin'];
const isDirectVideoUrl = (url: string) => /\.(mp4|webm|ogg)(?:$|[?#])/i.test(url);
const canTrackPlayback = (lecture: { recordingSource?: string; videoUrl: string }) =>
  lecture.recordingSource === 'zoom' || isDirectVideoUrl(lecture.videoUrl);
const streamableResponseHeaders = ['content-length', 'content-range', 'accept-ranges'] as const;
const videoTypes: VideoType[] = ['youtube', 'drive', 'google_meet', 'zoom', 'other'];

const getBearerToken = (req: AuthRequest): string | null => {
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) return authHeader.split(' ')[1];
  return typeof req.query.token === 'string' ? req.query.token : null;
};

const resolveRequestUser = async (req: AuthRequest): Promise<RequestUser | null> => {
  if (req.user) return req.user;

  const token = getBearerToken(req);
  if (!token) return null;

  try {
    const decoded = jwt.verify(token, config.jwtSecret) as RequestUser;
    const user = await User.findById(decoded.id);
    if (!user || !user.isActive) return null;
    return { id: decoded.id, role: user.role, username: user.username };
  } catch {
    return null;
  }
};

const resolveStreamTokenUser = async (req: AuthRequest): Promise<RequestUser | null> => {
  const token = typeof req.query.streamToken === 'string' ? req.query.streamToken : null;
  if (!token) return null;

  try {
    const decoded = jwt.verify(token, config.jwtSecret) as StreamTokenPayload;
    if (decoded.purpose !== 'recorded-stream' || decoded.lectureId !== req.params.id) return null;
    const user = await User.findById(decoded.id);
    if (!user || !user.isActive) return null;
    return { id: decoded.id, role: user.role, username: user.username };
  } catch {
    return null;
  }
};

const createStreamToken = (lectureId: string, user: RequestUser): string =>
  jwt.sign(
    {
      id: user.id,
      role: user.role,
      username: user.username,
      lectureId,
      purpose: 'recorded-stream',
    },
    config.jwtSecret,
    { expiresIn: '4h' }
  );

const canAccessLecture = async (lecture: { batch: unknown; archivedAt?: Date }, user: RequestUser): Promise<boolean> => {
  if (lecture.archivedAt) return false;
  if (staffRoles.includes(user.role)) return true;

  if (!(await loadAccess(user.id)).allows(lecture.batch, 'recordings')) return false;

  const batch = await Batch.exists({
    _id: lecture.batch,
    students: user.id,
    isActive: true,
  });

  return Boolean(batch);
};

const toClientLecture = (lecture: { toObject: () => any }) => {
  const data = lecture.toObject();
  const isZoomRecording = data.recordingSource === 'zoom';
  return {
    ...data,
    attendanceTrackingSupported: isZoomRecording || /\.mp4(?:$|[?#])/i.test(data.videoUrl),
    coveragePolicy: data.attendanceThresholdPercent ? 'verified_percentage' : 'full_video',
    isPlayable: !isZoomRecording || (data.recordingStatus === 'available' && Boolean(data.zoomDownloadUrl)),
  };
};

const toStudentLecture = (lecture: { toObject: () => any }) => {
  const data = toClientLecture(lecture);
  const isZoomRecording = data.recordingSource === 'zoom';
  const canUseProtectedStream = canTrackPlayback(data);
  const playbackMode: PlaybackMode = canUseProtectedStream ? 'protected_stream' : 'blocked_external';
  const shouldHideSourceUrl = canUseProtectedStream || data.recordingSource === 'zoom';

  const { zoomDownloadUrl, zoomShareUrl, zoomPlayUrl, ...studentData } = data;
  return {
    ...studentData,
    playbackMode,
    isPlayable: data.isPlayable && (canUseProtectedStream || data.recordingSource === 'manual'),
    videoUrl: shouldHideSourceUrl ? '' : data.videoUrl,
  };
};

const getVideoType = (value: unknown): VideoType => {
  const type = String(value || 'other');
  return videoTypes.includes(type as VideoType) ? type as VideoType : 'other';
};

const getCleanString = (value: unknown) => String(value || '').trim();

export const createRecordedLecture = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { batch, title, description, videoUrl, videoType, order, liveClassId } = req.body;
    if (!batch || !title || !videoUrl) {
      res.status(400).json({ success: false, message: 'Batch, title and videoUrl are required' });
      return;
    }
    if (liveClassId) {
      await validateRecordingClass(liveClassId, batch);
      if (await RecordedLecture.exists({ liveClass: liveClassId })) {
        throw new PlaybackProgressError(409, 'EXISTING_RECORDING', 'This class already has a recording. Update its existing recording to preserve progress.');
      }
    }
    const lecture = await RecordedLecture.create({
      attendanceThresholdPercent: NEW_ATTENDANCE_PERCENT,
      ...(liveClassId ? { liveClass: liveClassId, fullVideoCreditRequired: true } : {}),
      batch, title, description: description || '', videoUrl, videoType: videoType || 'other',
      recordingSource: 'manual',
      recordingStatus: 'available',
      order: order || 0, uploadedBy: req.user!.id,
    });
    res.status(201).json({ success: true, lecture });
  } catch (err) {
    sendRecordingError(res, err, 'Unable to create recording');
  }
};

export const getLecturesByBatch = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const lectures = await RecordedLecture.find({ batch: req.params.batchId, archivedAt: { $exists: false } }).sort({ order: 1, createdAt: -1 });
    res.json({ success: true, lectures: lectures.map(toClientLecture) });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err });
  }
};

export const getStudentLectures = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const batches = await Batch.find({ students: req.user!.id, isActive: true });
    const access = await loadAccess(req.user!.id);
    const batchIds = batches.map(b => b._id).filter(id => access.allows(id, 'recordings'));
    const lectures = await RecordedLecture.find({
      batch: { $in: batchIds },
      archivedAt: { $exists: false },
      $or: [
        { liveClass: { $exists: false } },
        { liveClass: null },
        { recordingSource: 'manual' },
        { recordingStatus: 'available' },
        { recordingSource: 'zoom', recordingStatus: 'pending' },
      ],
    })
      .populate('liveClass', 'status scheduledAt duration')
      .sort({ order: 1, createdAt: -1 });

    const now = Date.now();
    const visibleLectures = lectures.filter((lecture) => {
      if (lecture.recordingSource !== 'zoom' || lecture.recordingStatus === 'available') return true;

      const liveClass = lecture.liveClass as unknown as { status?: string; scheduledAt?: Date; duration?: number } | null;
      if (!liveClass) return false;

      const scheduledAt = liveClass.scheduledAt ? new Date(liveClass.scheduledAt).getTime() : 0;
      const duration = Number(liveClass.duration) || 0;
      const endedByTime = scheduledAt > 0 && scheduledAt + duration * 60 * 1000 < now;

      return liveClass.status === 'ended' || endedByTime;
    });

    const progress = await LectureProgress.find({
      student: req.user!.id, lecture: { $in: visibleLectures.map(lecture => lecture._id) },
    }).lean();
    const byLecture = new Map(progress.map(row => [String(row.lecture), row]));
    const enriched = visibleLectures.map(lecture => ({
      ...toStudentLecture(lecture),
      ...publicProgress(byLecture.get(String(lecture._id))),
      ...recordingCoverage(byLecture.get(String(lecture._id)), recordingMediaVersion(lecture), undefined, lecture.attendanceThresholdPercent),
    }));
    res.set('Cache-Control', 'private, no-store');
    res.json({ success: true, lectures: enriched });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err });
  }
};

const publicProgress = (progress?: {
  isCompleted: boolean; watchDuration: number; lastPosition: number; verifiedWatchSeconds: number;
  attendanceClass?: unknown; recordingAttendanceEarnedAt?: Date;
  _id?: unknown; lecture?: unknown; student?: unknown; batch?: unknown; createdAt?: Date; updatedAt?: Date;
} | null, includeMetadata = false) => ({
  ...(includeMetadata && progress ? {
    _id: progress._id, lecture: progress.lecture, student: progress.student, batch: progress.batch,
    createdAt: progress.createdAt, updatedAt: progress.updatedAt,
  } : {}),
  isCompleted: progress?.isCompleted ?? false,
  watchDuration: progress?.watchDuration ?? 0,
  lastPosition: progress?.lastPosition ?? 0,
  verifiedWatchSeconds: progress?.verifiedWatchSeconds ?? 0,
  attendanceClass: progress?.attendanceClass,
  recordingAttendanceEarnedAt: progress?.recordingAttendanceEarnedAt,
});

const sendRecordingError = (res: Response, error: unknown, fallback: string): void => {
  if (error instanceof PlaybackProgressError) {
    res.status(error.status).json({ success: false, code: error.code, message: error.message });
    return;
  }
  if ((error as { code?: number })?.code === 11000) {
    res.status(409).json({ success: false, message: 'A recording or playback record already exists. Refresh and retry.' });
    return;
  }
  res.status(500).json({ success: false, message: fallback });
};

const validateRecordingClass = async (classId: unknown, batchId: unknown) => {
  if (typeof classId !== 'string' || !mongoose.isValidObjectId(classId) ||
      !await LiveClass.exists({ _id: classId, batch: batchId, status: 'ended' })) {
    throw new PlaybackProgressError(400, 'INVALID_CLASS_LINK', 'Select a finished class from the recording’s batch.');
  }
};

const getTrackableLecture = async (req: AuthRequest) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    throw new PlaybackProgressError(400, 'INVALID_RECORDING', 'Invalid recording ID');
  }
  if (req.user?.role !== 'student') {
    throw new PlaybackProgressError(403, 'STUDENT_REQUIRED', 'Recording attendance requires a student account');
  }
  const lecture = await RecordedLecture.findById(req.params.id);
  if (!lecture) throw new PlaybackProgressError(404, 'RECORDING_MISSING', 'Lecture not found');
  if (!await canAccessLecture(lecture, req.user)) {
    throw new PlaybackProgressError(403, 'ACCESS_DENIED', 'You do not have access to this recorded lecture');
  }
  if (lecture.recordingStatus !== 'available') {
    throw new PlaybackProgressError(409, 'RECORDING_UNAVAILABLE', 'Recording unavailable');
  }
  if (!canTrackPlayback(lecture)) {
    throw new PlaybackProgressError(409, 'UNSUPPORTED_PLAYER', 'This player cannot verify attendance. Use an LMS-tracked recording.');
  }
  return lecture;
};

export const issuePlaybackSession = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const lecture = await getTrackableLecture(req);
    const student = req.user!.id;
    let attendanceClass: string | undefined;
    if (lecture.liveClass) {
      const cls = await LiveClass.findById(lecture.liveClass);
      if (cls && finishedForAttendance(cls) && String(cls.batch) === String(lecture.batch) &&
          (await getAttendanceRoster(cls)).has(student)) attendanceClass = String(cls._id);
    }
    const { progress, coverage, ...playback } = await startRecordingPlayback(student, lecture, attendanceClass, req.body?.takeOver === true);
    res.set('Cache-Control', 'private, no-store').json({
      success: true, ...playback, progress: { ...publicProgress(progress), ...coverage },
      attendanceEligible: Boolean(attendanceClass),
    });
  } catch (error) {
    sendRecordingError(res, error, 'Unable to start playback verification');
  }
};

export const updateProgress = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const lecture = await getTrackableLecture(req);
    const student = req.user!.id;
    const { playbackToken, events, playbackPosition } = req.body ?? {};
    if (typeof playbackToken === 'string' && /^[A-Za-z0-9_-]{43}$/.test(playbackToken)) {
      const { progress, coverage, acknowledgedSequence } = await saveRecordingPlayback(student, req.params.id, playbackToken, parsePlaybackEvents(events));
      res.set('Cache-Control', 'private, no-store').json({
        success: true, acknowledgedSequence, progress: { ...publicProgress(progress, true), ...coverage },
      });
      return;
    }
    if (playbackToken !== undefined || events !== undefined ||
        typeof playbackPosition !== 'number' || !Number.isFinite(playbackPosition) || playbackPosition < 0) {
      throw new PlaybackProgressError(400, 'INVALID_PROGRESS', 'Invalid playback progress');
    }

    // Older clients can still save a bookmark. Only a server-issued session can earn new watch credit.
    const key = { lecture: lecture._id, student };
    await LectureProgress.updateOne(key, { $setOnInsert: { batch: lecture.batch } }, { upsert: true });
    await LectureProgress.updateOne({ ...key, verifiedPlaybackProtocol: { $ne: true } }, {
      $set: { lastPosition: playbackPosition },
    });
    const progress = await LectureProgress.findOne(key).lean();
    res.set('Cache-Control', 'private, no-store').json({
      success: true, progress: { ...publicProgress(progress, true),
        ...recordingCoverage(progress, recordingMediaVersion(lecture), undefined, lecture.attendanceThresholdPercent) }, tracking: 'session_required',
    });
  } catch (error) {
    sendRecordingError(res, error, 'Unable to save playback progress');
  }
};

export const getAllLectures = async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const lectures = await RecordedLecture.find({ archivedAt: { $exists: false } }).populate('batch', 'name').sort({ createdAt: -1 });
    res.json({ success: true, lectures: lectures.map(toClientLecture) });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err });
  }
};

export const syncZoomRecordings = async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const result = await syncPendingZoomRecordings();
    res.json({
      success: true,
      message: `Checked ${result.checked} Zoom class${result.checked === 1 ? '' : 'es'} and imported ${result.imported} recording${result.imported === 1 ? '' : 's'}.`,
      ...result,
    });
  } catch (err) {
    const message = err instanceof ZoomApiError ? err.message : 'Unable to sync Zoom recordings';
    res.status(err instanceof ZoomApiError ? 502 : 500).json({ success: false, message });
  }
};

export const issueStreamToken = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    let lecture = await RecordedLecture.findById(req.params.id);
    if (!lecture) {
      res.status(404).json({ success: false, message: 'Lecture not found' });
      return;
    }

    const hasAccess = await canAccessLecture(lecture, req.user!);
    if (!hasAccess) {
      res.status(403).json({ success: false, message: 'You do not have access to this recorded lecture' });
      return;
    }

    if (lecture.recordingSource !== 'zoom' && lecture.videoType === 'zoom' && lecture.liveClass) {
      const liveClass = await LiveClass.findById(lecture.liveClass);
      if (liveClass) {
        await syncZoomRecordingForLiveClass(liveClass);
        lecture = await RecordedLecture.findById(req.params.id);
        if (!lecture) {
          res.status(404).json({ success: false, message: 'Lecture not found' });
          return;
        }
      }
    }

    const isStreamable = lecture.recordingSource === 'zoom' || isDirectVideoUrl(lecture.videoUrl);
    if (!isStreamable) {
      res.status(409).json({ success: false, message: 'This recording cannot be played in protected LMS mode.' });
      return;
    }

    res.json({ success: true, streamToken: createStreamToken(String(lecture._id), req.user!), expiresInSeconds: 14400 });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Unable to prepare protected playback' });
  }
};

export const streamLecture = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = await resolveStreamTokenUser(req);
    if (!user) {
      res.status(401).json({ success: false, message: 'Not authorized' });
      return;
    }

    const lecture = await RecordedLecture.findById(req.params.id);
    if (!lecture) {
      res.status(404).json({ success: false, message: 'Lecture not found' });
      return;
    }

    const hasAccess = await canAccessLecture(lecture, user);
    if (!hasAccess) {
      res.status(403).json({ success: false, message: 'You do not have access to this recorded lecture' });
      return;
    }

    if (lecture.recordingSource === 'zoom') {
      if (lecture.recordingStatus !== 'available') {
        res.status(409).json({ success: false, message: 'Zoom recording is still processing' });
        return;
      }

      const localRecording = await findLocalZoomRecording(lecture.zoomRecordingFileId);
      if (localRecording) {
        res.setHeader('Content-Type', 'video/mp4');
        res.setHeader('Content-Disposition', 'inline');
        res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        // Express handles byte ranges, HEAD requests and seeking for this file.
        res.sendFile(localRecording, { dotfiles: 'deny', lastModified: false, etag: false }, (error) => {
          if (!error || res.destroyed) return;
          if (res.headersSent) {
            res.destroy();
          } else {
            res.removeHeader('Content-Length');
            res.removeHeader('Content-Type');
            const status = (error as { status?: number }).status === 416 ? 416 : 502;
            if (status !== 416) res.removeHeader('Content-Range');
            res.status(status)
              .json({ success: false, message: 'Unable to stream the saved recording' });
          }
        });
        return;
      }

      if (!lecture.zoomDownloadUrl) {
        res.status(409).json({ success: false, message: 'Zoom recording is still processing' });
        return;
      }

      const zoomResponse = await fetchZoomRecordingFile(lecture.zoomDownloadUrl, req.headers.range);
      res.status(zoomResponse.status);

      for (const header of streamableResponseHeaders) {
        const value = zoomResponse.headers.get(header);
        if (value) res.setHeader(header, value);
      }
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Disposition', 'inline');
      res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

      if (!zoomResponse.body) {
        res.status(502).json({ success: false, message: 'Zoom recording stream is empty' });
        return;
      }

      Readable.fromWeb(zoomResponse.body as never).pipe(res);
      return;
    }

    if (!isDirectVideoUrl(lecture.videoUrl)) {
      res.status(409).json({
        success: false,
        message: 'This recording is hosted by an external provider and cannot be protected by LMS streaming.',
      });
      return;
    }

    const upstreamResponse = await fetch(lecture.videoUrl, {
      headers: req.headers.range ? { Range: req.headers.range } : undefined,
    });

    if ((!upstreamResponse.ok && upstreamResponse.status !== 206) || !isVideoStreamResponse(upstreamResponse)) {
      await upstreamResponse.body?.cancel();
      res.status(502).json({ success: false, message: 'Unable to stream recorded lecture' });
      return;
    }

    res.status(upstreamResponse.status);
    for (const header of streamableResponseHeaders) {
      const value = upstreamResponse.headers.get(header);
      if (value) res.setHeader(header, value);
    }
    res.setHeader('Content-Type', upstreamResponse.headers.get('content-type') || 'video/mp4');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Disposition', 'inline');
    res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    if (!upstreamResponse.body) {
      res.status(502).json({ success: false, message: 'Recording stream is empty' });
      return;
    }

    Readable.fromWeb(upstreamResponse.body as never).pipe(res);
  } catch (err) {
    const message = err instanceof ZoomApiError ? err.message : 'Unable to stream recorded lecture';
    res.status(err instanceof ZoomApiError ? 502 : 500).json({ success: false, message });
  }
};

export const updateLecture = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const lecture = await RecordedLecture.findById(req.params.id);
    if (!lecture) {
      res.status(404).json({ success: false, message: 'Lecture not found' });
      return;
    }

    if (lecture.archivedAt) {
      throw new PlaybackProgressError(409, 'RECORDING_ARCHIVED', 'Archived recordings are retained for attendance history.');
    }
    const batchId = req.body.batch ?? lecture.batch;
    if (String(batchId) !== String(lecture.batch) &&
        (lecture.liveClass || await LectureProgress.exists({ lecture: lecture._id }))) {
      throw new PlaybackProgressError(409, 'BATCH_LOCKED', 'This recording has a class link or student progress and must stay in its original batch.');
    }
    if (req.body.liveClassId !== undefined) {
      if (lecture.liveClass && String(lecture.liveClass) !== req.body.liveClassId) {
        throw new PlaybackProgressError(409, 'CLASS_LOCKED', 'The original class link cannot be changed.');
      }
      if (!lecture.liveClass && req.body.liveClassId) {
        await validateRecordingClass(req.body.liveClassId, batchId);
        lecture.liveClass = req.body.liveClassId;
        lecture.fullVideoCreditRequired = true;
      }
    }
    if (req.body.batch !== undefined) lecture.batch = req.body.batch;
    if (req.body.title !== undefined) {
      const title = getCleanString(req.body.title);
      if (!title) {
        res.status(400).json({ success: false, message: 'Lecture title is required' });
        return;
      }
      lecture.title = title;
    }
    if (req.body.description !== undefined) lecture.description = getCleanString(req.body.description);
    if (req.body.videoType !== undefined) lecture.videoType = getVideoType(req.body.videoType);
    if (req.body.order !== undefined) {
      const order = Number(req.body.order);
      lecture.order = Number.isFinite(order) ? order : 0;
    }

    if (req.body.videoUrl !== undefined) {
      const videoUrl = getCleanString(req.body.videoUrl);
      if (!videoUrl) {
        res.status(400).json({ success: false, message: 'Video URL is required' });
        return;
      }

      const replacingRecording = videoUrl !== lecture.videoUrl || req.body.replaceRecording === true;
      lecture.videoUrl = videoUrl;

      if (replacingRecording) {
        lecture.mediaRevision = randomUUID();
        lecture.recordingSource = 'manual';
        lecture.recordingStatus = 'available';
        lecture.zoomRecordingFileId = undefined;
        lecture.zoomRecordingMeetingId = undefined;
        lecture.zoomDownloadUrl = undefined;
        lecture.zoomPlayUrl = undefined;
        lecture.zoomShareUrl = undefined;
        lecture.recordingStartedAt = undefined;
        lecture.recordingCompletedAt = undefined;
      }
    }

    await lecture.save();
    res.json({ success: true, lecture: toClientLecture(lecture) });
  } catch (err) {
    sendRecordingError(res, err, 'Unable to update recording');
  }
};

export const deleteLecture = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const lecture = await RecordedLecture.findByIdAndUpdate(req.params.id, { $set: { archivedAt: new Date() } });
    if (!lecture) {
      res.status(404).json({ success: false, message: 'Lecture not found' });
      return;
    }
    res.json({ success: true, message: 'Lecture archived. Student progress was preserved.' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err });
  }
};
