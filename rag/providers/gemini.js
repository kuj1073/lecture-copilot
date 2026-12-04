// 서버 전용. 키는 브라우저 코드, 프롬프트, 오류 응답에 포함하지 않는다.
export function createGeminiProvider({ apiKey, model = 'gemini-3.5-flash-lite', timeoutMs = 40000, fetchImpl = fetch } = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('GEMINI_API_KEY가 필요합니다.');
  if (!/^[a-zA-Z0-9._-]+$/.test(model)) throw new Error('잘못된 Gemini 모델 이름입니다.');
  return { name: 'gemini', readImage: (input) => readImage({ ...input, apiKey, model, timeoutMs: Math.max(timeoutMs, 45000), fetchImpl }),
    // maxOutputTokens·callTimeoutMs는 작업별로 바꿀 수 있다(복습 노트처럼 긴 출력)
    async generate({ system, payload, schema, signal, maxOutputTokens = 4096, timeoutMs: callTimeoutMs }) {
    const timeout = AbortSignal.timeout(callTimeoutMs ?? timeoutMs);
    try {
      const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey.trim() },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: JSON.stringify(payload) }] }],
          generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema, maxOutputTokens },
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(response.status === 429 ? 'provider_rate_limit' : 'provider_rejected');
      }
      const raw = await response.text();
      if (raw.length > Math.max(100000, maxOutputTokens * 25)) throw new Error('invalid_model_output');
      const candidate = JSON.parse(raw).candidates?.[0];
      if (!candidate || candidate.finishReason !== 'STOP') throw new Error('invalid_model_output');
      const text = candidate.content?.parts?.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
      return JSON.parse(text);
    } catch (error) {
      if (timeout.aborted || signal?.aborted) throw new Error('provider_timeout');
      if (error instanceof SyntaxError) throw new Error('invalid_model_output');
      if (['provider_rate_limit', 'provider_rejected', 'invalid_model_output'].includes(error.message)) throw error;
      throw new Error('provider_unavailable');
    }
  } };
}

const OCR_INSTRUCTION = `이 이미지는 강의 슬라이드 한 페이지다. 슬라이드에 보이는 글자를 빠짐없이 그대로 옮겨 적어라.
수식은 읽을 수 있는 텍스트로 적는다(예: lim_{x→a} f(x) = L). 표는 행 단위로 적는다.
설명, 요약, 해석, 머리말을 덧붙이지 말고 슬라이드의 글자만 출력한다. 읽을 글자가 없으면 아무것도 출력하지 않는다.`;

/** 이미지로 된 슬라이드의 글자를 읽어 온다 (본문이 그림인 PDF 대응). 결과는 자료 텍스트로만 쓰인다. */
async function readImage({ imageBase64, mimeType, signal, apiKey, model, timeoutMs, fetchImpl }) {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey.trim() },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: OCR_INSTRUCTION }, { inlineData: { mimeType, data: imageBase64 } }] }],
        generationConfig: { responseMimeType: 'text/plain', maxOutputTokens: 4096 },
      }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(response.status === 429 ? 'provider_rate_limit' : 'provider_rejected');
    }
    const raw = await response.text();
    if (raw.length > 200000) throw new Error('invalid_model_output');
    const candidate = JSON.parse(raw).candidates?.[0];
    if (!candidate || !['STOP', 'MAX_TOKENS'].includes(candidate.finishReason)) throw new Error('invalid_model_output');
    const text = candidate.content?.parts?.filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('') ?? '';
    return text.trim().slice(0, 20000);
  } catch (error) {
    if (timeout.aborted || signal?.aborted) throw new Error('provider_timeout');
    if (error instanceof SyntaxError) throw new Error('invalid_model_output');
    if (['provider_rate_limit', 'provider_rejected', 'invalid_model_output'].includes(error.message)) throw error;
    throw new Error('provider_unavailable');
  }
}
