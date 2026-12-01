# Groups: more than one family on one server

Status: draft for approval, 2026-12-01

## Why

The app was built for one family: one passcode, one set of lists. A coworker of Alex's sister wants to use it for her own family, and friend groups might follow, all by word of mouth. Each group needs its own private space on the same server, and it should be able to set itself up without Alex handing out codes.

The word is **group**, not "family", because it may be friends too. Alex's existing family is just the first group.

## Goals

- **Groups never touch.** A group's people, wishes, "bought" marks and "Got a gift" checks are visible to, and changeable by, only that group. The **server** enforces this on every request, not just the page.
- **A group can start itself.** Anyone with admin mode on can make a one-time "start a group" link. Whoever opens it names the group, gets a passcode and is signed in as the first person.
- **Getting people in stays easy.** Each group has a reusable "invite someone" link that skips the passcode and lands on that group's "Who are you?" screen. Personal one-time links keep working as now, inside their group.
- **Alex's family notices almost nothing.** Their passcode, signed-in phones, unused personal links and data all carry over.

## Non-goals

- **No accounts, emails or a public sign-up page.** Groups start only from a start link.
- **No group switcher and no "leave group" button.** Someone in two groups is two separate people, one in each, with nothing linking them. A phone is in one group at a time (see "Switching groups").
- No renaming or deleting groups, changing a group's passcode, or resetting its invite link from the page. Alex can edit the data file for that. These are possible later additions.
- No per-group admins or permissions. Admin mode stays a hidden, per-device toggle, like today.

## Anti-goals (failure even if it works)

- **Extra buttons for everyday users.** Older, less tech-savvy people must not see anything new. Everything new lives behind admin mode or on the start page.
- **Anything that reveals another group exists or what its passcode is.** In particular, there is never a "that passcode is taken" message.
- Breaking the project's simplicity rules (CLAUDE.md): no packages, no build step, one process, one JSON file.

## Constraints

From CLAUDE.md: Node 22+ standard library only, `node:test`, `public/` served as written, storage stays `data/wishlists.json`, nothing loaded from other servers. Phones and tablets are the main devices.

## How it works (as decided with Alex)

### Starting a group

1. On a device with admin mode on (in any group), a new admin-only control makes a **start-a-group link**. Each link works **once**: after a group is created with it, it stops working. Until it's used, it stays valid.
2. Opening the link shows a **"Start your group"** screen asking for:
   - the group's name,
   - **a word for the passcode**, pre-filled with an easy suggestion (like `snowy-reindeer`) that they can keep or replace,
   - their own name.
3. On "Create", the server makes the passcode as **`<word>-<number>`**, for example `garcia-17`:
   - the number is **small, 1 to 99**,
   - it **skips problematic numbers** (Alex named 69 and 88). The builder keeps a short skip list: 14, 18, 28, 69, 88 (hate-symbol and crude numbers), and 13 (unlucky). *(Skip list beyond 69 and 88 is my call.)*
   - the number is **picked at random among the free ones** for that word, so starting a group never hints at which numbers other groups have. If all are used, it goes past 99. **The person never sees a "taken" message.** *(Random pick is my call.)*
4. The screen then shows their passcode, says to keep it for typing on other devices, and explains that **tapping "Nobody" 5 times** turns on admin mode, where they'll find their invite link and passcode again.
5. They land in their new, empty group, signed in as themselves, **with admin mode off**.

### Inside a group

- Everything works as it does today, scoped to the group: Who are you?, wishes, bought marks, Got a gift, personal links, admin mode.
- **The page title uses the group's name.** *(My call: the title reads "<name> Christmas Wishlists", and Alex's family is named "Family", so its title stays exactly "Family Christmas Wishlists".)* Text that says "family passcode" becomes just "passcode".
- **In admin mode only**, a group can see its passcode and its invite-someone link, and make a start-a-group link. Exact placement is the builder's call, as long as it is admin-only and adds nothing for everyday users.

### Three kinds of link

| Link | Works | Does |
|---|---|---|
| Invite someone | for good (one per group) | puts the device in that group and shows "Who are you?". No passcode needed. |
| Personal link | once | puts the device in that group signed in as that person. No passcode needed. (Same as today.) |
| Start a group | once | opens the "Start your group" screen. |

### Typing a passcode

The passcode screen works as today. The passcode alone decides the group. A wrong passcode gets the same message and the same per-address lockout (10 wrong tries, 10 minutes) as now, with nothing hinting at other groups.

**Whole-server lock (decided with Alex, kept generous):** because `<word>-<number>` passcodes are guessable when the word is known, the server also counts wrong passcodes from everyone together. Past **30 in an hour**, typed passcodes pause until the hour is up, with a plain "Too many tries. Try again later" message. **Invite and personal links keep working during a pause**, so most people never notice. Alex accepted that this slows guessing to hours rather than stopping it, since the app is small and word of mouth. *(The 30 and the one-hour window are my call within "generous".)*

### Switching groups (the rare two-group person)

No new buttons. **If a phone opens an invite or personal link for a different group, it quietly switches to that group** and forgets who it was in the old one. To go back, the person opens a link from their first group. A personal link for the group the phone is already in still refuses if the phone already knows who it is, as today, so a forwarded link can't bump someone off their own name.

### Alex's existing family

On first start after the update, the existing data becomes the first group, named "Family", with today's `FAMILY_CODE` as its passcode. Phones that already hold that passcode keep working, and unused personal links still work. Nobody has to do anything.

## Left to the builder

- The data file's shape (for example a `groups` list, with each person tagged by group) and the migration code, as long as old files load and a backup exists before the first rewrite (the daily backup already does this).
- What happens to `FAMILY_CODE` after migration. *(My call: it only seeds the first group when the file has no groups yet; afterwards the passcode lives in the data file.)*
- **No more passcode-free mode.** *(My call.)* A passcode is always required, in every environment. A server with no groups and no `FAMILY_CODE` refuses to start, so it can never be wide open. Tests and the README set `FAMILY_CODE`.
- How the server ties each request to a group (for example passcode header to group), and making every route check that the person, wish or check it touches belongs to that group.
- The URL format of the new links, and the start screen's layout and wording, in the style of the existing "Who are you?" screen.
- Limits: the current 200-people and 5000-wish caps become per group, plus a sensible cap on the number of groups. *(My call.)*
- Whether passcode matching ignores upper/lower case. *(My call: ignore case, since phone keyboards capitalize the first letter.)*
- Passcodes stay stored as plain text in the data file, like `FAMILY_CODE` today, so admins can see them. *(My call.)*
- Tests: server tests proving that groups can't read or change each other's data through any route, that each kind of link works and expires as described, that passcode numbers skip the list and never collide, and that an old single-family file migrates. Update the browser tests and README.
