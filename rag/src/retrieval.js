import { keywords, sentences } from './text.js';
import { utteranceSource } from './memo.js';

// 페이지를 작은 문장 묶음으로 나눠 모델에 강의 전체를 보내지 않는다.
function chunks(text, size = 1200) {
  const result = [];
  let buffer = '';
  for (const sentence of sentences(text)) {
    if (buffer && buffer.length + sentence.length > size) { result.push(buffer); buffer = ''; }
    if (sentence.length > size) {
      if (buffer) { result.push(buffer); buffer = ''; }
      for (let i = 0; i < sentence.length; i += size - 100) result.push(sentence.slice(i, i + size));
    } else buffer += `${buffer ? ' ' : ''}${sentence}`;
  }
  if (buffer) result.push(buffer);
  return result;
}

export function retrieveEvidence({ question, pages, utterances, askedAtMs, currentPage, limit }) {
  const requestedPages = new Set([...question.matchAll(/(\d+)\s*(?:페이지|쪽)/gu)].map((m) => Number(m[1])));
  if (/(앞|이전)\s*페이지/u.test(question) && currentPage > 1) {
    requestedPages.add(currentPage - 1);
    if (/(비교|차이|달라)/u.test(question)) requestedPages.add(currentPage);
  }
  if (/(현재|이)\s*페이지/u.test(question) && currentPage) requestedPages.add(currentPage);
  const terms = keywords(question.replace(/\d+\s*(?:페이지|쪽)|(?:앞|이전|현재|이)\s*페이지/gu, ''));
  const recentOnly = terms.size === 0 && /(방금|직전|최근)/u.test(question);
  const eligible = utterances.filter((u) => u.endMs <= askedAtMs && u.receivedAtMs <= askedAtMs);
  const speech = eligible.map((u) => ({
    id: `u:${u.id}`, text: u.text, source: utteranceSource(u),
    uncertain: u.confidence === null || u.confidence < 0.7,
  }));
  let matches;
  if (recentOnly) {
    matches = speech.sort((a, b) => b.source.endMs - a.source.endMs)
      .map((candidate) => ({ ...candidate, score: 1, match: 'recent' }));
  } else {
    let candidates = [
      ...pages.flatMap((p) => chunks(p.text).map((text, index) => ({
        id: `p:${p.page}:${index}`, text, source: { type: 'page', page: p.page }, uncertain: false,
      }))), ...speech,
    ];
    if (requestedPages.size) candidates = candidates.filter((item) => requestedPages.has(item.source.page));
    const tokenSets = candidates.map((item) => keywords(item.text));
    const df = new Map([...terms].map((term) => [term, tokenSets.filter((tokens) => tokens.has(term)).length]));
    matches = candidates.map((candidate, index) => ({
      ...candidate, match: 'keyword',
      score: (requestedPages.size && terms.size === 0 ? 1 : 0) + [...terms].reduce((sum, term) => sum + (tokenSets[index].has(term)
        ? 1 + Math.log(1 + candidates.length / (1 + df.get(term))) : 0), 0),
    })).filter((item) => item.score > 0);
    matches.sort((a, b) => b.score - a.score ||
      Number(b.source.page === currentPage) - Number(a.source.page === currentPage) ||
      (b.source.endMs ?? -1) - (a.source.endMs ?? -1));
  }
  const selected = matches.slice(0, limit);
  // 자료와 발화가 모두 검색됐다면 양쪽 근거를 확보한다.
  if (limit > 1 && selected.length === limit) {
    for (const type of ['page', 'utterance']) {
      if (!selected.some((item) => item.source.type === type)) {
        const missing = matches.find((item) => item.source.type === type);
        if (missing) selected[selected.length - 1] = missing;
      }
    }
  }
  let remaining = 16000;
  matches = selected.filter((item) => {
    if (remaining <= 0) return false;
    item.text = item.text.slice(0, Math.min(4000, remaining));
    remaining -= item.text.length;
    return true;
  });
  return { insufficient: matches.length === 0, matches, sources: matches.map((item) => ({ ...item.source })) };
}

export function relatedPageEvidence(pages, utterance) {
  return retrieveEvidence({ question: utterance.text, pages, utterances: [], askedAtMs: utterance.endMs,
    currentPage: utterance.page, limit: 3 }).matches;
}
