// 질문·답변 영역: 질문 입력, 답변 표시, 근거(자료 페이지·발화 구간) 표시, 자료·발화 차이, 이전 질문과 답변.
// 답변을 기다리는 동안에도 녹음·메모 누적은 계속되고 입력창도 막지 않는다.

import { store, setPage } from '../store.js';
import { el, formatTime, isNearBottom, emit, plainMath } from '../util.js';
import { sourceLabel } from '../lecture-io.js';
import { ask, retryQuestion } from '../services/index.js';

const EXAMPLES = ['방금 말한 개념이 뭐야?', '지금까지 배운 거 정리해 줘', '앞 페이지 내용과 어떻게 달라?'];

export function mountQaPanel(root) {
  const list = el('div', { class: 'qa-list', 'aria-live': 'polite' });
  const body = el('div', { class: 'pane-body' }, list);
  const input = el('textarea', { id: 'qa-input', rows: 1, placeholder: '궁금한 점을 질문하세요 (Enter 전송 · Shift+Enter 줄바꿈)', title: '/ 키를 누르면 여기로 이동합니다', 'aria-label': '질문 입력', maxlength: 2000 });
  const send = el('button', { class: 'btn primary', type: 'submit' }, '질문');
  const form = el('form', { class: 'qa-form' }, input, send);
  const modeNote = el('span', { class: 'head-note' });

  root.append(el('div', { class: 'pane-head' }, '질문 · 답변', el('span', { class: 'spacer' }), modeNote), body, form);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    input.value = '';
    autosize();
    ask(q);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  function autosize() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(120, input.scrollHeight + 2)}px`;
  }
  input.addEventListener('input', autosize);

  // "/" 키로 질문 입력창으로 이동
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !e.target.closest('input, textarea, [contenteditable], dialog')) {
      e.preventDefault();
      input.focus();
    }
  });

  function openSource(src) {
    if (src.type === 'utterance') emit('show-utterances', { ids: [src.utteranceId], page: src.page });
    else if (src.page) setPage(src.page);
  }

  function sourceChip(src, quote) {
    return el('button', { class: `chip ${src.type === 'page' ? 'src-page' : 'src-utt'}`, title: quote ? `“${plainMath(quote)}”` : '', onClick: () => openSource(src) },
      src.type === 'page' ? `📄 ${sourceLabel(src)}` : `🗣 ${sourceLabel(src)}`);
  }

  function citationList(citations = []) {
    return citations.map((c) => sourceChip(c.source, c.quote));
  }

  function answerBody(item) {
    if (item.statements?.length) {
      // 강의 근거가 있는 문장은 출처(페이지·발화 시각), AI가 일반 지식으로 보탠 문장은 "일반 지식" 표시
      return el('ul', { class: 'statements' }, item.statements.map((st) =>
        el('li', {}, el('span', {}, plainMath(st.text)), st.basis === 'general'
          ? el('span', { class: 'chip muted', title: '강의자료와 발화에 없는 내용을 AI가 일반 지식으로 보충했습니다' }, '일반 지식')
          : el('span', { class: 'cites' }, citationList(st.citations)))));
    }
    return el('div', { class: 'answer-text' }, plainMath(item.answer ?? ''));
  }

  function quotes(item) {
    const cites = [...(item.statements ?? []).flatMap((s) => s.citations ?? []),
      ...(item.differences ?? []).flatMap((d) => d.citations ?? [])];
    const seen = new Set();
    const unique = cites.filter((c) => c.quote && !seen.has(c.id) && seen.add(c.id));
    if (!unique.length) return null;
    return el('details', { class: 'quotes' },
      el('summary', {}, `근거 원문 ${unique.length}개 보기`),
      unique.map((c) => el('blockquote', {}, el('div', { class: 'quote-src' }, sourceChip(c.source)), plainMath(c.quote))));
  }

  function answerNode(item) {
    if (item.status === 'pending') {
      return el('div', { class: 'bubble a pending' }, 'AI 답변 생성 중… (녹음과 메모는 계속됩니다)');
    }
    if (item.status === 'error') {
      return el('div', { class: 'bubble a error' },
        el('span', { class: 'label' }, '답변 실패'),
        item.error ?? '답변을 받지 못했습니다.',
        el('div', { class: 'memo-foot' }, el('button', { class: 'btn small', onClick: () => retryQuestion(item.id) }, '다시 시도')));
    }
    const methodLabel = item.method === 'gemini' ? 'AI 답변' : item.method === 'demo' ? '데모 답변' : '원문 근거 정리';
    const sourceChips = !item.statements?.length && item.sources?.length
      ? el('div', { class: 'memo-foot' }, el('span', { class: 'chip muted' }, '근거'), item.sources.map((s) => sourceChip(s))) : null;
    return el('div', { class: `bubble a${item.insufficient ? ' insufficient' : ''}` },
      el('span', { class: 'label', title: item.method === 'extractive' ? 'AI 생성 없이 자료·발화 원문에서 관련 문장을 찾아 정리했습니다' : '' }, methodLabel),
      item.insufficient
        ? el('div', { class: 'answer-text' }, '⚠ 강의 자료와 지금까지의 발화에서 근거를 충분히 찾지 못했습니다. ' + (item.answer && !/근거.*부족/.test(item.answer) ? item.answer : ''))
        : answerBody(item),
      sourceChips,
      item.differences?.length > 0 && el('div', { class: 'differences' },
        el('strong', {}, '자료와 발화가 다르게 설명한 부분'),
        item.differences.map((d) => el('div', {}, plainMath(d.explanation), el('span', { class: 'cites' }, citationList(d.citations))))),
      quotes(item),
      el('span', { class: 'scope' },
        `${formatTime(item.askedAtMs)} 시점까지의 발화 기준` + (item.page ? ` · ${item.page}페이지에서 질문` : '')
        + (item.pendingChunksAtAsk ? ` · 질문 당시 인식 중이던 음성 ${item.pendingChunksAtAsk}건 미반영` : '')
        + (item.generationError ? ` · AI 생성 실패로 원문 정리(${item.generationError})` : '')));
  }

  let lastSig = '';
  store.subscribe((s) => {
    modeNote.textContent = s.mode === 'demo' ? '데모 답변'
      : s.connections.rag === 'ok' ? (s.connections.ragProvider === 'gemini' ? 'Gemini' : '원문 기반 모드') : 'RAG 연결 안 됨';
    const sig = s.lecture.id + s.qa.map((x) => `${x.id}:${x.status}`).join('|');
    if (sig === lastSig) return;
    lastSig = sig;
    const follow = isNearBottom(body) || s.qa.at(-1)?.status === 'pending';
    if (!s.qa.length) {
      list.replaceChildren(el('div', { class: 'empty' },
        el('div', {}, '이해가 안 되는 부분을 바로 물어보세요. 예:'),
        el('div', { class: 'examples' }, EXAMPLES.map((q) =>
          el('button', { class: 'chip', type: 'button', onClick: () => { input.value = q; input.focus(); autosize(); } }, q)))));
      return;
    }
    list.replaceChildren(...s.qa.flatMap((item) => [
      el('div', { class: 'bubble q' }, item.question),
      answerNode(item),
    ]));
    if (follow) body.scrollTop = body.scrollHeight;
  });
}
