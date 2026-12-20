/**
 * Lightweight IndexedDB wrapper for DataViz Studio & Insight Canvas workspace persistence.
 * Database: dataviz_storage_v1 (version 2)
 * Object stores:
 *   - chat_history: { sessionId, title, history, updatedAt } (keyPath: sessionId)
 */

export const DB_NAME = 'dataviz_storage_v1';
export const DB_VERSION = 2;
export const CHAT_HISTORY_STORE = 'chat_history';
export const LEGACY_CHAT_STORAGE_KEY = 'ai_agent_chat_history_v1';

let dbInstance = null;
let pendingOpenPromise = null;
let storageNamespace = '';
let persistenceMode = 'browser'; // 'browser' | 'memory'
const memoryStore = new Map();

export function setStorageNamespace(ns = '') {
    storageNamespace = (ns || '').trim();
}

export function getStorageNamespace() {
    return storageNamespace;
}

export function setPersistenceMode(mode = 'browser') {
    persistenceMode = mode === 'memory' ? 'memory' : 'browser';
}

export function getPersistenceMode() {
    return persistenceMode;
}

function _namespacedKey(key) {
    const raw = key || 'default';
    return storageNamespace ? `${storageNamespace}::${raw}` : raw;
}

function _stripNamespace(storedKey) {
    if (!storageNamespace) return storedKey;
    const prefix = `${storageNamespace}::`;
    return storedKey.startsWith(prefix) ? storedKey.slice(prefix.length) : null;
}

/**
 * Opens or returns cached IndexedDB database instance.
 * @returns {Promise<IDBDatabase>}
 */
export function openDB() {
    if (dbInstance) {
        return Promise.resolve(dbInstance);
    }
    if (pendingOpenPromise) {
        return pendingOpenPromise;
    }

    pendingOpenPromise = new Promise((resolve, reject) => {
        const idb = typeof indexedDB !== 'undefined'
            ? indexedDB
            : (typeof window !== 'undefined' ? window.indexedDB : null);

        if (!idb) {
            reject(new Error('IndexedDB is not supported in this environment'));
            return;
        }

        let blockedTimer = null;
        let timedOut = false;
        const clearBlockedTimer = () => {
            if (blockedTimer) {
                clearTimeout(blockedTimer);
                blockedTimer = null;
            }
        };

        let request;
        try {
            request = idb.open(DB_NAME, DB_VERSION);
        } catch (err) {
            if (err?.name === 'VersionError' && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                window.dispatchEvent(new CustomEvent('dataviz:storage-version-error'));
            }
            reject(err);
            return;
        }

        request.onupgradeneeded = (event) => {
            const db = event.target.result;
            if (!db.objectStoreNames.contains(CHAT_HISTORY_STORE)) {
                db.createObjectStore(CHAT_HISTORY_STORE, { keyPath: 'sessionId' });
            }
            // Drop legacy unused sessions store on v2 upgrade while preserving chat_history
            if (db.objectStoreNames.contains('sessions') && typeof db.deleteObjectStore === 'function') {
                db.deleteObjectStore('sessions');
            }
        };

        request.onblocked = () => {
            clearBlockedTimer();
            blockedTimer = setTimeout(() => {
                timedOut = true;
                reject(new Error('IndexedDB upgrade blocked by another open tab.'));
            }, 3000);
        };

        request.onsuccess = () => {
            clearBlockedTimer();
            if (timedOut) {
                request.result?.close?.();
                return;
            }
            dbInstance = request.result;
            dbInstance.onversionchange = () => {
                dbInstance.close();
                dbInstance = null;
            };
            dbInstance.onclose = () => {
                dbInstance = null;
            };
            resolve(dbInstance);
        };

        request.onerror = () => {
            clearBlockedTimer();
            const err = request.error;
            if (err?.name === 'VersionError' && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                window.dispatchEvent(new CustomEvent('dataviz:storage-version-error'));
            }
            reject(err);
        };
    }).finally(() => {
        pendingOpenPromise = null;
    });

    return pendingOpenPromise;
}

/**
 * Helper to execute a request inside an IDB transaction.
 */
async function performStoreRequest(storeName, mode, callback) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        let req;

        try {
            req = callback(store);
        } catch (err) {
            reject(err);
            return;
        }

        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));

        if (req && 'onsuccess' in req) {
            let resultValue;
            req.onsuccess = () => {
                resultValue = req.result;
                if (mode === 'readonly') resolve(resultValue);
            };
            req.onerror = () => reject(req.error);
            if (mode !== 'readonly') {
                // Only resolve readwrite operations after the transaction commits durably.
                tx.oncomplete = () => resolve(resultValue);
            }
        } else {
            tx.oncomplete = () => resolve();
        }
    });
}

/**
 * Saves chat history array for a session/dataset key.
 * @param {string} key - Session or dataset identifier (defaults to 'default')
 * @param {Array} history - Array of chat turns/messages
 * @param {string} [title=null] - Optional conversation title
 * @returns {Promise<string>} - sessionId key
 */
export async function saveChatHistory(key, history, title = null) {
    let actualKey = key;
    let actualHistory = history;

    if (history === undefined && typeof key !== 'string') {
        actualKey = 'default';
        actualHistory = key;
    } else if (!actualKey) {
        actualKey = 'default';
    }

    let derivedTitle = title;
    if (!derivedTitle && Array.isArray(actualHistory)) {
        const firstUser = actualHistory.find(m => m.role === 'user' || m.sender === 'user');
        if (firstUser && (firstUser.text || firstUser.content)) {
            const text = (firstUser.text || firstUser.content).trim();
            derivedTitle = text.length > 36 ? text.slice(0, 36) + '...' : text;
        }
    }

    const record = {
        sessionId: _namespacedKey(actualKey),
        title: derivedTitle || 'Conversation',
        history: actualHistory,
        updatedAt: Date.now()
    };

    if (persistenceMode === 'memory') {
        memoryStore.set(record.sessionId, record);
        return actualKey;
    }
    await performStoreRequest(CHAT_HISTORY_STORE, 'readwrite', store => store.put(record));
    return actualKey;
}

/**
 * Retrieves chat history array for a session/dataset key.
 * Automatically runs one-time migration from localStorage if needed.
 * @param {string} [key='default'] - Session or dataset identifier
 * @returns {Promise<Array|null>}
 */
export async function getChatHistory(key = 'default') {
    const actualKey = key || 'default';
    const storedKey = _namespacedKey(actualKey);

    if (persistenceMode === 'memory') {
        const record = memoryStore.get(storedKey);
        if (!record) return null;
        return record.history !== undefined ? record.history : record;
    }

    if (actualKey === 'default' && !storageNamespace) {
        await migrateLegacyChatHistory();
    }

    const record = await performStoreRequest(CHAT_HISTORY_STORE, 'readonly', store => store.get(storedKey));
    if (!record) return null;
    return record.history !== undefined ? record.history : record;
}

/**
 * Lists all stored chat conversations with metadata (sessionId, title, updatedAt, messageCount).
 * @returns {Promise<Array<{ sessionId: string, title: string, updatedAt: number, messageCount: number }>>}
 */
export async function listChatHistories() {
    let records;
    if (persistenceMode === 'memory') {
        records = Array.from(memoryStore.values());
    } else {
        if (!storageNamespace) await migrateLegacyChatHistory();
        records = await performStoreRequest(CHAT_HISTORY_STORE, 'readonly', store => store.getAll());
    }
    if (!records || !Array.isArray(records)) return [];
    return records
        .filter(r => r && r.sessionId)
        .map(r => {
            const logicalId = _stripNamespace(r.sessionId);
            if (!logicalId) return null;
            return {
                sessionId: logicalId,
                title: r.title || (Array.isArray(r.history) && r.history[0]?.text?.slice(0, 36)) || 'Conversation',
                updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : 0,
                messageCount: Array.isArray(r.history) ? r.history.length : 0
            };
        })
        .filter(Boolean)
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

/**
 * Deletes a chat history by sessionId.
 * @param {string} sessionId
 * @returns {Promise<boolean>}
 */
export async function deleteChatHistory(sessionId) {
    if (!sessionId) return false;
    const storedKey = _namespacedKey(sessionId);
    if (persistenceMode === 'memory') {
        return memoryStore.delete(storedKey);
    }
    await performStoreRequest(CHAT_HISTORY_STORE, 'readwrite', store => store.delete(storedKey));
    return true;
}

let migrationPromise = null;

/**
 * One-time migration helper: migrates legacy localStorage chat history into IndexedDB.
 * @returns {Promise<boolean>} true if migration occurred, false otherwise
 */
export async function migrateLegacyChatHistory() {
    if (persistenceMode === 'memory' || storageNamespace) {
        return false;
    }
    if (typeof window === 'undefined' || !window.localStorage) {
        return false;
    }
    if (migrationPromise) {
        return migrationPromise;
    }

    const promise = (async () => {
        try {
            const raw = window.localStorage.getItem(LEGACY_CHAT_STORAGE_KEY);
            if (!raw) return false;

            let parsed = null;
            try {
                parsed = JSON.parse(raw);
            } catch (parseErr) {
                console.warn('Failed to parse legacy chat history from localStorage:', parseErr);
                window.localStorage.removeItem(LEGACY_CHAT_STORAGE_KEY);
                return false;
            }

            if (parsed) {
                await saveChatHistory('default', parsed);
            }
            window.localStorage.removeItem(LEGACY_CHAT_STORAGE_KEY);
            return true;
        } catch (err) {
            console.error('Migration of legacy chat history failed:', err);
            return false;
        }
    })().finally(() => {
        if (migrationPromise === promise) migrationPromise = null;
    });

    migrationPromise = promise;
    return migrationPromise;
}

/**
 * Closes the active database connection if open (useful for teardown or test suites).
 */
export function closeDB() {
    pendingOpenPromise = null;
    if (dbInstance) {
        dbInstance.close();
        dbInstance = null;
    }
}
