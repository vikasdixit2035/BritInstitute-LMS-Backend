# Brit Institute LMS Backend

Backend API for the Brit Institute Learning Management System. It powers authentication, user management, courses, batches, curriculum templates, live classes, recorded lectures, assignments, 1:1 mentor sessions, activity tracking, certificates, and Zoom meeting integration.

## Project Overview

This service is built with Node.js, Express, TypeScript, and MongoDB through Mongoose. The API is consumed by the React frontend and exposes role-based LMS functionality for:

- Super admins
- Admins
- Teachers / mentors
- Students

Key backend features include:

- JWT authentication and session tracking
- Configurable inactivity timeout
- Course, batch, and curriculum management
- Batch-specific live class scheduling
- Recorded lecture access and progress tracking
- Assignment submission and review
- 1:1 mentor booking with teacher slot conflict prevention
- Zoom meeting creation, update, deletion, and webhook support
- Student dashboard analytics and certificate request flow

## Prerequisites

Install the following before running the backend:

- Node.js 18 or newer
- npm 9 or newer
- MongoDB database, local or MongoDB Atlas
- Git
- Optional: Zoom Server-to-Server OAuth app credentials for Zoom meeting automation

## Environment Variables

Create a `.env` file in the backend directory:

```bash
cd backend
cp .env.example .env
```

If `.env.example` is not present, create `.env` manually with:

```env
PORT=5001
NODE_ENV=development
MONGO_URI=mongodb://localhost:27017/britInstiuteLMS
JWT_SECRET=replace_with_a_strong_secret
JWT_EXPIRES_IN=7d
FRONTEND_URL=http://localhost:5173
INACTIVITY_TIMEOUT_MINUTES=30

# Optional Zoom integration
ZOOM_ACCOUNT_ID=
ZOOM_CLIENT_ID=
ZOOM_CLIENT_SECRET=
ZOOM_WEBHOOK_SECRET_TOKEN=

# 1:1 appointment confirmations and reminders
RESEND_API_KEY=
```

Important notes:

- Never commit real `.env` secrets to GitHub.
- `INACTIVITY_TIMEOUT_MINUTES` is optional. If not provided, the API defaults to 30 minutes.
- `ZOOM_*` values are required only if you want automatic Zoom meeting creation and updates.
- `RESEND_API_KEY` enables appointment emails. Verify `britinstitute.uk` in Resend; both sender and office recipient are `info@britinstitute.uk`.

## 1:1 Appointment Emails

A new booking queues an office request and an office reminder. The reminder is due two hours before an accepted session. Approval sends the learner their participant link. Completion queues an office update and a learner feedback request. Submitting feedback queues an office notification.

The backend attempts due mail immediately after booking updates and checks the queue every minute. Rescheduling supersedes the old reminder, and a booking returned to pending gets a fresh approval request. Email times use `Europe/London`. Host start URLs and internal delivery state are excluded from email payloads and ordinary booking API responses, respectively.

Workers atomically claim each notification and save its exact payload before calling Resend with a stable idempotency key. Retries stop after six attempts or 23 hours. Resend retains idempotency keys for 24 hours. Inspect provider history before manually retrying a failed notification. A missing learner address can be corrected during the bounded retry period. Invalid addresses and permanent provider rejections are terminal.

Booking email uses a MongoDB cap of 100 distinct notification keys per UTC day. Quota deferrals wait for the next UTC day, subject to the notification's eligibility and retry window.

Production notifications require `NODE_ENV=production` and `RESEND_API_KEY`. Use a named loopback MongoDB database for development. If the configured URI points elsewhere or is missing, `npm run dev` starts private loopback MongoDB and keeps its data in `.local-mongo/`. This database starts empty on first use and contains no production accounts. Automated mail tests explicitly connect to disposable MongoDB and send only to a loopback fixture.

### Email verification

Run `npm run test:booking-emails`, `npm run test:password-reset`, and `npm run test:email-safety` for automated verification.

For a deliberate live test, set `ENABLE_LIVE_TEST_EMAIL=true`, provide a separate `TEST_RESEND_API_KEY`, and set `TEST_EMAIL_RECIPIENTS` to a comma-separated list of staff-controlled mailboxes whose owners have confirmed permission. Authenticate as a Super Admin and call `POST /api/auth/test-email` with JSON fields `recipient` and `requestId` (a UUID). The API rejects learner addresses even if they appear on the allowlist. Reuse the UUID for the same request. For an unconfirmed outcome, reconcile the existing request in application logs and Resend before creating a new request.

For workflow tests, a Super Admin can create a booking or live class through its existing creation API with `testMode: true`. Test bookings suppress the standard email lifecycle. Test classes are excluded from in-app feedback generation. Bare QA labels such as `test1` and the `[test]` prefix are reserved for test records. Use an isolated test batch and database for tests involving attendance or Zoom.

Class & Teacher Feedback is in-app only. Keep `CLASS_FEEDBACK_FROM` and the unique compound `classfeedbacks` index on `{ liveClass: 1, student: 1 }` for popup and form generation. The cutoff applies to both the recorded class start and end. Learner feedback requires current membership in the active source batch and enrollment at class start when dated records exist. See the [queue inventory and rollout procedure](scripts/booking-email-verification.md) for historical email records.

## Password reset deployment check

Build and restart the LMS backend with `RESEND_API_KEY` configured before enabling the matching frontend. The backend sends reset codes to active accounts with a registered email address. The frontend's `VITE_API_URL` must point to this backend's public API base, including `/api`.

```bash
npm run test:password-reset
npm run check:password-reset -- https://lms.britinstitute.uk/api
```

The first command tests the compiled app with temporary MongoDB and simulated email delivery. The second sends empty requests to the public API. Both reset endpoints should return HTTP 400 for empty input. If either returns 404, check which backend build the public `/api` route forwards to and restart that service with the current build.

## Installation

```bash
cd backend
npm install
```

## Run Locally

Development mode with automatic reload:

```bash
npm run dev
```

Production-style local run:

```bash
npm run build
npm start
```

Default local backend URL:

```text
http://localhost:5001
```

Health check:

```bash
curl http://localhost:5001/
```

Expected response:

```json
{
  "status": "ok",
  "message": "Brit Institute LMS API",
  "version": "1.0.0"
}
```

## Available Scripts

```bash
npm run dev
```

Starts the backend with `nodemon` and `ts-node`.

```bash
npm run build
```

Compiles TypeScript into the `dist` folder.

```bash
npm start
```

Runs the compiled backend from `dist/app.js`.

```bash
npm run seed
```

Seeds the Data Analyst and Applied GenAI curriculum template. The current seed does not clear users, batches, attendance, assignments, or activity records.

## Database Setup

The backend uses MongoDB with Mongoose models. There are no separate migration files at the moment.

To set up the database:

1. Create a MongoDB database locally or in MongoDB Atlas.
2. Add the connection string to `MONGO_URI`.
3. Start the backend.
4. Run the curriculum seed if needed:

```bash
npm run seed
```

Mongoose creates configured indexes automatically when the app connects. Current important indexes include:

- Attendance uniqueness per student and live class
- Lecture progress uniqueness per student and lecture
- Certificate request uniqueness per student, batch, and course
- Booking lookup indexes for mentor/time conflict checks

## Default Credentials

The current seed file creates curriculum data only. It does not create default users or passwords.

Create users from the LMS admin/super admin interface or insert the first super admin using a controlled internal setup process. Do not hard-code production credentials in the repository.

## API Overview

Base URL:

```text
http://localhost:5001/api
```

Main route groups:

- `POST /auth/login` - user login
- `GET /auth/me` - current authenticated user
- `PUT /auth/password` - change the authenticated user's password
- `GET /auth/session-config` - inactivity timeout config
- `POST /auth/heartbeat` - update user activity
- `POST /auth/logout` - close current session
- `/admin/users` - student management
- `/admin/courses` - course management
- `/admin/batches` - batch management
- `/superadmin/teachers` - teacher management
- `/curriculums/defaults` - curriculum template management
- `/curriculums/batch/:batchId` - batch curriculum management
- `/live-classes` - live class scheduling and attendance
- `/recorded` - recorded lectures and progress
- `/assignments` - assignments and submissions
- `/sessions` - 1:1 mentor bookings
- `/student-portal` - student dashboard summaries, AI study plan, certificates
- `/study-materials` and `/projects` - batch resources and learner access records

Most endpoints require a bearer token:

```bash
curl http://localhost:5001/api/auth/me \
  -H "Authorization: Bearer YOUR_TOKEN"
```

### Study Material and Project access

- Learner responses from `GET /study-materials` and `GET /projects` include an `access` object on each item with `firstOpenedAt` and `firstDownloadedAt`. Each field is an ISO timestamp or `null` when there is no recorded event.
- `POST /study-materials/:id/access` and `POST /projects/:id/access` record an opening for the authenticated learner. The resource must have a link and belong to an active batch the learner is enrolled in. The response includes the saved `access` object. Repeat openings preserve the first timestamp.
- `GET /projects/:id/download` records the first full ZIP response served to the learner. External sites handle their own downloads.
- Staff can use `GET /study-materials/:id/access` and `GET /projects/:id/access` to see the resource's current batch roster. The `learners` array contains each learner's ID, name, username and access timestamps.

Run `npm run test:resource-access` to check these routes against a temporary MongoDB instance.

## 1:1 Booking Notes

The mentor booking system prevents double-booking by checking overlapping active appointments for the same mentor.

Blocking statuses:

- `pending`
- `accepted`

Available slot endpoint:

```text
GET /api/sessions/mentors/:mentorId/availability?date=YYYY-MM-DD
```

If a duplicate slot is requested, the API returns:

```json
{
  "success": false,
  "message": "This slot is already booked for this mentor. Please choose another available time."
}
```

## Deployment

Typical deployment steps:

1. Provision MongoDB.
2. Configure environment variables on the hosting provider.
3. Install dependencies with `npm install`.
4. Build the backend with `npm run build`.
5. Start with `npm start`.
6. Set `FRONTEND_URL` to the deployed frontend domain.
7. Configure Zoom credentials if Zoom automation is required.

For Render, Railway, or similar Node hosts:

- Build command: `npm install && npm run build`
- Start command: `npm start`
- Root directory: `backend`

## Troubleshooting

Backend does not start:

- Check `MONGO_URI`.
- Confirm MongoDB network access allows your IP or hosting provider.
- Make sure `PORT` is not already in use.

Frontend cannot call API:

- Confirm backend is running on `http://localhost:5001`.
- Confirm frontend `.env` has `VITE_API_URL=http://localhost:5001/api`.
- Confirm `FRONTEND_URL` allows the frontend origin.

Login fails:

- Confirm user exists and is active.
- Confirm password is correct.
- Confirm `JWT_SECRET` did not change between login and authenticated requests.

Zoom meeting creation fails:

- Confirm all `ZOOM_*` values are correct.
- Confirm the Zoom app has permissions to create, update, and delete meetings.

Slot booking conflict issues:

- Confirm requested booking date/time is in the future.
- Confirm the same mentor does not already have a `pending` or `accepted` booking that overlaps the requested time.
