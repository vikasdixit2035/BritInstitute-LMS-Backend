import { loadAccess } from '../services/learnerAccess';
import { TEST_NOTIFICATION_LABEL } from '../utils/testNotificationLabel';
import { isCancelledClass } from '../services/attendanceScope.service';
import { NEW_ATTENDANCE_PERCENT } from '../services/attendancePolicy';
import { loadStudentAttendance, publicAttendanceRow } from '../services/attendanceCalculation.service';
import mongoose from 'mongoose';
import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { LiveClass } from '../models/LiveClass.model';
import { Attendance } from '../models/Attendance.model';
import { Batch } from '../models/Batch.model';
import { createZoomMeeting, updateZoomMeeting, ZoomApiError } from '../services/zoom.service';
import { syncRecordedLectureForLiveClass } from '../services/recordedLectureSync.service';
import { parseUkDateTime } from '../utils/ukTime';
import { User } from '../models/User.model';
import { config } from '../config/env';
import { archiveLiveClass } from '../services/attendanceArchive.service';
import { getStudentZoomLink } from '../services/zoomRegistration.service';

const sendLiveClassError = (res: Response, err: unknown, fallback: string): void => {
  if (err instanceof ZoomApiError) {
    res.status(err.status === 409 ? 409 : 502).json({ success: false, message: err.message });
    return;
  }

  res.status(500).json({ success: false, message: fallback });
};

const getScheduledEndAt = (cls: { scheduledAt: Date; duration: number }) =>
  new Date(cls.scheduledAt.getTime() + cls.duration * 60 * 1000);

const isExpiredScheduledClass = (cls: { status: string; scheduledAt: Date; duration: number }) =>
  cls.status === 'scheduled' && getScheduledEndAt(cls).getTime() < Date.now();

const expireScheduledClasses = async (classes: Array<{ _id: unknown; status: string; scheduledAt: Date; duration: number }>) => {
  const expiredIds = classes
    .filter(isExpiredScheduledClass)
    .map((cls) => String(cls._id));

  for (const id of expiredIds) {
    await autoMarkAbsent(id);
  }
};

export const createLiveClass = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { batch, classNumber, topic, scheduledAt, duration, testMode } = req.body;
    if (testMode !== undefined && (typeof testMode !== 'boolean' || req.user!.role !== 'superadmin')) {
      res.status(403).json({ success: false, message: 'Only Super Admins can set class test mode' });
      return;
    }
    if (!batch || !classNumber || !topic || !scheduledAt) {
      res.status(400).json({ success: false, message: 'All fields are required' });
      return;
    }

    if (!mongoose.isValidObjectId(batch) || !await Batch.exists({ _id: batch, isActive: true })) {
      res.status(400).json({ success: false, message: 'An active batch is required' });
      return;
    }

    const startTime = parseUkDateTime(scheduledAt);
    if (!startTime) {
      res.status(400).json({ success: false, message: 'Invalid scheduled date' });
      return;
    }

    const meetingDuration = Number(duration) || 60;
    const zoomMeeting = await createZoomMeeting({
      requireRegistration: config.zoom.registrationEnabled,
      topic: `${classNumber} - ${topic}`,
      startTime,
      duration: meetingDuration,
    });

    const liveClass = await LiveClass.create({
      attendanceThresholdPercent: NEW_ATTENDANCE_PERCENT,
      batch,
      classNumber,
      topic,
      meetingLink: zoomMeeting.join_url,
      zoomMeetingId: String(zoomMeeting.id),
      zoomMeetingUuid: zoomMeeting.uuid,
      zoomRegistrationEnabled: config.zoom.registrationEnabled,
      zoomStartUrl: zoomMeeting.start_url,
      scheduledAt: startTime,
      duration: meetingDuration,
      testMode: testMode === true || TEST_NOTIFICATION_LABEL.test(classNumber) || TEST_NOTIFICATION_LABEL.test(topic),
      createdBy: req.user!.id, status: 'scheduled',
    });
    await syncRecordedLectureForLiveClass(liveClass);
    res.status(201).json({ success: true, liveClass });
  } catch (err) {
    sendLiveClassError(res, err, 'Unable to create live class. Please try again.');
  }
};

export const getLiveClassesByBatch = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { batchId } = req.params;
    const liveClasses = await LiveClass.find({ batch: batchId, archivedAt: { $exists: false } })
      .populate('batch', 'name course')
      .populate('instructor', 'name username')
      .sort({ scheduledAt: -1 });
    await expireScheduledClasses(liveClasses);
    const refreshedLiveClasses = await LiveClass.find({ batch: batchId, archivedAt: { $exists: false } })
      .populate('batch', 'name course')
      .populate('instructor', 'name username')
      .sort({ scheduledAt: -1 });
    res.json({ success: true, liveClasses: refreshedLiveClasses });
  } catch (err) {
    sendLiveClassError(res, err, 'Unable to load live classes. Please try again.');
  }
};

export const getOngoingStudentClasses = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const batches = await Batch.find({ students: req.user!.id, isActive: true }).select('_id').lean();
    const access = await loadAccess(req.user!.id);
    const liveClasses = await LiveClass.find({
      batch: { $in: batches.map(batch => batch._id).filter(id => access.allows(id, 'live')) }, status: 'live', archivedAt: { $exists: false },
    }).select('classNumber topic scheduledAt duration status').sort({ startedAt: -1 }).lean();
    res.set('Cache-Control', 'private, no-store').json({ success: true, liveClasses });
  } catch (error) {
    sendLiveClassError(res, error, 'Unable to load ongoing classes');
  }
};

export const getStudentLiveClasses = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const scope = await loadStudentAttendance(req.user!.id);
    const batches = await Batch.find({ _id: { $in: scope.batchIds } }).select('name').lean();
    const batchNames = new Map(batches.map(batch => [String(batch._id), batch.name]));
    const access = await loadAccess(req.user!.id);
    const visible = scope.rows.filter(row => row.completed || row.cancelled ||
      (scope.currentIds.has(String(row.cls.batch)) && access.allows(row.cls.batch, 'live')));
    const liveClasses = visible.map(row => {
      const { zoomStartUrl, ...cls } = row.cls.toObject();
      const canJoin = access.allows(cls.batch, 'live') && scope.currentIds.has(String(row.cls.batch)) && !cls.archivedAt && !row.cancelled &&
        (cls.status === 'live' || (cls.status === 'scheduled' && !isExpiredScheduledClass(row.cls)));
      return {
        ...cls,
        status: row.cancelled ? 'cancelled' : cls.status,
        meetingLink: canJoin && !cls.zoomRegistrationEnabled && !(config.zoom.registrationEnabled && zoomStartUrl) ? cls.meetingLink : '',
        canJoin,
        attendance: row.cancelled || row.completed ? row.liveStatus : null,
        attendanceSource: row.record?.attendanceSource ?? null,
        isManualOverride: row.manual,
        classAttendance: publicAttendanceRow(row),
        batchName: batchNames.get(String(row.cls.batch)) ?? null,
      };
    });
    res.set('Cache-Control', 'private, no-store').json({ success: true, liveClasses, summary: scope.summary });
  } catch (err) {
    sendLiveClassError(
      res,
      err,
      'Unable to load your live classes. Please try again.'
    );
  }
};

export const getAllLiveClasses = async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const liveClasses = await LiveClass.find({ archivedAt: { $exists: false } })
      .populate({ path: 'batch', select: 'name course', populate: { path: 'course', select: 'title' } })
      .populate('instructor', 'name username')
      .sort({ scheduledAt: -1 });
    await expireScheduledClasses(liveClasses);
    const refreshedLiveClasses = await LiveClass.find({ archivedAt: { $exists: false } })
      .populate({ path: 'batch', select: 'name course', populate: { path: 'course', select: 'title' } })
      .populate('instructor', 'name username')
      .sort({ scheduledAt: -1 });
    res.json({ success: true, liveClasses: refreshedLiveClasses });
  } catch (err) {
    sendLiveClassError(res, err, 'Unable to load live classes. Please try again.');
  }
};

export const updateLiveClass = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const existing = await LiveClass.findById(req.params.id);
    if (!existing) {
      res.status(404).json({ success: false, message: 'Live class not found' });
      return;
    }

    if (existing.archivedAt || existing.status !== 'scheduled') {
      res.status(409).json({ success: false, message: 'Only active scheduled classes can be edited' });
      return;
    }

    const allowedUpdates: Partial<{
      batch: string;
      classNumber: string;
      topic: string;
      scheduledAt: Date;
      duration: number;
      meetingLink: string;
      instructor: string | null;
      status: 'scheduled' | 'live';
      testMode: true;
    }> = {};

    if (req.body.batch !== undefined) {
      if (!mongoose.isValidObjectId(req.body.batch) || !await Batch.exists({ _id: req.body.batch, isActive: true })) {
        res.status(400).json({ success: false, message: 'An active batch is required' });
        return;
      }
      if (String(existing.batch) !== req.body.batch &&
          (await Attendance.exists({ liveClass: existing._id }) || existing.zoomRegistrationEnabled)) {
        res.status(409).json({ success: false, message: 'Create a new class to change the batch for this meeting' });
        return;
      }
      allowedUpdates.batch = req.body.batch;
    }
    if (req.body.classNumber !== undefined) allowedUpdates.classNumber = req.body.classNumber;
    if (req.body.topic !== undefined) allowedUpdates.topic = req.body.topic;
    if ([existing.classNumber, existing.topic, allowedUpdates.classNumber, allowedUpdates.topic]
      .some(label => typeof label === 'string' && TEST_NOTIFICATION_LABEL.test(label))) {
      allowedUpdates.testMode = true;
    }
    if (req.body.scheduledAt !== undefined) {
      const startTime = parseUkDateTime(req.body.scheduledAt);
      if (!startTime) {
        res.status(400).json({ success: false, message: 'Invalid scheduled date' });
        return;
      }
      allowedUpdates.scheduledAt = startTime;
    }
    if (req.body.duration !== undefined) allowedUpdates.duration = Number(req.body.duration) || existing.duration;
    if (req.body.instructor !== undefined) allowedUpdates.instructor = req.body.instructor || null;
    if (existing.zoomMeetingId) {
      await updateZoomMeeting(existing.zoomMeetingId, {
        topic: `${allowedUpdates.classNumber || existing.classNumber} - ${allowedUpdates.topic || existing.topic}`,
        startTime: allowedUpdates.scheduledAt || existing.scheduledAt,
        duration: allowedUpdates.duration || existing.duration,
      });
    } else if (req.body.meetingLink !== undefined) {
      allowedUpdates.meetingLink = req.body.meetingLink;
    }

    const cls = await LiveClass.findOneAndUpdate({ _id: existing._id, status: 'scheduled', archivedAt: { $exists: false }, updatedAt: existing.updatedAt }, allowedUpdates, { new: true });
    if (!cls) {
      res.status(404).json({ success: false, message: 'Live class not found' });
      return;
    }
    await syncRecordedLectureForLiveClass(cls);
    res.json({ success: true, liveClass: cls });
  } catch (err) {
    sendLiveClassError(res, err, 'Unable to update live class. Please try again.');
  }
};

export const startLiveClass = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const cls = await LiveClass.findById(req.params.id);
    if (!cls) {
      res.status(404).json({ success: false, message: 'Live class not found' });
      return;
    }

    if (cls.archivedAt || cls.status === 'ended' || isCancelledClass(cls)) {
      res.status(400).json({ success: false, message: 'This class has already ended' });
      return;
    }

    if (!await Batch.exists({ _id: cls.batch, isActive: true })) {
      res.status(409).json({ success: false, message: 'This batch is inactive' });
      return;
    }

    if (isExpiredScheduledClass(cls)) {
      await autoMarkAbsent(String(cls._id));
      res.status(400).json({ success: false, message: 'This class schedule has already ended' });
      return;
    }

    const started = await LiveClass.findOneAndUpdate(
      { _id: cls._id, status: cls.status, archivedAt: { $exists: false }, updatedAt: cls.updatedAt },
      { $set: { status: 'live', startedAt: cls.startedAt ?? new Date() }, $unset: { endedAt: 1 } },
      { new: true }
    );
    if (!started) {
      res.status(409).json({ success: false, message: 'Class changed while starting. Reload and retry.' });
      return;
    }
    await syncRecordedLectureForLiveClass(started);
    res.json({ success: true, liveClass: started });
  } catch (err) {
    sendLiveClassError(res, err, 'Unable to start live class. Please try again.');
  }
};

export const endLiveClass = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {

  try {

    const cls = await LiveClass.findById(
      req.params.id
    );

    if (!cls) {
      res.status(404).json({
        success: false,
        message: 'Live class not found',
      });
      return;
    }

    if (cls.status === 'ended') {
      res.json({
        success: true,
        liveClass: cls,
      });
      return;
    }

    if (cls.status !== 'live') {
      res.status(409).json({
        success: false,
        message: 'Class must be started before ending',
      });
      return;
    }

    await autoMarkAbsent(
      String(cls._id),
      true
    );

    const updated = await LiveClass.findById(
      cls._id
    );

    if (!updated || updated.status !== 'ended') {
      res.status(409).json({
        success: false,
        message: 'Class status changed. Please retry.',
      });
      return;
    }

    res.json({
      success: true,
      liveClass: updated,
      message:
        'Class ended. Attendance verification pending.',
    });

  } catch (err) {

    sendLiveClassError(
      res,
      err,
      'Unable to end live class. Please try again.'
    );

  }
};

export const deleteLiveClass = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const cls = await LiveClass.findById(req.params.id);
    if (!cls) {
      res.status(404).json({ success: false, message: 'Live class not found' });
      return;
    }

    if (!await archiveLiveClass(String(cls._id))) {
      res.status(409).json({ success: false, message: 'End the class before archiving it' });
      return;
    }
    res.json({ success: true, message: 'Class archived. Attendance and recordings were preserved.' });
  } catch (err) {
    sendLiveClassError(res, err, 'Unable to delete live class. Please try again.');
  }
};

export const markAttend = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const { id } = req.params;
    const studentId = req.user?.id;

    if (!studentId || !mongoose.isValidObjectId(studentId)) {
      res.status(401).json({
        success: false,
        message: 'Authentication required',
      });
      return;
    }

    if (!mongoose.isValidObjectId(id)) {
      res.status(400).json({
        success: false,
        message: 'Invalid class ID',
      });
      return;
    }

    const cls = await LiveClass.findById(id);

    if (!cls) {
      res.status(404).json({
        success: false,
        message: 'Live class not found',
      });
      return;
    }

    const enrolled = await Batch.exists({
      _id: cls.batch,
      students: studentId,
      isActive: true,
    });

    if (!enrolled || !(await loadAccess(studentId)).allows(cls.batch, 'live')) {
      res.status(403).json({
        success: false,
        message: 'You are not enrolled in this class',
      });
      return;
    }

    const student = await User.findOne({
      _id: studentId,
      role: 'student',
      isActive: true,
    }).select('_id name email');

    if (!student) {
      res.status(403).json({
        success: false,
        message: 'Active student account not found',
      });
      return;
    }

    if (
      cls.archivedAt || cls.status === 'ended' || isCancelledClass(cls) ||
      isExpiredScheduledClass(cls)
    ) {
      res.status(400).json({
        success: false,
        message: 'This class has already finished',
      });
      return;
    }

    if (!cls.meetingLink) {
      res.status(409).json({
        success: false,
        message: 'Meeting link is not available',
      });
      return;
    }

    const attendance = await Attendance.findOne({
      liveClass: cls._id,
      student: studentId,
    });

    const link = await getStudentZoomLink(cls, student);
    let meetingLink: URL;
    try {
      meetingLink = new URL(link.trim());
      if (meetingLink.protocol !== 'https:' || meetingLink.username || meetingLink.password) throw new Error();
    } catch {
      res.status(409).json({ success: false, message: 'The class meeting link is invalid. Ask staff to check the link.' });
      return;
    }
    res.set('Cache-Control', 'private, no-store').json({ success: true, meetingLink: meetingLink.href, attendance });
  } catch (err) {
    sendLiveClassError(
      res,
      err,
      'Unable to join this class. Please try again.'
    );
  }
};
// Admin: view attendance for a class
export const getClassAttendance = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { classId } = req.params;
    const attendance = await Attendance.find({ liveClass: classId }).populate('student', 'name username');
    res.json({ success: true, attendance });
  } catch (err) {
    sendLiveClassError(res, err, 'Unable to load class attendance. Please try again.');
  }
};

// Student: get own attendance summary
export const getStudentAttendance = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const studentId = req.params.studentId || req.user!.id;
    const attendance = await Attendance.find({ student: studentId })
      .populate('liveClass', 'classNumber topic scheduledAt')
      .sort({ createdAt: -1 });
    const scope = await loadStudentAttendance(studentId);
    res.set('Cache-Control', 'private, no-store').json({
      success: true, attendance, summary: scope.summary, classes: scope.rows.map(publicAttendanceRow),
    });
  } catch (err) {
    sendLiveClassError(res, err, 'Unable to load attendance. Please try again.');
  }
};

// Background use: auto-mark absent after class ends
export const autoMarkAbsent = async (
  liveClassId: string,
  explicitlyEnded = false
): Promise<void> => {

  if (!mongoose.isValidObjectId(liveClassId)) {
    return;
  }

  const cls = await LiveClass.findById(liveClassId);

  if (!cls || cls.archivedAt || cls.status === 'ended' || isCancelledClass(cls)) {
    return;
  }

  const now = new Date();

  const scheduledStart =
    new Date(cls.scheduledAt).getTime();

  const scheduledEnd =
    scheduledStart + cls.duration * 60 * 1000;

  // Never close an upcoming class.
  if (now.getTime() < scheduledStart) {
    return;
  }

  // Zoom classes close through a verified past occurrence or explicit trainer action.
  if (!explicitlyEnded && (cls.zoomMeetingId || cls.meetingLink?.includes('zoom.us/'))) return;

  // Automatic expiry must never close a running class.
  if (!explicitlyEnded && cls.status === 'live') {
    return;
  }

  // Automatic expiry only after scheduled end.
  if (
    !explicitlyEnded &&
    now.getTime() < scheduledEnd
  ) {
    return;
  }

  // Explicit end requires a running class.
  if (
    explicitlyEnded &&
    cls.status !== 'live'
  ) {
    return;
  }

  // Atomic status update.
  const result = await LiveClass.updateOne(
    {
      _id: cls._id,
      status: cls.status,
      scheduledAt: cls.scheduledAt,
      duration: cls.duration,
      archivedAt: { $exists: false },
    },
    {
      $set: {
        status: 'ended',
        endedAt: now,
        zoomAttendanceSyncStatus: 'pending',
      },
    },
    {
      runValidators: true,
    }
  );

  if (result.modifiedCount === 0) {
    return;
  }

  // Do not create unverified absent records.
  // Zoom verification will determine attendance.

  console.log(
    `[Attendance] Class ${cls.classNumber} ended. ` +
    `Awaiting attendance verification.`
  );
};
