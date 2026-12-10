import { Response } from 'express';
import { isValidObjectId } from 'mongoose';

import { AuthRequest } from '../middleware/auth.middleware';
import { LiveClass } from '../models/LiveClass.model';
import { User } from '../models/User.model';
import { ZoomIdentity } from '../models/ZoomIdentity.model';
import { getAttendanceRoster } from '../services/attendanceRoster.service';
import { normalizeZoomEmail, normalizeZoomName } from '../services/zoomAttendanceSync.service';

export const getZoomAttendanceReview = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!isValidObjectId(req.params.id)) {
      res.status(400).json({ success: false, message: 'Invalid class ID' });
      return;
    }
    const cls = await LiveClass.findById(req.params.id).select(
      'zoomMeetingId zoomAttendanceSyncStatus zoomAttendanceFailure zoomAttendanceUnresolvedCount zoomAttendanceLastAttemptAt zoomAttendanceNextAttemptAt zoomAttendancePolicyAttempts +zoomAttendanceReview +zoomAttendanceLearnerReview'
    ).lean();
    if (!cls) {
      res.status(404).json({ success: false, message: 'Class not found' });
      return;
    }
    const { zoomMeetingId, ...review } = cls;
    res.set('Cache-Control', 'private, no-store').json({ success: true, review: {
      ...review, zoomAttendanceFailure: review.zoomAttendanceFailure ?? (!zoomMeetingId ? 'missing_meeting_id' : undefined),
    } });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to load Zoom attendance review' });
  }
};

export const verifyZoomIdentity = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { studentId, zoomName, zoomEmail } = req.body;
    const normalizedName = typeof zoomName === 'string' ? normalizeZoomName(zoomName) : '';
    const normalizedEmail = typeof zoomEmail === 'string' ? normalizeZoomEmail(zoomEmail) : '';
    if (!isValidObjectId(req.params.id) || typeof studentId !== 'string' || !isValidObjectId(studentId) ||
        !normalizedName || zoomName.length > 120 ||
        (normalizedEmail && (normalizedEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)))) {
      res.status(400).json({ success: false, message: 'Valid class, student and Zoom identity are required' });
      return;
    }
    const [cls, student] = await Promise.all([
      LiveClass.findById(req.params.id),
      User.exists({ _id: studentId, role: 'student' }),
    ]);
    if (!cls || !student || !cls.zoomMeetingId || !['ended', 'live'].includes(cls.status) ||
        !(await getAttendanceRoster(cls)).has(studentId)) {
      res.status(403).json({ success: false, message: 'No eligible student and Zoom class combination found' });
      return;
    }

    if (normalizedEmail && await User.exists({ role: 'student', _id: { $ne: studentId }, email: normalizedEmail })) {
      res.status(409).json({ success: false, message: 'This email is assigned to another LMS student' });
      return;
    }

    await ZoomIdentity.updateOne({ batch: cls.batch, normalizedName, student: studentId }, {
      $set: {
        zoomName: zoomName.trim(), isVerified: true,
        verifiedBy: req.user!.id, verifiedAt: new Date(),
        ...(normalizedEmail ? { normalizedEmail } : {}),
      },
    }, { upsert: true, runValidators: true });
    res.json({ success: true, message: 'Zoom identity verified. Queue a retry to recheck the class.' });
  } catch (error) {
    const conflict = (error as { code?: number }).code === 11000;
    res.status(conflict ? 409 : 500).json({
      success: false,
      message: conflict ? 'This Zoom name is already mapped to another student in the batch' : 'Unable to verify Zoom identity',
    });
  }
};

export const retryZoomAttendance = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!isValidObjectId(req.params.id)) {
      res.status(400).json({ success: false, message: 'Invalid class ID' });
      return;
    }
    const now = new Date();
    const result = await LiveClass.updateOne({
      _id: req.params.id,
      status: { $in: ['live', 'ended'] },
      zoomAttendanceSyncStatus: { $ne: 'completed' },
      zoomMeetingId: { $type: 'string', $ne: '' },
      $or: [{ zoomAttendanceLeaseUntil: { $exists: false } }, { zoomAttendanceLeaseUntil: { $lte: now } }],
    }, {
      $set: { zoomAttendanceSyncStatus: 'pending', zoomAttendanceNextAttemptAt: now, zoomAttendancePolicyAttempts: 0 },
      $unset: { zoomAttendanceFailure: 1 },
    });
    if (!result.matchedCount) {
      res.status(409).json({ success: false, message: 'Class is already resolved, syncing, or missing a Zoom meeting ID' });
      return;
    }
    res.status(202).json({ success: true, message: 'Zoom attendance retry queued' });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to queue Zoom attendance retry' });
  }
};
