'use strict';
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { User } = require('../dist/models/User.model');
const { Batch } = require('../dist/models/Batch.model');
const { recordingBatchLimit } = require('../dist/services/studentRecordingAccess');
const { LearnerAccess, AccessChange, loadAccess } = require('../dist/services/learnerAccess');

async function migrate() {
  const user = await User.findOne({ username: 'james11', role: 'student' }).select('_id').lean();
  assert(user, 'Missing learner');
  const student = String(user._id);
  const allowed = recordingBatchLimit(student);
  assert(allowed, 'Legacy identity mismatch');
  const existing = await LearnerAccess.findById(student).lean();
  if (existing) {
    assert(existing.recordingWhitelist?.map(String).includes(allowed), 'Conflicting policy');
    return 'Already migrated. Current settings retained.';
  }
  const batches = await Batch.find().select('name students isActive').lean();
  const december = batches.find((b) => String(b._id) === allowed);
  assert(
    december?.isActive &&
      /december/i.test(december.name) &&
      december.students.some((id) => String(id) === student),
  );
  for (const [id, month] of [
    ['6a97f4d7bd2e6590ca0997ea', /september/i],
    ['6afdb06baf46f0abc9564b24', /november/i],
  ])
    assert(
      batches.some((b) => String(b._id) === id && month.test(b.name)),
      'Batch identity mismatch',
    );
  await mongoose.connection.transaction(async (session) => {
    await LearnerAccess.create([{ _id: student, recordingWhitelist: [allowed], revision: 1 }], { session });
    const access = await loadAccess(student, session);
    assert(!access.needsMigration);
    for (const b of batches) assert.equal(access.allows(b._id, 'recordings'), String(b._id) === allowed);
    await AccessChange.create(
      [
        {
          student,
          batch: allowed,
          revision: 1,
          migration: 'legacy-recording-whitelist-v1',
          after: access.get(allowed),
        },
      ],
      { session },
    );
  });
  return 'Verified December-only policy';
}
module.exports = migrate;
if (require.main === module) {
  const uri = process.env.LEARNER_MIGRATION_URI;
  assert(
    /^mongodb:\/\/127\.0\.0\.1:\d+\/brit_learner_dev(\?|$)/.test(uri || '') && !uri.includes('@'),
    'Explicit local development URI required',
  );
  mongoose
    .connect(uri, { directConnection: true, autoIndex: false, autoCreate: false })
    .then(async () => {
      await AccessChange.createIndexes();
      console.log(await migrate());
    })
    .catch((error) => {
      console.error(error.name, 'Migration failed');
      process.exitCode = 1;
    })
    .finally(() => mongoose.disconnect());
}
