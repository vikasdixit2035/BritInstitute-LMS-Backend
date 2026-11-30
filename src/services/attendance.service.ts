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

/**
 * INTERNAL SERVICE ONLY.
 *
 * Call this only after a trusted backend verifier has
 * established that the student qualified.
 *
 * Never expose source/qualification directly through
 * a student-controlled API.
 */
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

  const now = new Date();

  /*
   * Ensure the unique class/student record exists.
   * Concurrent webhook, recording and cron operations
   * can all reach this point.
   */
  try {
    await Attendance.updateOne(
      key,
      {
        $setOnInsert: {
          ...key,
          batch: cls.batch,
          status: 'absent',
          markedAt: now,
        },
      },
      { upsert: true, runValidators: true }
    );
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
  }

  /*
   * Atomic absent -> present transition.
   *
   * If another qualified source already made the record
   * present, this update does nothing.
   */
  await Attendance.updateOne(
    {
      ...key,
      status: 'absent',
    },
    {
      $set: {
        status: 'present',
        attendanceSource: source,
        markedAt: now,
      },
    },
    { runValidators: true }
  );

  const attendance = await Attendance.findOne(key);

  if (!attendance) {
    throw new Error('Attendance record could not be loaded');
  }

  return attendance;
};

/**
 * Creates an absent record only if none exists.
 * Never overwrites present attendance.
 */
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
      { upsert: true, runValidators: true }
    );
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
  }
};