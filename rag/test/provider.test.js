import test from 'node:test';
import assert from 'node:assert/strict';
import { createGeminiProvider } from '../providers/gemini.js';

const request = { system: 'trusted instruction', payload: { evidence: [{ text: 'untrusted document' }] }, schema: { type: 'object' } };

test('Gemini REST 요청은 키를 헤더에만 두고 시스템 지시와 데이터를 분리한다', async () => {
  let captured;
  const provider = createGeminiProvider({ apiKey: 'sample-key', fetchImpl: async (url, options) => {
    captured = { url, ...options };
    return new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"ok":true}' }] } }] }));
  } });
  assert.deepEqual(await provider.generate(request), { ok: true });
  assert.equal(captured.headers['x-goog-api-key'], 'sample-key');
  assert.ok(!captured.url.includes('sample-key')); assert.ok(!captured.body.includes('sample-key'));
  const body = JSON.parse(captured.body);
  assert.equal(body.systemInstruction.parts[0].text, request.system);
  assert.deepEqual(JSON.parse(body.contents[0].parts[0].text), request.payload);
  assert.equal(body.generationConfig.responseMimeType, 'application/json');
  assert.equal('tools' in body, false); assert.equal(captured.redirect, 'error');
});

test('429와 오류 응답의 민감한 본문은 안전한 코드로 바뀐다', async () => {
  for (const status of [429, 403, 500]) {
    const provider = createGeminiProvider({ apiKey: 'sample-key', fetchImpl: async () => new Response('sample-key secret body', { status }) });
    await assert.rejects(() => provider.generate(request), { message: status === 429 ? 'provider_rate_limit' : 'provider_rejected' });
  }
});

test('시간 초과 시 중단 신호를 전달하고 키를 노출하지 않는다', async () => {
  const provider = createGeminiProvider({ apiKey: 'sample-key', timeoutMs: 10, fetchImpl: async (url, options) =>
    new Promise((resolve, reject) => {
      const hold = setTimeout(resolve, 1000);
      options.signal.addEventListener('abort', () => { clearTimeout(hold); reject(new Error('sample-key')); });
    }) });
  await assert.rejects(() => provider.generate(request), { message: 'provider_timeout' });
});

test('잘린 출력·JSON 오류·빈 후보를 완성된 답변으로 처리하지 않는다', async () => {
  for (const body of [{ candidates: [] }, { candidates: [{ finishReason: 'MAX_TOKENS' }] },
    { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'not json' }] } }] }]) {
    const provider = createGeminiProvider({ apiKey: 'sample-key', fetchImpl: async () => new Response(JSON.stringify(body)) });
    await assert.rejects(() => provider.generate(request));
  }
});
