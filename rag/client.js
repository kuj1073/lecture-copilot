/** 이미지로 된 슬라이드 한 장의 글자를 RAG 서버(Gemini)로 읽어 온다. 429면 err.status로 알 수 있다. */
export async function recognizeSlideImage({ baseUrl = 'http://127.0.0.1:8010', token = '', image, mimeType = 'image/jpeg', fetchImpl = fetch }) {
  const response = await fetchImpl(`${baseUrl.replace(/\/$/, '')}/ocr`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ image, mimeType }), signal: AbortSignal.timeout(90000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error || `RAG HTTP ${response.status}`), { status: response.status });
  return result.text ?? '';
}

/** 브라우저 연결부. Gemini 키를 받지 않는다. token은 선택적인 RAG 서버 인증용이다. */
export function createRagClient({ lectureId, baseUrl = 'http://127.0.0.1:8010', token = '',
  getElapsed, onMemo = () => {}, onError = () => {}, pollMs = 700, fetchImpl = fetch } = {}) {
  if (!lectureId || typeof getElapsed !== 'function') throw new Error('lectureId와 getElapsed가 필요합니다.');
  const root = `${baseUrl.replace(/\/$/, '')}/lectures/${encodeURIComponent(lectureId)}`;
  let queue = Promise.resolve(), ready = false, timer = null, closed = false;
  const seen = new Map(), failed = new Map();
  async function request(url, method = 'GET', body) {
    const response = await fetchImpl(url, {
      method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(180000),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `RAG HTTP ${response.status}`);
    return result;
  }
  function deliver(memos) {
    if (closed) return;
    for (const memo of memos) {
      const signature = `${memo.version}:${memo.generationStatus}:${memo.generationError ?? ''}`;
      if (seen.get(memo.id) !== signature) {
        seen.set(memo.id, signature); onMemo(memo);
        if (memo.generationError) onError(new Error(`AI 메모 개선을 완료하지 못해 기본 메모를 유지합니다: ${memo.generationError}`));
      }
    }
  }
  function schedulePoll() {
    if (closed || timer) return;
    timer = setTimeout(async () => {
      timer = null;
      try {
        const state = await request(`${root}/memos`);
        deliver(state.memos);
        if (state.pending) schedulePoll();
      } catch (error) { if (!closed) onError(error); }
    }, pollMs);
  }
  function feed(utterance, { receivedAtMs = getElapsed() } = {}) {
    if (closed) return Promise.reject(new Error('종료된 RAG 연결입니다.'));
    const input = structuredClone({ utterance, receivedAtMs });
    const task = queue.then(async () => {
      if (!ready) throw new Error('RAG init을 먼저 호출하세요.');
      const result = await request(`${root}/utterances`, 'POST', input);
      failed.delete(utterance.id);
      if (result.memo) deliver([result.memo]);
      if (result.pending) schedulePoll();
      return result;
    });
    queue = task.catch((error) => { failed.set(utterance.id, input); if (!closed) onError(error); });
    return task;
  }
  return {
    async init(pages = []) {
      await request(`${baseUrl.replace(/\/$/, '')}/lectures`, 'POST', { lectureId, pages }); ready = true;
    },
    async setPages(pages) { return request(`${root}/material`, 'POST', { pages }); },
    feed,
    async retryFailed() {
      await queue;
      for (const input of [...failed.values()]) await feed(input.utterance, { receivedAtMs: input.receivedAtMs });
    },
    async ask(question, { askedAtMs = getElapsed(), currentPage = null } = {}) {
      // 수신 전송만 기다린다. AI 메모 생성 큐는 기다리지 않는다.
      const beforeQuestion = queue;
      await beforeQuestion;
      if (failed.size) throw new Error('전송에 실패한 발화가 있습니다. retryFailed로 복구한 뒤 질문하세요.');
      return request(`${root}/questions`, 'POST', { question, askedAtMs, currentPage });
    },
    async flush() {
      await queue;
      if (failed.size) throw new Error('전송에 실패한 발화가 있습니다.');
      const result = await request(`${root}/flush`, 'POST', {}); deliver(result.memos); return result;
    },
    /** 수업 후 복습 노트. questions: [{ question, answer, askedAtMs, page }] (브라우저에 보관한 질문·답변) */
    async review({ questions = [] } = {}) {
      await queue;
      if (failed.size) throw new Error('전송에 실패한 발화가 있습니다. retryFailed로 복구한 뒤 다시 시도하세요.');
      return request(`${root}/review`, 'POST', { questions });
    },
    async exportState() { await queue; return request(root); },
    async close() {
      closed = true; clearTimeout(timer); await queue; await request(root, 'DELETE');
    },
  };
}
