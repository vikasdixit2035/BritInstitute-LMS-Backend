import { calculateAttendance } from '../services/attendanceCalculation.service';
import mongoose from 'mongoose';
import { Response } from 'express';

import { AuthRequest } from '../middleware/auth.middleware';
import { Attendance } from '../models/Attendance.model';
import { ILiveClass, LiveClass } from '../models/LiveClass.model';
import { finishedForAttendance } from '../services/attendanceScope.service';
import { loadAttendanceRoster } from '../services/attendanceRoster.service';
import { confirmedLiveAttendance } from '../services/zoomAttendanceSync.service';
import { User } from '../models/User.model';

export const saveManualAttendance = async (
  liveClass: ILiveClass, studentId: string, status: 'present' | 'absent',
  reason: string, actorId: string, evidence?: string, unresolvedOnly = false, knownLegacyEvidence = false,
  session?: mongoose.ClientSession, expectedVersion?: string | null,
) => {
  const liveClassId = String(liveClass._id);
  const now = new Date();
  const key = { liveClass: liveClassId, student: studentId };
  const query = Attendance.findOne(key);
  if (session) query.session(session);
  const existing = await query.lean();
  if (expectedVersion !== undefined && (existing?.updatedAt?.toISOString() ?? null) !== expectedVersion) return null;
  if (unresolvedOnly && existing && confirmedLiveAttendance(existing, knownLegacyEvidence)) return null;
  const previousLiveStatus = calculateAttendance([liveClass], existing ? [existing] : [],
    new Set<string>(), new Set(knownLegacyEvidence ? [liveClassId] : [])).rows[0].liveStatus;
  const previous = existing ? {
    status: existing.status, source: existing.attendanceSource, markedAt: existing.markedAt,
    reason: existing.manualReason, markedBy: existing.manuallyMarkedBy,
  } : undefined;

  return Attendance.findOneAndUpdate(
    {
      ...key,
      ...(existing ? { _id: existing._id, updatedAt: existing.updatedAt ?? null } : { _id: new mongoose.Types.ObjectId() }),
    },
    {
      $push: { manualCorrections: { status, reason, evidence, markedBy: actorId, markedAt: now, previous, previousLiveStatus } },
      $set: {
        batch: liveClass.batch,
        status,
        attendanceSource: 'manual',
        isManualOverride: true,
        manuallyMarkedBy: actorId,
        manualMarkedAt: now,
        manualReason: reason,
        ...(existing?.attendanceSource === 'recorded' && existing.status === 'present' ? { historicalRecordedCredit: true } : {}),
        markedAt: now,
      },
    },
    {
      new: true,
      upsert: !existing,
      session,
      runValidators: true,
    }
  );
};

export const refreshAttendanceReview = async (classId: string, roster: Set<string>, legacyDated?: Set<string>) => {
  const legacy = legacyDated?.size ? [{ status: 'absent', attendanceSource: { $ne: 'recorded' },
    student: { $in: [...legacyDated] } }] : [];
  const confirmed = await Attendance.find({
    liveClass: classId,
    $or: [{ isManualOverride: true }, { attendanceSource: { $in: ['manual', 'live'] } },
      { zoomVerifiedAbsentAt: { $exists: true } }, ...legacy],
  }).select('student').lean();
  const resolved = new Set(confirmed.map(row => String(row.student)));
  const unresolved = [...roster].filter(id => !resolved.has(id)).length;
  await LiveClass.updateOne({ _id: classId, zoomAttendanceSyncStatus: { $in: ['review', 'failed', 'pending'] } }, {
    $set: {
      zoomAttendanceUnresolvedCount: unresolved,
      ...(unresolved === 0 ? { zoomAttendanceSyncStatus: 'completed', zoomAttendanceFinalizedAt: new Date() } : {}),
    },
    ...(unresolved === 0 ? { $unset: { zoomAttendanceFailure: 1, zoomAttendanceNextAttemptAt: 1 } } : {}),
  });
};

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

    const {eligible: roster, dated} = await loadAttendanceRoster(liveClass);
    if (!roster.has(studentId)) {
      res.status(403).json({
        success: false,
        message: 'No enrollment or attendance evidence for this student and class',
      });
      return;
    }

    const attendance = await saveManualAttendance(liveClass, studentId, status, reason.trim(), req.user.id, undefined, false, dated.has(studentId));

    if (!attendance) {
      res.status(409).json({ success: false, message: 'Attendance changed. Reload the report before saving.' });
      return;
    }

    await refreshAttendanceReview(liveClassId, roster, liveClass.zoomAttendancePreviouslyCompleted
      ? dated : undefined);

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