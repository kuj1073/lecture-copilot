// 화면과 다른 모듈(stt / rag / data) 사이의 연결 지점.
// 컴포넌트는 이 파일의 함수만 부른다.
//
//   실제 모드(live): stt/src/adapter.js(Whisper) + rag/client.js(RAG 서버) + data API(backend.js)
//   데모 모드(demo): services/mock.js (서버·마이크 없이 동작)

import {
  store, RecordingStatus, elapsedMs, pageAt, initialState, hasContent, isRecordingActive,
  setRecording, setConnection, setLecture, setDoc, setPage, addUtterance, upsertMemo, upsertQa,
} from '../store.js';
import { uid, emit, debounce, download } from '../util.js';
import { makeSnapshot, restoreState, snapshotFromDataApi, toMarkdown, safeFileName } from '../lecture-io.js';
import { reviewToMarkdown } from '../review.js';
import * as archive from '../archive.js';
import { openPdf, extractPdfText, renderPageImage } from '../pdf.js';
import { setApiUrl } from './backend.js';
import { createDataSync } from './data-sync.js';
import { createMockStt, createMockRag, DEMO_SLIDES } from './mock.js';

let config = null;
let data = null;            // data 서버 동기화 (live 모드만)
let rag = null;             // { lectureId, client, ready, hydrated }
let stt = null;             // 현재 녹음 세션
const sentMemos = new Set(); // data 서버로 보낸 메모 id

const isLive = () => store.get().mode === 'live';
const toast = (message, type = 'info') => emit('toast', { message, type });

// ───────────────────────── 초기화 ─────────────────────────

export async function init({ config: cfg, mode }) {
  config = cfg;
  store.replace(initialState({ mode }));
  setApiUrl(config.dataUrl);

  if (mode === 'live') {
    data = createDataSync({ onState: (patch) => setConnection(patch) });
    setConnection({ stt: 'idle', rag: 'unknown', data: 'unknown' });
    checkRag();
  } else {
    setConnection({ stt: 'mock', rag: 'mock', data: 'mock' });
  }

  watchPages();
  watchAutosave();
  await restoreLast();
}

async function checkRag() {
  try {
    const res = await fetch(`${config.ragUrl}/health`, { signal: AbortSignal.timeout(2000) });
    const body = await res.json();
    setConnection({ rag: 'ok', ragProvider: body.provider ?? 'extractive' });
    return true;
  } catch {
    setConnection({ rag: 'offline' });
    return false;
  }
}

/** 페이지 이동 이력을 data 서버로 보낸다 */
function watchPages() {
  let sent = 0;
  let lectureId = null;
  store.subscribe((s) => {
    if (s.lecture.id !== lectureId) { lectureId = s.lecture.id; sent = s.pageHistory.length; return; }
    if (s.pageHistory.length < sent) sent = 0;
    while (sent < s.pageHistory.length) {
      const { page, atMs } = s.pageHistory[sent];
      sent += 1;
      if (isLive() && s.doc.kind) data.page(lectureId, page, atMs);
    }
  });
}

// ───────────────────────── 자동 저장 ─────────────────────────

const autosave = debounce(async () => {
  const s = store.get();
  if (!hasContent(s)) return;
  try {
    await archive.saveSnapshot(makeSnapshot(s, { elapsedMs: elapsedMs(s) }));
  } catch (err) {
    console.warn('자동 저장 실패:', err);
  }
}, 1200);

function watchAutosave() {
  let prev = null;
  store.subscribe((s) => {
    const sig = [s.lecture.id, s.lecture.title, s.doc.kind, s.doc.name, s.doc.currentPage,
      s.utterances.length, s.memos.length, s.qa.length, s.qa.map((q) => q.status).join(''),
      s.memos.reduce((n, m) => n + (m.version ?? 1), 0), s.recording.status, s.review?.createdAt ?? ''].join('|');
    if (sig !== prev) { prev = sig; autosave(); }
  });
  window.addEventListener('beforeunload', (e) => {
    autosave.flush();
    if (isRecordingActive()) { e.preventDefault(); e.returnValue = ''; }
  });
}

async function restoreLast() {
  const id = archive.lastLectureId();
  if (!id) return;
  try {
    await openLecture(id, { quiet: true });
  } catch (err) {
    console.warn('지난 강의를 복원하지 못했습니다:', err);
  }
}

// ───────────────────────── RAG 세션 ─────────────────────────

async function createRag(lectureId) {
  const common = {
    lectureId,
    getElapsed: () => elapsedMs(),
    onMemo: (memo) => handleMemo(lectureId, memo),
  };
  if (!isLive()) return createMockRag(common);
  const { createRagClient } = await import('../../../rag/client.js');
  return createRagClient({
    ...common,
    baseUrl: config.ragUrl,
    token: config.ragToken,
    onError: (err) => {
      if (/AI 메모 개선/.test(err.message)) return; // 메모별 표시로 충분
      setConnection({ rag: 'error' });
      toast(`RAG 오류: ${err.message}`, 'error');
    },
  });
}

/** 현재 강의의 RAG 세션을 준비한다. 복원한 강의라면 지난 발화를 다시 넣는다 */
function ensureRag() {
  const s = store.get();
  if (rag?.lectureId === s.lecture.id) return rag.ready;
  if (rag) closeRag();
  const lectureId = s.lecture.id;
  const session = { lectureId, client: null, ready: null };
  session.ready = (async () => {
    session.client = await createRag(lectureId);
    await session.client.init(store.get().pages);
    const past = store.get().utterances;
    for (const u of past) {
      session.client.feed(u, { receivedAtMs: Math.max(u.endMs ?? 0, u.startMs ?? 0) }).catch(() => {});
    }
    if (isLive()) setConnection({ rag: 'ok' });
    return session.client;
  })();
  session.ready.catch((err) => {
    if (rag === session) rag = null; // 다음 동작에서 다시 시도
    const prev = store.get().connections.rag;
    if (isLive() && prev !== 'offline' && prev !== 'error') {
      toast(`RAG 서버에 연결하지 못했습니다 (${config.ragUrl}). 메모·질문 기능이 멈춥니다.`, 'error');
    }
    if (isLive()) setConnection({ rag: err instanceof TypeError ? 'offline' : 'error' });
  });
  rag = session;
  return session.ready;
}

function closeRag() {
  const old = rag;
  rag = null;
  old?.ready.then((client) => client.close()).catch(() => {});
}

function handleMemo(lectureId, memo) {
  if (store.get().lecture.id !== lectureId) return;
  upsertMemo(memo);
  const final = memo.generationStatus !== 'pending';
  if (final && isLive() && !sentMemos.has(memo.id)) {
    sentMemos.add(memo.id);
    data.memo(lectureId, memo);
  }
}

// ───────────────────────── 녹음 ─────────────────────────

async function createSttSession() {
  const callbacks = {
    getElapsed: () => elapsedMs(),
    getPageAt: (atMs) => pageAt(atMs),
    onPending: (n) => setRecording({ pendingChunks: n }),
    onStatus: (status) => handleSttStatus(status),
    onUtterance: (u) => handleUtterance(u),
  };
  if (!isLive()) return createMockStt(callbacks);
  const { createStt } = await import('../../../stt/src/adapter.js');
  return createStt(callbacks);
}

function handleSttStatus(status) {
  const s = store.get();
  if (status === RecordingStatus.RECORDING) {
    // 모델 준비가 끝나고 실제로 녹음이 시작된 시점부터 시간을 센다
    setRecording({ status, preparing: false, error: null, startedAt: s.recording.startedAt ?? Date.now() });
    if (isLive()) setConnection({ stt: 'ready' });
    return;
  }
  if (status === RecordingStatus.ERROR) {
    setRecording({ status, preparing: false, pausedElapsedMs: elapsedMs(), startedAt: null,
      error: s.recording.error ?? '음성 인식 중 오류가 발생했습니다.' });
    if (isLive()) setConnection({ stt: 'error' });
    return;
  }
  if (s.recording.status !== status) setRecording({ status });
}

function handleUtterance(u) {
  const s = store.get();
  const utterance = {
    id: uid('utt'),
    lectureId: s.lecture.id,
    confidence: null,
    ...u,
    page: u.page ?? pageAt(u.startMs),
  };
  addUtterance(utterance);
  if (isLive()) data.utterance(utterance.lectureId, utterance);
  ensureRag()
    .then((client) => (rag?.lectureId === utterance.lectureId ? client.feed(utterance) : null))
    .catch(() => {});
}

function describeStartError(err) {
  const name = err?.name ?? '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return '마이크 권한이 거부되었습니다. 주소창의 자물쇠 아이콘에서 마이크를 허용한 뒤 다시 시도하세요.';
  if (name === 'NotFoundError') return '사용할 수 있는 마이크가 없습니다.';
  if (name === 'NotReadableError') return '다른 프로그램이 마이크를 사용 중입니다.';
  const message = String(err?.message ?? err ?? '').trim();
  if (!message || /fetch|network|load|import|worker/i.test(message)) {
    return `음성 인식 모델(Whisper)을 불러오지 못했습니다. 인터넷 연결을 확인한 뒤 다시 시도하세요.${message ? ` (${message})` : ''}`;
  }
  return `녹음을 시작하지 못했습니다: ${message}`;
}

export async function startRecording() {
  if (isRecordingActive()) return;
  setRecording({ preparing: true, error: null, startedAt: null });
  if (isLive()) setConnection({ stt: 'loading' });
  ensureRag().catch(() => {});
  try {
    stt = await createSttSession();
    await stt.start();
    // 일부 엔진은 RECORDING 상태를 따로 알리지 않으므로 여기서도 확정한다
    if (store.get().recording.preparing) handleSttStatus(RecordingStatus.RECORDING);
    // 녹음 시작 시점의 페이지를 이력에 남긴다 (발화-페이지 연결 기준)
    const cur = store.get();
    if (cur.doc.pageCount && cur.pageHistory.at(-1)?.page !== cur.doc.currentPage) setPage(cur.doc.currentPage);
  } catch (err) {
    console.error(err);
    stt = null;
    setRecording({ status: RecordingStatus.ERROR, preparing: false, startedAt: null, error: describeStartError(err) });
    if (isLive()) setConnection({ stt: 'error' });
  }
}

export async function stopRecording() {
  if (!stt) return;
  const session = stt;
  stt = null;
  setRecording({ pausedElapsedMs: elapsedMs(), startedAt: null, status: RecordingStatus.PROCESSING });
  try {
    await session.stop(); // 마지막으로 입력된 음성까지 처리
  } catch (err) {
    setRecording({ status: RecordingStatus.ERROR, error: `중지 중 오류: ${err.message}` });
  }
  if (store.get().recording.status !== RecordingStatus.ERROR) setRecording({ status: RecordingStatus.STOPPED, pendingChunks: 0 });
  // 남은 AI 메모 정리를 기다린 뒤 저장
  try { await (await ensureRag()).flush(); } catch { /* 연결 오류는 이미 안내 */ }
  if (isLive()) data.save(store.get().lecture.id);
  autosave.flush();
}

// ───────────────────────── 질문·답변 ─────────────────────────

/** 질문 보내기. 답변을 기다리는 동안에도 녹음·메모는 계속된다 */
export async function ask(question, { retryOf } = {}) {
  const s = store.get();
  const id = retryOf ?? uid('qa');
  const askedAtMs = elapsedMs(s);
  upsertQa({
    id, question, askedAtMs, page: s.doc.pageCount ? s.doc.currentPage : null,
    status: 'pending', answer: null, sources: [], statements: [], differences: [], error: null,
    pendingChunksAtAsk: s.recording.pendingChunks,
  });
  try {
    const client = await ensureRag();
    const res = await client.ask(question, { askedAtMs, currentPage: s.doc.pageCount ? s.doc.currentPage : null });
    upsertQa({
      id, status: 'done', answer: res.text, sources: res.sources ?? [], statements: res.statements ?? [],
      differences: res.differences ?? [], insufficient: Boolean(res.insufficient), uncertain: Boolean(res.uncertain),
      method: res.method ?? null, degraded: Boolean(res.degraded), generationError: res.generationError ?? null,
    });
  } catch (err) {
    const message = err instanceof TypeError
      ? 'RAG 서버에 연결할 수 없습니다. 서버(rag 폴더에서 npm start)가 켜져 있는지 확인한 뒤 다시 시도하세요.'
      : err.message;
    upsertQa({ id, status: 'error', error: message });
  }
}

/** 실패한 질문 다시 보내기 (전송 실패한 발화가 있으면 먼저 재전송) */
export async function retryQuestion(id) {
  const item = store.get().qa.find((q) => q.id === id);
  if (!item) return;
  try { await (await ensureRag()).retryFailed(); } catch { /* ask에서 다시 안내 */ }
  return ask(item.question, { retryOf: id });
}

// ───────────────────────── 강의자료 ─────────────────────────

/** 기록이 있는 강의에 다른 자료를 열면 새 강의로 분리한다 (다른 강의의 기록이 섞이지 않게) */
async function prepareLectureForMaterial() {
  const s = store.get();
  if (s.utterances.length || s.qa.length || s.doc.kind) {
    await newLecture({ quiet: true });
    toast('새 자료를 열어 새 강의로 시작합니다. 이전 강의는 "강의 기록"에 저장되어 있어요.');
  }
}

export async function openMaterial(file) {
  if (isRecordingActive()) { toast('녹음 중에는 자료를 바꿀 수 없습니다. 녹음을 먼저 중지하세요.', 'error'); return; }
  const ext = file.name.split('.').pop().toLowerCase();
  if (!['pdf', 'pptx', 'ppt'].includes(ext)) { toast('PDF 또는 PPTX 파일만 열 수 있습니다.', 'error'); return; }
  if (ext === 'ppt') { toast('예전 형식(.ppt)은 지원하지 않습니다. PowerPoint에서 .pptx나 PDF로 저장한 뒤 열어 주세요.', 'error'); return; }

  await prepareLectureForMaterial();
  const lectureId = store.get().lecture.id;
  setDoc({ loading: `${file.name} 불러오는 중…` });

  try {
    let serverPages = null;
    if (isLive()) serverPages = await data.upload(lectureId, file);

    if (ext === 'pptx') {
      if (!serverPages) throw new Error('PPTX는 data 서버에서 텍스트를 추출해 보여줍니다. data 서버를 켜거나 PDF로 저장해 열어 주세요.');
      if (!serverPages.length) throw new Error('슬라이드를 찾지 못했습니다.');
      store.update({
        doc: { ...store.get().doc, kind: 'slides', name: file.name, file: null, pageCount: serverPages.length, currentPage: 1, slides: serverPages, loading: null },
        pages: serverPages, pageHistory: [],
      });
    } else {
      const pdf = await openPdf(file);
      const pages = serverPages ?? await extractPdfText(file).catch(() => []);
      store.update({
        doc: { ...store.get().doc, kind: 'pdf', name: file.name, file, pageCount: pdf.numPages, currentPage: 1, slides: [], loading: null },
        pages, pageHistory: [],
      });
      await archive.saveMaterial(lectureId, file).catch((err) => console.warn('자료 보관 실패', err));
    }
    if (/^\d+월 \d+일 강의$/.test(store.get().lecture.title)) setLecture({ title: file.name.replace(/\.[^.]+$/, '') });
    setPage(1);
    await syncRagPages();
    if (ext === 'pdf') recognizeImagePages(lectureId, file).catch((err) => console.warn('이미지 페이지 글자 인식 실패:', err));
  } catch (err) {
    console.error(err);
    setDoc({ loading: null });
    toast(err.message, 'error');
  }
}

export async function openDemoMaterial() {
  if (isRecordingActive()) return;
  await prepareLectureForMaterial();
  store.update({
    doc: { ...store.get().doc, kind: 'slides', name: '데모 강의자료 (운영체제 5주차)', file: null, pageCount: DEMO_SLIDES.length, currentPage: 1, slides: DEMO_SLIDES, loading: null },
    pages: DEMO_SLIDES, pageHistory: [],
  });
  setLecture({ title: '운영체제 5주차 (데모)' });
  setPage(1);
  await syncRagPages();
}

// ───────────────────────── 이미지 페이지 글자 인식 ─────────────────────────
// 교재 스캔·수식 캡처처럼 본문이 그림인 PDF는 글자가 제목 정도만 뽑혀서 RAG가 자료로 쓸 수 없다.
// 글자가 거의 없는 페이지만 그림으로 그려 RAG 서버(Gemini)에 보내 글자를 읽어 오고, 페이지 텍스트에 덧붙인다.

const OCR_MIN_CHARS = 40; // 공백·숫자를 뺀 글자 수가 이보다 적으면 그림 페이지로 본다
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const needsOcr = (page) => !page.ocr && page.text.replace(/[\s\d]/gu, '').length < OCR_MIN_CHARS;

async function recognizeImagePages(lectureId, file) {
  if (!isLive() || !file) return;
  if (store.get().connections.ragProvider !== 'gemini') await checkRag();
  if (store.get().connections.ragProvider !== 'gemini') return; // Gemini 키가 없으면 건너뛴다
  const targets = store.get().pages.filter(needsOcr).map((p) => p.page);
  if (!targets.length) return;

  const { recognizeSlideImage } = await import('../../../rag/client.js');
  toast(`글자가 그림으로 된 페이지 ${targets.length}개를 읽는 중이에요. 끝나면 메모·질문에 자동으로 반영돼요.`);
  let done = 0;
  let failed = 0;
  for (const page of targets) {
    if (store.get().lecture.id !== lectureId) return; // 다른 강의로 바뀌면 중단
    try {
      const image = await renderPageImage(file, page);
      let text = '';
      for (let attempt = 0; ; attempt += 1) {
        try {
          text = await recognizeSlideImage({ baseUrl: config.ragUrl, token: config.ragToken, image });
          break;
        } catch (err) {
          if (err.status !== 429 || attempt >= 3) throw err; // 무료 등급 분당 한도에 걸리면 기다렸다 다시
          await sleep(8000 * 2 ** attempt);
        }
      }
      if (store.get().lecture.id !== lectureId) return;
      store.update({
        pages: store.get().pages.map((p) => (p.page === page
          ? { ...p, text: text ? `${p.text}\n${text}`.trim() : p.text, ocr: true } : p)),
      });
      done += 1;
      await syncRagPages(); // 다 끝나길 기다리지 않고 읽은 페이지부터 바로 RAG에 반영
    } catch (err) {
      failed += 1;
      console.warn(`${page}페이지 글자 인식 실패:`, err);
    }
  }
  autosave();
  toast(failed
    ? `그림 페이지 ${done}개의 글자를 읽었고 ${failed}개는 실패했어요.`
    : `그림 페이지 ${done}개의 글자를 읽었어요.`);
}

async function syncRagPages() {
  if (!rag || rag.lectureId !== store.get().lecture.id) return; // 세션은 처음 필요할 때 자료와 함께 만든다
  try {
    await (await rag.ready).setPages(store.get().pages);
  } catch (err) {
    toast(`RAG에 자료를 전달하지 못했습니다: ${err.message}`, 'error');
  }
}

// ───────────────────────── 강의 관리 ─────────────────────────

export function renameLecture(title) {
  const t = String(title).trim().slice(0, 100);
  if (t) setLecture({ title: t });
}

async function leaveCurrentLecture() {
  const s = store.get();
  if (hasContent(s)) {
    await archive.saveSnapshot(makeSnapshot(s, { elapsedMs: elapsedMs(s) })).catch(() => {});
    if (isLive() && s.utterances.length) data.save(s.lecture.id);
  }
  closeRag();
  sentMemos.clear();
}

export async function newLecture({ quiet = false } = {}) {
  if (isRecordingActive()) { toast('녹음 중에는 새 강의를 시작할 수 없습니다.', 'error'); return; }
  await leaveCurrentLecture();
  const { mode, connections } = store.get();
  store.replace({ ...initialState({ mode }), connections: { ...connections, stt: isLive() ? 'idle' : 'mock' } });
  archive.rememberLast(null);
  if (!quiet) toast('새 강의를 시작합니다.');
}

export async function openLecture(id, { quiet = false } = {}) {
  if (isRecordingActive()) { toast('녹음 중에는 다른 강의를 열 수 없습니다.', 'error'); return; }
  const snapshot = await archive.getSnapshot(id);
  if (!snapshot) throw new Error('저장된 강의를 찾지 못했습니다.');
  if (store.get().lecture.id !== id) await leaveCurrentLecture();
  const file = snapshot.doc?.hasFile ? await archive.getMaterial(id).catch(() => null) : null;
  const { mode, connections } = store.get();
  const state = restoreState(snapshot, { mode, file });
  store.replace({ ...state, connections });
  for (const m of state.memos) sentMemos.add(m.id); // 이미 보낸 것으로 간주
  archive.rememberLast(id);
  if (snapshot.doc?.hasFile && !file) toast('자료 파일을 찾지 못했습니다. 같은 PDF를 다시 열면 새 강의로 열립니다.', 'error');
  if (!quiet) toast(`"${snapshot.title}" 기록을 열었습니다.`);
  // 지난번에 글자 인식이 끝나기 전에 닫았으면 남은 페이지만 이어서 읽는다
  if (file && state.doc.kind === 'pdf') recognizeImagePages(id, file).catch((err) => console.warn('이미지 페이지 글자 인식 실패:', err));
}

export async function loadLectureFromServer(id) {
  if (!isLive()) throw new Error('서버에서 불러오기는 실제 모드에서만 됩니다.');
  if (isRecordingActive()) throw new Error('녹음 중에는 불러올 수 없습니다.');
  const raw = await data.load(id);
  const snapshot = snapshotFromDataApi(raw);
  await archive.saveSnapshot(snapshot);
  await openLecture(snapshot.id);
}

export async function removeLecture(id) {
  if (store.get().lecture.id === id) {
    if (isRecordingActive()) throw new Error('녹음 중인 강의는 지울 수 없습니다.');
    await archive.deleteLecture(id);
    closeRag();
    const { mode, connections } = store.get();
    store.replace({ ...initialState({ mode }), connections });
    return;
  }
  await archive.deleteLecture(id);
}

export const listLectures = () => archive.listLectures();

export function exportMarkdown() {
  const s = store.get();
  const state = { ...s, recording: { ...s.recording, pausedElapsedMs: elapsedMs(s) } };
  download(`${safeFileName(s.lecture.title)}.md`, toMarkdown(state));
}

// ───────────────────────── 복습 노트 ─────────────────────────
// 수업이 끝난 뒤 강의자료 전체 + 발화 전체 + 수업 중 질문(헷갈린 점)을 AI가 주제별로 정리한다.
// 질문·답변 기록은 브라우저가 보관하고 있으므로 여기서 함께 보낸다.

export async function makeReview() {
  const s = store.get();
  if (isRecordingActive(s)) throw new Error('녹음을 멈춘 뒤에 만들 수 있어요.');
  if (!s.utterances.length) throw new Error('발화 기록이 없어 복습 노트를 만들 수 없어요.');
  const lectureId = s.lecture.id;
  const questions = s.qa.filter((q) => q.status === 'done' && q.answer)
    .map((q) => ({ question: q.question, answer: q.answer, askedAtMs: q.askedAtMs, page: q.page ?? null }));
  let result;
  try {
    result = await (await ensureRag()).review({ questions });
  } catch (err) {
    // RAG 서버를 다시 켜서 서버에 이 강의가 없으면: 세션을 새로 만들어 자료·발화를 다시 넣고 한 번 더 시도
    if (!/먼저 강의를 생성/.test(err.message)) throw err;
    closeRag();
    result = await (await ensureRag()).review({ questions });
  }
  if (store.get().lecture.id !== lectureId) return null; // 기다리는 동안 다른 강의로 바뀜
  const review = { ...result, createdAt: Date.now() };
  store.update({ review });
  autosave.flush();
  return review;
}

/** 복습 노트 머리말에 쓸 강의 정보 */
export function reviewMeta(s = store.get()) {
  return {
    title: s.lecture.title,
    date: new Date(s.lecture.createdAt).toLocaleDateString('ko-KR', { dateStyle: 'long' }),
    material: s.doc.name || '',
    durationMs: elapsedMs(s),
  };
}

export function exportReviewMarkdown() {
  const s = store.get();
  if (!s.review) return;
  download(`${safeFileName(s.lecture.title)} 복습 노트.md`, reviewToMarkdown(s.review, reviewMeta(s)));
}

export async function retrySync() {
  if (!isLive()) return;
  data.retryNow();
  // RAG가 다시 살아나면 그동안 쌓인 발화로 메모를 만든다
  if (await checkRag() && store.get().utterances.length) ensureRag().catch(() => {});
}
