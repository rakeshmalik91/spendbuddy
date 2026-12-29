import { state } from '../js/core/state.js';
import { syncCloudDataInBackground } from '../js/services/storage.js';
import { renderActivityHistoryList } from '../js/ui/activity.js';

const fbStorage = require("https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js");

describe('Activity History Live Sync & Refresh', () => {
    beforeEach(() => {
        localStorage.clear();
        localStorage.setItem('expman_user_email', 'user@example.com');
        state.activityHistory = [];
        state.activityLoaded = false;
        state.fileHashes = {};
        state.expenses = [];
        state.trash = [];
        state.cloudSyncInProgress = false;
        state.loadedYears = new Set([2026]);
        document.body.innerHTML = `
            <section id="view-activity" class="view active">
                <div id="activity-history-list"></div>
            </section>
        `;
        Object.defineProperty(navigator, 'onLine', { writable: true, configurable: true, value: true });
        global.TextDecoder = require('util').TextDecoder;
        global.Papa = { parse: jest.fn(() => ({ data: [] })) };
    });

    afterEach(() => {
        jest.restoreAllMocks();
        Object.defineProperty(navigator, 'onLine', { writable: true, configurable: true, value: true });
    });

    it('default syncCloudDataInBackground refreshes already-loaded activity_history.json', async () => {
        state.activityLoaded = true;
        state.activityHistory = [
            { id: 'old-1', timestamp: '2026-12-28T01:00:00.000Z', action: 'added', type: 'txn', source: 'manual', title: 'Old Entry', amount: 100 }
        ];
        state.fileHashes['user@example.com/activity_history.json'] = 'old-activity-hash';

        const latestCloudHistory = [
            { id: 'new-2', timestamp: '2026-12-29T03:00:00.000Z', action: 'added', type: 'txn', source: 'manual', title: 'Latest Entry', amount: 250 },
            { id: 'old-1', timestamp: '2026-12-28T01:00:00.000Z', action: 'added', type: 'txn', source: 'manual', title: 'Old Entry', amount: 100 }
        ];

        jest.spyOn(fbStorage, 'getMetadata').mockImplementation(async (fileRef) => {
            if (fileRef.fullPath.endsWith('/activity_history.json')) {
                return { md5Hash: 'new-activity-hash' };
            }
            return { md5Hash: 'unchanged-hash' };
        });
        jest.spyOn(fbStorage, 'getBytes').mockImplementation(async (fileRef) => {
            if (fileRef.fullPath.endsWith('/activity_history.json')) {
                return Buffer.from(JSON.stringify(latestCloudHistory), 'utf8');
            }
            return Buffer.from('', 'utf8');
        });

        await syncCloudDataInBackground();

        expect(state.activityLoaded).toBe(true);
        expect(state.activityHistory.map(a => a.id)).toEqual(['new-2', 'old-1']);

        renderActivityHistoryList();
        const text = document.getElementById('activity-history-list').textContent;
        expect(text).toContain('Latest Entry');
        expect(text).toContain('Old Entry');
    });

    it('preserves already-loaded activityHistory if a forced load returns empty', async () => {
        const { loadActivityHistory } = require('../js/services/activity.js');
        state.activityLoaded = true;
        state.activityHistory = [
            { id: 'keep-1', timestamp: '2026-12-28T01:00:00.000Z', action: 'added', type: 'txn', source: 'manual', title: 'Keep Me', amount: 50 }
        ];

        jest.spyOn(fbStorage, 'getMetadata').mockResolvedValue({ md5Hash: 'hash-1' });
        jest.spyOn(fbStorage, 'getBytes').mockResolvedValue(Buffer.from('', 'utf8'));

        const result = await loadActivityHistory(true);
        expect(result.map(a => a.id)).toEqual(['keep-1']);
        expect(state.activityHistory.map(a => a.id)).toEqual(['keep-1']);
    });
});
