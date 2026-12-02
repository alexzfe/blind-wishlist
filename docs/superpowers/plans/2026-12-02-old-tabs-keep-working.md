# Old Tabs Keep Working Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A page left open across a release keeps working, and picks up the new version by itself at a quiet moment.

**Architecture:** Two independent changes. (1) The server once again accepts the pre-groups `X-Family-Code` header, as a fallback when there is no valid `X-Group-Key`, so tabs still open from v1.3 or older work again. (2) The server stamps every response with `X-App-Version` (a hash of the page's files); the page remembers the first version it sees and, when a later response carries a different one, reloads itself when no dialog is open and nothing is saving.

**Tech Stack:** Node.js 22 standard library, plain browser JavaScript, `node:test`, Playwright (test-time only, via `npm run test:e2e`).

**Spec:** No separate spec doc. The design was agreed in conversation on 2026-12-02, summarized here.

### Background (the bug this fixes)

nginx logs showed a Firefox tab opened before v1.4.0 (Dec 1, 07:59 UTC) asking for `/api/data` again and again on Dec 2 and getting 401 every time, never reloading the page. The v1.3 page sends the passcode itself in `X-Family-Code` (`git show v1.3.0:public/app.js`, line 30). Since v1.4.0 the server reads only `X-Group-Key` (`server.js:428`). So the old tab asks for the passcode, sends it the old way, and is refused again. A reload or another browser fixes it, which is what the family member did. Nothing was wrong with Firefox or the VPS.

## Global Constraints

- No packages, no build step: `public/` is served exactly as written (CLAUDE.md).
- One process, one JSON file. Nothing new is stored on the server.
- A typed or sent passcode is checked only through `unlock(req, code)` (`server.js:349`), so the old header gets the same lockouts as the passcode screen.
- Copy is plain and friendly, like the rest of the page. Exact status text: `The app was updated. It will refresh itself when you're done.`
- Keep it small: about 10–15 lines of app code in total across `server.js` and `public/app.js`.

## Review Focus

1. **An old tab with a wrong saved passcode.** Each poll would count as a wrong guess. The v1.3 page opens its passcode dialog on the first 401 and stops polling while a dialog is open, so it's one wrong guess per load. It must count toward the lockout like any other, never skip it (test in Task 1).
2. **A version that never settles** (two servers answering, or a bad proxy): the page must not reload over and over. At most one automatic reload a minute; after that it only shows the status text (test in Task 2).
3. **Someone mid-typing when a release lands:** the page must not reload while a dialog is open or a save is running, and the save must go through (test in Task 2).
4. **A new tab after a release:** it learns the version from its first response and must not reload at all (covered by every existing e2e test passing unchanged: none of them may see a reload).
5. **The first response of a page loaded seconds before a deploy** already carries the new version, so that tab never reloads. It runs new-enough code by then anyway; no test, just don't "fix" it with anything bigger.

---

### Task 1: The server accepts the pre-groups passcode header again

**Files:**
- Modify: `server.js:426-429` (the key check in the request handler), plus a small helper next to `unlock()` near `server.js:349`
- Test: `test/server.test.js`
- Docs: `README.md` ("Good to know")

**Interfaces:**
- Produces: `oldPageGroup(req) -> group | null` in `server.js`. Returns null when the `x-family-code` header is missing or blank. Otherwise returns `unlock(req, code)`, which throws `HttpError(401)` for a wrong code and `HttpError(429)` while locked.

- [ ] **Step 1: Write the failing tests** in `test/server.test.js`

```js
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
```

- [ ] **Step 2: Run them to see them fail**

Run: `node --test test/`
Expected: both new tests FAIL (first gets 401, second gets 200 instead of 429). All others PASS.

- [ ] **Step 3: Implement**

Add `oldPageGroup(req)` and use it as the fallback: `const g = open ? null : groupByKey(req.headers['x-group-key']) || oldPageGroup(req);`. The first time it succeeds after the server starts, log one line, `A page from before groups (v1.3 or older) is still open somewhere.`, so `docker logs` shows whether the fallback is still needed. Comment it as the "keep the old way working" half of a release, to remove once that log line stops appearing.

- [ ] **Step 4: Run the tests**

Run: `node --test test/`
Expected: all PASS.

- [ ] **Step 5: Check it against the real old page, by hand, once**

Serve the v1.3 page against this server: `git show v1.3.0:public/index.html > /tmp/old/index.html` and the same for `app.js`, temporarily copied over `public/` in a scratch copy of the repo, not this one. Open it with `localStorage['wishlist.code']` set to the passcode. Expected: the lists load, and adding a wish saves.

- [ ] **Step 6: Docs**

In README "Good to know", add: pages left open across a release keep working because the server keeps accepting the old way for a while, and the log line says when it's safe to remove.

- [ ] **Step 7: Commit**

```bash
git add server.js test/server.test.js README.md
git commit -m "Pages open since before groups work again: accept the old passcode header"
```

### Task 2: Open pages reload themselves after a release

**Files:**
- Modify: `server.js` (`send()` at `server.js:389`, plus the version computed once at startup near the other constants)
- Modify: `public/app.js` (`api()` at line 35, and the `setInterval` / `visibilitychange` lines near the end of the file)
- Test: `test/server.test.js`, `e2e/wishlist.spec.js`
- Docs: `README.md` ("Good to know"), `CLAUDE.md`

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces:
  - Server: `APP_VERSION`, the first 12 hex characters of SHA-256 over `public/index.html` then `public/app.js`, computed once at startup. It's sent as the `X-App-Version` header on every response that goes through `send()`: static files, API answers, errors and 404s.
  - Page: `checkVersion(v: string|null)` called from `api()` with `r.headers.get('X-App-Version')`, and `reloadIfSafe() -> boolean`.

- [ ] **Step 1: Write the failing server test**

```js
test('every response says which version of the page the server has', async () => {
  const versions = await Promise.all(['/', '/app.js', '/api/data', '/nope'].map(async p =>
    (await fetch(base + p, { headers: { 'X-Group-Key': KEY } })).headers.get('x-app-version')));
  assert.match(versions[0], /^[0-9a-f]{12}$/);
  assert.deepStrictEqual(new Set(versions).size, 1);
});
```

- [ ] **Step 2: Write the failing e2e tests** in `e2e/wishlist.spec.js`

A helper that makes the server look updated: `pretendUpdate(page, version = () => 'newer')` uses `page.route('**/api/**', …)` with `route.fetch()`, then `route.fulfill({ response, headers: { ...response.headers(), 'x-app-version': version() } })`. Tests mark the running page with `window.oldPage = true`, so a reload shows up as the mark being gone. They prompt a refresh with `document.dispatchEvent(new Event('visibilitychange'))` instead of waiting 15 seconds.

```js
test('after an update, an open page reloads itself when nothing is open', async () => {
  // device(), wait for the lists, set window.oldPage, pretendUpdate(page), fire visibilitychange
  // assert: page reloads (await page.waitForFunction(() => !window.oldPage)), and the lists show again
});

test('after an update, a page with a form open waits, saves the wish, then reloads', async () => {
  // open the add-wish dialog on your own list, set window.oldPage, pretendUpdate(page), fill a title and Save
  // assert: the status says "The app was updated. It will refresh itself when you're done."
  // assert: window.oldPage is still true right after the save, and the wish is on the list
  // then fire visibilitychange; assert: the page reloads and the wish is still on the list
});

test('a version that keeps changing reloads the page at most once', async () => {
  // pretendUpdate(page, () => String(Math.random())); count page 'load' events
  // fire visibilitychange, wait for the reload, then fire it 3 more times
  // assert: exactly 1 reload, and the status shows the updated message
});
```

- [ ] **Step 3: Run them to see them fail**

Run: `node --test test/ && npm run test:e2e`
Expected: the 4 new tests FAIL (no header; no reload); all existing tests PASS.

- [ ] **Step 4: Implement the server side**

Compute `APP_VERSION` with `node:crypto` at startup and add it to the headers in `send()`.

- [ ] **Step 5: Implement the page side** in `public/app.js`

- `checkVersion(v)`: ignore an empty value. The first value seen becomes this page's version. A different one later marks the page out of date, then calls `reloadIfSafe()`.
- `reloadIfSafe()`: returns false if the page is up to date. When out of date:
  - if `busy` is set or any `dialog[open]` exists, or `sessionStorage['wishlist.reloadedAt']` is under 60 s old, it shows the status text with `showErr()` and returns false;
  - otherwise it sets `wishlist.reloadedAt` to now, calls `location.reload()` and returns true.
- The interval and `visibilitychange` handlers already run only when nothing is busy and no dialog is open. They call `if (reloadIfSafe()) return;` before `refresh()`.

- [ ] **Step 6: Run everything**

Run: `node --test test/ && npm run test:e2e`
Expected: all PASS. No existing e2e test sees a reload (Review Focus 4).

- [ ] **Step 7: Docs**

- README "Good to know": an open page notices a release within about 15 seconds and reloads itself once nothing is open; the version is a hash of `index.html` and `app.js`, so server-only releases don't reload anyone.
- CLAUDE.md, under "What simple means here", one rule: *When a release changes how the page talks to the server, the server keeps accepting the old way until the logs show no old pages left.*

- [ ] **Step 8: Commit**

```bash
git add server.js public/app.js test/server.test.js e2e/wishlist.spec.js README.md CLAUDE.md
git commit -m "Open pages reload themselves after a release"
```

### After both tasks

Open a PR. Merging deploys to staging. Check staging by keeping a tab open, merging any small change, and watching the tab reload within 15 seconds. Pushing a `v1.5.1` tag deploys prod, so ask Alex before tagging.
