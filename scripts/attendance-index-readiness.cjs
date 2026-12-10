'use strict';

const { MongoClient } = require('mongoose').mongo;
const modelNames = [
  'User', 'Attendance', 'Batch', 'BatchEnrollment', 'LectureProgress', 'LiveClass',
  'RecordedLecture', 'RecordingPlaybackSession', 'ZoomIdentity', 'ZoomRegistration',
];

const normalize = value => Array.isArray(value) ? value.map(normalize) :
  value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, normalize(value[key])])) : value;

const matches = (actual, keys, options = {}) =>
  JSON.stringify(Object.entries(actual.key)) === JSON.stringify(Object.entries(keys)) &&
  Boolean(actual.unique) === Boolean(options.unique) &&
  Boolean(actual.sparse) === Boolean(options.sparse) &&
  actual.expireAfterSeconds === options.expireAfterSeconds &&
  JSON.stringify(normalize(actual.partialFilterExpression)) === JSON.stringify(normalize(options.partialFilterExpression));

async function main() {
  const uri = process.env.ATTENDANCE_AUDIT_MONGO_URI;
  if (!uri) throw new Error('Set ATTENDANCE_AUDIT_MONGO_URI to an authorized read-only connection.');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
  try {
    await client.connect();
    const db = client.db();
    const hello = await db.command({ hello: 1 });
    const transactionsSupported = Boolean((hello.setName || hello.msg === 'isdbgrid') && hello.logicalSessionTimeoutMinutes);
    const missing = [];
    const engagement = require('../dist/models/LearnerEngagement.model');
    const models = [
      ...modelNames.map(name => require(`../dist/models/${name}.model`)[name]),
      engagement.LearnerEngagement, engagement.MentoringAttendanceEvidence, engagement.MentoringAttendanceAttempt,
    ];
    const groups = models.map(model => {
      const expected = model.schema.indexes();
      const name = model.modelName;
      if (name === 'User') expected.push([{ email: 1 }, {
        unique: true, partialFilterExpression: { email: { $type: 'string', $gt: '' } },
      }]);
      return { collection: model.collection.name, expected };
    });
    groups.push({ collection: 'bookings', expected: [[{ status: 1, dateTime: 1, _id: 1 }], [{ zoomMeetingId: 1 }]] });
    for (const { collection, expected } of groups) {
      let actual = [];
      try { actual = await db.collection(collection).indexes(); }
      catch (error) { if (error.code !== 26) throw error; }
      for (const [key, options = {}] of expected) {
        if (!actual.some(index => matches(index, key, options))) {
          missing.push({ collection, key,
            unique: !!options.unique, sparse: !!options.sparse,
            expireAfterSeconds: options.expireAfterSeconds, partialFilterExpression: options.partialFilterExpression });
        }
      }
    }
    console.log(JSON.stringify({ database: db.databaseName, transactionsSupported, missingOrMismatchedIndexes: missing }, null, 2));
    if (!transactionsSupported || missing.length) process.exitCode = 1;
  } finally {
    await client.close();
  }
}
main().catch(() => {
  console.error('Index readiness check failed. Verify the read-only connection, database name, and index-list privileges.');
  process.exitCode = 1;
});
