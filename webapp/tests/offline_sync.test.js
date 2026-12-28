import {
    mergeFileContent,
    markFilePending,
    clearFilePending,
    getPendingOfflineFiles,
    updateOfflineBadge,
    saveBaseSnapshot
} from '../js/services/offline_sync.js';
import { uploadFile, syncCloudDataInBackground, forceReleaseSyncLock } from '../js/services/storage.js';
import { storeEncryptionVerifier, verifyPasswordOffline } from '../js/services/encryption_manager.js';
import * as cryptoUtils from '../js/utils/crypto.js';
import { state } from '../js/core/state.js';

const fbStorage = require("https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js");

describe('Offline Mode & 3-Way Merge Sync Engine', () => {
    beforeEach(() => {
        localStorage.clear();
        state.fileHashes = {};
        state.expenses = [];
        state.trash = [];
        document.body.innerHTML = `<div id="offline-badge" class="offline-badge hidden"></div>`;
        Object.defineProperty(navigator, 'onLine', { writable: true, configurable: true, value: true });
    });

    afterEach(() => {
        jest.restoreAllMocks();
        Object.defineProperty(navigator, 'onLine', { writable: true, configurable: true, value: true });
    });

    describe('3-way merge for year transaction CSV (YYYY.csv)', () => {
        const header = 'Date,Amount,Currency,Category,Transaction Mode,Note,Transaction Type,Source,TransactionId,Location,Tag,Deleted';

        it('keeps both local and remote additions and merges non-conflicting field edits', () => {
            const base = [
                header,
                '2026-12-01,100.00,INR,Food,UPI,Lunch,Expense,manual,txn_1,,oldtag,false',
                '2026-12-02,200.00,INR,Travel,Card,Cab,Expense,manual,txn_2,,,false'
            ].join('\n');

            const local = [
                header,
                '2026-12-01,100.00,INR,Food,UPI,Team Lunch,Expense,manual,txn_1,,oldtag,false',
                '2026-12-02,200.00,INR,Travel,Card,Cab,Expense,manual,txn_2,,,false',
                '2026-12-03,50.00,INR,Food,UPI,Tea,Expense,manual,txn_local,,,false'
            ].join('\n');

            const remote = [
                header,
                '2026-12-01,100.00,INR,Food,UPI,Lunch,Expense,manual,txn_1,,newtag,false',
                '2026-12-04,500.00,INR,Shopping,Card,Book,Expense,manual,txn_remote,,,false'
            ].join('\n');

            const merged = mergeFileContent('2026.csv', base, local, remote);

            // Both new additions preserved
            expect(merged).toContain('txn_local');
            expect(merged).toContain('txn_remote');
            // Remote deletion of txn_2 respected (existed in base, removed in remote)
            expect(merged).not.toContain('txn_2');
            // Field-level merge on txn_1: local Note + remote Tag both preserved
            expect(merged).toContain('Team Lunch');
            expect(merged).toContain('newtag');
        });

        it('merges pipe-separated TransactionId edits from both sides', () => {
            const base = [header, '2026-12-01,500.00,INR,Shopping,UPI,Order,Expense,manual,ID_BASE,,,false'].join('\n');
            const local = [header, '2026-12-01,500.00,INR,Shopping,UPI,Order,Expense,manual,ID_BASE|ID_LOCAL,,,false'].join('\n');
            const remote = [header, '2026-12-01,500.00,INR,Shopping,UPI,Order,Expense,manual,ID_BASE|ID_REMOTE,,,false'].join('\n');

            const merged = mergeFileContent('2026.csv', base, local, remote);
            expect(merged).toContain('ID_BASE');
            expect(merged).toContain('ID_LOCAL');
            expect(merged).toContain('ID_REMOTE');
        });

        it('preserves duplicate identical ID-less manual rows during 3-way merge', () => {
            const coffee = '2026-12-01,50.00,INR,Food,UPI,,Expense,manual,,,,false';
            const base = [header, coffee].join('\n');
            const local = [header, coffee, coffee].join('\n');
            const remote = [header, coffee, '2026-12-02,100.00,INR,Food,UPI,Snack,Expense,manual,txn_r,,,false'].join('\n');

            const merged = mergeFileContent('2026.csv', base, local, remote);
            const coffeeMatches = merged.split('\n').filter(line => line === coffee);
            expect(coffeeMatches.length).toBe(2);
            expect(merged).toContain('txn_r');
        });
    });

    describe('3-way merge for scheduled_transaction.csv, balance.csv, location.csv, metadata.csv', () => {
        it('takes max Run Count and latest Last Run Date on scheduled_transaction.csv conflict', () => {
            const h = 'ID,Amount,Category,Note,Run Count,Last Run Date,Next Run Date';
            const base = [h, 's1,1000,Rent,Flat,2,2026-10-01,2026-11-01'].join('\n');
            const local = [h, 's1,1000,Rent,Flat Rent,3,2026-11-01,2026-12-01'].join('\n');
            const remote = [h, 's1,1000,Rent,Flat,4,2026-12-01,2027-01-01'].join('\n');

            const merged = mergeFileContent('scheduled_transaction.csv', base, local, remote);
            expect(merged).toContain('Flat Rent');
            expect(merged).toContain(',4,2026-12-01,2027-01-01');
        });

        it('merges balance.csv additions from both sides by ID', () => {
            const h = 'ID,Date,Account,Type,Amount,Amount Expression';
            const base = [h, 'b1,2026-12-01,HDFC,Bank,10000,'].join('\n');
            const local = [h, 'b1,2026-12-01,HDFC,Bank,12000,', 'b_local,2026-12-02,SBI,Bank,5000,'].join('\n');
            const remote = [h, 'b1,2026-12-01,HDFC,Bank,10000,', 'b_remote,2026-12-02,Cash,Cash,500,'].join('\n');

            const merged = mergeFileContent('balance.csv', base, local, remote);
            expect(merged).toContain('12000');
            expect(merged).toContain('b_local');
            expect(merged).toContain('b_remote');
        });

        it('merges location.csv by tag', () => {
            const h = 'tag,lat,lon,radius';
            const base = [h, 'Home,12.9,77.6,100'].join('\n');
            const local = [h, 'Home,12.9,77.6,100', 'Office,12.8,77.5,200'].join('\n');
            const remote = [h, 'Home,12.9,77.6,100', 'Gym,12.7,77.4,150'].join('\n');

            const merged = mergeFileContent('location.csv', base, local, remote);
            expect(merged).toContain('Office');
            expect(merged).toContain('Gym');
        });

        it('merges metadata.csv union while respecting deletions from base', () => {
            const h = 'Type,Value';
            const base = [h, 'Category,Food', 'Category,OldCat'].join('\n');
            const local = [h, 'Category,Food', 'Category,LocalCat'].join('\n');
            const remote = [h, 'Category,Food', 'Category,OldCat', 'Category,RemoteCat'].join('\n');

            const merged = mergeFileContent('metadata.csv', base, local, remote);
            expect(merged).toContain('Food');
            expect(merged).toContain('LocalCat');
            expect(merged).toContain('RemoteCat');
            expect(merged).not.toContain('OldCat');
        });
    });

    describe('3-way merge for JSON files (activity_history, split_bills, user_settings)', () => {
        it('merges activity_history.json by id and preserves restored=true', () => {
            const local = JSON.stringify([
                { id: 'a1', timestamp: '2026-12-01T10:00:00Z', restored: true },
                { id: 'a_local', timestamp: '2026-12-02T10:00:00Z', restored: false }
            ]);
            const remote = JSON.stringify([
                { id: 'a1', timestamp: '2026-12-01T10:00:00Z', restored: false },
                { id: 'a_remote', timestamp: '2026-12-03T10:00:00Z', restored: false }
            ]);

            const merged = JSON.parse(mergeFileContent('activity_history.json', '', local, remote));
            expect(merged.map(x => x.id)).toEqual(['a_remote', 'a_local', 'a1']);
            expect(merged.find(x => x.id === 'a1').restored).toBe(true);
        });

        it('merges split_bills.json bills by id and unions recentPeople', () => {
            const base = JSON.stringify({ bills: [], recentPeople: ['Alice'] });
            const local = JSON.stringify({ bills: [{ id: 'bill1', updatedAt: 200, name: 'Dinner' }], recentPeople: ['Alice', 'Bob'] });
            const remote = JSON.stringify({ bills: [{ id: 'bill2', updatedAt: 100, name: 'Trip' }], recentPeople: ['Alice', 'Charlie'] });

            const merged = JSON.parse(mergeFileContent('split_bills.json', base, local, remote));
            expect(merged.bills.map(b => b.id).sort()).toEqual(['bill1', 'bill2']);
            expect(merged.recentPeople.sort()).toEqual(['Alice', 'Bob', 'Charlie']);
        });

        it('deep-merges user_settings.json and keywordMappings by id', () => {
            const base = JSON.stringify({ ui: { hideIncome: false, hideTransfer: true }, keywordMappings: [{ id: 'k1', keyword: 'uber' }] });
            const local = JSON.stringify({ ui: { hideIncome: true, hideTransfer: true }, keywordMappings: [{ id: 'k1', keyword: 'uber' }, { id: 'k_local', keyword: 'zomato' }] });
            const remote = JSON.stringify({ ui: { hideIncome: false, hideTransfer: false }, keywordMappings: [{ id: 'k1', keyword: 'uber' }, { id: 'k_remote', keyword: 'swiggy' }] });

            const merged = JSON.parse(mergeFileContent('user_settings.json', base, local, remote));
            expect(merged.ui.hideIncome).toBe(true);
            expect(merged.ui.hideTransfer).toBe(false);
            expect(merged.keywordMappings.map(k => k.id).sort()).toEqual(['k1', 'k_local', 'k_remote']);
        });
    });

    describe('Offline queue, badge, and uploadFile conflict auto-merge', () => {
        it('queues writes offline, saves locally, and shows offline badge with pending count', async () => {
            Object.defineProperty(navigator, 'onLine', { writable: true, configurable: true, value: false });
            const uploadSpy = jest.spyOn(fbStorage, 'uploadString');
            const fileRef = { fullPath: 'u@example.com/2026.csv', name: '2026.csv' };

            await uploadFile(fileRef, 'Date,Amount\n2026-12-01,100');

            expect(uploadSpy).not.toHaveBeenCalled();
            expect(localStorage.getItem('expman_cache_2026.csv')).toContain('2026-12-01,100');
            expect(Object.keys(getPendingOfflineFiles())).toContain('2026.csv');

            const badge = document.getElementById('offline-badge');
            expect(badge.classList.contains('hidden')).toBe(false);
            expect(badge.textContent).toContain('Offline');
            expect(badge.textContent).toContain('1 file');
        });

        it('auto-merges and retries on ETag CONFLICT_DETECTED without throwing or overwriting remote row', async () => {
            const h = 'Date,Amount,Currency,Category,Transaction Mode,Note,Transaction Type,Source,TransactionId,Location,Tag,Deleted';
            const base = [h, '2026-12-01,100.00,INR,Food,UPI,Base,Expense,manual,t1,,,false'].join('\n');
            const local = [h, '2026-12-01,100.00,INR,Food,UPI,Base,Expense,manual,t1,,,false', '2026-12-02,200.00,INR,Food,UPI,Local,Expense,manual,t_local,,,false'].join('\n');
            const remote = [h, '2026-12-01,100.00,INR,Food,UPI,Base,Expense,manual,t1,,,false', '2026-12-03,300.00,INR,Food,UPI,Remote,Expense,manual,t_remote,,,false'].join('\n');

            saveBaseSnapshot('2026.csv', base);
            localStorage.setItem('expman_user_email', 'u@example.com');
            state.fileHashes = { 'u@example.com/2026.csv': 'old_hash' };

            let metaCall = 0;
            jest.spyOn(fbStorage, 'getMetadata').mockImplementation(async () => {
                metaCall++;
                return { md5Hash: 'remote_hash_new' };
            });
            global.TextDecoder = require('util').TextDecoder;
            jest.spyOn(fbStorage, 'getBytes').mockResolvedValue(Buffer.from(remote, 'utf8'));
            const uploadSpy = jest.spyOn(fbStorage, 'uploadString').mockResolvedValue({ metadata: { md5Hash: 'merged_hash' } });

            const fileRef = { fullPath: 'u@example.com/2026.csv', name: '2026.csv' };
            await uploadFile(fileRef, local);

            expect(uploadSpy).toHaveBeenCalledTimes(1);
            const uploadedContent = uploadSpy.mock.calls[0][1];
            expect(uploadedContent).toContain('t_local');
            expect(uploadedContent).toContain('t_remote');
            expect(Object.keys(getPendingOfflineFiles())).toHaveLength(0);
        });

        it('syncCloudDataInBackground does not set cloudSyncInProgress when offline and forceReleaseSyncLock clears stuck locks', async () => {
            Object.defineProperty(navigator, 'onLine', { writable: true, configurable: true, value: false });
            state.cloudSyncInProgress = false;

            await syncCloudDataInBackground(['2026.csv']);
            expect(state.cloudSyncInProgress).toBe(false);

            state.cloudSyncInProgress = true;
            forceReleaseSyncLock();
            expect(state.cloudSyncInProgress).toBe(false);
        });

        it('keeps file pending instead of uploading plaintext when encryption is enabled but locked', async () => {
            Object.defineProperty(navigator, 'onLine', { writable: true, configurable: true, value: true });
            state.encryptionEnabled = true;
            state.encryptionKey = null;
            const uploadSpy = jest.spyOn(fbStorage, 'uploadString');
            const fileRef = { fullPath: 'u@example.com/2026.csv', name: '2026.csv' };

            await uploadFile(fileRef, 'Date,Amount\n2026-12-01,100');

            expect(uploadSpy).not.toHaveBeenCalled();
            expect(Object.keys(getPendingOfflineFiles())).toContain('2026.csv');
            state.encryptionEnabled = false;
        });

        it('verifyPasswordOffline validates via encrypted sentinel and rejects wrong password', async () => {
            jest.spyOn(cryptoUtils, 'deriveKey').mockImplementation(async (pwd) => ({ pwd }));
            jest.spyOn(cryptoUtils, 'encryptData').mockImplementation(async (key, text) => `ENC:${key.pwd}:${text}`);
            jest.spyOn(cryptoUtils, 'decryptData').mockImplementation(async (key, str) => {
                const [, savedPwd, text] = str.split(':');
                if (key.pwd !== savedPwd) throw new Error('OperationError');
                return text;
            });

            await storeEncryptionVerifier({ pwd: 'SecretPassword1!' });
            await expect(verifyPasswordOffline('SecretPassword1!')).resolves.toEqual({ pwd: 'SecretPassword1!' });
            await expect(verifyPasswordOffline('WrongPassword!')).rejects.toThrow('Incorrect password');
        });
    });
});
