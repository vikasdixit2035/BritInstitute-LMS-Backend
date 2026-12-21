// Local-only entry point. Never import app.ts, jobs, migrations or database startup.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const { MongoClient } = mongoose.mongo;

function checkCommand(db, command) {
  const name = Object.keys(command)[0];
  if (['hello','ismaster','isMaster','saslStart','saslContinue','endSessions','ping','getnonce'].includes(name)) return;
  if (db !== 'test' || !['find','aggregate','getMore','killCursors','count','distinct'].includes(name))
    throw Error('Preview blocked MongoDB command: ' + name);
  if (name === 'aggregate') {
    const inspect = value => {
      if (!value || typeof value !== 'object' || value._bsontype || Buffer.isBuffer(value)) return;
      for (const [key, child] of Object.entries(value)) {
        if (['$out','$merge','$function','$accumulator','$where'].includes(key)) throw Error('Preview blocked aggregation stage');
        inspect(child);
      }
    };
    if (!Array.isArray(command.pipeline)) throw Error('Invalid read pipeline');
    inspect(command.pipeline);
  }
}

function guardDriver() {
  // Guard the exact driver used by Mongoose, before any connection is opened.
  const driver = require.resolve('mongodb', { paths: [require.resolve('mongoose')] });
  const { Connection } = require(path.join(path.dirname(driver), 'cmap/connection.js'));
  const send = Connection.prototype.sendCommand;
  if (require(driver).MongoClient !== MongoClient || typeof send !== 'function') throw Error('Unsupported MongoDB driver');
  Object.defineProperty(Connection.prototype, 'sendCommand', {
    configurable: false, writable: false,
    value: async function* (ns, command, ...rest) {
      checkCommand(ns.db, command);
      yield* send.call(this, ns, command, ...rest);
    },
  });
}

function mountReads(app) {
  // Called only after previewApp validates the local Super Admin session.
  const controller = name => require('../src/controllers/' + name + '.controller');
  const { LiveClass } = require('../src/models/LiveClass.model');
  const { Attendance } = require('../src/models/Attendance.model');
  app.set('json replacer', (key, value) =>
    /^(password.*|meetingLink|zoomStartUrl|start_url|joinUrl|zoomAttendanceLeaseToken|error|access_token|refresh_token|approvalToken|secret)$/i.test(key) ? undefined : value);
  app.use((req, res, next) => req.method === 'GET' ? next() : res.status(403).json({message:'Read-only Atlas preview'}));
  function reads(prefix, file, routes) {
    const handlers = controller(file);
    for (const [url, name] of Object.entries(routes)) app.get('/api/' + prefix + url, handlers[name]);
  }
  reads('admin','admin',{'/stats':'getStats','/activity':'getActivityAnalytics','/users':'getUsers',
    '/teachers':'getTeachersForCourseAccess','/courses':'getCourses'});
  reads('admin','studentClassReport',{'/students/:studentId/class-report':'getStudentClassReport'});
  reads('admin/batches','batch',{'':'getBatches','/:id':'getBatch','/:id/students/former':'getFormerBatchStudents',
    '/:id/students/:studentId/report':'getStudentBatchReport'});
  reads('superadmin','zoomAttendanceReview',{'/live-classes/:id/attendance-review':'getZoomAttendanceReview'});
  reads('live-classes','liveClass',{'/attendance/student/:studentId':'getStudentAttendance','/attendance/class/:classId':'getClassAttendance'});
  reads('live-classes','attendanceRevision',{'/attendance/revision/:studentId':'readAttendanceRevision'});
  // Production list handlers expire scheduled classes. This path only reads the stored documents.
  app.get(['/api/live-classes','/api/live-classes/batch/:batchId'], async (req,res) => {
    try {
      const liveClasses = await LiveClass.find(req.params.batchId ? {batch:req.params.batchId} : {})
        .select('-zoomStartUrl -meetingLink').populate({ path:'batch', select:'name course', populate:{path:'course',select:'title'} })
        .populate('instructor','name username').sort({scheduledAt:-1}).lean();
      res.json({ success:true, liveClasses });
    } catch { res.sendStatus(503); }
  });
  app.get('/api/preview/attendance', async (_,res) => {
    try {
      const attendance = await Attendance.find().select('student batch liveClass status markedAt attendanceSource isManualOverride')
        .sort({markedAt:-1}).lean();
      res.json({success:true, attendance});
    } catch { res.sendStatus(503); }
  });
  reads('recorded','recorded',{'':'getAllLectures','/batch/:batchId':'getLecturesByBatch'});
  reads('curriculums','curriculum',{'/defaults':'getDefaultCurriculums'});
  // The standard GET creates a curriculum when missing. Only show stored documents here.
  app.get('/api/curriculums/batch/:batchId', async (req,res) => {
    try {
      const { Curriculum } = require('../src/models/Curriculum.model');
      const curriculum = await Curriculum.findOne({batch:req.params.batchId}).populate('course','title description').lean();
      if (!curriculum) return res.status(404).json({message:'No saved curriculum for this batch'});
      res.json({success:true, curriculum});
    } catch { res.sendStatus(503); }
  });
  reads('assignments','assignment',{'':'getAllAssignments','/batch/:batchId':'getAssignmentsByBatch','/:id/submissions':'getAssignmentSubmissions'});
  reads('sessions','booking',{'/mentors':'getMentors','/admin':'adminGetBookings'});
  reads('foundation','foundation',{'':'getFoundationResources'});
  reads('study-materials','studyMaterial',{'':'getStudyMaterials'});
  reads('projects','project',{'':'getProjects'});
  app.get('/api/placement-drive/admin/all',require('../src/controllers/placementDriveController').getAllPlacementProfiles);
  // Reuse selected inline GET handlers under preview session authentication only.
  function inline(prefix, file, paths) {
    const router = require('../src/routes/' + file + '.routes').default;
    for (const url of paths) {
      const route = router.stack.find(layer => layer.route?.methods.get && layer.route.path === url)?.route;
      if (!route) throw Error('Missing preview route');
      app.get('/api/' + prefix + url, route.stack.at(-1).handle);
    }
  }
  inline('superadmin/learners','learnerManagement',['/batches','/batches/:batch/classes','/students/:student','/classes/:id']);
  inline('operations','operations',['/overview','/automation','/notifications','/filters']);
  inline('class-feedback','classFeedback',['/admin/report']);
  inline('student-success','studentSuccess',['/','/:id/image/:kind']);
  inline('ai-assistant','aiAssistant',['/admin','/admin/sources/:batch']);
}

function mountStudentReads(router) {
  // Use only self-scoped handlers. No student identifier comes from the URL.
  const controller = name => require('../src/controllers/' + name + '.controller');
  const live = controller('liveClass');
  const booking = controller('booking');
  router.get('/api/student-portal/summary', controller('studentPortal').getStudentPortalSummary);
  router.get('/api/live-classes/me', live.getStudentLiveClasses);
  router.get('/api/live-classes/ongoing', live.getOngoingStudentClasses);
  router.get('/api/live-classes/attendance/me', live.getStudentAttendance);
  router.get('/api/live-classes/attendance/revision', controller('attendanceRevision').readAttendanceRevision);
  router.get('/api/recorded/me', controller('recorded').getStudentLectures);
  router.get('/api/assignments/me', controller('assignment').getStudentAssignments);
  router.get('/api/sessions/me', booking.getMyBookings);
  router.get('/api/sessions/mentors', booking.getMentors);
  router.get('/api/sessions/mentors/:mentorId/availability', booking.getMentorAvailability);
  router.get('/api/foundation', controller('foundation').getFoundationResources);
  router.get('/api/study-materials', controller('studyMaterial').getStudyMaterials);
  router.get('/api/projects', controller('project').getProjects);
  router.get('/api/placement-drive/mine', require('../src/controllers/placementDriveController').getMyPlacementProfile);
  // Normal curriculum and feedback GETs can create records. Read saved documents only.
  router.get('/api/curriculums/me', async (req, res) => {
    try {
      const { loadAccess } = require('../src/services/learnerAccess');
      const { Batch } = require('../src/models/Batch.model');
      const { Curriculum } = require('../src/models/Curriculum.model');
      const access = await loadAccess(req.user.id);
      const batches = await Batch.find({students:req.user.id,isActive:true}).select('name course startDate').sort({startDate:-1}).lean();
      const batch = batches.find(item => access.allows(item._id, 'resources'));
      const curriculum = batch ? await Curriculum.findOne({batch:batch._id}).populate('course','title description').lean() : null;
      res.json({success:true, curriculum, batch});
    } catch { res.sendStatus(503); }
  });
  router.get('/api/class-feedback/me', async (req, res) => {
    try {
      const { ClassFeedback } = require('../src/models/ClassFeedback.model');
      const feedback = await ClassFeedback.find({student:req.user.id,submittedAt:{$exists:false}})
        .populate('instructor','name').populate('batch','name').sort({createdAt:-1}).limit(20).lean();
      res.json({success:true, feedback});
    } catch { res.sendStatus(503); }
  });
}

async function connect() {
  if (process.env.NODE_ENV === 'production') throw Error('Preview requires local development');
  const env = dotenv.parse(fs.readFileSync(path.join(__dirname,'../.env')));
  const url = new URL(env.MONGO_URI);
  if (url.protocol !== 'mongodb+srv:' || !url.hostname.endsWith('.mongodb.net') ||
      !['','/','/test'].includes(url.pathname)) throw Error('Unexpected database target');
  guardDriver();
  mongoose.set('autoIndex',false);
  mongoose.set('autoCreate',false);
  mongoose.set('bufferCommands',false);
  // Keep service credentials out of imported controllers. No production JWT or mail providers.
  dotenv.config = () => ({ parsed:{} });
  for (const key of Object.keys(process.env)) {
    if (/^(ZOOM_|RESEND_|TEST_RESEND_|SMTP_|OPENAI_|JWT_|MONGO_|ENABLE_LIVE_TEST_EMAIL)/.test(key)) delete process.env[key];
  }
  for (const key of ['ATTENDANCE_HISTORY_CUTOFF','ENGAGEMENT_HOLIDAYS','CLASS_FEEDBACK_FROM','ZOOM_MENTORING_ATTENDANCE_FROM']) {
    if (env[key]) process.env[key] = env[key];
  }
  global.fetch = async () => { throw Error('External integrations disabled in preview'); };
  const client = new MongoClient(env.MONGO_URI, {dbName:'test',retryWrites:false,serverSelectionTimeoutMS:12000, maxPoolSize:10});
  await client.connect();
  if (client.db().databaseName !== 'test') throw Error('Unexpected database');
  const {previewApp} = require('./server.cjs');
  mongoose.connection.setClient(client);
  if (!await require('../src/models/User.model').User.exists({role:'superadmin',isActive:true})) throw Error('No active Super Admin');
  return previewApp(mountReads, mountStudentReads);
}
if (require.main === module) {
  connect().then(app => app.listen(5001,'127.0.0.1',()=>console.log('Read-only Atlas preview ready on localhost:5001'))
    .on('error',()=>process.exit(1))).catch(error=>{
      console.error('Preview startup stopped',error.name,error.code || '',error.message?.startsWith('Preview blocked') ? error.message : '');
      process.exit(1);
    });
}
module.exports = {connect,checkCommand,mountStudentReads};
