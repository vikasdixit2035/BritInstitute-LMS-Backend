import { Response } from 'express';
import { isValidObjectId } from 'mongoose';
import { AuthRequest } from '../middleware/auth.middleware';
import { Booking } from '../models/Booking.model';
import { engagementStatuses, LearnerEngagement, MentoringAttendanceEvidence } from '../models/LearnerEngagement.model';
import { buildStudentAttendanceReport } from '../services/studentAttendanceReport.service';
import { loadStudentBatches } from '../services/studentBatches.service';
import { refreshLearnerEngagement } from '../services/learnerEngagement.service';

function reportFilter(req: AuthRequest) {
  const { batch, days, status, search } = req.query;
  const filter: Record<string, unknown> = {};
  if (typeof batch === 'string' && isValidObjectId(batch)) filter['currentBatches.id'] = batch;
  const filterDays = ['14', '21', '30'].includes(String(days));
  if (filterDays) {
    filter.inactiveDays = { $gte: Number(days) };
    filter.status = { $in: ['inactive', 'highly_inactive', 'critical'] };
  }
  if (engagementStatuses.some(value => value === status)) {
    filter.status = filterDays
      ? { $in: ['inactive', 'highly_inactive', 'critical'].filter(value => value === status) }
      : status;
  }
  if (typeof search === 'string' && search.trim()) {
    const pattern = new RegExp(search.trim().slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ name: pattern }, { email: pattern }];
  }
  return filter;
}

export async function getLearnerEngagement(req: AuthRequest, res: Response) {
  try {
    const filter = reportFilter(req);
    const page = Math.min(10_000, Math.max(1, Math.floor(Number(req.query.page) || 1)));
    const [rows, total] = await Promise.all([
      LearnerEngagement.find(filter).sort({ inactiveDays: -1, _id: 1 }).skip((page - 1) * 25).limit(25).lean(),
      LearnerEngagement.countDocuments(filter),
    ]);
    res.set('Cache-Control', 'private, no-store').json({ success: true, rows, total, page, pageSize: 25 });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to load learner engagement' });
  }
}

export async function getEngagementSummary(_req: AuthRequest, res: Response) {
  try {
    const [counts, batches, notifications, latest] = await Promise.all([
      LearnerEngagement.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      LearnerEngagement.aggregate([
        { $unwind: '$currentBatches' },
        { $group: { _id: '$currentBatches.id', name: { $first: '$currentBatches.name' },
          inactive: { $sum: { $cond: [{ $in: ['$status', ['inactive', 'highly_inactive', 'critical']] }, 1, 0] } } } },
        { $sort: { name: 1 } },
      ]),
      LearnerEngagement.aggregate([
        { $project: { name: 1, notifications: 1 } }, { $unwind: '$notifications' },
        { $sort: { 'notifications.at': -1, _id: 1 } }, { $limit: 20 },
      ]),
      LearnerEngagement.findOne().sort({ evaluatedAt: -1 }).select('evaluatedAt').lean(),
    ]);
    res.set('Cache-Control', 'private, no-store').json({ success: true, counts, batches, notifications, evaluatedAt: latest?.evaluatedAt ?? null });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to load engagement summary' });
  }
}

export async function getEngagementDetails(req: AuthRequest, res: Response) {
  try {
    const id = req.params.studentId;
    if (!isValidObjectId(id)) {
      res.status(400).json({ success: false, message: 'Invalid student ID' });
      return;
    }
    if (!await LearnerEngagement.exists({ _id: id })) {
      res.status(404).json({ success: false, message: 'Learner engagement unavailable' });
      return;
    }
    const [report, memberships, mentoring] = await Promise.all([
      buildStudentAttendanceReport(id), loadStudentBatches([id]),
      Booking.find({ student: id, status: 'completed' }).sort({ dateTime: -1 }).limit(25).select('topic dateTime').lean(),
    ]);
    const verified = await MentoringAttendanceEvidence.find({ _id: { $in: mentoring.map(row => row._id) } }).lean();
    res.set('Cache-Control', 'private, no-store').json({
      success: true, report, batches: memberships.get(id), mentoring, verified,
    });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to load learner details' });
  }
}

export async function verifyMentoringAttendance(req: AuthRequest, res: Response) {
  try {
    const id = req.params.bookingId;
    const attendedAt = new Date(req.body?.attendedAt ?? '');
    if (!isValidObjectId(id) || typeof req.body?.attendedAt !== 'string' ||
        !/(?:Z|[+-]\d{2}:\d{2})$/.test(req.body.attendedAt) || !Number.isFinite(+attendedAt) || attendedAt > new Date()) {
      res.status(400).json({ success: false, message: 'A mentoring session and past attendance time are required' });
      return;
    }
    const booking = await Booking.findOne({ _id: id, status: 'completed' }).select('student dateTime duration').lean();
    if (!booking || +attendedAt < +booking.dateTime || +attendedAt > +booking.dateTime + booking.duration * 60_000) {
      res.status(409).json({ success: false, message: 'Use an observed attendance time during the completed session' });
      return;
    }
    await MentoringAttendanceEvidence.updateOne({ _id: booking._id }, {
      $setOnInsert: { student: booking.student, attendedAt, verifiedBy: req.user!.id, source: 'manual' },
    }, { upsert: true });
    await refreshLearnerEngagement(String(booking.student)).catch(() => console.error('Unable to refresh verified mentoring engagement'));
    res.json({ success: true });
  } catch {
    res.status(500).json({ success: false, message: 'Unable to verify mentoring attendance' });
  }
}

const csvCell = (value: unknown) => {
  const text = value instanceof Date ? value.toISOString() : String(value ?? '');
  return '"' + (/^[\s]*[=+@-]|^[\t\r\n]/.test(text) ? "'" : '') + text.replace(/"/g, '""') + '"';
};

export async function exportEngagement(req: AuthRequest, res: Response) {
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="learner-engagement.csv"',
    'Cache-Control': 'private, no-store' });
  const cursor = LearnerEngagement.find(reportFilter(req)).sort({ inactiveDays: -1, _id: 1 }).lean().cursor();
  try {
    res.write('\uFEFFStudent,Email,Phone,Current batches,Previous batches,Last transfer,Last LMS login,Last live,Last recording,Last mentoring,Missed classes,Live attendance %,Recorded attendance %,Overall attendance %,Inactive since,Inactive days,Status\r\n');
    for await (const row of cursor) {
      if (res.destroyed) break;
      const values = [row.name, row.email, row.phone, row.currentBatches.map(batch => batch.name).join('; '),
        row.previousBatches.map(batch => batch.name ?? batch.id).join('; '), row.lastTransferAt, row.lastLoginAt,
        row.lastLiveAt, row.lastRecordingAt, row.lastMentoringAt, row.missedClasses,
        row.liveAttendancePercentage, row.recordedAttendancePercentage, row.overallCoveragePercentage,
        row.inactiveSince, row.inactiveDays, row.status];
      if (!res.write(values.map(csvCell).join(',') + '\r\n')) {
        await new Promise<void>(resolve => {
          const done = () => { res.off('close', done); res.off('drain', done); resolve(); };
          res.once('close', done);
          res.once('drain', done);
          if (res.destroyed) done();
        });
      }
    }
    res.end();
  } catch {
    res.destroy();
  } finally {
    await cursor.close().catch(() => undefined);
  }
}
