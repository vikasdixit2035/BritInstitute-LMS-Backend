import mongoose from 'mongoose';
import { Response } from 'express';

import { AuthRequest } from '../middleware/auth.middleware';
import { Attendance } from '../models/Attendance.model';
import { LiveClass } from '../models/LiveClass.model';
import { finishedForAttendance } from '../services/attendanceScope.service';
import { getAttendanceRoster } from '../services/attendanceRoster.service';
import { User } from '../models/User.model';

export const updateManualAttendance = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    if (req.user?.role !== 'superadmin') {
      res.status(403).json({
        success: false,
        message: 'Super Admin access required',
      });
      return;
    }

    const studentId = String(req.params.studentId);
    const liveClassId = String(req.params.liveClassId);

    const { status, reason } = req.body;

    if (
      !mongoose.isValidObjectId(studentId) ||
      !mongoose.isValidObjectId(liveClassId)
    ) {
      res.status(400).json({
        success: false,
        message: 'Invalid student or class ID',
      });
      return;
    }

    if (status !== 'present' && status !== 'absent') {
      res.status(400).json({
        success: false,
        message: 'Status must be present or absent',
      });
      return;
    }

    if (
      typeof reason !== 'string' ||
      !reason.trim() ||
      reason.length > 500
    ) {
      res.status(400).json({
        success: false,
        message: 'A valid correction reason is required',
      });
      return;
    }

    const student = await User.findOne({
      _id: studentId,
      role: 'student',
    }).select('_id');

    if (!student) {
      res.status(404).json({
        success: false,
        message: 'Student not found',
      });
      return;
    }

    const liveClass = await LiveClass.findById(liveClassId);

    if (!liveClass) {
      res.status(404).json({
        success: false,
        message: 'Class not found',
      });
      return;
    }

    if (!finishedForAttendance(liveClass)) {
      res.status(400).json({
        success: false,
        message: 'Attendance can only be corrected for a finished class',
      });
      return;
    }

    const roster = await getAttendanceRoster(liveClass);
    if (!roster.has(studentId)) {
      res.status(403).json({
        success: false,
        message: 'No enrollment or attendance evidence for this student and class',
      });
      return;
    }

    const now = new Date();
    const key = { liveClass: liveClassId, student: studentId };
    const existing = await Attendance.findOne(key).lean();
    const previous = existing ? {
      status: existing.status, source: existing.attendanceSource, markedAt: existing.markedAt,
      reason: existing.manualReason, markedBy: existing.manuallyMarkedBy,
    } : undefined;

    const attendance = await Attendance.findOneAndUpdate(
      {
        ...key,
        ...(existing ? { _id: existing._id, updatedAt: existing.updatedAt ?? null } : { _id: new mongoose.Types.ObjectId() }),
      },
      {
        $push: { manualCorrections: { status, reason: reason.trim(), markedBy: req.user.id, markedAt: now, previous } },
        $set: {
          batch: liveClass.batch,
          status,
          attendanceSource: 'manual',
          isManualOverride: true,
          manuallyMarkedBy: req.user.id,
          manualMarkedAt: now,
          manualReason: reason.trim(),
          markedAt: now,
        },
      },
      {
        new: true,
        upsert: !existing,
        runValidators: true,
      }
    );

    if (!attendance) {
      res.status(409).json({ success: false, message: 'Attendance changed. Reload the report before saving.' });
      return;
    }

    const confirmed = await Attendance.find({
      liveClass: liveClassId,
      $or: [{ isManualOverride: true }, { attendanceSource: 'manual' }, { status: 'present', attendanceSource: 'live' }],
    }).select('student').lean();
    const resolved = new Set(confirmed.map(row => String(row.student)));
    const unresolved = [...roster].filter(id => !resolved.has(id)).length;
    await LiveClass.updateOne({ _id: liveClassId, zoomAttendanceSyncStatus: 'review' }, {
      $set: {
        zoomAttendanceUnresolvedCount: unresolved,
        ...(unresolved === 0 ? { zoomAttendanceSyncStatus: 'completed' } : {}),
      },
      ...(unresolved === 0 ? { $unset: { zoomAttendanceFailure: 1 } } : {}),
    });

    res.status(200).json({
      success: true,
      message: 'Attendance updated successfully',
      attendance,
    });

  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      res.status(409).json({ success: false, message: 'Attendance changed. Reload the report before saving.' });
      return;
    }
    console.error('Manual attendance update error:', error);

    res.status(500).json({
      success: false,
      message: 'Unable to update attendance',
    });
  }
};