import mongoose from 'mongoose';
import { Response } from 'express';

import { AuthRequest } from '../middleware/auth.middleware';
import { Attendance } from '../models/Attendance.model';
import { LiveClass } from '../models/LiveClass.model';
import { Batch } from '../models/Batch.model';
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

    if (
      liveClass.status === 'scheduled' ||
      liveClass.scheduledAt.getTime() > Date.now()
    ) {
      res.status(400).json({
        success: false,
        message: 'Attendance cannot be marked for an upcoming class',
      });
      return;
    }

    const enrolled = await Batch.exists({
      _id: liveClass.batch,
      students: studentId,
    });

    if (!enrolled) {
      res.status(403).json({
        success: false,
        message: 'Student does not belong to this batch',
      });
      return;
    }

    const now = new Date();

    const attendance = await Attendance.findOneAndUpdate(
      {
        liveClass: liveClassId,
        student: studentId,
      },
      {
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
        upsert: true,
        runValidators: true,
      }
    );

    res.status(200).json({
      success: true,
      message: 'Attendance updated successfully',
      attendance,
    });

  } catch (error) {
    console.error('Manual attendance update error:', error);

    res.status(500).json({
      success: false,
      message: 'Unable to update attendance',
    });
  }
};