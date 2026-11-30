
// export interface ChatbotFAQ {
//   category: string;
//   keywords: string[];
//   answer: string;
// }

// export const chatbotKnowledgeBase: ChatbotFAQ[] = [
//   {
//     category: 'Attendance Issue',

//     keywords: [
//       'attendance',
//       'absent',
//       'present',
//       'attendance percentage',
//       'attendance not updating',
//       'attendance incorrect',
//       'attendance not showing',
//     ],

//     answer: `Please follow these steps:

// 1. Open your LMS student dashboard.
// 2. Go to the Attendance section.
// 3. Check your live and recorded lecture attendance.
// 4. Refresh your dashboard.

// If you missed a live class, you can check its recorded lecture.

// Watching both live and recorded versions of the same class should not result in double attendance.

// If your attendance is still incorrect, please contact our support team.`,
//   },

//   {
//     category: 'Live Class Issue',

//     keywords: [
//       'live class',
//       'zoom',
//       'meeting',
//       'join class',
//       'meeting link',
//       'join link',
//       'upcoming class',
//       'class timing',
//       'live session',
//     ],

//     answer: `To join your live class:

// 1. Open your LMS dashboard.
// 2. Go to the Live Classes section.
// 3. Check your class date and time.
// 4. Click Join when the class is available.
// 5. Make sure your internet connection is stable.

// If the meeting link is unavailable or you cannot join, please contact our support team.`,
//   },

//   {
//     category: 'Recorded Lecture Issue',

//     keywords: [
//       'recorded',
//       'recording',
//       'video',
//       'lecture',
//       'video not playing',
//       'recorded class',
//       'recorded lecture',
//       'recording unavailable',
//       'video buffering',
//     ],

//     answer: `Please try the following steps:

// 1. Open the Recorded Lectures section.
// 2. Select the relevant lecture.
// 3. Refresh your browser.
// 4. Check your internet connection.
// 5. Try opening the lecture in another browser.

// If the lecture is unavailable or still not playing, please contact our technical support team.`,
//   },

//   {
//     category: 'Login Issue',

//     keywords: [
//       'login',
//       'password',
//       'forgot password',
//       'sign in',
//       'unable to login',
//       'invalid credentials',
//       'account locked',
//       'reset password',
//     ],

//     answer: `To resolve your login issue:

// 1. Verify your registered email address.
// 2. Make sure your password is correct.
// 3. Use the Forgot Password option if available.
// 4. Check your email inbox and spam folder.
// 5. Try logging in again.

// Never share your password or OTP with anyone.

// If you still cannot access your account, please contact our support team.`,
//   },

//   {
//     category: 'Assignment Issue',

//     keywords: [
//       'assignment',
//       'submission',
//       'submit',
//       'homework',
//       'deadline',
//       'assignment upload',
//       'assignment not showing',
//     ],

//     answer: `Please follow these steps:

// 1. Open the Assignments section.
// 2. Select the relevant assignment.
// 3. Read the assignment instructions.
// 4. Check the submission deadline.
// 5. Verify the required file format.
// 6. Try submitting again.

// If you are unable to submit your assignment, please contact our academic support team.`,
//   },

//   {
//     category: 'Course Related Query',

//     keywords: [
//       'course',
//       'curriculum',
//       'syllabus',
//       'module',
//       'training',
//       'course content',
//       'course duration',
//       'course material',
//     ],

//     answer: `You can find your course-related information in your LMS dashboard.

// Please check the following sections:

// 1. Curriculum
// 2. Live Classes
// 3. Recorded Lectures
// 4. Study Materials
// 5. Projects
// 6. Assignments

// For additional course-related guidance, please contact our academic support team.`,
//   },

//   {
//     category: 'Study Material Issue',

//     keywords: [
//       'study material',
//       'notes',
//       'pdf',
//       'download',
//       'document',
//       'study resources',
//       'study materials',
//     ],

//     answer: `To access your study materials:

// 1. Open your LMS dashboard.
// 2. Go to the Study Materials section.
// 3. Select the relevant module.
// 4. Open or download the available material.

// If any study material is missing or unavailable, please contact our academic support team.`,
//   },

//   {
//     category: 'Project Issue',

//     keywords: [
//       'project',
//       'projects',
//       'project submission',
//       'project deadline',
//       'project upload',
//       'practical project',
//     ],

//     answer: `For project-related assistance:

// 1. Open the Projects section in your LMS.
// 2. Select your assigned project.
// 3. Read the project requirements.
// 4. Check the submission instructions and deadline.

// If you need further assistance with your project, please contact our academic support team.`,
//   },

//   {
//     category: 'Payment Issue',

//     keywords: [
//       'payment',
//       'fees',
//       'invoice',
//       'receipt',
//       'installment',
//       'instalment',
//       'refund',
//       'payment failed',
//       'outstanding balance',
//     ],

//     answer: `For payment-related assistance, please contact our support team.

// Keep the following information available:

// 1. Your registered email address.
// 2. Payment reference or transaction ID.
// 3. Invoice number, if available.

// Our team can help verify your payment status.

// Never share your card details, banking password or OTP.`,
//   },

//   {
//     category: 'Certification Query',

//     keywords: [
//       'certificate',
//       'certification',
//       'microsoft',
//       'pl-300',
//       'exam',
//       'course completion',
//       'exam voucher',
//     ],

//     answer: `For certification-related assistance, our academic support team can guide you regarding:

// 1. Certification eligibility.
// 2. Microsoft certification.
// 3. Examination preparation.
// 4. Course completion requirements.

// Please contact our human support team for confirmation of your individual certification status.`,
//   },

//   {
//     category: 'Placement Support',

//     keywords: [
//       'placement',
//       'job',
//       'interview',
//       'resume',
//       'cv',
//       'career',
//       'vacancy',
//       'job opportunity',
//       'placement drive',
//     ],

//     answer: `Please check the Placement section of your LMS.

// Our placement support team can assist with:

// 1. CV and resume guidance.
// 2. Interview preparation.
// 3. Career guidance.
// 4. Relevant job opportunities.
// 5. Placement-related queries.

// Click Talk to Human Support for further assistance.`,
//   },

//   {
//     category: 'Technical Issue',

//     keywords: [
//       'error',
//       'technical',
//       'loading',
//       'website',
//       'blank screen',
//       'slow',
//       'not working',
//       'dashboard',
//       'browser',
//       'server error',
//       'page not opening',
//     ],

//     answer: `Please try these troubleshooting steps:

// 1. Refresh the page.
// 2. Check your internet connection.
// 3. Clear your browser cache.
// 4. Try using Chrome or another browser.
// 5. Log out and log in again.
// 6. Restart your browser if required.

// If the issue continues, please contact our technical support team.`,
//   },
// ];

export interface ChatbotFAQ {
  category: string;
  keywords: string[];
  answer: string;
}

export const chatbotKnowledgeBase: ChatbotFAQ[] = [

  // ==========================================
  // 1. ATTENDANCE SUPPORT
  // ==========================================

  {
    category: 'Attendance Issue',
    keywords: [
      'attendance',
      'attendance percentage',
      'attendance not updating',
      'attendance not showing',
      'check attendance',
      'my attendance',
      'attendance report',
    ],
    answer: `To check your attendance:

1. Log in to your LMS dashboard.
2. Open the Attendance section.
3. Check your live and recorded attendance.
4. Refresh your dashboard.

Live and recorded attendance are tracked separately.

Watching both versions of the same class should not result in double attendance.

If your attendance is still incorrect, contact our support team.`,
  },

  {
    category: 'Incorrect Attendance',
    keywords: [
      'absent',
      'marked absent',
      'wrong attendance',
      'incorrect attendance',
      'attendance incorrect',
      'attended but absent',
      'present but marked absent',
      'attendance is wrong',
      'why am i absent',
    ],
    answer: `If you attended a class but were marked absent:

1. Verify the class title and date.
2. Refresh your LMS dashboard.
3. Check whether the class has ended.
4. Review your attendance again.

If the issue continues, contact our support team with the affected class date and title.

Our team can investigate your attendance records.`,
  },

  {
    category: 'Recorded Attendance',
    keywords: [
      'recorded attendance',
      'recording attendance',
      'does recording count',
      'recorded class attendance',
      'watch recording for attendance',
      'recorded lecture attendance',
      'attendance after watching recording',
    ],
    answer: `If you miss a live class, completing its recorded lecture can count towards recorded attendance, subject to the LMS completion requirements.

Please ensure that your lecture progress is saved.

If you attend both the live and recorded versions of the same class, your attendance should not be counted twice.`,
  },

  {
    category: 'Low Attendance',
    keywords: [
      'low attendance',
      'attendance percentage low',
      'increase attendance',
      'improve attendance',
      'attendance percentage is low',
      'attendance requirement',
      'minimum attendance',
    ],
    answer: `You can improve your attendance by:

1. Attending upcoming live classes.
2. Completing eligible missed class recordings.
3. Checking that your lecture progress is saved.
4. Regularly reviewing your attendance dashboard.

For minimum attendance requirements or an incorrect attendance percentage, contact the academic support team.

Attendance records must reflect actual class participation.`,
  },

  // ==========================================
  // 2. LIVE CLASS SUPPORT
  // ==========================================

  {
    category: 'Live Class Issue',
    keywords: [
      'live class',
      'zoom',
      'meeting',
      'join class',
      'join live class',
      'live session',
      'how to join class',
    ],
    answer: `To join your live class:

1. Open your LMS dashboard.
2. Go to Live Classes.
3. Check the scheduled class date and time.
4. Click Join when the class becomes available.
5. Make sure your internet connection is stable.

If you cannot join the class, contact our support team.`,
  },

  {
    category: 'Zoom Link Issue',
    keywords: [
      'zoom link',
      'meeting link',
      'join link',
      'zoom link not working',
      'meeting link unavailable',
      'join button not working',
      'cannot join zoom',
      'zoom meeting not opening',
    ],
    answer: `If your Zoom meeting link is not working:

1. Check whether the class has started.
2. Refresh your LMS dashboard.
3. Make sure Zoom is installed or use the browser option.
4. Check your internet connection.
5. Try opening the meeting again.

If the Join button is still unavailable, contact technical support with the class title and scheduled time.`,
  },

  {
    category: 'Upcoming Class',
    keywords: [
      'upcoming class',
      'next class',
      'when is my next class',
      'class timing',
      'class schedule',
      'class timetable',
      'next live session',
      'today class',
      'tomorrow class',
      'weekend class',
    ],
    answer: `To check your upcoming class schedule:

1. Log in to your student dashboard.
2. Open Live Classes.
3. Check the upcoming sessions.
4. Verify the class date, time and time zone.

Your schedule depends on your assigned batch.

For confirmation of timetable changes, contact academic support.`,
  },

  {
    category: 'Missed Live Class',
    keywords: [
      'missed class',
      'missed live class',
      'missed my class',
      'missed my live class',
      'missed session',
      'unable to attend class',
      'could not attend class',
    ],
    answer: `If you missed your live class:

1. Open Recorded Lectures in your LMS.
2. Find the corresponding class recording.
3. Complete the recording when available.
4. Check your recorded lecture progress and attendance.

If the recording is not available, contact our support team.`,
  },

  {
    category: 'Class Cancelled',
    keywords: [
      'class cancelled',
      'class canceled',
      'class postponed',
      'trainer not joined',
      'class rescheduled',
      'class not started',
      'class delayed',
    ],
    answer: `Please check your LMS dashboard and any official class notifications for schedule updates.

If your trainer has not joined or the class appears to have been postponed, contact academic support with your batch and class details.

Our team can confirm the updated schedule.`,
  },

  {
    category: 'Live Class Audio',
    keywords: [
      'zoom audio',
      'zoom microphone',
      'cannot hear trainer',
      'microphone not working',
      'zoom sound problem',
      'live class audio',
      'zoom camera',
    ],
    answer: `To resolve Zoom audio or microphone issues:

1. Click Join Audio in Zoom.
2. Check your microphone and speaker settings.
3. Allow microphone permissions.
4. Make sure your device is not muted.
5. Rejoin the meeting if necessary.

If the problem continues, contact technical support.`,
  },

  // ==========================================
  // 3. RECORDED LECTURE SUPPORT
  // ==========================================

  {
    category: 'Recorded Lecture Issue',
    keywords: [
      'recorded',
      'recording',
      'video',
      'lecture',
      'recorded class',
      'recorded lecture',
      'watch recording',
      'watch lecture',
      'video not playing',
      'lecture not playing',
    ],
    answer: `To watch your recorded lectures:

1. Open the Recorded Lectures section.
2. Select the relevant lecture.
3. Click the available video player.
4. Make sure your internet connection is stable.

If the video does not play, refresh your browser or try another supported browser.

Contact technical support if the issue continues.`,
  },

  {
    category: 'Recording Not Available',
    keywords: [
      'recording unavailable',
      'recording not available',
      'recording not uploaded',
      'recording not showing',
      'where is my recording',
      'missing recording',
      'when will recording be uploaded',
      'recording upload time',
      'lecture not available',
    ],
    answer: `Class recordings may require processing before they become available.

Please:

1. Open Recorded Lectures.
2. Refresh your dashboard.
3. Check the relevant class title and date.

If the recording is still unavailable, contact academic support.

Please provide your class date and topic so our team can investigate.`,
  },

  {
    category: 'Video Buffering',
    keywords: [
      'video buffering',
      'video freezing',
      'video stuck',
      'recording buffering',
      'video loading slowly',
      'video keeps stopping',
      'lecture buffering',
    ],
    answer: `If your lecture keeps buffering:

1. Check your internet connection.
2. Close unnecessary browser tabs.
3. Pause the video briefly.
4. Reduce video quality if the player supports it.
5. Refresh the browser.
6. Try another supported browser.

If the issue continues, contact technical support.`,
  },

  {
    category: 'Recorded Video Audio',
    keywords: [
      'no sound',
      'no audio',
      'video muted',
      'recording no sound',
      'recording sound issue',
      'video audio not working',
      'lecture sound problem',
    ],
    answer: `If your recorded lecture has no sound:

1. Check the video player volume.
2. Make sure your device is not muted.
3. Check your headphones or speakers.
4. Verify that the browser tab is not muted.
5. Refresh the browser.

If the issue occurs only in one recording, contact support with the lecture title.`,
  },

  {
    category: 'Lecture Progress Issue',
    keywords: [
      'lecture progress',
      'lecture progress not updating',
      'video progress not updating',
      'lecture not completed',
      'watch duration',
      'completed lecture not showing',
      'video completion',
      'progress not saved',
      'watch time not updating',
    ],
    answer: `If your recorded lecture progress is not updating:

1. Check your internet connection.
2. Open the lecture again.
3. Complete the required viewing duration.
4. Allow the LMS to save your progress.
5. Refresh your dashboard.

If the problem continues, contact support with the lecture title and date.`,
  },

  {
    category: 'Download Recording',
    keywords: [
      'download recording',
      'download lecture',
      'download video',
      'save recorded lecture',
      'offline lecture',
      'watch offline',
    ],
    answer: `Recorded lectures can be accessed through your LMS.

If a download option is available, use the official download feature.

Downloading and offline access depend on course permissions.

Please contact academic support for information about recording access.`,
  },

  // ==========================================
  // 4. ACCOUNT AND LOGIN SUPPORT
  // ==========================================

  {
    category: 'Login Issue',
    keywords: [
      'login',
      'sign in',
      'unable to login',
      'cannot login',
      'invalid credentials',
      'login failed',
      'wrong username',
      'login not working',
      'account locked',
    ],
    answer: `To resolve your login issue:

1. Check your registered username.
2. Verify your password.
3. Make sure Caps Lock is disabled.
4. Try logging in again.
5. Use Forgot Password if necessary.

Never share your password or OTP.

Contact technical support if you still cannot access your account.`,
  },

  {
    category: 'Forgot Password',
    keywords: [
      'password',
      'forgot password',
      'forgot my password',
      'reset password',
      'recover password',
      'password forgotten',
      'forgotten password',
    ],
    answer: `To reset your password:

1. Open the LMS login page.
2. Click Forgot Password.
3. Enter your registered username.
4. Follow the password reset instructions.
5. Check your registered email for the OTP or reset message.
6. Create a new password.

Never share your OTP with anyone.`,
  },

  {
    category: 'Change Password',
    keywords: [
      'change password',
      'change my password',
      'update password',
      'change login password',
      'set new password',
    ],
    answer: `To change your LMS password:

1. Log in to your LMS.
2. Open your account or profile settings.
3. Select Change Password if available.
4. Enter your current password.
5. Enter and confirm your new password.
6. Save your changes.

Choose a strong password and never share it with anyone.`,
  },

  {
    category: 'OTP Issue',
    keywords: [
      'otp',
      'otp not received',
      'otp not coming',
      'verification code',
      'reset email not received',
      'password reset email',
      'invalid otp',
      'otp expired',
    ],
    answer: `If you have not received your verification code:

1. Check your registered account details.
2. Check your email inbox and spam folder.
3. Wait briefly for the email to arrive.
4. Request a new code if necessary.
5. Use the latest valid OTP.

If the issue continues, contact technical support.

Never share your OTP with anyone.`,
  },

  {
    category: 'Automatic Logout',
    keywords: [
      'automatic logout',
      'automatically logged out',
      'session expired',
      'keeps logging me out',
      'auto logout',
      'logged out automatically',
      'login session expired',
      'session timeout',
    ],
    answer: `Your LMS may automatically log you out due to inactivity or security settings.

Please:

1. Log in again.
2. Check your internet connection.
3. Avoid leaving your account inactive for extended periods.
4. Refresh your browser.

If you are repeatedly logged out while actively using the LMS, contact technical support.`,
  },

  {
    category: 'Multiple Devices',
    keywords: [
      'multiple devices',
      'two devices',
      'login on another device',
      'device limit',
      'multiple login',
      'another laptop',
      'simultaneous login',
    ],
    answer: `Multiple-device access depends on the LMS account security settings.

You may need to log out from your previous device before using another device.

Never share your account credentials with another person.

Contact technical support if you experience device-related login restrictions.`,
  },

  {
    category: 'Profile Update',
    keywords: [
      'update profile',
      'change name',
      'change email',
      'change phone number',
      'update my details',
      'wrong name',
      'incorrect profile',
      'update personal information',
    ],
    answer: `To update your registered account details, please contact our support team.

Explain which information needs to be corrected.

Our team may need to verify your identity before making account changes.

Do not share passwords or OTPs.`,
  },

  // ==========================================
  // 5. ASSIGNMENT AND PROJECT SUPPORT
  // ==========================================

  {
    category: 'Assignment Issue',
    keywords: [
      'assignment',
      'submission',
      'submit',
      'homework',
      'deadline',
      'submit assignment',
      'assignment submission',
      'assignment not showing',
    ],
    answer: `To complete your assignment:

1. Open the Assignments section.
2. Select the relevant assignment.
3. Read the assignment instructions.
4. Check the submission deadline.
5. Complete the required work.
6. Submit it using the available submission option.

Contact academic support if you need further assistance.`,
  },

  {
    category: 'Assignment Upload Issue',
    keywords: [
      'assignment upload',
      'assignment upload failed',
      'cannot upload assignment',
      'file upload failed',
      'assignment submission failed',
      'assignment not submitting',
      'file too large',
    ],
    answer: `If your assignment is not uploading:

1. Check the required file format.
2. Verify the file size restrictions.
3. Rename the file using a simple filename.
4. Check your internet connection.
5. Refresh the page and try again.

If the issue continues, contact support with the assignment title and error message.`,
  },

  {
    category: 'Assignment Deadline',
    keywords: [
      'assignment deadline',
      'missed deadline',
      'late submission',
      'assignment extension',
      'extend deadline',
      'assignment due date',
      'overdue assignment',
    ],
    answer: `Assignment deadlines are displayed in your LMS.

If you have missed a deadline or need an extension, contact academic support with:

1. Assignment title.
2. Original submission deadline.
3. Reason for requesting an extension.

Extensions are subject to academic approval.`,
  },

  {
    category: 'Assignment Result',
    keywords: [
      'assignment marks',
      'assignment result',
      'assignment feedback',
      'assignment grade',
      'assignment evaluation',
      'assignment not checked',
    ],
    answer: `Please check your submitted assignment in the LMS for available feedback or results.

If your assignment has not been evaluated, contact academic support with your assignment title and submission date.

Our team can help confirm its evaluation status.`,
  },

  {
    category: 'Project Issue',
    keywords: [
      'project',
      'projects',
      'project submission',
      'project deadline',
      'project upload',
      'practical project',
      'capstone project',
      'project guidance',
    ],
    answer: `For project-related assistance:

1. Open the Projects section.
2. Select your assigned project.
3. Review the problem statement.
4. Download the available dataset or resources.
5. Complete the required analysis.
6. Follow the submission instructions.

For additional guidance, book an available mentor session or contact academic support.`,
  },

  {
    category: 'Project Dataset',
    keywords: [
      'dataset',
      'project dataset',
      'dataset missing',
      'download dataset',
      'sample data',
      'practice dataset',
      'dataset not opening',
    ],
    answer: `You can check the Projects, Assignments and Study Materials sections for available datasets.

Make sure you have downloaded the dataset associated with the correct project.

If the dataset is missing, contact academic support with the project title.`,
  },

  // ==========================================
  // 6. COURSE AND ACADEMIC SUPPORT
  // ==========================================

  {
    category: 'Course Related Query',
    keywords: [
      'course',
      'curriculum',
      'syllabus',
      'module',
      'training',
      'course content',
      'course duration',
      'course material',
      'course structure',
      'course topics',
    ],
    answer: `You can find your course information in your LMS.

Please check:

1. Curriculum.
2. Live Classes.
3. Recorded Lectures.
4. Study Materials.
5. Projects.
6. Assignments.

Your available modules depend on your enrolled programme.

Contact academic support for confirmation of your course structure.`,
  },

  {
    category: 'Study Material Issue',
    keywords: [
      'study material',
      'notes',
      'pdf',
      'download',
      'document',
      'study resources',
      'study materials',
      'class notes',
      'presentation slides',
    ],
    answer: `To access your study materials:

1. Open the LMS dashboard.
2. Go to Study Materials.
3. Select the relevant module.
4. Open or download the available resources.

If study materials are missing, contact academic support with the module name.`,
  },

  {
    category: 'Foundation Course',
    keywords: [
      'foundation',
      'foundation course',
      'foundation lectures',
      'beginner course',
      'basic training',
      'foundation module',
    ],
    answer: `Please check the Foundation section of your LMS for introductory learning resources.

Foundation lectures can help you prepare for more advanced course modules.

Contact academic support if you cannot access your assigned foundation content.`,
  },

  {
    category: 'One-to-One Session',
    keywords: [
      'one to one',
      'one-to-one',
      '1 to 1',
      '1:1 session',
      'book mentor',
      'book appointment',
      'mentor session',
      'personal session',
      'book a session',
      'doubt clearing session',
    ],
    answer: `To book a one-to-one session:

1. Open your LMS dashboard.
2. Go to Sessions or Appointments.
3. Select an available mentor.
4. Choose an available date and time.
5. Confirm your booking.

Prepare your questions before the session.

If no slots are available, contact academic support.`,
  },

  {
    category: 'Reschedule Appointment',
    keywords: [
      'reschedule appointment',
      'reschedule session',
      'change appointment',
      'cancel appointment',
      'cancel session',
      'change mentor session',
    ],
    answer: `To manage your mentor appointment:

1. Open your booked sessions.
2. Select the relevant appointment.
3. Use the Reschedule or Cancel option if available.
4. Select a new available slot when required.

If you cannot change your booking, contact academic support.`,
  },

  {
    category: 'Batch Change',
    keywords: [
      'change batch',
      'batch change',
      'switch batch',
      'transfer batch',
      'change my batch',
      'different batch',
      'batch transfer',
    ],
    answer: `Batch change requests are handled by the academic support team.

Please provide:

1. Your current batch.
2. Your preferred batch or timing.
3. Your reason for requesting a change.

Batch transfers depend on availability and academic approval.`,
  },

  {
    category: 'My Batch',
    keywords: [
      'my batch',
      'batch name',
      'which batch',
      'assigned batch',
      'batch details',
      'find my batch',
    ],
    answer: `Your batch information may be displayed in your student dashboard or account details.

If your batch is missing or incorrect, contact academic support.

Our team can confirm your assigned batch.`,
  },

  {
    category: 'Contact Trainer',
    keywords: [
      'contact trainer',
      'contact teacher',
      'talk to trainer',
      'contact mentor',
      'ask my trainer',
      'trainer contact',
      'who is my trainer',
    ],
    answer: `For academic guidance from your trainer:

1. Note your question and course module.
2. Check the available mentor sessions.
3. Book a session if available.

Alternatively, contact academic support using the Talk to Human Support button.`,
  },

  // ==========================================
  // 7. DATA ANALYTICS LEARNING SUPPORT
  // ==========================================

  {
    category: 'Power BI Support',
    keywords: [
      'power bi',
      'powerbi',
      'power bi installation',
      'install power bi',
      'power bi dashboard',
      'power bi software',
    ],
    answer: `Power BI is used to analyse data and create interactive reports and dashboards.

To get started:

1. Install Power BI Desktop from Microsoft.
2. Import a practice dataset.
3. Clean the data using Power Query.
4. Create relationships and calculations.
5. Build visualisations.

Power BI Desktop requires a compatible Windows environment.

Check your LMS Power BI module for training resources.`,
  },

  {
    category: 'DAX Support',
    keywords: [
      'dax',
      'dax formula',
      'dax measures',
      'calculate function',
      'calculated column',
      'power bi dax',
    ],
    answer: `DAX stands for Data Analysis Expressions.

It is used in Power BI to create:

1. Measures.
2. Calculated columns.
3. Calculated tables.
4. Business calculations.
5. Time intelligence calculations.

Start by practising SUM, COUNTROWS, AVERAGE and CALCULATE.

For personalised guidance, book an available mentor session.`,
  },

  {
    category: 'SQL Support',
    keywords: [
      'sql',
      'mysql',
      'database query',
      'sql query',
      'sql installation',
      'install sql',
      'sql joins',
      'sql server',
    ],
    answer: `SQL is used to retrieve, filter and analyse information stored in databases.

Important topics include:

1. SELECT and WHERE.
2. GROUP BY and ORDER BY.
3. JOIN operations.
4. Subqueries.
5. Common Table Expressions.
6. Window functions.

Check your SQL module for practical exercises and installation instructions.`,
  },

  {
    category: 'Python Support',
    keywords: [
      'python',
      'install python',
      'python installation',
      'python programming',
      'pandas',
      'numpy',
      'jupyter',
      'anaconda',
    ],
    answer: `Python is widely used in Data Analytics.

Important learning topics include:

1. Python fundamentals.
2. Pandas.
3. NumPy.
4. Data cleaning.
5. Matplotlib.
6. Exploratory data analysis.

Follow the installation instructions provided in your course.

If you face a coding issue, contact your trainer with the relevant error message.`,
  },

  {
    category: 'Excel Support',
    keywords: [
      'excel',
      'advanced excel',
      'excel formula',
      'pivot table',
      'vlookup',
      'xlookup',
      'excel dashboard',
      'microsoft excel',
    ],
    answer: `Microsoft Excel is an important tool for Data Analytics.

Focus on:

1. Data cleaning.
2. Lookup functions.
3. IF and logical functions.
4. Pivot tables.
5. Charts and dashboards.
6. Power Query.

Check your Excel course module for practical assignments and study materials.`,
  },

  {
    category: 'Generative AI Support',
    keywords: [
      'gen ai',
      'generative ai',
      'artificial intelligence',
      'chatgpt',
      'prompt engineering',
      'ai tools',
      'ai for data analytics',
    ],
    answer: `Generative AI can assist Data Analysts with:

1. Generating SQL queries.
2. Explaining Python code.
3. Summarising data findings.
4. Creating reports.
5. Improving productivity.
6. Supporting data visualisation.

Always verify AI-generated calculations and outputs.

Do not upload confidential datasets or personal student information to external AI tools without authorisation.

Check your Gen AI module for learning resources.`,
  },

  {
    category: 'Coding Error',
    keywords: [
      'coding error',
      'code not working',
      'syntax error',
      'programming error',
      'python error',
      'sql error',
      'code error',
      'debug code',
    ],
    answer: `To troubleshoot a coding error:

1. Read the complete error message.
2. Check your syntax and spelling.
3. Verify variable and column names.
4. Check the required libraries.
5. Test smaller sections of your code.

If the problem continues, book an available mentor session and share the relevant code and error message.

Remove passwords, API keys and other confidential information before sharing code.`,
  },

  // ==========================================
  // 8. PAYMENT AND FINANCE SUPPORT
  // ==========================================

  {
    category: 'Payment Issue',
    keywords: [
      'payment',
      'fees',
      'invoice',
      'receipt',
      'course fees',
      'payment status',
      'payment problem',
    ],
    answer: `For payment-related assistance, please contact our finance support team.

Keep your payment reference and registered account details available.

Our team can help verify your payment information.

Never share banking passwords, card details or OTPs.`,
  },

  {
    category: 'Payment Failed',
    keywords: [
      'payment failed',
      'transaction failed',
      'payment unsuccessful',
      'money deducted',
      'payment stuck',
      'payment pending',
      'payment not reflected',
    ],
    answer: `If your payment failed or remains pending:

1. Check your bank transaction status.
2. Save your transaction reference.
3. Verify whether the amount was deducted.
4. Avoid making a duplicate payment until the status is confirmed.

Contact finance support for verification.`,
  },

  {
    category: 'Payment Receipt',
    keywords: [
      'payment receipt',
      'download invoice',
      'get my invoice',
      'invoice not received',
      'receipt not received',
      'payment confirmation',
      'need invoice',
    ],
    answer: `To request your payment receipt or invoice, contact finance support.

Please keep these details available:

1. Registered name.
2. Payment date.
3. Payment amount.
4. Transaction reference.

Our finance team can verify your payment and assist with your receipt.`,
  },

  {
    category: 'Payment Instalments',
    keywords: [
      'installment',
      'instalment',
      'payment plan',
      'monthly payment',
      'pay in installments',
      'pay in instalments',
      'remaining fees',
      'outstanding balance',
      'payment extension',
    ],
    answer: `Payment instalments and extensions depend on your individual enrolment agreement.

Please contact our finance team to confirm:

1. Outstanding balance.
2. Upcoming payment date.
3. Available payment options.
4. Instalment arrangements.

Our team can provide verified account-specific information.`,
  },

  {
    category: 'Refund Request',
    keywords: [
      'refund',
      'money back',
      'refund request',
      'course cancellation',
      'cancel my course',
      'return my payment',
      'refund status',
    ],
    answer: `Refund and cancellation requests must be reviewed by the relevant support team.

Eligibility depends on your enrolment agreement and applicable refund policy.

Please contact human support with your enrolment and payment reference details.

The chatbot cannot approve or process refunds.`,
  },

  // ==========================================
  // 9. CERTIFICATION SUPPORT
  // ==========================================

  {
    category: 'Certification Query',
    keywords: [
      'certificate',
      'certification',
      'microsoft',
      'exam',
      'course completion',
      'exam voucher',
      'certification eligibility',
    ],
    answer: `Our academic team can guide you regarding:

1. Certification eligibility.
2. Course completion requirements.
3. Microsoft certification preparation.
4. Examination arrangements.

Please contact support for confirmation of your individual certification status.`,
  },

  {
    category: 'Certificate Request',
    keywords: [
      'request certificate',
      'get my certificate',
      'download certificate',
      'certificate not received',
      'course completion certificate',
      'apply for certificate',
    ],
    answer: `To request your course completion certificate:

1. Open your LMS dashboard.
2. Check your course completion status.
3. Look for the certificate request option.
4. Submit your request if available.

Certificate issuance is subject to academic verification and applicable eligibility requirements.`,
  },

  {
    category: 'Microsoft PL-300',
    keywords: [
      'pl-300',
      'pl300',
      'pl 300',
      'pl-300 exam',
      'power bi certification',
      'microsoft exam',
      'pl-300 preparation',
      'microsoft certified data analyst',
    ],
    answer: `The Microsoft PL-300 examination focuses on Power BI Data Analytics.

Important preparation areas include:

1. Preparing data.
2. Modelling data.
3. Visualising and analysing data.
4. Managing and securing Power BI.

Practise Power Query, DAX, relationships and interactive dashboards.

Contact academic support for examination preparation and registration guidance.`,
  },

  {
    category: 'Exam Voucher',
    keywords: [
      'exam voucher',
      'voucher code',
      'microsoft voucher',
      'book microsoft exam',
      'exam registration',
      'certification voucher',
    ],
    answer: `For examination vouchers and registration assistance, please contact academic support.

Voucher availability and examination arrangements depend on your enrolled programme.

Our team can confirm your eligibility and explain the applicable process.`,
  },

  // ==========================================
  // 10. PLACEMENT AND CAREER SUPPORT
  // ==========================================

  {
    category: 'Placement Support',
    keywords: [
      'placement',
      'job',
      'career',
      'vacancy',
      'job opportunity',
      'placement assistance',
      'job support',
      'placement support',
    ],
    answer: `Our placement support team can assist with:

1. CV and resume guidance.
2. Interview preparation.
3. Career development.
4. Relevant job opportunities.
5. Placement-related queries.

Please check the Placement section in your LMS.

Contact the placement team for personalised guidance.`,
  },

  {
    category: 'CV Upload',
    keywords: [
      'cv',
      'resume',
      'upload cv',
      'upload resume',
      'submit cv',
      'submit resume',
      'resume upload',
      'update my cv',
    ],
    answer: `To submit your CV:

1. Open your LMS dashboard.
2. Go to the Placement section.
3. Complete your placement profile.
4. Upload your CV in the supported format.
5. Save or submit your details.

Contact placement support if you need assistance.`,
  },

  {
    category: 'CV Improvement',
    keywords: [
      'improve cv',
      'make cv',
      'cv review',
      'resume review',
      'ats cv',
      'ats resume',
      'uk cv',
      'cv format',
      'resume format',
    ],
    answer: `For a professional Data Analyst CV:

1. Include a concise professional summary.
2. Highlight relevant technical skills.
3. Include practical analytics projects.
4. Describe measurable achievements.
5. Mention relevant certifications.
6. Use a clear and ATS-friendly format.

Tailor your CV to each job description.

Contact our placement team for personalised CV guidance.`,
  },

  {
    category: 'Interview Preparation',
    keywords: [
      'interview',
      'interview preparation',
      'mock interview',
      'technical interview',
      'prepare for interview',
      'interview questions',
      'interview practice',
    ],
    answer: `For Data Analytics interview preparation, focus on:

1. SQL.
2. Microsoft Excel.
3. Power BI and DAX.
4. Python and Pandas.
5. Data cleaning and visualisation.
6. Explaining your practical projects.
7. Behavioural interview questions.

Contact our placement team for available mock interview sessions.`,
  },

  {
    category: 'Placement Drive',
    keywords: [
      'placement drive',
      'apply for placement drive',
      'placement registration',
      'placement drive registration',
      'apply for job',
      'placement application',
      'register for placement',
    ],
    answer: `To access placement opportunities:

1. Open the Placement Drive section.
2. Complete your placement profile.
3. Upload your updated CV.
4. Submit the required information.
5. Check your application status regularly.

Available opportunities and eligibility are confirmed by the placement team.`,
  },

  {
    category: 'Placement Status',
    keywords: [
      'placement status',
      'application status',
      'job application status',
      'placement application status',
      'cv approval',
      'cv rejected',
      'resume status',
      'shortlisted',
    ],
    answer: `Please check your Placement Drive profile in the LMS for available application updates.

If you need confirmation of your CV review, eligibility or application status, contact the placement team.

The chatbot cannot currently access your individual placement records.`,
  },

  {
    category: 'Job Guarantee',
    keywords: [
      'job guarantee',
      'placement guarantee',
      'guaranteed job',
      'guaranteed placement',
      'when will i get a job',
      '100 percent placement',
    ],
    answer: `Placement assistance helps students prepare for suitable career opportunities.

Employment outcomes depend on individual skills, experience, performance, eligibility and employer requirements.

Please contact our placement team for details of the career support included in your enrolled programme.`,
  },

  {
    category: 'LinkedIn Guidance',
    keywords: [
      'linkedin',
      'linkedin profile',
      'linkedin optimisation',
      'linkedin optimization',
      'improve linkedin',
      'linkedin job search',
    ],
    answer: `To improve your LinkedIn profile:

1. Add a professional profile photo.
2. Write a clear Data Analytics headline.
3. Update your About section.
4. Highlight relevant technical skills.
5. Add your projects and certifications.
6. Connect with relevant industry professionals.

Contact placement support for personalised profile guidance.`,
  },

  // ==========================================
  // 11. TECHNICAL SUPPORT
  // ==========================================

  {
    category: 'Technical Issue',
    keywords: [
      'error',
      'technical',
      'loading',
      'website',
      'slow',
      'not working',
      'dashboard',
      'browser',
      'server error',
      'page not opening',
    ],
    answer: `Please try these troubleshooting steps:

1. Refresh the page.
2. Check your internet connection.
3. Clear your browser cache.
4. Try Chrome or another supported browser.
5. Log out and log in again.

If the problem continues, contact technical support with the relevant error message.`,
  },

  {
    category: 'Blank Dashboard',
    keywords: [
      'blank dashboard',
      'dashboard not loading',
      'white screen',
      'blank screen',
      'empty dashboard',
      'nothing showing',
      'dashboard not opening',
    ],
    answer: `If your dashboard is blank:

1. Press Ctrl + Shift + R to refresh the page.
2. Check your internet connection.
3. Clear your browser cache.
4. Try an Incognito window.
5. Log out and log in again.
6. Try another browser.

If the issue continues, contact technical support with a screenshot.`,
  },

  {
    category: 'Mobile Access',
    keywords: [
      'mobile',
      'mobile access',
      'mobile phone',
      'android',
      'iphone',
      'tablet',
      'lms on phone',
      'access on mobile',
      'mobile app',
    ],
    answer: `You can try accessing your LMS through a supported mobile browser.

1. Open Chrome or Safari.
2. Visit your LMS login page.
3. Enter your registered credentials.
4. Open your student dashboard.

For Power BI, SQL, Python and advanced practical assignments, a compatible computer is recommended.`,
  },

  {
    category: 'Access Denied',
    keywords: [
      'access denied',
      'unauthorized',
      'forbidden',
      '401 error',
      '403 error',
      'permission denied',
      'not authorized',
    ],
    answer: `If you receive an access or permission error:

1. Log out of your LMS account.
2. Log in again.
3. Check that you are accessing your assigned course content.
4. Refresh the page.

If the issue continues, contact technical support.

Your account permissions may need to be reviewed.`,
  },

  {
    category: 'Page Not Found',
    keywords: [
      '404',
      '404 error',
      'page not found',
      'broken link',
      'invalid link',
      'route not found',
    ],
    answer: `The page you are trying to access may be unavailable or its link may have changed.

1. Return to your LMS dashboard.
2. Open the required section again.
3. Refresh your browser.
4. Avoid using outdated bookmarked links.

Contact technical support if the page remains unavailable.`,
  },

  {
    category: 'Server Error',
    keywords: [
      '500 error',
      'internal server error',
      'server unavailable',
      '503 error',
      'service unavailable',
      'backend error',
    ],
    answer: `The LMS may be experiencing a temporary technical problem.

Please:

1. Refresh your browser.
2. Try again after a short interval.
3. Check whether other LMS sections are accessible.

If the problem continues, contact technical support with the error message.`,
  },

  {
    category: 'Browser Cache',
    keywords: [
      'clear cache',
      'browser cache',
      'clear cookies',
      'cache issue',
      'hard refresh',
    ],
    answer: `To clear your browser cache in Chrome:

1. Press Ctrl + Shift + Delete.
2. Select Cached Images and Files.
3. Choose the appropriate time range.
4. Click Delete Data.
5. Reopen your LMS.

Clearing cookies or site data may require you to log in again.`,
  },

  // ==========================================
  // 12. GENERAL SUPPORT
  // ==========================================

  {
    category: 'Course Access',
    keywords: [
      'course access',
      'access expired',
      'course expired',
      'subscription expired',
      'course locked',
      'course unavailable',
      'extend course access',
    ],
    answer: `Your LMS access depends on your enrolment agreement and course permissions.

If your course is locked or access has expired, contact academic support.

Our team can verify your enrolment and explain the available options.`,
  },

  {
    category: 'Course Pause',
    keywords: [
      'pause course',
      'hold course',
      'course break',
      'temporary break',
      'defer course',
      'stop training temporarily',
    ],
    answer: `If you need to temporarily pause your studies, please contact academic support.

Explain your circumstances and preferred return date.

Course breaks and deferrals depend on your enrolment terms and academic approval.`,
  },

  {
    category: 'Study Plan',
    keywords: [
      'study plan',
      'study routine',
      'learning plan',
      'study timetable',
      'how to study',
      'learning roadmap',
      'study schedule',
    ],
    answer: `A suggested Data Analytics study routine:

1. Revise your previous class concepts.
2. Attend scheduled live classes.
3. Complete pending recordings.
4. Practise Excel, SQL, Power BI and Python.
5. Complete assignments and projects.
6. Review your progress every week.

Check your LMS for available study planning resources.`,
  },

  {
    category: 'Support Contact',
    keywords: [
      'contact number',
      'phone number',
      'whatsapp number',
      'contact email',
      'support email',
      'contact details',
      'customer care',
      'help desk',
    ],
    answer: `You can contact Brit Institute Student Support through:

WhatsApp: +44 7445 115863

Email: info@britinstitute.uk

Website: https://britinstitute.uk

Click the Talk to Human Support button below to open WhatsApp.

Please describe your issue clearly so the relevant team can assist you.`,
  },

  {
    category: 'Support Availability',
    keywords: [
      'support timing',
      'support hours',
      'working hours',
      'office hours',
      'support available',
      'support opening time',
      'response time',
    ],
    answer: `The automated LMS support chatbot is available whenever the LMS service is accessible.

Human support responses depend on team availability.

You can send your query using the Talk to Human Support button.

Our team will respond when available.`,
  },

  {
    category: 'Complaint',
    keywords: [
      'complaint',
      'raise complaint',
      'raise ticket',
      'support ticket',
      'unhappy with service',
      'report issue',
      'escalate complaint',
    ],
    answer: `If you would like to raise a complaint:

1. Describe your concern clearly.
2. Include the relevant class, module or issue date.
3. Keep any relevant screenshots available.
4. Click Talk to Human Support.

Our team can review your concern and guide you through the appropriate process.

A support ticket is not automatically created by this chatbot.`,
  },

  {
    category: 'About Brit Institute',
    keywords: [
      'brit institute',
      'about brit institute',
      'about institute',
      'institute website',
      'official website',
      'about company',
    ],
    answer: `Welcome to Brit Institute!

We provide Data Analytics and Generative AI training, learning resources, practical projects and career support.

You can explore available course information and student resources through the LMS.

For more information, visit:

https://britinstitute.uk`,
  },

];
