// data/ 담당(김찬서) 백엔드 API 호출. API 목록은 data/API_GUIDE.md 참고.
// 주소는 설정 화면에서 바꿀 수 있게 setApiUrl()로 주입한다.

let API_URL = 'http://127.0.0.1:8000';

export function setApiUrl(url) {
  API_URL = url.replace(/\/+$/, '');
}

export function getApiUrl() {
  return API_URL;
}

async function request(path, options = {}) {
  const response = await fetch(`${API_URL}${path}`, { ...options, signal: options.signal ?? AbortSignal.timeout(20000) });

  if (!response.ok) {
    const body = await response.text();
    let detail = body;
    try { detail = JSON.parse(body).detail ?? body; } catch { /* 텍스트 그대로 */ }
    throw Object.assign(new Error(`data API ${response.status}: ${detail}`), { status: response.status, detail });
  }

  return response.json();
}

const lecturePath = (id) =>
  `/lectures/${encodeURIComponent(id)}`;

const json = (body) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export function createLecture(id) {
  return request(lecturePath(id), { method: 'POST' });
}

export function uploadMaterial(id, file) {
  const form = new FormData();
  form.append('file', file, file.name);
  return request(`${lecturePath(id)}/material`, { method: 'POST', body: form, signal: AbortSignal.timeout(120000) });
}

export function changePage(id, page, timestamp) {
  return request(`${lecturePath(id)}/page`, json({ page, timestamp }));
}

export function sendStt(id, text, timestamp) {
  return request(`${lecturePath(id)}/stt`, json({ text, timestamp }));
}

export function sendMemo(id, text, timestamp) {
  return request(`${lecturePath(id)}/memo`, json({ text, timestamp }));
}

export function saveLecture(id) {
  return request(`${lecturePath(id)}/save`, { method: 'POST' });
}

export function loadLecture(id) {
  return request(`${lecturePath(id)}/load`, { method: 'POST' });
}

export function getLecture(id) {
  return request(lecturePath(id));
}
