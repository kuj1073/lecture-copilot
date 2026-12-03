// 메모 영역: 자동 메모와 발화 기록을 탭으로 구분해 보여준다.
// - 페이지 칩: 해당 페이지로 이동
// - 시간 칩: 메모의 근거가 된 발화를 발화 기록에서 강조
// - AI 정리본이 있으면 "원문 보기"로 이전 버전 확인

import { store, setPage } from '../store.js';
import { el, formatTime, isNearBottom, on, emit, plainMath } from '../util.js';

const KIND_LABEL = { concept: '개념', explain: '설명', example: '예시' };
// Whisper는 신뢰도를 주지 않는다 → 모든 메모가 "확인 필요"가 되지 않게 이 사유만으로는 강조하지 않는다
const SOFT_REASONS = new Set(['음성 인식 신뢰도 미제공']);

export function mountNotesPanel(root) {
  let tab = 'memo';
  let onlyCurrentPage = false;
  let query = '';
  let lastSig = '';
  const expanded = new Set(); // 원문 보기 펼친 메모

  const memoTab = el('button', { class: 'tab', role: 'tab', id: 'tab-memo' }, '강의 메모 ', el('span', { class: 'count' }));
  const uttTab = el('button', { class: 'tab', role: 'tab', id: 'tab-utt' }, '발화 기록 ', el('span', { class: 'count' }));
  const filter = el('input', { type: 'checkbox' });
  const search = el('input', { type: 'search', class: 'search', placeholder: '검색', 'aria-label': '메모·발화 검색' });
  const body = el('div', { class: 'pane-body', role: 'tabpanel', tabindex: '0' });
  const legend = el('div', { class: 'pane-note' });

  root.append(
    el('div', { class: 'pane-head' },
      el('div', { class: 'tabs', role: 'tablist' }, memoTab, uttTab),
      el('span', { class: 'spacer' }),
      search,
      el('label', { class: 'filter' }, filter, '현재 페이지만')),
    legend,
    body);

  const rerender = () => { lastSig = ''; render(store.get()); };
  memoTab.addEventListener('click', () => { tab = 'memo'; rerender(); });
  uttTab.addEventListener('click', () => { tab = 'utt'; rerender(); });
  filter.addEventListener('change', () => { onlyCurrentPage = filter.checked; rerender(); });
  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); rerender(); });

  // 다른 영역(메모·답변 근거)에서 발화를 보여달라고 할 때
  on('show-utterances', ({ ids = [], page } = {}) => {
    if (page) setPage(page);
    tab = 'utt';
    onlyCurrentPage = false; filter.checked = false;
    query = ''; search.value = '';
    rerender();
    let first = true;
    for (const id of ids) {
      const node = body.querySelector(`[data-id="${CSS.escape(id)}"]`);
      if (!node) continue;
      if (first) { node.scrollIntoView({ block: 'center' }); first = false; }
      node.classList.remove('flash');
      void node.offsetWidth;
      node.classList.add('flash');
    }
  });

  function pageChip(page) {
    if (!page) return el('span', { class: 'chip', title: '자료를 열기 전 발화라 페이지가 연결되지 않았습니다' }, 'p.-');
    return el('button', { class: 'chip', title: `${page}페이지로 이동`, onClick: () => setPage(page) }, `p.${page}`);
  }

  function memoNode(m) {
    const reasons = (m.uncertaintyReasons ?? []).filter((r) => !SOFT_REASONS.has(r));
    const strong = m.uncertain && (reasons.length > 0 || !(m.uncertaintyReasons ?? []).length);
    const original = m.revisions?.[0];
    const improved = original && original.text !== m.text;
    const open = expanded.has(m.id);
    return el('article', { class: `memo${strong ? ' uncertain' : ''}`, dataset: { id: m.id } },
      el('div', { class: 'memo-text' },
        el('span', { class: `memo-kind ${m.kind}` }, KIND_LABEL[m.kind] ?? '메모'),
        plainMath(m.text)),
      open && improved && el('div', { class: 'memo-original' }, el('span', { class: 'label' }, '원래 메모'), plainMath(original.text)),
      el('div', { class: 'memo-foot' },
        pageChip(m.page),
        el('button', { class: 'chip', title: '근거가 된 발화 보기',
          onClick: () => emitShow(m.utteranceIds ?? [], m.page) },
        `🗣 ${formatTime(m.startMs)}`),
        m.generationStatus === 'pending' && el('span', { class: 'chip muted' }, 'AI 정리 중…'),
        improved && el('button', { class: 'chip ai', title: 'AI가 정리한 메모입니다. 눌러서 원래 메모와 비교',
          onClick: () => { if (open) expanded.delete(m.id); else expanded.add(m.id); rerender(); } },
        open ? '원문 닫기' : `AI 정리 · 원문 보기`),
        m.generationStatus === 'fallback' && el('span', { class: 'chip muted', title: m.generationError ?? '' }, 'AI 정리 실패 · 원문 유지'),
        strong && el('span', { class: 'chip warn', title: reasons.join(', ') || '확인이 필요한 부분이 있습니다' }, `확인 필요${reasons.length ? `: ${reasons.join(', ')}` : ''}`)));
  }

  function emitShow(ids, page) {
    emit('show-utterances', { ids, page });
  }

  function uttNode(u) {
    return el('div', { class: 'utt', dataset: { id: u.id } },
      el('time', {}, formatTime(u.startMs)),
      pageChip(u.page),
      el('span', { class: 'utt-text' }, u.text),
      u.confidence != null && u.confidence < 0.7 && el('span', { class: 'chip warn', title: `인식 신뢰도 ${Math.round(u.confidence * 100)}%` }, '불확실'));
  }

  function emptyMessage(s) {
    if (query || onlyCurrentPage) return '조건에 맞는 항목이 없습니다.';
    if (tab === 'utt') return '녹음을 시작하면 인식된 발화가 여기에 순서대로 기록됩니다.';
    if (s.mode === 'live' && ['offline', 'error'].includes(s.connections.rag)) {
      return 'RAG 서버에 연결되지 않아 메모가 만들어지지 않습니다. 발화 기록은 계속 쌓입니다. (rag 폴더에서 npm start)';
    }
    return '녹음을 시작하면 강의 메모가 여기에 쌓입니다.';
  }

  function render(s) {
    memoTab.setAttribute('aria-selected', String(tab === 'memo'));
    uttTab.setAttribute('aria-selected', String(tab === 'utt'));
    memoTab.querySelector('.count').textContent = s.memos.length;
    uttTab.querySelector('.count').textContent = s.utterances.length;
    legend.textContent = tab === 'memo'
      ? '발화를 바탕으로 자동 생성된 메모입니다. 원래 말은 "발화 기록"에서 확인하세요.'
      : '음성을 텍스트로 옮긴 원문입니다. 인식 오류가 있을 수 있어요.';

    const items = tab === 'memo' ? s.memos : s.utterances;
    let visible = onlyCurrentPage ? items.filter((x) => x.page === s.doc.currentPage) : items;
    if (query) visible = visible.filter((x) => x.text.toLowerCase().includes(query));

    // 내용이 바뀌었을 때만 다시 그린다
    const sig = `${tab}:${onlyCurrentPage ? s.doc.currentPage : '*'}:${query}:${s.connections.rag}:`
      + visible.map((x) => `${x.id}.${x.version ?? 0}.${x.generationStatus ?? ''}`).join(',');
    if (sig === lastSig) return;
    lastSig = sig;

    const follow = isNearBottom(body);
    const scroll = body.scrollTop;
    if (!visible.length) {
      body.replaceChildren(el('div', { class: 'empty' }, emptyMessage(s)));
      return;
    }
    body.replaceChildren(...visible.map(tab === 'memo' ? memoNode : uttNode));
    body.scrollTop = follow ? body.scrollHeight : scroll;
  }

  store.subscribe(render);
}
