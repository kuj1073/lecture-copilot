import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { createRagServer } from '../server.js';
import { createRagClient } from '../client.js';
import { createFrontendRag } from '../frontend-adapter.js';

async function start(t, options = {}) {
  const server = createRagServer(options);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.close(); server.closeAllConnections(); await once(server, 'close'); });
  return `http://127.0.0.1:${server.address().port}`;
}
const json = (body, headers = {}) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
const speech = (id = 'u1') => ({ id, lectureId: 'a', page: 1, text: 'FCFS란 도착 순서대로 실행하는 방식입니다.',
  startMs: 10, endMs: 20, confidence: 0.9 });

test('HTTP 서버와 브라우저 어댑터가 자료→발화→메모→답변→내보내기까지 연결된다', async (t) => {
  const baseUrl = await start(t); const delivered = []; const errors = [];
  const client = createRagClient({ lectureId: 'a', baseUrl, getElapsed: () => 30, onMemo: (m) => delivered.push(m), onError: (e) => errors.push(e) });
  await client.init([{ page: 1, text: 'FCFS는 도착 순서대로 실행한다.' }]);
  await client.feed(speech());
  const result = await client.ask('FCFS가 뭐야?', { askedAtMs: 40 });
  assert.equal(result.insufficient, false); assert.ok(result.sources.length > 0);
  assert.equal(delivered.length, 1); assert.equal(errors.length, 0);
  const state = await client.exportState();
  assert.equal(state.memos.length, 1); assert.equal(state.history.length, 1);
  await client.close();
  assert.equal((await fetch(`${baseUrl}/lectures/a`)).status, 404);
});

test('발화 수신 응답은 느린 AI 메모보다 먼저 도착하고 완성 메모를 나중에 받는다', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const baseUrl = await start(t, { provider: { name: 'test', generate: async ({ payload }) => {
    await gate; const u = payload.evidence.find((x) => x.source.type === 'utterance');
    return { kind: 'concept', text: 'FCFS는 도착 순서를 따릅니다.', uncertain: false, uncertaintyReasons: [], citations: [{ id: u.id, quote: u.text }] };
  } } });
  const memos = [];
  const client = createRagClient({ lectureId: 'a', baseUrl, getElapsed: () => 30, onMemo: (m) => memos.push(m), pollMs: 1000 });
  await client.init([]);
  try {
    const receipt = await client.feed(speech());
    assert.equal(receipt.memo.version, 1); assert.equal(receipt.pending, 1);
  } finally { release(); }
  await client.flush();
  assert.equal(memos.at(-1).version, 2);
  await client.close();
});

test('다른 사이트·DNS 재바인딩 Host·JSON이 아닌 요청을 거부한다', async (t) => {
  const url = await start(t);
  assert.equal((await fetch(`${url}/lectures`, json({ lectureId: 'a' }, { Origin: 'https://evil.example' }))).status, 403);
  const rebindingStatus = await new Promise((resolve, reject) => {
    http.get(`${url}/health`, { headers: { Host: 'evil.example' } }, (response) => {
      response.resume(); resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(rebindingStatus, 403);
  assert.equal((await fetch(`${url}/lectures`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{}' })).status, 415);
  const response = await fetch(`${url}/lectures`, json({ lectureId: 'a' }, { Origin: 'http://localhost:5173' }));
  assert.equal(response.status, 201); assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'http://localhost:5173');
});

test('RAG API 토큰을 설정하면 인증 없는 상태 조회·변경을 거부한다', async (t) => {
  const url = await start(t, { token: 'local-test-token' });
  assert.equal((await fetch(`${url}/lectures`, json({ lectureId: 'a' }))).status, 401);
  assert.equal((await fetch(`${url}/lectures`, json({ lectureId: 'a' }, { Authorization: 'Bearer local-test-token' }))).status, 201);
  assert.equal((await fetch(`${url}/lectures/a`)).status, 401);
  assert.ok(!(await (await fetch(`${url}/health`)).text()).includes('local-test-token'));
});

test('모르는 강의, 잘못된 시각, 과도한 요청을 거부하고 원래 기록을 유지한다', async (t) => {
  const url = await start(t);
  assert.equal((await fetch(`${url}/lectures/missing`)).status, 404);
  await fetch(`${url}/lectures`, json({ lectureId: 'a' }));
  assert.equal((await fetch(`${url}/lectures/a/utterances`, json({ utterance: speech(), receivedAtMs: 5 }))).status, 400);
  const state = await (await fetch(`${url}/lectures/a`)).json(); assert.equal(state.utterances.length, 0);
  assert.equal((await fetch(`${url}/lectures`, json({ lectureId: 'large', pages: [{ page: 1, text: 'a'.repeat(2000001) }] }))).status, 413);
});

test('정적 테스트 페이지는 제공하지만 환경설정과 서버 소스는 제공하지 않는다', async (t) => {
  const url = await start(t);
  assert.equal((await fetch(`${url}/demo`)).status, 200);
  assert.equal((await fetch(`${url}/client.js`)).status, 200);
  for (const path of ['/.env', '/server.js', '/providers/gemini.js']) assert.equal((await fetch(url + path)).status, 404);
});

test('발화 전송 실패를 알려주고 재전송 전에는 누락된 맥락으로 질문하지 않는다', async (t) => {
  const baseUrl = await start(t); let fail = true;
  const client = createRagClient({ lectureId: 'a', baseUrl, getElapsed: () => 30, onError: () => {},
    fetchImpl: async (url, options) => {
      if (fail && url.endsWith('/utterances')) return new Response('{"error":"temporary error"}', { status: 503 });
      return fetch(url, options);
    } });
  await client.init([]); await assert.rejects(() => client.feed(speech()), /temporary error/);
  await assert.rejects(() => client.ask('FCFS'), /전송에 실패/);
  fail = false; await client.retryFailed();
  assert.equal((await client.ask('FCFS')).insufficient, false);
  await client.close();
});

test('기존 UI 어댑터는 개선 메모를 새 버전 ID로 전달한다', async (t) => {
  const baseUrl = await start(t, { provider: { name: 'test', generate: async ({ payload }) => {
    const u = payload.evidence.find((item) => item.source.type === 'utterance');
    return { kind: 'concept', text: 'FCFS는 도착 순서를 따릅니다.', uncertain: false, uncertaintyReasons: [],
      citations: [{ id: u.id, quote: u.text }] };
  } } });
  const received = [];
  const client = createFrontendRag({ lectureId: 'a', baseUrl, getElapsed: () => 30, onMemo: (m) => received.push(m) });
  await client.init([]); await client.feed(speech()); await client.flush();
  assert.ok(received.some((m) => m.id.endsWith(':v1')));
  assert.ok(received.some((m) => m.id.endsWith(':v2')));
  assert.equal(new Set(received.map((m) => m.ragMemoId)).size, 1);
  await client.close();
});

test('이미지 슬라이드 글자 인식(/ocr)은 Gemini가 있을 때만 동작하고 형식을 검사한다', async (t) => {
  const seen = [];
  const withOcr = await start(t, { provider: { name: 'gemini', generate: async () => ({}),
    readImage: async (input) => { seen.push(input); return 'lim f(x) = L'; } } });
  const ok = await fetch(`${withOcr}/ocr`, json({ image: 'aGVsbG8=', mimeType: 'image/jpeg' }));
  assert.equal(ok.status, 200); assert.equal((await ok.json()).text, 'lim f(x) = L');
  assert.equal(seen[0].imageBase64, 'aGVsbG8=');
  assert.equal((await fetch(`${withOcr}/ocr`, json({ image: 'aGVsbG8=', mimeType: 'text/html' }))).status, 400);
  assert.equal((await fetch(`${withOcr}/ocr`, json({ image: '<script>', mimeType: 'image/png' }))).status, 400);
  const limited = await start(t, { provider: { name: 'gemini', generate: async () => ({}),
    readImage: async () => { throw new Error('provider_rate_limit'); } } });
  assert.equal((await fetch(`${limited}/ocr`, json({ image: 'aGVsbG8=', mimeType: 'image/jpeg' }))).status, 429);
  const noKey = await start(t);
  assert.equal((await fetch(`${noKey}/ocr`, json({ image: 'aGVsbG8=', mimeType: 'image/jpeg' }))).status, 503);
});
