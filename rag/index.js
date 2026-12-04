import { generateMemo, utteranceSource } from './src/memo.js';
import { retrieveEvidence, relatedPageEvidence } from './src/retrieval.js';
import { nonempty, milliseconds, pageNumber, normalizePages, normalizeUtterance } from './src/validation.js';
import { resolveQuestion } from './src/text.js';
import { SYSTEM_INSTRUCTION, ANSWER_SCHEMA, MEMO_SCHEMA, REVIEW_SCHEMA,
  validateMemo, validateAnswer, validateReview, extractiveAnswer, safeFailure } from './src/generation.js';

const MIN_MEMO_CHARS = 8;            // 공백·문장부호 빼고 이보다 짧은 발화는 AI 메모 정리를 하지 않음
const CONTEXT_PAGE_CHARS = 6000;     // 페이지 하나당 최대 글자 수
const CONTEXT_PAGES_TOTAL = 150000;  // 강의자료 전체 최대 글자 수
const CONTEXT_SPEECH_TOTAL = 60000;  // 발화 전체 최대 글자 수 (넘으면 오래된 발화부터 뺌)
const REVIEW_MAX_QUESTIONS = 50;      // 복습 노트에 넣을 질문 수 한도


/** 질문 답변용 문맥: 강의자료 전체(페이지 순) + 질문 시점까지의 발화 전체(시간 순). id 형식은 검색 근거와 같다.
 *  askedAtMs가 null이면(복습 노트) 시점 제한 없이 수업 전체 발화를 쓴다. */
function fullContext(snapshot, { askedAtMs = null }) {
  let pageBudget = CONTEXT_PAGES_TOTAL;
  const pages = [...snapshot.pages].sort((a, b) => a.page - b.page).map((p) => {
    const text = p.text.slice(0, Math.min(CONTEXT_PAGE_CHARS, Math.max(0, pageBudget)));
    pageBudget -= text.length;
    return { id: `p:${p.page}:0`, text, source: { type: 'page', page: p.page }, uncertain: false };
  }).filter((p) => p.text.trim());
  const speech = snapshot.utterances
    .filter((u) => askedAtMs === null || (u.endMs <= askedAtMs && u.receivedAtMs <= askedAtMs))
    .sort((a, b) => a.startMs - b.startMs)
    .map((u) => ({ id: `u:${u.id}`, text: u.text, source: utteranceSource(u), uncertain: u.confidence != null && u.confidence < 0.7 }));
  let speechTotal = speech.reduce((sum, s) => sum + s.text.length, 0);
  while (speech.length && speechTotal > CONTEXT_SPEECH_TOTAL) speechTotal -= speech.shift().text.length;
  return [...pages, ...speech];
}

/** 강의별 상태. 메모와 QA의 작업 큐를 분리해 답변 생성 중에도 발화를 계속 받는다. */
export class LectureRag {
  #lectureId; #pages; #provider; #utterances = new Map(); #memos = new Map(); #history = [];
  #memoQueue = Promise.resolve(); #qaQueue = Promise.resolve(); #pending = 0; #pendingQuestions = 0;
  #controller = new AbortController(); #reviewing = false;

  constructor({ lectureId, pages = [], provider = null }) {
    this.#lectureId = nonempty(lectureId, 'lectureId', 200);
    this.#pages = normalizePages(pages, lectureId);
    this.#provider = provider;
  }

  setPages(pages) {
    const next = normalizePages(pages, this.#lectureId);
    if (JSON.stringify(next) === JSON.stringify(this.#pages)) return;
    // 같은 자료의 페이지 텍스트만 보강하는 경우(이미지 페이지 글자 인식 결과)는 녹음 중에도 허용한다
    const samePages = next.length === this.#pages.length && next.every((p, i) => p.page === this.#pages[i].page);
    if (this.#pages.length && !samePages && (this.#utterances.size || this.#history.length || this.#pendingQuestions)) {
      throw new Error('기록이 있는 강의의 자료는 교체할 수 없습니다. 새 강의를 만드세요.');
    }
    this.#pages = next;
  }

  addUtterance(input, { receivedAtMs } = {}) {
    if (this.#controller.signal.aborted) throw new Error('종료된 강의입니다.');
    const utterance = normalizeUtterance(input, this.#lectureId, receivedAtMs);
    const previous = this.#utterances.get(utterance.id);
    if (previous) {
      const { receivedAtMs: ignored, ...original } = previous;
      if (JSON.stringify(original) !== JSON.stringify(utterance)) throw new Error('이미 기록한 발화 ID의 내용은 덮어쓸 수 없습니다.');
      return null;
    }
    if (this.#utterances.size >= 20000) throw new Error('강의의 발화 보관 한도에 도달했습니다.');
    const memo = { ...generateMemo(utterance, this.#pages), version: 1, generationStatus: 'extractive' };
    this.#utterances.set(utterance.id, { ...utterance, receivedAtMs });
    this.#memos.set(utterance.id, { current: memo, revisions: [structuredClone(memo)] });
    return structuredClone(memo);
  }

  /** 즉시 기본 메모를 반환하고 AI 개선은 별도 큐에서 수행한다. */
  enqueueUtterance(input, options) {
    const memo = this.addUtterance(input, options);
    if (!memo || !this.#provider) return { memo, pending: this.#pending };
    // "렛츠", "한 번 더"처럼 너무 짧은 발화는 정리할 내용이 없어 AI가 자료로 지어내기 쉬우므로 원문 그대로 둔다
    if (String(input.text).replace(/[\s.,!?~]/gu, '').length < MIN_MEMO_CHARS) return { memo, pending: this.#pending };
    const entry = this.#memos.get(input.id);
    if (this.#pending >= 8) {
      entry.current.generationError = 'queue_full';
      return { memo: structuredClone(entry.current), pending: this.#pending };
    }
    const utterance = structuredClone(this.#utterances.get(input.id));
    const pages = structuredClone(this.#pages);
    entry.current.generationStatus = 'pending';
    this.#pending += 1;
    this.#memoQueue = this.#memoQueue.then(async () => {
      try {
        const evidence = [
          { id: `u:${utterance.id}`, text: utterance.text.slice(0, 4000), source: utteranceSource(utterance),
            uncertain: utterance.confidence != null && utterance.confidence < 0.7 },
          ...relatedPageEvidence(pages, utterance),
        ];
        const output = await this.#generate('memo', { currentUtteranceId: utterance.id, evidence }, MEMO_SCHEMA);
        const enhanced = validateMemo(output, evidence, utterance.id);
        entry.current = {
          ...entry.current, ...enhanced, version: entry.current.version + 1, generationStatus: 'done',
          uncertain: entry.current.uncertain || enhanced.uncertain,
          uncertaintyReasons: [...new Set([...entry.current.uncertaintyReasons, ...enhanced.uncertaintyReasons])],
        };
        entry.revisions.push(structuredClone(entry.current));
      } catch (error) {
        entry.current.generationStatus = 'fallback';
        entry.current.generationError = safeFailure(error);
      } finally { this.#pending -= 1; }
    });
    return { memo: structuredClone(entry.current), pending: this.#pending };
  }

  #options(question, { askedAtMs, currentPage = null, limit = 5 } = {}) {
    nonempty(question, 'question', 2000); milliseconds(askedAtMs, 'askedAtMs'); pageNumber(currentPage);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) throw new TypeError('limit는 1~20 사이 정수여야 합니다.');
    return { question, askedAtMs, currentPage, limit };
  }

  search(question, options) {
    return { lectureId: this.#lectureId, ...retrieveEvidence({
      ...this.#options(question, options), pages: this.#pages, utterances: [...this.#utterances.values()],
    }), askedAtMs: options.askedAtMs };
  }

  ask(question, options) {
    if (this.#controller.signal.aborted) throw new Error('종료된 강의입니다.');
    const settings = this.#options(question, options);
    if (this.#pendingQuestions >= 8) throw new Error('질문 처리 중입니다. 잠시 후 다시 시도하세요.');
    // 모델을 기다리기 전에 입력 범위를 고정한다. 이후 도착한 발화를 끼워 넣지 않는다.
    const snapshot = { pages: structuredClone(this.#pages), utterances: structuredClone([...this.#utterances.values()]) };
    this.#pendingQuestions += 1;
    const result = this.#qaQueue.then(() => this.#answer(settings, snapshot));
    this.#qaQueue = result.catch(() => {}).finally(() => { this.#pendingQuestions -= 1; });
    return result;
  }

  async #generate(task, payload, schema, options = {}) {
    return this.#provider.generate({ task, system: SYSTEM_INSTRUCTION,
      payload: { task, lectureId: this.#lectureId, ...payload }, schema, signal: this.#controller.signal, ...options });
  }

  /**
   * 수업 후 복습 노트: 강의자료 전체 + 수업 전체 발화 + 수업 중 질문(헷갈린 점)을 한 번에 정리한다.
   * questions는 브라우저가 보관한 질문·답변 기록이다(RAG 서버를 다시 켜도 빠지지 않게).
   */
  async review({ questions = [] } = {}) {
    if (this.#controller.signal.aborted) throw new Error('종료된 강의입니다.');
    if (!this.#provider) throw Object.assign(new Error('복습 노트는 Gemini 키가 설정된 경우에만 만들 수 있습니다.'), { status: 503 });
    if (!Array.isArray(questions) || questions.length > REVIEW_MAX_QUESTIONS) {
      throw new TypeError(`questions는 ${REVIEW_MAX_QUESTIONS}개 이하의 배열이어야 합니다.`);
    }
    const asked = questions.map((q, i) => ({
      id: `q:${i + 1}`, question: nonempty(q?.question, 'question', 2000), answer: String(q?.answer ?? '').slice(0, 4000),
      askedAtMs: Number.isFinite(q?.askedAtMs) ? q.askedAtMs : null, page: Number.isSafeInteger(q?.page) ? q.page : null,
    }));
    if (!this.#utterances.size) throw new Error('발화 기록이 없어 복습 노트를 만들 수 없습니다.');
    if (this.#reviewing) throw Object.assign(new Error('복습 노트를 만드는 중입니다. 잠시 후 다시 시도하세요.'), { status: 409 });
    this.#reviewing = true;
    try {
      await this.#memoQueue; // 남은 메모 정리가 Gemini 호출을 같이 쓰므로 끝난 뒤에 시작
      const context = fullContext({ pages: this.#pages, utterances: [...this.#utterances.values()] }, {});
      let output;
      try {
        // 정리본은 답변보다 훨씬 길어서 출력 한도와 대기 시간을 늘린다
        output = await this.#generate('review', { questions: asked, evidence: context }, REVIEW_SCHEMA,
          { maxOutputTokens: 16384, timeoutMs: 120000 });
        return { lectureId: this.#lectureId, ...validateReview(output, context, asked) };
      } catch (error) {
        const code = safeFailure(error);
        throw Object.assign(new Error(code), { status: code === 'provider_rate_limit' ? 429 : 502 });
      }
    } finally { this.#reviewing = false; }
  }

  async #answer(settings, snapshot) {
    const history = this.#history.filter((item) => item.askedAtMs <= settings.askedAtMs).slice(-6);
    const resolvedQuestion = resolveQuestion(settings.question, history);
    // 키워드 검색 결과: AI가 없거나 실패했을 때의 원문 답변용 + AI에게 "특히 관련 있어 보이는 근거" 힌트
    const evidence = retrieveEvidence({ ...snapshot, ...settings, question: resolvedQuestion });
    let generationError = null;
    let answer = extractiveAnswer(evidence.matches);
    if (this.#provider) {
      // AI에게는 골라낸 조각이 아니라 강의자료 전체 + 질문 시점까지의 발화 전체를 넘기고,
      // 강의 근거로 답하되 부족하면 일반 지식으로 보충하게 한다(일반 지식 문장은 따로 표시됨)
      const context = fullContext(snapshot, settings);
      try {
        const output = await this.#generate('answer', {
          question: settings.question, resolvedQuestion, askedAtMs: settings.askedAtMs, currentPage: settings.currentPage,
          history: history.map((h) => ({ question: h.question, text: h.text })),
          relevantEvidenceIds: evidence.matches.map((m) => m.id), evidence: context,
        }, ANSWER_SCHEMA);
        answer = validateAnswer(output, context);
      } catch (error) { generationError = safeFailure(error); }
    }
    const result = {
      id: `qa:${this.#history.length + 1}`, lectureId: this.#lectureId,
      question: settings.question, resolvedQuestion, askedAtMs: settings.askedAtMs, ...answer,
      generationError, degraded: !this.#provider || generationError !== null,
    };
    this.#history.push(structuredClone(result));
    return result;
  }

  async flush() { await this.#memoQueue; }
  close() { this.#controller.abort(); }
  getMemos() { return structuredClone([...this.#memos.values()].map((entry) => ({ ...entry.current, revisions: entry.revisions }))); }
  getUtterances() { return structuredClone([...this.#utterances.values()]); }
  getHistory() { return structuredClone(this.#history); }
  exportState() {
    return { schemaVersion: 1, lectureId: this.#lectureId, pages: structuredClone(this.#pages),
      utterances: this.getUtterances(), memos: this.getMemos(), history: this.getHistory(),
      pending: this.#pending, pendingQuestions: this.#pendingQuestions, provider: this.#provider?.name ?? 'extractive' };
  }
}
