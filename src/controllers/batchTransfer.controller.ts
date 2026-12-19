import mongoose from 'mongoose';
import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { Batch } from '../models/Batch.model';
import { BatchEnrollment } from '../models/BatchEnrollment.model';
import { User } from '../models/User.model';
import { refreshLearnerEngagement } from '../services/learnerEngagement.service';

export async function transferStudent(req: AuthRequest, res: Response): Promise<void> {
  if (!['admin', 'superadmin'].includes(req.user?.role ?? '')) {
    res.status(403).json({ success: false, message: 'Only administrators can transfer learners' });
    return;
  }
  const sourceId = req.params.id;
  const { studentId, targetBatchId } = req.body ?? {};
  if (![sourceId, studentId, targetBatchId].every(id => typeof id === 'string' && mongoose.isValidObjectId(id)) ||
      sourceId.toLowerCase() === targetBatchId.toLowerCase()) {
    res.status(400).json({ success: false, message: 'A student and two different batches are required' });
    return;
  }
  const session = await mongoose.startSession();
  try {
    const transferred = await session.withTransaction(async () => {
      const source = await Batch.findOne({ _id: sourceId, students: studentId }).session(session);
      const target = await Batch.findOne({ _id: targetBatchId, isActive: true, archivedAt: null, students: { $ne: studentId } }).session(session);
      if (!source || !target) return false;
      const student = await User.findOneAndUpdate({ _id: studentId, role: 'student', isActive: true },
        { $set: { enrolledCourse: target.course } }, { session });
      if (!student) return false;
      const now = new Date();
      const actor = req.user!.id;
      const ended = await BatchEnrollment.updateOne({ student: studentId, batch: source._id, isActive: true },
        { $set: { isActive: false, leftAt: now, removedBy: actor } }, { session });
      if (!ended.matchedCount) {
        await BatchEnrollment.create([{ student: studentId, batch: source._id, isActive: false,
          source: 'migration', leftAt: now, removedBy: actor }], { session });
      }
      await BatchEnrollment.create([{ student: studentId, batch: target._id, joinedAt: now, addedBy: actor,
        transferFrom: source._id, transferFromName: source.name, transferToName: target.name }], { session });
      await Batch.updateOne({ _id: source._id }, { $pull: { students: studentId } }, { session });
      await Batch.updateOne({ _id: target._id }, { $addToSet: { students: studentId } }, { session });
      return true;
    });
    if (!transferred) {
      res.status(409).json({ success: false, message: 'The student or batch memberships changed. Refresh and retry.' });
      return;
    }
    await refreshLearnerEngagement(studentId).catch(() => console.error('Unable to refresh engagement after transfer'));
    res.json({ success: true });
  } catch (error) {
    const conflict = (error as { code?: number }).code === 11000;
    res.status(conflict ? 409 : 500).json({ success: false, message: 'Unable to transfer the student. Refresh and retry.' });
  } finally {
    await session.endSession();
  }
}
