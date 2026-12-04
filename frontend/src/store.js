// 화면 전체가 공유하는 상태 저장소.
// 컴포넌트는 store.subscribe()로 변경을 받고, 아래 갱신 함수로만 상태를 바꾼다.
// 데이터 모양은 frontend/README.md의 "데이터 형식" 참고.

import { RecordingStatus } from '../../stt/src/status.js';

export { RecordingStatus };

export function newLectureId(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `lecture-${stamp}-${Math.random().toString(36).slice(2, 6)}`;
}

export function defaultTitle(now = new Date()) {
  return `${now.getMonth() + 1}월 ${now.getDate()}일 강의`;
}

export function initialState({ mode = 'demo', lecture } = {}) {
  const now = new Date();
  return {
    mode,                // 'live' | 'demo'
    lecture: {
      id: newLectureId(now),
      title: defaultTitle(now),
      createdAt: now.getTime(),
      ...lecture,
    },

    // 강의자료
    doc: {
      kind: null,        // 'pdf' | 'slides' | null   (slides: PPTX·데모처럼 텍스트로 받은 자료)
      name: '',
      file: null,        // PDF Blob (저장·다시 열기용, 직렬화하지 않음)
      pageCount: 0,
      currentPage: 1,
      slides: [],        // [{ page, text }]  slides일 때 화면에 그릴 내용
      zoom: 1,           // 1 = 화면 너비에 맞춤
      loading: null,     // 불러오는 중 안내 문구
    },
    pages: [],           // [{ page, text }]  RAG에 넘기는 페이지별 텍스트
    pageHistory: [],     // [{ page, atMs }]  atMs = 녹음 시작 기준 경과 ms

    recording: {
      status: RecordingStatus.IDLE,
      preparing: false,  // 마이크 권한·음성 인식 모델 준비 중
      startedAt: null,   // Date.now() 기준 이번 구간 시작 시각
      pausedElapsedMs: 0,
      error: null,
      pendingChunks: 0,  // 아직 인식 중인 음성 구간 수
    },

    connections: {
      stt: 'idle',       // idle | loading | ready | error | mock
      rag: 'unknown',    // unknown | ok | error | offline | mock
      data: 'unknown',   // unknown | ok | syncing | error | offline | mock
      dataPending: 0,
      ragProvider: null, // 'gemini' | 'extractive'
    },

    utterances: [],      // 발화 기록
    memos: [],           // 자동 메모 (같은 id는 최신 버전으로 교체, revisions에 이전 버전 보존)
    qa: [],              // 질문·답변
    review: null,        // 수업 후 복습 노트 (src/review.js 참고), 만들기 전에는 null
  };
}

class Store {
  constructor() {
    this.state = initialState();
    this.listeners = new Set();
  }

  get() {
    return this.state;
  }

  /** patch: 부분 객체 또는 (state) => 부분 객체 */
  update(patch) {
    const next = typeof patch === 'function' ? patch(this.state) : patch;
    if (!next) return;
    this.state = { ...this.state, ...next };
    for (const fn of this.listeners) fn(this.state);
  }

  subscribe(fn) {
    this.listeners.add(fn);
    fn(this.state);
    return () => this.listeners.delete(fn);
  }

  replace(state) {
    this.state = state;
    for (const fn of this.listeners) fn(this.state);
  }
}

export const store = new Store();

/** 녹음 시작 기준 현재 경과 시간(ms). 중지 후 이어서 녹음해도 이어진다 */
export function elapsedMs(state = store.get()) {
  const { startedAt, pausedElapsedMs } = state.recording;
  if (!startedAt) return pausedElapsedMs;
  return pausedElapsedMs + (Date.now() - startedAt);
}

/** 주어진 시점(ms)에 사용자가 열어두고 있던 페이지. 늦게 도착한 인식 결과의 페이지 연결에 쓴다 */
export function pageAt(atMs, state = store.get()) {
  if (!state.doc.pageCount) return null;
  let page = null;
  for (const entry of state.pageHistory) {
    if (entry.atMs <= atMs) page = entry.page;
    else break;
  }
  return page ?? state.pageHistory[0]?.page ?? state.doc.currentPage;
}

// ---- 갱신 함수 ----

export function setPage(page) {
  const s = store.get();
  if (!s.doc.pageCount) return;
  const clamped = Math.min(Math.max(1, Math.round(page) || 1), s.doc.pageCount);
  const last = s.pageHistory.at(-1);
  if (clamped === s.doc.currentPage && last?.page === clamped) return;
  const atMs = Math.max(elapsedMs(s), last?.atMs ?? 0);
  store.update({
    doc: { ...s.doc, currentPage: clamped },
    pageHistory: [...s.pageHistory, { page: clamped, atMs }],
  });
}

export function setDoc(patch) {
  store.update((s) => ({ doc: { ...s.doc, ...patch } }));
}

export function setRecording(patch) {
  store.update((s) => ({ recording: { ...s.recording, ...patch } }));
}

export function setConnection(patch) {
  store.update((s) => ({ connections: { ...s.connections, ...patch } }));
}

export function setLecture(patch) {
  store.update((s) => ({ lecture: { ...s.lecture, ...patch } }));
}

export function addUtterance(u) {
  store.update((s) => (s.utterances.some((x) => x.id === u.id) ? null : { utterances: [...s.utterances, u] }));
}

/** 메모는 누적만 한다. 같은 id가 다시 오면(AI 정리본 등) 교체하되 이전 버전을 revisions에 남긴다 */
export function upsertMemo(m) {
  store.update((s) => {
    const idx = s.memos.findIndex((x) => x.id === m.id);
    if (idx === -1) return { memos: [...s.memos, { ...m, revisions: m.revisions ?? [] }] };
    const prev = s.memos[idx];
    if ((m.version ?? 0) < (prev.version ?? 0)) return null; // 늦게 도착한 옛 버전은 무시
    const revisions = m.revisions?.length ? m.revisions
      : (prev.text !== m.text ? [...(prev.revisions ?? []), stripRevisions(prev)] : prev.revisions ?? []);
    const memos = s.memos.slice();
    memos[idx] = { ...prev, ...m, revisions };
    return { memos };
  });
}

function stripRevisions({ revisions, ...rest }) {
  return rest;
}

export function upsertQa(item) {
  store.update((s) => {
    const idx = s.qa.findIndex((x) => x.id === item.id);
    if (idx === -1) return { qa: [...s.qa, item] };
    const qa = s.qa.slice();
    qa[idx] = { ...qa[idx], ...item };
    return { qa };
  });
}

/** 강의에 남길 만한 내용이 있는지 (자료나 기록) */
export function hasContent(state = store.get()) {
  return Boolean(state.doc.kind || state.utterances.length || state.memos.length || state.qa.length);
}

export function isRecordingActive(state = store.get()) {
  const { status, preparing } = state.recording;
  return preparing || status === RecordingStatus.RECORDING || status === RecordingStatus.PROCESSING;
}
