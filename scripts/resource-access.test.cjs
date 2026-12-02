const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { setTimeout } = require('node:timers/promises');
const { test } = require('node:test');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

test('resource access records are private, batch-scoped and persistent', async (t) => {
  process.env.JWT_SECRET = 'local-resource-access-test';
  process.env.NODE_ENV = 'test';
  const { app } = require('../dist/app');
  const { projectUploadDir } = require('../dist/middleware/projectUpload.middleware');
  const { Batch } = require('../dist/models/Batch.model');
  const { Project } = require('../dist/models/Project.model');
  const { ResourceAccess } = require('../dist/models/ResourceAccess.model');
  const { StudyMaterial } = require('../dist/models/StudyMaterial.model');
  const { User } = require('../dist/models/User.model');

  const mongo = await MongoMemoryServer.create({ binary: { version: '7.0.24' } });
  t.after(async () => { await mongoose.disconnect(); await mongo.stop(); });
  await mongoose.connect(mongo.getUri());

  const makeUser = (username, role = 'student') => User.create({ name: username, username, role, password: 'only-for-testing', password2: 'legacy-test-field' });
  const [admin, learner, classmate, outsider] = await Promise.all([
    makeUser('admin', 'admin'), makeUser('learner'), makeUser('classmate'), makeUser('outsider'),
  ]);
  const batch = await Batch.create({
    name: 'Test batch', course: new mongoose.Types.ObjectId(), startDate: new Date(),
    students: [learner._id, classmate._id], createdBy: admin._id,
  });
  const resource = { batch: batch._id, uploadedBy: admin._id };
  const fileName = `resource-access-test-${randomUUID()}.zip`;
  const zip = Buffer.from('504b0506000000000000000000000000000000000000', 'hex');
  const filePath = path.join(projectUploadDir, fileName);
  await fs.writeFile(filePath, zip, { flag: 'wx' });
  t.after(() => fs.unlink(filePath));
  const [material, linkProject, zipProject, missingZip] = await Promise.all([
    StudyMaterial.create({ ...resource, title: 'Study link', materialUrl: 'https://example.test/material.pdf' }),
    Project.create({ ...resource, name: 'Drive project', resourceType: 'drive', resourceUrl: 'https://drive.google.com/file/d/test/view' }),
    Project.create({ ...resource, name: 'ZIP project', resourceType: 'zip', fileName, originalFileName: 'project.zip' }),
    Project.create({ ...resource, name: 'Missing ZIP', resourceType: 'zip', fileName: `missing-${fileName}` }),
  ]);

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => server.once('listening', resolve).once('error', reject));
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const request = (route, user, method = 'GET', headers = {}) => {
    if (user) {
      const token = jwt.sign({ id: String(user._id), role: user.role, username: user.username }, process.env.JWT_SECRET);
      headers = { ...headers, Authorization: `Bearer ${token}` };
    }
    return fetch(`http://127.0.0.1:${server.address().port}/api/${route}`, { method, headers });
  };
  const unopened = { firstOpenedAt: null, firstDownloadedAt: null };
  const materialRoute = `study-materials/${material._id}/access`;
  const linkRoute = `projects/${linkProject._id}/access`;
  const zipRoute = `projects/${zipProject._id}/download`;
  const zipReport = `projects/${zipProject._id}/access`;
  const getReport = async (route) => (await (await request(route, admin)).json()).learners;
  const getProjectAccess = async (user, project) => {
    const { projects } = await (await request('projects', user)).json();
    return projects.find((item) => item._id === String(project._id)).access;
  };

  assert.deepEqual((await (await request('study-materials', learner)).json()).materials[0].access, unopened);
  assert.equal((await request(materialRoute, null, 'POST')).status, 401);
  assert.equal((await request(materialRoute, outsider, 'POST')).status, 403);
  assert.equal((await request(materialRoute, admin, 'POST')).status, 403);
  assert.equal((await request(materialRoute, learner)).status, 403);
  assert.equal((await request('projects/invalid/access', learner, 'POST')).status, 400);
  assert.equal((await request(`projects/${new mongoose.Types.ObjectId()}/access`, learner, 'POST')).status, 404);

  const responses = await Promise.all(Array.from({ length: 5 }, () => request(materialRoute, learner, 'POST')));
  assert.deepEqual(responses.map((response) => response.status), [200, 200, 200, 200, 200]);
  const firstOpenedAt = (await Promise.all(responses.map(async (response) => (await response.json()).access.firstOpenedAt))).sort()[0];
  await setTimeout(25);
  const opened = (await (await request(materialRoute, learner, 'POST')).json()).access;
  assert.ok(firstOpenedAt);
  assert.equal(opened.firstOpenedAt, firstOpenedAt);
  assert.equal(opened.firstDownloadedAt, null);
  assert.equal(await ResourceAccess.countDocuments({ resource: material._id }), 1);
  assert.deepEqual((await (await request('study-materials', learner)).json()).materials[0].access, opened);
  assert.deepEqual((await (await request('study-materials', classmate)).json()).materials[0].access, unopened);
  assert.deepEqual((await getReport(materialRoute)).map(({ username, firstOpenedAt }) => [username, firstOpenedAt]), [
    ['classmate', null], ['learner', opened.firstOpenedAt],
  ]);

  const openedProject = await request(linkRoute, learner, 'POST');
  assert.equal(openedProject.status, 200);
  assert.deepEqual(await getProjectAccess(learner, linkProject), (await openedProject.json()).access);
  assert.equal((await request(zipReport, learner, 'POST')).status, 400);
  assert.equal((await request(zipRoute, outsider)).status, 403);
  assert.equal((await request(`projects/${missingZip._id}/download`, learner)).status, 500);
  assert.deepEqual(await getProjectAccess(learner, missingZip), unopened);
  assert.equal((await request(zipRoute, learner, 'HEAD')).status, 200);
  const partial = await request(zipRoute, learner, 'GET', { Range: 'bytes=0-3' });
  assert.equal(partial.status, 206);
  await partial.arrayBuffer();
  await (await request(zipRoute, admin)).arrayBuffer();
  assert.equal(await ResourceAccess.countDocuments({ resource: zipProject._id }), 0);

  const download = await request(zipRoute, learner);
  assert.equal(download.status, 200);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), zip);
  let access;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    access = await getProjectAccess(learner, zipProject);
    if (access.firstDownloadedAt) break;
    await setTimeout(25);
  }
  assert.ok(access.firstDownloadedAt);
  assert.deepEqual(await getProjectAccess(classmate, zipProject), unopened);
  assert.deepEqual((await getReport(zipReport)).map(({ username, firstDownloadedAt }) => [username, firstDownloadedAt]), [
    ['classmate', null], ['learner', access.firstDownloadedAt],
  ]);

  await Batch.updateOne({ _id: batch._id }, { isActive: false });
  assert.equal((await request(linkRoute, learner, 'POST')).status, 403);
  assert.equal((await request(zipRoute, learner)).status, 403);
  assert.equal((await getReport(zipReport))[1].firstDownloadedAt, access.firstDownloadedAt);
});
