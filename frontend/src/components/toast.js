// 화면 아래쪽 알림. services/컴포넌트에서 emit('toast', { message, type })로 띄운다.

import { el, on } from '../util.js';

export function mountToasts() {
  const box = el('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
  document.body.append(box);
  const recent = new Map(); // 같은 문구가 연달아 쌓이지 않게

  on('toast', ({ message, type = 'info', timeoutMs } = {}) => {
    if (!message) return;
    const now = Date.now();
    if (now - (recent.get(message) ?? 0) < 4000) return;
    recent.set(message, now);

    const node = el('div', { class: `toast ${type}` },
      el('span', {}, message),
      el('button', { class: 'toast-close', 'aria-label': '알림 닫기', onClick: () => node.remove() }, '✕'));
    box.append(node);
    while (box.children.length > 4) box.firstChild.remove();
    setTimeout(() => node.remove(), timeoutMs ?? (type === 'error' ? 8000 : 4000));
  });
}
