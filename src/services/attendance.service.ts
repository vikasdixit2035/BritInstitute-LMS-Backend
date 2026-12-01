import mongoose from 'mongoose';

import {
  Attendance,
  AttendanceSource,
} from '../models/Attendance.model';

import { LiveClass } from '../models/LiveClass.model';
import { Batch } from '../models/Batch.model';

type VerifiedSource = Extract<
  AttendanceSource,
  'live' | 'recorded'
>;

interface CreditInput {
  liveClassId: string;
  studentId: string;
  source: VerifiedSource;
}

const isDuplicateKey = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  'code' in error &&
  (error as { code?: number }).code === 11000;

const validateIds = (
  liveClassId: string,
  studentId: string
): void => {
  if (
    !mongoose.isValidObjectId(liveClassId) ||
    !mongoose.isValidObjectId(studentId)
  ) {
    throw new Error('Invalid attendance identifiers');
  }
};

export const creditVerifiedAttendance = async ({
  liveClassId,
  studentId,
  source,
}: CreditInput) => {
  validateIds(liveClassId, studentId);

  if (source !== 'live' && source !== 'recorded') {
    throw new Error('Invalid attendance source');
  }

  const cls = await LiveClass.findById(liveClassId)
    .select('_id batch')
    .lean();

  if (!cls) {
    throw new Error('Live class not found');
  }

  const enrolled = await Batch.exists({
    _id: cls.batch,
    students: studentId,
  });

  if (!enrolled) {
    throw new Error('Student is not enrolled in this batch');
  }

  const key = {
    liveClass: cls._id,
    student: studentId,
  };

  await ensureAbsentAttendance(
    String(cls._id),
    studentId,
    String(cls.batch)
  );

  // Recorded lectures must not mark live attendance.
  // Recorded progress remains in LectureProgress.
  if (source === 'recorded') {
    return Attendance.findOne(key).orFail();
  }

  // Verified live attendance.
  // Never overwrite a manual correction.
  await Attendance.updateOne(
    {
      ...key,

      isManualOverride: { $ne: true },

      $or: [
        { status: 'absent' },
        { attendanceSource: 'recorded' },
        { attendanceSource: 'legacy' },
        { attendanceSource: { $exists: false } },
      ],
    },
    {
      $set: {
        status: 'present',
        attendanceSource: 'live',
        markedAt: new Date(),
      },
    },
    { runValidators: true }
  );

  return Attendance.findOne(key).orFail();
};

export const ensureAbsentAttendance = async (
  liveClassId: string,
  studentId: string,
  batchId: string
): Promise<void> => {
  validateIds(liveClassId, studentId);

  if (!mongoose.isValidObjectId(batchId)) {
    throw new Error('Invalid batch ID');
  }

  try {
    await Attendance.updateOne(
      {
        liveClass: liveClassId,
        student: studentId,
      },
      {
        $setOnInsert: {
          liveClass: liveClassId,
          student: studentId,
          batch: batchId,
          status: 'absent',
          markedAt: new Date(),
        },
      },
      {
        upsert: true,
        runValidators: true,
      }
    );
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
  }
};