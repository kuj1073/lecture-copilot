// 상단바: 강의 제목(수정 가능), 모드·연결 상태, 새 강의 / 강의 기록 / 복습 노트 / 내보내기 / 설정

import { store, isRecordingActive } from '../store.js';
import { el } from '../util.js';
import { renameLecture, newLecture, exportMarkdown, retrySync } from '../services/index.js';
import { openLecturesDialog, openSettingsDialog } from './dialogs.js';
import { openReviewDialog } from './review-dialog.js';

const CONN_TEXT = {
  stt: { idle: '대기', loading: '모델 준비 중', ready: '동작 중', error: '오류', mock: '데모' },
  rag: { unknown: '확인 중', ok: '연결됨', error: '오류', offline: '연결 안 됨', mock: '데모' },
  data: { unknown: '대기', ok: '저장됨', syncing: '보내는 중', error: '오류(재시도 예정)', offline: '연결 안 됨(재시도 예정)', mock: '데모' },
};
const CONN_LEVEL = { ok: 'ok', ready: 'ok', syncing: 'busy', loading: 'busy', error: 'bad', offline: 'bad' };

export function mountTopbar(root) {
  const title = el('button', { class: 'lecture-title', title: '눌러서 강의 이름 바꾸기' });
  const titleInput = el('input', { class: 'lecture-title-input', hidden: true, maxlength: 100, 'aria-label': '강의 이름' });
  const modeBadge = el('span', { class: 'mode-badge' });
  const conns = Object.fromEntries(['stt', 'rag', 'data'].map((k) => [k, el('span', { class: 'conn', dataset: { key: k } })]));
  const connBox = el('button', { class: 'conns', title: '연결 상태 (눌러서 다시 연결 시도)', onClick: retrySync }, conns.stt, conns.rag, conns.data);
  const newBtn = el('button', { class: 'btn', onClick: () => newLecture() }, '새 강의');
  const listBtn = el('button', { class: 'btn', onClick: openLecturesDialog }, '강의 기록');
  const reviewBtn = el('button', { class: 'btn', onClick: openReviewDialog, title: '수업 후 강의자료·발화·질문을 AI가 주제별로 정리한 복습 노트 (Markdown·PDF 저장)' }, '복습 노트');
  const exportBtn = el('button', { class: 'btn', onClick: exportMarkdown, title: '메모·발화·질문답변을 Markdown 파일로 내려받기' }, '내보내기');
  const settingsBtn = el('button', { class: 'btn icon', onClick: openSettingsDialog, title: '설정', 'aria-label': '설정' }, '⚙');

  root.append(
    el('h1', { class: 'brand' }, 'lecture-copilot'),
    title, titleInput, modeBadge,
    el('span', { class: 'spacer' }),
    connBox, newBtn, listBtn, reviewBtn, exportBtn, settingsBtn);

  title.addEventListener('click', () => {
    titleInput.value = store.get().lecture.title;
    title.hidden = true;
    titleInput.hidden = false;
    titleInput.focus();
    titleInput.select();
  });
  const finish = (save) => {
    if (titleInput.hidden) return;
    if (save) renameLecture(titleInput.value);
    titleInput.hidden = true;
    title.hidden = false;
  };
  titleInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) finish(true);
    if (e.key === 'Escape') finish(false);
  });
  titleInput.addEventListener('blur', () => finish(true));

  store.subscribe((s) => {
    title.textContent = s.lecture.title;
    document.title = `${s.lecture.title} · lecture-copilot`;
    modeBadge.textContent = s.mode === 'demo' ? '데모 모드' : '실제 모드';
    modeBadge.dataset.mode = s.mode;
    modeBadge.title = s.mode === 'demo'
      ? '서버·마이크 없이 가짜 발화·메모·답변으로 동작합니다. 설정에서 바꿀 수 있어요.'
      : '실제 음성 인식(Whisper), RAG 서버, data 서버를 사용합니다.';

    const c = s.connections;
    for (const [key, node] of Object.entries(conns)) {
      const value = c[key];
      const text = CONN_TEXT[key][value] ?? value;
      const extra = key === 'data' && c.dataPending ? ` (${c.dataPending}건 대기)` : '';
      node.dataset.level = CONN_LEVEL[value] ?? 'idle';
      node.textContent = key.toUpperCase();
      node.title = `${{ stt: '음성 인식', rag: '메모·질의응답(RAG)', data: '기록 저장(data)' }[key]}: ${text}${extra}`;
    }
    connBox.hidden = s.mode === 'demo';

    const busy = isRecordingActive(s);
    newBtn.disabled = busy;
    listBtn.disabled = busy;
    newBtn.title = busy ? '녹음 중에는 새 강의를 시작할 수 없습니다' : '지금 강의를 저장하고 새 강의 시작';
    exportBtn.disabled = !(s.utterances.length || s.memos.length || s.qa.length);
    reviewBtn.disabled = !(s.utterances.length || s.review);
  });
}
