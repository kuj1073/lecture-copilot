// 실행: 저장소 최상위에서  node --test frontend/test/
import test from 'node:test';
import assert from 'node:assert/strict';

import { initialState } from '../src/store.js';
import { makeSnapshot, restoreState } from '../src/lecture-io.js';
import { reviewToMarkdown, reviewToHtml, escapeHtml } from '../src/review.js';

const utt = (page, startMs) => ({ type: 'utterance', utteranceId: `u${startMs}`, page, startMs, endMs: startMs + 1000 });
const review = {
  overview: '극한의 뜻과 $\lim$ 표기를 배웠다.',
  sections: [{
    title: '함수의 극한', pages: [1, 2],
    points: [
      { text: '극한은 가까워지는 값이다.', kind: 'concept', basis: 'lecture',
        citations: [{ source: { type: 'page', page: 1 } }, { source: utt(1, 72000) }, { source: { type: 'page', page: 1 } }] },
      { text: '극한은 미적분의 기초다.', kind: 'explain', basis: 'general', citations: [] },
    ],
    confusions: [{ question: '좌극한이 뭐야?', askedAtMs: 90000, page: 2, summary: '좌극한의 뜻', explanation: '왼쪽에서 다가갈 때의 극한', basis: 'lecture',
      citations: [{ source: utt(2, 80000) }] }],
  }],
  checklist: ['좌극한과 우극한이 다르면?'],
  unplacedQuestions: [{ question: '시험 범위는?', answer: '아직 모름', askedAtMs: 100000, page: null }],
  createdAt: 1,
};
const meta = { title: '기초AI수학', date: '2026년 12월 4일', material: '2.2_함수의 극한.pdf', durationMs: 125000 };

test('복습 노트 → Markdown: 주제별 정리, 근거, 헷갈렸던 점, 그 밖의 질문, 체크리스트', () => {
  const md = reviewToMarkdown(review, meta);
  assert.match(md, /^# 기초AI수학 복습 노트/);
  assert.match(md, /- 녹음 길이: 02:05/);
  assert.match(md, /극한의 뜻과 lim 표기를 배웠다\./, '수식 표기는 일반 텍스트로');
  assert.match(md, /## 1\. 함수의 극한 \(p\.1, 2\)/);
  assert.match(md, /- \*\*개념\*\* 극한은 가까워지는 값이다\. _\(자료 p\.1 · 발화 01:12 \(p\.1\)\)_/, '같은 출처는 한 번만');
  assert.match(md, /- \*\*설명\*\* 극한은 미적분의 기초다\. _\(일반 지식\)_/);
  assert.match(md, /### 헷갈렸던 점[\s\S]*\*\*Q\. 좌극한이 뭐야\?\*\* _\(01:30, p\.2에서 질문\)_/);
  assert.match(md, /## 그 밖의 질문[\s\S]*### Q\. 시험 범위는\?[\s\S]*아직 모름/);
  assert.match(md, /- \[ \] 좌극한과 우극한이 다르면\?/);
});

test('복습 노트 → HTML: 내용은 전부 이스케이프하고 스크립트를 막는다', () => {
  const evil = { ...review, overview: '<script>alert(1)</script>', sections: [{ ...review.sections[0], title: '<img src=x onerror=alert(1)>' }] };
  const html = reviewToHtml(evil, { ...meta, title: 'A&B' });
  assert.ok(!html.includes('<script>alert'));
  assert.ok(!html.includes('<img src=x'));
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<h1>A&amp;B 복습 노트<\/h1>/);
  assert.match(html, /Content-Security-Policy" content="default-src 'none'/);
  assert.match(html, /class="cite general">\(일반 지식\)/);
  assert.equal(escapeHtml(`"'<>&`), '&quot;&#39;&lt;&gt;&amp;');
});

test('복습 노트는 강의 기록과 함께 저장·복원된다', () => {
  const state = { ...initialState({ mode: 'live' }), review };
  const restored = restoreState(JSON.parse(JSON.stringify(makeSnapshot(state))), { mode: 'live' });
  assert.deepEqual(restored.review, review);
  const old = makeSnapshot(initialState({ mode: 'live' }));
  delete old.review; // 복습 노트 기능 전에 저장된 기록
  assert.equal(restoreState(old).review, null);
});
