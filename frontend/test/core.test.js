// 실행: 저장소 최상위에서  node --test frontend/test/
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  store, initialState, pageAt, setPage, upsertMemo, addUtterance, hasContent, elapsedMs, RecordingStatus,
} from '../src/store.js';
import {
  makeSnapshot, restoreState, snapshotFromDataApi, toMarkdown, formatClock, safeFileName, summarize,
} from '../src/lecture-io.js';
import { normalizeConfig, loadConfig, resolveMode } from '../src/config.js';
import { plainMath } from '../src/util.js';

test('LaTeX 수식은 화면용 일반 텍스트로 바꾼다', () => {
  assert.equal(plainMath('변수 $x$가 $a$에 가까워질 때'), '변수 x가 a에 가까워질 때');
  assert.equal(plainMath('$\\lim_{x \\to a} f(x) = L$'), 'lim_x → a f(x) = L');
  assert.equal(plainMath('$\\lim_{x\\to a^-} f(x) = \\infty$'), 'lim_x→ a^- f(x) = ∞');
  assert.equal(plainMath('$\\frac{1}{x}$'), '(1)/(x)');
  assert.equal(plainMath('수식 없는 문장, 가격 3달러'), '수식 없는 문장, 가격 3달러');
});

function freshLecture(patch = {}) {
  store.replace({ ...initialState({ mode: 'demo' }), ...patch });
}

test('formatClock: 분:초, 1시간 이상은 시:분:초', () => {
  assert.equal(formatClock(0), '00:00');
  assert.equal(formatClock(65_400), '01:05');
  assert.equal(formatClock(3_725_000), '1:02:05');
  assert.equal(formatClock(-5), '00:00');
});

test('setPage는 범위를 넘지 않고 이동 이력을 남긴다', () => {
  freshLecture();
  store.update((s) => ({ doc: { ...s.doc, kind: 'slides', pageCount: 5 } }));
  setPage(1);
  setPage(3);
  setPage(99);
  setPage(5); // 같은 페이지 → 이력 추가 안 함
  const s = store.get();
  assert.equal(s.doc.currentPage, 5);
  assert.deepEqual(s.pageHistory.map((h) => h.page), [1, 3, 5]);
});

test('자료가 없으면 setPage는 아무것도 하지 않는다', () => {
  freshLecture();
  setPage(2);
  assert.equal(store.get().pageHistory.length, 0);
  assert.equal(pageAt(1000), null);
});

test('pageAt: 발화 당시 열어둔 페이지를 찾는다 (늦게 도착해도)', () => {
  const s = {
    ...initialState(),
    doc: { ...initialState().doc, kind: 'pdf', pageCount: 10, currentPage: 7 },
    pageHistory: [{ page: 1, atMs: 0 }, { page: 2, atMs: 10_000 }, { page: 7, atMs: 30_000 }],
  };
  assert.equal(pageAt(5_000, s), 1);
  assert.equal(pageAt(10_000, s), 2);
  assert.equal(pageAt(29_999, s), 2);
  assert.equal(pageAt(45_000, s), 7);
});

test('elapsedMs는 중지 후 이어서 녹음해도 이어진다', () => {
  const s = initialState();
  s.recording = { ...s.recording, pausedElapsedMs: 60_000, startedAt: Date.now() - 5_000 };
  const ms = elapsedMs(s);
  assert.ok(ms >= 65_000 && ms < 66_000);
});

test('upsertMemo: 같은 id는 교체하되 이전 버전을 보존하고, 옛 버전은 무시', () => {
  freshLecture();
  upsertMemo({ id: 'm1', text: '원문', version: 1, page: 1 });
  upsertMemo({ id: 'm1', text: 'AI 정리', version: 2, page: 1 });
  upsertMemo({ id: 'm1', text: '늦게 온 원문', version: 1, page: 1 });
  const [m] = store.get().memos;
  assert.equal(store.get().memos.length, 1);
  assert.equal(m.text, 'AI 정리');
  assert.equal(m.revisions[0].text, '원문');
});

test('upsertMemo: 서버가 준 revisions가 있으면 그대로 쓴다', () => {
  freshLecture();
  upsertMemo({ id: 'm2', text: 'v2', version: 2, revisions: [{ text: 'v1' }, { text: 'v2' }] });
  assert.equal(store.get().memos[0].revisions.length, 2);
});

test('addUtterance는 같은 id를 두 번 넣지 않는다', () => {
  freshLecture();
  addUtterance({ id: 'u1', text: 'a', startMs: 0, endMs: 1, page: 1 });
  addUtterance({ id: 'u1', text: 'a', startMs: 0, endMs: 1, page: 1 });
  assert.equal(store.get().utterances.length, 1);
  assert.ok(hasContent());
});

test('스냅샷 저장 → 복원: 녹음은 중지 상태로, 기록은 그대로', () => {
  freshLecture();
  store.update((s) => ({
    lecture: { ...s.lecture, title: '운영체제' },
    doc: { ...s.doc, kind: 'slides', name: 'demo', pageCount: 2, currentPage: 2, slides: [{ page: 1, text: 'a' }, { page: 2, text: 'b' }] },
    utterances: [{ id: 'u1', text: '안녕', startMs: 1000, endMs: 2000, page: 2 }],
    qa: [{ id: 'q1', question: '?', status: 'pending', askedAtMs: 2000 }],
    recording: { ...s.recording, status: RecordingStatus.RECORDING, startedAt: Date.now() },
  }));
  const snap = makeSnapshot(store.get(), { elapsedMs: 5000 });
  assert.equal(snap.qa[0].status, 'error', '대기 중 질문은 중단으로 저장');
  const restored = restoreState(JSON.parse(JSON.stringify(snap)), { mode: 'live' });
  assert.equal(restored.lecture.title, '운영체제');
  assert.equal(restored.recording.status, RecordingStatus.STOPPED);
  assert.equal(restored.recording.startedAt, null);
  assert.equal(restored.recording.pausedElapsedMs, 5000);
  assert.equal(restored.doc.currentPage, 2);
  assert.equal(restored.mode, 'live');
  assert.equal(summarize(snap).utterances, 1);
});

test('PDF 파일이 없으면 자료 없이 복원한다', () => {
  freshLecture();
  store.update((s) => ({ doc: { ...s.doc, kind: 'pdf', name: 'a.pdf', pageCount: 3, file: {} } }));
  const restored = restoreState(makeSnapshot(store.get()), { file: null });
  assert.equal(restored.doc.kind, null);
  assert.equal(restored.doc.pageCount, 0);
});

test('data 서버 응답 → 스냅샷 변환 (없는 값은 지어내지 않음)', () => {
  const snap = snapshotFromDataApi({
    lecture_id: 'L1',
    pages: [{ page: 1, text: '자료1' }, { page: 2, text: '자료2' }],
    page_history: [{ page: 1, timestamp: 0 }, { page: 2, timestamp: 5000 }],
    records: [
      { type: 'stt', text: '첫 발화', timestamp: 1000, page: 1 },
      { type: 'memo', text: '메모', timestamp: 1000, page: 1 },
      { type: 'stt', text: '둘째', timestamp: 6000, page: null },
    ],
  });
  assert.equal(snap.id, 'L1');
  assert.equal(snap.utterances.length, 2);
  assert.equal(snap.utterances[1].page, null);
  assert.equal(snap.utterances[0].endMs, 1000);
  assert.equal(snap.memos[0].text, '메모');
  assert.equal(snap.doc.kind, 'slides');
  assert.equal(snap.elapsedMs, 6000);
  assert.equal(restoreState(snap).utterances.length, 2);
});

test('Markdown 내보내기: 페이지별 메모·발화와 질문답변', () => {
  const s = initialState();
  s.lecture.title = '테스트 강의';
  s.memos = [{ id: 'm', kind: 'concept', text: '선점형 정의', page: 1, startMs: 1000, uncertain: true }];
  s.utterances = [{ id: 'u', text: '선점형이란\n빼앗는 것', page: 1, startMs: 1000 }];
  s.qa = [{ id: 'q', question: '선점형?', status: 'done', answer: '답', askedAtMs: 2000, page: 1, sources: [{ type: 'page', page: 1 }] }];
  const md = toMarkdown(s);
  assert.match(md, /^# 테스트 강의/);
  assert.match(md, /## 1페이지/);
  assert.match(md, /\*\*개념\*\* 선점형 정의 _\(00:01\)_ ⚠ 확인 필요/);
  assert.match(md, /`00:01` 선점형이란 빼앗는 것/);
  assert.match(md, /### Q\. 선점형\?/);
  assert.match(md, /근거: 자료 p\.1/);
});

test('safeFileName', () => {
  assert.equal(safeFileName('a/b:c?'), 'a_b_c_');
  assert.equal(safeFileName('  '), 'lecture');
});

test('설정: 잘못된 값은 기본값, ?mode= 우선', async () => {
  assert.equal(normalizeConfig({ mode: 'x', ragUrl: 'javascript:alert(1)' }).ragUrl, 'http://127.0.0.1:8010');
  assert.equal(normalizeConfig({ dataUrl: 'http://localhost:9000/' }).dataUrl, 'http://localhost:9000');
  const storage = { getItem: () => JSON.stringify({ mode: 'live' }), setItem() {} };
  assert.equal(loadConfig({ search: '', storage }).mode, 'live');
  assert.equal(loadConfig({ search: '?mode=demo', storage }).mode, 'demo');
  assert.equal(await resolveMode({ mode: 'auto', ragUrl: 'x' }, { probeImpl: async () => true }), 'live');
  assert.equal(await resolveMode({ mode: 'auto', ragUrl: 'x' }, { probeImpl: async () => false }), 'demo');
  assert.equal(await resolveMode({ mode: 'demo' }), 'demo');
});
