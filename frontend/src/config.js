// 실행 설정. 브라우저 localStorage에 저장하고, 주소창 ?mode=demo|live 로 덮어쓸 수 있다.
//
// mode
//   auto : RAG 서버가 응답하면 실제 모드, 아니면 데모 모드
//   live : 실제 STT(Whisper) + RAG 서버 + data 서버
//   demo : 가짜 발화·메모·답변 (서버 없이 화면 확인용)

export const DEFAULT_CONFIG = Object.freeze({
  mode: 'auto',
  dataUrl: 'http://127.0.0.1:8000',
  ragUrl: 'http://127.0.0.1:8010',
  ragToken: '',
});

const KEY = 'lecture-copilot:config';
const MODES = ['auto', 'live', 'demo'];

function safeStorage(storage) {
  try { return storage ?? globalThis.localStorage ?? null; } catch { return null; }
}

export function normalizeConfig(raw = {}) {
  const config = { ...DEFAULT_CONFIG };
  if (MODES.includes(raw.mode)) config.mode = raw.mode;
  for (const key of ['dataUrl', 'ragUrl']) {
    if (typeof raw[key] === 'string' && /^https?:\/\/[^\s]+$/i.test(raw[key].trim())) {
      config[key] = raw[key].trim().replace(/\/+$/, '');
    }
  }
  if (typeof raw.ragToken === 'string') config.ragToken = raw.ragToken.trim();
  return config;
}

export function loadConfig({ search = globalThis.location?.search ?? '', storage } = {}) {
  const store = safeStorage(storage);
  let saved = {};
  try { saved = JSON.parse(store?.getItem(KEY) ?? '{}') ?? {}; } catch { saved = {}; }
  const config = normalizeConfig(saved);
  const params = new URLSearchParams(search);
  if (MODES.includes(params.get('mode'))) config.mode = params.get('mode');
  return config;
}

export function saveConfig(config, { storage } = {}) {
  const normalized = normalizeConfig(config);
  try { safeStorage(storage)?.setItem(KEY, JSON.stringify(normalized)); } catch { /* 저장 불가 환경 */ }
  return normalized;
}

/** 서버가 살아 있는지 짧게 확인한다 */
export async function probe(url, { timeoutMs = 1500, fetchImpl = globalThis.fetch } = {}) {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.status < 500;
  } catch {
    return false;
  }
}

/** auto 모드를 실제 동작 모드(live|demo)로 확정한다 */
export async function resolveMode(config, { probeImpl = probe } = {}) {
  if (config.mode !== 'auto') return config.mode;
  return (await probeImpl(`${config.ragUrl}/health`)) ? 'live' : 'demo';
}
