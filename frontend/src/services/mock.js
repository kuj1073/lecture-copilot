// 데모 모드용 가짜 서비스. 서버·마이크 없이 화면 흐름을 확인할 때 쓴다.
// 실제 모듈과 같은 인터페이스: createMockStt ≈ stt/src/adapter.js createStt,
//                             createMockRag ≈ rag/client.js createRagClient

import { RecordingStatus } from '../store.js';

export const DEMO_SLIDES = [
  { page: 1, text: '5주차: 프로세스 스케줄링\nCPU 스케줄링의 목적\n선점형 vs 비선점형\n평가 기준: 처리량, 대기 시간, 응답 시간' },
  { page: 2, text: 'FCFS (First-Come, First-Served)\n도착 순서대로 처리\n구현이 단순함\n호위 효과(Convoy effect) 발생 가능' },
  { page: 3, text: 'SJF (Shortest Job First)\n실행 시간이 짧은 작업 우선\n평균 대기 시간 최소\n실행 시간 예측이 어려움 → 지수 평균' },
  { page: 4, text: 'Round Robin\n타임 퀀텀 단위로 순환\n시분할 시스템에 적합\n퀀텀이 너무 크면 FCFS, 너무 작으면 문맥 교환 비용↑' },
  { page: 5, text: '정리\n상황에 맞는 스케줄링 선택\n다단계 큐, 다단계 피드백 큐는 다음 시간에' },
];

// 페이지별로 교수자가 할 법한 말 (가짜 발화)
const SCRIPT = {
  1: ['오늘은 CPU 스케줄링을 다룹니다.', '스케줄링의 목적은 CPU를 최대한 놀지 않게 하는 거예요.', '선점형이란 실행 중인 프로세스를 중간에 빼앗을 수 있다는 뜻입니다.'],
  2: ['FCFS는 말 그대로 먼저 온 순서대로 처리합니다.', '예를 들어 은행 창구에 줄 서는 걸 생각하면 돼요.', '긴 작업이 앞에 있으면 뒤에 짧은 작업들이 다 기다리는데 이게 호위 효과입니다.'],
  3: ['SJF는 짧은 작업부터 처리합니다.', '평균 대기 시간이 이론적으로 최소가 돼요.', '문제는 실행 시간을 미리 알 수 없다는 거죠, 그래서 지수 평균으로 예측합니다.'],
  4: ['라운드 로빈은 타임 퀀텀만큼 돌아가면서 실행합니다.', '퀀텀을 크게 잡으면 사실상 FCFS랑 같아져요.', '반대로 너무 작으면 문맥 교환 비용이 커집니다.'],
  5: ['오늘 내용 정리하면 상황에 따라 스케줄링 방식을 골라야 한다는 겁니다.', '다단계 큐는 다음 시간에 보겠습니다.'],
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 가짜 STT: 일정 간격으로 발화를 만들고, 발화 당시 페이지(getPageAt)를 붙여 보낸다 */
export function createMockStt({ onStatus, onUtterance, onPending, getPageAt, getElapsed, intervalMs = 3500 }) {
  let timer = null;
  const counters = {};
  let pending = 0;

  function tick() {
    const startMs = Math.max(0, getElapsed() - 2500);
    const page = getPageAt(startMs);
    const lines = SCRIPT[page] ?? ['(자료와 관련 없는 발화)'];
    const i = (counters[page] ?? 0) % lines.length;
    counters[page] = i + 1;
    const endMs = startMs + 2400;

    pending += 1;
    onPending(pending);
    setTimeout(() => {
      pending -= 1;
      onPending(pending);
      onUtterance({ text: lines[i], startMs, endMs, page, confidence: Math.random() < 0.15 ? 0.55 : 0.92 });
    }, 800 + Math.random() * 800);
  }

  return {
    async start() {
      await sleep(150);
      onStatus(RecordingStatus.RECORDING);
      timer = setInterval(tick, intervalMs);
    },
    async stop() {
      clearInterval(timer);
      timer = null;
      onStatus(RecordingStatus.PROCESSING);
      while (pending > 0) await sleep(100);
      onStatus(RecordingStatus.STOPPED);
    },
  };
}

function classify(text) {
  if (/(예를\s*들|예시|가령)/u.test(text)) return 'example';
  if (/(이란|란\s|정의|의미|뜻)/u.test(text)) return 'concept';
  return 'explain';
}

/** 가짜 RAG: 발화마다 원문 메모를 만들고, 잠시 뒤 "AI 정리" 버전으로 갱신한다 */
export function createMockRag({ lectureId, onMemo = () => {} }) {
  let pages = [];
  const utterances = [];
  let closed = false;

  return {
    async init(p = []) { pages = p; },
    async setPages(p) { pages = p; },
    async feed(u) {
      if (closed) return;
      utterances.push(u);
      const reasons = u.confidence != null && u.confidence < 0.7 ? ['낮은 음성 인식 신뢰도'] : [];
      const memo = {
        id: `memo:${lectureId}:${u.id}`, lectureId, kind: classify(u.text), text: u.text,
        page: u.page, startMs: u.startMs, endMs: u.endMs, utteranceIds: [u.id],
        uncertain: reasons.length > 0, uncertaintyReasons: reasons,
        version: 1, generationStatus: 'pending', method: 'extractive',
      };
      onMemo(memo);
      setTimeout(() => {
        if (closed) return;
        onMemo({ ...memo, version: 2, generationStatus: 'done', method: 'demo',
          text: `[데모 정리] ${u.text.replace(/[.。]$/, '')} — ${pages.find((p) => p.page === u.page)?.text.split('\n')[0] ?? '자료'}와 연결된 내용.` });
      }, 1500);
    },
    async ask(question, { askedAtMs, currentPage }) {
      await sleep(1200 + Math.random() * 800);
      const recent = utterances.filter((u) => u.endMs <= askedAtMs).slice(-2);
      if (!recent.length) {
        return { text: '아직 기록된 발화가 없어 답변할 근거가 부족합니다.', sources: [], statements: [], differences: [], insufficient: true, method: 'demo' };
      }
      const pageText = pages.find((p) => p.page === currentPage)?.text ?? '';
      const statements = [
        { text: `[데모 답변] ${currentPage}페이지 자료: ${pageText.split('\n').slice(0, 2).join(' / ')}`,
          citations: [{ id: `p:${currentPage}`, quote: pageText.slice(0, 120), source: { type: 'page', page: currentPage } }] },
        ...recent.map((u) => ({ text: `교수님 설명: ${u.text}`,
          citations: [{ id: `u:${u.id}`, quote: u.text, source: { type: 'utterance', utteranceId: u.id, page: u.page, startMs: u.startMs, endMs: u.endMs } }] })),
      ];
      return {
        text: statements.map((s) => s.text).join('\n'), statements, differences: [],
        sources: statements.flatMap((s) => s.citations.map((c) => c.source)),
        insufficient: false, uncertain: false, method: 'demo', question,
      };
    },
    async review({ questions = [] } = {}) {
      await sleep(1500);
      if (!utterances.length) throw new Error('발화 기록이 없어 복습 노트를 만들 수 없습니다.');
      const byPage = new Map();
      for (const u of utterances) byPage.set(u.page ?? 0, [...(byPage.get(u.page ?? 0) ?? []), u]);
      const source = (u) => ({ type: 'utterance', utteranceId: u.id, page: u.page, startMs: u.startMs, endMs: u.endMs });
      const placed = new Set();
      const sections = [...byPage.entries()].map(([page, list]) => ({
        title: `[데모] ${pages.find((p) => p.page === page)?.text.split('\n')[0] ?? '정리'}`,
        pages: page ? [page] : [],
        points: list.slice(0, 4).map((u) => ({ text: u.text, kind: classify(u.text), basis: 'lecture',
          citations: [{ id: `u:${u.id}`, quote: u.text, source: source(u) }] })),
        confusions: questions.map((q, i) => ({ ...q, i })).filter((q) => q.page === page).map((q) => {
          placed.add(q.i);
          return { questionId: `q:${q.i + 1}`, question: q.question, askedAtMs: q.askedAtMs, page: q.page,
            summary: '[데모] 수업 중에 질문한 부분', explanation: q.answer, basis: 'general', citations: [] };
        }),
      }));
      return {
        lectureId, method: 'demo', uncertain: false, sections,
        overview: '[데모] 실제 모드에서는 강의자료 전체와 수업 발화 전체, 수업 중 질문을 AI가 주제별로 정리합니다.',
        checklist: ['[데모] 오늘 배운 핵심 개념을 자료 없이 설명할 수 있는가?'],
        unplacedQuestions: questions.filter((q, i) => !placed.has(i)).map((q, i) => ({ questionId: `q:x${i}`, ...q })),
      };
    },
    async flush() {},
    async retryFailed() {},
    async exportState() { return { lectureId, utterances }; },
    async close() { closed = true; },
  };
}
