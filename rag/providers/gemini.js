// 서버 전용. 키는 브라우저 코드, 프롬프트, 오류 응답에 포함하지 않는다.
export function createGeminiProvider({ apiKey, model = 'gemini-3.5-flash-lite', timeoutMs = 20000, fetchImpl = fetch } = {}) {
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw new Error('GEMINI_API_KEY가 필요합니다.');
  if (!/^[a-zA-Z0-9._-]+$/.test(model)) throw new Error('잘못된 Gemini 모델 이름입니다.');
  return { name: 'gemini', async generate({ system, payload, schema, signal }) {
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey.trim() },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts: [{ text: JSON.stringify(payload) }] }],
          generationConfig: { responseMimeType: 'application/json', responseJsonSchema: schema, maxOutputTokens: 4096 },
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(response.status === 429 ? 'provider_rate_limit' : 'provider_rejected');
      }
      const raw = await response.text();
      if (raw.length > 100000) throw new Error('invalid_model_output');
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
