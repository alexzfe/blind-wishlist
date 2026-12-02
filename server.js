// Family Christmas Wishlists — a small self-hosted server.
// No packages to install: needs only Node.js 22 or newer.
//
// Settings (environment variables, all optional):
//   PORT         Port to listen on. Default 3000.
//   HOST         Address to listen on. Default 0.0.0.0 (all).
//   DATA_FILE    Where the lists are saved. Default ./data/wishlists.json
//                A daily copy goes in a "backups" folder next to it (last 14 days kept).
//   FAMILY_CODE  Only used to make the very first group, named "Family", when the data file
//                has no groups yet (a new install, or lists from before groups existed).
//                With no groups and no FAMILY_CODE the server refuses to start. After that
//                each group has its own passcode and this is ignored.
//
// Every group is walled off from the others. A device trades its group's passcode for a long
// random key once (POST /api/unlock) and sends only that key from then on.

'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_FILE = path.resolve(process.env.DATA_FILE || path.join(__dirname, 'data', 'wishlists.json'));
const FAMILY_CODE = (process.env.FAMILY_CODE || '').trim();
const PUBLIC_DIR = path.join(__dirname, 'public');
// Which page this server hands out. Sent with every answer, so a page left open across a release can tell and reload itself.
const APP_VERSION = crypto.createHash('sha256')
  .update(fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'))).update(fs.readFileSync(path.join(PUBLIC_DIR, 'app.js')))
  .digest('hex').slice(0, 12);

/* ---------- storage ---------- */

// groups: { id, name, code, key, createdAt }. The code is what people type; the key is what devices keep.
// Every person has a groupId; wishes belong to a group through their person.
// gotGift: for each viewer, the people they've already got a gift for. Private: each viewer is only ever sent their own.
// starts: one-time links for starting a new group.
let db = { groups: [], people: [], items: [], gotGift: {}, starts: [] };

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    db.groups = Array.isArray(parsed.groups) ? parsed.groups : []; // older files have none
    db.people = Array.isArray(parsed.people) ? parsed.people : [];
    db.items = Array.isArray(parsed.items) ? parsed.items : [];
    db.gotGift = parsed.gotGift && typeof parsed.gotGift === 'object' && !Array.isArray(parsed.gotGift) ? parsed.gotGift : {}; // older files have none
    db.starts = Array.isArray(parsed.starts) ? parsed.starts : [];
    console.log(`Loaded ${db.groups.length} groups, ${db.people.length} people and ${db.items.length} wishes from ${DATA_FILE}`);
  } catch (e) {
    if (e.code !== 'ENOENT') { console.error(`Could not read ${DATA_FILE}:`, e.message); process.exit(1); }
    console.log(`Starting with empty lists. Data will be saved to ${DATA_FILE}`);
  }
  if (!db.groups.length) makeFirstGroup();
}

// A file with no groups is new, or from before groups existed: FAMILY_CODE becomes the passcode of the first group,
// which takes in everyone already there. Saved at once so its key is the same from now on.
function makeFirstGroup() {
  if (!FAMILY_CODE) {
    console.error('No groups yet and FAMILY_CODE is not set, so there is no passcode to start with.');
    process.exit(1);
  }
  const g = { id: crypto.randomUUID(), name: 'Family', code: FAMILY_CODE, key: newKey(), createdAt: Date.now() };
  db.groups.push(g);
  for (const p of db.people) p.groupId = g.id;
  save();
  console.log(`Made the group "${g.name}" with ${db.people.length} people from FAMILY_CODE`);
}

// Before the first change of each day, copy the lists into backups/ and keep the last 14 copies.
const BACKUP_DIR = path.join(path.dirname(DATA_FILE), 'backups');
const KEEP_BACKUPS = 14;
function backup() {
  if (!fs.existsSync(DATA_FILE)) return;
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const base = path.basename(DATA_FILE, '.json');
  const target = path.join(BACKUP_DIR, `${base}-${day}.json`);
  if (fs.existsSync(target)) return;
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.copyFileSync(DATA_FILE, target);
    const old = fs.readdirSync(BACKUP_DIR).filter(f => f.startsWith(base + '-') && f.endsWith('.json')).sort();
    for (const f of old.slice(0, -KEEP_BACKUPS)) fs.unlinkSync(path.join(BACKUP_DIR, f));
  } catch (e) {
    console.error('Could not make a backup:', e.message); // never block saving the lists
  }
}

// Write to a temp file then rename, so a crash mid-write never corrupts the lists.
function save() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  backup();
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

// Who this viewer has already got a gift for. Object.hasOwn, so an id like "__proto__" finds nothing.
function giftsOf(viewer) {
  return Object.hasOwn(db.gotGift, viewer) && Array.isArray(db.gotGift[viewer]) ? db.gotGift[viewer] : [];
}

/* ---------- groups and keys ---------- */

const normCode = s => String(s == null ? '' : s).trim().toLowerCase(); // passcodes ignore case and surrounding spaces
const newKey = () => crypto.randomBytes(24).toString('base64url');
const digest = s => crypto.createHash('sha256').update(String(s)).digest();

// The group whose value matches, comparing equal-length digests so timing gives nothing away.
// Every group is always checked, with no early exit. A group with an empty value never matches.
function findGroup(valueOf, given) {
  const want = digest(given);
  let found = null;
  for (const g of db.groups) { const v = valueOf(g); if (crypto.timingSafeEqual(digest(v), want) && v) found = g; }
  return found;
}
const groupByCode = code => findGroup(g => normCode(g.code), normCode(code));
const groupByKey = key => findGroup(g => g.key, key == null ? '' : key);

const peopleIn = g => db.people.filter(p => p.groupId === g.id);
function itemsIn(g) {
  const ids = new Set(peopleIn(g).map(p => p.id));
  return db.items.filter(i => ids.has(i.personId));
}

// Everything one group is allowed to see. The checks only come back for a viewer who is a person in this group.
function snapshot(g, viewer) {
  const people = peopleIn(g);
  return {
    group: { name: g.name, code: g.code },
    people: people.map(p => ({ id: p.id, name: p.name, createdAt: p.createdAt })),
    items: itemsIn(g).map(i => ({ id: i.id, personId: i.personId, title: i.title, url: i.url, notes: i.notes, purchased: !!i.purchased, createdAt: i.createdAt })),
    gotGift: people.some(p => p.id === viewer) ? [...giftsOf(viewer)] : []
  };
}

/* ---------- validation ---------- */

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function clean(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}
function cleanUrl(u) {
  u = clean(u, 1000);
  if (!u) return '';
  if (/^http:\/\//i.test(u)) u = 'https://' + u.slice(7);
  if (!/^[a-z]+:/i.test(u)) u = 'https://' + u;
  return /^https:\/\/\S+$/i.test(u) ? u : '';
}
// Ids from another group get the same 404 as ids that don't exist.
function needPerson(g, id) {
  const p = db.people.find(x => x.id === id && x.groupId === g.id);
  if (!p) throw new HttpError(404, 'That person no longer exists. The page will refresh.');
  return p;
}
function needItem(g, id) {
  const i = itemsIn(g).find(x => x.id === id);
  if (!i) throw new HttpError(404, 'That wish no longer exists. The page will refresh.');
  return i;
}
function itemFields(b) {
  const title = clean(b.title, 120);
  if (!title) throw new HttpError(400, 'Please say what the wish is.');
  return { title, url: cleanUrl(b.url), notes: clean(b.notes, 200) };
}

/* ---------- starting a group ---------- */

// Passcode words: lowercase letters and numbers, with one "-" for each run of anything else.
const cleanWord = s => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30).replace(/^-+|-+$/g, '');

// <word>-<n>, with n a random free number from 1 to 99 (never 4 or 13). Past 99 only once those are all taken.
function makeCode(word) {
  const taken = new Set(db.groups.map(g => normCode(g.code)));
  const free = n => !taken.has(normCode(word + '-' + n));
  const small = [];
  for (let n = 1; n <= 99; n++) if (n !== 4 && n !== 13 && free(n)) small.push(n);
  let n = small.length ? small[crypto.randomInt(small.length)] : 100;
  while (!free(n)) n++;
  return word + '-' + n;
}

const ADJECTIVES = ['snowy', 'merry', 'jolly', 'frosty', 'cosy', 'golden', 'starry', 'twinkly', 'sparkly', 'happy'];
const NOUNS = ['reindeer', 'snowman', 'sleigh', 'candle', 'cocoa', 'mitten', 'holly', 'star', 'robin', 'pinecone'];
const pick = list => list[crypto.randomInt(list.length)];

function needStart(token) {
  const s = db.starts.find(x => x.token === token);
  if (!s) throw new HttpError(410, 'This link has already been used.');
  return s;
}

/* ---------- API ---------- */

// Open to anyone, since they are how a device gets its key or starts a group. Every other route needs a group's key.
const UNLOCK = /^\/api\/unlock$/;
const LINK_USE = /^\/api\/links\/([\w-]+)$/;
const START_USE = /^\/api\/starts\/([\w-]+)$/;
const PUBLIC = [['POST', UNLOCK], ['POST', LINK_USE], ['GET', START_USE], ['POST', START_USE]];

// Each handler gets the body, the id from the path, who is asking (viewer), their group (g, null on public routes) and the request.
const routes = [
  ['GET', /^\/api\/data$/, (b, id, v, g) => ({ data: snapshot(g, v) })],

  // Trades a passcode for the group's key, which the device keeps instead.
  ['POST', UNLOCK, (b, id, v, g, req) => {
    const group = unlock(req, b.code);
    return { key: group.key, name: group.name };
  }],

  ['POST', /^\/api\/people$/, (b, _, v, g) => {
    const name = clean(b.name, 40);
    if (!name) throw new HttpError(400, 'Please enter a name.');
    if (peopleIn(g).length >= 200) throw new HttpError(400, 'That is a lot of people! Remove some before adding more.');
    const id = crypto.randomUUID();
    db.people.push({ id, groupId: g.id, name, createdAt: Date.now() });
    save();
    return { data: snapshot(g, v), id };
  }],

  ['PATCH', /^\/api\/people\/([\w-]+)$/, (b, id, v, g) => {
    const name = clean(b.name, 40);
    if (!name) throw new HttpError(400, 'Please enter a name.');
    needPerson(g, id).name = name;
    save();
    return { data: snapshot(g, v) };
  }],

  ['DELETE', /^\/api\/people\/([\w-]+)$/, (b, id, v, g) => {
    needPerson(g, id);
    db.items = db.items.filter(i => i.personId !== id);
    delete db.gotGift[id];
    for (const k of Object.keys(db.gotGift)) db.gotGift[k] = giftsOf(k).filter(x => x !== id);
    db.people = db.people.filter(p => p.id !== id);
    save();
    return { data: snapshot(g, v) };
  }],

  ['POST', /^\/api\/items$/, (b, id, v, g) => {
    needPerson(g, String(b.personId || ''));
    if (itemsIn(g).length >= 5000) throw new HttpError(400, 'The lists are full. Remove some old wishes first.');
    db.items.push({ id: crypto.randomUUID(), personId: String(b.personId), ...itemFields(b), purchased: false, createdAt: Date.now() });
    save();
    return { data: snapshot(g, v) };
  }],

  ['PATCH', /^\/api\/items\/([\w-]+)$/, (b, id, v, g) => {
    Object.assign(needItem(g, id), itemFields(b));
    save();
    return { data: snapshot(g, v) };
  }],

  ['DELETE', /^\/api\/items\/([\w-]+)$/, (b, id, v, g) => {
    needItem(g, id);
    db.items = db.items.filter(i => i.id !== id);
    save();
    return { data: snapshot(g, v) };
  }],

  // A personal link signs one device in as this person, once. Until it's used, asking again gives the same link,
  // so sending it twice doesn't break the first copy. The secret is never in /api/data.
  ['POST', /^\/api\/people\/([\w-]+)\/link$/, (b, id, v, g) => {
    const p = needPerson(g, id);
    if (!p.link) { p.link = crypto.randomBytes(18).toString('base64url'); save(); }
    return { link: p.link };
  }],

  // Using a link needs no passcode: the link stands in for it, and hands over the group's key so this device keeps it.
  // It can be opened on a device signed in to another group, which then switches. A device already signed in
  // to this link's group, as one of its people, is told so instead, and the link stays unused.
  ['POST', LINK_USE, (b, token) => {
    const p = db.people.find(x => x.link && x.link === token);
    const g = p && db.groups.find(x => x.id === p.groupId);
    if (!g) throw new HttpError(410, 'This link has already been used.');
    if (groupByKey(b.key) === g && peopleIn(g).some(x => x.id === b.me)) throw new HttpError(409, 'already signed in');
    delete p.link;
    save();
    return { key: g.key, personId: p.id };
  }],

  // A one-time link for starting a new group, to send to another family. Only the newest 100 are kept.
  ['POST', /^\/api\/starts$/, () => {
    const token = crypto.randomBytes(18).toString('base64url');
    db.starts = [...db.starts, { token, createdAt: Date.now() }].slice(-100);
    save();
    return { token };
  }],

  ['GET', START_USE, (b, token) => {
    needStart(token);
    return { suggestion: pick(ADJECTIVES) + '-' + pick(NOUNS) };
  }],

  // Using it makes the group and its first person, and hands back the new group's key and passcode.
  ['POST', START_USE, (b, token) => {
    const start = needStart(token);
    const name = clean(b.name, 40);
    if (!name) throw new HttpError(400, 'Please name your group.');
    const word = cleanWord(b.word);
    if (!word) throw new HttpError(400, 'Please pick a word for your passcode.');
    const you = clean(b.you, 40);
    if (!you) throw new HttpError(400, 'Please enter your name.');
    if (db.groups.length >= 100) throw new HttpError(400, "There's no room for more groups. Ask whoever runs the site.");
    const g = { id: crypto.randomUUID(), name, code: makeCode(word), key: newKey(), createdAt: Date.now() };
    const personId = crypto.randomUUID();
    db.groups.push(g);
    db.people.push({ id: personId, groupId: g.id, name: you, createdAt: Date.now() });
    db.starts = db.starts.filter(x => x !== start);
    save();
    return { key: g.key, personId, code: g.code };
  }],

  // "I've got a gift for this person": a private check, kept for the viewer only.
  ['POST', /^\/api\/people\/([\w-]+)\/got-gift$/, (b, id, v, g) => {
    needPerson(g, v); needPerson(g, id);
    if (id === v) throw new HttpError(400, "That's your own list.");
    const rest = giftsOf(v).filter(x => x !== id);
    db.gotGift[v] = b.value === true ? [...rest, id] : rest;
    save();
    return { data: snapshot(g, v) };
  }],

  // Marks bought / not bought. Nothing about who did it is stored.
  ['POST', /^\/api\/items\/([\w-]+)\/purchased$/, (b, id, v, g) => {
    const it = needItem(g, id);
    const value = b.value === true;
    if (value && it.purchased) return { data: snapshot(g, v), already: true };
    it.purchased = value;
    save();
    return { data: snapshot(g, v), already: false };
  }]
];

/* ---------- passcode ---------- */

// Behind a reverse proxy every request comes from the proxy, so use the visitor's address it adds
// at the end of X-Forwarded-For. Only trust that header from this machine or a private network.
const PROXY = /^(::ffff:)?(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)|^::1$/;
function clientIp(req) {
  const ip = req.socket.remoteAddress || '?';
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
  return PROXY.test(ip) && fwd ? fwd : ip;
}

const failures = new Map(); // ip -> {count, until}
let wrongAll = { count: 0, until: 0 }; // wrong passcodes from every address, in the hour that started with the first
// The one place a typed passcode is checked: the group it opens, or an error. Ten wrong ones lock that address for ten minutes.
// Thirty wrong ones in an hour, from anywhere, pause typing passcodes on the whole server until that hour ends.
// Devices that already have a key, and personal links, keep working.
function unlock(req, code) {
  const ip = clientIp(req);
  const f = failures.get(ip);
  if (f && f.count >= 10 && Date.now() < f.until) throw new HttpError(429, 'Too many wrong passcodes. Try again in a few minutes.');
  if (wrongAll.count >= 30 && Date.now() < wrongAll.until) throw new HttpError(429, 'Too many tries. Try again later.');
  const g = groupByCode(code);
  if (!g) {
    if (normCode(code)) {
      if (failures.size > 1000) for (const [k, v] of failures) if (Date.now() >= v.until) failures.delete(k);
      const n = f && Date.now() < f.until ? f.count + 1 : 1;
      failures.set(ip, { count: n, until: Date.now() + 10 * 60 * 1000 });
      if (Date.now() >= wrongAll.until) wrongAll = { count: 0, until: Date.now() + 60 * 60 * 1000 };
      wrongAll.count++;
    }
    throw new HttpError(401, "That passcode didn't work.");
  }
  failures.delete(ip);
  return g;
}

// Pages opened before groups (v1.3 and older) send the typed passcode in X-Family-Code instead of a key. Accept it,
// through unlock() so wrong ones count toward the locks, so a tab left open across that release keeps working.
// Keep this until the log line below stops appearing after restarts, then remove it.
let oldPageSeen = false;
function oldPageGroup(req) {
  const code = req.headers['x-family-code'];
  if (!normCode(code)) return null;
  const g = unlock(req, code);
  if (!oldPageSeen) { oldPageSeen = true; console.log('A page from before groups (v1.3 or older) is still open somewhere.'); }
  return g;
}

/* ---------- HTTP ---------- */

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/icon.png': ['icon.png', 'image/png'],
  '/og.png': ['og.png', 'image/png'],
  '/fonts/fraunces-latin.woff2': ['fonts/fraunces-latin.woff2', 'font/woff2'],
  '/fonts/fraunces-latin-ext.woff2': ['fonts/fraunces-latin-ext.woff2', 'font/woff2'],
  '/fonts/fraunces-italic-latin.woff2': ['fonts/fraunces-italic-latin.woff2', 'font/woff2']
};

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY'
};

function send(res, status, body, type = 'application/json; charset=utf-8', cache = 'no-store') {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, 'Cache-Control': cache, 'X-App-Version': APP_VERSION });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > 16 * 1024) { reject(new HttpError(413, 'That was too much text.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const b = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(b && typeof b === 'object' && !Array.isArray(b) ? b : {});
      } catch { reject(new HttpError(400, 'Bad request.')); }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if ((req.method === 'GET' || req.method === 'HEAD') && STATIC[p]) {
      const [file, type] = STATIC[p];
      // Fonts never change, so browsers may keep them; the page and app.js always come fresh after a deploy.
      return send(res, 200, fs.readFileSync(path.join(PUBLIC_DIR, file)), type, p.startsWith('/fonts/') ? 'public, max-age=31536000, immutable' : 'no-store');
    }

    if (p.startsWith('/api/')) {
      // Only accept JSON writes from this page (blocks cross-site form posts).
      if (req.method !== 'GET' && !(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'Bad request.');
      const open = PUBLIC.some(([method, re]) => method === req.method && re.test(p));
      const g = open ? null : groupByKey(req.headers['x-group-key']) || oldPageGroup(req);
      if (!open && !g) throw new HttpError(401, 'Please enter the passcode.');
      for (const [method, re, handler] of routes) {
        const m = p.match(re);
        if (m && req.method === method) {
          const body = method === 'GET' ? {} : await readBody(req);
          // Who is asking, as the page knows them ("me"). Group trust: it only decides whose private checks come back.
          const viewer = clean(req.headers['x-viewer'], 100);
          return send(res, 200, handler(body, m[1], viewer, g, req));
        }
      }
      throw new HttpError(404, 'Not found.');
    }
    send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  } catch (e) {
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    console.error(e);
    send(res, 500, { error: 'Something went wrong on the server.' });
  }
});

// Docker stops containers with SIGTERM, which Node ignores as PID 1. Saves are synchronous, so exiting now is safe.
process.on('SIGTERM', () => process.exit(0));

load();
server.listen(PORT, HOST, () => {
  console.log(`Wishlists running at http://localhost:${PORT}`);
});
