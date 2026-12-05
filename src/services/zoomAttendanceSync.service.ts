
import { ZoomIdentity } from '../models/ZoomIdentity.model';
import { LiveClass } from '../models/LiveClass.model';
import { Attendance } from '../models/Attendance.model';
import { Batch } from '../models/Batch.model';
import { User } from '../models/User.model';
import { ZoomRegistration } from '../models/ZoomRegistration.model';
import { getZoomPastParticipants } from './zoom.service';


// Normalize email address
const normalizeEmail = (email?: string): string =>
  String(email || '')
    .trim()
    .toLowerCase();


// Normalize Zoom participant name
const normalizeName = (name?: string): string =>
  String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');


// Sync attendance for a single live class
export const syncZoomAttendanceForLiveClass = async (
  liveClassId: string
): Promise<boolean> => {

  const cls = await LiveClass.findById(liveClassId);

  if (!cls || cls.status !== 'ended') {
    return false;
  }

  if (cls.zoomAttendanceSyncStatus === 'completed') {
    return true;
  }

  if (!cls.zoomMeetingUuid) {
    console.warn(
      `[Zoom Attendance] Missing UUID: ${liveClassId}`
    );

    return false;
  }


  // Save last sync attempt
  await LiveClass.findByIdAndUpdate(cls._id, {
    $set: {
      zoomAttendanceLastAttemptAt: new Date(),
    },
  });


  // Fetch actual Zoom participants
  const participants = await getZoomPastParticipants(
    cls.zoomMeetingUuid
  );

  if (!participants.length) {
    console.warn(
      `[Zoom Attendance] Empty participant report: ${liveClassId}`
    );

    return false;
  }


  // Fetch batch
  const batch = await Batch.findById(cls.batch);


  // Fetch historical attendance
  const existingAttendance = await Attendance.find({
    liveClass: cls._id,
  });


  // Fetch Zoom registrations
  const registrations = await ZoomRegistration.find({
    liveClass: cls._id,
  });


  // Fetch admin-verified Zoom identities
  const verifiedIdentities = await ZoomIdentity.find({
    batch: cls.batch,

    isVerified: true,

    verifiedBy: {
      $exists: true,
      $ne: null,
    },

    verifiedAt: {
      $exists: true,
      $ne: null,
    },
  });


  // Include current students and historical records
  const studentIds = new Set<string>([
    ...(batch?.students || []).map(
      id => String(id)
    ),

    ...existingAttendance.map(
      att => String(att.student)
    ),

    ...registrations.map(
      reg => String(reg.student)
    ),
  ]);

  if (!studentIds.size) {
    console.warn(
      `[Zoom Attendance] No students found: ${liveClassId}`
    );

    return false;
  }


  // Fetch eligible students
  const students = await User.find({
    _id: {
      $in: Array.from(studentIds),
    },

    role: 'student',

  }).select('_id email name');


  // Fetch all LMS students to check email uniqueness
  const allStudents = await User.find({
    role: 'student',
  }).select('_id email');


  const emailMap = new Map<string, string>();

  const duplicateEmails = new Set<string>();


  for (const student of allStudents) {

    const email = normalizeEmail(student.email);

    if (!email) continue;

    if (emailMap.has(email)) {

      duplicateEmails.add(email);

    } else {

      emailMap.set(
        email,
        String(student._id)
      );

    }
  }


  // Zoom registration mapping
  const registrationMap = new Map<string, string>();

  for (const registration of registrations) {

    registrationMap.set(
      registration.zoomRegistrantId,
      String(registration.student)
    );

  }


  // Admin-verified Zoom name mapping
  const identityMap = new Map<string, string>();

  const duplicateNames = new Set<string>();

  for (const identity of verifiedIdentities) {

    const name = normalizeName(identity.zoomName);

    const studentId = String(identity.student);

    if (!name) continue;

    if (
      identityMap.has(name) &&
      identityMap.get(name) !== studentId
    ) {
      duplicateNames.add(name);
      continue;
    }

    identityMap.set(name, studentId);
  }


  // Verified present students
  const presentStudents = new Set<string>();


  // Unmatched Zoom participants
  const unmatchedParticipants = new Set<string>();


  // Match Zoom participants with LMS students
  for (const participant of participants) {

    const duration = Number(
      participant.duration || 0
    );

    if (
      !Number.isFinite(duration) ||
      duration <= 0
    ) {
      continue;
    }


    const email = normalizeEmail(
      participant.user_email
    );

    const zoomName = normalizeName(
      participant.name
    );


    // Priority 1: Zoom registration ID
    const registeredStudent = participant.registrant_id

      ? registrationMap.get(
          participant.registrant_id
        )

      : undefined;


    // Priority 2: Unique email match
    const emailStudent =
      email && !duplicateEmails.has(email)

        ? emailMap.get(email)

        : undefined;


    // Priority 3: Admin-verified Zoom name mapping
    const mappedStudent =
      zoomName && !duplicateNames.has(zoomName)

        ? identityMap.get(zoomName)

        : undefined;


    // Detect conflicting identities
    const matchedIds = new Set(
      [
        registeredStudent,
        emailStudent,
        mappedStudent,
      ].filter(Boolean)
    );


    if (matchedIds.size > 1) {

      unmatchedParticipants.add(
        participant.name || 'Unknown'
      );

      console.warn(
        `[Zoom Attendance] Conflicting identity in class ${cls._id}`
      );

      continue;
    }


    // Select matched student
    const studentId =
      registeredStudent ||
      emailStudent ||
      mappedStudent;


    // Verify student belongs to the eligible records
    if (
      studentId &&
      studentIds.has(studentId)
    ) {

      presentStudents.add(studentId);

    } else {

      unmatchedParticipants.add(
        participant.name || 'Unknown'
      );

    }
  }


  // Save verified live attendance
  for (const student of students) {

    const studentId = String(student._id);

    if (!presentStudents.has(studentId)) {
      continue;
    }


    const filter = {
      liveClass: cls._id,
      student: student._id,
    };


    // Create attendance if record does not exist
    try {

      await Attendance.updateOne(
        filter,
        {
          $setOnInsert: {
            batch: cls.batch,
            status: 'present',
            attendanceSource: 'live',
            isManualOverride: false,
            markedAt: new Date(),
          },
        },
        {
          upsert: true,
        }
      );

    } catch (error) {

      // Handle concurrent insert safely
      const dbError = error as {
        code?: number;
      };

      if (dbError.code !== 11000) {
        throw error;
      }
    }


    // Update existing absent or legacy attendance
    // Preserve manual attendance overrides
    await Attendance.updateOne(
      {
        ...filter,

        isManualOverride: {
          $ne: true,
        },

        $or: [
          {
            status: {
              $ne: 'present',
            },
          },
          {
            attendanceSource: {
              $ne: 'live',
            },
          },
        ],
      },

      {
        $set: {
          status: 'present',
          attendanceSource: 'live',
          markedAt: new Date(),
        },
      }
    );
  }


  // Fetch resolved attendance records
  const verifiedRecords = await Attendance.find({
    liveClass: cls._id,

    $or: [
      {
        isManualOverride: true,
      },
      {
        status: 'present',
        attendanceSource: 'live',
      },
    ],

  }).select('student');


  const resolvedStudents = new Set(
    verifiedRecords.map(
      att => String(att.student)
    )
  );


  // Check unresolved learners
  const unresolvedStudents = Array.from(
    studentIds
  ).filter(
    id => !resolvedStudents.has(id)
  );



  // Unresolved learners remain pending until verified.
  // An unmatched-free participant report alone cannot prove absence.
  const allResolved =
    unresolvedStudents.length === 0;


  // Complete sync only when all eligible
  // student records have been resolved
  if (allResolved) {

    await LiveClass.findByIdAndUpdate(
      cls._id,

      {
        $set: {
          zoomAttendanceSyncStatus: 'completed',
        },
      }
    );

  }


  // Attendance sync summary
  console.log(
    `[Zoom Attendance] ${cls.classNumber} | ` +
    `Participants: ${participants.length} | ` +
    `Verified present: ${presentStudents.size} | ` +
    `Resolved: ${resolvedStudents.size} | ` +
    `Unresolved: ${unresolvedStudents.length} | ` +
    `Sync: ${allResolved ? 'completed' : 'pending'}`
  );


  if (unmatchedParticipants.size > 0) {

    console.log(
      `[Zoom Attendance] Unmatched participant names: ` +
      `${unmatchedParticipants.size}`
    );

  }


  return allResolved;
};



// Automatically sync pending Zoom attendance
export const syncPendingZoomAttendance = async () => {


  // Retry after 15 minutes
  const retryBefore = new Date(
    Date.now() - 15 * 60 * 1000
  );


  const classes = await LiveClass.find({

    status: 'ended',

    zoomAttendanceSyncStatus: {
      $ne: 'completed',
    },

    zoomMeetingUuid: {
      $exists: true,
      $nin: [null, ''],
    },

    $or: [

      {
        zoomAttendanceLastAttemptAt: {
          $exists: false,
        },
      },

      {
        zoomAttendanceLastAttemptAt: {
          $lt: retryBefore,
        },
      },

    ],

  })
    .sort({
      zoomAttendanceLastAttemptAt: 1,
      scheduledAt: 1,
    })
    .limit(20);


  let completed = 0;


  for (const cls of classes) {

    try {

      const result =
        await syncZoomAttendanceForLiveClass(
          String(cls._id)
        );

      if (result) {
        completed++;
      }

    } catch (error) {

      console.error(
        `[Zoom Attendance] Sync failed for ${cls._id}`,
        error
      );

    }
  }


  return {
    checked: classes.length,
    completed,
  };
};