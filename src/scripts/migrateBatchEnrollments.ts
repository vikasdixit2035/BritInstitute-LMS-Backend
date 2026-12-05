import mongoose from 'mongoose';
import { config } from '../config/env';
import { Batch } from '../models/Batch.model';
import { BatchEnrollment } from '../models/BatchEnrollment.model';
import { Attendance } from '../models/Attendance.model';
import { LectureProgress } from '../models/LectureProgress.model';

const APPLY = process.argv.includes('--apply');

const migrate = async (): Promise<void> => {
  try {
    await mongoose.connect(config.mongoUri);

    await BatchEnrollment.init();

    console.log('MongoDB connected');

    console.log(
      'Mode:',
      APPLY ? 'APPLY MIGRATION' : 'DRY RUN'
    );

    const batches = await Batch.find()
      .select('_id name students')
      .lean();

    const attendanceBefore =
      await Attendance.countDocuments();

    const progressBefore =
      await LectureProgress.countDocuments();

    let created = 0;
    let existing = 0;
    let invalid = 0;

    const processed = new Set<string>();

    for (const batch of batches) {

      for (const studentId of batch.students) {

        if (!mongoose.isValidObjectId(studentId)) {
          invalid++;
          continue;
        }

        const key =
          `${String(batch._id)}:${String(studentId)}`;

        if (processed.has(key)) {
          continue;
        }

        processed.add(key);

        const filter = {
          student: studentId,
          batch: batch._id,
          isActive: true,
        };

        if (!APPLY) {

          const enrollment =
            await BatchEnrollment.exists(filter);

          if (enrollment) {
            existing++;
          } else {
            created++;
          }

          continue;
        }

        const session =
          await mongoose.startSession();

        try {

          let outcome = 'existing';

          await session.withTransaction(async () => {

            outcome = 'existing';

            // Recheck current membership.
            const currentBatch = await Batch.findOne({
              _id: batch._id,
              students: studentId,
            }).session(session);

            if (!currentBatch) {
              outcome = 'skipped';
              return;
            }

            const result =
              await BatchEnrollment.updateOne(
                filter,
                {
                  $setOnInsert: {
                    student: studentId,
                    batch: batch._id,
                    isActive: true,
                    source: 'migration',
                  },
                },
                {
                  upsert: true,
                  session,
                  runValidators: true,
                }
              );

            if (result.upsertedCount > 0) {
              outcome = 'created';
            }

          });

          if (outcome === 'created') {
            created++;
          } else if (outcome === 'existing') {
            existing++;
          } else {
            invalid++;
          }

        } finally {
          await session.endSession();
        }

      }

    }

    const attendanceAfter =
      await Attendance.countDocuments();

    const progressAfter =
      await LectureProgress.countDocuments();

    console.table({
      batches: batches.length,
      memberships: processed.size,
      newEnrollments: created,
      existingEnrollments: existing,
      skipped: invalid,
      attendanceBefore,
      attendanceAfter,
      progressBefore,
      progressAfter,
    });

    console.log(
      'Total enrollment records:',
      await BatchEnrollment.countDocuments()
    );

    console.log(
      APPLY
        ? 'Migration completed.'
        : 'Dry run completed. No enrollment records written.'
    );

  } catch (error) {

    console.error('Migration failed:', error);

    process.exitCode = 1;

  } finally {

    await mongoose.disconnect();

  }
};

void migrate();