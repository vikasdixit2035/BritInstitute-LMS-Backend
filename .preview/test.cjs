const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const { previewApp, verifyRole } = require('./server.cjs');
const { User } = require('../src/models/User.model');
const mongoose = require('mongoose');

test('requires one database-specific read role', () => {
  const read = { role: 'read', db: 'example' };
  const check = (...roles) => verifyRole({
    authenticatedUsers: [{ user: 'viewer', db: 'admin' }], authenticatedUserRoles: roles,
  }, 'example', 'viewer');
  check(read);
  assert.throws(() => check());
  assert.throws(() => check({ ...read, db: 'other' }));
  assert.throws(() => check({ ...read, role: 'readWrite' }));
  assert.throws(() => check(read, { role: 'atlasAdmin', db: 'admin' }));
  assert.equal(mongoose.get('autoIndex'), false);
  assert.equal(mongoose.get('autoCreate'), false);
});

test('preview sessions and dashboard access without a database', async t => {
  const user = { id: '1', role: 'superadmin', isActive: true, comparePassword: async p => p === 'valid' };
  const query = () => ({ select: async () => user });
  t.mock.method(User, 'findOne', query);
  t.mock.method(User, 'findById', query);
  t.mock.method(User, 'countDocuments', async () => 1);
  const server = previewApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  let token = '';
  function request(path, method = 'GET', password, origin = 'http://localhost:5173') {
    return new Promise((resolve, reject) => {
      const req = require('node:http').request({
        hostname: '127.0.0.1', port: server.address().port, path: '/api/' + path, method,
        headers: { host: 'localhost:5001', origin, authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      }, res => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => resolve({ status: res.statusCode, body }));
      });
      req.on('error', reject);
      req.end(password ? JSON.stringify({ username: 'example', password }) : undefined);
    });
  }
  assert.equal((await request('auth/me')).status, 401);
  assert.equal((await request('auth/login', 'POST', 'valid', 'https://example.com')).status, 403);
  assert.equal((await request('auth/login', 'POST', 'wrong')).status, 401);
  token = JSON.parse((await request('auth/login', 'POST', 'valid')).body).token;
  assert.equal((await request('auth/me')).status, 200);
  assert.equal((await request('superadmin/stats')).status, 200);
  assert.equal((await request('auth/heartbeat', 'POST')).status, 200);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.equal((await request('superadmin/teachers', method)).status, 403);
  }
  assert.equal((await request('auth/password', 'PUT')).status, 403);
  user.isActive = false;
  assert.equal((await request('auth/me')).status, 403);
  user.isActive = true;
  assert.equal((await request('auth/logout', 'POST')).status, 200);
  assert.equal((await request('auth/me')).status, 401);
});

test('learner preview restricts sessions to the authenticated learner and never reaches admin reads', async t => {
  const profile = { id:'student-id', role:'student', isActive:true, enrolledCourse:'course-id',
    async populate(field) {
      assert.equal(field,'enrolledCourse');
      this.enrolledCourse = { _id:'course-id' };
    } };
  const login = { ...profile, comparePassword: async p => p === 'valid' };
  t.mock.method(User, 'findOne', filter => {
    assert.deepEqual(filter, {username:'learner',role:{$in:['superadmin','student']}});
    return {select: async () => login};
  });
  t.mock.method(User, 'findById', id => {
    assert.equal(id,profile.id);
    return {select: async () => profile};
  });
  const app = previewApp(
    admin => admin.get('/api/preview/attendance', (_, res) => res.sendStatus(200)),
    student => student.get('/api/live-classes/me', (req,res) => res.json({id:req.user.id}))
  );
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  let token = '';
  function request(path, method = 'GET', password) {
    return new Promise((resolve,reject) => {
      const req = require('node:http').request({
        hostname:'127.0.0.1', port:server.address().port, path:'/api/'+path, method,
        headers:{host:'localhost:5001',origin:'http://localhost:5173',authorization:'Bearer '+token,'content-type':'application/json'}
      }, res => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => resolve({status:res.statusCode,body}));
      });
      req.on('error',reject);
      req.end(password ? JSON.stringify({username:' Learner ',password}) : undefined);
    });
  }
  login.isActive = false;
  assert.equal((await request('auth/login','POST','valid')).status,401);
  login.isActive = true;
  assert.equal((await request('auth/login','POST','wrong')).status,401);
  const result = await request('auth/login','POST','valid');
  assert.equal(result.status,200);
  token = JSON.parse(result.body).token;
  assert.equal(JSON.parse((await request('auth/me')).body).user.enrolledCourse._id,'course-id');
  assert.equal((await request('auth/heartbeat','POST')).status,200);
  assert.equal(JSON.parse((await request('live-classes/me')).body).id,profile.id);
  for (const path of ['superadmin/stats','admin/users','preview/attendance','live-classes/attendance/student/other']) {
    assert.equal((await request(path)).status,403);
  }
  assert.equal((await request('live-classes/me','POST')).status,403);
  profile.role = 'superadmin';
  assert.equal((await request('superadmin/stats')).status,403);
  profile.role = 'student';
  assert.equal((await request('auth/logout','POST')).status,200);
  assert.equal((await request('auth/me')).status,401);
});
