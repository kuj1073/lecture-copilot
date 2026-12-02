// 브라우저 안(IndexedDB)에 강의 기록과 자료 파일을 보관한다.
// data 서버가 꺼져 있어도 기록이 남고, 새로고침해도 이어서 볼 수 있다.

import { summarize } from './lecture-io.js';

const DB_NAME = 'lecture-copilot';
const DB_VERSION = 1;
const LAST_KEY = 'lecture-copilot:last-lecture';

let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) { reject(new Error('이 브라우저는 기록 보관(IndexedDB)을 지원하지 않습니다.')); return; }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('lectures')) db.createObjectStore('lectures', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('materials')) db.createObjectStore('materials');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(storeName, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(storeName, mode);
    const result = fn(t.objectStore(storeName));
    t.oncomplete = () => resolve(result?.result ?? result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export async function saveSnapshot(snapshot) {
  await tx('lectures', 'readwrite', (s) => s.put(snapshot));
  rememberLast(snapshot.id);
}

export async function getSnapshot(id) {
  return tx('lectures', 'readonly', (s) => s.get(id));
}

export async function listLectures() {
  const all = await tx('lectures', 'readonly', (s) => s.getAll());
  return (all ?? []).map(summarize).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export async function deleteLecture(id) {
  await tx('lectures', 'readwrite', (s) => s.delete(id));
  await tx('materials', 'readwrite', (s) => s.delete(id));
  if (lastLectureId() === id) rememberLast(null);
}

export async function saveMaterial(id, file) {
  await tx('materials', 'readwrite', (s) => s.put(file, id));
}

export async function getMaterial(id) {
  return tx('materials', 'readonly', (s) => s.get(id));
}

export function rememberLast(id) {
  try {
    if (id) localStorage.setItem(LAST_KEY, id);
    else localStorage.removeItem(LAST_KEY);
  } catch { /* 무시 */ }
}

export function lastLectureId() {
  try { return localStorage.getItem(LAST_KEY); } catch { return null; }
}
