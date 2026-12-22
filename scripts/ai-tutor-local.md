# Local AI Tutor verification

From BritInstitute-LMS-Backend, use a local terminal and a disposable password of at least 16 characters. The isolated launcher needs an existing verified Groq configuration, the cached MongoDB 7.0.24 binary and dependencies in both repositories. It builds the frontend in a temporary directory. It does not start LMS jobs, use the configured Atlas URI or change the environment files.

```bash
npm run build
read -rs -p 'Temporary demo password: ' demo_password
BRIT_AI_DEMO_PASSWORD="$demo_password" node scripts/ai-local-preview.cjs
unset demo_password
```

1. Sign in at http://127.0.0.1:4188/login as `preview_superadmin`. Open Access Settings, enable the tutor and save.
2. Sign in at http://127.0.0.1:4187/login as `preview_student`. Use the temporary password for both accounts. The sample course contains only synthetic material.
3. Select a suggested topic, review the consent and send. Each accepted request can consume real Groq quota. Verify history and remaining questions. Use Ctrl+C to stop the local preview. Data is disposable.

The ordinary Atlas preview stays read-only. Configuration verification, environment activation, the Super Admin switch, active sessions, enrollment, enabled modes, approved material and quota are separate requirements. A saved switch alone cannot enable chat.

## Course restrictions

The server recognizes the educational topics and request formats in `src/services/aiCourseGuard.ts`. A topic must occur in an enabled, indexed course or batch document. The tutor derives standard requests locally. It sends no raw student questions, document text, chat answers, account IDs or titles to Groq. Optional previous context is limited to a standardized request for the same topic. An optional source reference contains only a public topic label from a share-approved source. Replies are model-generated educational explanations, not quotations of lesson text.

Add new public concepts and safe request patterns with tests before using the tutor for additional subject areas. Unsupported free-form questions, including pasted code, are declined. Historical conversations without course and source evidence are hidden. Removing approval or enrollment restricts access to affected conversations.

## Tests

After building, run `node scripts/ai-tutor.test.cjs` for isolated regression tests with a simulated provider. Use `BRIT_TEST_GROQ=1 AI_ASSISTANT_ENABLED=true node scripts/ai-tutor.test.cjs` only for an authorized live model check and one synthetic question. Both test paths use disposable MongoDB instances and the actual LMS login endpoint.
