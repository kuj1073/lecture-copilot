// 복습 노트 대화상자: 만들기 / 미리보기 / Markdown 저장 / PDF로 저장(브라우저 인쇄)

import { store, isRecordingActive } from '../store.js';
import { el, emit } from '../util.js';
import { makeReview, exportReviewMarkdown, reviewMeta } from '../services/index.js';
import { reviewToHtml } from '../review.js';
import { makeDialog } from './dialogs.js';

const ERROR_TEXT = {
  provider_rate_limit: 'Gemini 무료 사용량 한도에 걸렸어요. 1분쯤 뒤에 다시 시도하세요.',
  provider_timeout: 'AI 정리가 너무 오래 걸려 중단됐어요. 다시 시도하세요.',
  empty_answer: 'AI가 정리할 내용을 만들지 못했어요. 다시 시도하세요.',
  invalid_model_output: 'AI 응답 형식이 맞지 않았어요. 다시 시도하세요.',
};
function describeError(err) {
  console.error('복습 노트 실패:', err);
  // fetch 자체가 실패한 경우만 연결 오류로 본다 (다른 TypeError까지 연결 오류로 보이면 원인을 못 찾음)
  if (err instanceof TypeError && /fetch|network|load failed/i.test(err.message)) return 'RAG 서버에 연결할 수 없어요. 서버가 켜져 있는지 확인하세요.';
  if (err instanceof TypeError) return `복습 노트를 만들지 못했어요: ${err.message} (페이지를 Ctrl+Shift+R로 새로고침한 뒤 다시 시도하세요)`;
  return ERROR_TEXT[err.message] ?? `복습 노트를 만들지 못했어요: ${err.message}`;
}

export function openReviewDialog() {
  const { dialog, body } = makeDialog('복습 노트');
  dialog.classList.add('wide');
  let busy = false;

  const makeBtn = el('button', { class: 'btn primary' }, '복습 노트 만들기');
  const mdBtn = el('button', { class: 'btn', onClick: exportReviewMarkdown }, 'Markdown 저장');
  const pdfBtn = el('button', { class: 'btn', title: '인쇄 창에서 대상(프린터)을 "PDF로 저장"으로 고르세요' }, 'PDF로 저장');
  const status = el('span', { class: 'muted' });
  // 미리보기와 인쇄를 같은 문서로: iframe 안의 HTML을 그대로 인쇄하면 화면에 보이는 모양 그대로 PDF가 된다
  const frame = el('iframe', { class: 'review-frame', title: '복습 노트 미리보기', hidden: true });

  body.append(
    el('p', { class: 'muted' }, '수업이 끝난 뒤 강의자료 전체, 수업 발화 전체, 수업 중에 한 질문(헷갈렸던 점)을 묶어 AI가 주제별로 정리합니다. '
      + '문장마다 근거(자료 페이지·발화 시각)가 붙고, 강의에 없는 보충 설명은 "일반 지식"으로 표시돼요.'),
    el('div', { class: 'dialog-actions review-actions' }, makeBtn, mdBtn, pdfBtn, status),
    frame);

  function render() {
    const s = store.get();
    const review = s.review;
    const recording = isRecordingActive(s);
    makeBtn.textContent = review ? '다시 만들기' : '복습 노트 만들기';
    makeBtn.disabled = busy || recording || !s.utterances.length;
    mdBtn.disabled = !review || busy;
    pdfBtn.disabled = !review || busy;
    status.textContent = busy ? 'AI가 정리하는 중이에요… (강의 길이에 따라 30초~1분)'
      : recording ? '녹음을 멈춘 뒤에 만들 수 있어요.'
        : !s.utterances.length ? '발화 기록이 있어야 만들 수 있어요.'
          : review ? `${new Date(review.createdAt).toLocaleString('ko-KR')}에 만든 노트` : '';
    frame.hidden = !review;
    if (review && frame.dataset.version !== String(review.createdAt)) {
      frame.dataset.version = String(review.createdAt);
      frame.srcdoc = reviewToHtml(review, reviewMeta(s));
    }
  }

  makeBtn.addEventListener('click', async () => {
    busy = true;
    render();
    try {
      await makeReview();
    } catch (err) {
      emit('toast', { message: describeError(err), type: 'error' });
    } finally {
      busy = false;
      if (dialog.open) render();
    }
  });
  pdfBtn.addEventListener('click', () => {
    const win = frame.contentWindow;
    if (!win) return;
    win.focus();
    win.print();
  });

  const unsubscribe = store.subscribe(() => { if (dialog.open) render(); });
  dialog.addEventListener('close', unsubscribe);
  dialog.showModal();
  render();
}
