const { test } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

test('email code resets the password once and the new credentials sign in', async t => {
  process.env.RESEND_API_KEY = 'local-test';
  process.env.NODE_ENV = 'test';
  const { User } = require('../dist/models/User.model');
  const { setEmailFixtureEndpoint } = require('../dist/services/resend.service');
  const endpoint = 'http://127.0.0.1:12345/emails';
  setEmailFixtureEndpoint(endpoint);
  t.after(() => setEmailFixtureEndpoint());
  const { app } = require('../dist/app');
  const mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
  t.after(async () => { await mongoose.disconnect(); await mongo.stop(); });
  await mongoose.connect(mongo.getUri());
  const username = 'reset-student';
  const email = 'student@example.test';
  const oldPassword = 'PreviousPass1';
  const newPassword = 'ReplacementPass2';
  await User.create({ name: 'Test Student', username, email, password: oldPassword, password2: 'legacy-test-field' });

  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const http = global.fetch;
  const mail = [];
  let rejectDelivery = true;
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, endpoint);
    if (rejectDelivery) return Response.json({ name: 'rate_limit_exceeded' }, { status: 429 });
    mail.push(JSON.parse(options.body));
    return Response.json({ id: 'mock-email' });
  });
  const post = (route, body) => http(`http://127.0.0.1:${server.address().port}/api/auth/${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const request = () => post('forgot-password', { username });
  const reset = otp => post('reset-password', { username, otp, newPassword });
  assert.equal((await post('forgot-password', {})).status, 400);
  assert.equal((await post('reset-password', {})).status, 400);
  const unknown = await post('forgot-password', { username: 'missing' });
  assert.equal(mail.length, 0);
  assert.equal((await request()).status, 503);
  rejectDelivery = false;
  assert.deepEqual(await (await request()).json(), await unknown.json());
  await request();
  assert.equal(mail.length, 1);
  assert.deepEqual(mail[0].to, [email]);
  const code = () => mail.at(-1).text.match(/\b\d{6}\b/)[0];
  assert.equal((await post('reset-password', { username, otp: code(), newPassword: 'weak' })).status, 400);
  const wrong = code() === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await reset(wrong)).status, 400);
  assert.equal((await reset(code())).status, 400);
  await User.updateOne({ username }, { $set: { 'passwordReset.sentAt': new Date(0) } });
  await request();
  assert.equal(mail.length, 2);
  const concurrent = await Promise.all([reset(code()), reset(code())]);
  assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 400]);
  assert.equal((await reset(code())).status, 400);
  assert.equal((await post('login', { username, password: oldPassword })).status, 401);
  assert.ok((await (await post('login', { username, password: newPassword })).json()).token);
  assert.equal((await User.findOne({ username }).select('+password2')).password2, newPassword);
  await request();
  await User.updateOne({ username }, { $set: { 'passwordReset.expiresAt': new Date(0) } });
  assert.equal((await reset(code())).status, 400);
});
