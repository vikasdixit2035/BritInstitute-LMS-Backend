const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { test } = require('node:test');
const jwt = require('jsonwebtoken');
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'disposable-http-test-secret-at-least-32';
process.env.ZOOM_WEBHOOK_SECRET_TOKEN = 'disposable-local-webhook-secret';

const { app } = require('../dist/app');
const { User } = require('../dist/models/User.model');
const { LiveClass } = require('../dist/models/LiveClass.model');
const { Batch } = require('../dist/models/Batch.model');
const { Attendance } = require('../dist/models/Attendance.model');
const PlacementDrive = require('../dist/models/PlacementDrive').default;
const registration = require('../dist/services/zoomRegistration.service');

const owner = '000000000000000000000001';
const other = '000000000000000000000002';
const staff = '000000000000000000000003';
const disabled = '000000000000000000000004';
const profile = '000000000000000000000005';
const classId = '000000000000000000000006';
const payload = Buffer.from('Fixture resume');

test('release HTTP contracts use loopback, mocked models and no external providers', async t => {
  let link = 'https://example.zoom.us/j/123?pwd=test&tk=registration';
  const users = {
    [owner]: { role: 'student', isActive: true },
    [other]: { role: 'student', isActive: true },
    [staff]: { role: 'teacher', isActive: true },
    [disabled]: { role: 'admin', isActive: false },
  };
  t.mock.method(User, 'findById', async id => users[id]);
  t.mock.method(User, 'findOne', () => ({ select: async () => ({ _id: owner }) }));
  t.mock.method(Batch, 'exists', async () => true);
  t.mock.method(Attendance, 'findOne', async () => null);
  t.mock.method(LiveClass, 'findById', async () => ({
    _id: classId, batch: 'test', status: 'live', meetingLink: 'https://example.zoom.us/j/shared',
  }));
  t.mock.method(registration, 'getStudentZoomLink', async () => link);
  const lookup = t.mock.method(PlacementDrive, 'findOne', filter => ({
    select: async () => filter._id === profile && (!filter.student || filter.student === owner)
      ? { resumeFileName: 'CV.pdf', resumeData: payload } : null,
  }));
  const server = await new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
    server.once('error', reject);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = (id, role = 'student') => ({ Authorization: `Bearer ${jwt.sign({ id, role }, process.env.JWT_SECRET)}` });
  const resume = headers => fetch(`${base}/api/placement-drive/resume/${profile}`, { headers });

  await t.test('anonymous, cross-student, tampered role and inactive users cannot download resume data', async () => {
    assert.equal((await resume()).status, 401);
    assert.equal((await resume({ Authorization: 'Bearer invalid' })).status, 401);
    assert.equal((await resume(auth(disabled))).status, 403);
    assert.equal(lookup.mock.callCount(), 0);
    const denied = await resume(auth(other, 'superadmin'));
    assert.equal(denied.status, 404);
    assert.equal(lookup.mock.calls[0].arguments[0].student, other);
    assert.doesNotMatch(await denied.text(), /Fixture resume/);
  });

  await t.test('owner and authorized staff get attachment bytes with private caching', async () => {
    for (const id of [owner, staff]) {
      const result = await resume(auth(id));
      assert.equal(result.status, 200);
      assert.match(result.headers.get('content-disposition'), /^attachment/);
      assert.equal(result.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(Buffer.from(await result.arrayBuffer()), payload);
    }
  });

  await t.test('join API preserves the personal HTTPS link and rejects invalid navigation targets', async () => {
    const join = () => fetch(`${base}/api/live-classes/${classId}/attend`, { method: 'POST', headers: auth(owner) });
    const valid = await join();
    assert.equal(valid.status, 200);
    assert.equal((await valid.json()).meetingLink, link);
    link = 'example.zoom.us/j/123';
    assert.equal((await join()).status, 409);
  });

  await t.test('application verifies Zoom endpoint challenge and raw event signature', async () => {
    const endpoint = `${base}/api/zoom/webhook`;
    const sign = message => createHmac('sha256', process.env.ZOOM_WEBHOOK_SECRET_TOKEN).update(message).digest('hex');
    const post = (body, headers = {}) => fetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body,
    });
    const result = await post(JSON.stringify({ event: 'endpoint.url_validation', payload: { plainToken: 'local-challenge' } }));
    assert.deepEqual(await result.json(), { plainToken: 'local-challenge', encryptedToken: sign('local-challenge') });
    const body = JSON.stringify({ event: 'fixture.noop' });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = 'v0=' + sign(`v0:${timestamp}:${body}`);
    assert.equal((await post(body, { 'x-zm-request-timestamp': timestamp, 'x-zm-signature': signature })).status, 200);
    assert.equal((await post(body + ' ', { 'x-zm-request-timestamp': timestamp, 'x-zm-signature': signature })).status, 401);
  });
});
