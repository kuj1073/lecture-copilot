// 강의 기록을 저장·복원·내보내기 위한 순수 함수들 (DOM·네트워크 없음 → node 테스트 가능)

import { initialState, RecordingStatus } from './store.js';

export const SNAPSHOT_VERSION = 1;

/** 화면 상태 → 저장용 스냅샷 (PDF Blob은 따로 저장) */
export function makeSnapshot(state, { elapsedMs = state.recording.pausedElapsedMs } = {}) {
  const { doc } = state;
  return {
    schemaVersion: SNAPSHOT_VERSION,
    id: state.lecture.id,
    title: state.lecture.title,
    createdAt: state.lecture.createdAt,
    updatedAt: Date.now(),
    mode: state.mode,
    doc: {
      kind: doc.kind, name: doc.name, pageCount: doc.pageCount,
      currentPage: doc.currentPage, slides: doc.slides, hasFile: Boolean(doc.file),
    },
    pages: state.pages,
    pageHistory: state.pageHistory,
    elapsedMs,
    utterances: state.utterances,
    memos: state.memos,
    // 답변 대기 중이던 질문은 "중단됨"으로 저장
    qa: state.qa.map((q) => (q.status === 'pending' ? { ...q, status: 'error', error: '페이지를 닫아 답변을 받지 못했습니다.' } : q)),
    review: state.review ?? null,
  };
}

/** 스냅샷 → 화면 상태. 녹음은 항상 중지 상태로 복원한다 */
export function restoreState(snapshot, { mode, file = null } = {}) {
  if (!snapshot || snapshot.schemaVersion !== SNAPSHOT_VERSION) throw new Error('지원하지 않는 기록 형식입니다.');
  const base = initialState({
    mode: mode ?? snapshot.mode,
    lecture: { id: snapshot.id, title: snapshot.title, createdAt: snapshot.createdAt },
  });
  const hasRecords = snapshot.utterances.length > 0;
  const kind = snapshot.doc.kind === 'pdf' && !file ? null : snapshot.doc.kind;
  return {
    ...base,
    doc: {
      ...base.doc,
      kind,
      name: snapshot.doc.name,
      file,
      pageCount: kind ? snapshot.doc.pageCount : 0,
      currentPage: snapshot.doc.currentPage || 1,
      slides: snapshot.doc.slides ?? [],
    },
    pages: snapshot.pages ?? [],
    pageHistory: snapshot.pageHistory ?? [],
    recording: {
      ...base.recording,
      status: hasRecords ? RecordingStatus.STOPPED : RecordingStatus.IDLE,
      pausedElapsedMs: snapshot.elapsedMs ?? lastRecordMs(snapshot),
    },
    utterances: snapshot.utterances ?? [],
    memos: snapshot.memos ?? [],
    qa: snapshot.qa ?? [],
    review: snapshot.review ?? null,
  };
}

function lastRecordMs(snapshot) {
  return Math.max(0, ...snapshot.utterances.map((u) => u.endMs ?? u.startMs ?? 0));
}

/** 목록에 보여줄 요약 */
export function summarize(snapshot) {
  return {
    id: snapshot.id,
    title: snapshot.title,
    createdAt: snapshot.createdAt,
    updatedAt: snapshot.updatedAt,
    materialName: snapshot.doc?.name ?? '',
    utterances: snapshot.utterances?.length ?? 0,
    memos: snapshot.memos?.length ?? 0,
    qa: snapshot.qa?.length ?? 0,
    durationMs: snapshot.elapsedMs ?? 0,
  };
}

/**
 * data 서버의 GET /lectures/{id} 또는 /load 응답 → 스냅샷.
 * data 기록에는 { type, text, timestamp, page }만 있어 종료 시각·발화 ID가 없다.
 * 없는 값은 지어내지 않고 시작 시각으로 채운다.
 */
export function snapshotFromDataApi(data, { title } = {}) {
  const records = Array.isArray(data.records) ? data.records : [];
  const id = String(data.lecture_id);
  const stt = records.filter((r) => r.type === 'stt');
  const memos = records.filter((r) => r.type === 'memo');
  const utterances = stt.map((r, i) => ({
    id: `data-utt-${i + 1}`, lectureId: id, text: r.text,
    startMs: Number(r.timestamp) || 0, endMs: Number(r.timestamp) || 0,
    page: Number.isInteger(r.page) ? r.page : null, confidence: null,
  }));
  const pages = Array.isArray(data.pages) ? data.pages.map((p) => ({ page: p.page, text: p.text ?? '' })) : [];
  return {
    schemaVersion: SNAPSHOT_VERSION,
    id,
    title: title ?? `${id} (서버 기록)`,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    mode: 'live',
    doc: {
      kind: pages.length ? 'slides' : null, name: pages.length ? '서버에 저장된 자료 (텍스트)' : '',
      pageCount: pages.length, currentPage: 1, slides: pages, hasFile: false,
    },
    pages,
    pageHistory: (data.page_history ?? []).map((h) => ({ page: h.page, atMs: Number(h.timestamp) || 0 })),
    elapsedMs: Math.max(0, ...records.map((r) => Number(r.timestamp) || 0)),
    utterances,
    memos: memos.map((r, i) => ({
      id: `data-memo-${i + 1}`, lectureId: id, kind: 'explain', text: r.text,
      page: Number.isInteger(r.page) ? r.page : null,
      startMs: Number(r.timestamp) || 0, endMs: Number(r.timestamp) || 0,
      utteranceIds: [], uncertain: false, uncertaintyReasons: [], revisions: [], method: 'data',
    })),
    qa: [],
  };
}

const KIND_LABEL = { concept: '개념', explain: '설명', example: '예시' };

export function formatClock(ms) {
  const total = Math.max(0, Math.floor((ms ?? 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** 강의 기록 → Markdown (페이지별 메모·발화, 질문과 답변) */
export function toMarkdown(state) {
  const lines = [`# ${state.lecture.title}`, ''];
  const date = new Date(state.lecture.createdAt);
  lines.push(`- 날짜: ${date.toLocaleString('ko-KR')}`);
  if (state.doc.name) lines.push(`- 자료: ${state.doc.name}`);
  lines.push(`- 녹음 길이: ${formatClock(state.recording.pausedElapsedMs)}`);
  lines.push('- 메모·발화의 페이지는 녹음 당시 화면에 열어둔 페이지 기준입니다.', '');

  const pages = new Set([...state.memos, ...state.utterances].map((x) => x.page ?? 0));
  for (const page of [...pages].sort((a, b) => a - b)) {
    lines.push(page ? `## ${page}페이지` : '## 페이지 미확인', '');
    const memos = state.memos.filter((m) => (m.page ?? 0) === page);
    if (memos.length) {
      lines.push('### 강의 메모', '');
      for (const m of memos) {
        const flag = m.uncertain ? ' ⚠ 확인 필요' : '';
        lines.push(`- **${KIND_LABEL[m.kind] ?? '메모'}** ${oneLine(m.text)} _(${formatClock(m.startMs)})_${flag}`);
      }
      lines.push('');
    }
    const utts = state.utterances.filter((u) => (u.page ?? 0) === page);
    if (utts.length) {
      lines.push('### 발화 기록', '');
      for (const u of utts) lines.push(`- \`${formatClock(u.startMs)}\` ${oneLine(u.text)}`);
      lines.push('');
    }
  }

  const answered = state.qa.filter((q) => q.status === 'done');
  if (answered.length) {
    lines.push('## 질문과 답변', '');
    for (const q of answered) {
      lines.push(`### Q. ${oneLine(q.question)}`, '', `_(${formatClock(q.askedAtMs)}, ${q.page ?? '-'}페이지에서 질문)_`, '');
      lines.push(q.answer ?? '', '');
      const refs = (q.sources ?? []).map(sourceLabel);
      if (refs.length) lines.push(`근거: ${refs.join(', ')}`, '');
    }
  }
  return lines.join('\n');
}

export function sourceLabel(src) {
  if (src.type === 'page') return `자료 p.${src.page}`;
  return `발화 ${formatClock(src.startMs)}${src.page ? ` (p.${src.page})` : ''}`;
}

function oneLine(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/** 파일 이름에 쓸 수 없는 문자 제거 */
export function safeFileName(name) {
  return String(name).replace(/[\\/:*?"<>|]+/g, '_').trim() || 'lecture';
}
