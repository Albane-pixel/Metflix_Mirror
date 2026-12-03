#!/usr/bin/env bash
set -e

REPO="Albane-pixel/Metflix_Mirror"
ME=" Patate-with-computer"       # Ex: "@me" ou ton pseudo GitHub exact
PARTNER="Albane-pixel"       # Pseudo GitHub de ton binôme

# 1. Création des Labels (ignore si déjà existants)
gh label create "ci-cd"    --color "0E8A16" --repo "$REPO" --force
gh label create "database" --color "5319E7" --repo "$REPO" --force
gh label create "serveur"  --color "1D76DB" --repo "$REPO" --force
gh label create "app"      --color "006B75" --repo "$REPO" --force
gh label create "remote"   --color "0052CC" --repo "$REPO" --force
gh label create "tests"    --color "FBCA04" --repo "$REPO" --force
gh label create "critique" --color "B60205" --repo "$REPO" --force
gh label create "haute"    --color "D93F0B" --repo "$REPO" --force
gh label create "moyenne"  --color "C2E0C6" --repo "$REPO" --force

# 2. Création du Milestone Suivi #2 (ignore l'erreur s'il existe déjà)
gh api "repos/$REPO/milestones" \
  -f title="Suivi #2" \
  -f state="open" \
  -f due_on="2026-12-04T23:59:59Z" \
  -f description="24/7 Server sync, Desktop App (cache + mpv), paired Web Remote, and Linux CI packages" \
  >/dev/null 2>&1 || true

# 3. Fonction utilitaire de création d'issue
create_issue() {
  local title="$1"
  local body="$2"
  local labels="$3"
  local assignees="$4"
  echo "Creating: $title"
  gh issue create \
    --repo "$REPO" \
    --title "$title" \
    --body "$body" \
    --label "$labels" \
    --milestone "Suivi #2" \
    --assignee "$assignees"
}

# --- Shared Issue (Contract) ---
create_issue \
  "[SRV-01] Lock JSON API contract (Server <-> Desktop App <-> Web Remote)" \
  "### Goal
Define shared TypeScript types and REST/WebSocket contracts in \`packages/shared\` for catalog sync, media streaming, device registration, pairing, and remote command relay.

### Acceptance Criteria
- \`MediaItem\`, \`CatalogResponse\`, \`DeviceInfo\`, \`PlayerState\`, and \`RemoteCommand\` exported from \`packages/shared\`.
- Agreed routes: \`GET /api/health\`, \`GET /api/media\`, \`GET /api/images/:id\`, \`GET /api/stream/:id\`, \`POST /api/devices/register\`, \`POST /api/pair\`, \`POST /api/command\`, and \`WS /ws\`." \
  "serveur,app,remote,critique" \
  "$ME,$PARTNER"

# --- Desktop App & Cache ---
create_issue \
  "[APP-01] Structure Electron main, preload (contextBridge), and renderer" \
  "### Goal
Set up secure Electron architecture (\`contextIsolation: true\`, \`nodeIntegration: false\`) in \`apps/desktop\` and expose the typed \`window.metflix\` API via \`contextBridge\`.

### Acceptance Criteria
- Clean separation between \`src/main\`, \`src/preload\`, and \`src/renderer\`.
- No direct Node/fs access from the renderer." \
  "app,critique" \
  "$ME"

create_issue \
  "[APP-02] Connect the Desktop App to the server (additions & removals)" \
  "### Goal
Fetch the media catalog from the 24/7 server on startup and on auto/manual refresh, dynamically adding newly scanned items and removing deleted ones in the UI.

### Acceptance Criteria
- Syncs \`GET /api/media\` and detects catalog version changes.
- Added media appear and removed media disappear cleanly." \
  "app,critique" \
  "$ME"

create_issue \
  "[DB-03] Create the offline catalog cache store in the Desktop App" \
  "### Goal
Persist the catalog received from the server locally (\`userData/cache/catalog.json\`) so titles, types, and series/episode structure remain browsable when the server is unreachable.

### Acceptance Criteria
- Local store written on every successful server sync.
- Readable immediately when offline." \
  "database,app,haute" \
  "$ME"

create_issue \
  "[APP-04] Build the living-room catalog UI and keyboard navigation" \
  "### Goal
Implement living-room grids for Movies, Series, Videos, and Music, series/season grouping, search, filters, device pairing code display, and arrow/Enter/Back keyboard navigation.

### Acceptance Criteria
- Categories: Movies, Series (grouped by seasons/episodes), Videos, Music.
- Full keyboard navigation (arrows, Enter, Backspace/Escape).
- Displays active device pairing code when connected to the server." \
  "app,critique" \
  "$ME"

create_issue \
  "[DB-04] Manage local disk cache for posters and cover art" \
  "### Goal
Download and store artwork locally (\`userData/cache/images\`) and purge orphaned images for media items removed on the server.

### Acceptance Criteria
- Posters cached locally and served offline.
- Orphaned image files removed when items are deleted on the server." \
  "database,app,haute" \
  "$ME"

create_issue \
  "[APP-03] Automatically fall back to local cache when offline" \
  "### Goal
When the server is unreachable, display cached titles and artwork with an 'Offline' banner and disable new remote pairing.

### Acceptance Criteria
- Graceful fallback without crash or blank screen if server is down.
- Clear visual indicator that the app is in offline cache mode." \
  "app,haute" \
  "$ME"

# --- mpv Player & Remote Command Execution ---
create_issue \
  "[APP-05] Integrate mpv media player via JSON IPC socket" \
  "### Goal
Launch \`mpv\` on item click using the server stream URL (\`/api/stream/:id\`), control play/pause, seek, and volume over JSON IPC, handle clean shutdown, and surface player errors.

### Acceptance Criteria
- Clicking a media item launches \`mpv\` streaming from the server.
- Play/pause, seek, and volume work via \`--input-ipc-server\`.
- Clear error message shown if \`mpv\` is missing or stream fails." \
  "app,critique" \
  "$ME"

create_issue \
  "[APP-06] Execute remote commands relayed through the server" \
  "### Goal
Receive commands relayed by the server from a paired web remote (UI navigation or \`mpv\` playback controls) and report playback state back.

### Acceptance Criteria
- App registers as an active device on the server.
- Incoming \`NAV_*\`, \`SELECT\`, \`BACK\`, \`PLAY_PAUSE\`, \`SEEK_*\`, \`VOLUME_*\` commands control the UI or \`mpv\`." \
  "app,haute" \
  "$ME"

create_issue \
  "[APP-07] Add settings screen (server URL and mpv binary path)" \
  "### Goal
Provide a settings view to configure the Metflix server URL and \`mpv\` executable path with persistent local storage.

### Acceptance Criteria
- Server URL and \`mpv\` binary path configurable in UI and persisted across restarts." \
  "app,moyenne" \
  "$ME"

# --- Web Remote (Dependent on Server) ---
create_issue \
  "[REM-01] Build server connection and device pairing screen for Web Remote" \
  "### Goal
Check server availability (staying inactive/blocked if the server is down), enter an active device's pairing code/ID, and establish the link via the server.

### Acceptance Criteria
- Without an active server, remote stays disabled/unpaired and sends no commands.
- Entering a valid device pairing code links the remote to that user's Desktop App via the server." \
  "remote,haute" \
  "$ME"

create_issue \
  "[REM-02] Build mobile D-pad and playback controls in Web Remote" \
  "### Goal
Implement Up/Down/Left/Right/OK/Back buttons, Play/Pause, Seek +/-10s, Volume +/-, and live status display returned by the server.

### Acceptance Criteria
- Responsive mobile UI with D-pad navigation and playback controls.
- Every action goes through the server to the paired Desktop App." \
  "remote,haute" \
  "$ME"

# --- Tests, CI Adjustment & Ubuntu Validation ---
create_issue \
  "[TST-02] Write unit tests for catalog sync, offline cache, and mpv" \
  "### Goal
Test differential catalog updates (additions and removals), offline cache fallback, and \`mpv\` IPC command dispatch.

### Acceptance Criteria
- Automated tests pass under \`npm test\`." \
  "tests,app,critique" \
  "$ME"

create_issue \
  "[CI-02] Adapt CI workflows and electron-builder paths once monorepo code is added" \
  "### Goal
Update \`.github/workflows/ci.yml\`, \`cd-and-sync.yml\`, and \`electron-builder.yml\` (\`desktopName\`, PNG icon, \`apps/desktop\` paths) once real code replaces empty files.

### Acceptance Criteria
- Lint, unit tests, Linux package build (\`.deb\` / \`.AppImage\`), and sync job stay green with the monorepo code." \
  "ci-cd,haute" \
  "$ME"

create_issue \
  "[CI-04] Test Linux package installation (.deb / .AppImage) on Ubuntu" \
  "### Goal
Download the \`.deb\` and \`.AppImage\` artifacts built by CI, install and run them on Ubuntu, and verify \`mpv\` integration.

### Acceptance Criteria
- Both packaged formats launch cleanly on Ubuntu and connect to the server + \`mpv\`." \
  "ci-cd,haute" \
  "$ME"

create_issue \
  "[TST-03] Verify CI lint/build and rehearse full end-to-end demo" \
  "### Goal
Ensure zero lint/build errors in CI and rehearse the full flow: 24/7 server -> app sync -> offline mode -> \`mpv\` playback -> paired web remote.

### Acceptance Criteria
- Green CI pipeline and full end-to-end rehearsal completed before Suivi #2 review." \
  "tests,critique" \
  "$ME,$PARTNER"

echo "Done! All 16 issues created."