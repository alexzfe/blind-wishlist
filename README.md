# Family Christmas Wishlists

A small self-hosted site where your family keeps Christmas wishlists and marks gifts as bought, without revealing who bought them. Your own list never shows what's been bought.

- Needs only **Node.js 22 or newer**. There's nothing to `npm install`.
- Everything is saved to one file, `data/wishlists.json`.
- Made for phones and tablets as much as computers. "Add to Home Screen" gives it a "Wishlists" icon.
- A shared link shows a Christmas-card picture in WhatsApp and other chat apps. To change the picture (say, for next year), edit `docs/og-card.html` and remake it with the command at the top of that file.
- Self-contained: the page loads its fonts, icon and script from this server only.

## Run it

```bash
FAMILY_CODE="pick-a-passcode" node server.js
```

(`npm start` does the same.) Then open http://localhost:3000.

## Who's who

Each phone, tablet or computer remembers who is using it. The first time someone opens the lists there, after the passcode, a full-screen "Who are you?" asks them to tap their name or write a new one, and to confirm it. It can't be skipped. Writing a name that's already on the list picks that person instead of adding a twin. The top of the page always says who they are, with a "Not Sam? Switch" button to change it (or go back). Purchases are hidden from your own list, so being signed in as the right person matters.

### Personal links (optional)

To spare someone the "Who are you?" step, tap the link icon on their card and send them the link it shows. The first device to open it is signed in as that person. Then the link stops working, so a forwarded copy can't sign anyone else in. If the wrong person opens it first, the right person sees "already used" and can tap their name or ask for a new link. A device already signed in to the link's group ignores it, so a link opened there by mistake stays unused. A link from another group moves the device to that group (see Groups).

The link also stands in for the passcode, so they don't need to type it: using the link opens the group on their device for good. Once used, the link is worth nothing, so a forwarded copy still has to ask for the passcode. Until a link is used, the button keeps showing the same one, and after it's used the button makes a new one. Opening a link in a chat app's preview doesn't use it up.

## Groups

One server can hold several groups, for example your family and a friend's. Each group has its own lists, its own passcode and its own people, and groups never see each other: a group's passcode opens only that group's lists.

- **Starting a group.** In admin mode, tap "Start-a-group link" and send the link to someone who wants their own group. It works once: they name the group, pick a word for its passcode and write their own name, and they're in. Their passcode is their word and a number, like `garcia-17`. They never see your group.
- **Inviting people.** In admin mode, the box at the top shows your group's passcode and an "Invite link". The invite link opens your group's lists on any phone without the passcode, at "Who are you?". It keeps working, so share it only with your group.
- **Passcodes** are a word and a number from 1 to 99 (never 4 or 13), like `garcia-17`. Typing them ignores upper and lower case.
- **Guessing is slowed down.** After 10 wrong passcodes an address is locked out for 10 minutes. After 30 wrong passcodes in an hour from everyone together, typing a passcode is paused until the hour is up ("Too many tries. Try again later."). Invite and personal links keep working during a pause.
- **Someone in two groups** is two separate people, one in each. A phone is in one group at a time: opening an invite or personal link from the other group switches it over. To go back, open a link from the first group.

## Got a gift

Every card except your own has a round check in its corner. Tap it once you have a gift for that person, from their list or not. Their card folds to a slim line under "Got a gift" at the bottom, so the people you still need to shop for stay at the top. Tap the `+` or their name to open the list again, and tap the check again to un-check.

The checks are private: only you see yours, on any device signed in as you. Nobody else, including the person you checked, can see them.

## Admin mode

Most of the family only needs their own list and "I bought this" on everyone else's, so that's all the page shows. Renaming or removing a person, and adding or editing wishes on someone else's list, appear only in admin mode.

To turn it on, tap the word "Nobody" in the line under the title 5 times quickly (a note counts down from the third tap). The device remembers it. To turn it off, tap "Admin off" at the top next to your name.

This is to avoid accidents and clutter, not security: anyone with the passcode can still change anything.

## Settings

All settings are environment variables. Only `FAMILY_CODE` is needed, and only the first time.

| Variable      | Default                  | What it does |
|---------------|--------------------------|--------------|
| `FAMILY_CODE` | (none)                   | The passcode of the first group, named "Family". It's only read when the data file has no groups yet, which is the first start (or the first start after updating from a version without groups, when the existing lists become "Family"). After that every group's passcode lives in the data file, and changing this does nothing. With no groups and no `FAMILY_CODE`, the server refuses to start. Pick a few random words (like `maple-sled-cocoa-42`), not a short PIN. |
| `PORT`        | `3000`                   | Port to listen on. |
| `HOST`        | `0.0.0.0`                | Address to listen on. Use `127.0.0.1` when it sits behind a reverse proxy on the same machine. |
| `DATA_FILE`   | `./data/wishlists.json`  | Where the lists are saved. |

## Hosting options

### A Linux server (VPS) with systemd

1. Copy this folder to the server, for example `/opt/christmaswishlist`.
2. Create `/etc/systemd/system/christmaswishlist.service`:

   ```ini
   [Unit]
   Description=Family wishlists
   After=network.target

   [Service]
   WorkingDirectory=/opt/christmaswishlist
   ExecStart=/usr/bin/node server.js
   Environment=FAMILY_CODE=pick-a-passcode
   Environment=HOST=127.0.0.1
   Restart=always
   User=www-data

   [Install]
   WantedBy=multi-user.target
   ```

3. Give the service user its data folder: `sudo mkdir -p /opt/christmaswishlist/data && sudo chown www-data /opt/christmaswishlist/data`
4. Start it: `sudo systemctl enable --now christmaswishlist`

### Docker

```bash
docker build -t christmaswishlist .
docker run -d --name christmaswishlist --restart unless-stopped \
  -p 3000:3000 -e FAMILY_CODE="pick-a-passcode" \
  -v christmaswishlist-data:/data christmaswishlist
```

The `christmaswishlist-data` volume keeps the lists when the container is rebuilt. After the first start, `FAMILY_CODE` can be left out: the passcodes live in the volume.

### Platforms like Render, Railway or Fly.io

Point the platform at this folder (or the Dockerfile). Set `FAMILY_CODE` for the first start, and attach a **persistent disk/volume** with `DATA_FILE` set to a path on it (for example `/data/wishlists.json`). Without a persistent disk, the lists are wiped on each redeploy.

## HTTPS

Put it behind HTTPS so the passcode isn't sent in the clear. The easiest way is [Caddy](https://caddyserver.com), which gets certificates automatically. A whole `Caddyfile`:

```
wishlist.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

## Backups

Before the first change each day, the server copies the lists to `data/backups/wishlists-YYYY-MM-DD.json` and keeps the last 14 days. These copies sit on the same disk, so for real safety also copy the `data` folder somewhere else now and then.

To restore, stop the server, copy the backup you want over `data/wishlists.json` and start the server again.

In Docker the lists live in the `/data` volume, so restore inside it, and keep the files owned by the `node` user (uid 1000) or saves will fail. For example, for a volume named `wishlist-prod-data`:

```bash
docker compose stop
docker run --rm -v wishlist-prod-data:/data alpine sh -c 'cp /data/backups/wishlists-YYYY-MM-DD.json /data/wishlists.json && chown 1000:1000 /data/wishlists.json'
docker compose start
```

To roll back the app itself (not the data), deploy an older release again: every build keeps its image, so tagging an older commit as a new `v*` release puts it back without rebuilding.

## Tests

`npm test` runs the server tests (no browser needed). `npm run test:e2e` runs the browser tests, including small phone, phone and tablet screens held both ways: the first time, it installs Playwright into a git-ignored `.playwright/` folder (it isn't a project dependency), and it uses the system Chromium at `/usr/bin/chromium` (set `CHROME=/path/to/browser` for another one). CI runs `npm test` only, so run the browser tests yourself before a release.

## Releases

`.github/workflows/release.yml` deploys this copy to its own server:

- A pull request runs `npm test`.
- A merge to `main` runs the tests, builds a Docker image tagged with the commit, and deploys it to staging.
- Pushing a `v*` tag (for example `git tag v1.2.0 && git push origin v1.2.0`) deploys the image already built for that commit to production and creates a GitHub Release. Production never rebuilds, so tag a commit that staging has already run.

If you host it yourself some other way, ignore this file.

## Good to know

- Behind a reverse proxy (Caddy, nginx) the server reads the visitor's address from the end of `X-Forwarded-For`, but only for requests coming from this machine or a private network. Make sure your proxy sets that header; Caddy does by default.
- Nothing records who marked an item as bought. The data file does show which items are bought, so don't peek at it if you want your own gifts to stay a surprise.
- The data file also holds every group's passcode and key (the key is what a phone keeps instead of the passcode, and what an invite link carries), any personal and start-a-group links not used yet, and everyone's "Got a gift" checks, so keep it (and the backups) private. To change a group's passcode or name, stop the server and edit the file. The invite link carries the group's key, so changing a group's "key" in the file retires the old invite link and signs every device in that group out (they type the passcode again).
- Run only **one copy** of the server per data file.
- Open pages check for other people's changes every 15 seconds, and when you come back to the tab.
- An open page notices a release within about 15 seconds and reloads itself once no dialog is open and nothing is saving. Until then it says "The app was updated. It will refresh itself when you're done." The version it compares is a hash of `index.html` and `app.js`, so a release that only changes the server reloads nobody.
- A page left open across a release keeps working. Pages opened before groups (v1.3 and older) still send the passcode itself instead of a key, and the server still accepts that, with the same locks as typing it. The first time it sees one after starting, it logs "A page from before groups (v1.3 or older) is still open somewhere." Once that line stops appearing, the fallback (`oldPageGroup` in `server.js`) can go.
