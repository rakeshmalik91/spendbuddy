# Offline Mode, Full Caching & 3-Way Merge Sync Architecture

## Overview
SpendBuddy is engineered to be **fully usable offline** on Android (and resilient offline in web browsers). All site assets and user data are served directly from local cache on boot, all CRUD operations succeed offline and persist across restarts, and returning online automatically reconciles every CSV and JSON file via **3-way merge** so ETag mismatches never block updates or overwrite edits from other devices.

```mermaid
flowchart TD
    Boot[App Launch] --> Cache[Serve HTML/JS/CSS/SDK/Fonts from SiteCache<br/>Serve CSV/JSON data from local cache]
    Cache --> Ready[Instant UI Ready]
    Ready --> Net{Online?}
    Net -- No --> Badge["Show Offline Badge<br/>(with pending count)"]
    Badge --> LocalOp[User Add/Edit/Delete/Restore]
    LocalOp --> SaveLocal[Write local cache immediately<br/>& mark file pending]
    Net -- Yes --> Flush[Flush pending offline queue first]
    Flush --> BgSync[syncCloudDataInBackground]
    BgSync --> Merge{ETag mismatch on upload?}
    Merge -- Yes --> ThreeWay["3-Way Merge (base vs local vs remote)<br/>Retry upload with fresh ETag"]
    Merge -- No --> Commit[Commit & update base snapshot + hash]
```

---

## 1. Complete Android Asset Caching (`CachedWebViewClient.java` & `SiteCache.java`)

- **Cached Hosts**:
  - Primary app shell: `spendbuddy.web.app`, `www.spendbuddy.web.app`, `spendbuddy.firebaseapp.com`.
  - Static external dependencies required for offline boot: `www.gstatic.com` (Firebase JS SDK ES modules), `fonts.googleapis.com` / `fonts.gstatic.com` (Inter font), `unpkg.com` (Leaflet), `cdn.jsdelivr.net`.
  - Dynamic API/auth/storage endpoints (`firebasestorage.googleapis.com`, `identitytoolkit.googleapis.com`, `securetoken.googleapis.com`, `googleapis.com`, `accounts.google.com`) are **never** intercepted.
- **Collision-Free Keys**: External host files are prefixed with `ext_<host>_` and query parameters (such as `?v=436`) are encoded into the filename.
- **MIME Type Support**: `SiteCache.getMimeType()` properly resolves `.js`/`.mjs`, `.css`/`css`/`css2`, `.woff2`, `.woff`, and `.ttf`.
- **Safe Manual Refresh (`forceFullRefresh`)**:
  - Both Android (`MainActivity.forceFullRefresh()`) and web (`settings.js:forceAppUpdate()`) verify network connectivity **before** clearing any cache.
  - While offline, manual refresh refuses to wipe cached files and displays a warning toast/notification so the working offline app is never broken.

---

## 2. Offline Status Badge (`#offline-badge`)

- Rendered inside `#toast-container` alongside `#sync-indicator` ([index.html](../../webapp/index.html), [toasts.css](../../webapp/css/components/toasts.css)).
- Controlled by `updateOfflineBadge()` in [offline_sync.js](../../webapp/js/services/offline_sync.js):
  - **Offline, 0 pending**: `📡 Offline` (amber pill).
  - **Offline, N pending**: `📡 Offline · N file(s)` (amber pill).
  - **Online, N pending syncing**: `⏳ Syncing N file(s)` (blue pill).
  - **Online, 0 pending**: hidden.

---

## 3. Unified Write Pipeline & Offline Queue (`storage.js` + `offline_sync.js`)

All persistent writers across SpendBuddy route through `uploadFile(fileRef, content)` in [storage.js](../../webapp/js/services/storage.js):

| File | Writer | Merge Strategy |
| :--- | :--- | :--- |
| `YYYY.csv` | `saveYearCSV`, `bulkUpdateCSVs` | 3-way merge by `TransactionId` (fallback composite key); field-level merge; pipe-separated `TransactionId` union |
| `scheduled_transaction.csv` | `saveScheduledCSV` | 3-way merge by `ID`; `max(Run Count)`; latest `Last/Next Run Date` |
| `balance.csv` | `saveBalanceCSV` | 3-way merge by `ID` (fallback `Date|Account|Type`) |
| `location.csv` | `saveLocationCSV` | 3-way merge by `tag` |
| `metadata.csv` | `saveMetadataCSV` | Union of additions; respects deletions from `base` on either side |
| `activity_history.json` | `saveActivityHistory` | Union by `id`; preserves `restored: true`; sorted descending by `timestamp` (capped at 2000) |
| `split_bills.json` | `saveSplitBills` | 3-way merge of `bills` by `id` (newer `updatedAt` wins); deduplicated union of `recentPeople` |
| `user_settings.json` | `saveUserSettings` | Deep 3-way object merge; `keywordMappings` merged by `id` |

### Key Guarantees
1. **Local-First Durability**: Every write saves to local cache immediately before any network call.
2. **Offline Queue**: When offline (or if a network error interrupts an upload), the filename is recorded in `expman_offline_pending_queue` (`localStorage`) and the write returns cleanly without throwing.
3. **Reconnect Flush**: `window` `'online'` listener and `syncCloudDataInBackground()` flush queued offline files **before** pulling remote updates, so remote pulls never overwrite local uncommitted edits.
4. **Zero Blocking Conflicts**: When `verifyFileHashBeforeUpload()` throws `CONFLICT_DETECTED`, `uploadFile()` fetches the latest remote version, runs `mergeFileContent(filename, base, local, remote)`, updates both local cache and in-memory state, and retries against the fresh ETag (up to 3 attempts).
5. **Base Snapshots**: Last-known-synced content is saved via `saveBaseSnapshot(filename, content)` (`__base_<filename>` on Android, `expman_base_<filename>` on web) so true 3-way diffing can distinguish local additions from remote deletions.

---

## 4. Complete Offline Support Matrix (All Entities & Operations)

### 4.1 All Transaction (`YYYY.csv`) Add / Edit / Delete Sources (Verified)

Every transaction write path routes through `saveYearCSV()` → `uploadFile()` (except `bulkUpdateCSVs`, which uses `uploadFile()` directly):

| Source / Entry Point | Action(s) | File & Line | Offline Status |
| :--- | :--- | :--- | :--- |
| **Add / Edit Transaction Form** | Add, Edit (incl. cross-year date change) | `webapp/js/ui/form.js` (`L1046–L1125`) | ✅ Supported |
| **Inline Quick Edit (Desktop Table)** | Edit amount, category, note | `webapp/js/ui/transactions.js` (`L106`) | ✅ Supported |
| **Dashboard Quick Add Template** | Add from instant template | `webapp/js/ui/dashboard.js` (`L719`) | ✅ Supported |
| **Dashboard SMS/Email Quick Add Card** | Add single SMS/Email txn | `webapp/js/ui/dashboard.js` (`L770`) | ✅ Supported |
| **SMS/Email Approval Modal** | Bulk approve pending SMS/Email txns | `webapp/js/ui/sms_approval.js` (`L630`) | ✅ Supported |
| **SMS/Email Auto-Enrichment** | Append secondary source / `txnId` to existing txn | `webapp/js/ui/sms_approval.js` (`L422`) | ✅ Supported (queues via `uploadFile`) |
| **One-Click Refund Generator (`↩️`)** | Create & link refund entry | `webapp/js/ui/form.js` (`L1597`) | ✅ Supported |
| **Refund Linking Modal (`🔗`)** | Link / unlink refund ↔ expense (multi-year) | `webapp/js/ui/refund_linking_modal.js` (`L359`) | ✅ Supported |
| **Batch Update Modal (Desktop)** | Bulk edit category, mode, type, tag, location | `webapp/js/ui/batch_update.js` (`L512`) | ✅ Supported |
| **Single Delete (`🗑️`)** | Soft-delete (move to trash) | `webapp/js/ui/modal.js` (`L131`) | ✅ Supported |
| **Bulk Delete / Delete Linked Refund(s)** | Soft-delete multiple txns | `webapp/js/ui/modal.js` (`L170`) | ✅ Supported |
| **Activity History Restore** | Restore trashed txn to active list | `webapp/js/services/activity.js` (`L91`) | ✅ Supported |
| **Activity History Permanent Delete** | Permanently remove trashed txn | `webapp/js/services/activity.js` (`L111`) | ✅ Supported |
| **Keyword Mappings Batch Run** | Re-apply keyword rule across loaded txns | `webapp/js/ui/keyword_mappings.js` (`L444`) | ✅ Supported |
| **Scheduled Txn Execution** | Auto-post / approve due recurring txns | `webapp/js/ui/scheduled_approval.js` (`L122`) | ⚠️ Auto-run deferred until online; manual approval queues via `uploadFile` |
| **Category / Mode Rename Migration** | Update matching rows in `YYYY.csv` | `webapp/js/ui/form.js` (`bulkUpdateCSVs`, `L319`) | ⚠️ Loaded years only (unloaded years need `listAll()`) |
| **Trash Retention Auto-Cleanup** | Permanently purge expired trashed txns | `webapp/js/services/activity.js` (`L157`) | ⚠️ Deferred until online sync settles |

### 4.2 Other Entities (Fully Supported Offline)

| Entity | File | Supported Operations Offline | Verified Save Path |
| :--- | :--- | :--- | :--- |
| **Transactions & Trash** | `YYYY.csv` | Add, Edit, Inline Quick-Edit, Delete (move to trash), Bulk Delete, Batch Update, Generate Refund, Link/Unlink Refunds, Approve SMS/Email Txns, Restore from Trash, Permanent Delete from Trash | `saveYearCSV()` → `uploadFile()` |
| **Scheduled Transactions** | `scheduled_transaction.csv` | Add, Edit, Inline Quick-Edit, Enable/Disable Toggle, Delete, Restore | `saveScheduledCSV()` → `uploadFile()` |
| **Balance Tracker** | `balance.csv` | Add, Edit, Delete balances (all 6 save sites in `balance.js`) | `saveBalanceCSV()` → `uploadFile()` |
| **Categories & Txn Modes** | `metadata.csv` | Add, Rename, Reorder (drag-and-drop), Delete (loaded years migrated via `bulkUpdateCSVs` offline fallback) | `saveMetadataCSV()` → `uploadFile()` |
| **Locations** | `location.csv` | Add, Edit, Delete saved locations | `saveLocationCSV()` → `uploadFile()` |
| **Activity History** | `activity_history.json` | Record new activity, View cached history, Restore trashed txn/schedule, Permanent Delete entry | `saveActivityHistory()` → `uploadFile()` |
| **Split Tool** | `split_bills.json` | Add Bill, Edit Bill, Delete Bill (soft), Restore Bill, Permanent Delete Bill | `saveSplitBills()` → `uploadFile()` |
| **User Settings** | `user_settings.json` | Hide Income/Investment/Transfer/Amounts, Merge Refunds toggle, Auto-Tagging tag/enable toggle, Google Drive preferences | `updateUserSettings()` → `uploadFile()` |
| **Keyword Mappings** | `user_settings.json` | Add, Edit, Enable/Disable Toggle, Delete keyword mapping rules | `updateUserSettings()` → `uploadFile()` |
| **Android Local SMS Scan** | Local cache | Scanning device SMS inbox (no internet required); approval saves to `YYYY.csv` offline | `SmsProcessor` → `expman_sms_txn_cache` |

### ⚠️ Partially Supported / Conditional Offline

| Feature | Behavior Offline | Reason |
| :--- | :--- | :--- |
| **Category/Mode Rename Migration (`bulkUpdateCSVs`)** | Updates **already-loaded** year CSVs locally and queues them for sync | Unloaded historical years require Firebase `listAll()` |
| **Viewing Historical Years (`YYYY.csv`)** | Works for any year **already cached** locally | Uncached past years require downloading from Firebase Storage |
| **Scheduled Auto-Execution (`processScheduledTransactions`)** | Deferred until back online | Intentionally guarded with `isOnline()` so cloud ETags stay consistent across devices |
| **Manual Trash/Activity Retention Cleanup** | Skipped during offline sync; runs automatically after reconnect | Deferred to avoid unverified cleanup against stale remote state |

### ❌ Not Supported Offline (Online-Only)

| Feature | File / Service | Reason |
| :--- | :--- | :--- |
| **Login, Sign Up, Password Reset, Email Verification, Account Deletion** | `auth.js` | Requires live Firebase Auth server |
| **Initial First-Time Install / Cold Cache** | `SiteCache` / `CachedWebViewClient` | First load must download HTML/JS/CSS, Firebase SDK, and data once |
| **App Update / Hard Refresh (`forceFullRefresh` / `forceAppUpdate`)** | `MainActivity.java` / `settings.js` | Intentionally blocked while offline to avoid wiping the working cached app |
| **Google Drive Backup, Connect & Retention Cleanup** | `google_drive.js` | Requires Google Identity Services OAuth and Drive REST API v3 |
| **Gmail IMAP Email Scan / Sync** | `gmail.js` / `EmailProcessor.java` | Requires live IMAP connection to Gmail |
| **Enable/Disable Encryption / Change Encryption Password** | `encryption_manager.js` / `reEncryptAllCloudData` | Calls `listAll()` + `getDownloadURL()` + `uploadString()` across all cloud files atomically |
| **ZIP Export (`exportAllDataAsZip`) & ZIP Restore (`restoreDataFromZip`)** | `export.js` | Calls `listAll()` + `getDownloadURL()` for export and direct `uploadString()` for `user_settings.json` restore |
| **Map Tiles & Reverse Geocoding** | Leaflet / Nominatim | Live external map/geocoding services are not cached |

---

## 5. 3-Way Merge Mechanics & Known Risks

### 5.1 How Conflict Resolution Executes
1. **Three snapshots per file** ([offline_sync.js](../../webapp/js/services/offline_sync.js)):
   - **Base** (`expman_base_<file>` / `__base_<file>`): last-known-synced content saved after every clean cloud fetch or successful upload.
   - **Local** (`expman_cache_<file>`): current device state including offline edits.
   - **Remote**: latest file downloaded from Firebase Storage when an ETag mismatch occurs.
2. **Reconnect order**: On the `'online'` event and at the start of `syncCloudDataInBackground()`, `flushPendingOfflineUploads()` pushes queued local files **before** pulling remote updates so remote pulls never overwrite uncommitted local edits.
3. **Conflict retry loop** ([storage.js](../../webapp/js/services/storage.js)):
   - `verifyFileHashBeforeUpload()` compares local `md5Hash` against Firebase metadata.
   - On `CONFLICT_DETECTED`, `uploadFile()` downloads the remote copy, runs `mergeFileContent(filename, base, local, remote)`, persists the merged result to local cache + in-memory state, and retries against the fresh ETag (up to 3 attempts).
   - If the remote copy cannot be downloaded, the previous hash is restored and the upload aborts rather than blind-overwriting cloud data.

### 5.2 Record & Field-Level Resolution Rules
- **Additions**: any record present in Local or Remote that was not in Base is kept.
- **Deletions**: any record present in Base that is missing from either Local or Remote is dropped.
- **Non-conflicting edits**: field-level 3-way merge keeps whichever side changed each field.
- **Same-field conflicts**:
  - `TransactionId`: pipe-separated union of both sets.
  - `scheduled_transaction.csv`: `max(Run Count)`, latest `Last Run Date` / `Next Run Date`.
  - `activity_history.json`: union by `id`, `restored = local.restored || remote.restored`.
  - `split_bills.json`: newer `updatedAt` wins per bill; deduplicated union of `recentPeople`.
  - `user_settings.json`: deep 3-way object merge; `keywordMappings` merged by `id`.
  - Other scalar fields: local edit wins.

### 5.3 Known Risks & Edge Cases
| Risk | Cause | Impact / Mitigation |
| :--- | :--- | :--- |
| **Duplicate ID-less rows** | Rows in `YYYY.csv` without a `TransactionId` fall back to composite key `Date\|Amount\|Note\|Category\|Mode\|Type\|Source` | Editing `Note` or `Amount` on an ID-less row offline during a conflict can look like delete + add and duplicate the row. |
| **Prepending a pipe-separated `TransactionId`** | `getRecordKeyForFile()` uses only the **first** token (`txnId.split('\|')[0]`) | Changing `OLD` → `NEW\|OLD` changes the key; always append (`OLD\|NEW`). |
| **Missing base snapshot** | `expman_base_<file>` is absent (e.g., cache wiped before any online sync) | Falls back to 2-way union; a deletion on one device may resurrect during that merge. |
| **Same-field simultaneous edits** | CSV rows have no per-field timestamps | If both devices change the same field offline, the syncing device's local value wins. |
| **Whole-bill conflict in `split_bills.json`** | Conflicting edits to the same bill compare `updatedAt` at bill level | Concurrent edits to different participants of the same bill keep only the newer copy. |
| **Hard delete vs. edit** | Permanent purge removes the row completely | If the row existed in Base, permanent deletion wins over an offline edit. Soft deletes (`Deleted=true`) safely merge fields. |
| **Locked encryption key** | E2E encryption enabled while `state.encryptionKey` is unavailable | Conflict merge/sync pauses until the key is unlocked. |
| **Retry cap (3 attempts)** | Continuous simultaneous writes from multiple devices | After 3 failed attempts, the upload aborts and stays queued for the next sync cycle. |

---

## 6. Offline Edge-Case Audit Log (Critical & Secondary)

### 🔴 Critical Issues

| # | Issue | Root Cause | Resolution / Status |
| :--- | :--- | :--- | :--- |
| **1** | **Reconnect sync deadlock** | `syncCloudDataInBackground()` created `activeDataRefreshPromise` before calling `flushPendingOfflineUploads()`, which called `uploadFile()` and awaited `activeDataRefreshPromise`. | ✅ **Fixed** (`storage.js`): `flushPendingOfflineUploads()` now runs **before** creating `activeDataRefreshPromise`. |
| **2** | **`onAuthStateChanged(null)` wipes offline data** | When Firebase Auth failed to refresh a token offline and emitted `user === null`, `init.js` ran `clearExpmanStorage(); location.reload();`, destroying queued offline edits and local cache. | ✅ **Fixed** (`init.js`): Skips `clearExpmanStorage()` and reload whenever `navigator.onLine === false` or `Android.isOnline() === false`. |
| **3** | **Encrypted accounts cannot unlock offline** | `setupUnlockForm()` called `await verifyPassword(pwd)` (network Firebase Auth check) before deriving the local AES-GCM key. | ✅ **Fixed** (`encryption_manager.js`): Stores an encrypted sentinel (`expman_enc_verifier`) on online unlock/toggle/password change; offline unlock verifies via AES-GCM decryption (with fallback to cached `ENC:` files). |
| **4** | **Plaintext upload when encryption is locked** | Local cache stores plaintext; if `flushPendingOfflineUploads()` ran while `state.encryptionEnabled && !state.encryptionKey`, `uploadFile()` would have uploaded unencrypted data. | ✅ **Fixed** (`storage.js`): `uploadFile()` keeps files queued locally whenever `state.encryptionEnabled && !state.encryptionKey`. |
| **5** | **`forceFullRefresh()` can brick cache on dead Wi-Fi / captive portal** | `MainActivity.isNetworkAvailable()` only checked `NET_CAPABILITY_INTERNET`, not `NET_CAPABILITY_VALIDATED`, and cleared `SiteCache` before verifying server reachability. | ✅ **Fixed** (`MainActivity.java`): Requires `NET_CAPABILITY_VALIDATED` **and** confirms `GET <targetUrl>/index.html` returns HTTP 2xx before wiping `SiteCache` or WebView cache; resets loader & pull-to-refresh spinner on failure. |

### 🟡 Secondary Edge Cases

| # | Issue | Impact | Status / Mitigation |
| :--- | :--- | :--- | :--- |
| **6** | **Identical ID-less manual rows collapse during 3-way merge** | Two identical expenses on the same day without a `TransactionId` share the same composite key in `new Map(...)`, dropping one on conflict merge. | ✅ **Fixed** (`offline_sync.js`): `indexRowsWithUniqueKeys()` suffixes duplicate composite keys within the same file (`#2`, `#3`, ...) so all identical ID-less rows survive merge. |
| **7** | **Missing `,Deleted` header in `scheduled_transaction.csv`** | Header has 22 columns while rows emit 23 (ending with `deleted`), so PapaParse places the 23rd value in `__parsed_extra` during CSV round-trips. | ✅ **Fixed** (`storage.js`): Added `,Deleted` to the `scheduled_transaction.csv` header in `saveScheduledCSV()`. |
| **8** | **Google Drive auto-backup runs on offline boot** | `checkAndTriggerAutoBackup()` executes on offline launch and records a bogus `LAST_ERROR` in `localStorage`. | ✅ **Fixed** (`init.js` & `google_drive.js`): Guarded `checkAndTriggerAutoBackup()` with `isOnline()`. |
| **9** | **Uncached historical years / `bulkUpdateCSVs` partial migration** | Renaming a category or mode offline migrates only already-loaded year CSVs; unloaded past years stay unchanged until migrated online. | ℹ️ **By Design**: Unloaded years require Firebase `listAll()`. |
| **10** | **Firebase Auth iframe & external map tiles** | `expense-manager-iq.firebaseapp.com/__/auth/iframe.js`, Leaflet tiles, and Nominatim reverse geocoding are not cached in `SiteCache`. | ℹ️ **By Design**: Non-blocking offline after Critical #2 is fixed; map tiles and geocoding remain online-only. |

