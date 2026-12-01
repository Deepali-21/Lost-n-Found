// Walks through the whole login flow against your running server.
// Start the server first (node server.js), then run this in a second terminal.
const readline = require('readline/promises');

const BASE = 'http://localhost:' + (process.env.PORT || 3000);

async function post(path, body) {
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { res, data: await res.json() };
}

(async () => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  try {
    const email = (await rl.question('College email: ')).trim();
    const name = (await rl.question('Your name: ')).trim();
    const role = (await rl.question('Role (student/faculty): ')).trim().toLowerCase();

    // Step 1: ask for a code
    const step1 = await post('/api/auth/request-otp', { email });
    console.log('\nrequest-otp ->', step1.res.status, step1.data);
    if (!step1.res.ok) return;

    console.log('\nNo email server is set up yet, so look at the SERVER terminal for the 6-digit code.');
    const code = (await rl.question('Enter the code: ')).trim();

    // Step 2: verify the code (name and role are used only for first-time users)
    const step2 = await post('/api/auth/verify-otp', { email, code, name, role });
    console.log('\nverify-otp ->', step2.res.status, step2.data);
    if (!step2.res.ok) return;

    // Step 3: use the session cookie to fetch the signed-in user
    const cookies = step2.res.headers.getSetCookie
      ? step2.res.headers.getSetCookie()
      : [step2.res.headers.get('set-cookie')];
    const sessionCookie = cookies.filter(Boolean)[0].split(';')[0];

    const me = await fetch(BASE + '/api/me', { headers: { Cookie: sessionCookie } });
    console.log('\n/api/me ->', me.status, await me.json());

    // Step 4: confirm that a request without the cookie is rejected
    const anon = await fetch(BASE + '/api/me');
    console.log('/api/me without login ->', anon.status, '(should be 401)');
  } catch (err) {
    console.error('Test failed:', err.message);
  } finally {
    rl.close();
  }
})();