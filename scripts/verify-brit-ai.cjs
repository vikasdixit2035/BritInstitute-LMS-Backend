// Run once on a confirmed free organization. No LMS bootstrap or database.
const { configuration, groq, prompt, TutorError } = require('../dist/services/aiGroq');
const fs = require('node:fs');
(async () => {
  const config = configuration();
  if (!config.configured) throw new Error();
  await groq(null, AbortSignal.timeout(30000));
  const result = await groq(
    prompt('Explain a Topic', 'What does SQL COUNT(*) count? Answer in one sentence.', '', ''),
    AbortSignal.timeout(30000),
  );
  if (!/rows?/i.test(result.answer) || result.answer.includes(config.key)) throw new Error();
  console.log(result.answer.replace(/[\x00-\x1f]/g, ' '), result.tokens, result.hints);
  if (
    !config.verified &&
    !process.env.AI_VERIFIED &&
    !/^AI_VERIFIED=/m.test(fs.readFileSync('.env.ai.local', 'utf8'))
  )
    fs.appendFileSync('.env.ai.local', '\nAI_VERIFIED=' + config.fingerprint + '\n');
})().catch((e) => {
  console.error(
    e instanceof TutorError
      ? e.message
      : 'Verification incomplete. Check fresh key, Free confirmation and connection.',
  );
  process.exitCode = 1;
});
