import mongoose from 'mongoose';
import { Response } from 'express';
import { AuthRequest } from '../middleware/auth.middleware';
import { getAttendanceRevision } from '../services/attendanceRevision.service';

export const readAttendanceRevision = async (req: AuthRequest, res: Response): Promise<void> => {
  const student = req.params.studentId || req.user!.id;
  if (!mongoose.isValidObjectId(student)) {
    res.status(400).json({ success: false, message: 'Invalid student ID' });
    return;
  }
  try {
    const attendanceRevision = await getAttendanceRevision(student);
    res.set('Cache-Control', 'private, no-store').json({ success: true, attendanceRevision });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to check attendance updates' });
  }
};
