// Run with the server already running:  node test-claims.js
// It signs in TWO people (a finder and a claimer). With no SMTP configured, the
// login codes are printed in the SERVER terminal, so any two addresses on your
// allowed domain work, even ones you can't receive mail on.
const readline = require('readline');

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((resolve) => rl.question(q, (a) => resolve(a.trim())));

let failures = 0;
function check(label, ok, extra) {
  if (!ok) failures++;
  console.log(`${ok ? '  PASS' : '  FAIL'}  ${label}${!ok && extra !== undefined ? '  ->  ' + JSON.stringify(extra) : ''}`);
}

class Client {
  constructor() { this.cookie = ''; }
  async call(method, path, body) {
    const res = await fetch(BASE + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    if (set.length) this.cookie = set.map((c) => c.split(';')[0]).join('; ');
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text.slice(0, 200) }; }
    return { status: res.status, data };
  }
}

async function login(label) {
  console.log(`\n--- Sign in: ${label} ---`);
  const email = await ask('College email: ');
  const name = await ask('Name (only used the first time): ');
  const role = (await ask('Role (student/faculty) [student]: ')) || 'student';
  const client = new Client();
  const otp = await client.call('POST', '/api/auth/request-otp', { email });
  if (otp.status !== 200) throw new Error(`request-otp failed: ${JSON.stringify(otp)}`);
  const code = await ask('6-digit code (look in the SERVER terminal): ');
  const ver = await client.call('POST', '/api/auth/verify-otp', { email, code, name: name || 'Tester', role });
  if (ver.status !== 200 || !ver.data.user) throw new Error(`verify-otp failed: ${JSON.stringify(ver)}`);
  console.log(`Signed in as ${ver.data.user.name}`);
  return client;
}

const answers = (a, b, c) => ({
  answers: [
    { position: 1, answer: a },
    { position: 2, answer: b },
    { position: 3, answer: c },
  ],
});

async function main() {
  const finder = await login('FINDER (reports the found item)');
  const claimer = await login('CLAIMER (claims it). Use a DIFFERENT email');

  const locs = await finder.call('GET', '/api/locations');
  const locationId = locs.data.locations[0].id;
  const eventTime = new Date(Date.now() - 3600 * 1000).toISOString();

  const foundPayload = (tag) => ({
    type: 'found',
    category: 'bottle',
    publicDescription: `Water bottle found on a bench (${tag}).`,
    publicPlaceText: 'Near the main library entrance',
    eventTime,
    heldLocationId: locationId,
    heldNote: 'With the front desk',
    questions: [
      { question: 'What sticker is on the back?', answer: 'mountain' },
      { question: 'What name is written under the cap?', answer: 'Priya' },
      { question: 'Which side of the body has a scratch?', answer: 'left side' },
    ],
    ignoreWarnings: true,
  });

  console.log('\n1. Contact details');
  let r = await finder.call('PATCH', '/api/me/contact', { contactInfo: 'WhatsApp +91 90000 00000' });
  check('finder saves contact info (200)', r.status === 200 && r.data.user.contact_info, r);
  r = await finder.call('PATCH', '/api/me/contact', { contactInfo: 'x' });
  check('too-short contact is rejected (400)', r.status === 400, r);

  console.log('\n2. Report a found item');
  r = await finder.call('POST', '/api/items', foundPayload('run ' + Date.now()));
  check('found report created (201)', r.status === 201, r);
  const itemId = r.data.item && r.data.item.id;
  if (!itemId) throw new Error('Cannot continue without an item id.');

  console.log('\n3. Claim rules');
  r = await finder.call('POST', `/api/items/${itemId}/claim`, answers('a', 'b', 'c'));
  check('finder cannot claim their own item (403)', r.status === 403, r);

  r = await claimer.call('GET', `/api/items/${itemId}/claim`);
  check('claimer sees 3 questions and 3 attempts', r.status === 200 && r.data.questions.length === 3 && r.data.claim.attemptsLeft === 3, r);
  check('no answers or hashes leak in the questions', !JSON.stringify(r.data).includes('hash'), r.data);

  r = await claimer.call('POST', `/api/items/${itemId}/claim`, { answers: [{ position: 1, answer: 'x' }] });
  check('incomplete answers are rejected (400) without using an attempt', r.status === 400, r);

  r = await claimer.call('POST', `/api/items/${itemId}/claim`, answers('wrong', 'wrong', 'left side'));
  check('1 of 3 correct is below the 2-of-3 threshold: failed, 2 attempts left',
    r.status === 200 && r.data.result === 'failed' && r.data.attemptsLeft === 2, r);
  check('response does not reveal how many were correct', r.data.correctCount === undefined && r.data.correct === undefined, r.data);

  r = await claimer.call('GET', `/api/items/${itemId}/reveal`);
  check('reveal is blocked before passing (403)', r.status === 403, r);

  const d = await claimer.call('GET', `/api/items/${itemId}`);
  check('item shows Claim Pending after a claim starts', d.data.item && d.data.item.status === 'claim_pending', d);

  r = await claimer.call('POST', `/api/items/${itemId}/claim`, answers('Mountain!!', ' priya ', 'LEFT SIDE'));
  check('correct answers (different case/punctuation) pass', r.status === 200 && r.data.result === 'passed', r);

  console.log('\n4. Reveal');
  r = await claimer.call('GET', `/api/items/${itemId}/reveal`);
  check('claimer sees finder contact', r.status === 200 && r.data.finder.contactInfo === 'WhatsApp +91 90000 00000', r);
  check('claimer sees held location', r.status === 200 && r.data.heldLocation.latitude !== null && r.data.heldLocation.note === 'With the front desk', r);

  r = await finder.call('GET', `/api/items/${itemId}/reveal`);
  check('finder sees who was verified', r.status === 200 && r.data.role === 'finder' && r.data.verifiedClaimer, r);

  console.log('\n5. Lockout (second item, three wrong attempts)');
  r = await finder.call('POST', '/api/items', foundPayload('lock ' + Date.now()));
  const item2 = r.data.item && r.data.item.id;
  if (!item2) throw new Error('Could not create the second item: ' + JSON.stringify(r));
  const wrong = answers('no', 'no', 'no');
  r = await claimer.call('POST', `/api/items/${item2}/claim`, wrong);
  check('attempt 1: failed, 2 left', r.data.result === 'failed' && r.data.attemptsLeft === 2, r);
  r = await claimer.call('POST', `/api/items/${item2}/claim`, wrong);
  check('attempt 2: failed, 1 left', r.data.result === 'failed' && r.data.attemptsLeft === 1, r);
  r = await claimer.call('POST', `/api/items/${item2}/claim`, wrong);
  check('attempt 3: locked', r.data.result === 'locked', r);
  r = await claimer.call('POST', `/api/items/${item2}/claim`, answers('mountain', 'Priya', 'left side'));
  check('even correct answers are refused once locked (403)', r.status === 403 && r.data.result === 'locked', r);
  r = await finder.call('GET', `/api/items/${item2}`);
  check('item returns to Open when no one else is mid-claim', r.data.item && r.data.item.status === 'open', r);

  console.log('\n6. Handover');
  const before = (await finder.call('GET', '/api/me')).data.user.points;
  r = await claimer.call('POST', `/api/items/${itemId}/return/request`);
  check('claimer cannot request a handover (403)', r.status === 403, r);
  r = await finder.call('POST', `/api/items/${itemId}/return/request`);
  check('finder requests handover (201)', r.status === 201, r);
  r = await finder.call('POST', `/api/items/${itemId}/return/request`);
  check('duplicate request is refused (409)', r.status === 409, r);
  r = await finder.call('POST', `/api/items/${itemId}/return/confirm`);
  check('finder cannot confirm their own return (403)', r.status === 403, r);
  r = await claimer.call('POST', `/api/items/${itemId}/return/confirm`);
  check('owner confirms (200)', r.status === 200, r);
  r = await claimer.call('POST', `/api/items/${itemId}/return/confirm`);
  check('confirming twice is refused (409)', r.status === 409, r);

  const after = (await finder.call('GET', '/api/me')).data.user.points;
  check('finder earned exactly 1 point', after === before + 1, { before, after });
  r = await finder.call('GET', `/api/items/${itemId}`);
  check('item is now Returned', r.data.item && r.data.item.status === 'returned', r);
  r = await claimer.call('GET', `/api/items/${itemId}/reveal`);
  check('reveal closes after return (409)', r.status === 409, r);

  console.log('\n7. My claims');
  r = await claimer.call('GET', '/api/me/claims');
  check('claimer lists 2 claims (one passed, one locked)',
    r.status === 200 && r.data.claims.length >= 2 &&
      r.data.claims.some((c) => c.result === 'passed') && r.data.claims.some((c) => c.result === 'locked'), r);

  console.log(failures ? `\n${failures} check(s) FAILED.` : '\nAll checks passed.');
  rl.close();
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error('\nTest stopped:', err.message);
  rl.close();
  process.exit(1);
});