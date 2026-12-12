# LMS email verification and class feedback rollout

Class & Teacher Feedback is in-app only. The backend no longer includes a class-feedback email sender, queue processor, or retry loop. Class completion still creates in-app feedback forms and the staff reports continue to use the same feedback records. Mentoring and password-reset email continue to use the existing shared transport.

## Verification

The backend suite uses isolated MongoDB and mock email providers. It covers class completion and scheduled reruns, pending and failed historical email records, learner feedback submission, staff reports and notifications, booking email delivery and retries, and password reset. Any deliberately live test uses the separately configured Super Admin test endpoint and allowlist.

Development uses a named loopback database and blocks normal outbound email. The development runner starts a persistent local database in `.local-mongo/` if the configured URI is remote or missing. Automated tests use disposable databases.

## Deployment and suppression plan

1. Build the backend into an empty output directory. Verify that the retired `classFeedbackEmail.service.js` is absent. Retain `CLASS_FEEDBACK_FROM` for in-app feedback and keep the shared email settings for other LMS mail.
2. Stop all old backend instances and any standalone class-feedback workers before starting the new version. The new version ignores historical class-feedback email metadata. Existing feedback forms and submitted history remain available. No database migration is required.
3. Verify a completed class appears in the student’s pending feedback and a submitted response appears in staff reports. Check existing mentoring and password-reset email health through monitoring.
4. If database suppression markers are needed, obtain separate approval and take a fresh read-only inventory. With old workers stopped, snapshot the affected email metadata. Mark only approved ClassFeedback records that are still unsubmitted, have no provider acceptance, have no failure marker, and have no active worker lease. Preserve all underlying feedback and delivery history. A rollback of these markers should restore only the fields changed by the approved operation.
5. Keep the sender removal in any rollback build. An earlier build that contains the retired sender can process existing or future records.

Detailed incident evidence is kept in an ignored local file.
