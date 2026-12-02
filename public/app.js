{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {get(k){try{return localStorage.getItem(k)}catch{return null}}, set(k,v){try{localStorage.setItem(k,v)}catch{}}, del(k){try{localStorage.removeItem(k)}catch{}}};

let people = [], items = [], loaded = false, busy = 0;
// "Got a gift": the people this viewer already has a gift for (from the server, theirs alone), and which of those
// folded cards are opened up right now (this page only, so a reload folds them again).
let gotGift = new Set(), opened = new Set();
let me = store.get('wishlist.me') || '';
// Admin mode shows the rare buttons that change other people's things: rename, remove, and adding or editing someone else's wishes.
// It's to avoid accidents and clutter, not security: the server still accepts any change from anyone with the passcode.
let admin = store.get('wishlist.admin') === '1';
// A personal link (/?link=<secret>) signs this device in as one person, and works only once, so a forwarded copy can't.
// It stands in for the passcode too. The page's script uses it up, not loading the page, so a chat app's link preview can't.
const params = new URLSearchParams(location.search);
let linkToken = params.get('link') || '';
let linkNote = '';
// An invite link (/?join=<key>) opens its group on this device without the passcode, switching groups if need be.
let joinKey = params.get('join') || '';
// A start-a-group link (/?start=<token>) opens the "Start your group" screen. It works once, for a new group.
let startToken = params.get('start') || '';
function dropParams() { history.replaceState(null, '', location.pathname + location.hash); }
function dropLink() { linkToken = ''; dropParams(); }
// The group's key, which this device got once for the passcode (or from a link) and sends with every request.
let key = store.get('wishlist.key') || '';
let group = { name: '', code: '' };
let editing = null;
let saves = 0; // counts saves, so a refresh that started before one doesn't draw old lists over it
let askingCode = false;

/* ---------- talking to the server ---------- */

class AuthError extends Error {}
async function api(method, path, body, withKey = key) {
  const r = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Group-Key': withKey, 'X-Viewer': me }, // X-Viewer: whose private checks come back
    body: body ? JSON.stringify(body) : undefined
  });
  checkVersion(r.headers.get('X-App-Version'));
  let j = {};
  try { j = await r.json(); } catch {}
  if (r.status === 401) throw new AuthError(j.error || 'Passcode needed.');
  if (!r.ok) throw Object.assign(new Error(j.error || "That didn't save."), { status: r.status });
  return j;
}

// The page this tab runs is the version in the first answer it got. A different version later means a release happened:
// reload at the next quiet moment (no dialog open, nothing saving), and at most once a minute in case it never settles.
let appVersion = '', outdated = false;
function checkVersion(v) {
  if (!v) return;
  if (!appVersion) appVersion = v;
  else if (v !== appVersion && !outdated) { outdated = true; reloadIfSafe(); }
}
function reloadIfSafe() {
  if (!outdated) return false;
  let last = 0; try { last = Number(sessionStorage.getItem('wishlist.reloadedAt')) || 0; } catch {}
  if (busy || document.querySelector('dialog[open]') || Date.now() - last < 60000) { showErr("The app was updated. It will refresh itself when you're done."); return false; }
  try { sessionStorage.setItem('wishlist.reloadedAt', String(Date.now())); } catch {}
  location.reload();
  return true;
}

function safeUrl(u) {
  u = String(u || '').trim();
  if (!u) return '';
  if (/^http:\/\//i.test(u)) u = 'https://' + u.slice(7);
  if (!/^[a-z]+:/i.test(u)) u = 'https://' + u;
  return /^https:\/\/[^\s]+$/i.test(u) ? u : '';
}
function host(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'link'; } }
function showErr(msg) { $('status').textContent = msg || ''; }

function apply(data) {
  group = data.group || group; people = data.people || []; items = data.items || []; gotGift = new Set(data.gotGift || []); loaded = true;
  render();
}

// Send a change to the server, then redraw with the fresh lists it returns.
async function write(method, path, body) {
  showErr(''); busy++; saves++; document.body.classList.add('busy');
  const asked = me;
  try {
    const r = await api(method, path, body);
    if (r && r.data && me === asked) apply(r.data); // drawn for whoever was "me" when it was sent; after a switch, the refresh draws instead
    return r;
  } catch (e) {
    if (e instanceof AuthError) { showErr("That change wasn't saved because the passcode is needed. Enter it, then try again."); askCode(); }
    else { showErr(e.message + ' Please try again.'); refresh(); }
  } finally {
    busy--; if (!busy) document.body.classList.remove('busy');
  }
}

// Moves this device to another group (or the same one afresh) as personId, or as nobody yet ('') for an invite.
// Admin mode and the last person's checks don't come along.
function switchGroup(newKey, personId) {
  key = newKey; store.set('wishlist.key', key);
  me = personId; store.set('wishlist.me', me);
  admin = false; store.set('wishlist.admin', ''); showNote(''); // like setAdmin(false), without its extra render
  gotGift.clear(); opened.clear();
  return refresh();
}

// people is null when the lists couldn't load because this device has no key yet. Says whether it signed in.
async function useLink(people) {
  const t = linkToken; linkToken = ''; // cleared first, so two overlapping refreshes can't both use it
  try {
    // A device already signed in to the link's group as one of its people is told so, and the link stays unused,
    // so it still works for the person it was meant for. Anywhere else, the link signs this device in (switching groups if need be).
    const r = await api('POST', `/api/links/${encodeURIComponent(t)}`, { key, me });
    dropLink();
    await switchGroup(r.key, r.personId);
    return true;
  } catch (e) {
    if (e.status === 409) {
      const name = ((people || []).find(p => p.id === me) || {}).name || 'someone';
      dropLink(); showErr(`This device is already signed in as ${name}, so the personal link wasn't used. Not ${name}? Tap "Switch" at the top.`);
    }
    else if (e.status === 410) { dropLink(); linkNote = "That personal link was already used, so it can't sign anyone in. Tap your name below, or ask for a new link."; }
    else { linkNote = "Couldn't check your personal link just now. Reload the page to try again, or tap your name below."; } // the link stays in the address bar for the reload
    return false;
  }
}

async function refresh() {
  const before = saves, asked = me;
  try {
    const data = (await api('GET', '/api/data')).data;
    if (saves !== before || me !== asked) return; // a save finished meanwhile, or this device switched person (that refreshes again)
    if (linkToken && await useLink(data.people)) return; // signed in by the link, which fetched again with their checks
    apply(data);
  }
  catch (e) {
    if (e instanceof AuthError) {
      if (linkToken && await useLink(null)) return; // the link brought the group's key with it
      askCode();
    }
    else if (!loaded) $('hint').textContent = "Couldn't reach the lists. Check your connection and reload the page.";
  }
}

/* ---------- passcode ---------- */

function askCode(msg) {
  if (askingCode) return;
  askingCode = true;
  $('hint').textContent = '';
  $('codeMsg').textContent = msg || "Enter your group's passcode to see the lists. You only need to do this once on this device.";
  const d = $('dlgCode');
  $('codeIn').value = '';
  d.returnValue = '';
  d.addEventListener('close', () => {
    askingCode = false;
    if (d.returnValue === 'ok') unlock($('codeIn').value);
    else if (!loaded) $('hint').textContent = 'The lists are locked. Reload the page to enter the passcode.';
  }, { once: true });
  d.showModal();
}
// Trades the typed passcode for the group's key. Only the key is kept on this device.
async function unlock(code) {
  try { key = (await api('POST', '/api/unlock', { code })).key; store.set('wishlist.key', key); refresh(); }
  catch (e) {
    if (e instanceof AuthError) askCode("That passcode didn't work. Check with whoever sent you the link.");
    else askCode(e.status === 429 ? e.message : "Couldn't reach the lists. Check your connection and try again.");
  }
}

/* ---------- starting up ---------- */

// An invite link: open its group if the key still works, or stay where this device was.
async function useJoin() {
  const j = joinKey; joinKey = '';
  if (j === key) return dropParams();
  try {
    await api('GET', '/api/data', undefined, j);
    dropParams();
    await switchGroup(j, '');
    return true;
  } catch (e) {
    if (!(e instanceof AuthError)) { $('hint').textContent = "Couldn't check the invite link just now. Reload the page to try again."; return true; }
    dropParams();
    const msg = "That invite link doesn't work any more. Ask for a new one.";
    if (key) showErr(msg); else askCode(msg);
  }
}

async function start() {
  if (startToken && await useStart()) return;
  // A phone from before groups kept the typed passcode. Trade it for the key once, so it opens as before without asking.
  const old = store.get('wishlist.code');
  if (old && !key) {
    try { key = (await api('POST', '/api/unlock', { code: old })).key; store.set('wishlist.key', key); store.del('wishlist.code'); }
    catch (e) {
      if (e instanceof AuthError) store.del('wishlist.code'); // it no longer opens anything, so ask for the passcode
      else if (e.status === 429) { $('hint').textContent = 'Too many tries. Try again later.'; return; } // kept for the next load
    }
  }
  if (joinKey && await useJoin()) return;
  refresh();
}

/* ---------- drawing ---------- */

const sortBy = (a, b) => (a.createdAt || 0) - (b.createdAt || 0);
const svgPen = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
const svgBin = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>';
const svgLink = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></svg>';

const svgCheck = '<svg width="30" height="30" viewBox="0 0 30 30" aria-hidden="true"><circle cx="15" cy="15" r="13"/><path d="M9.5 15.5l4 4 7-8"/></svg>';

const nameOf = id => (people.find(p => p.id === id) || {}).name;

function render() {
  $('adminOff').hidden = !admin;
  $('adminBox').hidden = !admin || !loaded;
  $('abCode').textContent = group.code;
  if (!loaded) return;
  document.querySelector('h1').textContent = document.title = `${group.name} Wishlists`;
  if (me && !nameOf(me)) { me = ''; store.set('wishlist.me', ''); gotGift.clear(); opened.clear(); }
  $('meBar').hidden = !me;
  if (me) { $('meName').textContent = nameOf(me); $('meChange').textContent = `Not ${nameOf(me)}? Switch`; }
  else askWho();

  const grid = $('grid');
  if (!people.length) { $('hint').textContent = ''; grid.innerHTML = ''; return; }
  const total = items.length;
  $('hint').textContent = `${people.length} ${people.length === 1 ? 'list' : 'lists'} · ${total} ${total === 1 ? 'wish' : 'wishes'}${me ? ' · your list is first' : ''}`;

  const keep = focusKey();
  // Your list first, then everyone you're still shopping for, then (below a divider) those you've got a gift for. Alphabetical within each.
  const got = p => !!p && p.id !== me && gotGift.has(p.id);
  const ordered = [...people].sort((a, b) => (b.id === me) - (a.id === me) || got(a) - got(b) || a.name.localeCompare(b.name));
  const firstGot = ordered.findIndex(got);
  grid.innerHTML = ordered.map((p, n) => {
    const mine = p.id === me;
    const folded = got(p) && !opened.has(p.id);
    const divider = n === firstGot ? '<h2 class="gotline">Got a gift</h2>' : '';
    const fold = got(p) ? `<button class="icon fold" type="button" data-act="fold" aria-expanded="${!folded}" aria-label="${esc(p.name)}'s list" title="${folded ? 'Show' : 'Hide'} list">${folded ? '+' : '−'}</button>` : '';
    const check = mine || !me ? '' : `<button class="got" type="button" data-act="got" aria-pressed="${got(p)}" aria-label="Got a gift for ${esc(p.name)}" title="Got a gift for ${esc(p.name)}">${svgCheck}</button>`;
    // Folded: just the name (tap it to open), the +, and the check.
    if (folded) return divider + `<section class="card folded" data-person="${esc(p.id)}"><div class="chead"><div class="who" data-act="fold"><h2>${esc(p.name)}</h2></div>${fold}${check}</div></section>`;
    const its = items.filter(i => i.personId === p.id).sort((a, b) => mine ? sortBy(a, b) : ((a.purchased ? 1 : 0) - (b.purchased ? 1 : 0)) || sortBy(a, b));
    const left = its.filter(i => !i.purchased).length;
    const count = its.length === 0 ? 'No wishes yet' : mine ? `${its.length} ${its.length === 1 ? 'wish' : 'wishes'}` : `${left} of ${its.length} still available`;
    const list = its.length ? `<ul>${its.map(i => itemHTML(i, mine)).join('')}</ul>` : `<div class="empty">${mine ? "Add a few things you'd love." : 'Nothing here yet. Give them a nudge!'}</div>`;
    return divider + `<section class="card${mine ? ' mine' : ''}" data-person="${esc(p.id)}">
      <div class="chead"><div class="who"><h2>${esc(p.name)}${mine ? ' (you)' : ''}</h2><span class="count">${count}</span></div>
        <div class="tools"><button class="icon" type="button" data-act="link-person" title="Personal link for ${esc(p.name)}" aria-label="Personal link for ${esc(p.name)}">${svgLink}</button>${admin ? `<button class="icon" type="button" data-act="edit-person" title="Rename ${esc(p.name)}" aria-label="Rename ${esc(p.name)}">${svgPen}</button><button class="icon" type="button" data-act="del-person" title="Remove ${esc(p.name)}" aria-label="Remove ${esc(p.name)}">${svgBin}</button>` : ''}</div>${fold}${check}
      </div>
      ${mine ? "<div class=\"mynote\">This is your list, so we're keeping purchases a surprise.</div>" : ''}
      ${list}
      ${mine || admin ? `<div class="cfoot"><button class="add" type="button" data-act="add-item">+ Add a wish${mine ? '' : ' for ' + esc(p.name)}</button></div>` : ''}
    </section>`;
  }).join('') + '<button class="add-card" type="button" data-act="add-person">+ Add a person</button>';
  refocus(keep);
}

// Redrawing replaces the buttons, so put keyboard focus back on the same button (or the nearest one left).
function focusKey() {
  const f = document.activeElement;
  if (!f || !$('grid').contains(f)) return null;
  const li = f.closest('[data-item]'), card = f.closest('[data-person]');
  return { act: f.dataset.act, item: li && li.dataset.item, person: card && card.dataset.person };
}
function refocus(k) {
  if (!k) return;
  const box = (k.item && document.querySelector(`[data-item="${CSS.escape(k.item)}"]`)) || (k.person && document.querySelector(`[data-person="${CSS.escape(k.person)}"]`));
  const el = box && (box.querySelector(`[data-act="${k.act}"]`) || box.querySelector('a, button'));
  if (el) el.focus();
}

function itemHTML(i, mine) {
  const url = safeUrl(i.url);
  const taken = i.purchased && !mine;
  const title = url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(i.title)}</a>` : esc(i.title);
  const meta = [i.notes ? esc(i.notes) : '', url ? esc(host(url)) : ''].filter(Boolean).join(' · ');
  let act;
  const edit = `<button class="icon" type="button" data-act="edit-item" title="Edit" aria-label="Edit ${esc(i.title)}">${svgPen}</button>`;
  if (mine) act = edit + `<button class="icon" type="button" data-act="del-item" title="Remove" aria-label="Remove ${esc(i.title)}">${svgBin}</button>`;
  else if (taken) act = `<span class="ribbon">★ Someone's got this</span><button class="link" type="button" data-act="unbuy">Undo</button>`;
  else act = `<button class="buy" type="button" data-act="buy">I bought this</button>` + (admin ? edit : '');
  return `<li class="item${taken ? ' taken' : ''}" data-item="${esc(i.id)}"><div class="it-body"><div class="it-title">${title}</div>${meta ? `<div class="it-meta">${meta}</div>` : ''}</div><div class="it-act">${act}</div></li>`;
}

/* ---------- dialogs ---------- */

function confirmBox(title, body, okText) {
  return new Promise(res => {
    const d = $('dlgConfirm');
    $('cTitle').textContent = title; $('cBody').textContent = body; $('cOk').textContent = okText;
    d.returnValue = '';
    d.addEventListener('close', () => res(d.returnValue === 'ok'), { once: true });
    d.showModal();
  });
}

/* ---------- who are you? ---------- */

// Covers the whole screen until this device knows who it is. Every choice is confirmed, so a slip of the finger can't sign you in as someone else.
let chosen = null; // { id } for someone on the list, { name } for someone new
function askWho() {
  const d = $('dlgWho');
  if (d.open) return;
  $('whoPicks').innerHTML = [...people].sort((a, b) => a.name.localeCompare(b.name)).map(p => `<button type="button" data-pick="${esc(p.id)}">${esc(p.name)}</button>`).join('');
  $('whoPicks').hidden = !people.length;
  $('joinLabel').textContent = people.length ? 'Not on the list? Write your name' : "Write your name to start your group's lists";
  $('whoBack').hidden = !me;
  $('whoBack').textContent = `Go back, I'm ${nameOf(me)}`;
  $('joinName').value = '';
  $('whoNote').textContent = linkNote; linkNote = '';
  d.showModal();
  whoStep(false);
}
// Focus goes to the title, not a button, so no name looks already picked and a held-down Enter can't press "Yes".
function whoStep(sure) { $('whoPick').hidden = sure; $('whoSure').hidden = !sure; $(sure ? 'sTitle' : 'wTitle').focus(); }
function confirmWho(c) {
  chosen = c;
  const p = c.id && people.find(x => x.id === c.id);
  $('sTitle').textContent = p ? `You're ${p.name}?` : `Join as ${c.name}?`;
  $('sBody').textContent = p ? `From now on this device will show the lists as ${p.name}, and hide what's been bought for ${p.name}.` : `We'll start a new list for ${c.name}. If you're already on the list, go back and tap your name instead.`;
  whoStep(true);
}
$('whoPicks').addEventListener('click', e => { const b = e.target.closest('[data-pick]'); if (b) confirmWho({ id: b.dataset.pick }); });
$('fJoin').addEventListener('submit', e => {
  e.preventDefault();
  const name = $('joinName').value.trim(); if (!name) return;
  const same = people.find(p => p.name.trim().toLowerCase() === name.toLowerCase());
  confirmWho(same ? { id: same.id } : { name });
});
$('sNo').addEventListener('click', () => whoStep(false));
$('whoBack').addEventListener('click', () => $('dlgWho').close());
$('sYes').addEventListener('click', async () => {
  const yes = $('sYes');
  if (yes.disabled) return; // a second tap or Enter while saving would add the person twice
  yes.disabled = true;
  let id = chosen.id;
  if (!id) { const r = await write('POST', '/api/people', { name: chosen.name }); id = r && r.id; }
  yes.disabled = false;
  if (!id) { $('whoNote').textContent = $('status').textContent; return whoStep(false); } // the page's own message is hidden behind this screen
  $('dlgWho').close();
  setMe(id);
});
// Escape can't skip it. If the browser closes it anyway, open it again.
$('dlgWho').addEventListener('cancel', e => { if (!me) e.preventDefault(); });
$('dlgWho').addEventListener('close', () => { if (!me) setTimeout(askWho); });
$('meChange').addEventListener('click', askWho);
function setMe(id) { me = id; store.set('wishlist.me', id); gotGift.clear(); opened.clear(); render(); refresh(); } // the old person's checks go at once; refresh brings the new person's

/* ---------- admin mode ---------- */

// Five quick taps on "Nobody" in the intro turn admin mode on, like a phone's hidden developer options.
// Taps more than TAP_GAP apart start the count again. From the third tap a note counts down,
// and it goes away after the same TAP_GAP, so it never shows a count that has already reset.
const TAP_GAP = 2000;
let taps = 0, lastTap = 0, noteTimer;
$('nobody').addEventListener('click', () => {
  if (admin) return;
  const now = Date.now();
  taps = now - lastTap < TAP_GAP ? taps + 1 : 1;
  lastTap = now;
  if (taps >= 5) { taps = 0; setAdmin(true); return showNote('Admin is on.'); }
  showNote(taps === 3 ? '2 more taps…' : taps === 4 ? '1 more tap…' : '');
});
function showNote(text) {
  clearTimeout(noteTimer);
  $('adminNote').textContent = text;
  if (text) noteTimer = setTimeout(() => showNote(''), TAP_GAP);
}
// The button vanishes once admin is off, so focus moves to the nearest button left instead of being lost.
$('adminOff').addEventListener('click', () => { setAdmin(false); $('meChange').focus(); });
function setAdmin(on) { admin = on; store.set('wishlist.admin', on ? '1' : ''); showNote(''); render(); }

function showLink(title, body, url) {
  $('lTitle').textContent = title; $('lBody').textContent = body; $('lUrl').value = url;
  $('lCopy').textContent = 'Copy link';
  $('dlgLink').showModal();
}
// The personal link for someone: send it to them and their device knows who they are straight away.
async function openLink(p) {
  const r = await write('POST', `/api/people/${encodeURIComponent(p.id)}/link`);
  if (!r) return;
  showLink(`${p.name}'s personal link`, `Send this to ${p.name} only. It works once: the first phone or tablet to open it is signed in as ${p.name}, and then the link stops working. They won't need the passcode.`,
    `${location.origin}/?link=${encodeURIComponent(r.link)}`);
}
// The admin box: this group's invite link (for good), and one-time links for another family to start their own group.
$('abInvite').addEventListener('click', () => showLink('Invite link', "Send this to people in your group. It opens your group's lists without the passcode, and they tap their name. It keeps working, so share it only with your group.",
  `${location.origin}/?join=${encodeURIComponent(key)}`));
$('abStart').addEventListener('click', async () => {
  const r = await write('POST', '/api/starts');
  if (r) showLink('Start-a-group link', "Send this to someone who wants their own group. It works once: they name the group and get its own passcode. They'll never see this group.", `${location.origin}/?start=${encodeURIComponent(r.token)}`);
});
$('lCopy').addEventListener('click', () => {
  navigator.clipboard.writeText($('lUrl').value).then(() => { $('lCopy').textContent = 'Copied!'; }, () => { $('lUrl').select(); $('lCopy').textContent = 'Select it and copy'; });
});

function openPerson(p) {
  editing = { kind: 'person', id: p ? p.id : null };
  $('pTitle').textContent = p ? 'Rename' : 'Add a person';
  $('pName').value = p ? p.name : '';
  $('dlgPerson').returnValue = '';
  $('dlgPerson').showModal();
}
function openItem(personId, it) {
  const p = people.find(x => x.id === personId);
  editing = { kind: 'item', id: it ? it.id : null, personId };
  $('iTitle').textContent = it ? 'Edit wish' : (personId === me ? 'Add a wish' : `Add a wish for ${p ? p.name : ''}`);
  $('iName').value = it ? it.title : ''; $('iUrl').value = it ? it.url || '' : '';
  $('iNotes').value = it ? it.notes || '' : '';
  checkUrl();
  $('dlgItem').returnValue = '';
  $('dlgItem').showModal();
}

$('dlgPerson').addEventListener('close', async () => {
  if ($('dlgPerson').returnValue !== 'ok') return;
  const name = $('pName').value.trim(); if (!name) return;
  const e = editing;
  if (e.id) write('PATCH', `/api/people/${encodeURIComponent(e.id)}`, { name });
  else write('POST', '/api/people', { name });
});
$('dlgItem').addEventListener('close', async () => {
  if ($('dlgItem').returnValue !== 'ok') return;
  const title = $('iName').value.trim(); if (!title) return;
  const url = safeUrl($('iUrl').value);
  const data = { title, url, notes: $('iNotes').value.trim() };
  const e = editing;
  if (e.id) write('PATCH', `/api/items/${encodeURIComponent(e.id)}`, data); else write('POST', '/api/items', { ...data, personId: e.personId });
});
// A link that isn't a web address stops Save with a message on the field, so nothing half-saves.
function checkUrl() {
  const raw = $('iUrl').value.trim();
  $('iUrl').setCustomValidity(raw && !safeUrl(raw) ? "That doesn't look like a web address. Fix it or leave it empty." : '');
}
$('iUrl').addEventListener('input', checkUrl);
// Cancel in the forms is a plain button, so pressing Enter (or Go on a phone keyboard) saves instead of cancelling.
for (const b of document.querySelectorAll('dialog button[type=button][value=cancel]')) b.addEventListener('click', () => b.closest('dialog').close('cancel'));

document.addEventListener('click', async ev => {
  const b = ev.target.closest('[data-act]'); if (!b) return;
  const act = b.dataset.act;
  const card = b.closest('[data-person]'), pid = card && card.dataset.person;
  const li = b.closest('[data-item]'), iid = li && li.dataset.item;
  const p = people.find(x => x.id === pid), it = items.find(x => x.id === iid);
  if (act === 'add-person') openPerson(null);
  else if (act === 'edit-person' && p) openPerson(p);
  else if (act === 'link-person' && p) openLink(p);
  else if (act === 'del-person' && p) {
    const n = items.filter(i => i.personId === p.id).length;
    if (await confirmBox(`Remove ${p.name}?`, `This deletes ${p.name}'s list${n ? ` and all ${n} ${n === 1 ? 'wish' : 'wishes'} on it` : ''} for everyone. It can't be undone.`, 'Remove'))
      write('DELETE', `/api/people/${encodeURIComponent(p.id)}`);
  }
  else if (act === 'got' && p) { opened.delete(p.id); write('POST', `/api/people/${encodeURIComponent(p.id)}/got-gift`, { value: !gotGift.has(p.id) }); }
  else if (act === 'fold' && p) { if (!opened.delete(p.id)) opened.add(p.id); render(); }
  else if (act === 'add-item' && p) openItem(p.id, null);
  else if (act === 'edit-item' && it) openItem(it.personId, it);
  else if (act === 'del-item' && it) {
    if (await confirmBox('Remove this wish?', `"${it.title}" will be taken off your list.`, 'Remove')) write('DELETE', `/api/items/${encodeURIComponent(it.id)}`);
  }
  else if (act === 'buy' && it) {
    if (await confirmBox('Mark as bought?', `Everyone else will see "${it.title}" is taken. ${p ? p.name : 'They'} won't see it, and nobody will know it was you.`, 'Yes, I bought it')) {
      const r = await write('POST', `/api/items/${encodeURIComponent(it.id)}/purchased`, { value: true });
      if (r && r.already) showErr(`Heads up: someone else already marked "${it.title}" as bought.`);
    }
  }
  else if (act === 'unbuy' && it) {
    if (await confirmBox('Undo this purchase mark?', 'Only do this if you were the one who marked it, for example if you returned it.', 'Undo'))
      write('POST', `/api/items/${encodeURIComponent(it.id)}/purchased`, { value: false });
  }
});

/* ---------- starting a group ---------- */

// Covers the whole screen, like "Who are you?", until the new group is made and opened. Says whether it opened.
let starting = '', made = null; // the start link being used, and the new group once the server has made it
async function useStart() {
  const t = startToken; startToken = '';
  try {
    const { suggestion } = await api('GET', `/api/starts/${encodeURIComponent(t)}`, undefined, '');
    dropParams();
    starting = t;
    $('sgWord').value = suggestion;
    $('dlgStart').showModal(); $('sgTitle').focus();
    return true;
  } catch (e) {
    if (e.status !== 410) { $('hint').textContent = "Couldn't check the start-a-group link just now. Reload the page to try again."; return true; } // the link stays in the address bar for the reload
    dropParams(); // a used link leaves this device as it was
    if (key) showErr(e.message); else askCode(e.message);
    return false;
  }
}
$('startForm').addEventListener('submit', async e => {
  e.preventDefault();
  const b = $('sgCreate');
  if (b.disabled) return; // a second tap would try the used link again
  b.disabled = true; $('sgNote').textContent = '';
  try {
    made = await api('POST', `/api/starts/${encodeURIComponent(starting)}`, { name: $('sgName').value, word: $('sgWord').value, you: $('sgYou').value }, '');
    // Kept on the device at once, so a reload or a killed tab on the next step still opens the new group as them.
    store.set('wishlist.key', made.key); store.set('wishlist.me', made.personId); store.set('wishlist.admin', '');
    $('sgCode').textContent = made.code;
    $('startForm').hidden = true; $('startDone').hidden = false; $('sdTitle').focus();
  } catch (err) {
    $('sgNote').textContent = err.status === 400 ? err.message : err.status === 410 ? err.message + ' Reload the page to go back.' : "Couldn't reach the server. Check your connection and try again.";
  } finally { b.disabled = false; }
});
$('sgOpen').addEventListener('click', () => { starting = ''; $('dlgStart').close(); switchGroup(made.key, made.personId); });
// Escape can't skip it. If the browser closes it anyway, open it again.
$('dlgStart').addEventListener('cancel', e => e.preventDefault());
$('dlgStart').addEventListener('close', () => { if (starting) setTimeout(() => $('dlgStart').showModal()); });

start();
// Pick up other people's changes every 15 seconds while the page is open and visible.
setInterval(() => { if (!busy && !document.hidden && !document.querySelector('dialog[open]') && !reloadIfSafe()) refresh(); }, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && !busy && !document.querySelector('dialog[open]') && !reloadIfSafe()) refresh(); });
}
