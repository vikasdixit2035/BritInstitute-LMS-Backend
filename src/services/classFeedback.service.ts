import { ClassFeedback } from '../models/ClassFeedback.model';
import { ILiveClass, LiveClass } from '../models/LiveClass.model';
import { Batch } from '../models/Batch.model';
import { config } from '../config/env';
import { BatchEnrollment } from '../models/BatchEnrollment.model';
import { TEST_NOTIFICATION_LABEL } from '../utils/testNotificationLabel';
import { enrollmentCovers } from './attendanceRoster.service';
import { User } from '../models/User.model';

let uniqueIndexVerified = false;

export const verifyFeedbackIdentity = async (): Promise<void> => {
  if (uniqueIndexVerified || config.nodeEnv !== 'production') return;
  const indexes = await ClassFeedback.collection.indexes();
  uniqueIndexVerified = indexes.some(index => index.unique && !index.sparse && !index.partialFilterExpression &&
    Object.keys(index.key).length === 2 && index.key.liveClass === 1 && index.key.student === 1);
  if (!uniqueIndexVerified) throw new Error('Class feedback requires the unique liveClass/student index');
};

export const feedbackClassFilter = (enabledAt: Date, now = new Date()) => ({
  status: 'ended',
  testMode: { $ne: true },
  classNumber: { $not: TEST_NOTIFICATION_LABEL },
  topic: { $not: TEST_NOTIFICATION_LABEL },
  startedAt: { $gte: enabledAt },
  endedAt: { $gte: enabledAt, $lte: now },
});

export const feedbackRoster = async (cls: Pick<ILiveClass, 'batch' | 'startedAt'>, student?: string) => {
  if (!cls.startedAt) return [];
  const batch = await Batch.findOne({
    _id: cls.batch, isActive: true, archivedAt: { $exists: false },
    ...(student && { students: student }),
  }).select('students').lean();
  if (!batch) return [];
  const candidates = student ? batch.students.filter(id => String(id) === student) : batch.students;
  const enrollments = await BatchEnrollment.find({
    batch: cls.batch, student: { $in: candidates }, joinedAt: { $type: 'date' },
  }).select('student joinedAt leftAt').lean();
  const knownDates = new Set(enrollments.map(row => String(row.student)));
  const startedAt = cls.startedAt;
  const eligible = new Set(enrollments.filter(row => enrollmentCovers(row, startedAt)).map(row => String(row.student)));
  return candidates.filter(id => !knownDates.has(String(id)) || eligible.has(String(id)));
};

export const generateClassFeedback = async (liveClassId: string): Promise<number> => {
  const enabledAt = new Date(process.env.CLASS_FEEDBACK_FROM || '');
  if (!Number.isFinite(enabledAt.getTime())) return 0;
  const cls = await LiveClass.findOne({ _id: liveClassId, ...feedbackClassFilter(enabledAt) });

  if (!cls) return 0;

  const students = await User.find({
    _id: { $in: await feedbackRoster(cls) },
    role: 'student',
    isActive: true,
  }).select('_id');

  if (!students.length) return 0;
  await verifyFeedbackIdentity();
  let generated = 0;

  for (const student of students) {
    try {
      const result = await ClassFeedback.updateOne(
        {
          liveClass: cls._id,
          student: student._id,
        },
        {
          $setOnInsert: {
            batch: cls.batch,
            instructor: cls.instructor,
            topic: cls.topic,
            classNumber: cls.classNumber,
            classDate: cls.scheduledAt,
            duration: cls.duration,
          },
        },
        {
          upsert: true,
          runValidators: true,
        }
      );

      generated += result.upsertedCount;

    } catch (error) {
      if ((error as { code?: number }).code !== 11000) {
        throw error;
      }
    }
  }

  console.log(
    `[Class Feedback] Class ${cls.classNumber}: ` +
    `${generated} new requests generated`
  );

  return generated;
};