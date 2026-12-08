import { readAttendanceRevision } from '../controllers/attendanceRevision.controller';
import { Router } from 'express';

import { protect } from '../middleware/auth.middleware';
import { adminOnly } from '../middleware/admin.middleware';

import {
  createLiveClass,
  getLiveClassesByBatch,
  getStudentLiveClasses,
  getOngoingStudentClasses,
  getAllLiveClasses,
  updateLiveClass,
  deleteLiveClass,
  markAttend,
  startLiveClass,
  endLiveClass,
  getClassAttendance,
  getStudentAttendance,
} from '../controllers/liveClass.controller';

const router = Router();

router.use(protect);

router.get('/', adminOnly, getAllLiveClasses);

router.get('/me', getStudentLiveClasses);
router.get('/ongoing', getOngoingStudentClasses);
router.get('/attendance/revision', readAttendanceRevision);
router.get('/attendance/revision/:studentId', adminOnly, readAttendanceRevision);

router.get(
  '/batch/:batchId',
  adminOnly,
  getLiveClassesByBatch
);

router.get(
  '/attendance/me',
  getStudentAttendance
);

router.get(
  '/attendance/student/:studentId',
  adminOnly,
  getStudentAttendance
);

router.get(
  '/attendance/class/:classId',
  adminOnly,
  getClassAttendance
);

router.post('/', adminOnly, createLiveClass);

router.patch('/:id/start', adminOnly, startLiveClass);
router.patch('/:id/end', adminOnly, endLiveClass);

router.put('/:id', adminOnly, updateLiveClass);
router.delete('/:id', adminOnly, deleteLiveClass);

router.post('/:id/attend', markAttend);

export default router;