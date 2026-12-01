// Signs in, then exercises the report, browse and detail endpoints.
// Start the server first (node server.js), then run: node test-items.js
const readline = require('readline/promises');

const BASE = 'http://localhost:' + (process.env.PORT || 3000);
let cookie = '';

async function call(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const raw = await res.text();
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    /* not JSON */
  }
  return { status: res.status, data, raw, res };
}

function show(title, r) {
  console.log(`\n${title} -> ${r.status}`);
  console.log(r.data ? JSON.stringify(r.data, null, 2) : `(not JSON) ${String(r.raw).slice(0, 300)}`);
}

(async () => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

  try {
    // ---- Sign in ----------------------------------------------------
    const email = (await rl.question('College email: ')).trim();
    const name = (await rl.question('Your name: ')).trim();
    const role = (await rl.question('Role (student/faculty): ')).trim().toLowerCase();

    const step1 = await call('POST', '/api/auth/request-otp', { email });
    if (step1.status !== 200) return show('request-otp', step1);
    console.log('\nLook at the SERVER terminal for the 6-digit code.');
    const code = (await rl.question('Enter the code: ')).trim();

    const step2 = await call('POST', '/api/auth/verify-otp', { email, code, name, role });
    if (step2.status !== 200 || !step2.data.user) return show('verify-otp', step2);
    const setCookies = step2.res.headers.getSetCookie
      ? step2.res.headers.getSetCookie()
      : [step2.res.headers.get('set-cookie')];
    cookie = setCookies.filter(Boolean)[0].split(';')[0];
    console.log('Signed in as', step2.data.user.name);

    // ---- Campus locations --------------------------------------------
    const locs = await call('GET', '/api/locations');
    if (!locs.data || !locs.data.locations) return show('GET /api/locations failed', locs);
    const spots = locs.data.locations;
    console.log('\nCampus spots:', spots.map((l) => `${l.id}=${l.name}`).join(', '));
    const safeSpot = spots.find((l) => l.isSafeDefault) || spots[0];
    const libraryId = (spots.find((l) => /library/i.test(l.name)) || spots[0]).id;

    const hourAgo = new Date(Date.now() - 60 * 60 * 1000).toISOString();

    // ---- 1. Report a lost item ----------------------------------------
    const lost = await call('POST', '/api/items', {
      type: 'lost',
      category: 'bottle',
      publicDescription: 'Blue steel water bottle with a black lid',
      publicLocationId: libraryId,
      eventTime: hourAgo,
    });
    show('1. Report LOST item', lost);

    // ---- 2. Found item with a weak question (should be warned) --------
    const weakFound = {
      type: 'found',
      category: 'bottle',
      publicDescription: 'Blue steel water bottle with a black lid',
      publicPlaceText: 'Near the cafeteria entrance',
      eventTime: hourAgo,
      heldLocationId: safeSpot.id,
      questions: [
        { question: 'What color is the bottle?', answer: 'blue' },
        { question: 'What sticker is on the back?', answer: 'a cat sticker' },
        { question: 'What name is written inside the lid?', answer: 'Aisha' },
      ],
    };
    show('2. Report FOUND with a weak question (expect 422 warning)', await call('POST', '/api/items', weakFound));

    // ---- 3. Found item with good questions -----------------------------
    const goodFound = {
      ...weakFound,
      questions: [
        { question: 'What sticker is on the back?', answer: 'a cat sticker' },
        { question: 'What name is written inside the lid?', answer: 'Aisha' },
        { question: 'What is the brand logo on the bottom?', answer: 'Milton' },
      ],
    };
    const found = await call('POST', '/api/items', goodFound);
    show('3. Report FOUND with good questions', found);

    // ---- 4. Validation errors ------------------------------------------
    show('4. Bad request (expect 400 with details)', await call('POST', '/api/items', { type: 'found' }));

    // ---- 5. Browse and search ---------------------------------------------
    const browse = await call('GET', '/api/items?type=found&category=bottle');
    console.log(`\n5. Browse found bottles -> ${browse.status}, total: ${browse.data.total}`);
    const search = await call('GET', '/api/items?q=bottle');
    console.log(`6. Search "bottle" -> ${search.status}, total: ${search.data.total}`);
    search.data.items.slice(0, 5).forEach((i) =>
      console.log(`   [${i.status}] ${i.type}: ${i.description}`)
    );

    // ---- 7. Item detail (private details visible to the reporter only) ----
    if (found.data && found.data.item) {
      show('7. Found item detail as its reporter', await call('GET', `/api/items/${found.data.item.id}`));
      console.log('\nTip: open the Neon Tables page and check items, item_private_details and verification_questions.');
      console.log('The answers are stored as long hashes and are never returned by any endpoint.');
    }
  } catch (err) {
    console.error('Test failed:', err.message);
  } finally {
    rl.close();
  }
})();