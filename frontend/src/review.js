// 수업 후 복습 노트를 Markdown·HTML(인쇄·PDF 저장용)로 바꾸는 순수 함수들 (DOM·네트워크 없음 → node 테스트 가능)
//
// review 모양 (rag/src/generation.js validateReview 결과):
//   { overview, sections: [{ title, pages, points: [{ text, kind, basis, citations }],
//                            confusions: [{ question, askedAtMs, page, summary, explanation, basis, citations }] }],
//     checklist: [문장], unplacedQuestions: [{ question, answer, askedAtMs, page }], createdAt }

import { formatClock, sourceLabel } from './lecture-io.js';
import { plainMath } from './util.js';

const KIND_LABEL = { concept: '개념', explain: '설명', example: '예시' };

const clean = (text) => plainMath(String(text ?? '')).replace(/\s+/g, ' ').trim();
const pagesLabel = (pages) => (pages?.length ? `p.${pages.join(', ')}` : '');
const askedLabel = (q) => [q.askedAtMs != null && formatClock(q.askedAtMs), q.page && `p.${q.page}`].filter(Boolean).join(', ');
/** 근거 표시: 같은 출처는 한 번만 (자료 p.4 · 발화 01:12 (p.4)) */
function citeLabel(item) {
  if (item.basis === 'general' || !item.citations?.length) return '일반 지식';
  return [...new Set(item.citations.map((c) => sourceLabel(c.source)))].join(' · ');
}

export function reviewToMarkdown(review, meta = {}) {
  const lines = [`# ${meta.title ?? '강의'} 복습 노트`, ''];
  if (meta.date) lines.push(`- 날짜: ${meta.date}`);
  if (meta.material) lines.push(`- 자료: ${meta.material}`);
  if (meta.durationMs) lines.push(`- 녹음 길이: ${formatClock(meta.durationMs)}`);
  lines.push('- 근거 표시: 자료 p.N = 강의자료 페이지, 발화 mm:ss = 녹음 시각, 일반 지식 = 강의에 없는 보충 설명', '');

  lines.push('## 한눈에 보기', '', clean(review.overview), '');
  review.sections.forEach((section, i) => {
    const pages = pagesLabel(section.pages);
    lines.push(`## ${i + 1}. ${clean(section.title)}${pages ? ` (${pages})` : ''}`, '');
    for (const p of section.points) {
      lines.push(`- **${KIND_LABEL[p.kind] ?? '정리'}** ${clean(p.text)} _(${citeLabel(p)})_`);
    }
    if (section.points.length) lines.push('');
    if (section.confusions.length) {
      lines.push('### 헷갈렸던 점', '');
      for (const c of section.confusions) {
        const at = askedLabel(c);
        lines.push(`- **Q. ${clean(c.question)}**${at ? ` _(${at}에서 질문)_` : ''}`);
        lines.push(`  - 헷갈린 부분: ${clean(c.summary)}`);
        lines.push(`  - 다시 정리: ${clean(c.explanation)} _(${citeLabel(c)})_`);
      }
      lines.push('');
    }
  });
  if (review.unplacedQuestions?.length) {
    lines.push('## 그 밖의 질문', '');
    for (const q of review.unplacedQuestions) {
      const at = askedLabel(q);
      lines.push(`### Q. ${clean(q.question)}`, '', ...(at ? [`_(${at}에서 질문)_`, ''] : []), plainMath(q.answer ?? '').trim(), '');
    }
  }
  if (review.checklist?.length) {
    lines.push('## 복습 체크리스트', '', ...review.checklist.map((x) => `- [ ] ${clean(x)}`), '');
  }
  return lines.join('\n');
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
/** 자료·발화·AI 출력은 전부 이스케이프해서 HTML로 실행되지 않게 한다 */
export const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, (ch) => ESC[ch]);
const h = (text) => escapeHtml(clean(text));

const STYLE = `
  @page { size: A4; margin: 16mm 14mm; }
  body { font-family: "Malgun Gothic", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif; color: #1d2330; line-height: 1.6; font-size: 13px; margin: 24px; }
  h1 { font-size: 22px; margin: 0 0 6px; }
  h2 { font-size: 16px; margin: 22px 0 8px; padding-bottom: 4px; border-bottom: 1px solid #d5d9e0; break-after: avoid; }
  h3 { font-size: 14px; margin: 12px 0 6px; break-after: avoid; }
  .meta { color: #6b7380; font-size: 12px; margin: 0 0 4px; }
  ul { margin: 0; padding-left: 20px; }
  li { margin-bottom: 5px; break-inside: avoid; }
  .kind { font-weight: 700; margin-right: 4px; }
  .cite { color: #6b7380; font-size: 11px; margin-left: 4px; white-space: nowrap; }
  .general { color: #7a4fd6; }
  .confusion { border: 1px solid #e6c98a; background: #fff8e6; border-radius: 8px; padding: 8px 12px; margin: 8px 0; break-inside: avoid; }
  .confusion .q { font-weight: 700; }
  .confusion p { margin: 4px 0 0; }
  .answer { white-space: pre-wrap; }
  .check li { list-style: none; margin-left: -18px; }
  .check li::before { content: "☐ "; }
  @media print { body { margin: 0; } }
`;

/** 인쇄(PDF로 저장)·미리보기용 HTML 문서 한 장. 스크립트는 넣지 않고 CSP로도 막는다 */
export function reviewToHtml(review, meta = {}) {
  const cite = (item) => {
    const label = citeLabel(item);
    return `<span class="cite${label === '일반 지식' ? ' general' : ''}">(${escapeHtml(label)})</span>`;
  };
  const parts = [];
  parts.push(`<h1>${h(meta.title ?? '강의')} 복습 노트</h1>`);
  const metaLine = [meta.date, meta.material, meta.durationMs && `녹음 ${formatClock(meta.durationMs)}`].filter(Boolean).map(escapeHtml).join(' · ');
  if (metaLine) parts.push(`<p class="meta">${metaLine}</p>`);
  parts.push('<p class="meta">근거: 자료 p.N = 강의자료 페이지, 발화 mm:ss = 녹음 시각, <span class="general">일반 지식</span> = 강의에 없는 보충 설명</p>');
  parts.push(`<h2>한눈에 보기</h2><p>${h(review.overview)}</p>`);
  review.sections.forEach((section, i) => {
    const pages = pagesLabel(section.pages);
    parts.push(`<h2>${i + 1}. ${h(section.title)}${pages ? ` <span class="cite">${escapeHtml(pages)}</span>` : ''}</h2>`);
    if (section.points.length) {
      parts.push('<ul>', ...section.points.map((p) =>
        `<li><span class="kind">${escapeHtml(KIND_LABEL[p.kind] ?? '정리')}</span>${h(p.text)}${cite(p)}</li>`), '</ul>');
    }
    if (section.confusions.length) {
      parts.push('<h3>헷갈렸던 점</h3>');
      for (const c of section.confusions) {
        const at = askedLabel(c);
        parts.push(`<div class="confusion"><div class="q">Q. ${h(c.question)}${at ? ` <span class="cite">${escapeHtml(at)}에서 질문</span>` : ''}</div>`
          + `<p><b>헷갈린 부분</b> ${h(c.summary)}</p><p><b>다시 정리</b> ${h(c.explanation)}${cite(c)}</p></div>`);
      }
    }
  });
  if (review.unplacedQuestions?.length) {
    parts.push('<h2>그 밖의 질문</h2>');
    for (const q of review.unplacedQuestions) {
      const at = askedLabel(q);
      parts.push(`<div class="confusion"><div class="q">Q. ${h(q.question)}${at ? ` <span class="cite">${escapeHtml(at)}에서 질문</span>` : ''}</div>`
        + `<p class="answer">${escapeHtml(plainMath(q.answer ?? '').trim())}</p></div>`);
    }
  }
  if (review.checklist?.length) {
    parts.push('<h2>복습 체크리스트</h2><ul class="check">', ...review.checklist.map((x) => `<li>${h(x)}</li>`), '</ul>');
  }
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${h(meta.title ?? '강의')} 복습 노트</title><style>${STYLE}</style></head>
<body>${parts.join('\n')}</body></html>`;
}
