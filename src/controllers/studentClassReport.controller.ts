import { Request, Response } from 'express';
import mongoose from 'mongoose';

import { Batch } from '../models/Batch.model';
import { LiveClass } from '../models/LiveClass.model';
import { Attendance } from '../models/Attendance.model';
import { RecordedLecture } from '../models/RecordedLecture.model';
import { LectureProgress } from '../models/LectureProgress.model';

const ukWeekdayFormatter = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/London',
  weekday: 'short',
});

const isUkWeekend = (date: Date): boolean => {
  const day = ukWeekdayFormatter.format(date);
  return day === 'Sat' || day === 'Sun';
};

export const getStudentClassReport = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const studentId = String(req.params.studentId || '');

    if (!mongoose.isValidObjectId(studentId)) {
      res.status(400).json({
        success: false,
        message: 'Invalid student ID',
      });
      return;
    }

    // Use the student's current batch memberships to scope the report.
    const batches = await Batch.find({
      students: studentId,
    })
      .select('_id')
      .lean();

    const batchIds = batches.map((batch) => batch._id);

    const classes = await LiveClass.find({
      batch: { $in: batchIds },
    })
      .select(
        '_id batch classNumber topic scheduledAt duration status ' +
          'zoomAttendanceSyncStatus'
      )
      .sort({ scheduledAt: -1 })
      .lean();

    const weekendClasses = classes.filter((cls) =>
      isUkWeekend(new Date(cls.scheduledAt))
    );

    const classIds = weekendClasses.map((cls) => cls._id);

    const [attendanceRecords, recordings] = await Promise.all([
      Attendance.find({
        student: studentId,
        liveClass: { $in: classIds },
      })
        .select('liveClass batch status attendanceSource markedAt')
        .lean(),

      RecordedLecture.find({
        liveClass: { $in: classIds },
      })
        .select('_id liveClass batch title recordingStatus')
        .lean(),
    ]);

    const recordingIds = recordings.map((recording) => recording._id);

    const progressRecords = await LectureProgress.find({
      student: studentId,
      lecture: { $in: recordingIds },
    })
      .select(
        'lecture batch watchDuration lastPosition isCompleted updatedAt'
      )
      .lean();

    const attendanceByClass = new Map(
      attendanceRecords.map((item) => [
        String(item.liveClass),
        item,
      ])
    );

    const recordingByClass = new Map(
      recordings
        .filter((item) => item.liveClass)
        .map((item) => [
          String(item.liveClass),
          item,
        ] as const)
    );

    const progressByLecture = new Map(
      progressRecords.map((item) => [
        String(item.lecture),
        item,
      ])
    );

    const rows = weekendClasses.map((cls) => {
      const classId = String(cls._id);
      const batchId = String(cls.batch);

      const attendanceCandidate = attendanceByClass.get(classId);
      const attendance =
        attendanceCandidate &&
        String(attendanceCandidate.batch) === batchId
          ? attendanceCandidate
          : undefined;

      const recordingCandidate = recordingByClass.get(classId);
      const recording =
        recordingCandidate &&
        String(recordingCandidate.batch) === batchId
          ? recordingCandidate
          : undefined;

      const progressCandidate = recording
        ? progressByLecture.get(String(recording._id))
        : undefined;

      const progress =
        progressCandidate &&
        String(progressCandidate.batch) === batchId
          ? progressCandidate
          : undefined;

      const syncStatus =
        cls.zoomAttendanceSyncStatus ?? 'unknown';

      const isPresent = attendance?.status === 'present';

      // Do not treat a cron-created absent record as a final
      // absence while Zoom attendance is unresolved.
      const reportStatus = isPresent
        ? 'present'
        : cls.status === 'ended' &&
            syncStatus === 'completed' &&
            attendance?.status === 'absent'
          ? 'absent'
          : 'unresolved';

      return {
        classId,
        batchId,
        classNumber: cls.classNumber,
        topic: cls.topic,
        scheduledAt: cls.scheduledAt,
        scheduledDurationMinutes: cls.duration,
        classStatus: cls.status,

        attendance: {
          status: reportStatus,
          storedStatus: attendance?.status ?? null,
          source: isPresent
            ? attendance?.attendanceSource ?? 'legacy'
            : null,
          markedAt: attendance?.markedAt ?? null,

          // One class can contribute at most one credit.
          credit: isPresent ? 1 : 0,
          zoomSyncStatus: syncStatus,
        },

        live: {
          // The current schemas do not store participant duration.
          verifiedDurationSeconds: null,
        },

        recording: recording
          ? {
              lectureId: String(recording._id),
              title: recording.title,
              status: recording.recordingStatus,

              // These are stored progress values, not independently
              // verified viewing telemetry.
              reportedWatchSeconds: progress?.watchDuration ?? null,
              lastPositionSeconds: progress?.lastPosition ?? null,
              isCompleted: progress?.isCompleted ?? null,
              progressUpdatedAt: progress?.updatedAt ?? null,
            }
          : null,
      };
    });

    res.status(200).json({
      success: true,
      report: {
        studentId,
        scope: 'current-batches-uk-weekends',
        summary: {
          totalClasses: rows.length,
          creditedClasses: rows.filter(
            (row) => row.attendance.credit === 1
          ).length,
          liveCredits: rows.filter(
            (row) => row.attendance.source === 'live'
          ).length,
          recordedCredits: rows.filter(
            (row) => row.attendance.source === 'recorded'
          ).length,
          legacyCredits: rows.filter(
            (row) => row.attendance.source === 'legacy'
          ).length,
          absentClasses: rows.filter(
            (row) => row.attendance.status === 'absent'
          ).length,
          unresolvedClasses: rows.filter(
            (row) => row.attendance.status === 'unresolved'
          ).length,
        },
        classes: rows,
      },
    });
  } catch (error) {
    console.error('Student class report error:', error);

    res.status(500).json({
      success: false,
      message: 'Unable to load student class report',
    });
  }
};