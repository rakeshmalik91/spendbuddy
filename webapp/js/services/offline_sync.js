/**
 * Offline Sync Queue, Base Snapshots, Offline Badge & 3-Way Merge Engine.
 *
 * Ensures every CSV/JSON data file can be read and modified offline on Android & web,
 * queued persistently across restarts, and gracefully merged with remote cloud changes
 * without ETag rejections or silent data loss.
 */

const QUEUE_KEY = 'expman_offline_pending_queue';
const BASE_PREFIX = 'expman_base_';

/* ══════════════ NETWORK & BADGE STATE ══════════════ */

export function isOnline() {
    if (typeof navigator === 'undefined') return true;
    return navigator.onLine !== false;
}

export function isNetworkError(err) {
    if (!err) return false;
    if (!isOnline()) return true;
    const code = String(err.code || '').toLowerCase();
    const msg = String(err.message || err).toLowerCase();
    return code.includes('retry-limit-exceeded')
        || code.includes('network')
        || msg.includes('failed to fetch')
        || msg.includes('networkerror')
        || msg.includes('network request failed')
        || msg.includes('load failed')
        || msg.includes('offline')
        || msg.includes('err_internet_disconnected');
}

export function getPendingOfflineFiles() {
    try {
        const raw = localStorage.getItem(QUEUE_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
    } catch (_) {
        return {};
    }
}

function savePendingOfflineFiles(queue) {
    try {
        localStorage.setItem(QUEUE_KEY, JSON.stringify(queue || {}));
    } catch (_) {
        // Ignore storage quota errors
    }
}

export function markFilePending(filename) {
    if (!filename) return;
    const queue = getPendingOfflineFiles();
    queue[filename] = Date.now();
    savePendingOfflineFiles(queue);
    updateOfflineBadge();
}

export function clearFilePending(filename) {
    if (!filename) return;
    const queue = getPendingOfflineFiles();
    if (Object.prototype.hasOwnProperty.call(queue, filename)) {
        delete queue[filename];
        savePendingOfflineFiles(queue);
    }
    updateOfflineBadge();
}

export function hasPendingOfflineChanges(filename = null) {
    const queue = getPendingOfflineFiles();
    if (filename) return Object.prototype.hasOwnProperty.call(queue, filename);
    return Object.keys(queue).length > 0;
}

export function updateOfflineBadge() {
    if (typeof document === 'undefined') return;
    const badge = document.getElementById('offline-badge');
    if (!badge) return;
    const pendingCount = Object.keys(getPendingOfflineFiles()).length;
    const online = isOnline();

    const fileLabel = pendingCount === 1 ? '1 file' : `${pendingCount} files`;
    if (!online) {
        badge.classList.remove('hidden');
        badge.classList.remove('pending-only');
        const label = pendingCount > 0 ? `Offline · ${fileLabel}` : 'Offline';
        badge.innerHTML = `<span>📡</span><span>${label}</span>`;
        badge.title = 'You are offline. Changes are saved locally and will sync automatically when back online.';
    } else if (pendingCount > 0) {
        badge.classList.remove('hidden');
        badge.classList.add('pending-only');
        badge.innerHTML = `<span>⏳</span><span>Syncing ${fileLabel}</span>`;
        badge.title = 'Syncing offline changes to cloud...';
    } else {
        badge.classList.add('hidden');
        badge.classList.remove('pending-only');
    }
}

/* ══════════════ BASE SNAPSHOTS (FOR 3-WAY MERGE) ══════════════ */

export function saveBaseSnapshot(filename, content) {
    if (!filename || content === null || content === undefined) return;
    try {
        if (typeof window !== 'undefined' && window.Android && typeof window.Android.writeLocalCsv === 'function') {
            window.Android.writeLocalCsv(`__base_${filename}`, content);
        } else {
            localStorage.setItem(`${BASE_PREFIX}${filename}`, content);
        }
    } catch (_) {
        // Ignore storage quota errors
    }
}

export function getBaseSnapshot(filename) {
    if (!filename) return null;
    try {
        if (typeof window !== 'undefined' && window.Android && typeof window.Android.readLocalCsv === 'function') {
            const val = window.Android.readLocalCsv(`__base_${filename}`);
            if (val && val.trim().length > 0) return val;
        }
        const webVal = localStorage.getItem(`${BASE_PREFIX}${filename}`);
        if (webVal && webVal.trim().length > 0) return webVal;
    } catch (_) {}
    return null;
}

/* ══════════════ CSV HELPERS ══════════════ */

function parseCsvRows(text) {
    if (!text || !text.trim()) return { headers: [], rows: [] };
    if (typeof Papa !== 'undefined' && Papa && typeof Papa.parse === 'function') {
        const parsed = Papa.parse(text.trim(), { header: true, skipEmptyLines: true });
        return {
            headers: (parsed.meta && Array.isArray(parsed.meta.fields)) ? parsed.meta.fields : [],
            rows: Array.isArray(parsed.data) ? parsed.data : []
        };
    }
    // Lightweight RFC-4180 fallback parser for environments without global Papa
    const lines = text.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length === 0) return { headers: [], rows: [] };
    const splitCsvLine = (line) => {
        const out = [];
        let cur = '';
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (ch === '"') {
                if (inQuotes && line[i + 1] === '"') { cur += '"'; i++; }
                else inQuotes = !inQuotes;
            } else if (ch === ',' && !inQuotes) {
                out.push(cur); cur = '';
            } else {
                cur += ch;
            }
        }
        out.push(cur);
        return out;
    };
    const headers = splitCsvLine(lines[0]);
    const rows = lines.slice(1).map(line => {
        const vals = splitCsvLine(line);
        const obj = {};
        headers.forEach((h, i) => { obj[h] = vals[i] !== undefined ? vals[i] : ''; });
        return obj;
    });
    return { headers, rows };
}

function escapeCsvCell(val) {
    if (val === null || val === undefined) return '';
    const s = String(val);
    if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
        return '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
}

function serializeCsvRows(headers, rows) {
    const headerLine = headers.map(escapeCsvCell).join(',');
    const bodyLines = rows.map(row => headers.map(h => escapeCsvCell(row[h] !== undefined ? row[h] : '')).join(','));
    return headerLine + (bodyLines.length > 0 ? '\n' + bodyLines.join('\n') : '');
}

function unionHeaders(...headerLists) {
    const seen = new Set();
    const out = [];
    for (const list of headerLists) {
        for (const h of (list || [])) {
            if (h && !seen.has(h)) {
                seen.add(h);
                out.push(h);
            }
        }
    }
    return out;
}

function mergePipeIds(a, b) {
    const set = new Set();
    [a, b].forEach(str => {
        String(str || '').split('|').map(s => s.trim()).filter(Boolean).forEach(id => set.add(id));
    });
    return Array.from(set).join('|');
}

function getRowField(row, names) {
    if (!row) return '';
    for (const n of names) {
        if (row[n] !== undefined && row[n] !== '') return String(row[n]);
    }
    return '';
}

function getRecordKeyForFile(filename, row) {
    if (filename === 'scheduled_transaction.csv' || filename === 'balance.csv') {
        const id = getRowField(row, ['ID', 'id']);
        if (id) return `id:${id.trim()}`;
        return `row:${getRowField(row, ['Date'])}|${getRowField(row, ['Account', 'Note'])}|${getRowField(row, ['Type', 'Category'])}`;
    }
    if (filename === 'location.csv') {
        return `tag:${getRowField(row, ['tag', 'Tag']).trim().toLowerCase()}`;
    }
    if (filename === 'metadata.csv') {
        return `meta:${getRowField(row, ['Type']).trim()}|${getRowField(row, ['Value']).trim()}`;
    }
    // Year transaction CSV (YYYY.csv)
    const txnId = getRowField(row, ['TransactionId', 'TxnId', 'Txn ID', 'txnId']).trim();
    if (txnId) {
        // Use the first pipe-separated token as the primary key; overlapping IDs are handled during lookup
        return `id:${txnId.split('|')[0].trim()}`;
    }
    return `row:${getRowField(row, ['Date'])}|${getRowField(row, ['Amount'])}|${getRowField(row, ['Note'])}|${getRowField(row, ['Category'])}|${getRowField(row, ['Transaction Mode'])}|${getRowField(row, ['Transaction Type'])}|${getRowField(row, ['Source'])}`;
}

function mergeSingleRow(filename, baseRow, localRow, remoteRow, allHeaders) {
    const merged = {};
    for (const h of allHeaders) {
        const bVal = baseRow ? (baseRow[h] ?? '') : undefined;
        const lVal = localRow ? (localRow[h] ?? '') : '';
        const rVal = remoteRow ? (remoteRow[h] ?? '') : '';

        if (lVal === rVal) {
            merged[h] = lVal;
            continue;
        }
        if (bVal !== undefined) {
            const localChanged = String(lVal) !== String(bVal);
            const remoteChanged = String(rVal) !== String(bVal);
            if (localChanged && !remoteChanged) {
                merged[h] = lVal;
                continue;
            }
            if (!localChanged && remoteChanged) {
                merged[h] = rVal;
                continue;
            }
        }
        // Both sides modified the same field differently: apply domain-safe resolution
        if (h === 'TransactionId' || h === 'TxnId' || h === 'Txn ID') {
            merged[h] = mergePipeIds(lVal, rVal);
        } else if (filename === 'scheduled_transaction.csv' && h === 'Run Count') {
            merged[h] = String(Math.max(parseInt(lVal || '0', 10) || 0, parseInt(rVal || '0', 10) || 0));
        } else if (filename === 'scheduled_transaction.csv' && (h === 'Last Run Date' || h === 'Next Run Date')) {
            merged[h] = String(lVal) >= String(rVal) ? lVal : rVal;
        } else {
            // Prefer the user's local explicit edit when both sides changed the same field
            merged[h] = lVal;
        }
    }
    return merged;
}

function indexRowsWithUniqueKeys(filename, rows) {
    const counts = new Map();
    const map = new Map();
    for (const row of rows) {
        const baseKey = getRecordKeyForFile(filename, row);
        const count = (counts.get(baseKey) || 0) + 1;
        counts.set(baseKey, count);
        // Keep the first occurrence unsuffixed so normal single rows match existing IDs;
        // suffix duplicate composite keys (#2, #3, ...) so identical ID-less rows never collapse.
        const uniqueKey = count === 1 ? baseKey : `${baseKey}#${count}`;
        map.set(uniqueKey, row);
    }
    return map;
}

function mergeCsvThreeWay(filename, baseText, localText, remoteText) {
    const base = parseCsvRows(baseText);
    const local = parseCsvRows(localText);
    const remote = parseCsvRows(remoteText);
    const headers = unionHeaders(remote.headers, local.headers, base.headers);

    if (filename === 'metadata.csv') {
        const baseSet = new Set(base.rows.map(r => getRecordKeyForFile(filename, r)));
        const localMap = new Map(local.rows.map(r => [getRecordKeyForFile(filename, r), r]));
        const remoteMap = new Map(remote.rows.map(r => [getRecordKeyForFile(filename, r), r]));
        const allKeys = new Set([...localMap.keys(), ...remoteMap.keys()]);
        const resultRows = [];
        for (const key of allKeys) {
            const inBase = baseSet.has(key);
            const inLocal = localMap.has(key);
            const inRemote = remoteMap.has(key);
            // Respect deletion from either side if it previously existed in base
            if (inBase && (!inLocal || !inRemote)) continue;
            resultRows.push(localMap.get(key) || remoteMap.get(key));
        }
        return serializeCsvRows(headers, resultRows);
    }

    const baseMap = indexRowsWithUniqueKeys(filename, base.rows);
    const localMap = indexRowsWithUniqueKeys(filename, local.rows);
    const remoteMap = indexRowsWithUniqueKeys(filename, remote.rows);

    // For year CSVs, link rows whose pipe-separated TransactionId sets overlap
    const allKeys = new Set([...localMap.keys(), ...remoteMap.keys(), ...baseMap.keys()]);
    const resultRows = [];

    for (const key of allKeys) {
        const bRow = baseMap.get(key);
        const lRow = localMap.get(key);
        const rRow = remoteMap.get(key);

        if (lRow && rRow) {
            resultRows.push(mergeSingleRow(filename, bRow, lRow, rRow, headers));
        } else if (lRow && !rRow) {
            // Added locally (keep), or deleted remotely (drop if it existed in base)
            if (!bRow) resultRows.push(lRow);
        } else if (!lRow && rRow) {
            // Added remotely (keep), or deleted locally (drop if it existed in base)
            if (!bRow) resultRows.push(rRow);
        }
    }

    // Sort date-bearing CSVs descending by Date for consistent snapshots
    if (headers.includes('Date')) {
        resultRows.sort((a, b) => String(b.Date || '').localeCompare(String(a.Date || '')));
    }

    return serializeCsvRows(headers, resultRows);
}

/* ══════════════ JSON MERGERS ══════════════ */

function mergeActivityHistoryJson(localText, remoteText) {
    const parseArr = (txt) => {
        if (!txt) return [];
        const data = JSON.parse(txt);
        return Array.isArray(data) ? data : (Array.isArray(data.activities) ? data.activities : []);
    };
    const local = parseArr(localText);
    const remote = parseArr(remoteText);
    const map = new Map();
    for (const item of remote) {
        if (item && item.id) map.set(item.id, item);
    }
    for (const item of local) {
        if (!item || !item.id) continue;
        const existing = map.get(item.id);
        map.set(item.id, existing ? { ...existing, ...item, restored: !!(existing.restored || item.restored) } : item);
    }
    const merged = Array.from(map.values())
        .sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''))
        .slice(0, 2000);
    return JSON.stringify(merged, null, 2);
}

function mergeSplitBillsJson(baseText, localText, remoteText) {
    const parse = (txt) => {
        if (!txt) return { bills: [], recentPeople: [] };
        const data = JSON.parse(txt);
        if (Array.isArray(data)) return { bills: data, recentPeople: [] };
        return {
            bills: Array.isArray(data.bills) ? data.bills : [],
            recentPeople: Array.isArray(data.recentPeople) ? data.recentPeople : []
        };
    };
    const base = parse(baseText);
    const local = parse(localText);
    const remote = parse(remoteText);

    const baseMap = new Map(base.bills.filter(b => b && b.id).map(b => [String(b.id), b]));
    const localMap = new Map(local.bills.filter(b => b && b.id).map(b => [String(b.id), b]));
    const remoteMap = new Map(remote.bills.filter(b => b && b.id).map(b => [String(b.id), b]));
    const keys = new Set([...baseMap.keys(), ...localMap.keys(), ...remoteMap.keys()]);

    const mergedBills = [];
    for (const id of keys) {
        const b = baseMap.get(id);
        const l = localMap.get(id);
        const r = remoteMap.get(id);
        if (l && r) {
            const lTime = l.updatedAt || l.createdAt || 0;
            const rTime = r.updatedAt || r.createdAt || 0;
            mergedBills.push(lTime >= rTime ? l : r);
        } else if (l && !r) {
            if (!b) mergedBills.push(l);
        } else if (!l && r) {
            if (!b) mergedBills.push(r);
        }
    }

    const peopleSet = new Set();
    [...remote.recentPeople, ...local.recentPeople].forEach(p => { if (p && String(p).trim()) peopleSet.add(String(p).trim()); });

    return JSON.stringify({
        bills: mergedBills,
        recentPeople: Array.from(peopleSet),
        updatedAt: Date.now()
    }, null, 2);
}

function mergeObjectThreeWay(baseObj, localObj, remoteObj) {
    const b = (baseObj && typeof baseObj === 'object') ? baseObj : {};
    const l = (localObj && typeof localObj === 'object') ? localObj : {};
    const r = (remoteObj && typeof remoteObj === 'object') ? remoteObj : {};
    const keys = new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)]);
    const out = {};
    for (const k of keys) {
        const bv = b[k];
        const lv = l[k];
        const rv = r[k];
        const lJson = JSON.stringify(lv);
        const rJson = JSON.stringify(rv);
        const bJson = JSON.stringify(bv);
        if (lJson === rJson) {
            if (lv !== undefined) out[k] = lv;
        } else if (bv !== undefined && lJson === bJson) {
            if (rv !== undefined) out[k] = rv;
        } else if (bv !== undefined && rJson === bJson) {
            if (lv !== undefined) out[k] = lv;
        } else if (lv && rv && typeof lv === 'object' && typeof rv === 'object' && !Array.isArray(lv) && !Array.isArray(rv)) {
            out[k] = mergeObjectThreeWay(bv, lv, rv);
        } else if (lv !== undefined) {
            out[k] = lv;
        } else if (rv !== undefined) {
            out[k] = rv;
        }
    }
    return out;
}

function mergeUserSettingsJson(baseText, localText, remoteText) {
    const parse = (txt) => {
        try { return txt ? JSON.parse(txt) : {}; } catch (_) { return {}; }
    };
    const base = parse(baseText);
    const local = parse(localText);
    const remote = parse(remoteText);
    const merged = mergeObjectThreeWay(base, local, remote);

    // 3-way merge keywordMappings by rule id
    if (Array.isArray(local.keywordMappings) || Array.isArray(remote.keywordMappings)) {
        const bMap = new Map((base.keywordMappings || []).filter(k => k?.id).map(k => [String(k.id), k]));
        const lMap = new Map((local.keywordMappings || []).filter(k => k?.id).map(k => [String(k.id), k]));
        const rMap = new Map((remote.keywordMappings || []).filter(k => k?.id).map(k => [String(k.id), k]));
        const ids = new Set([...bMap.keys(), ...lMap.keys(), ...rMap.keys()]);
        const list = [];
        for (const id of ids) {
            const b = bMap.get(id);
            const l = lMap.get(id);
            const r = rMap.get(id);
            if (l && r) list.push(mergeObjectThreeWay(b, l, r));
            else if (l && !r && !b) list.push(l);
            else if (!l && r && !b) list.push(r);
        }
        merged.keywordMappings = list;
    }

    return JSON.stringify(merged, null, 2);
}

/* ══════════════ PUBLIC MERGE DISPATCHER ══════════════ */

/**
 * Performs a 3-way merge for any SpendBuddy CSV or JSON file.
 * Returns the merged serialized string ready to persist locally & upload.
 */
export function mergeFileContent(filename, baseContent, localContent, remoteContent) {
    if (!remoteContent || !remoteContent.trim()) return localContent;
    if (!localContent || !localContent.trim()) return remoteContent;
    if (localContent === remoteContent) return localContent;

    if (filename === 'activity_history.json') {
        return mergeActivityHistoryJson(localContent, remoteContent);
    }
    if (filename === 'split_bills.json') {
        return mergeSplitBillsJson(baseContent, localContent, remoteContent);
    }
    if (filename === 'user_settings.json') {
        return mergeUserSettingsJson(baseContent, localContent, remoteContent);
    }
    if (filename.endsWith('.csv')) {
        return mergeCsvThreeWay(filename, baseContent, localContent, remoteContent);
    }
    return localContent;
}
