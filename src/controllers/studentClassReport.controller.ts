import { Request, Response } from 'express';
import mongoose from 'mongoose';
import { User } from '../models/User.model';
import { buildStudentAttendanceReport } from '../services/studentAttendanceReport.service';

export const getStudentClassReport = async (req: Request, res: Response): Promise<void> => {
  try {
    const studentId = String(req.params.studentId || '');
    if (!mongoose.isValidObjectId(studentId)) {
      res.status(400).json({ success: false, message: 'Invalid student ID' });
      return;
    }

    const student = await User.findOne({ _id: studentId, role: 'student' }).select('_id name username').lean();
    if (!student) {
      res.status(404).json({ success: false, message: 'Student not found' });
      return;
    }

    const report = await buildStudentAttendanceReport(studentId);
    res.set('Cache-Control', 'private, no-store').json({ success: true, report: { ...report, student } });
  } catch (error) {
    console.error('Student class report error:', error);
    res.status(500).json({ success: false, message: 'Unable to load student class report' });
  }
};
