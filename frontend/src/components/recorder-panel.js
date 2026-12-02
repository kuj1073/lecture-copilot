// 녹음 상태 영역: 시작·중지, 녹음 중 표시, 경과 시간, 처리 상태(녹음 중/음성 처리 중/중지/오류)

import { store, RecordingStatus, elapsedMs } from '../store.js';
import { el, formatTime } from '../util.js';
import { startRecording, stopRecording } from '../services/index.js';

const LABEL = {
  [RecordingStatus.IDLE]: '대기',
  [RecordingStatus.RECORDING]: '녹음 중',
  [RecordingStatus.PROCESSING]: '남은 음성 처리 중',
  [RecordingStatus.STOPPED]: '중지됨',
  [RecordingStatus.ERROR]: '오류',
};

export function mountRecorderPanel(root) {
  const statusEl = el('span', { class: 'rec-status', role: 'status', 'aria-live': 'polite' },
    el('span', { class: 'rec-dot', 'aria-hidden': 'true' }), el('span', { class: 'rec-label' }));
  const button = el('button', { class: 'btn primary rec-button' });
  const timer = el('span', { class: 'rec-timer', 'aria-label': '녹음 경과 시간' }, '00:00');
  const meta = el('div', { class: 'rec-meta' });
  const hint = el('div', { class: 'rec-hint', hidden: true });
  const errorEl = el('div', { class: 'rec-error', role: 'alert', hidden: true });

  root.append(el('div', { class: 'rec-row' }, button, statusEl, timer), meta, hint, errorEl);

  button.addEventListener('click', () => {
    const { status } = store.get().recording;
    if (status === RecordingStatus.RECORDING) stopRecording();
    else startRecording();
  });

  // 경과 시간은 store를 건드리지 않고 화면에서만 갱신
  setInterval(() => { timer.textContent = formatTime(elapsedMs()); }, 250);

  store.subscribe((s) => {
    const { status, error, pendingChunks, preparing } = s.recording;
    const shown = preparing ? 'preparing' : status;
    statusEl.dataset.status = shown;
    statusEl.querySelector('.rec-label').textContent = preparing
      ? (s.mode === 'live' ? '음성 인식 모델 준비 중…' : '준비 중…')
      : (LABEL[status] ?? status);

    const recording = status === RecordingStatus.RECORDING && !preparing;
    button.textContent = recording ? '■ 녹음 중지'
      : preparing ? '준비 중…'
        : status === RecordingStatus.PROCESSING ? '처리 중…'
          : s.utterances.length || status === RecordingStatus.STOPPED ? '● 이어서 녹음' : '● 녹음 시작';
    button.className = `btn rec-button ${recording ? 'danger' : 'primary'}`;
    button.disabled = preparing || status === RecordingStatus.PROCESSING;

    const parts = [`발화 ${s.utterances.length}개`, `메모 ${s.memos.length}개`];
    if (pendingChunks > 0) parts.push(`인식 중인 음성 ${pendingChunks}건`);
    if (!s.doc.pageCount) parts.push('자료 없음 — 페이지 연결 안 됨');
    meta.textContent = parts.join(' · ');

    hint.hidden = !(preparing && s.mode === 'live');
    hint.textContent = '처음 실행할 때는 Whisper 모델(수십~백MB)을 내려받느라 1~2분 걸릴 수 있어요. 마이크 권한을 물어보면 허용해 주세요.';

    errorEl.hidden = !error;
    errorEl.textContent = error ? `⚠ ${error} — 지금까지의 기록은 그대로 보존됩니다.` : '';
    timer.textContent = formatTime(elapsedMs(s));
  });
}
