import assert from 'node:assert/strict';
import { LectureRag } from './index.js';
import { createGeminiProvider } from './providers/gemini.js';

if (!process.env.GEMINI_API_KEY?.trim()) {
  console.error('실호출 생략: rag/.env에 GEMINI_API_KEY를 설정하세요.');
  process.exitCode = 2;
} else {
  const provider = createGeminiProvider({ apiKey: process.env.GEMINI_API_KEY, model: process.env.GEMINI_MODEL || undefined });
  const rag = new LectureRag({ lectureId: 'synthetic-smoke', provider,
    pages: [{ page: 1, text: 'FCFS는 도착 순서대로 작업을 처리하는 비선점형 스케줄링이다.' }] });
  try {
    rag.enqueueUtterance({ id: 'smoke-u1', lectureId: 'synthetic-smoke', page: 1,
      text: 'FCFS란 먼저 도착한 작업부터 처리하는 방식입니다. 은행 창구의 대기줄과 비슷합니다.',
      startMs: 100, endMs: 1000, confidence: 0.95 }, { receivedAtMs: 1100 });
    await rag.flush();
    const memo = rag.getMemos()[0];
    assert.equal(memo.method, 'gemini', `메모: ${memo.generationError ?? memo.method}`);
    const answer = await rag.ask('FCFS가 뭐야?', { askedAtMs: 1200, currentPage: 1 });
    assert.equal(answer.method, 'gemini', `답변: ${answer.generationError ?? answer.method}`);
    assert.equal(answer.insufficient, false);
    console.log(JSON.stringify({ ok: true, memoVersion: memo.version, answerSources: answer.sources.length }));
  } catch (error) {
    console.error(`실호출 검증 실패: ${error.message}`); process.exitCode = 1;
  } finally { rag.close(); }
}
