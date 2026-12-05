import mongoose from 'mongoose';
import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { LiveClass } from '../models/LiveClass.model';
import { Attendance } from '../models/Attendance.model';
import { Batch } from '../models/Batch.model';
import { createZoomMeeting, deleteZoomMeeting, updateZoomMeeting, ZoomApiError } from '../services/zoom.service';
import { deleteRecordedLectureForLiveClass, syncRecordedLectureForLiveClass } from '../services/recordedLectureSync.service';
import { parseUkDateTime } from '../utils/ukTime';
import { User } from '../models/User.model';

const sendLiveClassError = (res: Response, err: unknown, fallback: string): void => {
  if (err instanceof ZoomApiError) {
    res.status(502).json({ success: false, message: err.message });
    return;
  }

  res.status(500).json({ success: false, message: fallback });
};

const getErrorMessage = (err: unknown, fallback: string): string => {
  if (err instanceof Error) return err.message;
  return fallback;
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
    const { batch, classNumber, topic, scheduledAt, duration } = req.body;
    if (!batch || !classNumber || !topic || !scheduledAt) {
      res.status(400).json({ success: false, message: 'All fields are required' });
      return;
    }

    const startTime = parseUkDateTime(scheduledAt);
    if (!startTime) {
      res.status(400).json({ success: false, message: 'Invalid scheduled date' });
      return;
    }

    const meetingDuration = Number(duration) || 60;
    const zoomMeeting = await createZoomMeeting({
      topic: `${classNumber} - ${topic}`,
      startTime,
      duration: meetingDuration,
    });

    const liveClass = await LiveClass.create({
      batch,
      classNumber,
      topic,
      meetingLink: zoomMeeting.join_url,
      zoomMeetingId: String(zoomMeeting.id),
      zoomMeetingUuid: zoomMeeting.uuid,
      zoomStartUrl: zoomMeeting.start_url,
      scheduledAt: startTime,
      duration: meetingDuration,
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
    const liveClasses = await LiveClass.find({ batch: batchId })
      .populate('batch', 'name course')
      .populate('instructor', 'name username')
      .sort({ scheduledAt: -1 });
    await expireScheduledClasses(liveClasses);
    const refreshedLiveClasses = await LiveClass.find({ batch: batchId })
      .populate('batch', 'name course')
      .populate('instructor', 'name username')
      .sort({ scheduledAt: -1 });
    res.json({ success: true, liveClasses: refreshedLiveClasses });
  } catch (err) {
    sendLiveClassError(res, err, 'Unable to load live classes. Please try again.');
  }
};

export const getStudentLiveClasses = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const studentId = req.user!.id;

    // Student ke active batches
    const batches = await Batch.find({
      students: studentId,
      isActive: true,
    });

    const batchIds = batches.map((batch) => batch._id);

    // Existing scheduled-class expiry behaviour preserve karein
    const liveClasses = await LiveClass.find({
      batch: { $in: batchIds },
    }).sort({ scheduledAt: -1 });

    await expireScheduledClasses(liveClasses);

    // Expiry ke baad updated class status load karein
    const currentLiveClasses = await LiveClass.find({
      batch: { $in: batchIds },
    }).sort({ scheduledAt: -1 });

    const enriched = await Promise.all(
      currentLiveClasses.map(async (cls) => {
        const att = await Attendance.findOne({
          liveClass: cls._id,
          student: studentId,
        });

        const liveClass = cls.toObject();

        // Student ko Zoom host start URL expose na karein
        delete liveClass.zoomStartUrl;

        // return {
        //   ...liveClass,

        //   // Existing frontend compatibility
        //   attendance: att?.status ?? null,

        //   // New field: live, recorded, legacy, ya null
        //   attendanceSource:
        //     att?.status === 'present'
        //       ? att.attendanceSource ?? 'legacy'
        //       : null,
        // };

//         return {
//   ...liveClass,
//   attendance: att?.status ?? null,
//   attendanceSource:
//     att?.status === 'present'
//       ? att.attendanceSource ?? 'legacy'
//       : null,
// };

let liveAttendance:
  | 'present'
  | 'absent'
  | 'unresolved'
  | null = null;

if (cls.status !== 'scheduled') {
  if (att?.isManualOverride === true) {
    liveAttendance = att.status;
  } else if (
    att?.status === 'present' &&
    att.attendanceSource === 'live'
  ) {
    liveAttendance = 'present';
  } else if (cls.status === 'ended') {
    liveAttendance =
      cls.zoomAttendanceSyncStatus === 'completed'
        ? 'absent'
        : 'unresolved';
  }
}

return {
  ...liveClass,
  attendance: liveAttendance,
  attendanceSource: att?.attendanceSource ?? null,
  isManualOverride: att?.isManualOverride ?? false,
};
      })
    );

    res.json({
      success: true,
      liveClasses: enriched,
    });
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
    const liveClasses = await LiveClass.find()
      .populate({ path: 'batch', select: 'name course', populate: { path: 'course', select: 'title' } })
      .populate('instructor', 'name username')
      .sort({ scheduledAt: -1 });
    await expireScheduledClasses(liveClasses);
    const refreshedLiveClasses = await LiveClass.find()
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

    const allowedUpdates: Partial<{
      batch: string;
      classNumber: string;
      topic: string;
      scheduledAt: Date;
      duration: number;
      meetingLink: string;
      instructor: string | null;
      status: 'scheduled' | 'live';
    }> = {};

    if (req.body.batch !== undefined) allowedUpdates.batch = req.body.batch;
    if (req.body.classNumber !== undefined) allowedUpdates.classNumber = req.body.classNumber;
    if (req.body.topic !== undefined) allowedUpdates.topic = req.body.topic;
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
    if (existing.status === 'ended' && (req.body.scheduledAt !== undefined || req.body.duration !== undefined)) {
      allowedUpdates.status = 'scheduled';
    }

    if (existing.zoomMeetingId) {
      await updateZoomMeeting(existing.zoomMeetingId, {
        topic: `${allowedUpdates.classNumber || existing.classNumber} - ${allowedUpdates.topic || existing.topic}`,
        startTime: allowedUpdates.scheduledAt || existing.scheduledAt,
        duration: allowedUpdates.duration || existing.duration,
      });
    } else if (req.body.meetingLink !== undefined) {
      allowedUpdates.meetingLink = req.body.meetingLink;
    }

    const cls = await LiveClass.findByIdAndUpdate(req.params.id, allowedUpdates, { new: true });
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

    if (cls.status === 'ended') {
      res.status(400).json({ success: false, message: 'This class has already ended' });
      return;
    }

    if (isExpiredScheduledClass(cls)) {
      await autoMarkAbsent(String(cls._id));
      res.status(400).json({ success: false, message: 'This class schedule has already ended' });
      return;
    }

    cls.status = 'live';
    cls.startedAt = cls.startedAt || new Date();
    cls.endedAt = undefined;
    await cls.save();
    await syncRecordedLectureForLiveClass(cls);

    res.json({ success: true, liveClass: cls });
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

    let warning: string | undefined;
    if (cls.zoomMeetingId) {
      try {
        await deleteZoomMeeting(cls.zoomMeetingId);
      } catch (err) {
        warning = getErrorMessage(err, 'The Zoom meeting could not be deleted.');
        console.warn(`Zoom cleanup failed for live class ${cls._id}: ${warning}`);
      }
    }

    await cls.deleteOne();
    await deleteRecordedLectureForLiveClass(String(cls._id));
    res.json({
      success: true,
      message: warning ? 'Live class deleted from LMS. Zoom cleanup needs attention.' : 'Live class deleted',
      warning,
    });
  } catch (err) {
    sendLiveClassError(res, err, 'Unable to delete live class. Please try again.');
  }
};

// Student joins — mark as present
// export const autoMarkAbsent = async (
//   liveClassId: string
// ): Promise<void> => {
//   const cls = await LiveClass.findById(liveClassId);

//   if (!cls) return;

//   const batch = await Batch.findById(cls.batch)
//     .populate('students', '_id isActive');

//   if (batch) {
//     const students = batch.students as unknown as Array<{
//       _id: mongoose.Types.ObjectId;
//       isActive?: boolean;
//     } | null>;

//     for (const student of students) {
//       if (!student || student.isActive !== true) continue;

//       await ensureAbsentAttendance(
//         String(cls._id),
//         String(student._id),
//         String(cls.batch)
//       );
//     }
//   }

//   await LiveClass.updateOne(
//     {
//       _id: cls._id,
//       status: { $ne: 'ended' },
//     },
//     {
//       $set: {
//         status: 'ended',
//         endedAt: new Date(),
//       },
//     }
//   );
// };

// Student joins a class; attendance is not credited on click.
// export const markAttend = async (
//   req: AuthRequest,
//   res: Response
// ): Promise<void> => {
//   try {
//     const { id } = req.params;
//     const studentId = req.user!.id;

//     if (!mongoose.isValidObjectId(id)) {
//       res.status(400).json({
//         success: false,
//         message: 'Invalid class ID',
//       });
//       return;
//     }

//     const cls = await LiveClass.findById(id);

//     if (!cls) {
//       res.status(404).json({
//         success: false,
//         message: 'Live class not found',
//       });
//       return;
//     }

//     const enrolled = await Batch.exists({
//       _id: cls.batch,
//       students: studentId,
//       isActive: true,
//     });

//     if (!enrolled) {
//       res.status(403).json({
//         success: false,
//         message: 'You are not enrolled in this class',
//       });
//       return;
//     }

//     if (
//       cls.status === 'ended' ||
//       isExpiredScheduledClass(cls)
//     ) {
//       res.status(400).json({
//         success: false,
//         message: 'This class has already finished',
//       });
//       return;
//     }

//     if (!cls.meetingLink) {
//       res.status(409).json({
//         success: false,
//         message: 'Meeting link is not available',
//       });
//       return;
//     }

//     const attendance = await Attendance.findOne({
//       liveClass: cls._id,
//       student: studentId,
//     });

//     res.json({
//       success: true,
//       meetingLink: cls.meetingLink,
//       attendance,
//     });
//   } catch (err) {
//     sendLiveClassError(
//       res,
//       err,
//       'Unable to join this class. Please try again.'
//     );
//   }
// };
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

    if (!enrolled) {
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
    }).select('_id');

    if (!student) {
      res.status(403).json({
        success: false,
        message: 'Active student account not found',
      });
      return;
    }

    if (
      cls.status === 'ended' ||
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

    res.json({
      success: true,
      meetingLink: cls.meetingLink,
      attendance,
    });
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
    res.json({ success: true, attendance });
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

  if (!cls || cls.status === 'ended') {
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
