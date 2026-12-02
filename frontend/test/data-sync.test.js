// data 서버 동기화 큐: 순서 보장, 서버 꺼짐·재시작 시 재시도
import test from 'node:test';
import assert from 'node:assert/strict';

import { createDataSync } from '../src/services/data-sync.js';
import { setApiUrl } from '../src/services/backend.js';

function fakeServer() {
  const lectures = new Map();
  const saved = new Map();
  const log = [];
  let down = false;
  const fetchImpl = async (url, opts = {}) => {
    if (down) throw new TypeError('Failed to fetch');
    const { pathname } = new URL(url);
    const m = /^\/lectures\/([^/]+)(?:\/(\w+))?$/.exec(pathname);
    const id = decodeURIComponent(m[1]);
    const action = m[2];
    const reply = (status, body) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
    log.push(`${opts.method ?? 'GET'} ${action ?? 'lecture'}`);
    if (!action && opts.method === 'POST') {
      if (lectures.has(id)) return reply(409, { detail: 'Lecture already exists' });
      lectures.set(id, []);
      return reply(200, { lecture_id: id });
    }
    if (action === 'load') {
      if (!saved.has(id)) return reply(404, { detail: 'Saved lecture not found' });
      lectures.set(id, [...saved.get(id)]);
      return reply(200, { records: lectures.get(id) });
    }
    if (!lectures.has(id)) return reply(404, { detail: 'Lecture not found' });
    if (action === 'save') { saved.set(id, [...lectures.get(id)]); return reply(200, { path: 'x' }); }
    if (action === 'page' && JSON.parse(opts.body).page > 100) return reply(400, { detail: 'Invalid page number' });
    lectures.get(id).push({ action, ...JSON.parse(opts.body ?? '{}') });
    return reply(200, {});
  };
  return {
    fetchImpl, lectures, saved, log,
    setDown(v) { down = v; },
    restart() { lectures.clear(); },
  };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timeout');
    await wait(10);
  }
}

test('순서대로 보내고, 409(이미 있음)는 정상으로 본다', async () => {
  const server = fakeServer();
  globalThis.fetch = server.fetchImpl;
  setApiUrl('http://data.test');
  const states = [];
  const sync = createDataSync({ onState: (s) => states.push(s.data), retryBaseMs: 20 });
  server.lectures.set('L', []); // 이미 존재
  sync.page('L', 1, 0);
  sync.utterance('L', { text: '안녕', startMs: 100 });
  sync.memo('L', { text: '메모', startMs: 100 });
  await until(() => sync.pending === 0);
  assert.deepEqual(server.lectures.get('L').map((r) => r.action), ['page', 'stt', 'memo']);
  assert.equal(server.lectures.get('L')[1].timestamp, 100);
  assert.equal(states.at(-1), 'ok');
});

test('서버가 꺼져 있으면 기다렸다가 다시 보낸다', async () => {
  const server = fakeServer();
  globalThis.fetch = server.fetchImpl;
  const states = [];
  const sync = createDataSync({ onState: (s) => states.push(s.data), retryBaseMs: 20 });
  server.setDown(true);
  sync.utterance('L2', { text: 'a', startMs: 1 });
  await until(() => states.includes('offline'));
  assert.equal(sync.pending, 1);
  server.setDown(false);
  await until(() => sync.pending === 0);
  assert.equal(server.lectures.get('L2').length, 1);
});

test('서버 재시작으로 강의가 사라지면 저장본을 불러와 이어서 보낸다', async () => {
  const server = fakeServer();
  globalThis.fetch = server.fetchImpl;
  const sync = createDataSync({ retryBaseMs: 20 });
  sync.utterance('L3', { text: '첫째', startMs: 1 });
  sync.save('L3');
  await until(() => sync.pending === 0);
  server.restart();
  sync.utterance('L3', { text: '둘째', startMs: 2 });
  await until(() => sync.pending === 0);
  assert.deepEqual(server.lectures.get('L3').map((r) => r.text), ['첫째', '둘째']);
});

test('잘못된 요청(400)은 건너뛰고 다음으로 진행', async () => {
  const server = fakeServer();
  globalThis.fetch = server.fetchImpl;
  const sync = createDataSync({ retryBaseMs: 20 });
  sync.page('L4', 999, 0);
  sync.page('L4', 2, 10);
  await until(() => sync.pending === 0);
  assert.deepEqual(server.lectures.get('L4').map((r) => r.page), [2]);
});
