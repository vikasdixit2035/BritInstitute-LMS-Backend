# Local LMS preview

Use the existing frontend at http://localhost:5173. If it is stopped, run
`npm run dev -- --host localhost --port 5173 --strictPort` in BritInstitute-LMS-Front.
Keep its API URL at http://localhost:5001/api. Use a fresh private window after switching modes.

## Local preview using the configured Atlas connection

From the backend directory run `npm run dev` with port 5001 free. This separate development process targets only Atlas database `test`. It does not run the application bootstrap or use the production session store. Use `npm run dev -- --host localhost --port 5173 --strictPort` in the frontend directory. Open http://localhost:5173/login and check for the green preview badge before entering your original Super Admin or active student credentials. Students can view their own dashboard and permitted course data. Admin reports and write actions are blocked for students. A new login replaces the previous in-memory session. Log out or stop the preview with Ctrl+C to invalidate it.

This mode reuses the configured MongoDB account. Its write restriction is enforced in this process through an allowlist of MongoDB commands and selected HTTP reads. It does not change Atlas permissions. Run `node --test .preview/atlas.test.cjs` after driver changes. Use the dedicated read-role launcher below for database-enforced permissions. Keep data and credentials out of logs. Use `npm run dev:local` for the separate local test database.

## One-time Atlas setup for a dedicated read-only account

1. In Atlas Data Explorer on the original cluster, confirm the database containing the original LMS users and courses. The current URI has no explicit database name. Verify the database before choosing it.
2. In Database Access create a separate password-authenticated **database user**, with a generated password in a password manager. Under specific privileges choose only the built-in **read** role for that one database, all collections. Restrict access to the original cluster. Avoid project-wide roles, readAnyDatabase, additional privileges and write permissions. Ask the Atlas owner if you cannot assign this exact role.
3. Use an existing approved network path or allow only your current public IP temporarily in Network Access. Never allow all addresses. Keep credentials out of chat, shell commands, frontend files and .env.

## Switch to preview

Stop the testing backend with Ctrl+C in its terminal to release port 5001. Leave the frontend running. In BritInstitute-LMS-Backend run

    bash .preview/start.sh

Enter the confirmed database name, dedicated Atlas username and raw Atlas password at the hidden password prompt. The script uses the host from the existing .env and rejects its username. It verifies the authenticated role before reading LMS records. A failure never starts the test backend. Check the terminal for the ready message and http://localhost:5001/ for read-only preview mode.

Open http://localhost:5173/superadmin in a fresh private window. Confirm the green read-only preview label before entering your original LMS username and password. One in-memory session lasts 30 minutes maximum. Log out or stop the server to end it. The dashboard reads stored engagement summaries, lists and learner details. Stats and teacher reads are also available. Other API actions including edits, resets, exports and integrations are blocked. Existing controls may still appear. No jobs refresh the stored reports.

## Return to testing

Close the preview window and press Ctrl+C in the preview terminal. Run
`npm run dev:local` in the backend for the existing local .local-mongo testing workflow.
Use test credentials only. Always reload the frontend after switching backends.

Run offline checks with `node -r ts-node/register/transpile-only .preview/test.cjs` from the backend.
