import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { LectureRag } from '../index.js';
import { validateReview } from '../src/generation.js';
import { createRagServer } from '../server.js';
import { createRagClient } from '../client.js';

const pages = [{ page: 1, text: '함수의 극한: x가 a에 한없이 가까워질 때 f(x)가 L에 가까워지면 극한값은 L이다.' },
  { page: 2, text: '좌극한과 우극한이 같을 때만 극한이 존재한다.' }];
const speech = [
  { id: 'u1', page: 1, text: '극한은 x가 a에 한없이 가까워질 때 함숫값이 어디로 가는지 보는 겁니다.', startMs: 0, endMs: 20000 },
  { id: 'u2', page: 2, text: '왼쪽에서 다가갈 때랑 오른쪽에서 다가갈 때가 같아야 극한이 있어요.', startMs: 20000, endMs: 40000 },
];
const questions = [
  { question: '좌극한이 뭐야?', answer: '왼쪽에서 다가갈 때의 극한입니다.', askedAtMs: 30000, page: 2 },
  { question: '극한값이 함숫값이랑 달라도 돼?', answer: '네, 달라도 됩니다.', askedAtMs: 35000, page: 1 },
];

function lecture(provider) {
  const rag = new LectureRag({ lectureId: 'L', pages, provider });
  for (const u of speech) rag.addUtterance({ ...u, lectureId: 'L', confidence: null }, { receivedAtMs: u.endMs });
  return rag;
}
const modelOutput = (payload) => ({
  overview: '함수의 극한과 좌극한·우극한을 배웠다.',
  sections: [
    { title: '함수의 극한', pages: [1, 99], confusions: [], points: [
      { text: '극한은 x가 a에 가까워질 때 함숫값이 가까워지는 값이다.', kind: 'concept', basis: 'lecture',
        citations: [{ id: 'u:u1', quote: 'x가 a에 한없이 가까워질 때' }] },
      { text: '극한은 미적분의 기초가 된다.', kind: 'explain', basis: 'lecture', citations: [{ id: 'p:1:0', quote: '지어낸 인용문' }] },
    ] },
    { title: '좌극한과 우극한', pages: [2], points: [
      { text: '좌극한과 우극한이 같아야 극한이 존재한다.', kind: 'concept', basis: 'lecture',
        citations: [{ id: 'p:2:0', quote: '좌극한과 우극한이 같을 때만 극한이 존재한다' }] },
    ], confusions: [
      { questionId: payload.questions[0].id, summary: '좌극한의 뜻', explanation: '왼쪽에서 a로 다가갈 때의 극한이다.', basis: 'lecture',
        citations: [{ id: 'u:u2', quote: '왼쪽에서 다가갈 때' }] },
      { questionId: 'q:999', summary: '없는 질문', explanation: '지어낸 질문 연결', basis: 'general', citations: [] },
    ] },
  ],
  checklist: ['좌극한과 우극한이 다르면 극한은 어떻게 되는가?'],
});

test('복습 노트: 강의자료 전체·수업 전체 발화·질문을 넘기고, 결과를 검사해 돌려준다', async () => {
  let seen;
  const rag = lecture({ name: 'test', generate: async (input) => { seen = input; return modelOutput(input.payload); } });
  const note = await rag.review({ questions });
  // 모델에 넘긴 것: 페이지 2개 + 발화 2개 전부, 질문은 q:1, q:2 id로
  assert.equal(seen.payload.task, 'review');
  assert.equal(seen.payload.evidence.length, 4);
  assert.deepEqual(seen.payload.questions.map((q) => q.id), ['q:1', 'q:2']);
  assert.equal(seen.maxOutputTokens, 16384);
  // 없는 페이지 번호(99)는 빠지고, 지어낸 인용만 있는 문장은 일반 지식으로 바뀐다
  assert.deepEqual(note.sections[0].pages, [1]);
  assert.equal(note.sections[0].points[0].basis, 'lecture');
  assert.equal(note.sections[0].points[1].basis, 'general');
  assert.equal(note.sections[0].points[1].citations.length, 0);
  // 질문 문장은 모델 출력이 아니라 원래 기록에서 가져오고, 없는 질문 id는 무시한다
  const confusions = note.sections[1].confusions;
  assert.equal(confusions.length, 1);
  assert.equal(confusions[0].question, '좌극한이 뭐야?');
  assert.equal(confusions[0].askedAtMs, 30000);
  // 모델이 연결하지 않은 질문은 빠뜨리지 않고 따로 돌려준다
  assert.deepEqual(note.unplacedQuestions.map((q) => q.question), ['극한값이 함숫값이랑 달라도 돼?']);
  assert.equal(note.checklist.length, 1);
  assert.equal(note.lectureId, 'L');
});

test('복습 노트: 키가 없거나 발화가 없으면 만들지 않는다', async () => {
  await assert.rejects(() => lecture(null).review({ questions: [] }), (e) => e.status === 503);
  const empty = new LectureRag({ lectureId: 'E', pages, provider: { name: 'test', generate: async () => ({}) } });
  await assert.rejects(() => empty.review({ questions: [] }), /발화 기록이 없어/);
});

test('복습 노트: 모델 오류는 안전한 코드로 바꾸고 한도 초과는 429로 알린다', async () => {
  const limited = lecture({ name: 'test', generate: async () => { throw new Error('provider_rate_limit'); } });
  await assert.rejects(() => limited.review({ questions: [] }), (e) => e.status === 429 && e.message === 'provider_rate_limit');
  const broken = lecture({ name: 'test', generate: async () => ({ overview: '요약', sections: [], checklist: [] }) });
  await assert.rejects(() => broken.review({ questions: [] }), (e) => e.status === 502);
});

test('복습 노트 검사: 깨진 발화를 고쳐 쓴 인용은 대부분 같으면 근거로 인정하고, 엉뚱한 인용은 버린다', () => {
  const evidence = [{ id: 'u:a', text: '통계해서 정기분포의 욕설을 본 적이 있다면 이 전체 넓이가 1이다 이런 거 하잖아요',
    source: { type: 'utterance', utteranceId: 'a', page: 4, startMs: 72000, endMs: 96000 }, uncertain: false }];
  const note = validateReview({ overview: '요약', checklist: [], sections: [{ title: '예시', pages: [], confusions: [], points: [
    { text: '정규분포 넓이 예시', kind: 'example', basis: 'lecture', citations: [{ id: 'u:a', quote: '정규분포의 확률을 본 적이 있다면 이 전체 넓이가 1이다' }] },
    { text: '지어낸 인용', kind: 'explain', basis: 'lecture', citations: [{ id: 'u:a', quote: '미분계수는 접선의 기울기와 같다' }] },
  ] }] }, evidence, []);
  assert.equal(note.sections[0].points[0].basis, 'lecture');
  assert.equal(note.sections[0].points[0].citations[0].source.startMs, 72000);
  assert.equal(note.sections[0].points[1].basis, 'general');
});

test('복습 노트 검사: 내용이 하나도 남지 않은 section은 버리고, 전부 비면 실패', () => {
  const evidence = [{ id: 'p:1:0', text: '자료', source: { type: 'page', page: 1 }, uncertain: false }];
  assert.throws(() => validateReview({ overview: '요약', checklist: [], sections: [
    { title: '빈 주제', pages: [1], points: [{ text: '', kind: 'concept', basis: 'lecture', citations: [] }], confusions: [] },
  ] }, evidence, []), /empty_answer/);
});

test('HTTP: 브라우저 클라이언트로 복습 노트를 받는다', async (t) => {
  const server = createRagServer({ provider: { name: 'test', generate: async ({ task, payload }) => {
    if (task === 'review') return modelOutput(payload);
    const u = payload.evidence.find((x) => x.source.type === 'utterance');
    return { kind: 'explain', text: u.text, uncertain: false, uncertaintyReasons: [], citations: [{ id: u.id, quote: u.text }] };
  } } });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(async () => { server.close(); server.closeAllConnections(); await once(server, 'close'); });
  const client = createRagClient({ lectureId: 'L', baseUrl: `http://127.0.0.1:${server.address().port}`, getElapsed: () => 50000 });
  await client.init(pages);
  for (const u of speech) await client.feed({ ...u, lectureId: 'L', confidence: null });
  const note = await client.review({ questions });
  assert.equal(note.sections.length, 2);
  assert.equal(note.unplacedQuestions.length, 1);
  await client.close();
});
