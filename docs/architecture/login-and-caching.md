# Initial Login & Caching Architecture

This document explains the initialization, authentication, data caching, and Android WebView asset caching architecture of the application. The system is designed for **zero-wait, instant startup** for returning users by aggressively trusting local caches and performing all network operations asynchronously in the background.

```mermaid
flowchart TD
    Start((App Launch)) --> CheckLocal{Is 'expman_is_logged_in'<br>true?}
    
    %% Optimistic Flow (Zero-Wait)
    CheckLocal -- Yes --> Optimistic[Hide Login UI instantly]
    Optimistic --> Decrypt{Valid cached<br>encryption key?}
    Decrypt -- Yes --> InitApp[initApp: Render UI with Local Cache]
    Decrypt -- No --> PromptPass[Prompt for Encryption Password]
    PromptPass --> InitApp
    
    %% Cold Start Flow
    CheckLocal -- No --> WaitAuth[Wait for Firebase Auth]
    WaitAuth --> ShowLogin[Show Login UI]
    
    %% Background Async Tasks
    InitApp --> BgSync[Background Task:<br>Sync Cloud Data to IndexedDB<br>& Process Scheduled Txns]
    InitApp --> AuthConfirm[Background Task:<br>Confirm Firebase Session]
    
    AuthConfirm -- Session Valid --> Keep[Keep Optimistic UI]
    AuthConfirm -- Session Expired --> Purge[Purge Cache & Show Login UI]
```

---

## 1. App Boot & Optimistic Loading (`startAuthFlow`)

When the application loads, `startAuthFlow()` in [init.js](../../webapp/js/core/init.js) is triggered.
- If `USE_LOCAL_DATA` is enabled in `webapp/config.js`, Firebase is skipped completely and the app boots directly.
- Otherwise, it initializes Firebase Auth and Storage.
- **Optimistic UI:** Before waiting for Firebase Auth to initialize (which requires a network round-trip), the app checks `localStorage` for the `expman_is_logged_in` flag. 
- If `true`, it immediately hides the login screen and proceeds to the decryption flow, providing an instant visual transition.

---

## 2. Signup & End-to-End Encryption Setup

New users can opt into **End-to-End (E2E) Encryption** directly on the signup screen via the `#signup-toggle-encryption` option:
- **Zero-Knowledge Key Derivation**: When checked, `deriveKey(pwd)` in [crypto.js](../../webapp/js/utils/crypto.js) derives an AES-GCM 256-bit encryption key from the user's password using PBKDF2 (SHA-256, 100,000 iterations).
- **Cloud Settings Initialization**: `updateUserSettings({ encryptionEnabled: true })` in [user_settings.js](../../webapp/js/services/user_settings.js) writes `{ encryptionEnabled: true }` to `{email}/user_settings.json` in Firebase Storage while the new user is authenticated.
- **Race-Condition Protection (`isSigningUp`)**: A module flag `isSigningUp` in [init.js](../../webapp/js/core/init.js) prevents `onAuthStateChanged` from prematurely calling `logoutUser()` on the unverified user before `user_settings.json` is committed to cloud storage.
- **Local Resilience & Pending Sync**: `expman_encryption_enabled` is set in `localStorage`. If cloud write is interrupted, `expman_encryption_pending_${email}` acts as a fallback that automatically syncs on the user's first post-verification login.
- **Opt-out Default**: If unchecked, `{ encryptionEnabled: false }` is persisted, and the user can optionally toggle encryption later in Account Settings.

---

## 3. Decryption Flow & Cryptographic Pipeline

```mermaid
flowchart TD
    subgraph KeyDerivation["1. Zero-Knowledge Key Derivation (crypto.js)"]
        Pwd["User Password (from Login or Unlock Overlay)"] --> Salt["Constant Salt: 'expman_secure_salt'"]
        Pwd --> PBKDF2["PBKDF2 (SHA-256, 100,000 iterations)"]
        Salt --> PBKDF2
        PBKDF2 --> Key["CryptoKey: AES-GCM 256-bit"]
        Key --> Memory["state.encryptionKey (In-memory only, never persisted to disk!)"]
    end

    subgraph OfflineStorage["2. Offline Instant Read / Write Tier"]
        Memory --> DecryptLocal["Read Encrypted Records from IndexedDB"]
        DecryptLocal --> DecryptAES["AES-GCM Decrypt (decryptData)"]
        DecryptAES --> PlainState["state.expenses, state.balanceData, state.categories"]
        PlainState --> RenderUI["Instant UI Render (~0ms startup)"]
    end

    subgraph CloudSyncTier["3. Remote Cloud Sync Tier (storage.js)"]
        PlainState --> EncryptAES["AES-GCM Encrypt (encryptData)"]
        EncryptAES --> CipherPayload["Ciphertext + IV (12 bytes) + Auth Tag"]
        CipherPayload --> RemoteUpload["Firebase Storage Upload:<br/>expenses_YYYY.csv, balance.csv"]
        RemoteUpload <--> ETag["ETag & Timestamp Validation<br/>(syncCloudDataInBackground)"]
    end
```

The optimistic load or login flow triggers `checkEncryptionAndUnlock()` from [encryption_manager.js](../../webapp/js/services/encryption_manager.js):
- **Immediate Login**: When logging in with email and password, the login handler derives `state.encryptionKey = await deriveKey(pwd)` immediately. Thus, when `checkEncryptionAndUnlock()` checks `!state.encryptionKey`, it passes without prompting and unlocks instantly.
- **Cached / Optimistic Boot**: If returning via cached session without typing password, it checks if a valid encryption key is present. If not, the user is prompted with `#unlock-overlay` to enter their password to derive the key.
- Upon successful unlock, the core `initApp()` routine is fired.

---

## 4. Instant Local Cache Render (`initApp`)

The `initApp()` function is responsible for assembling the UI using cached data:
- `loadAllCSVs()`, `loadMetadata()`, and `loadScheduledCSV()` are called. These functions query the local **IndexedDB** cache to fetch all financial records instantly.
- The UI is rendered entirely using this offline local data.
- `initSmsFromCache()` is called to instantly populate the Add Entry page and Dashboard with pending SMS/Email transactions from the local storage cache, prior to Android pushing new ones.

---

## 5. Background Sync (`syncCloudDataInBackground`)

Once the UI is fully rendered and interactive, network requests begin strictly in the background:
- `syncCloudDataInBackground()` connects to Firebase Storage.
- It compares the eTags or timestamps of remote files against the local cache.
- If newer data exists on the cloud (e.g., modified from another device), it downloads, decrypts, and updates the local IndexedDB cache, silently re-rendering the UI.
- **Scheduler Execution:** During this sync, it also invokes `processScheduledTransactions()` to evaluate and auto-post any due recurring transactions before saving to the cloud.
- `startBackgroundRefresh()` initializes a 5-minute polling interval to continually sync the local cache with the cloud while the app remains open.

---

## 6. Manual Refresh (Pull-to-Refresh & Settings → App Update)

Users can manually fetch the latest site assets (`html`/`js`/`css`) in two ways:
- **Pull-to-Refresh gesture** ([swipe_navigation.js](../../webapp/js/utils/swipe_navigation.js)): Invokes `window.forceAppUpdate()` (or `window.Android.forceFullRefresh()` on Android) to clear the site cache and reload fresh assets from the server. After reload, fresh cloud data syncs automatically in the background.
- **Standalone `Settings → App Update` section** (`#btn-force-app-update`): Invokes the same `window.forceAppUpdate()` flow.

Data freshness itself is always maintained asynchronously in the background via `syncCloudDataInBackground()`, and any add/update/delete writes made while a background refresh is active are automatically queued behind `activeDataRefreshPromise` in [storage.js](../../webapp/js/services/storage.js) before ETag verification to avoid stale-hash conflicts. For full offline mode, external CDN caching, offline badge, and 3-way merge conflict resolution across all CSV/JSON files, see [offline-mode-and-sync.md](offline-mode-and-sync.md).

---

## 7. Android WebView Web Asset Caching (`SiteCache.java` & `CachedWebViewClient.java`)

To ensure zero latency and offline capability inside the Android APK while allowing web updates to deploy seamlessly without freezing stale assets:

```mermaid
flowchart TD
    Req[WebView Requests URL] --> Intercept{Host == SITE_HOST?}
    Intercept -- No --> Pass[Allow normal network load]
    Intercept -- Yes --> CheckType{Is index.html?}
    
    CheckType -- Yes --> ETagCheck[Conditional GET with If-None-Match]
    ETagCheck -- 304 Not Modified --> ServeHtmlCache[Serve cached index.html ~40ms]
    ETagCheck -- 200 OK New Content --> DetectChange{index.html changed?}
    DetectChange -- Yes --> Invalidate[Clear stale .js/.css from site_cache]
    Invalidate --> SaveHtml[Save new index.html & ETag]
    SaveHtml --> ServeHtmlNew[Serve new index.html]
    ETagCheck -- Offline / Error --> ServeHtmlCache
    
    CheckType -- No (JS/CSS) --> CheckDisk{File exists in site_cache?}
    CheckDisk -- Yes --> ServeDisk[Serve cached asset immediately]
    CheckDisk -- No --> FetchDisk[Download, write to site_cache, and serve]
```

### 7.1 Key Asset Caching Principles:
1. **Cache-First Instant Startup (`SiteCache.getOrFetch`)**:
   - On startup, `MainActivity` loads `AppConfig.WEB_URL` immediately using `WebSettings.LOAD_DEFAULT` with **zero blocking network revalidation** on `index.html`.
   - `SiteCache.getOrFetch()` returns any cached file (including `index.html`, JS, and CSS) directly from `site_cache/` disk storage, giving instant offline-first startup.
   - Cache busters on assets (e.g. `app.js?v=434`) are encoded into cache keys (e.g. `app_v_434.js`) to guarantee version isolation.
2. **Manual Full Refresh ("Update App" in Settings & Pull-to-Refresh)**:
   - Located in the standalone `Settings → App Update` section (`#btn-force-app-update`), calling `window.forceAppUpdate()`.
   - Also triggered by pull-to-refresh on mobile/touch devices.
   - On Android, it invokes `window.Android.forceFullRefresh()` ([WebAppInterface.java](../../spendbuddy-android-app/app/src/main/java/com/rakeshmalik/expenseiq/webview/WebAppInterface.java) → [MainActivity.java](../../spendbuddy-android-app/app/src/main/java/com/rakeshmalik/expenseiq/MainActivity.java)), which clears `SiteCache`, clears Chromium's internal cache (`webView.clearCache(true)`), and reloads the site directly from the server with `WebSettings.LOAD_NO_CACHE`. Subsequent startups return to cache-first mode.
   - On web browsers, it clears Cache Storage, unregisters any service workers, and reloads with a `_refresh` cache-busting parameter.
3. **`WIPE_CACHE_ON_STARTUP` Flag**:
   - Located in [AppConfig.java](../../spendbuddy-android-app/app/src/main/java/com/rakeshmalik/expenseiq/AppConfig.java).
   - **Must remain `false` in production**.
   - It is strictly a developer troubleshooting tool to force a one-time wipe of `site_cache`, `sms_cache_json`, and `expman_sms_*` approval keys. Keeping it `true` permanently will cause approved/discarded transactions to reset on every launch.

---

## 8. Late Auth Confirmation

Eventually, the Firebase `onAuthStateChanged` callback fires:
- **Success:** If the optimistic load was correct (the user has a valid Firebase session), it simply updates the UI with the user's email (e.g., in the sidebar).
- **Failure:** If the session is invalid or expired (meaning the `onAuthStateChanged` returns a `null` user), the app detects that the optimistic load was a false positive. It immediately purges all `expman_*` keys from `localStorage` and reloads the page to safely present the login screen.
