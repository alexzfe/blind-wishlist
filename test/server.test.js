// Starts the real server on a spare port and talks to it over HTTP.
'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');

const CODE = 'right-code';
let server, base, dir, KEY;

function freePort() {
  return new Promise(resolve => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

// Starts a server with its own data folder; resolves once it is listening.
async function start(env, dataDir) {
  const port = await freePort();
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    stdio: ['ignore', 'pipe', 'inherit'], // show the server's errors if it fails to start
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_FILE: path.join(dataDir, 'wishlists.json'), ...env }
  });
  await new Promise((resolve, reject) => {
    proc.stdout.on('data', d => { if (String(d).includes('running')) resolve(); });
    proc.on('exit', code => reject(new Error('server exited with ' + code)));
  });
  return { proc, base: `http://127.0.0.1:${port}` };
}
const exited = proc => new Promise(resolve => proc.on('exit', code => resolve(code)));

const post = (p, body, b = base, headers = {}) =>
  fetch(b + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body || {}) });
// Trades a passcode for the group's key, the way the page does once per device.
const unlock = async (code = CODE, b = base) => (await (await post('/api/unlock', { code }, b)).json()).key;

// Runs fn against a server of its own, on a data folder that holds `file` (if given). env says what the server is told.
async function withServer(file, env, fn) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wishlist-test-'));
  if (file) fs.writeFileSync(path.join(d, 'wishlists.json'), JSON.stringify(file));
  const s = await start(env, d);
  try { await fn(s, d); } finally { s.proc.kill(); fs.rmSync(d, { recursive: true, force: true }); }
}

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wishlist-test-'));
  ({ proc: server, base } = await start({ FAMILY_CODE: CODE }, dir));
  KEY = (await (await post('/api/unlock', { code: CODE })).json()).key;
}, { timeout: 5000 });

after(() => {
  server.kill();
  fs.rmSync(dir, { recursive: true, force: true });
});

// A visitor behind the reverse proxy, as nginx sends them: real address last in X-Forwarded-For.
// Each of these tests has a server of its own, so their wrong guesses can't add up to a lock on the whole server.
const guess = (b, code, visitor) => post('/api/unlock', { code }, b, { 'X-Forwarded-For': visitor });
const withCode = { FAMILY_CODE: CODE };

test('wrong passcodes from one visitor behind the proxy do not lock out the rest of the group', () => withServer(null, withCode, async s => {
  for (let i = 0; i < 10; i++) assert.strictEqual((await guess(s.base, 'guess' + i, '203.0.113.5')).status, 401);
  assert.strictEqual((await guess(s.base, CODE, '198.51.100.7')).status, 200);
}));

test('a visitor who keeps guessing is still locked out, even with the right code', () => withServer(null, withCode, async s => {
  for (let i = 0; i < 10; i++) await guess(s.base, 'guess' + i, '203.0.113.9');
  assert.strictEqual((await guess(s.base, CODE, '203.0.113.9')).status, 429);
}));

test('only the address nginx added counts, not one the visitor wrote into the header', () => withServer(null, withCode, async s => {
  // A visitor can send their own X-Forwarded-For; nginx appends the real address after it.
  for (let i = 0; i < 10; i++) await guess(s.base, 'guess' + i, '1.2.3.' + i + ', 203.0.113.20');
  assert.strictEqual((await guess(s.base, CODE, '203.0.113.20')).status, 429);
}));

test('30 wrong passcodes from anywhere pause typed passcodes, but keys and links still work', () => withServer(null, withCode, async s => {
  const key = await unlock(CODE, s.base);
  const auth = { 'X-Group-Key': key };
  const { id } = await (await post('/api/people', { name: 'Ann' }, s.base, auth)).json();
  const { link } = await (await post(`/api/people/${id}/link`, {}, s.base, auth)).json();
  // 3 wrong from each of 10 addresses: no one address is locked, but together they make 30.
  for (let a = 0; a < 10; a++) for (let i = 0; i < 3; i++) assert.strictEqual((await guess(s.base, 'guess' + i, '203.0.113.' + a)).status, 401);
  const paused = await guess(s.base, CODE, '198.51.100.50');
  assert.strictEqual(paused.status, 429);
  assert.strictEqual((await paused.json()).error, 'Too many tries. Try again later.');
  assert.strictEqual((await fetch(s.base + '/api/data', { headers: auth })).status, 200);
  assert.strictEqual((await post(`/api/links/${link}`, {}, s.base)).status, 200);
}));

test('HEAD requests get the same answer as GET, for uptime monitors', async () => {
  const r = await fetch(base + '/', { method: 'HEAD' });
  assert.strictEqual(r.status, 200);
});

test('fonts are cached by browsers, while the page itself always comes fresh', async () => {
  assert.match((await fetch(base + '/fonts/fraunces-latin.woff2')).headers.get('cache-control'), /max-age=31536000/);
  assert.strictEqual((await fetch(base + '/')).headers.get('cache-control'), 'no-store');
});

test('the icon for phone home screens and browser tabs is served', async () => {
  const r = await fetch(base + '/icon.png');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('content-type'), 'image/png');
});

test('a shared link shows a title, a description and a picture in chat apps', async () => {
  const page = await (await fetch(base + '/')).text();
  assert.match(page, /<meta property="og:title" content="Family Christmas Wishlists">/);
  assert.match(page, /<meta property="og:description" content="[^"]+">/);
  const img = page.match(/<meta property="og:image" content="https:\/\/[^/"]+(\/[^"]+)">/);
  assert.ok(img, 'the picture has a full web address');
  const r = await fetch(base + img[1]);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers.get('content-type'), 'image/png');
  assert.ok((await r.arrayBuffer()).byteLength < 300 * 1024, 'WhatsApp skips pictures over 300 KB');
});

test('a personal link works once, and asking for it again before then gives the same link', async () => {
  const h = { 'Content-Type': 'application/json', 'X-Group-Key': KEY };
  const send = (p, body) => post(p, body, base, { 'X-Group-Key': KEY });
  const { id } = await (await send('/api/people', { name: 'Rose' })).json();
  const { link } = await (await send(`/api/people/${id}/link`)).json();
  assert.strictEqual((await (await send(`/api/people/${id}/link`)).json()).link, link);
  assert.ok(!JSON.stringify(await (await fetch(base + '/api/data', { headers: h })).json()).includes(link), 'the secret is not shown to everyone');

  // Opened on a new phone that has no passcode yet: the link alone signs it in, and hands over the group's key.
  const use = () => post(`/api/links/${link}`, {});
  const first = await use();
  assert.deepStrictEqual(await first.json(), { key: KEY, personId: id });
  const again = await use();
  assert.strictEqual(again.status, 410);
  assert.ok(!JSON.stringify(await again.json()).includes(KEY), 'a used link gives nothing away');
  assert.notStrictEqual((await (await send(`/api/people/${id}/link`)).json()).link, link, 'a used link is replaced by a new one');
});

test('with no groups and no FAMILY_CODE the server refuses to start, in any environment', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wishlist-test-'));
  const env = { ...process.env, FAMILY_CODE: '', PORT: String(await freePort()), DATA_FILE: path.join(d, 'w.json') };
  delete env.NODE_ENV; // not "production": the rule holds everywhere
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { stdio: 'ignore', env });
  const code = await Promise.race([exited(proc), new Promise(r => setTimeout(() => { proc.kill(); r('still running'); }, 3000))]);
  fs.rmSync(d, { recursive: true, force: true });
  assert.strictEqual(code, 1);
});

test('stops at once on SIGTERM, so deploys and restarts are quick', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wishlist-test-'));
  const s = await start({ FAMILY_CODE: CODE }, d);
  s.proc.kill('SIGTERM');
  const code = await Promise.race([exited(s.proc), new Promise(r => setTimeout(() => { s.proc.kill('SIGKILL'); r('ignored SIGTERM'); }, 2000))]);
  fs.rmSync(d, { recursive: true, force: true });
  assert.strictEqual(code, 0);
});

test('the lists survive a restart, and only the last 14 daily backups are kept', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wishlist-test-'));
  fs.writeFileSync(path.join(d, 'wishlists.json'), JSON.stringify({ people: [{ id: 'p1', name: 'Ana', createdAt: 1 }], items: [] }));
  fs.mkdirSync(path.join(d, 'backups'));
  for (let i = 1; i <= 15; i++) fs.writeFileSync(path.join(d, 'backups', `wishlists-2020-01-${String(i).padStart(2, '0')}.json`), '{}');
  const s = await start({ FAMILY_CODE: CODE }, d);
  try {
    const h = { 'Content-Type': 'application/json', 'X-Group-Key': await unlock(CODE, s.base) };
    const data = await (await fetch(s.base + '/api/data', { headers: h })).json();
    assert.deepStrictEqual(data.data.people.map(p => p.name), ['Ana']);
    assert.strictEqual((await fetch(s.base + '/api/people', { method: 'POST', headers: h, body: JSON.stringify({ name: 'Ben' }) })).status, 200);
    const left = fs.readdirSync(path.join(d, 'backups'));
    assert.strictEqual(left.length, 14);
    assert.ok(!left.includes('wishlists-2020-01-01.json') && !left.includes('wishlists-2020-01-02.json'), 'the oldest copies go first');
  } finally { s.proc.kill(); fs.rmSync(d, { recursive: true, force: true }); }
});


/* ---------- "Got a gift" checks ---------- */

// The viewer says who they are with X-Viewer, the same id the page keeps as "me".
const as = (viewer, key = KEY) => ({ 'Content-Type': 'application/json', 'X-Group-Key': key, 'X-Viewer': viewer || '' });
const dataAs = async (viewer, b = base, key = KEY) => (await (await fetch(b + '/api/data', { headers: as(viewer, key) })).json()).data;
const gotGift = (viewer, id, value, b = base, key = KEY) => fetch(b + `/api/people/${id}/got-gift`, { method: 'POST', headers: as(viewer, key), body: JSON.stringify({ value }) });
const addPerson = async (name, b = base) => (await (await fetch(b + '/api/people', { method: 'POST', headers: as(''), body: JSON.stringify({ name }) })).json()).id;

test('a "got a gift" check can be set and unset, and setting it twice keeps one', async () => {
  const ann = await addPerson('Ann'), bob = await addPerson('Bob');
  const r = await gotGift(ann, bob, true);
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual((await r.json()).data.gotGift, [bob], 'the answer already has the new check');
  await gotGift(ann, bob, true);
  assert.deepStrictEqual((await dataAs(ann)).gotGift, [bob]);
  assert.deepStrictEqual((await (await gotGift(ann, bob, false)).json()).data.gotGift, []);
  assert.deepStrictEqual((await dataAs(ann)).gotGift, []);
});

test('each person only ever sees their own checks', async () => {
  const cat = await addPerson('Cat'), dov = await addPerson('Dov'), eli = await addPerson('Eli');
  await gotGift(cat, dov, true);
  await gotGift(eli, cat, true);
  assert.deepStrictEqual((await dataAs(cat)).gotGift, [dov]);
  assert.deepStrictEqual((await dataAs(dov)).gotGift, [], 'Dov must not learn Cat has a gift for him');
  assert.deepStrictEqual((await dataAs(eli)).gotGift, [cat]);
  assert.deepStrictEqual((await dataAs('')).gotGift, [], 'nobody signed in sees no checks');
  // Answers to other changes are drawn for their sender too.
  const r = await fetch(base + '/api/items', { method: 'POST', headers: as(dov), body: JSON.stringify({ personId: dov, title: 'Kite' }) });
  assert.deepStrictEqual((await r.json()).data.gotGift, []);
});

test('you cannot check yourself, and checks need a real viewer and a real person', async () => {
  const fin = await addPerson('Fin');
  assert.strictEqual((await gotGift(fin, fin, true)).status, 400);
  assert.strictEqual((await gotGift('', fin, true)).status, 404);
  assert.strictEqual((await gotGift('no-such-person', fin, true)).status, 404);
  assert.strictEqual((await gotGift(fin, 'no-such-person', true)).status, 404);
  assert.strictEqual((await gotGift('__proto__', fin, true)).status, 404);
});

test('removing a person removes their own checks and every check on them', async () => {
  const gil = await addPerson('Gil'), hana = await addPerson('Hana'), ida = await addPerson('Ida');
  await gotGift(gil, hana, true); await gotGift(gil, ida, true);
  await gotGift(hana, gil, true);
  await gotGift(ida, hana, true);
  await fetch(base + `/api/people/${hana}`, { method: 'DELETE', headers: as(gil), body: '{}' });
  assert.deepStrictEqual((await dataAs(gil)).gotGift, [ida]);
  assert.deepStrictEqual((await dataAs(ida)).gotGift, []);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'wishlists.json'), 'utf8')).gotGift;
  assert.ok(!(hana in saved), "Hana's own checks are gone from the file");
  assert.ok(!JSON.stringify(saved).includes(hana), 'and nobody has a check on her any more');
});

test('a data file from before checks existed still loads, and checks then work and are saved', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'wishlist-test-'));
  fs.writeFileSync(path.join(d, 'wishlists.json'), JSON.stringify({ people: [{ id: 'p1', name: 'Ana', createdAt: 1 }, { id: 'p2', name: 'Ben', createdAt: 2 }], items: [] }));
  let s = await start({ FAMILY_CODE: CODE }, d);
  try {
    const key = await unlock(CODE, s.base);
    assert.deepStrictEqual((await dataAs('p1', s.base, key)).gotGift, []);
    assert.strictEqual((await gotGift('p1', 'p2', true, s.base, key)).status, 200);
    s.proc.kill(); await exited(s.proc);
    s = await start({ FAMILY_CODE: CODE }, d);
    assert.deepStrictEqual((await dataAs('p1', s.base, key)).gotGift, ['p2'], 'checks survive a restart');
  } finally { s.proc.kill(); fs.rmSync(d, { recursive: true, force: true }); }
});

test('renaming a person keeps the checks on them and the checks they made', async () => {
  const jo = await addPerson('Jo'), kai = await addPerson('Kai');
  await gotGift(jo, kai, true); await gotGift(kai, jo, true);
  await fetch(base + `/api/people/${kai}`, { method: 'PATCH', headers: as(jo), body: JSON.stringify({ name: 'Kai B' }) });
  assert.deepStrictEqual((await dataAs(jo)).gotGift, [kai]);
  assert.deepStrictEqual((await dataAs(kai)).gotGift, [jo]);
});


/* ---------- Groups ---------- */

// Two groups in one data file, as a server with two families would have.
const A = { id: 'gA', name: 'Alpha', code: 'alpha-1', key: 'key-of-alpha', createdAt: 1 };
const B = { id: 'gB', name: 'Bravo', code: 'bravo-2', key: 'key-of-bravo', createdAt: 2 };
const person = (id, groupId, name) => ({ id, groupId, name, createdAt: 1 });
const wish = (id, personId, title) => ({ id, personId, title, url: '', notes: '', purchased: false, createdAt: 1 });
const twoGroups = () => ({
  groups: [A, B],
  people: [person('a1', 'gA', 'Ann'), person('a2', 'gA', 'Abe'), person('b1', 'gB', 'Bea'), person('b2', 'gB', 'Ben')],
  items: [wish('ia1', 'a1', 'Kite'), wish('ib1', 'b1', 'Secret boat'), wish('ib2', 'b2', 'Hidden drum')],
  gotGift: { a1: ['a2'], b1: ['b2'] },
  starts: []
});
const noCode = { FAMILY_CODE: '' }; // a file that already has groups needs no FAMILY_CODE

test('an old single-family file becomes the group "Family" with FAMILY_CODE as its passcode, and its people, wishes, checks and unused links still work', async () => {
  const old = {
    people: [{ id: 'p1', name: 'Ana', createdAt: 1, link: 'tok1' }, { id: 'p2', name: 'Ben', createdAt: 2 }],
    items: [wish('i1', 'p2', 'Kite')],
    gotGift: { p1: ['p2'] }
  };
  await withServer(old, withCode, async (s, d) => {
    const r = await post('/api/unlock', { code: '  ' + CODE.toUpperCase() + ' ' }, s.base); // case and surrounding spaces don't matter
    assert.strictEqual(r.status, 200);
    const { key, name } = await r.json();
    assert.strictEqual(name, 'Family');
    const data = await dataAs('p1', s.base, key);
    assert.deepStrictEqual(data.group, { name: 'Family', code: CODE });
    assert.deepStrictEqual(data.people.map(p => p.name), ['Ana', 'Ben']);
    assert.deepStrictEqual(data.items.map(i => i.title), ['Kite']);
    assert.deepStrictEqual(data.gotGift, ['p2']);
    assert.deepStrictEqual(await (await post('/api/links/tok1', {}, s.base)).json(), { key, personId: 'p1' });

    const saved = JSON.parse(fs.readFileSync(path.join(d, 'wishlists.json'), 'utf8'));
    assert.strictEqual(saved.groups.length, 1);
    assert.ok(saved.people.every(p => p.groupId === saved.groups[0].id));
    const copies = fs.readdirSync(path.join(d, 'backups'));
    assert.strictEqual(copies.length, 1, 'the old file was copied before it changed');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(d, 'backups', copies[0]), 'utf8')), old);

    // The key was saved at once, and FAMILY_CODE is only ever used to make the first group.
    s.proc.kill(); await exited(s.proc);
    const again = await start(noCode, d);
    try { assert.strictEqual((await dataAs('p1', again.base, key)).group.name, 'Family'); } finally { again.proc.kill(); }
  });
});

test('a wrong passcode gets 401 and gives no key; no key or a made-up key gets 401 on /api/data', async () => {
  const wrong = await post('/api/unlock', { code: 'not-it' });
  assert.strictEqual(wrong.status, 401);
  assert.deepStrictEqual(await wrong.json(), { error: "That passcode didn't work." });
  for (const headers of [{}, { 'X-Group-Key': 'made-up' }, { 'X-Group-Key': CODE }]) { // the passcode itself is not a key
    const r = await fetch(base + '/api/data', { headers });
    assert.strictEqual(r.status, 401);
    assert.deepStrictEqual(await r.json(), { error: 'Please enter the passcode.' });
  }
  assert.strictEqual((await post('/api/people', { name: 'Nobody' })).status, 401);
});

test("one group can never read or change another group's people, wishes or checks", () => withServer(twoGroups(), noCode, async (s, d) => {
  const file = path.join(d, 'wishlists.json');
  const asA = (method, p, body, viewer) => fetch(s.base + p, { method, headers: as(viewer, A.key), body: method === 'GET' ? undefined : JSON.stringify(body || {}) });
  const mine = JSON.stringify(await (await asA('GET', '/api/data')).json());
  for (const secret of ['Bea', 'Ben', 'Bravo', 'bravo-2', B.key, 'Secret boat', 'Hidden drum']) assert.ok(!mine.includes(secret), secret + ' must not reach group A');

  const before = fs.readFileSync(file, 'utf8');
  const attempts = [
    ['PATCH', '/api/people/b1', { name: 'Hacked' }],
    ['DELETE', '/api/people/b1'],
    ['POST', '/api/items', { personId: 'b1', title: 'Planted' }],
    ['PATCH', '/api/items/ib1', { title: 'Hacked' }],
    ['DELETE', '/api/items/ib1'],
    ['POST', '/api/items/ib1/purchased', { value: true }],
    ['POST', '/api/people/b2/got-gift', { value: true }, 'a1'], // one of ours checking one of theirs
    ['POST', '/api/people/a2/got-gift', { value: true }, 'b1'], // one of theirs checking one of ours
    ['POST', '/api/people/b1/link']
  ];
  for (const [method, p, body, viewer] of attempts) assert.strictEqual((await asA(method, p, body, viewer)).status, 404, method + ' ' + p);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'nothing was saved, so the file is byte-for-byte the same');
  assert.deepStrictEqual((await dataAs('b1', s.base, A.key)).gotGift, [], "a person of group B as X-Viewer sees none of B's checks");

  const theirs = await dataAs('b1', s.base, B.key);
  assert.deepStrictEqual(theirs.people.map(p => p.name), ['Bea', 'Ben']);
  assert.deepStrictEqual(theirs.items.map(i => i.title), ['Secret boat', 'Hidden drum']);
  assert.deepStrictEqual(theirs.gotGift, ['b2']);
}));

// A group's own file full to the brim: the limits count each group on its own.
const addTo = (s, key, p, body) => post(p, body, s.base, { 'X-Group-Key': key });

test('the 200-people limit counts each group on its own', () => {
  const full = { ...twoGroups(), people: [person('b1', 'gB', 'Bea')], items: [], gotGift: {} };
  for (let i = 0; i < 200; i++) full.people.push(person('a' + i, 'gA', 'Person ' + i));
  return withServer(full, noCode, async s => {
    assert.strictEqual((await addTo(s, A.key, '/api/people', { name: 'One too many' })).status, 400);
    assert.strictEqual((await addTo(s, B.key, '/api/people', { name: 'Fine' })).status, 200);
  });
});

test('the 5000-wish limit counts each group on its own', () => {
  const full = { ...twoGroups(), items: [], gotGift: {} };
  for (let i = 0; i < 5000; i++) full.items.push(wish('w' + i, 'a1', 'Wish ' + i));
  return withServer(full, noCode, async s => {
    assert.strictEqual((await addTo(s, A.key, '/api/items', { personId: 'a1', title: 'One too many' })).status, 400);
    assert.strictEqual((await addTo(s, B.key, '/api/items', { personId: 'b1', title: 'Fine' })).status, 200);
  });
});

test("a personal link switches a device from another group, but a device already signed in to the link's group is refused and the link stays unused", () => withServer(twoGroups(), noCode, async s => {
  const link = async id => (await (await addTo(s, A.key, `/api/people/${id}/link`)).json()).link;
  const use = (token, body) => post(`/api/links/${token}`, body, s.base);

  // A phone signed in to B opens a link for a person in A: it switches over.
  const first = await link('a1');
  const switched = await use(first, { key: B.key, me: 'b1' });
  assert.strictEqual(switched.status, 200);
  assert.deepStrictEqual(await switched.json(), { key: A.key, personId: 'a1' });
  assert.strictEqual((await use(first, {})).status, 410, 'and the link is used up');

  // A phone already signed in to A is told so, and the link still works for someone else.
  const second = await link('a2');
  const refused = await use(second, { key: A.key, me: 'a1' });
  assert.strictEqual(refused.status, 409);
  assert.deepStrictEqual(await refused.json(), { error: 'already signed in' });
  const fresh = await use(second, {});
  assert.strictEqual(fresh.status, 200);
  assert.deepStrictEqual(await fresh.json(), { key: A.key, personId: 'a2' });
}));


/* ---------- Start links ---------- */

// A start link, made by someone already in a group, and what it gives when used.
const newStart = async (s, key) => (await (await post('/api/starts', {}, s.base, { 'X-Group-Key': key })).json()).token;
const useStart = (s, token, body) => post(`/api/starts/${token}`, body, s.base);
const makeGroup = async (s, key, word, name = 'G', you = 'Me') => (await (await useStart(s, await newStart(s, key), { name, word, you })).json());

test('a start link makes a new group with its first person, signed in by the answer, and then stops working', () => withServer(twoGroups(), noCode, async s => {
  const token = await newStart(s, A.key);
  const look = await fetch(`${s.base}/api/starts/${token}`);
  assert.strictEqual(look.status, 200);
  assert.match((await look.json()).suggestion, /^[a-z]+-[a-z]+$/);

  const r = await useStart(s, token, { name: 'The Garcias', word: 'Garcia', you: 'Maria' });
  assert.strictEqual(r.status, 200);
  const { key, personId, code } = await r.json();
  assert.match(code, /^garcia-\d+$/);
  assert.notStrictEqual(key, A.key);
  const theirs = await dataAs(personId, s.base, key);
  assert.strictEqual(theirs.group.name, 'The Garcias');
  assert.deepStrictEqual(theirs.people.map(p => p.name), ['Maria']);
  assert.ok(!(await dataAs('', s.base, A.key)).people.some(p => p.name === 'Maria'), 'the new group is walled off from A');
  assert.strictEqual((await post('/api/unlock', { code }, s.base)).status, 200, 'its passcode works');

  const lookAgain = await fetch(`${s.base}/api/starts/${token}`);
  assert.strictEqual(lookAgain.status, 410);
  assert.deepStrictEqual(await lookAgain.json(), { error: 'This link has already been used.' });
  assert.strictEqual((await useStart(s, token, { name: 'Again', word: 'again', you: 'X' })).status, 410);
}));

test('making a start link needs a key', () => withServer(twoGroups(), noCode, async s => {
  assert.strictEqual((await post('/api/starts', {}, s.base)).status, 401);
  assert.strictEqual((await post('/api/starts', {}, s.base, { 'X-Group-Key': 'made-up' })).status, 401);
}));

test('a passcode word is cleaned, and a word with nothing left is refused without using up the link', () => withServer(twoGroups(), noCode, async s => {
  assert.match((await makeGroup(s, A.key, '  Garcia Family! ')).code, /^garcia-family-\d+$/);
  const token = await newStart(s, A.key);
  const bad = await useStart(s, token, { name: 'G', word: '!!!', you: 'Me' });
  assert.strictEqual(bad.status, 400);
  assert.deepStrictEqual(await bad.json(), { error: 'Please pick a word for your passcode.' });
  for (const [body, error] of [[{ word: 'w', you: 'Me' }, 'Please name your group.'], [{ name: 'G', word: 'w' }, 'Please enter your name.']]) {
    const r = await useStart(s, token, body);
    assert.strictEqual(r.status, 400);
    assert.deepStrictEqual(await r.json(), { error });
  }
  assert.strictEqual((await useStart(s, token, { name: 'G', word: 'ok', you: 'Me' })).status, 200, 'the link still works');
}));

test('a long passcode word is cut to 30 characters without leaving a dash at the end', () => withServer(twoGroups(), noCode, async s => {
  const { code } = await makeGroup(s, A.key, 'a'.repeat(29) + ' bbbbb'); // the 30th character is the space, which becomes "-"
  assert.match(code, /^[a-z0-9]+(-[a-z0-9]+)*-\d+$/);
  const word = code.replace(/-\d+$/, '');
  assert.ok(word.length <= 30, word);
  assert.strictEqual(word, 'a'.repeat(29));
}));

test('passcode numbers never repeat, never use 4 or 13, and go past 99 only when 1 to 99 are used up', () => withServer(null, withCode, async s => {
  const key = await unlock(CODE, s.base);
  const nums = [];
  for (let i = 0; i < 97; i++) nums.push(Number((await makeGroup(s, key, 'elf')).code.split('-')[1]));
  assert.strictEqual(new Set(nums).size, 97);
  assert.ok(nums.every(n => n >= 1 && n <= 99 && n !== 4 && n !== 13), String(nums));
  assert.ok(Number((await makeGroup(s, key, 'ELF')).code.split('-')[1]) >= 100);
}));

test('there can be at most 100 groups', () => withServer(null, withCode, async s => {
  const key = await unlock(CODE, s.base);
  for (let i = 1; i < 100; i++) assert.ok((await makeGroup(s, key, 'g')).code);
  const token = await newStart(s, key);
  const r = await useStart(s, token, { name: 'One too many', word: 'more', you: 'Me' });
  assert.strictEqual(r.status, 400);
  assert.deepStrictEqual(await r.json(), { error: "There's no room for more groups. Ask whoever runs the site." });
  assert.strictEqual((await fetch(`${s.base}/api/starts/${token}`)).status, 200, 'the link is not used up');
}));

// A tab opened before groups (v1.3 or older) still runs the old page, which sends the passcode itself in X-Family-Code.
test('a page from before groups, sending the passcode itself, still gets its lists', async () => {
  for (const code of [CODE, ' RIGHT-CODE ']) {
    const r = await fetch(base + '/api/data', { headers: { 'X-Family-Code': code } });
    assert.strictEqual(r.status, 200);
    assert.ok(Array.isArray((await r.json()).data.people));
  }
});

test('a wrong passcode in the old header is refused and counts toward the lockout', () => withServer(null, withCode, async s => {
  const old = code => fetch(s.base + '/api/data', { headers: { 'X-Family-Code': code, 'X-Forwarded-For': '203.0.113.30' } });
  for (let i = 0; i < 10; i++) assert.strictEqual((await old('guess' + i)).status, 401);
  assert.strictEqual((await guess(s.base, CODE, '203.0.113.30')).status, 429);
}));

test('every response says which version of the page the server has', async () => {
  const versions = await Promise.all(['/', '/app.js', '/api/data', '/nope'].map(async p =>
    (await fetch(base + p, { headers: { 'X-Group-Key': KEY } })).headers.get('x-app-version')));
  assert.match(versions[0], /^[0-9a-f]{12}$/);
  assert.strictEqual(new Set(versions).size, 1);
});
