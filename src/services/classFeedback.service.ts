import { ClassFeedback } from '../models/ClassFeedback.model';
import { LiveClass } from '../models/LiveClass.model';
import { Batch } from '../models/Batch.model';
import { User } from '../models/User.model';

export const generateClassFeedback = async (
  liveClassId: string
): Promise<number> => {

  const enabledAt = new Date(
    process.env.CLASS_FEEDBACK_FROM || ''
  );

  if (!Number.isFinite(enabledAt.getTime())) {
    return 0;
  }

  const cls = await LiveClass.findOne({
    _id: liveClassId,
    status: 'ended',
    startedAt: {
      $exists: true,
      $ne: null,
    },
    endedAt: {
      $gte: enabledAt,
      $lte: new Date(),
    },
  });

  if (!cls) return 0;

  const batch = await Batch.findById(cls.batch);

  if (!batch) return 0;

  const students = await User.find({
    _id: { $in: batch.students },
    role: 'student',
    isActive: true,
  }).select('_id');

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