
import { Request, Response } from 'express';
import mongoose from 'mongoose';

import { Batch } from '../models/Batch.model';
import { LiveClass } from '../models/LiveClass.model';
import { Attendance } from '../models/Attendance.model';
import { RecordedLecture } from '../models/RecordedLecture.model';
import { LectureProgress } from '../models/LectureProgress.model';
import { User } from '../models/User.model';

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

    const student = await User.findOne({
      _id: studentId,
      role: 'student',
    })
      .select('_id name username')
      .lean();

    if (!student) {
      res.status(404).json({
        success: false,
        message: 'Student not found',
      });
      return;
    }

    // const batches = await Batch.find({
    //   students: studentId,
    // })
    //   .select('_id name')
    //   .lean();

    // const batchIds = batches.map(batch => batch._id);

    // Fetch current and historical batch information
const [
  currentBatches,
  attendanceBatchIds,
  progressBatchIds,
  historicalClassIds,
  historicalLectureIds,
] = await Promise.all([
  Batch.find({
    students: studentId,
  })
    .select('_id name')
    .lean(),

  Attendance.distinct('batch', {
    student: studentId,
  }),

  LectureProgress.distinct('batch', {
    student: studentId,
  }),

  Attendance.distinct('liveClass', {
    student: studentId,
  }),

  LectureProgress.distinct('lecture', {
    student: studentId,
  }),
]);

const currentBatchIds = currentBatches.map(
  batch => batch._id
);

// Fetch historical recordings to identify linked classes
const historicalRecordings = await RecordedLecture.find({
  _id: { $in: historicalLectureIds },
})
  .select('_id batch liveClass')
  .lean();

// Combine all current and previous batch IDs
const allBatchIds = [
  ...new Set([
    ...currentBatchIds.map(id => String(id)),
    ...attendanceBatchIds.map(id => String(id)),
    ...progressBatchIds.map(id => String(id)),
    ...historicalRecordings.map(item => String(item.batch)),
  ]),
].filter(id => mongoose.isValidObjectId(id));

const batches = await Batch.find({
  _id: { $in: allBatchIds },
})
  .select('_id name')
  .lean();

const batchIds = batches.map(batch => batch._id);

const eligibleHistoricalClassIds = [
  ...new Set([
    ...historicalClassIds.map(id => String(id)),
    ...historicalRecordings
      .filter(item => item.liveClass)
      .map(item => String(item.liveClass)),
  ]),
];

    // const classes = await LiveClass.find({
    //   batch: { $in: batchIds },
    // })

    const classes = await LiveClass.find({
  $or: [
    {
      batch: { $in: currentBatchIds },
    },
    {
      _id: { $in: eligibleHistoricalClassIds },
      batch: { $in: batchIds },
    },
  ],
})
      .select(
        '_id batch classNumber topic scheduledAt duration status zoomAttendanceSyncStatus'
      )
      .sort({ scheduledAt: -1 })
      .lean();

    const classIds = classes.map(cls => cls._id);

    const [attendanceRecords, recordings] = await Promise.all([
      Attendance.find({
        student: studentId,
        liveClass: { $in: classIds },
      }).lean(),

      // RecordedLecture.find({
      //   batch: { $in: batchIds },
      // })

      RecordedLecture.find({
  $or: [
    {
      batch: { $in: currentBatchIds },
    },
    {
      _id: { $in: historicalLectureIds },
      batch: { $in: batchIds },
    },
    {
      liveClass: { $in: classIds },
      batch: { $in: batchIds },
    },
  ],
})
        .select(
          '_id liveClass batch title recordingStatus recordingStartedAt recordingCompletedAt'
        )
        .lean(),
    ]);

    const recordingIds = recordings.map(item => item._id);

    const progressRecords = await LectureProgress.find({
      student: studentId,
      lecture: { $in: recordingIds },
    }).lean();

    const attendanceByClass = new Map(
      attendanceRecords.map(item => [
        `${item.batch}:${item.liveClass}`,
        item,
      ])
    );

    const recordingByClass = new Map(
      recordings
        .filter(item => item.liveClass)
        .map(item => [
          `${item.batch}:${item.liveClass}`,
          item,
        ] as const)
    );

    const progressByLecture = new Map(
      progressRecords.map(item => [
        `${item.batch}:${item.lecture}`,
        item,
      ])
    );

    const batchNames = new Map(
      batches.map(batch => [
        String(batch._id),
        batch.name,
      ])
    );

    const rows = classes.map(cls => {
      const classId = String(cls._id);
      const batchId = String(cls.batch);

     const key = `${batchId}:${classId}` as const;

      const attendance = attendanceByClass.get(key);
      const recording = recordingByClass.get(key);

      const progress = recording
        ? progressByLecture.get(
            `${batchId}:${recording._id}`
          )
        : undefined;

      const isUpcoming =
        cls.status === 'scheduled' &&
        new Date(cls.scheduledAt).getTime() > Date.now();

      const isEnded = cls.status === 'ended';

      let liveStatus:
        | 'present'
        | 'absent'
        | 'pending'
        | 'unresolved' = 'unresolved';

      // if (isUpcoming) {
      //   liveStatus = 'pending';
      // } else if (attendance?.isManualOverride) {
      //   liveStatus = attendance.status;
      // } else if (
      //   attendance?.status === 'present' &&
      //   attendance.attendanceSource === 'live'
      // ) {
      //   liveStatus = 'present';
      // } else if (
      //   isEnded &&
      //   cls.zoomAttendanceSyncStatus === 'completed'
      // ) {
      //   liveStatus = 'absent';
      // }
      if (isUpcoming) {
  liveStatus = 'pending';
} else if (attendance?.isManualOverride) {
  liveStatus = attendance.status;
} else if (attendance?.attendanceSource === 'recorded') {
  liveStatus = 'unresolved';
} else if (attendance?.status === 'present') {
  liveStatus = 'present';
} else if (attendance?.status === 'absent') {
  liveStatus = 'absent';
} else {
  liveStatus = 'unresolved';
}

      let recordedStatus:
        | 'completed'
        | 'in_progress'
        | 'not_watched'
        | 'not_available' = 'not_available';

      if (recording?.recordingStatus === 'available') {
        if (progress?.isCompleted) {
          recordedStatus = 'completed';
        } else if (
          (progress?.watchDuration ?? 0) > 0 ||
          (progress?.lastPosition ?? 0) > 0
        ) {
          recordedStatus = 'in_progress';
        } else {
          recordedStatus = 'not_watched';
        }
      }

      const livePresent = liveStatus === 'present';

      const recordedCompleted =
        recordedStatus === 'completed';

      const covered =
        !isUpcoming && (livePresent || recordedCompleted);

      return {
        classId,
        batchId,
        batchName: batchNames.get(batchId) || '',
        classNumber: cls.classNumber,
        topic: cls.topic,
        scheduledAt: cls.scheduledAt,
        scheduledDurationMinutes: cls.duration,
        classStatus: cls.status,
        isUpcoming,

        attendance: {
          status: liveStatus,
          storedStatus: attendance?.status ?? null,
          source: attendance?.attendanceSource ?? null,
          markedAt: attendance?.markedAt ?? null,
          credit: livePresent ? 1 : 0,

          isManualOverride:
            attendance?.isManualOverride ?? false,

          manualReason:
            attendance?.manualReason ?? null,

          manualMarkedAt:
            attendance?.manualMarkedAt ?? null,

          zoomSyncStatus:
            cls.zoomAttendanceSyncStatus ?? 'unknown',
        },

        live: {
          status: liveStatus,
          verifiedDurationSeconds: null,

          canEdit:
            !isUpcoming && cls.status !== 'scheduled',
        },

        recording: recording
          ? {
              lectureId: String(recording._id),
              title: recording.title,
              status: recording.recordingStatus,
              viewingStatus: recordedStatus,

              reportedWatchSeconds:
                progress?.watchDuration ?? 0,

              lastPositionSeconds:
                progress?.lastPosition ?? 0,

              isCompleted: recordedCompleted,

              progressUpdatedAt:
                progress?.updatedAt ?? null,
            }
          : null,

        overallCoverage: covered
          ? 'completed'
          : isUpcoming
            ? 'pending'
            : 'incomplete',
      };
    });

    const recordingDetails = recordings.map(recording => {
      const progress = progressByLecture.get(
        `${recording.batch}:${recording._id}`
      );

      const available =
        recording.recordingStatus === 'available';

      return {
        lectureId: String(recording._id),
        classId: recording.liveClass
          ? String(recording.liveClass)
          : null,
        batchId: String(recording.batch),
        title: recording.title,

        status: !available
          ? 'not_available'
          : progress?.isCompleted
            ? 'completed'
            : (progress?.watchDuration ?? 0) > 0 ||
                (progress?.lastPosition ?? 0) > 0
              ? 'in_progress'
              : 'not_watched',

        watchDuration: progress?.watchDuration ?? 0,
        lastPosition: progress?.lastPosition ?? 0,
        lastProgressUpdate: progress?.updatedAt ?? null,
      };
    });

    const conductedClasses = rows.filter(
      row => row.classStatus === 'ended' && !row.isUpcoming
    );

    const liveAttended = conductedClasses.filter(
      row => row.live.status === 'present'
    ).length;

    const liveAbsent = conductedClasses.filter(
      row => row.live.status === 'absent'
    ).length;

    const recordedCompleted = recordingDetails.filter(
      item => item.status === 'completed'
    ).length;

    const recordedInProgress = recordingDetails.filter(
      item => item.status === 'in_progress'
    ).length;

    const recordedNotWatched = recordingDetails.filter(
      item => item.status === 'not_watched'
    ).length;

    const coveredClasses = conductedClasses.filter(
      row => row.overallCoverage === 'completed'
    ).length;

    const totalWatchSeconds = recordingDetails.reduce(
      (sum, item) => sum + item.watchDuration,
      0
    );

    const totalConducted = conductedClasses.length;

    const percentage = (count: number) =>
      totalConducted > 0
        ? Number(((count / totalConducted) * 100).toFixed(2))
        : 0;

    res.status(200).json({
      success: true,

      report: {
        studentId,
        student,
        batches,

       scope: 'current-and-historical-batches',

        summary: {
          totalClasses: rows.length,

          totalConductedClasses: totalConducted,

          upcomingClasses: rows.filter(
            row => row.isUpcoming
          ).length,

          liveAttended,
          liveAbsent,

          liveAttendancePercentage:
            percentage(liveAttended),

          totalRecordedLectures:
            recordingDetails.length,

          availableRecordedLectures:
            recordingDetails.filter(
              item => item.status !== 'not_available'
            ).length,

          recordedCompleted,
          recordedInProgress,
          recordedNotWatched,

          totalWatchSeconds,
          coveredClasses,

          overallCoveragePercentage:
            percentage(coveredClasses),

          manualAttendanceCount: rows.filter(
            row => row.attendance.isManualOverride
          ).length,

          // Existing frontend compatibility fields.
          creditedClasses: coveredClasses,
          liveCredits: liveAttended,

          recordedCredits: conductedClasses.filter(
            row =>
              row.live.status !== 'present' &&
              row.recording?.isCompleted
          ).length,

          legacyCredits: rows.filter(
            row =>
              row.attendance.storedStatus === 'present' &&
              (
                row.attendance.source === 'legacy' ||
                row.attendance.source === null
              )
          ).length,

          absentClasses: liveAbsent,

          unresolvedClasses: rows.filter(
            row => row.live.status === 'unresolved'
          ).length,
        },

        classes: rows,
        recordings: recordingDetails,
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
