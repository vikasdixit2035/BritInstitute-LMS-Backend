import { Router } from 'express';
import { protect, authorize } from '../middleware/auth.middleware';

import {
  getMentors,
  getMentorAvailability,
  createBooking,
  getMyBookings,
  cancelBooking,
  rescheduleBooking,
  adminGetBookings,
  adminUpdateBooking,
  submitBookingFeedback,
} from '../controllers/booking.controller';

const router = Router();

router.use(protect);

// Student routes
router.get('/mentors', getMentors);

router.get('/mentors/:mentorId/availability', getMentorAvailability);

router.post('/', createBooking);

router.get('/me', getMyBookings);

router.patch('/:id/reschedule', rescheduleBooking);

router.patch('/:id/cancel', cancelBooking);

// Feedback route
router.post(
  '/:id/feedback',
  authorize(['student']),
  submitBookingFeedback
);

// Admin routes
router.get(
  '/admin',
  authorize(['teacher', 'admin', 'superadmin']),
  adminGetBookings
);

router.patch(
  '/admin/:id',
  authorize(['teacher', 'admin', 'superadmin']),
  adminUpdateBooking
);

export default router;