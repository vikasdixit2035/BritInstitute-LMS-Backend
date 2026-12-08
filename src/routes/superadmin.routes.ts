import { getZoomAttendanceReview, retryZoomAttendance, verifyZoomIdentity } from '../controllers/zoomAttendanceReview.controller';
import { Router } from 'express';
import { protect } from '../middleware/auth.middleware';
import { superAdminOnly } from '../middleware/admin.middleware';

import {
  createTeacher,
  deleteTeacher,
  getSuperAdminStats,
  getTeachers,
  updateTeacher,
} from '../controllers/superadmin.controller';

import {
  updateManualAttendance,
} from '../controllers/manualAttendance.controller';

const router = Router();

router.use(protect, superAdminOnly);

router.get('/stats', getSuperAdminStats);

router.get('/teachers', getTeachers);
router.post('/teachers', createTeacher);
router.put('/teachers/:id', updateTeacher);
router.delete('/teachers/:id', deleteTeacher);

// Manual student attendance
router.patch(
  '/students/:studentId/attendance/:liveClassId',
  updateManualAttendance
);

router.get('/live-classes/:id/attendance-review', getZoomAttendanceReview);
router.post('/live-classes/:id/attendance-retry', retryZoomAttendance);
router.put('/live-classes/:id/zoom-identity', verifyZoomIdentity);

export default router;