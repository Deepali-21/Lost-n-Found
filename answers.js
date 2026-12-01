const crypto = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(crypto.scrypt);

// Lowercase, trim, strip accents and punctuation, collapse spaces.
// "  Blue! " and "blue" become the same string.
function normalizeAnswer(text) {
  return String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Slow, salted hash of the NORMALIZED answer (plus a server-side secret).
// Returns hex strings ready to store in verification_questions.
async function hashAnswer(answer, saltHex) {
  const salt = saltHex ? Buffer.from(saltHex, 'hex') : crypto.randomBytes(16);
  const input = `${normalizeAnswer(answer)}|${process.env.ANSWER_PEPPER}`;
  const key = await scrypt(input, salt, 32);
  return { salt: salt.toString('hex'), hash: key.toString('hex') };
}

// Used by the claim engine later (step 3 of the build order)
async function verifyAnswer(answer, saltHex, hashHex) {
  const { hash } = await hashAnswer(answer, saltHex);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(hashHex, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- Question quality check -----------------------------------------
const STOPWORDS = new Set([
  'what', 'which', 'who', 'where', 'when', 'how', 'the', 'are', 'was', 'were',
  'its', 'this', 'that', 'does', 'did', 'you', 'your', 'has', 'have', 'any',
  'there', 'inside', 'outside', 'item', 'and', 'with', 'for', 'from',
]);

function contentWords(text) {
  return normalizeAnswer(text)
    .split(' ')
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

// Flags questions that could be answered from the public text.
// publicText = public description + place; categoryText = the category name.
function findOverlaps(publicText, categoryText, questions) {
  const pub = new Set(contentWords(publicText));
  const categoryWords = new Set(contentWords(categoryText.replace(/_/g, ' ')));
  const warnings = [];

  questions.forEach((q, i) => {
    const answerWords = contentWords(q.answer);
    const questionWords = contentWords(q.question).filter((w) => !categoryWords.has(w));
    const answerLeaked = answerWords.length > 0 && answerWords.every((w) => pub.has(w));
    const shared = questionWords.filter((w) => pub.has(w));

    if (answerLeaked) {
      warnings.push({
        position: i + 1,
        reason: 'The answer already appears in the public description. Ask about something not mentioned there.',
      });
    } else if (questionWords.length > 0 && shared.length / questionWords.length >= 0.5) {
      warnings.push({
        position: i + 1,
        reason: 'This question overlaps with the public description.',
      });
    }
  });

  return warnings;
}

module.exports = { normalizeAnswer, hashAnswer, verifyAnswer, findOverlaps };