import { Router } from 'express';

import { protect } from '../middleware/auth.middleware';
import { adminOnly } from '../middleware/admin.middleware';

import {
  createUser,
  getUsers,
  updateUser,
  deleteUser,
  createCourse,
  getCourses,
  updateCourse,
  deleteCourse,
  getTeachersForCourseAccess,
  getActivityAnalytics,
  getStats,
} from '../controllers/admin.controller';

import { getStudentClassReport } from '../controllers/studentClassReport.controller';

const router = Router();

// All routes below require authentication and admin access.
router.use(protect, adminOnly);

// Dashboard and activity analytics
router.get('/stats', getStats);
router.get('/activity', getActivityAnalytics);

// Individual student class and recording report
router.get(
  '/students/:studentId/class-report',
  getStudentClassReport
);

// User management
router.post('/users', createUser);
router.get('/users', getUsers);
router.put('/users/:id', updateUser);
router.delete('/users/:id', deleteUser);

// Teachers
router.get('/teachers', getTeachersForCourseAccess);

// Course management
router.post('/courses', createCourse);
router.get('/courses', getCourses);
router.put('/courses/:id', updateCourse);
router.delete('/courses/:id', deleteCourse);

export default router;