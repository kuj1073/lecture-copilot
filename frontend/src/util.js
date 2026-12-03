export { formatClock as formatTime } from './lecture-io.js';

/** 간단한 DOM 생성 도우미. 텍스트는 textContent로만 넣어 자료·발화·답변 내용이 HTML로 실행되지 않게 한다 */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

let seq = 0;
export function uid(prefix = 'id') {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}`;
}

/** 스크롤이 거의 맨 아래에 있을 때만 새 항목으로 따라 내려간다 */
export function isNearBottom(node, threshold = 40) {
  return node.scrollHeight - node.scrollTop - node.clientHeight < threshold;
}

export function debounce(fn, ms) {
  let timer;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  wrapped.flush = (...args) => { clearTimeout(timer); return fn(...args); };
  return wrapped;
}

/** 텍스트를 파일로 내려받기 */
export function download(name, text, type = 'text/markdown;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** 컴포넌트 사이의 간단한 이벤트 (예: 근거 발화 보여주기) */
export const bus = new EventTarget();
export function emit(type, detail) {
  bus.dispatchEvent(new CustomEvent(type, { detail }));
}
export function on(type, fn) {
  const handler = (e) => fn(e.detail);
  bus.addEventListener(type, handler);
  return () => bus.removeEventListener(type, handler);
}

// AI 답변이나 그림 PDF에서 읽어 온 글자에 섞인 LaTeX 수식($x$, \lim_{x \to a})을 읽을 수 있는 일반 텍스트로 바꾼다.
// 화면에 수식 렌더러가 없어서 그대로 두면 $, \ 기호가 노출된다.
const LATEX_SYMBOLS = {
  to: '→', rightarrow: '→', leftarrow: '←', infty: '∞', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠',
  cdot: '·', times: '×', div: '÷', pm: '±', approx: '≈', sum: 'Σ', int: '∫', sqrt: '√', partial: '∂',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', epsilon: 'ε', varepsilon: 'ε', theta: 'θ',
  lambda: 'λ', mu: 'μ', pi: 'π', sigma: 'σ', phi: 'φ', omega: 'ω',
  lim: 'lim', sin: 'sin', cos: 'cos', tan: 'tan', log: 'log', ln: 'ln', exp: 'exp', max: 'max', min: 'min',
};
export function plainMath(text) {
  if (typeof text !== 'string' || !/[$\\]/.test(text)) return text;
  return text
    .replace(/\$\$?([^$]+?)\$\$?/g, '$1')                           // $...$, $$...$$ 구분자 제거
    .replace(/\\frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)')  // \frac{a}{b} → (a)/(b)
    .replace(/\\(?:left|right|displaystyle|mathrm|text|operatorname)\b\s*/g, '')
    .replace(/\\([A-Za-z]+)/g, (m, name) => LATEX_SYMBOLS[name] ?? name)
    .replace(/([_^])\{([^{}]*)\}/g, '$1$2')                         // x_{a} → x_a
    .replace(/\\([{}%&#_ ,;!])/g, '$1');                            // \{ \} 같은 이스케이프 제거
}
