import { LectureProgress } from '../models/LectureProgress.model';
import mongoose from 'mongoose';
import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { Batch } from '../models/Batch.model';
import { User } from '../models/User.model';
import { Attendance } from '../models/Attendance.model';
import { buildStudentAttendanceReport } from '../services/studentAttendanceReport.service';
import { LiveClass } from '../models/LiveClass.model';
import { Assignment } from '../models/Assignment.model';
import { parseUkDateTime } from '../utils/ukTime';
import { BatchEnrollment } from '../models/BatchEnrollment.model';

import { config } from '../config/env';

// ─── Create Batch ─────────────────────────────────────────────────────────────
export const createBatch = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { name, description, course, startDate, endDate } = req.body;
    if (!name || !course || !startDate) {
      res.status(400).json({ success: false, message: 'Name, course and start date are required' });
      return;
    }
    const parsedStartDate = parseUkDateTime(startDate);
    const parsedEndDate = endDate ? parseUkDateTime(endDate) : undefined;
    if (!parsedStartDate || (endDate && !parsedEndDate)) {
      res.status(400).json({ success: false, message: 'Invalid batch date' });
      return;
    }

    const batch = await Batch.create({
      name, description, course, startDate: parsedStartDate, endDate: parsedEndDate,
      createdBy: req.user!.id,
    });
    const populated = await Batch.findById(batch._id)
      .populate('course', 'title description')
      .populate('students', 'name username isActive');
    res.status(201).json({ success: true, batch: populated });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err });
  }
};

// ─── Get All Batches ──────────────────────────────────────────────────────────
export const getBatches = async (_req: AuthRequest, res: Response): Promise<void> => {
  try {
    const batches = await Batch.find()
      .populate('course', 'title description')
      .populate('students', 'name username isActive')
      .sort({ createdAt: -1 });
    res.json({ success: true, batches });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err });
  }
};

// ─── Get Single Batch ─────────────────────────────────────────────────────────
export const getBatch = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const batch = await Batch.findById(req.params.id)
      .populate('course', 'title description')
      .populate('students', 'name username isActive');
    if (!batch) {
      res.status(404).json({ success: false, message: 'Batch not found' });
      return;
    }
    res.json({ success: true, batch });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err });
  }
};

// ─── Update Batch ─────────────────────────────────────────────────────────────
export const updateBatch = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {
  try {
    const { id } = req.params;

    // Validate batch ID
    if (!mongoose.isValidObjectId(id)) {
      res.status(400).json({
        success: false,
        message: 'Invalid batch ID',
      });
      return;
    }

    // Only allow safe batch fields.
    // Student enrollment must use dedicated APIs.
    const allowedFields = [
      'name',
      'description',
      'course',
      'startDate',
      'endDate',
      'isActive',
    ];

    const updates: Record<string, any> = {};

    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates[field] = req.body[field];
      }
    }

    // Find existing batch
    const existingBatch = await Batch.findById(id);

    if (!existingBatch) {
      res.status(404).json({
        success: false,
        message: 'Batch not found',
      });
      return;
    }

    if (existingBatch.archivedAt && updates.isActive === true) {
      res.status(409).json({ success: false, message: 'Archived batches cannot be reopened' });
      return;
    }

    // Validate start date
    if (updates.startDate !== undefined) {
      const parsedStartDate = parseUkDateTime(
        updates.startDate
      );

      if (!parsedStartDate) {
        res.status(400).json({
          success: false,
          message: 'Invalid start date',
        });
        return;
      }

      updates.startDate = parsedStartDate;
    }

    // Validate end date
    if (updates.endDate !== undefined) {
      if (updates.endDate) {
        const parsedEndDate = parseUkDateTime(
          updates.endDate
        );

        if (!parsedEndDate) {
          res.status(400).json({
            success: false,
            message: 'Invalid end date',
          });
          return;
        }

        updates.endDate = parsedEndDate;
      } else {
        updates.endDate = null;
      }
    }

    // Validate final date range
    const finalStartDate =
      updates.startDate ?? existingBatch.startDate;

    const finalEndDate =
      updates.endDate !== undefined
        ? updates.endDate
        : existingBatch.endDate;

    if (
      finalEndDate &&
      new Date(finalEndDate).getTime() <
        new Date(finalStartDate).getTime()
    ) {
      res.status(400).json({
        success: false,
        message: 'End date cannot be before start date',
      });
      return;
    }

    // Prevent invalid course ID
    if (
      updates.course !== undefined &&
      !mongoose.isValidObjectId(updates.course)
    ) {
      res.status(400).json({
        success: false,
        message: 'Invalid course ID',
      });
      return;
    }

    // Update batch without modifying student enrollment
    const batch = await Batch.findByIdAndUpdate(
      id,
      { $set: updates },
      {
        new: true,
        runValidators: true,
      }
    )
      .populate('course', 'title description')
      .populate('students', 'name username isActive');

    if (!batch) {
      res.status(404).json({
        success: false,
        message: 'Batch not found',
      });
      return;
    }

    res.json({
      success: true,
      message: 'Batch updated successfully',
      batch,
    });

  } catch (error) {
    console.error('Update batch error:', error);

    if (error instanceof mongoose.Error.ValidationError) {
      res.status(400).json({
        success: false,
        message: error.message,
      });
      return;
    }

    res.status(500).json({
      success: false,
      message: 'Unable to update batch',
    });
  }
};

// ─── Delete Batch ─────────────────────────────────────────────────────────────
export const deleteBatch = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (!config.batchArchivePin || String(req.body?.pin || '').trim() !== config.batchArchivePin) {
      res.status(403).json({ success: false, message: 'Invalid batch archive PIN' });
      return;
    }

    const batch = await Batch.findById(req.params.id);
    if (!batch) {
      res.status(404).json({ success: false, message: 'Batch not found' });
      return;
    }
    if (!batch.archivedAt) {
      const archivedAt = new Date();
      await Batch.updateOne({ _id: batch._id, archivedAt: { $exists: false } }, {
        $set: { isActive: false, archivedAt },
      });
    }
    // Clear enrolledCourse for all students in this batch (if not in another batch)
    for (const studentId of batch.students) {
      const otherBatch = await Batch.findOne({ students: studentId, _id: { $ne: batch._id }, isActive: true });
      if (!otherBatch) {
        await User.findByIdAndUpdate(studentId, { $unset: { enrolledCourse: 1 } });
      }
    }
    res.json({ success: true, message: 'Batch archived. Enrollment and attendance history were preserved.' });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err });
  }
};

// ─── Add Student to Batch ─────────────────────────────────────────────────────
export const addStudentToBatch = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {

  const { id } = req.params;
  const { studentId } = req.body;

  if (
    !mongoose.isValidObjectId(id) ||
    !mongoose.isValidObjectId(studentId)
  ) {
    res.status(400).json({
      success: false,
      message: 'Invalid batch or student ID',
    });
    return;
  }

  const session = await mongoose.startSession();

  try {

    await session.withTransaction(async () => {

      const batch = await Batch.findById(id)
        .session(session);

      if (!batch) {
        throw new Error('BATCH_NOT_FOUND');
      }

      if (!batch.isActive || batch.archivedAt) {
        throw new Error('BATCH_INACTIVE');
      }

      const student = await User.findOne({
        _id: studentId,
        role: 'student',
        isActive: true,
      }).session(session);

      if (!student) {
        throw new Error('STUDENT_NOT_FOUND');
      }

      const alreadyInBatch = batch.students.some(
        id => String(id) === String(studentId)
      );

      if (alreadyInBatch) {
        throw new Error('ALREADY_ENROLLED');
      }

      const now = new Date();

      await Batch.updateOne(
        { _id: batch._id },
        {
          $addToSet: {
            students: student._id,
          },
        },
        { session }
      );

      await BatchEnrollment.updateOne(
        {
          student: student._id,
          batch: batch._id,
          isActive: true,
        },
        {
          $setOnInsert: {
            student: student._id,
            batch: batch._id,
            joinedAt: now,
            isActive: true,
            source: 'system',
            addedBy: req.user!.id,
          },
        },
        {
          upsert: true,
          session,
          runValidators: true,
        }
      );

      await User.findByIdAndUpdate(
        studentId,
        {
          $set: {
            enrolledCourse: batch.course,
          },
        },
        { session }
      );

    });

    const populated = await Batch.findById(id)
      .populate('course', 'title description')
      .populate('students', 'name username isActive');

    res.json({
      success: true,
      message: 'Student enrolled successfully',
      batch: populated,
    });

  } catch (error) {

    const message =
      error instanceof Error ? error.message : '';

    const dbError = error as { code?: number };

    if (
      message === 'BATCH_NOT_FOUND' ||
      message === 'STUDENT_NOT_FOUND'
    ) {
      res.status(404).json({
        success: false,
        message:
          message === 'BATCH_NOT_FOUND'
            ? 'Batch not found'
            : 'Active student not found',
      });
      return;
    }

    if (
      message === 'ALREADY_ENROLLED' ||
      dbError.code === 11000
    ) {
      res.status(409).json({
        success: false,
        message: 'Student already enrolled',
      });
      return;
    }

    if (message === 'BATCH_INACTIVE') {
      res.status(409).json({
        success: false,
        message: 'Batch is inactive',
      });
      return;
    }

    console.error('Student enrollment error:', error);

    res.status(500).json({
      success: false,
      message: 'Unable to enroll student',
    });

  } finally {

    await session.endSession();

  }
};

// ─── Remove Student from Batch ────────────────────────────────────────────────
export const removeStudentFromBatch = async (
  req: AuthRequest,
  res: Response
): Promise<void> => {

  const { id, studentId } = req.params;

  if (
    !mongoose.isValidObjectId(id) ||
    !mongoose.isValidObjectId(studentId)
  ) {
    res.status(400).json({
      success: false,
      message: 'Invalid batch or student ID',
    });
    return;
  }

  const session = await mongoose.startSession();

  try {

    await session.withTransaction(async () => {

      const batch = await Batch.findById(id)
        .session(session);

      if (!batch) {
        throw new Error('BATCH_NOT_FOUND');
      }

      const isEnrolled = batch.students.some(
        id => String(id) === String(studentId)
      );

      if (!isEnrolled) {
        return;
      }

      const now = new Date();

      const enrollment =
        await BatchEnrollment.findOne({
          student: studentId,
          batch: batch._id,
          isActive: true,
        }).session(session);

      if (enrollment) {

        await BatchEnrollment.updateOne(
          {
            _id: enrollment._id,
            isActive: true,
          },
          {
            $set: {
              isActive: false,
              leftAt: now,
              removedBy: req.user!.id,
            },
          },
          { session }
        );

      } else {

        // Historical joining date is unknown.
        // Do not invent an enrollment date.

        await BatchEnrollment.create(
          [
            {
              student: studentId,
              batch: batch._id,
              isActive: false,
              leftAt: now,
              source: 'migration',
              removedBy: req.user!.id,
            },
          ],
          { session }
        );

      }

      await Batch.updateOne(
        { _id: batch._id },
        {
          $pull: {
            students: studentId,
          },
        },
        { session }
      );

      const otherBatch = await Batch.findOne({
        students: studentId,
        _id: { $ne: batch._id },
        isActive: true,
      })
        .sort({ startDate: -1 })
        .session(session);

      if (otherBatch) {

        await User.findByIdAndUpdate(
          studentId,
          {
            $set: {
              enrolledCourse: otherBatch.course,
            },
          },
          { session }
        );

      } else {

        await User.findByIdAndUpdate(
          studentId,
          {
            $unset: {
              enrolledCourse: 1,
            },
          },
          { session }
        );

      }

      // Never delete Attendance or LectureProgress.
      // Historical learning records remain preserved.

    });

    const populated = await Batch.findById(id)
      .populate('course', 'title description')
      .populate('students', 'name username isActive');

    res.json({
      success: true,
      message:
        'Student removed. Historical attendance preserved.',
      batch: populated,
    });

  } catch (error) {

    if (
      error instanceof Error &&
      error.message === 'BATCH_NOT_FOUND'
    ) {
      res.status(404).json({
        success: false,
        message: 'Batch not found',
      });
      return;
    }

    console.error('Student removal error:', error);

    res.status(500).json({
      success: false,
      message: 'Unable to remove student',
    });

  } finally {

    await session.endSession();

  }
};

export const getFormerBatchStudents = async (req: AuthRequest, res: Response): Promise<void> => {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: 'Invalid batch ID' });
    return;
  }
  try {
    const batch = await Batch.findById(id).select('students').lean();
    if (!batch) {
      res.status(404).json({ success: false, message: 'Batch not found' });
      return;
    }
    const evidence = await Promise.all([
      BatchEnrollment.distinct('student', { batch: id }),
      Attendance.distinct('student', { batch: id }),
      LectureProgress.distinct('student', { batch: id }),
    ]);
    const current = new Set(batch.students.map(String));
    const former = [...new Set(evidence.flat().map(String))].filter(student => !current.has(student));
    const students = await User.find({ _id: { $in: former }, role: 'student' })
      .select('name username isActive').sort({ name: 1 }).lean();
    res.set('Cache-Control', 'private, no-store').json({ success: true, students });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to load former students' });
  }
};

// ─── Get Student Report for a Batch ──────────────────────────────────────────
export const getStudentBatchReport = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { id, studentId } = req.params;
    if (!mongoose.isValidObjectId(id) || !mongoose.isValidObjectId(studentId)) {
      res.status(400).json({ success: false, message: 'Invalid batch or student ID' });
      return;
    }

    const batch = await Batch.findById(id).populate('course', 'title');
    if (!batch) {
      res.status(404).json({ success: false, message: 'Batch not found' });
      return;
    }

    const student = await User.findById(studentId);
    if (!student) {
      res.status(404).json({ success: false, message: 'Student not found' });
      return;
    }

    // 1. Fetch Attendance
    const attendance = await Attendance.find({ batch: id, student: studentId })
      .populate('liveClass', 'classNumber topic scheduledAt');

    const report = await buildStudentAttendanceReport(studentId, id);
    const progress = report.recordings.map(row => ({
      lectureTitle: row.title, watchDuration: row.watchDuration, verifiedWatchSeconds: row.verifiedWatchSeconds,
      isCompleted: row.status === 'completed', totalDuration: row.durationSeconds,
      durationSeconds: row.durationSeconds, uniqueWatchedSeconds: row.uniqueWatchedSeconds,
      completionPercentage: row.completionPercentage, historicalCompletion: row.historicalCompletion,
    }));

    res.set('Cache-Control', 'private, no-store').json({
      success: true,
      report: {
        student: { name: student.name, username: student.username },
        batchName: batch.name,
        courseName: batch.course ? (batch.course as any).title : 'N/A',
        attendance,
        summary: report.summary,
        attendanceRevision: report.attendanceRevision,
        classes: report.classes,
        videoProgress: progress,
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error', error: err });
  }
};
