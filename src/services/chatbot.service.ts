
// import {
//   chatbotKnowledgeBase,
// } from '../data/chatbotKnowledgeBase';

// export interface ChatMessage {
//   role: 'user' | 'assistant';
//   content: string;
// }

// export interface ChatbotResult {
//   reply: string;
//   category: string;
//   needsHumanSupport: boolean;
//   resolved: boolean;
// }

// export const generateChatbotReply = (
//   message: string,
//   history: ChatMessage[] = []
// ): ChatbotResult => {

//   const question = message.toLowerCase().trim();

//   // Extract category sent by the frontend
//   const categoryMatch = question.match(
//     /^category:\s*([^\n]+)\nquestion:\s*/
//   );

//   const selectedCategory = categoryMatch
//     ? categoryMatch[1].trim()
//     : '';

//   const userQuestion = categoryMatch
//     ? question.slice(categoryMatch[0].length).trim()
//     : question;

//   // Greeting messages
//   if (
//     /^(hi|hello|hey|good morning|good evening|good afternoon)[!. ]*$/
//       .test(userQuestion)
//   ) {
//     return {
//       reply: `Hello! 👋

// Welcome to Brit Institute Student Support.

// I can help you with:

// • Live classes
// • Recorded lectures
// • Attendance
// • Login issues
// • Assignments
// • Study materials
// • Projects
// • Payments
// • Certification
// • Placement support

// Please describe your issue.`,

//       category: 'Greeting',
//       needsHumanSupport: false,
//       resolved: false,
//     };
//   }

//   // Request for human support
//   if (
//     /\b(human|support team|talk to agent|real person|not resolved|still not working|need more help|did not work|didn't work)\b/
//       .test(userQuestion) ||

//     /^(no|not helpful|no thanks)[!. ]*$/
//       .test(userQuestion)
//   ) {
//     return {
//       reply: `I understand that you need further assistance.

// Please click the "Talk to Human Support" button below.

// Our support team will assist you through WhatsApp.

// Your recent questions can be included in your WhatsApp message.`,

//       category: 'Human Support',
//       needsHumanSupport: true,
//       resolved: false,
//     };
//   }

//   // Issue resolved
//   if (
//     /^(yes|resolved|thank you|thanks|fixed|working now|issue resolved|yes resolved)[!. ]*$/
//       .test(userQuestion)
//   ) {
//     return {
//       reply: `Thank you! 😊

// I'm glad I could assist you.

// If you need any further assistance, feel free to ask another question.

// Have a great day!`,

//       category: 'Resolved',
//       needsHumanSupport: false,
//       resolved: true,
//     };
//   }

//   // Score knowledge base answers
//   const scoreFAQs = (text: string) => {
//     return chatbotKnowledgeBase
//       .map((faq) => {

//         const score = faq.keywords.reduce(
//           (total, keyword) => {

//             const escaped = keyword.replace(
//               /[.*+?^${}()|[\]\\]/g,
//               '\\$&'
//             );

//             const pattern = new RegExp(
//               '\\b' + escaped + '\\b',
//               'i'
//             );

//             if (pattern.test(text)) {
//               const weight = keyword.split(' ').length;

//               return total + weight * weight;
//             }

//             return total;
//           },
//           0
//         );

//         return {
//           ...faq,
//           score,
//         };
//       })
//       .sort((a, b) => b.score - a.score);
//   };

//   let bestMatch = scoreFAQs(userQuestion)[0];

//   // Use selected category when no keyword matches
//   if (
//     (!bestMatch || bestMatch.score === 0) &&
//     selectedCategory
//   ) {
//     const categoryFAQ = chatbotKnowledgeBase.find(
//       (faq) =>
//         faq.category.toLowerCase() === selectedCategory
//     );

//     if (categoryFAQ) {
//       bestMatch = {
//         ...categoryFAQ,
//         score: 1,
//       };
//     }
//   }

//   // Use previous conversation for short follow-ups
//   if (
//     (!bestMatch || bestMatch.score === 0) &&
//     /^(how|why|where|what|when)\b/.test(userQuestion)
//   ) {
//     const previousQuestion = [...history]
//       .reverse()
//       .find((item) => item.role === 'user');

//     if (previousQuestion) {
//       bestMatch = scoreFAQs(
//         previousQuestion.content.toLowerCase()
//       )[0];
//     }
//   }

//   // Return the best matching answer
//   if (bestMatch && bestMatch.score > 0) {
//     return {
//       reply: `${bestMatch.answer}

// Has this resolved your issue?

// Type "Yes" if resolved or "No" if you need further assistance.`,

//       category: bestMatch.category,
//       needsHumanSupport: false,
//       resolved: false,
//     };
//   }

//   // Unknown issue
//   return {
//     reply: `Sorry, I could not identify your issue.

// Please explain your problem in more detail or select an issue category.

// If you need immediate assistance, click the "Talk to Human Support" button below.`,

//     category: 'Other',
//     needsHumanSupport: true,
//     resolved: false,
//   };
// };
// // 


import {
  chatbotKnowledgeBase,
} from '../data/chatbotKnowledgeBase';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatbotResult {
  reply: string;
  category: string;
  needsHumanSupport: boolean;
  resolved: boolean;
}

// Normalise student questions
const normalizeText = (text: string): string => {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
};

// Common spelling corrections
const correctSpelling = (text: string): string => {
  const corrections: Record<string, string> = {
    attendence: 'attendance',
    attandance: 'attendance',
    attendace: 'attendance',
    attendnce: 'attendance',
    vedio: 'video',
    vdo: 'video',
    vedios: 'videos',
    lucture: 'lecture',
    lectur: 'lecture',
    recoding: 'recording',
    recored: 'recorded',
    passwrod: 'password',
    pasword: 'password',
    loging: 'login',
    assignmnt: 'assignment',
    assigment: 'assignment',
    certficate: 'certificate',
    certifcate: 'certificate',
    paymnt: 'payment',
    invioce: 'invoice',
    placment: 'placement',
    interveiw: 'interview',
    connet: 'connect',
    conect: 'connect',
    dowload: 'download',
    dowlod: 'download',
    upoad: 'upload',
    uplod: 'upload',
    tecnical: 'technical',
    tecnicle: 'technical',
    problm: 'problem',
    problam: 'problem',
  };

  return text
    .split(/\s+/)
    .map((word) => corrections[word] || word)
    .join(' ');
};

// Prepare text for keyword matching
const prepareText = (text: string): string => {
  return correctSpelling(normalizeText(text));
};

// Detect complete words or phrases
const containsPhrase = (
  text: string,
  phrase: string
): boolean => {
  const normalizedPhrase = prepareText(phrase);

  if (!normalizedPhrase) return false;

  return ` ${text} `.includes(
    ` ${normalizedPhrase} `
  );
};

// Main chatbot function
export const generateChatbotReply = (
  message: string,
  history: ChatMessage[] = []
): ChatbotResult => {

  // Extract selected frontend category
  const categoryMatch = message.match(
    /^category:\s*([^\n]+)\nquestion:\s*/i
  );

  const selectedCategory = categoryMatch
    ? prepareText(categoryMatch[1])
    : '';

  const rawQuestion = categoryMatch
    ? message.slice(categoryMatch[0].length)
    : message;

  const question = prepareText(rawQuestion);

  // ==========================================
  // GREETING
  // ==========================================

  const greetings = [
    'hi',
    'hello',
    'hey',
    'good morning',
    'good afternoon',
    'good evening',
    'hello there',
    'hii',
    'hiii',
    'namaste',
  ];

  if (greetings.includes(question)) {
    return {
      reply: `Hello! 👋

Welcome to Brit Institute Student Support.

I can help you with:

• Attendance
• Live Classes
• Recorded Lectures
• Login and Password
• Assignments
• Projects
• Study Materials
• Power BI, SQL, Python and Excel
• Generative AI
• Payment and Invoices
• Microsoft Certification
• Placement Support
• Technical Issues

Please type your question or select an issue category.`,

      category: 'Greeting',
      needsHumanSupport: false,
      resolved: false,
    };
  }

  // ==========================================
  // HUMAN SUPPORT
  // ==========================================

  const humanSupportPhrases = [
    'talk to human',
    'human support',
    'talk to agent',
    'real person',
    'connect with support',
    'connect to support',
    'talk to support team',
    'contact support team',
    'not resolved',
    'still not working',
    'need more help',
    'not helpful',
    'did not work',
    "didn't work",
    'not solved',
    'talk to someone',
    'speak to someone',
    'customer support agent',
    'human agent',
    'support executive',
  ];

  if (
    question === 'no' ||
    question === 'no need help' ||
    humanSupportPhrases.some((phrase) =>
      containsPhrase(question, phrase)
    )
  ) {
    return {
      reply: `I understand that you need further assistance.

Please click the "Talk to Human Support" button below.

You will be redirected to our official WhatsApp support number.

Your recent questions will be included in the message.

Please review the message and press Send in WhatsApp.`,

      category: 'Human Support',
      needsHumanSupport: true,
      resolved: false,
    };
  }

  // ==========================================
  // ISSUE RESOLVED
  // ==========================================

  const resolvedPhrases = [
    'yes',
    'yes resolved',
    'resolved',
    'issue resolved',
    'working now',
    'fixed',
    'problem solved',
    'thank you',
    'thanks',
    'thank you so much',
    'solved',
  ];

  if (resolvedPhrases.includes(question)) {
    return {
      reply: `Thank you! 😊

If your issue is resolved, you can close this conversation.

If you have another question, feel free to ask.

Have a great day!`,

      category: 'Resolved',
      needsHumanSupport: false,
      resolved: true,
    };
  }

  // ==========================================
  // KNOWLEDGE BASE MATCHING
  // ==========================================

  const scoreFAQs = (
    text: string,
    categoryHint = ''
  ) => {

    return chatbotKnowledgeBase
      .map((faq) => {

        let score = 0;
        let longestMatch = 0;

        const category = prepareText(faq.category);

        const keywords = Array.from(
          new Set(
            faq.keywords.map(prepareText)
          )
        );

        keywords.forEach((keyword) => {

          if (containsPhrase(text, keyword)) {

            const wordCount =
              keyword.split(' ').length;

            // Longer and more specific phrases
            // receive higher priority
            score += wordCount * wordCount * 5;

            longestMatch = Math.max(
              longestMatch,
              wordCount
            );

            // Exact question match
            if (text === keyword) {
              score += 30;
            }
          }

        });

        // Exact category name
        if (text === category) {
          score += 40;
        }

        // Use selected category as a small preference
        if (
          categoryHint &&
          category === categoryHint &&
          score > 0
        ) {
          score += 3;
        }

        return {
          ...faq,
          score,
          longestMatch,
        };

      })
      .sort((a, b) => {
        if (b.longestMatch !== a.longestMatch) {
          return b.longestMatch - a.longestMatch;
        }

        return b.score - a.score;
      });
  };

  let bestMatch = scoreFAQs(
    question,
    selectedCategory
  )[0];

  // ==========================================
  // SHORT FOLLOW-UP QUESTIONS
  // ==========================================

  const followUpQuestions = [
    'how',
    'why',
    'where',
    'what',
    'when',
    'how to do it',
    'how can i do this',
    'please explain',
    'explain more',
    'what should i do',
    'how can i fix it',
    'where can i find it',
  ];

  if (
    (!bestMatch || bestMatch.score === 0) &&
    followUpQuestions.includes(question)
  ) {

    const previousQuestion = [...history]
      .reverse()
      .find((item) => item.role === 'user');

    if (previousQuestion) {

      const previousText = prepareText(
        previousQuestion.content
      );

      bestMatch = scoreFAQs(
        previousText,
        selectedCategory
      )[0];

    }
  }

  // ==========================================
  // CATEGORY FALLBACK
  // ==========================================

  if (
    (!bestMatch || bestMatch.score === 0) &&
    selectedCategory
  ) {

    const categoryFAQ =
      chatbotKnowledgeBase.find(
        (faq) =>
          prepareText(faq.category) ===
          selectedCategory
      );

    if (categoryFAQ) {

      bestMatch = {
        ...categoryFAQ,
        score: 1,
        longestMatch: 0,
      };

    }
  }

  // ==========================================
  // RETURN MATCHING ANSWER
  // ==========================================

  if (
    bestMatch &&
    bestMatch.score > 0
  ) {

    return {
      reply: `${bestMatch.answer}

Has this resolved your issue?

Type "Yes" if resolved or "No" if you need further assistance.`,

      category: bestMatch.category,
      needsHumanSupport: false,
      resolved: false,
    };

  }

  // ==========================================
  // UNKNOWN QUESTION
  // ==========================================

  return {
    reply: `Sorry, I could not identify your issue.

Please explain your question in more detail.

I can assist with:

• Attendance
• Live and Recorded Classes
• Login Issues
• Assignments and Projects
• Data Analytics and Gen AI
• Payment and Certification
• Placement Support
• Technical Issues

Alternatively, click "Talk to Human Support" to contact our team.`,

    category: 'Other',
    needsHumanSupport: true,
    resolved: false,
  };

};
