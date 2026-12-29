import { forceAppUpdate } from '../js/ui/settings.js';
import { getCsvContent, uploadFile, syncCloudDataInBackground } from '../js/services/storage.js';
import { state } from '../js/core/state.js';

const fbStorage = require("https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js");

describe('forceAppUpdate', () => {
    const originalAndroid = window.Android;
    const originalCaches = global.caches;

    afterEach(() => {
        window.Android = originalAndroid;
        global.caches = originalCaches;
        localStorage.clear();
        jest.restoreAllMocks();
    });

    it('returns false and skips refresh when Android reports offline', async () => {
        const forceFullRefresh = jest.fn();
        window.Android = { forceFullRefresh, isOnline: jest.fn(() => false) };

        const result = await forceAppUpdate();

        expect(result).toBe(false);
        expect(forceFullRefresh).not.toHaveBeenCalled();
    });

    it('invokes Android.forceFullRefresh when running inside Android WebView', async () => {
        const forceFullRefresh = jest.fn();
        window.Android = { forceFullRefresh };

        await forceAppUpdate();

        expect(forceFullRefresh).toHaveBeenCalledTimes(1);
    });

    it('clears browser Cache Storage when not in Android WebView', async () => {
        delete window.Android;
        const deleteMock = jest.fn().mockResolvedValue(true);
        global.caches = {
            keys: jest.fn().mockResolvedValue(['spendbuddy-v1', 'spendbuddy-v2']),
            delete: deleteMock
        };

        await forceAppUpdate();

        expect(global.caches.keys).toHaveBeenCalledTimes(1);
        expect(deleteMock).toHaveBeenCalledWith('spendbuddy-v1');
        expect(deleteMock).toHaveBeenCalledWith('spendbuddy-v2');
    });

    it('getCsvContent returns cached data immediately without calling Firebase getMetadata', async () => {
        delete window.Android;
        localStorage.setItem('expman_user_email', 'user@example.com');
        localStorage.setItem('expman_cache_2026.csv', 'Date,Amount\n2026-12-01,100');
        localStorage.setItem('expman_hash_2026.csv', 'cached_md5_123');
        state.fileHashes = {};

        const metadataSpy = jest.spyOn(fbStorage, 'getMetadata').mockResolvedValue({ md5Hash: 'cloud_md5' });

        const content = await getCsvContent('2026.csv');

        expect(content).toBe('Date,Amount\n2026-12-01,100');
        expect(state.fileHashes['user@example.com/2026.csv']).toBe('cached_md5_123');
        expect(metadataSpy).not.toHaveBeenCalled();
    });

    it('queues uploadFile behind an in-flight background data refresh to avoid ETag conflicts', async () => {
        const order = [];
        let resolveMetadata;
        const metadataPromise = new Promise(resolve => { resolveMetadata = resolve; });

        localStorage.setItem('expman_user_email', 'user@example.com');
        state.fileHashes = { 'user@example.com/2026.csv': 'old_hash' };
        state.cloudSyncInProgress = false;

        jest.spyOn(fbStorage, 'getMetadata').mockImplementation((fileRef) => {
            if (order.length === 0) {
                order.push('sync_start');
                return metadataPromise.then(() => {
                    order.push('sync_meta_done');
                    return { md5Hash: 'fresh_hash' };
                });
            }
            order.push('upload_verify');
            return Promise.resolve({ md5Hash: 'fresh_hash' });
        });
        jest.spyOn(fbStorage, 'uploadString').mockImplementation(async () => {
            order.push('upload_commit');
            return { metadata: { md5Hash: 'new_hash' } };
        });

        const syncPromise = syncCloudDataInBackground(['2026.csv']);
        const fileRef = { fullPath: 'user@example.com/2026.csv', name: '2026.csv' };
        const uploadPromise = uploadFile(fileRef, 'Date,Amount\n2026-12-02,200');

        // Give microtasks a tick: upload must still be waiting on sync metadata
        await Promise.resolve();
        expect(order).toEqual(['sync_start']);

        // Finish background refresh with the fresh hash
        resolveMetadata();
        await Promise.all([syncPromise, uploadPromise]);

        expect(order.indexOf('sync_meta_done')).toBeLessThan(order.indexOf('upload_verify'));
        expect(order.indexOf('upload_verify')).toBeLessThan(order.indexOf('upload_commit'));
    });
});
