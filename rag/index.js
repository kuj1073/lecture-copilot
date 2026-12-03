import { generateMemo, utteranceSource } from './src/memo.js';
import { retrieveEvidence, relatedPageEvidence } from './src/retrieval.js';
import { nonempty, milliseconds, pageNumber, normalizePages, normalizeUtterance } from './src/validation.js';
import { resolveQuestion } from './src/text.js';
import { SYSTEM_INSTRUCTION, ANSWER_SCHEMA, MEMO_SCHEMA, REWRITE_SCHEMA,
  validateMemo, validateAnswer, extractiveAnswer, safeFailure } from './src/generation.js';

/** 강의별 상태. 메모와 QA의 작업 큐를 분리해 답변 생성 중에도 발화를 계속 받는다. */
export class LectureRag {
  #lectureId; #pages; #provider; #utterances = new Map(); #memos = new Map(); #history = [];
  #memoQueue = Promise.resolve(); #qaQueue = Promise.resolve(); #pending = 0; #pendingQuestions = 0;
  #controller = new AbortController();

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

  async #generate(task, payload, schema) {
    return this.#provider.generate({ task, system: SYSTEM_INSTRUCTION,
      payload: { task, lectureId: this.#lectureId, ...payload }, schema, signal: this.#controller.signal });
  }

  async #answer(settings, snapshot) {
    const history = this.#history.filter((item) => item.askedAtMs <= settings.askedAtMs).slice(-6);
    let resolvedQuestion = resolveQuestion(settings.question, history);
    let evidence = retrieveEvidence({ ...snapshot, ...settings, question: resolvedQuestion });
    let generationError = null;
    if (evidence.insufficient && this.#provider) {
      try {
        const rewritten = await this.#generate('rewrite', {
          instruction: '질문을 바꾸거나 답하지 말고 현재 강의에서 검색할 동의어와 용어를 포함한 짧은 query를 작성하라.',
          question: settings.question, currentPage: settings.currentPage,
          history: history.map((h) => ({ question: h.question, resolvedQuestion: h.resolvedQuestion })),
          vocabulary: [...snapshot.pages.filter((p) => Math.abs(p.page - settings.currentPage) <= 1), ...snapshot.pages]
            .filter((p, index, all) => all.findIndex((x) => x.page === p.page) === index)
            .slice(0, 6).map((p) => ({ page: p.page, text: p.text.slice(0, 400) })),
        }, REWRITE_SCHEMA);
        nonempty(rewritten?.query, 'query', 500);
        resolvedQuestion = `${resolvedQuestion} ${rewritten.query}`;
        evidence = retrieveEvidence({ ...snapshot, ...settings, question: resolvedQuestion });
      } catch (error) { generationError = safeFailure(error); }
    }
    let answer = extractiveAnswer(evidence.matches);
    if (this.#provider && !evidence.insufficient) {
      try {
        const output = await this.#generate('answer', {
          question: settings.question, resolvedQuestion, askedAtMs: settings.askedAtMs, currentPage: settings.currentPage,
          history: history.map((h) => ({ question: h.question, text: h.text })), evidence: evidence.matches,
        }, ANSWER_SCHEMA);
        answer = validateAnswer(output, evidence.matches);
        generationError = null;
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
