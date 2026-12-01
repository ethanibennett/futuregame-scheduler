# Mac build runbook — futuregame-scheduler

**Audience:** Claude Code running on the Mac laptop (or Ethan directly).
**Moving to a new Mac?** See `docs/mac-migration.md` — the six things here that
aren't in git, and the order to move them in.
**Role of this machine:** Xcode build node — the iOS/Android (Capacitor) app and the
macOS screensaver. Nothing else. The 24/7 runtime moved to the Windows box
(2026-08-09): scheduler server + MTT feed run under pm2 on Windows, the solver
grind + dashboard server run under systemd in WSL2. **Do not restart the solver
grind on this Mac** — the WSL grind owns the checkpoints now.

**Coordination model:** GitHub is the only hub. This Mac pulls `master`, builds,
and (when intentional) pushes. Nothing on this Mac talks to the Windows box
directly.

> ⚠️ Pushing to `master` auto-deploys to Render (futurega.me). Commit docs and
> code deliberately; use branches + PRs for anything you're not ready to ship.

## Stay current (auto-pull via launchd)

One agent keeps both repos fresh. Adjust `REPOS` if your clone paths differ.

> ⚠️ **Do not put the clones under `~/Desktop`, `~/Documents` or `~/Downloads`.**
> Those directories are TCC-protected, and a launchd agent has no access to them.
> The agent loads and fires, but every run dies with
> `fatal: Unable to read current working directory: Operation not permitted`,
> while running the same script by hand works — which makes it look like a git
> problem rather than a permissions one. Keeping the clones directly under
> `$HOME` avoids it. Granting `/bin/bash` Full Disk Access also works, but that
> is a broad, permanent grant on a machine that runs a self-hosted Actions
> runner, so prefer the path.

`~/bin/futuregame-autopull.sh` (chmod +x):

```bash
#!/bin/bash
# Pull latest master/main for the futuregame repos — only when the tree is clean.
# Paths must stay outside ~/Desktop, ~/Documents and ~/Downloads (TCC — see above).
REPOS=(
  "$HOME/fg_solver/wsop"               # futuregame-scheduler, formerly wsop-2026-scheduler
  "$HOME/fg_solver/wsop-console-repo"  # wsop-console
)
for r in "${REPOS[@]}"; do
  [ -d "$r/.git" ] || continue
  # Check git's exit status, not just its stdout: a failed `git status` prints
  # nothing, which an emptiness test reads as "clean" and pulls over a dirty tree.
  if ! status="$(git -C "$r" status --porcelain 2>&1)"; then
    echo "$(date): $r — git status failed, skipped: $status" >> "$HOME/Library/Logs/futuregame-autopull.log"
  elif [ -z "$status" ]; then
    git -C "$r" pull --ff-only >> "$HOME/Library/Logs/futuregame-autopull.log" 2>&1
  else
    echo "$(date): $r dirty — skipped" >> "$HOME/Library/Logs/futuregame-autopull.log"
  fi
done
```

`~/Library/LaunchAgents/me.futurega.autopull.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>me.futurega.autopull</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>-lc</string><string>$HOME/bin/futuregame-autopull.sh</string></array>
  <key>StartInterval</key><integer>900</integer>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
```

Install: `launchctl load ~/Library/LaunchAgents/me.futurega.autopull.plist`
Check: `tail ~/Library/Logs/futuregame-autopull.log`

## Ship to TestFlight (one command)

```bash
./scripts/ios-testflight.sh
```

Pulls `master`, builds the web app, syncs it into the Capacitor project, bumps
the build number past whatever App Store Connect already has, archives, and
uploads. Roughly five minutes, most of it in `xcodebuild archive`.

The app **bundles** the web build (`capacitor.config.json` → `webDir: public-vite`),
so shipping a frontend change to the app means rebuilding and re-uploading —
a Render deploy alone does not reach installed apps.

Useful flags:

| flag | effect |
|---|---|
| `--dry-run` | everything up to the archive, then stop — good for checking the sync |
| `--no-pull` | build the working tree as-is instead of pulling |
| `--commit` | commit the build-number bump for you |
| `--build N` | force a specific build number |

**What it will not do:** touch Render, touch the database, or push to `master`.
That is deliberate. The old `deploy.sh --ios` did all three (it started a local
server to sync the production database and ran `git push origin master`, which
auto-deploys futurega.me), and it has since been deleted. Shipping the app should
not require deploying the web app, and the Mac is not supposed to touch the
database at all.

The only file the script changes is `project.pbxproj` (the build number). Commit
it so the repo matches TestFlight.

### One-time setup

1. **App Store Connect API key.** appstoreconnect.apple.com → Users and Access →
   Integrations → App Store Connect API → generate a key with the **App Manager**
   role. Save the `.p8` as
   `~/.appstoreconnect/private_keys/AuthKey_<KEYID>.p8`.
   Apple lets you download it **once**. It is a credential — never commit it.
   If your key ID differs from the default, export `ASC_KEY_ID` / `ASC_ISSUER_ID`.
2. **Share the Xcode scheme.** Xcode → Product → Scheme → Manage Schemes → tick
   **Shared** for `futurega.me`, then commit `ios/App/App.xcodeproj/xcshareddata/`.
   Schemes otherwise live in gitignored `xcuserdata`, so `xcodebuild -scheme`
   works only on a machine where Xcode has already generated one. The script
   warns rather than failing if it is missing.
3. **Xcode command line tools** selected:
   `sudo xcode-select -s /Applications/Xcode.app`
4. **An App Store provisioning profile** for `app.futurega.me.beta` must be present
   in `~/Library/Developer/Xcode/UserData/Provisioning Profiles/`. A fresh machine
   has none, and the App-Manager-role ASC key cannot mint one — the archive
   succeeds and the *export* fails with `No profiles for 'app.futurega.me.beta'
   were found`. See `docs/mac-migration.md` item 6.
5. **Git identity**, before this machine commits anything:
   ```bash
   git config --global user.name "Ethan Bennett"
   git config --global user.email "ethanibennett@gmail.com"
   ```
   The script commits the build-number bump with `--commit`, and the runner does
   it unattended. Without this, git synthesises an address from the hostname
   (e.g. `ethanibennett@mac.lan`) and every automated build commit lands
   unattributed to your GitHub account.

Signing is automatic against team `27TK6846H8`; bundle ID `app.futurega.me.beta`.

### Automatic builds (self-hosted runner)

`.github/workflows/ios-testflight.yml` runs the script above on this Mac whenever
a push to `master` touches something the app bundles (`vite-app/**`, `ios/**`,
`capacitor.config.json`, `build.js`). Merge a frontend change on the Windows box
and the Mac starts archiving within seconds — no polling, nobody remembering.

It can also be fired manually from the Actions tab, or programmatically from
anywhere:

```bash
gh api repos/ethanibennett/futuregame-scheduler/dispatches -f event_type=ios-testflight
```

Rapid merges collapse into a single build (`concurrency.cancel-in-progress`)
rather than queueing an archive per commit.

**This does not ship tournament data.** The installed app fetches events live
from `https://futurega.me/api` (`API_URL` in `vite-app/src/utils/api.js` points
there on native) and refetches on the SSE `schedule-refetch` broadcast, so feed
updates reach phones in seconds with no build at all. Only bundled web assets and
the native project need a rebuild — hence the path filter.

#### One-time: install the runner

GitHub hosts no macOS runner that can sign with your key, so the runner lives
here:

1. Repo → **Settings → Actions → Runners → New self-hosted runner → macOS**.
2. Run the `./config.sh` command it gives you (it embeds a registration token).
   Accept the default labels — the workflow targets `[self-hosted, macOS]`.

   ⚠️ **Run `config.sh` from a shell where the full toolchain is already on
   `PATH`.** The runner freezes `PATH` into `~/actions-runner/.path` at
   registration time and uses that forever. Register from a shell that hasn't
   sourced nvm and the runner cannot find `node`, so every build fails with no
   obvious cause. Verify:
   ```bash
   env -i PATH="$(cat ~/actions-runner/.path)" sh -c 'command -v node xcodebuild git gh'
   ```
   Re-register if anything is missing — editing `.path` by hand is not supported.

3. Start it. **Do not use `svc.sh` if the job needs to codesign** — see below.

> ### ⚠️ `svc.sh` runners cannot codesign against the login keychain
>
> A runner installed with `./svc.sh install` fails at `xcodebuild archive` with:
> ```
> .../Cordova.framework: errSecInternalComponent
> ** ARCHIVE FAILED **
> ```
> This is a launchd-session limitation, **not** a permissions problem, and it is
> immune to every fix that looks like the answer: `security
> set-key-partition-list`, `SessionCreate`/`ProcessType: Interactive` in the
> plist, and an unlocked no-timeout keychain change nothing. The failure
> signature never varies, which is what makes it so slow to diagnose.
>
> **One-step diagnostic:** the same identity signs fine from an interactive
> shell. If a manual `./scripts/ios-testflight.sh` archives and the runner
> doesn't, it is this — stop investigating certificates and profiles.
>
> **Interim workaround:** run the agent from a session-inheriting process —
> `./svc.sh stop && ./svc.sh uninstall`, then `cd ~/actions-runner && ./run.sh`.
> This works, but dies with its session and does not survive a reboot. Useful for
> diagnosis; not the answer.
>
> (`svc.sh uninstall` removes only the launchd service. It does **not**
> deregister the runner — that is `./config.sh remove` — so registration and
> credentials survive.)
>
> **The actual fix is the dedicated build keychain below.** It works under
> `svc.sh` and survives reboots.

#### Dedicated build keychain (what this machine runs)

`login.keychain` is unreachable from a launchd service, so the runner uses its
own keychain, unlocked inside the job:

```bash
security create-keychain ~/Library/Keychains/build.keychain-db   # omit -p: prompts, stays out of shell history
security import <distribution>.p12 -k ~/Library/Keychains/build.keychain-db -T /usr/bin/codesign -T /usr/bin/xcodebuild
security import <development>.p12  -k ~/Library/Keychains/build.keychain-db -T /usr/bin/codesign -T /usr/bin/xcodebuild
security set-key-partition-list -S apple-tool:,apple:,codesign: ~/Library/Keychains/build.keychain-db
```

> ⚠️ **Both identities are required.** `xcodebuild archive` signs with the **Apple
> Development** identity; `exportArchive` then re-signs with **Apple
> Distribution** per `ios/ExportOptions.plist`. A build keychain holding only the
> distribution identity fails at *archive*, before export is ever reached.

WWDR G3 must be imported into this keychain too — once the job narrows the search
list to build-only, it can no longer borrow the intermediate from
`login.keychain`, and the distribution identity goes `CSSMERR_TP_NOT_TRUSTED`.

Verify under the job's real conditions, not just the default search list:

```bash
security list-keychains -d user -s ~/Library/Keychains/build.keychain-db
security find-identity -v -p codesigning        # expect BOTH identities valid
security list-keychains -d user -s ~/Library/Keychains/login.keychain-db   # restore
```

The workflow unlocks it, runs the build, and restores the search list with
`if: always()`. The password lives only in the `BUILD_KEYCHAIN_PASSWORD` repo
secret.

> `security list-keychains -d user -s` changes the search list for the **user**,
> not just the job. The `always()` restore covers normal and cancelled runs, but
> a hard kill mid-job leaves the interactive session with a build-only search
> list — which later looks like Xcode.app mysteriously failing to sign. Fix by
> re-running the restore command above.

**Accepted limitation:** the runner is a LaunchAgent, so it starts at GUI login.
This is deliberate, not an oversight — with FileVault on, the disk must be
unlocked at boot before *any* agent or daemon runs, so a LaunchDaemon would not
make reboots unattended either. Verified state is "no Terminal, no interactive
session", not "no login". Automatic login is the only lever that changes this,
and it is not worth disabling FileVault on a machine holding signing keys.

The runner executes as your user, so it picks up the App Store Connect key at
`~/.appstoreconnect/private_keys/` and the Xcode toolchain already configured
here. **The key is deliberately not a GitHub secret** — it never leaves this Mac.

To pause automatic builds, stop the runner; the script keeps working by hand.

### Keep the build node always-on (the reliability model)

A self-hosted runner is only useful while the Mac is **awake and online** — a
laptop asleep in a bag shows `offline` in Settings → Actions → Runners, and every
build queued against it hangs until it times out. Confirmed on 2026-09-18: the
sole runner `mac-build-node` was `offline` and overnight builds failed after
hours of waiting. So one Mac is designated the build box and kept from ever
sleeping:

```bash
sudo pmset -a sleep 0            # never system-sleep on power
sudo pmset -a disablesleep 1     # LAPTOP: stay awake lid-closed (clamshell) on power — omit on a Mac mini
sudo pmset -a displaysleep 10    # the SCREEN may still sleep; the system stays up
sudo pmset -a autorestart 1      # come back after a power blip
sudo pmset -a womp 1             # wake for network (optional)
sudo systemsetup -setrestartpowerfailure on   # also: System Settings → Energy → start up after power failure
pmset -g | grep -E 'sleep|disablesleep'        # verify: sleep 0, disablesleep 1
```

Keep it plugged into power (`disablesleep` only holds on AC) and on a stable
network. As a belt-and-suspenders against anything re-enabling sleep, launch the
agent wrapped in `caffeinate`:

```bash
caffeinate -dimsu ~/actions-runner/run.sh
```

Unattended reboots still need the FileVault unlock discussed under "Accepted
limitation" above — auto-login, or a person to unlock the disk once at boot.
After applying, the runner should read `online` in GitHub within a minute.

**When it reads `offline` after a long sleep** (2026-12-01): the runner does not
always come back by itself. GitHub expires a session that has been silent long
enough, and the listener then exits for good ("Runner session is invalid ... The
runner registration has been deleted", then "stop the service, no retry needed"
in `~/Library/Logs/actions.runner.*/stdout.log`), even though the registration
(its id in `.runner` and in Settings → Runners) is still there. `./svc.sh status`
then shows `- 0` (no pid, exit 0), and launchd never restarts it. Start it again;
it opens a new session:

```bash
launchctl kickstart -k gui/$(id -u)/actions.runner.ethanibennett-futuregame-scheduler.mac-build-node
```

Re-register only if the id is gone from GitHub. The same day, `.path` had been
rewritten to `/usr/bin:/bin:/usr/sbin:/sbin`, and the next job failed in a second
("npm: command not found"). Run the verify line under "install the runner" after
any restart. If it fails, rewrite `.path` from a shell that has nvm loaded, then
kickstart again:

```bash
zsh -ic 'cd ~/actions-runner && ./env.sh'
```

The Windows box can do all of this over Tailscale
(`ssh ethanibennett@100.108.175.125`), with no one at the Mac.

The traveling laptop is a poor build box precisely because none of this holds in
a backpack; make the machine that stays put the runner, and if that machine is
not the one currently registered, install the runner there first (the sections
above) before applying these settings.

### Second Mac — a backup runner (failover, optional)

The workflow targets runners by LABEL (`runs-on: [self-hosted, macOS]`), not by
name, so a second Mac registered with the same labels is picked up automatically
— **no workflow change**. When the primary is asleep (its runner offline), a
queued build is handed to whichever labelled runner is awake. The `concurrency`
group still serialises builds, so the two Macs never build the same commit at
once, and the build number comes from App Store Connect (not from either
machine), so there is no number to collide over.

Register the second Mac exactly like the first — the sections above are the
runbook; the only differences are noted here:

1. **Xcode + license.** Install Xcode, open it once to let it install
   components, and `sudo xcodebuild -license accept`. An un-accepted license is
   the failure that took down builds on 2026-09-17 (exit 69, even `git`), so do
   this before anything else.
2. **Toolchain on PATH before `config.sh`** — same freeze-into-`.path` gotcha as
   above; verify with the `env -i PATH=...` check. Give this runner a distinct
   name at `config.sh` time so the two are tellable apart in
   Settings → Actions → Runners; keep the default `[self-hosted, macOS]` labels.
3. **Signing material must be copied over — none of it is in the repo.** Rebuild
   the dedicated **build keychain** here (distribution + development `.p12`, plus
   the **WWDR G3** cert; `set-key-partition-list`), and drop the App Store
   Connect key at `~/.appstoreconnect/private_keys/AuthKey_<KEYID>.p8`. Move the
   `.p12` and `.p8` between machines over AirDrop/USB, **never** through the repo
   or any chat — they sign releases. A provisioning profile for
   `app.futurega.me.beta` must resolve here too (automatic signing is simplest).
4. **Keep it awake — this is the whole point.** A backup that also sleeps solves
   nothing. Disable sleep on the machine that is meant to catch the builds the
   other one drops:
   ```bash
   sudo pmset -a sleep 0 displaysleep 10 disablesleep 1   # laptop on power; drop disablesleep on a Mac mini
   ```
   or run the agent wrapped in `caffeinate -dimsu`. Pair with the primary's
   own keep-awake so at least one is always reachable.
5. **Verify failover.** Stop the primary's runner (or let it sleep), then
   `gh workflow run ios-testflight.yml --ref master` and confirm the run is
   picked up by the backup in Settings → Actions → Runners (its name shows on
   the job). A green build from the backup proves the keychain and ASC key are
   right — a signing/keychain gap surfaces exactly as it does on the primary.

Both runners online is fine: GitHub gives each queued build to whichever is idle
first, and the concurrency group keeps it to one build at a time.

### Running it by hand instead

```bash
npm install && node build.js   # vite build → public-vite/
npx cap sync ios               # copy web build + plugins into ios/App
npx cap open ios               # then Product → Archive → Distribute App
```

Android, when needed: `npx cap sync android && npx cap open android`.

## Screensaver

`screensaver/` builds the macOS `.saver` in Xcode — Mac-only, unchanged by the
Windows move. Open its project, Archive, install the produced `.saver`.

## What NOT to do on this Mac

- Don't run `solver/multiway/grind3*.sh` — the WSL2 grind on the Windows box owns
  `solver/strategies/razz3-cap3.json` + checkpoint. A second writer corrupts it.
- Don't run the scheduler server here as a service — Render is prod; the Windows
  box runs the 24/7 local instance (with the MTT feed).
