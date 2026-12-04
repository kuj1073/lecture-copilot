import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { timingSafeEqual } from 'node:crypto';
import { LectureRag } from './index.js';
import { createGeminiProvider } from './providers/gemini.js';

const staticFiles = new Map([
  ['/demo', ['examples/integration.html', 'text/html; charset=utf-8']],
  ['/client.js', ['client.js', 'text/javascript; charset=utf-8']],
]);

function authorized(value, token) {
  if (!token) return true;
  const actual = Buffer.from(value ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function readJson(request, maxBytes = 2000000) {
  if (!request.headers['content-type']?.toLowerCase().startsWith('application/json')) {
    throw Object.assign(new Error('JSON 요청이 필요합니다.'), { status: 415 });
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw Object.assign(new Error(`요청은 ${Math.round(maxBytes / 1000000)}MB 이하여야 합니다.`), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return body;
  } catch { throw new Error('올바른 JSON 객체가 필요합니다.'); }
}

export function createRagServer({ provider = null, token = '', maxSessions = 32 } = {}) {
  const sessions = new Map();
  const server = http.createServer(async (request, response) => {
    const port = server.address()?.port;
    const send = (status, payload) => {
      if (response.destroyed) return;
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff' });
      response.end(JSON.stringify(payload));
    };
    try {
      if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(request.headers.host)) {
        send(403, { error: '허용되지 않은 Host입니다.' }); return;
      }
      const origin = request.headers.origin;
      const allowedOrigins = [port, 3000, 5173, 8000].flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`]);
      if (origin && !allowedOrigins.includes(origin)) { send(403, { error: '허용되지 않은 Origin입니다.' }); return; }
      if (origin) { response.setHeader('Access-Control-Allow-Origin', origin); response.setHeader('Vary', 'Origin'); }
      if (request.method === 'OPTIONS') {
        response.writeHead(204, { 'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type,Authorization' }); response.end(); return;
      }
      const url = new URL(request.url, `http://127.0.0.1:${port}`);
      if (request.method === 'GET' && staticFiles.has(url.pathname)) {
        const [file, type] = staticFiles.get(url.pathname);
        response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'" });
        response.end(await readFile(new URL(file, import.meta.url))); return;
      }
      if (url.pathname === '/health' && request.method === 'GET') {
        send(200, { status: 'ok', provider: provider?.name ?? 'extractive' }); return;
      }
      if (!authorized(request.headers.authorization, token)) { send(401, { error: 'RAG API 인증이 필요합니다.' }); return; }
      // 본문이 그림으로 된 슬라이드의 글자 읽기. 키는 서버에만 있으므로 브라우저는 이미지만 보낸다.
      if (url.pathname === '/ocr' && request.method === 'POST') {
        if (!provider?.readImage) { send(503, { error: '이미지 글자 인식은 Gemini 키가 설정된 경우에만 사용할 수 있습니다.' }); return; }
        const body = await readJson(request, 8000000);
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(body.mimeType)) { send(400, { error: '지원하지 않는 이미지 형식입니다.' }); return; }
        if (typeof body.image !== 'string' || !/^[A-Za-z0-9+/=]+$/.test(body.image)) { send(400, { error: '이미지는 base64 문자열이어야 합니다.' }); return; }
        try {
          send(200, { text: await provider.readImage({ imageBase64: body.image, mimeType: body.mimeType }) });
        } catch (error) {
          send(error.message === 'provider_rate_limit' ? 429 : 502, { error: error.message });
        }
        return;
      }
      if (url.pathname === '/lectures' && request.method === 'POST') {
        const body = await readJson(request);
        if (sessions.has(body.lectureId)) {
          if (body.pages !== undefined) sessions.get(body.lectureId).setPages(body.pages);
          send(200, { lectureId: body.lectureId }); return;
        }
        if (sessions.size >= maxSessions) { send(429, { error: '열린 강의가 너무 많습니다. 사용하지 않는 강의를 종료하세요.' }); return; }
        const session = new LectureRag({ lectureId: body.lectureId, pages: body.pages, provider });
        sessions.set(body.lectureId, session); send(201, { lectureId: body.lectureId }); return;
      }
      const match = /^\/lectures\/([^/]+)(?:\/(material|utterances|questions|memos|flush|review))?$/.exec(url.pathname);
      if (!match) { send(404, { error: '존재하지 않는 경로입니다.' }); return; }
      const id = decodeURIComponent(match[1]);
      const session = sessions.get(id);
      if (!session) { send(404, { error: '먼저 강의를 생성하세요.' }); return; }
      const action = match[2];
      if (request.method === 'DELETE' && !action) {
        session.close(); sessions.delete(id); send(200, { status: 'closed' }); return;
      }
      if (request.method === 'GET' && !action) { send(200, session.exportState()); return; }
      if (request.method === 'GET' && action === 'memos') {
        const state = session.exportState(); send(200, { memos: state.memos, pending: state.pending }); return;
      }
      if (request.method !== 'POST') { send(405, { error: '지원하지 않는 메서드입니다.' }); return; }
      const body = await readJson(request);
      if (action === 'material') { session.setPages(body.pages); send(200, { status: 'ok' }); }
      else if (action === 'utterances') {
        send(202, session.enqueueUtterance(body.utterance, { receivedAtMs: body.receivedAtMs }));
      } else if (action === 'questions') {
        send(200, await session.ask(body.question, { askedAtMs: body.askedAtMs, currentPage: body.currentPage, limit: body.limit }));
      } else if (action === 'review') {
        send(200, await session.review({ questions: body.questions }));
      } else if (action === 'flush') {
        await session.flush(); send(200, { memos: session.getMemos(), pending: 0 });
      } else send(404, { error: '존재하지 않는 경로입니다.' });
    } catch (error) {
      // 외부 모델 오류는 core에서 안전한 코드로 바뀐다. 요청 객체/키/스택은 응답하지 않는다.
      send(error.status ?? 400, { error: error instanceof SyntaxError ? '잘못된 요청입니다.' : error.message });
    }
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  server.on('close', () => { for (const session of sessions.values()) session.close(); });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.RAG_PORT || 8010);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('RAG_PORT는 1024~65535여야 합니다.');
  const provider = process.env.GEMINI_API_KEY?.trim()
    ? createGeminiProvider({ apiKey: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL || undefined }) : null;
  const server = createRagServer({ provider, token: process.env.RAG_API_TOKEN || '' });
  // 기본은 이 PC에서만 접속 가능. Docker 컨테이너 안에서는 RAG_HOST=0.0.0.0으로 띄우고, 바깥 노출은 compose에서 127.0.0.1로 제한
  const host = process.env.RAG_HOST || '127.0.0.1';
  server.listen(port, host, () => {
    console.log(`RAG server: http://127.0.0.1:${port}/demo (${provider ? 'Gemini' : '원문 기반 모드'})`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => { server.close(); server.closeAllConnections(); });
}
