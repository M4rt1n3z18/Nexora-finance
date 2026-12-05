# Nexora — Codebase Reference

Personal finance dashboard built with Electron. Each profile's data is encrypted in the renderer and synced as one file via Google Drive. Distributes updates via GitHub Releases.

**Nexora was called Marduk until 2.0** — same app, same repository (renamed from `Marduk-finance`; GitHub id `1253690538`). Names that still say `marduk` are the 1.x files 2.0 reads once to upgrade (see Upgrade from Marduk).

**Repo:** `M4rt1n3z18/Nexora-finance` (public)  
**Current version:** see `package.json` → `"version"`

---

## File Map

| File | Role |
|------|------|
| `main.js` | Electron main process — IPC handlers, Yahoo Finance fetching, payslip parser, bank-statement reader, auto-updater |
| `google-drive.js` | Sign in with Google (installed-app OAuth: system browser, loopback, PKCE) and the profile files in the person's own Drive (`drive.appdata`), mirrored on this computer, checked before every save. Plain Node, tested against `test/google-stand-in.js` |
| `test/` | `google-stand-in.js` (Google's sign-in + Drive on 127.0.0.1) and `google-drive.test.js` (`npm run test:google`). Not packaged |
| `updater-mac.js` | macOS update helpers (plain Node, testable without Electron): release lookup by repo id, redirect-following JSON fetch, install of whatever app a DMG holds |
| `carry-over.js` | First start of 2.0: copies the Marduk local folder (`<appData>/marduk`) into Nexora's (`<appData>/nexora`), renaming its own files; never moves or deletes |
| `preload.js` | contextBridge — exposes `window.electronAPI` to renderer; `contextIsolation:true`, `nodeIntegration:false` |
| `index.html` | Single-page app — all HTML, the original CSS, Chart.js 4.4.1, PDF.js 3.11.174 (CDN); loads `css/nexora.css` and `js/nexora/*` |
| `css/nexora.css` | The 2.0 look, layered over the original stylesheet (loaded after it, so it wins) |
| `js/nexora/shell.js` | The 2.0 interface layer: profiles + encryption + start screens, My profile, setup, dashboard customiser, Salary/Budget/Net Worth/FIRE/Risk redesigns, holding side panel, loans with interest, language engine, seasons hooks, Year Wrap data — on top of the app's own render code, which it wraps rather than replaces |
| `js/nexora/views.js` | Redesigned Goals, Portfolio → Transactions / Dividends / Cash, the allocation strip on the Portfolio overview and the Expenses → Allocations history — drawn after the app's own renderers, which still run (see The shell) |
| `js/nexora/i18n.js` | Portuguese (PT-PT, "tu") and Chinese text, matched against the app's English as it renders |
| `js/nexora/holidays.js` | Countries, national public holidays (Easter-based, lunar table to 2032, UK/US substitute days), the seasonal calendar |
| `js/nexora/seasons.js` | Seasonal decorations and particle effects, the Year Wrap story |
| `js/app.js` | Tab routing, theme, auto-lock timer, `lockApp`/`unlockApp` (the shell wraps them), updater UI |
| `js/render.js` | All rendering — overview charts, portfolio table, cash table, expenses list + pagination, budget, net worth |
| `js/actions.js` | State mutations — add/edit/delete assets, transactions, expenses, budget entries, goals, recurring expenses |
| `js/salary.js` | Payslip modal (DataSnipper-style) — PDF rendering, click-to-fill, zoom controls, salary state + charts |
| `js/bankimport.js` | Bank statement import — local spreadsheet parsing, column mapping, merchant learning, duplicate detection, undoable batches |
| `js/holdimport.js` | Holdings CSV import (Yahoo Finance format) — local parsing, ECB historical FX, duplicate flags, one-step undo; also the Add Holding panel toggle |
| `js/splits.js` | Stock-split detection and confirm-first adjustment of lots and holdings |
| `js/risk.js` | Portfolio → Risk: volatility, drawdown, beta, risk by holding, concentration, currency exposure |
| `js/portfolios.js` | Portfolio CSV export, expenses CSV export, portfolio create/rename/delete (was `xtb.js`) |

---

## Architecture

```
index.html
  └── loads js/nexora/{i18n,holidays,seasons,shell,views}.js, then js/state.js, utils, charts, render, actions, salary, app, …

Renderer ──window.electronAPI──► preload.js ──ipcRenderer──► main.js
  shell.js encrypts/decrypts                                   ├── Google Drive/Nexora/profiles.json   (names, avatars, settings — no finances)
  (Web Crypto, AES-256-GCM)                                    ├── Google Drive/Nexora/<id>.nexora     (one encrypted file per profile)
                                                               ├── userData/backups/                   (daily encrypted copies, 10 per profile)
                                                               └── Yahoo Finance, ECB APIs
```

### Data flow
- **State** is a single JS object in memory (renderer side). `load()` in `state.js` takes it from `window.NexoraVault.json()` — the decrypted file of the profile that was just unlocked.
- **Persistence**: `save()` in `state.js` → `NexoraVault.save(json)` → the shell encrypts with the profile's data key → `electronAPI.profileWrite(id, file)` → `main.js` writes atomically (temp file + rename). `profile-write` refuses anything that isn't `format: 'nexora-encrypted'`, so nothing readable can reach Drive.
- **Where the files are**: signed in with Google → the person's own Drive, Nexora's private area (`google-drive.js`, see Sign in with Google). Otherwise the Drive desktop folder: `findGoogleDriveFolder()` in `main.js` uses `os.homedir()`; files live in its `Nexora/` subfolder (in `userData/Nexora` when there's no Drive). `main.js` routes `profiles-*`/`profile-*` by `usingGoogle()`; the renderer doesn't know which.
- **Never written over**: a save whose file changed since this computer last read or wrote it (another device) is refused with `{ conflict, raw }`, in both modes (local folder: `_seen` hashes in `main.js`; Drive: md5 in `google-drive.js`). The shell's `settle()` then compares what each side changed, ignoring automatic fields (`AUTO_FIELDS`: prices and their metadata, `portHistory`, `nwHistory`, `dividendLog`, `aiSummaries`, `activePortfolioId`): only automatic changes on the other side → this save goes ahead on top of theirs; only automatic here → theirs is used; real changes on both → theirs is used, this one goes to the local backups (`profile-keep`, `-kept-HHMMSS`) with a message. **Combining real changes from both sides isn't built yet.** `checkRemote()` asks `profile-check` every 45 s and on focus (never while someone is typing) and loads a newer copy; unlocking after a lock loads one too (it used to carry on with the old data and save over the newer file).
- **No password is stored anywhere.** See Profiles & encryption.

---

## Key Patterns

### Adding a new IPC channel
1. Add handler in `main.js`: `ipcMain.handle('my-channel', async (event, arg) => { ... })`
2. Expose in `preload.js`: `myMethod: (arg) => ipcRenderer.invoke('my-channel', arg)`
3. Call from renderer: `electronAPI.myMethod(arg)`

### Chart.js in dark/light mode
CSS variables do **not** resolve in canvas context. Always use helper functions:
```js
const textColor = () => document.body.dataset.theme === 'dark' ? '#c9c9c9' : '#555';
const gridColor = () => document.body.dataset.theme === 'dark' ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)';
```

### `let` vs inline onclick
`let` declarations are block-scoped — **not accessible from HTML string `onclick` attributes**. Always wire events via `addEventListener` when using `let` variables. (This was the root cause of the expenses pagination bug.)

### DOM event listeners in rendered HTML
When re-rendering a list (e.g. `renderExpenses()`), wire buttons via `addEventListener` after setting `innerHTML`, not via inline `onclick=""`.

---

## Security

- **Profiles & encryption** — see the section below. Wrong passwords: 5 tries, then pauses that double (30 s → 15 min), kept per profile in `localStorage['nexora_lock_<id>']`.
- **Auto-lock**: inactivity → `lockApp()` (configurable, `localStorage['nexora_autolock_min']`). The shell's wrapper drops the data key from memory and shows the profile's lock screen.
- **One copy at a time**: `app.requestSingleInstanceLock()` — 1.x had none, so a second window could save over the first's changes.

---

## Profiles & encryption (2.0, `js/nexora/shell.js` + `main.js`)

Each profile's data file is encrypted with its own random **data key** (AES-256-GCM). That key is stored twice, *wrapped*: once by the password and once by the **recovery key** (24 characters, 120 bits, `XXXX-…`), each through PBKDF2-SHA256 at 600 000 rounds. Either one opens the file; a wrong one simply fails to unwrap, so there is no password hash to attack. Changing the password or making a new recovery key only re-wraps the data key (`rekey()`); the data itself isn't touched. Backups of a profile use the same data key, so they open in the unlocked session.

- **File**: `Nexora/<id>.nexora` = `{format:'nexora-encrypted', version:1, kdf, keys:{password, recovery}, iv, data}`.
- **Profile list**: `Nexora/profiles.json` = `{format:'nexora-profiles', profiles:[{id, name, email, color, avatar, prefs, createdAt, lastLogin, rkCreatedAt}]}` — readable on purpose, so the log-in screen can show it; never finances. Read once at start-up (`loadAccounts`), written back on each change. **If it exists but can't be parsed (Drive mid-sync), the shell shows "can't be read right now" and writes nothing** — a half-synced file must never be replaced by a list missing profiles.
- **One save queue** (`enqueue`): saves, password changes and new recovery keys run in order, so a re-keyed file can't be overwritten by a save holding the old keys.
- **New profile**: the encrypted file is written first, the list entry after — the list never points at a missing file. A new profile starts from the app's empty state (`FRESH_STATE`, captured before any profile loads).
- **Which profile is signed in** is per computer: `localStorage['nexora_current']`.
- **Deleting a profile** moves its file to the local backups (`nexora-<id>-removed-<day>.nexora`).
- **IPC**: `profiles-read/-write`, `profile-read/-write/-remove/-check/-keep`, `list-backups(id)`, `read-backup(name)`; Google: `google-status`, `google-sign-in(lang)`, `google-cancel`, `google-sign-out(force)`, `local-profiles`, `google-move(ids)`. `window.NexoraVault` = `{json, save, listBackups, readBackup}` is what `state.js` and the Backups window use.

## Sign in with Google (preview, not released)

The welcome screen leads with **Sign in with Google** (Google's own button style and mark, as its guidelines ask); "Use Nexora without Google, on this computer only" keeps the old way. After sign-in: the account's profiles in Drive → log in; profiles on this computer → **move** them (`google-move`: each encrypted file goes up byte for byte, Drive's md5 must match, then it's listed there; the local copy stays, marked `movedTo`, hidden by this version, still visible to older ones; a profile already in the account keeps Drive's copy and this computer's goes to the backups); nothing → profile creation with the Google **name and email filled in, editable**. The Nexora password still encrypts everything: Google holds data it can't read.

- **Google side** (free, documented 2026-12-05): an OAuth client of type *Desktop app*, audience *External*, status **In production** (Testing makes sign-ins expire after 7 days), scopes `openid email profile drive.appdata`, all non-sensitive, so no verification; without the free brand verification Google may not show the Nexora name and logo. Drive API Standard tier: no charges, no billing account. An OAuth client unused for 6 months may be deleted (30-day warning email). The client goes in **`google-client.json`** next to `main.js`: `{ "clientId", "clientSecret" }` or the file exactly as the console downloads it (`{ "installed": { "client_id", "client_secret", … } }`); gitignored (as is `client_secret_*.json`), packaged by `build.files`. The console shows the secret only once, at creation; without it `google-status.available` is false and Nexora behaves as before.
- **Sign-in** opens the system browser (Google refuses embedded ones) to `accounts.google.com` with PKCE + `state`; the answer comes to `http://127.0.0.1:<random port>`; the page there says "you can close this tab" in the app's language. Unticking the Drive box on Google's page → refused and revoked (`no_drive_scope`).
- **Tokens**: **not** in the operating system's keychain. Nexora isn't signed by Apple, so a Mac would ask for its password after every update to let it read a Keychain item; the user chose to avoid that (2026-12-06). `main.js` keeps the refresh token in memory only (`tokenStore` is a no-op). After an unlock, `googleAfterUnlock()` (shell) encrypts it with the profile's data key and saves it as `userData/google/<sub>/token-<profileId>.json` (`google-token-write`, accepts only `{ v:1, iv, data }`); on the next unlock it's decrypted and handed back (`google-token-use`, checked with Google: revoked → dropped, and Nexora asks to sign in again; meanwhile reads come from this computer's copy and saves wait). Before an unlock, Nexora works from this computer's copy and reaches Drive right after. Each profile keeps its own; a second profile on the same account signs in once. Deleting a profile or signing out of Google removes them. `account.json` holds only sub, email and name.
- **Files**: `profiles.json` and `<id>.nexora` in `appDataFolder` (invisible in Drive, only Nexora can see it), mirrored in `userData/google/<sub>/` with `sync.json` (Drive id + md5 per file, the last agreed profile list, saves waiting). Offline: reads come from the mirror, saves wait (`pending`) and go up later with the same check; a pending save that meets a newer copy goes to the backups (`onKept`). The profile list is **merged** (`mergeLists`, three-way by id), so a profile made on another device never drops off. A new device offline with no mirror says Drive can't be reached instead of offering to create a profile.
- **Sign out of Google** (My profile → Data & privacy): refused while saves wait; revokes the token and deletes this computer's mirror; Drive keeps the data.
- **Tests**: `npm run test:google` (14, two devices against the stand-in: PKCE, wrong `state` ignored, conflicts, offline + flush, list merge, cancel/deny/no Drive/timeout, revoked sign-in, the sign-in handed out and back after a restart, sign-out). The app itself was run against the stand-in through `NEXORA_GOOGLE_TEST={"base","clientId","clientSecret"}` (accepted only for 127.0.0.1): sign-in, prefill, files only in appDataFolder and unreadable, saves, a change from another device, automatic vs real clashes, kept only when real, offline + back, sign-out; the sign-in kept with the profile across a restart and asked again once revoked; the local folder's check and moving a profile. **With real Google (2026-12-05, the user's account, a throwaway profile, deleted after):** sign-in with no warning screen, name and email filled in, the profile read back from Drive identical and unreadable, delete and sign-out. Google's page leaves the Drive box **unticked**, so the sign-in screen says to tick it.
- **The preview** (`stub.js`) simulates it: a "choose an account" card stands in for Google's page (it says so), localStorage under `pvs_g_<sub>_` stands in for Drive, two tabs are two devices.

## Website (`site/`, GitHub Pages)

`https://m4rt1n3z18.github.io/Nexora-finance/`: a home page and the privacy policy (`privacy.html`), which Google requires before an OAuth app can be published. Served by GitHub Pages from the **`gh-pages` branch**, which holds only the contents of `site/` (the app's code and `main` aren't involved). Both pages carry `noindex, nofollow`: reachable by link, not listed by search engines (the user's choice). The privacy policy must stay true to the app: update it (and its date) when Nexora starts sending anything new anywhere. To publish a change: `git subtree split --prefix site -b gh-pages-new && git push origin gh-pages-new:gh-pages --force && git branch -D gh-pages-new` (the branch is only ever that folder).

## Upgrade from Marduk (2.0)

1.x kept `marduk-data.json` **unencrypted** in the Drive folder and a SHA-256 hash of the password in `userData/marduk-pw.bin`. On the first start of 2.0:

1. `carry-over.js` copies `<appData>/marduk` → `<appData>/nexora` (marker `.carried-over-from-marduk`; caches/locks skipped; `marduk-ai-key.bin`, `-tickers`, `-symbols`, `-fx` take `nexora-` names; existing files never overwritten). The shell copies `marduk_*` localStorage keys to `nexora_*`.
2. No profiles + `legacy-status.data` → the **upgrade screen**: the Marduk password is checked against the hash (`legacyPasswordOk`: hex SHA-256, or base64 from the oldest versions; lockouts as for log-in). Without a stored hash, the user chooses a new password instead.
3. Name/email → `createProfile` with the legacy JSON; preferences come from the data (`prefsFromLegacy`: `paycheckDay` → payday rule, income type). **A preference never set leaves the data alone** (`applyPrefs`) — otherwise an upgraded profile's budget months would silently become calendar months.
4. The new file is read back and decrypted like a log-in; **only an exact match** calls `legacy-retire`, which copies `marduk-data.json` to `backups/marduk-data-before-nexora-<day>.json`, removes it from Drive and moves `marduk-pw.bin` to the backups. A mismatch removes the new profile and leaves Marduk's files untouched.
5. Recovery key screen → into the app; the changelog shows the 2.0 entry.

Tested on a copy of real data (126 expenses, 15 holdings, 60 transactions…): counts identical, backup byte-identical, the encrypted file free of readable data, restart / password change / new recovery key / reset with the key / restoring both kinds of backup all working.

**Windows**: `nsis.guid` is Marduk's GUID (`f1d542f1-…`, derived from the old appId), so the Nexora installer upgrades the Marduk install in place instead of installing beside it. Not tested on Windows yet.

## The shell (`js/nexora/shell.js`)

It started as the 2.0 design preview (a browser page that ran the real `index.html` with demo data) and was moved into the app. It **wraps** the app's functions at load (`renderNetWorth`, `renderBudget`, `renderOverview`, `renderSalary`, `renderFire`, `buildRiskView`, `computeRisk`, `showTab`, `lockApp`, `openCompanyModal`, `secondToLastBusinessDay`, …) and adds UI through a MutationObserver (`decorate()`: tiled icons, drawn icons instead of text glyphs, Marduk's hard-coded gold re-coloured at load by `degoldStyles`/`degoldInline`). New code should keep that split: the app's own files compute, the shell presents. CSS classes and ids are `nx-`.

**Negative numbers in brackets** (the user's rule, 2026-10-27): €(3,29), (0.61%), never €-3,29 or −€3,29; positives keep their + sign and no brackets ("+0.42%"). `eur()`, `eurPort()` and `pct()` format that way, and `nxNeg()` (shell.js) applies it to every text node in the language pass and to chart value-axis ticks and tooltip labels, so ad-hoc formatters follow without changes. A value that rounds to zero is plain zero.

**Windows** share one look (`.nx-win-title`, blurred backdrop): What's new, Import holdings, Backups, AI features, Import payslip. Confirmations (`dialog.js`) show only the message unless a caller passes a title; a message starting with Delete/Remove gets a red button with that verb. The company window ("Open as a window instead") and Holdings → Dividends were removed: the side panel and the Dividends view cover them. AI settings live in My profile → AI features (`openAiSettings()` opens it), with what the key does and what it sees.

**Add a purchase** (`#add-holding-panel`, ids unchanged so `addHolding()` didn't change): ticker, shares, price with its currency beside it, date; the line under it (`nxAhInfo`, views.js) names the company, says what you already hold, and converts at the ECB rate of the date before anything is saved. **Expenses → Logs** is one card (`#nx-elog`): filters inside, grouped by day with day totals, click an expense to edit it (`editExpense()` in actions.js re-applies a linked loan's keyword payment). The recurring card (`.nx-recur`, not `.nx-rec`, which the Budget income card uses) has Add and Skip per expense.

**No em dashes (—) in anything the user reads** (the user's rule, 2026-10-26: "it's a dash that adds nothing"). Write a comma, colon, full stop or brackets instead; an empty cell is an en dash (–); a heading joins with a middle dot (·). Translations follow the same rule (Chinese uses ，：。). The bank import's four special choices keep `— Ignore —`-style *values* because learned merchant rules store them, but show as plain labels via `impLabel()`. Code comments are untouched.

- **Chart.js** is wrapped (`window.Chart`): colours mapped to the theme, gradients, rounded bars, donut centre labels, translated labels.
- **Payday rule**: "business day no. N from the end" (`bizDay`; 1 = last). The app's `secondToLastBusinessDay` is replaced at load by `nthLastBusinessDay(year, month, N, country)`, which skips the profile country's public holidays (`holidays.js`).
- **Loans** (`installLoanLogic`): payments split into interest and principal; payoff date from the annuity formula.
- **`views.js`** uses the same pattern, with helpers the shell shares as `window.NX_UI` (`icon`, `tile`, `flagIc`, `escH`, …). Each view hides the old markup once and draws its own root (`#nx-goals`, `#nx-tx`, `#nx-div`, `#nx-cash`, `#nx-alloc-strip`) after the app's renderer runs (`renderGoals`, `renderTransactions`, `renderReceivedDividends`, `renderCashTable`, `renderAllocationStats`, `renderAllocations`). Writes go through the app's own functions where they exist (`delTransaction`, `saveCashEntry`, `removeCashEntry`, `delAllocation`). Dividends "expected" = each payment of the last 12 months repeated a year later on today's shares; Yahoo's `nextPayDate` wins when it has one.
- **Dates on screen** go through `fmtDay(iso, year = true)` (`utils.js`): "26 Oct 2026" / "26 Oct", the shape `i18n.js` translates. Never print a stored `YYYY-MM-DD` as is.

## Languages (`js/nexora/i18n.js`)

English (US), Português (PT-PT, "tu") and 中文. The start screens use the shell's `STR`; everything else is translated **by matching the app's English text as it renders** (MutationObserver on the document; originals kept in a WeakMap; `[data-no-tr]` and user data excluded). Patterns cover dates, durations and sentences built from numbers. A new English string in the app needs an entry in `i18n.js` to be translated. Moving strings into keys is the eventual design.

## Seasons, holidays and the Year Wrap

`holidays.js`: 10 countries (PT, ES, FR, DE, IT, GB, CH, US, BR, CN), national public holidays, and `seasonFor(date, country)` — New Year, Christmas, Halloween, Carnival, Santos Populares, Festa Junina, Thanksgiving, 4th of July, Bastille Day, Bonfire Night, Spring Festival, Mid-Autumn. Country defaults from the computer's time zone; set in My profile → Preferences, as is the Seasonal themes switch.

`seasons.js`: decorations stay at the edges (header strip, logo mark, card corners, start-screen scene); movement only on the start screens and ~10 s on the day's first open; nothing moves with reduced motion. The **Year Wrap** (`wrapData` in the shell, `openWrap` here) is offered only in December (year so far) and January (the year just ended).

## Auto-Updater

Two different strategies — **macOS cannot use electron-updater** (gets stuck at 0% on unsigned apps):

| Platform | Strategy |
|----------|----------|
| **macOS** | Custom `checkForUpdatesMac()` in `main.js` — GitHub API → download DMG with progress → `hdiutil attach` → `cp -Rf` → `xattr -cr` → detached `open -a` relaunch |
| **Windows / Linux** | `electron-updater` with `autoDownload: true` |

**macOS quarantine self-heal**: runs `xattr -cr <app bundle>` on every launch so the "damaged" error never appears.

**Rename-proof updater (1.0.48, the bridge to Nexora)** — `updater-mac.js`. The app and its repo were renamed (Marduk → Nexora) in 2.0, and the 1.0.46 updater could survive neither: it looked releases up by repo *name* with a raw `https.get` that ignored redirects (a renamed repo answers 301 + JSON, so the check found no `tag_name` and stayed silent forever), and it installed only a DMG containing `MARDUK.app`. Now releases come from `api.github.com/repositories/<GITHUB_REPO_ID>/releases/latest` — the numeric id never changes — with the name as a redirect-following fallback, and `installApp()` copies whatever `.app` the DMG holds next to the running bundle; if the name changed, the old bundle is moved to the Trash (never deleted outright; if the move fails it just stays) and the relaunch opens the new bundle. **Never rename the GitHub repo while installs older than 1.0.48 are still in use** — they can't follow it.

**macOS updater guards** — `checkForUpdatesMac()` shares one in-flight run (the 4-hourly timer and Settings → Check for updates could download the same DMG into the same file at once); a DMG already downloaded this session is reused instead of fetched again every 4h; old `MARDUK-*.dmg`/`Nexora-*.dmg` files are deleted from the temp folder at launch; `hdiutil`/`cp` failures send `update-error` and keep the app running (they used to exit anyway and reopen the old version, which offered the same update again).

**macOS restart after update** — `app.relaunch()` **cannot** be used here. It re-spawns `process.execPath`, which points inside the bundle `cp -Rf` has just overwritten, so the app quit and never came back. Instead a detached `/bin/sh -c 'sleep 2; open -a <the new bundle>'` is spawned with `.unref()` before `app.exit(0)` — it outlives the process and goes through LaunchServices, which also refreshes the bundle record.

## Changelog (`js/changelog.js`)

`CHANGELOG` is an array of `{v, title, items[]}`, newest first, written in end-user language: **only what is new**, never a recap of the old behaviour (no function names, no "refactored"). **`v` on the top entry must match `package.json`** — bump both together.

`maybeShowChangelog()` runs after unlock: compares `app.getVersion()` with `localStorage['nexora_last_seen_version']` (carried over from `marduk_last_seen_version`, so an upgrade from 1.0.48 shows the 2.0 entry) and shows `#changelog-modal` once per version. `changelogSince()` compares versions **numerically** via `_vcmp` — index arithmetic in the list got this wrong for anyone updating from a version not listed, and a string sort puts `1.0.9` after `1.0.20`. No stored key = show only the current entry (an existing user updating into this feature, not a fresh install). Also reachable any time from Settings → Changelog.

**IPC events** (main → renderer):
- `update-available` (version string)
- `update-progress` (0–100)
- `update-downloaded`

**IPC command** (renderer → main):
- `install-update`

**Update banner**: shown between header and main content in `index.html`. "Restart & Install" button appears when download completes.

---

## Release Flow

```bash
# Bump version in package.json first, then:
GH_TOKEN=$(gh auth token) npm run release
git push
```

**Before a release that includes Sign in with Google**, `google-client.json` must exist (it isn't in git); a build without it simply has no Google sign-in. `npm run release` builds for mac + win + linux, publishes to GitHub Releases, then empties `dist/` (everything except `.metadata_never_index` and the `.icon-*` caches) — only after a successful publish, so a failed upload leaves the files for a retry. It used to remove just the unpacked app folders, so every release left ~500 MB of installers behind: by 1.0.47 `dist/` held 8.4 GB of builds back to 1.0.32, and Google Drive was backing them up because the project lived in `~/Downloads`. `releaseType: "release"` in `package.json` ensures releases are published (not drafts).

The project lives in **`~/Developer/nexora-app`** (it was `~/Downloads/marduk-app`, then `~/Developer/marduk-app`; moved out of Downloads on 2026-10-25 because Google Drive for desktop backs up Desktop, Documents and Downloads on this Mac, which uploaded `dist/` and `node_modules` with every build).

Friends download the app once from GitHub Releases. After that, the in-app updater handles everything.

---

## Yahoo Finance APIs

All calls happen in `main.js` (Node process) to avoid CORS. Three layers:

| API | Auth | Used for |
|-----|------|---------|
| `v8/finance/chart` | None | Prices, OHLC history, dividends and splits (events), FX rates |
| `v7/finance/quote` | Crumb + cookie (401 without, since 2025) | Market cap, P/E, beta, dividends, moving averages |
| `v10/finance/quoteSummary` | Crumb + cookie | Analyst consensus, company description, earnings dates |

**Ticker resolution** — one shared path, `withResolution(ticker, fetchOne)`, used by `fetchV8Chart()` and `fetch-prices`. `symbolCandidates()` decides what to try: the remembered symbol; for US share classes `BRK.B` → `BRK-B` first (Yahoo's spelling; NASDAQ's directory and brokers use the dot — `_yahooClassSymbol()` also rewrites the directory); a symbol that already carries `.`/`-`/`=`/`^` as-is; otherwise bare + 16 EU suffixes (`.DE`, `.LS`, … `.WA`). Resolutions are **persisted** to `userData/nexora-tickers.json` (they used to be memory-only, so every launch re-probed every European holding). A ticker nothing resolves goes in `_unresolvable` for 6h — one request per refresh instead of seventeen. A remembered symbol that stops answering is forgotten and probed once afresh. `yahooV7Quote()` makes **one** request on the resolved symbol, with the crumb — it used to probe 16 suffixes × 2 hosts without one, i.e. 34 refused requests per unresolved ticker.

**Crumb**: session cookie from `fc.yahoo.com` (a tiny 404 carrying the `A3` cookie; the finance.yahoo.com homepage is the fallback) → `/v1/test/getcrumb`. Cached 1 hour, auto-refreshed on 401. The homepage alone stopped working: its response headers exceed Node's 16 KB limit, so `fetch()` threw `UND_ERR_HEADERS_OVERFLOW` before any cookie was read.

**User-Agent — keep `YAHOO_UA = 'Mozilla/5.0'`.** Yahoo answers HTTP 429 to a full desktop-Chrome User-Agent that arrives without a browser's cookies (verified 2026-10-24 on search, chart, getcrumb and quoteSummary: Chrome string → 429 every time; bare `Mozilla/5.0` or no UA → 200, same machine, same moment). Until 1.0.46 the constant held the Chrome string, so every refresh reported "Rate limited" with nothing actually rate-limited. If 429s return across the board, test the UA first (`node` + `fetch` with each UA) before blaming request volume.

---

## FX Rates (`main.js`)

Every foreign holding's EUR value depends on this, so it must never guess.

**Source chain** (`getFxRates()`): ECB daily XML → Yahoo `EURUSD=X` → last known good from `userData/nexora-fx.json` → **`null`**. `priceToEur(price, currency, fx)` returns `null` when the rate is unknown, and `fetchYahooQuote` then returns `null` so the holding keeps its previous price. **Never substitute a hardcoded rate** — the original bug was `let eurUsd = 1.08` silently surviving a Yahoo 429, overvaluing every USD position by ~6% with nothing on screen to indicate it.

- ECB is primary: free, no key, no rate limit, all ~30 currencies in one request, and the official rates Portuguese tax reporting uses. Cached 12h (`FX_TTL_MS`; the ECB publishes once daily ~16:00 CET).
- `priceToEur` handles **`GBp`** (LSE quotes in pence → `/100/GBP`). Before this, only `USD` was converted and anything else passed through as if it were EUR.
- `fetch-prices` returns a `_fx` key (`{source, date, stale, ageMs}`) alongside the tickers. It has no `.price`, so the renderer's `if (data && data.price)` loop skips it. `actions.js` stores it in `_fxStatus`; a stale rate turns `#live-dot` gold and shows `FX stale`, outranking the market-phase display.
- Holdings additionally store `currentPriceNative`, `priceCurrency`, `fxRateUsed` — additive audit trail, so a suspect value can be diagnosed instead of guessed at. `currentPrice` remains EUR, so no consumer changed. *(Storing native prices and converting at render time via one helper is the eventual correct design; it touches ~20 call sites.)*

**Yahoo request discipline** (`main.js`) — Yahoo rate-limits hard, and silent 429s were the real cause of "prices are wrong": stale values that looked current. **Every Yahoo request goes through `yfetch(url, headers)`** — prices, history, dividends, splits, company data, search, the crumb (until 1.0.43 only prices and search did, so the charts and dividend fetches kept hammering Yahoo while the price refresh backed off). It throws `RateLimited` on HTTP 429 and sets a 90s cooldown during which it throws without sending anything. Every per-ticker IPC handler uses `mapLimit(items, 3, fn)` — the Overview alone asks for three history ranges of every holding at once. **A 429 must never fall through to the exchange-suffix probe** — it isn't "ticker not found". `fetchYahooQuote` returns `{fxMissing}` (not `null`) when the symbol exists but its currency has no rate, for the same reason. `fetch-history` doesn't cache a partial answer from a rate-limited run. The `rateLimited` flag in `_fx` lets the Refresh button say *"Rate limited — try later"*. `search-tickers` returns **`null`** when rate-limited vs `[]` for a genuine miss, and caches hits in `_searchCache`.

**Cost-basis FX** — `ecbHistory(currencies, from, to)` is one ECB data-API request (CSV, CRLF line endings) for any set of currencies over any range. `fetch-fx-rate` (Add Holding) uses it for the last published rate on/before the date, Yahoo only if the ECB is down, else `null` — and **Add Holding refuses** without a rate (it used to store the dollar price as euros). The XTB import fetches all its rates in one `fetch-fx-history` call *before* changing anything and stops if any lot lacks a rate (it used to fall back to a hardcoded 1.08/0.86 per failed lot, and Full Replace had already cleared the old data by then).

**Renderer conversions** — `nativeToEur(amount, currency)` (`actions.js`): today's ECB rate, `GBp` via the pound, `null` when there's no rate — never pass a foreign amount through as euros. `histCloseToEur(close, currency, eurUsdThen)` for the history charts (`app.js`, `charts2.js`, `returns.js`): USD at that day's EUR/USD, others at today's rate; these charts used to add pound and franc holdings in as euros, with a hardcoded 1.08 for missing USD points. **`dividendPerShare` is stored in EUR** (converted in `autoFetchPortfolioMetadata`, with `dividendPerShareNative` + `dividendCurrency` kept); it was Yahoo's native figure shown with a € sign. The company modal's position values use the holding's EUR price, and its price label uses `meta.currency` (it used `financialCurrency`, so NIO's dollar price was labelled CNY).

**Renderer FX** — `FX_RATES` in `actions.js` (display currency, cash, dividends) was a *second* hardcoded table frozen at USD 1.08. `syncFxRates()` now overwrites it in place from IPC `get-fx-rates` on startup and after every refresh; the literal values are seeds only. Mutate, never reassign — every consumer holds the same object reference.

**Price staleness** — holdings store `priceUpdatedAt`; `priceAgeBadge()` in `charts.js` marks anything over 24h old in the holdings table.

**Ticker autocomplete** — three local layers before any network call, so search works offline and a Yahoo rate-limit can't empty the dropdown:
1. `ownedTickerEntries()` (`utils.js`) — everything you hold, incl. non-US listings (`.DE`/`.LS`) the US directory lacks
2. `TICKER_DB` (~300 curated large caps, `state.js`) — audited 1.0.46: every bare symbol is in NASDAQ Trader's list with a matching name and ETF flag, every other symbol answers on Yahoo's chart endpoint. **A bare symbol is a US lookup first**, so a European listing without its suffix can price an unrelated US security (ROG was Rogers Corp, not Roche; BTC/ETH were Grayscale ETFs; LINK, XRP, EQQQ, IQQQ, IEAG, IBGL likewise). Non-US entries always carry the Yahoo suffix (`.AS`, `.DE`, `.L`, `.SW`…), crypto always `-USD`.
3. `SYMBOL_DIR` — **~12.7k US-listed symbols** from NASDAQ Trader's public `nasdaqlisted.txt` + `otherlisted.txt` (free, no key, no rate limit). Built by `buildSymbolDirectory()` in `main.js`, cached to `userData/nexora-symbols.json` for 7 days, loaded via IPC `get-symbol-directory`. Test issues filtered; ETF column → asset class; `_cleanSecurityName()` trims "- Common Stock"/ADR boilerplate.

Ranking is exact symbol → prefix → name substring, so typing `NIO` doesn't bury NIO. A `null` from `search-tickers` (rate-limited, vs `[]` for a real miss) renders a *"live search unavailable"* note.

**Polling cadence rationale** — Yahoo's chart endpoint is one request per ticker, so a refresh costs one request *per holding*. 5-minute polling meant ~2,400/day for 15 holdings, which is what got the IP rate-limited. Now 30 min open / 4 h quiet (~85% fewer); commercial trackers update EOD or a few times daily for the same reason. Opening the app always refreshes regardless of phase. The weekend re-check stays hourly — it makes no network call, only re-reads the phase.

**Gain semantics** — `gain` is **price-only** in both `portfolioStats()` (`charts.js`) and `totalPortfolioStats()` (`state.js`), matching the holdings table's *Total Gain* column; `totalRet`/`totalRetPct` add received dividends. They used to disagree (stat cards added dividends, the table didn't), so the column never summed to the headline. Dividends now appear beside the percentage (`· +€52.12 div`). The Returns sub-tab's *Total Return* column deliberately includes them — different label, different meaning.

**Holdings Performance chart** (`charts2.js`) uses a **diverging scale around a real zero axis** (`lo`/`hi`/`span`/`posOf`). Bar width came from `Math.abs(ret)` with every bar growing from the left edge, so a −22% loss reached past a +20% benchmark line and read as if it had beaten the market. Losses now extend left of zero, gains right; `.hperf-zero` marks the axis when any loss exists.

## Payslip Parser

**Hybrid strategy** (`main.js` → `parsePayslipHybrid`): if an Anthropic API key is configured, the PDF is parsed by Claude AI (`parsePayslipAI`); on any failure — or with no key — it falls back to the regex parser (`parsePdfAtPath`).

### AI parsing (`main.js` → `parsePayslipAI`)
- Uses `@anthropic-ai/sdk`, model `claude-opus-5`, base64 PDF document block + structured outputs (`output_config.format` with `PAYSLIP_SCHEMA`), `max_tokens: 4096`
- Does **not** require Python — reads the PDF directly (vision)
- API key stored in `userData/nexora-ai-key.bin` (local only, never synced). IPC: `get-ai-key-status` (masked), `set-ai-key`, `clear-ai-key`
- UI: "✨ AI Settings" button in salary tab → `#ai-settings-modal`; `#ps-ai-badge` shows "Parsed with AI" in the payslip modal (`_aiParsed` flag)
- Sets `baseComp = baseSalary || grossSalary` and `hoursExemption = 0` for chart compatibility

### Text extraction (`main.js` → `parsePdfAtPath`)
Uses Python + `pdfplumber` via `spawnSync`. Tries 10 Python binary locations (Homebrew, system, PATH). Throws helpful error if Python or `pdfplumber` is missing.

### Field parsing (`main.js` → `parsePayslipText`)
Multilingual regex (PT/ES/FR/DE/EN/IT/NL). Priority order:
1. **EY line codes** (most reliable for EY PT payslips): `/350` (SS), `/401+/403+/404` (IRS), `/430` (meal), `0171` (holiday), `0172` (Christmas)
2. Multilingual label patterns
3. Fallback: first ALL-CAPS line for employer name

**`ptNum()` smart parser**: handles European (`1.234,56`) and US (`1,234.56`) formats. Rejects years (2000–2100), months (1–12), and `MM/YYYY` patterns to avoid date values being parsed as amounts.

### Payslip modal (`js/salary.js`)
DataSnipper-style split panel (92vw × 88vh):
- **Left 420px**: form fields. Click a `.ps-field-row` to make it active (gold highlight).
- **Right**: PDF viewer with zoom toolbar (`#ps-zoom-out`, `#ps-zoom-pct`, `#ps-zoom-in`, `#ps-zoom-fit`) and scrollable area `#ps-pdf-scroll`.

**Click-to-fill**: PDF.js renders each page to canvas + an invisible text layer of individual `<span>` elements positioned with `pdfjsLib.Util.transform(viewport.transform, item.transform)`. Clicking a span fills the active field (auto-parses number if field type is `number`). `_psFlashInput(input, ok)` flashes green/red to confirm.

**Zoom**: `_psScale` module variable. Zoom buttons use `.onclick` assignment (not `addEventListener`) to avoid duplicate listener accumulation on re-render.

**Auto-fit**: `_psRenderPDF()` calculates scale to fit panel width on first load.

Module-level variables: `_psActiveRow`, `_psPdf`, `_psScale = 1.2`

---

## XTB Importer — removed in 1.0.44

Holdings come in through the Nexora CSV template only (see Holdings CSV Import). The XTB importer read broker sheets whose layout Marduk didn't control — its closed-positions sheet could be counted as open buys. Holdings imported by it before 1.0.44 keep `importedFromXtb: true` and bare tickers (`VWCE`); nothing reads the flag any more. `js/xtb.js` is now `js/portfolios.js` (CSV export + portfolio create/rename/delete). `xlsx` stays a dependency for bank statements.

---

## Investment Allocations

Reserve money for investing without counting it as an expense. Entity in `state.allocations`:
`{ id, portfolioId, amountAllocated, amountInvested, allocationDate, status: 'open'|'used', notes, createdAt, updatedAt }` (remaining is derived).

- **Create**: "Investment Allocation" card in Expenses tab (`addAllocation()` in `actions.js`). Reduces the month's Remaining budget in Expenses + Budget tabs (via `allocationTotalForMonth`), counts as savings in the savings rate.
- **Consume**: `consumeAllocations(portfolioId, amountEur)` — FIFO on open allocations, called from `addHolding()` (manual buys) and the holdings CSV import. Never goes negative; excess accumulates in `state.unallocatedInvestment[portfolioId]` ("Unallocated Investment").
- **Import guard**: only imported buys dated on/after `earliestOpenAllocationDate(portfolioId)` consume allocations — historical bulk imports don't.
- **UI**: allocation history in Expenses → Allocations (one row per allocation with an invested/allocated bar); on the Portfolio overview, one strip `#nx-alloc-strip` (invested of allocated, what's left, anything invested beyond it) — both drawn by `views.js` after `renderAllocations()` / `renderAllocationStats()`, whose old table and `#alloc-stats-row` cards stay hidden.

## Other AI features (all optional — need the AI key)

- **Expense auto-categorization**: `initAiCategorize()` in `actions.js` — on `#e-desc` change, tries local history match first (free), then IPC `ai-categorize` (Claude picks from CATS via structured-output enum).
**AI model choices** (`main.js`) — thinking and response text **share `max_tokens`**, and on Opus-tier models thinking is invisible but still consumes it. The monthly summary sat at `max_tokens: 2048` with adaptive thinking: a long think left nothing for the text, the call "succeeded" with an empty response, and the card silently stayed on "No summary yet". Budgets are now 4096, and every failure returns `{error}` instead of `null` so the card can say what went wrong.

| Call | Model | Why |
|---|---|---|
| Payslip parse | `claude-opus-5` | Vision + structured extraction, ~12×/year |
| Monthly summary | `claude-opus-5`, `effort: 'low'` | Prose over pre-aggregated stats, 12×/year |
| Expense categorise | `claude-haiku-4-5` | One enum pick from a fixed list; the most frequent call, ~5× cheaper, and the schema makes a malformed answer impossible |

Never send `temperature`/`top_p`/`top_k` or `thinking.budget_tokens` — all four are rejected with a 400 on current Opus/Sonnet models.

- **Monthly AI summary**: `generateMonthlySummary()` in `app.js` — once per month, sends aggregated stats (never raw transactions) via IPC `ai-monthly-summary`, caches text in `state.aiSummaries["YYYY-MM"]` (last 12 kept). Card `#ai-summary-card` on Overview with Regenerate button. Auto-runs 2.5s after unlock.

## Settings Menu & Theme

Header "Settings" dropdown (`#settings-menu` in `index.html`, logic in `js/app.js`): Export / Import / Backups / AI Settings, plus a Theme submenu and a footer showing the version. Icon is an inline SVG eight-pointed Babylonian star (two rotated squares). Closes on outside click and Escape.

**Theme**: three modes persisted in `localStorage['nexora_theme_mode']` — `light` | `dark` | `system` (default `dark`). `applyTheme()` resolves the mode (system follows `prefers-color-scheme` with a live listener) and rebuilds all charts. The old header toggle + `toggleTheme()` were removed.

## Backups

`rotateBackup(id)` in `main.js` — before the first save of each day, copies the profile's previous encrypted file to `userData/backups/nexora-<id>-YYYY-MM-DD.nexora` (last 10 per profile, local disk only, still encrypted). Marduk's daily backups (`marduk-data-YYYY-MM-DD.json`, unencrypted) and the upgrade's `marduk-data-before-nexora-<day>.json` stay listed as "from Marduk". IPC: `list-backups(id)`, `read-backup(name)` (name-pattern validated). UI: My profile → Data → Backups → `#backups-modal` → `restoreBackup()` in `actions.js`, which reads through `NexoraVault.readBackup` (decrypts this profile's backups; passes Marduk's through).

## True Returns & Automatic Dividend Log (`js/returns.js`)

**Automatic received-dividends log** — `syncDividendLog()` (6h cooldown, forced from the Dividends sub-view): IPC `fetch-dividend-history` pulls 10y of actual per-share payment events from Yahoo (`events=dividends`), crossed with `sharesHeldAt(port, ticker, date)` reconstructed from transactions. New entries land in `state.dividendLog` (`{id, portfolioId, ticker, date, perShare, shares, amountEur, currency, detectedAt}`), and `holding.dividends` is kept in sync (feeds Total Gain). No manual entry; cash is deliberately NOT auto-credited (would double-count with manual cash management). UI: since 2.0.1 the Dividends sub-view is one view, `#nx-div` (`views.js`, drawn after `renderReceivedDividends()`): received this year vs the same point last year, expected a year (`dividendPerShare × shares`), a 24-month chart (12 received + 12 expected — each payment of the last 12 months repeated a year later on today's shares), by holding (yield, a year, received, next payment — Yahoo's `nextPayDate`, else the estimate), payments. `#div-received-card`, `#div-analysis-card` and `#div-calendar-card` are still filled by the app but hidden.

**True Return card** — `buildReturnsCard()` renders `#returns-card` in the Portfolio Overview sub-view (hidden until ≥1 buy and ≥90 days of history):
- **XIRR** (`_xirr`, bisection solver): cashflows = buys (−), sells (+), received dividends (+), current holdings value (+, today). Cash excluded by design.
- **Year-by-year returns** (`_yearlyReturns`): Modified Dietz per calendar year, valuations reconstructed from Yahoo monthly closes (`fetchHistory` interval 1mo range max, 15-min main-process cache) × shares held at each date; current year marked YTD, non-annualized.

## Budget Month Boundaries (per-month paycheck days)

`state.paycheckDay` (global mode): `null` = calendar months · `'auto'` = follow salary day (2nd-to-last business day) · number = fixed day. `state.paycheckDays = { "YYYY-MM": day }` — per-budget-month overrides (the day in the **previous** calendar month when that budget month starts).

- Engine in `render.js`: `boundaryDayFor(monthKey)` (override → global), `expenseBelongsToMonth(e, M)` (month M = [its boundary in M-1, day before M+1's boundary] — asymmetric boundaries supported, no double counting), `salaryDayFor(year, monthIdx)` (the displayed salary date — configured boundary wins, else 2nd-to-last business day).
- UI in Expenses tab: `#paycheck-mode` select (Calendar/Auto/Fixed), `#paycheck-day-input` (fixed default), `#paycheck-month-input` (per-month override, placeholder = resolved), `#paycheck-day-badge` shows the resolved range ("29 Apr → 28 May · custom"), `#e-salday-note` says which rule produced the shown salary day.
- Everything downstream (Budget tab, savings rate, income history, allocations-per-month) flows through `expenseBelongsToMonth`/`salaryDayFor` — no other date logic.

## QoL settings

- **Auto-lock** configurable in My profile → Security (5/10/30 min/Never), `localStorage['nexora_autolock_min']`, `getAutolockMode()` in `js/app.js`.
- **Change password** modal (`#changepw-modal`, `submitChangePw()`) — verifies current (incl. legacy base64), min 4 chars.
- **Update re-check**: `main.js` re-runs the update check every 4h, not just at launch.

## Dividend Calendar

*Hidden since 2.0.1 — the next payment is a column of the Dividends view (see True Returns & Automatic Dividend Log).* `renderDividendCalendar()` in `render.js` — card `#div-calendar-card` in Portfolio tab. Lists holdings with `dividendPerShare > 0`, sorted by `nextPayDate` (soonest first, "in Nd" badge within 14 days), shows projected annual income (`dps × shares`). Hidden when no dividend payers.

## Tabs and State

Tabs: `overview`, `portfolio`, `expenses`, `budget`, `networth`, `goals`, `salary`

`showTab(name, el)` in `js/app.js` rebuilds charts for the active tab.

**Auto-refresh is market-hours aware** (`actions.js`): `marketPhase()` resolves `'open' | 'quiet' | 'weekend'` in **Europe/Lisbon** (explicit timezone, so it stays correct for users abroad; `hourCycle:'h23'` avoids the hour-24 midnight bug). Cadence — open (weekday 08:00–21:30, Euronext open → after NYSE close) `REFRESH_OPEN_MS` 30 min · quiet `REFRESH_QUIET_MS` 4 h · weekend paused, re-checking hourly so Monday resumes itself. `_resetAutoRefreshCountdown()` is a **self-rescheduling `setTimeout`**, not `setInterval`, because the delay changes with the phase; it re-arms immediately inside the callback so an early `return` in `refreshPrices()` can't break the chain. Never poll faster — that triggers Yahoo HTTP 429s which break the richer endpoints (company info, earnings, analyst data). One coarse window is intentional: per-exchange holiday calendars aren't worth the maintenance tail. `#live-dot`/`#live-countdown` show the phase (green + countdown / grey + hourly / `closed`).

**Company modal** (`openCompanyModal` in `render.js`): price chart has a range selector (1D/1W/1M/6M/YTD/1Y/5Y — `cmodSetRange`/`_cmodDrawPriceChart`, `_CMOD_RANGE_CFG`); Market Data boxes and the Earnings/Analyst panels render only when data exists (no "—" placeholders). Holdings logo fallback uses `nextElementSibling` (a `nextSibling` text-node bug once hid the colored-initial circles).

**Tooltips in stat cards** — `.stat-card` draws its gold top line as a background layer so a card holding an `.info-tip` can drop `overflow:hidden` (`.stat-card:has(.info-tip)`), which had clipped the tooltip to an empty sliver; stat-card tooltips open downward. **Visual conventions**: `font-variant-numeric: tabular-nums` is set on `body` (aligned number columns). No raw emojis in UI — every icon is an inline gold SVG (`stroke="currentColor"`, viewBox 24). Reusable `.info-tip` hover tooltip component for card-title explanations. Every nav button carries an inline SVG icon (stroke `currentColor`, Babylonian motifs: ziggurat, coin stack, tablet, scales, sun-dial circle, target, barley).

## Bank Statement Import (`js/bankimport.js`)

Expenses tab → **Import**. Spreadsheet in, categorised expenses out, **entirely local** — IPC `read-statement` returns the raw grid and every decision happens in the renderer. Nothing is uploaded; only the optional AI category guess would see a merchant string, never the account or balance. `.numbers` is *not* supported (Apple IWA protobuf) — needs the bank's own `.xlsx`/`.xls`/`.csv`.

- **CGD's real export** (verified against a live file): `Data mov.;Data-valor;Descrição;Montante;Saldo contabilístico após movimento` — **five** columns with **two** date columns, header on row 14 (0-indexed), UTF-8 BOM, `;` delimiter, `1.639,16` decimals. `Data mov.` wins because the leftmost date column is picked; the *Saldo* exclusion keeps the balance column from being read as the amount. `.numbers` is rejected with export instructions — opening a bank export in Numbers and saving is the likeliest wrong file to drop.
- **Header detection** — `impDetectLayout()` scans the first 30 rows for a header whose *following* row parses as date + number. CGD prefixes ~8 metadata rows ("Nome cliente", "Período"), so row 1 is not the header. Falls back to inferring from the first data-looking row.
- **Column mapping** — header-name hints (PT/EN/ES) then heuristics: most-dates = date, most-numeric (excluding date and *Saldo*) = amount, longest text = description. Handles a single signed `Montante` **or** split `Débito`/`Crédito`. User-correctable via `#imp-map-fields`; re-parses live.
- **Merchant normalisation** — `impMerchant()` strips transaction-type prefixes (`COMPRAS C.DEB`, `Trf`, `Pagamento`…), embedded dates and reference/card/masked digits. **`Mbway` is deliberately kept** — CGD writes `Trf Mbway 961XXX587`, and stripping both leaves nothing. Descriptions are bank-truncated (~22 chars), so `impGuessCategory()` matches on longest common prefix ≥5 chars.
- **Learning** — `state.merchantRules` (merchant → category) grows from every confirmed import; then your own expense history; then AI for genuinely new merchants. Visible and deletable in the Learned Categories card, because a rule learned wrong must not be invisible.
- **Duplicates — two checks, because one isn't enough.** `impFingerprint()` = `date|cents|merchant[:24]`, stored per expense as `importFp`, catches a re-uploaded or overlapping statement. But it can *never* match an expense typed by hand — you wrote "Grocery run", the bank says "COMPRAS C.DEB CONTINENTE 1234 LIS" — which is the likeliest case when back-filling months you already tracked. So `existingByDateAmount()` adds a looser `date|cents` index; matches are flagged *"possibly already logged as …"* and unticked. Both default to unticked: double-counting is worse than re-ticking a row, and the reason is always shown.
- **Themed dialogs** (`js/dialog.js`) — `nexoraAlert()` / `nexoraConfirm()` replace native `alert()`/`confirm()`, which rendered as a system-blue macOS box. `confirm()` returns a boolean synchronously and a modal cannot, so **`mardukConfirm()` returns a Promise and every call site must `await` it** — that is why those callers are `async`. Falls back to the native dialogs if `#dlg-modal` is absent.
- **Credits** default to `— Ignore —`; `— Extra Income —` writes to `state.extraIncomes` (same shape as `logExtra()`, plus `importBatch`) so it lands in the Budget tab's income and savings rate rather than becoming a negative expense; `— Investment —` writes an **allocation** rather than an expense, closing the loop with the Investment Allocations engine.
- **Undo** — every row carries `importBatch`; `state.importBatches` (last 20) lists imports and `impUndoBatch()` removes the whole batch. A bulk write into financial data needs a bulk undo.

## Holdings CSV Import (`js/holdimport.js`)

Portfolio → Holdings → **Import CSV** (also in the Actions menu). **Only the Nexora template is accepted** (the user's explicit requirement, 1.0.44): the first row must be exactly `Symbol,Trade Date,Purchase Price,Quantity,Status` (`HI_TEMPLATE`, case-insensitive, in that order; trailing empty cells ignored). `Status` is optional so the original four-column file still works (all rows Open). Anything else — Yahoo's export, broker sheets, renamed/reordered/extra columns, a header not on row 1 — is rejected with the expected header and a pointer to the template download. Parsed in the renderer with `FileReader`; the file never leaves the machine.

- **Status**: `Open` (or `Opened`) imports; `Closed` is listed as "Closed — not imported" (Nexora tracks current holdings; a sold lot counted as held is the mistake a closed-positions sheet invites); anything else is a row error.
- **Columns strict, formatting tolerant**: the template re-saved by a Portuguese Excel (`;` delimiter → decimals via `impNum`, `D/M/YYYY` dates read day-first and flagged when ambiguous) is the same template. Dates otherwise `YYYY-MM-DD`.
- **Currency**: Purchase Price is read in the symbol's *own* trading currency. Resolved per row: manual override → the stock's lead pick (below) → "Prices are in" selector → the existing holding's `priceCurrency` (what Yahoo actually quotes it in) → exchange suffix (`HI_SUFFIX_CCY`; no suffix = USD, `.L` = GBp, flagged "check GBp vs USD" because some London lines quote in USD). `GBp` converts via GBP ÷ 100.
- **One pick per stock** (`hiPickCcy`): the first lot of a stock to be given a currency *leads* (`r.leads`) and the stock's other lots in the file (same `target`, so a bare/suffixed pair counts as one) follow it (`r.follows`), also when the lead is corrected. A lot given its own currency keeps it; clearing it ("–") puts it back with the rest. Nothing changes silently: followers say "Same as your X pick", and the lead says how many it filled in, with **Only this one** (`r.solo`) for the odd lot bought differently, because otherwise one exception would mean correcting every other lot. "Prices are in" clears all picks. Picks last for the open file only; nothing is remembered between imports.
- **Euros chosen on purpose**: a lot imported in EUR by a pick, a follow or "Prices are in" is saved with `eurChosen: true`. Euro purchases carry no `priceCurrency`, so a deliberate one looked exactly like the old saved-in-euros mistake: `purchasesSavedAsEur()` flagged it, and converting would have made a correct cost wrong. Both that check and `convertPurchasesFrom()` go through `savedAsEur()` (`actions.js`), which skips marked purchases, also beside a real mistake on the same stock. Add a purchase doesn't set it: its currency field has a default, so euros there don't prove a choice.
- **FX**: IPC `fetch-fx-history` makes **one ECB data-API request** for every currency and the whole date range (`D.USD+GBP….EUR.SP00.A`, CSV, **CRLF line endings**). Weekend/holiday trades walk back to the last published rate. No rate → the row can't be imported; never a guess. No Yahoo calls per row — prices arrive with the refresh that runs after an import creates new holdings.
- **Landing**: `hiTarget()` merges a bare/suffixed pair (`VWCE` ↔ `VWCE.DE`) into the existing holding — the old XTB import stored bare codes, Yahoo symbols are suffixed. Every lot goes through **`applyBuy()`** in `actions.js`, the same function Add Holding uses, so both record buys identically. Allocations are consumed with the XTB rule (only lots on/after the earliest open allocation).
- **Duplicates**: same ticker + date + shares and same price (native or EUR) = "Already added"; same ticker + date + shares at a different price = "Possible duplicate" (likely the same buy typed in another currency). Both start unticked.
- **Undo** — `state.lastHoldingImport` holds one pre-import snapshot (holdings, transactions, and allocations only if the import consumed any) plus a fingerprint of positions after it. Undo is offered only while the fingerprint still matches; price refreshes don't change it (they never touch shares or cost), any manual buy/sell/delete does. Restoring keeps live prices.

The **Add Holding form is folded** into `#add-holding-panel` behind `+ Add holding` on the holdings card's header line; `openAddHolding()` / `toggleAddHolding()`. It records **buys only** since 2.0.2 — it had a Buy/Sell switch whose sell path returned silently when the price was empty (the field still said "Avg Buy Price").

## Closing positions — lots (`actions.js`, dialog in `views.js`)

Selling is **Close** (holdings table, and the holding side panel): `nxClosePosition(ticker)` lists every purchase still open, like a broker's positions; you tick what you sold (all or part of each), give the sale price (in the holding's trading currency, converted at the ECB rate of the sale date — no rate, no sale) and the date, and optionally send the proceeds to the portfolio's EUR cash.

- `openLots(port, ticker)` — buys less sales. A sale from the dialog names its purchase (`lot: <buy tx id>`); older sales don't and take from the oldest purchases first (FIFO).
- `positionLots(port, h)` — the open lots made to add up to the holding: shares held from before purchases were recorded become one lot (`id: null`, "Earlier shares") priced at what's left of the holding's cost; lots adding up to more than the holding are trimmed from the oldest.
- `closeLots(port, ticker, picks, sale)` — one Sell per closed lot with `costEur` (so the realised gain is known), `fxRate`, `toCash`. The holding keeps **the cost of the lots left open** — specific-lot, as XTB shows positions — not the old average-cost rule.
- `delTransaction` rebuilds a holding from its open lots, gives back a closed lot's cost when its sale is deleted, and takes the proceeds back out of cash when the sale had put them there.
- `lotsTableFor` shows what's left of each purchase ("3 of 6", "closed") and each sale's realised gain; Transactions shows it under the sale's amount.

**Purchases saved in euros for a foreign holding** — Add Holding's price currency defaulted to EUR whatever the ticker, so a dollar price copied from XTB was stored as that many euros: cost ~10% high, gain that much low (found 2026-10-26 on real data: every USD holding's € cost per share equalled XTB's dollar open price, and the ~€590 gap to XTB's profit was exactly that). Now `syncBuyCurrency()` (`utils.js`) sets the currency from the ticker (held → Yahoo's quote currency; else the suffix via `hiSuffixCcy`, bare = USD; London pence left alone). Existing data: `purchasesSavedAsEur(port)` flags holdings whose quote currency isn't EUR and whose buys carry no `priceCurrency` (not GBp; dismissals in `state.fxCheckDismissed`); `nxFxCheck()` (`views.js`) fetches ECB history once, previews each conversion on a copy, and `convertPurchasesFrom()` converts only what's ticked — each buy at its own date's rate, closed lots' `costEur` follow, the holding keeps its open lots' cost.

**Holdings without a price** count at cost (`currentPrice || buyPrice`), so their gain is missing from every total. `nxPriceNote()` (`views.js`) names them on the Portfolio overview and above the holdings table, plus any price more than 4 days old.

## Risk View (`js/risk.js`)

Portfolio dropdown → **Risk** (`psub-portfolio-risk`, `SUB_BUILDERS.portfolio.risk = buildRiskView`; also re-run from `renderPortfolio()`, a no-op unless visible). Active portfolio only.

- **Backtest of today's holdings** (current share counts) over 1Y daily (`perYear` 252) or 3Y weekly (52), valued in euros via `histCloseToEur` — describes the portfolio as it stands, independent of when things were bought. `computeRisk()` returns volatility (stdev of returns × √perYear), max drawdown with dates (`riskMaxDrawdown`), worst day/week, period return, and vs the benchmark: beta, correlation, benchmark vol/return.
- **Per holding**: weight, volatility, beta, and **share of portfolio risk** = wᵢ·cov(rᵢ, rₚ)/var(rₚ), normalised to 100%. Bars turn red when a holding's risk share exceeds 1.25× its weight.
- **Alignment** (`riskAlign`): one date grid, values carried forward over other markets' holidays. The grid comes from exchange-traded holdings only — crypto trades daily and would add weekend points where every stock shows a fake 0%. A holding whose history starts after the first 10% of the window (recent listing) is excluded and named in the footnote rather than shortening the window.
- **No prices needed**: `riskConcentration` (largest position, top 5, effective holdings = 1/Σw², largest sector) and `riskCurrencyExposure` (by *trading* currency — a US stock bought with euros is still dollar exposure — plus cash; GBp folded into GBP).
- **Benchmark** is the Risk view's own (`RISK_BENCHMARKS`, `riskBenchmark()`, `setRiskBenchmark()`; `localStorage['nexora_risk_bench']`): FTSE All-World in euros (`VWCE.DE`) by default, or MSCI World, S&P 500, NASDAQ 100, Euro Stoxx 50. It used to follow the Overview chart's line, S&P 500 if none, which is the wrong yardstick for a euro investor with a global core. Every risk card and the shell's "When the market moves" read it.
- **Risk vs reward** (`riskRatios`): Sharpe, Sortino, information ratio, tracking error over **3 years of weekly prices** (ratios on one year are noise). Risk-free = the ECB's **€STR**, averaged over the same window (IPC `fetch-risk-free`, ECB data API series `EST/B.EU000A2X2A25.WT`, cached 12h); no €STR, no ratios (never a guessed rate). Under a year of history: a note instead. Each tile carries the rough professional scale as a chip (Sharpe: <0 below cash, <0.5 low, <1 fair, <1.5 good, else very good; Sortino and IR have their own cut-offs in `views.js`).
- **How much you could lose** (`riskVaR`): historical VaR 95% for a day (1Y daily) and a month (3Y weekly, overlapping 4-week windows), plus expected shortfall, in euros on today's value. Historical simulation, no bell curve.
- **Real crises, replayed** (`RISK_SCENARIOS`, `riskScenario`, 10y daily): COVID crash (19 Feb → 23 Mar 2020), 2022 rate rises (3 Jan → 12 Oct 2022), 2018 sell-off (20 Sep → 24 Dec 2018). Each holding moves by its own price between the dates, in euros at that time's EUR/USD; holdings not listed yet are left out and named.
- **How holdings move together** (`riskCorrelation`, 1Y daily): correlation grid, closest pairs (≥ 0.6), and how much the mix lowers volatility vs the holdings' volatilities added up. **Volatility over time** (`riskRollingVol`): 63-day rolling, benchmark dashed. **Currency Exposure** adds what a 10% fall of each foreign currency (≥ 5% of the portfolio) costs in euros.
- **Layout** (`views.js`, since the Risk page grew past a dozen cards): a header card, **You vs [index]**: return a year, volatility and worst fall (with its recovery) for you and for the index over the switch period, the comparison picker and the switch ("12 months / 3 years", moved there from Risk by Holding) in its corner, and a plain reading under it (swings less / about as much / more, worst fall smaller / about the same / deeper, return gap in points from the figures shown). Over 3 years, return a year is compounded the way the Sharpe card does it, so both cards show the same figure. Then three questions. *How much could I lose?* Falls and recoveries, bad day and bad month, Stress tests (real crises beside "if the index fell 10/20/30%", one bar scale). *Where does the risk come from?* Risk by Holding (+ the diversification line), Concentration (+ effective holdings), Currency (+ the shock). *Was it worth it?* Sharpe with its inputs, and volatility, beta and capture vs the index. Sortino, information ratio with tracking error, expected shortfall, the correlation grid and volatility over time sit in a "More measures" fold (`localStorage['nexora_risk_more']` remembers it open). Nothing was dropped in the regrouping: the old four stat cards (`.stats-grid`, still filled by risk.js) are hidden and each figure lives in its card. **Every card states its period** (`.nx-rk-tag`): the switch drives volatility, falls, beta, capture, the what-if and Risk by Holding; the ratios and bad month are always 3 years, the bad day, expected shortfall and correlation always 12 months, so two volatilities never sit side by side unexplained.
- Wiring: the shell's `computeRiskWithSeries` (overrides `computeRisk`) keeps the period's value series and exposes it as `NX_UI.risk` (`data`, `capture`, `recovery`, `dur`). `views.js` wraps `buildRiskView`: `rmLayout()` builds the frame once and *moves* the app's Concentration, Currency and Risk by Holding cards into it (risk.js keeps drawing them), then `nxRiskMore()` fills the cards after the app's pass. Prices come through `riskFetch()` (15 min renderer cache): 1Y daily is the same request as the view's own, so the extra cost of opening Risk is the 3Y weekly and 10Y daily histories, once per 15 min.
- **Deliberately absent**: parametric (bell-curve) VaR, which understates fat tails. Notes state facts, never advice.
- History is cached 15 min in the renderer (`_riskCache`) on top of the main-process cache, because the view re-renders on every price refresh and save.

## Stock Splits (`js/splits.js`)

Lots are stored as entered, so a holding bought before a split kept its old share count and price while Yahoo's quote moved to the new terms (a 10-for-1 split read as −90%, and dividends were credited on a tenth of the shares). `checkStockSplits(manual)` runs 12s after unlock at most once a day (`localStorage['marduk_split_check']`) and from Actions → Check for stock splits.

- IPC `fetch-splits` returns, per ticker, Yahoo's split events since the first lot and the **split-adjusted close on each lot date**.
- `_splitFactorFor()` compares each lot's recorded price (native, or converted from EUR at today's rate) with that close × the ratios of the last *k* later splits, for every *k*. Best match within ±28% (`|ln| ≤ 0.25`) wins: factor 1 = already in post-split terms (broker exports usually are), >1 = needs adjusting, no match = left alone. Comparing prices makes it **idempotent** — an adjusted lot matches the adjusted close and is never offered again.
- Nothing changes until the user confirms per holding (`nexoraConfirm`, shows old → new shares and per-share cost; total cost unchanged). Lots get `shares × f`, `price ÷ f`, `priceOriginal ÷ f` and a "split-adjusted ×f" note; the holding's average cost keeps the position's total cost. A holding with no lots is treated as one lot on its `buyDate`. Pre-split `dividendLog` entries are dropped and `syncDividendLog(true)` re-credits them on the corrected share count.
- Declining stores `state.splitDismissed["<portfolioId>|<ticker>|<lastSplitDate>"]`; the daily run skips it, the manual run asks again.

## Data Safety

- **Unreadable data file** — `load()` sets `_loadFailed` when the file exists but won't parse (Drive mid-sync); `save()` then writes nothing and a dialog explains. It used to carry on with an empty state, and the next save overwrote the real data. Restoring a backup or importing a file clears the flag.
- **Failed saves** surface a toast (throttled to one a minute); `saveData` was fire-and-forget.
- **Payslips** are stored without `_rawText` (the full extracted text — name, tax number, address) or `_filePath`; both used to sync to Google Drive and nothing read them. `initApp()` strips them from existing data.
- **Outside text in innerHTML** goes through `esc()` (`utils.js`): Yahoo names/descriptions, bank-statement lines (also stripped of `<>` at import), file names. Tickers are validated to symbol characters at every entry point (Add Holding, CSV import, XTB import).
- **Dates** — use `localIso()` for "today" / local dates, never `toISOString().slice(0,10)` on a local date: that converts to UTC and gave yesterday's date between midnight and 1am in a Portuguese summer (and XTB dates a day early). `toISOString()` is fine only for dates built in UTC.
- **Dialogs are queued** (`dialog.js`) — a second `nexoraConfirm`/`nexoraAlert` waits for the first instead of orphaning its promise.

## Layout width

`main` runs to 1640px (was 1200px) with 32px side padding matching the header, and only centres beyond that. `.chart-wrap` grows to 250px tall above 1500px wide so line charts don't flatten.

### Portfolio sub-views (Snowball-style)

**Sub-views are generic across tabs** (`js/charts.js`): `showSubView(tab, name, btn)`, `navToSub(tab, name)`, state in `subTab`, builders in `SUB_BUILDERS[tab][name]`. Element ids are namespaced **`psub-<tab>-<name>`** and every query is scoped to `#tab-<tab>` — Portfolio and Expenses both have an "Overview", so an unscoped `#psub-overview` lookup would hit the wrong element.

**There is no in-page sub-tab bar** (removed in 1.0.41 — the app felt heavy and the nav dropdowns duplicated it). Navigation is the hover dropdown on each nav button only. "Where am I" is carried by two things `showSubView()` keeps in sync: the dropdown item tagged `data-sub="<tab>:<name>"` gets `.active` (scoped to that tab's prefix so the other tab keeps its mark), and `#crumb-<tab>` in the section subtitle shows the section name. Overview is marked active in the markup because nothing calls `showSubView` on load. `showPortfolioSub`/`navToPortfolioSub` remain as thin wrappers.

**Expenses** has 4: `overview` (stats, salary day, recurring banner, charts) · `logs` (add form, search, filters, table) · `import` (see Bank Statement Import) · `allocations`. The month selector stays global above the sub-views. All three non-import views call `renderExpenses()` — it is one pass that fills stats, charts, list and allocation history together, and carving up a working 170-line function was not worth the risk.

The Portfolio tab is split into 6 sub-views — only one visible at a time (`.psub` / `.psub.active`):

| Sub-view | Contents |
|---|---|
| `psub-overview` | stat cards, allocation cards, donut + P&L charts, value history + benchmark, monthly returns, holdings performance, sector allocation |
| `psub-holdings` | Add Holding form + holdings table (General/Dividends/Returns sub-tabs) |
| `psub-dividends` | `#nx-div` (`views.js`): received / expected / month by month / by holding / payments (`refreshDividendsSection()` force-fetches metadata; `#psub-div-empty` empty state) |
| `psub-risk` | Risk view — see Risk View (`js/risk.js`) |
| `psub-cash` | Uninvested cash: `#nx-cash`, a tile per currency, amounts editable in place (`views.js`; adds/removes go through `saveCashEntry`/`removeCashEntry`) |
| `psub-transactions` | `#nx-tx` (`views.js`): trades by month with totals, Buy/Sell filter, search, confirm before `delTransaction` |

- Hovering the **Portfolio nav button** shows a dropdown (`.nav-drop`, CSS `:hover`) linking to each sub-view via `navToPortfolioSub(name)`. The open rule is `:hover, :has(:focus-visible)` — never `:focus-within`, which leaves the menu pinned open after a mouse click because the clicked button keeps focus.
- The portfolio switcher bar stays global above the sub-views — switching portfolio keeps the current sub-view.
- Data actions (Refresh prices `#refresh-btn`, Import CSV, Export CSV, Check for stock splits) live in an **Actions dropdown** (`#actions-menu`, reuses `.settings-menu` classes) in the portfolio bar.
- **Per-portfolio options sit beside its name** (Yahoo-style ⋯ button, `#port-menu`, `togglePortMenu`/`closePortMenu` in `app.js`): Rename, **Show values in** (display currency — replaced the separate currency `<select>`; the active one is ticked by `renderPortfolioTabs()`), New portfolio, Delete `#del-port-btn` (hidden with one portfolio). The portfolio `.sec-header` carries `position:relative; z-index:30` because `.tab.active > *` animates (`fadeUp`), which makes every direct child of a tab its own stacking layer in DOM order — without it the menu opened under the cards below. `refreshPrices()` still updates `#refresh-btn`'s label even though it is now a menu item.
- Chart builders already guard on `el.offsetParent`, so hidden sub-views skip canvas work; `showPortfolioSub` rebuilds only the section that became visible.

**State shape** (top-level keys of the decrypted profile data):
- `assets` — portfolio holdings
- `transactions` — buy/sell history
- `expenses` — expense log
- `budget` — budget categories
- `netWorthHistory` — net worth snapshots
- `goals` — savings goals
- `salaryHistory` — payslip records
- `dismissedRecurring` — dismissed recurring expense suggestions (keyed by `"YYYY-MM"`)
- `allocations` — InvestmentAllocation entities (see Investment Allocations section)
- `unallocatedInvestment` — `{ portfolioId: eur }` invested beyond allocations
- `aiSummaries` — `{ "YYYY-MM": { text, generatedAt } }` cached monthly AI summaries
- `lastHoldingImport` — one-step undo snapshot for the holdings CSV import (see Holdings CSV Import)
- `splitDismissed` — `{ "<portfolioId>|<ticker>|<splitDate>": true }` split adjustments the user declined

---

## Known Constraints

- **PDF.js CDN** — loaded from cdnjs in `index.html`. Requires internet on first load. No offline fallback.
- **Payslip parsing requires Python + pdfplumber** — must be installed on the user's machine. The parser tries 10 Python binary locations but cannot install Python itself.
- **macOS auto-update installs next to the running bundle** (whatever its folder), under the name the DMG's app has.
- **Spotlight duplicates** — `dist/mac` and `dist/mac-arm64` folders left by electron-builder get indexed. Cleaned up by the release script (which now empties `dist/` after publishing) and the `.metadata_never_index` file.
- **`contextIsolation: true`** — renderer code cannot use Node APIs directly. Everything goes through `window.electronAPI`.
