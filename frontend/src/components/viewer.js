// 강의자료 뷰어: PDF/PPTX 불러오기, 페이지 단위 표시, 이전/다음 이동, 확대·축소, 페이지 목록(썸네일).
// 현재 열어둔 페이지가 메모·발화의 페이지 연결 기준이다.

import { store, setPage, setDoc, isRecordingActive } from '../store.js';
import { el } from '../util.js';
import { openPdf } from '../pdf.js';
import { openMaterial, openDemoMaterial } from '../services/index.js';

const ZOOMS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3];

export function mountViewer(root) {
  let renderTask = null;
  let renderedKey = '';
  let showThumbs = false;
  let thumbsKey = '';
  let scrolledTo = null;

  const fileInput = el('input', { type: 'file', accept: '.pdf,.pptx,.ppt', hidden: true });
  const fileName = el('span', { class: 'file-name' });
  const prevBtn = el('button', { class: 'btn icon', title: '이전 페이지 (←)', 'aria-label': '이전 페이지' }, '◀');
  const nextBtn = el('button', { class: 'btn icon', title: '다음 페이지 (→)', 'aria-label': '다음 페이지' }, '▶');
  const pageInput = el('input', { class: 'page-input', type: 'number', min: 1, 'aria-label': '페이지 번호' });
  const pageTotal = el('span', { class: 'page-total' });
  const zoomOut = el('button', { class: 'btn icon', title: '축소 (-)', 'aria-label': '축소' }, '−');
  const zoomLabel = el('button', { class: 'btn zoom-label', title: '화면 너비에 맞춤 (0)' }, '맞춤');
  const zoomIn = el('button', { class: 'btn icon', title: '확대 (+)', 'aria-label': '확대' }, '+');
  const thumbsBtn = el('button', { class: 'btn', title: '페이지 목록 보기', 'aria-pressed': 'false' }, '▦ 목록');
  const openBtn = el('button', { class: 'btn' }, '자료 열기');
  const thumbs = el('nav', { class: 'thumbs', 'aria-label': '페이지 목록', hidden: true });
  const stage = el('div', { class: 'viewer-stage', tabindex: '-1' });

  const toolbar = el('div', { class: 'viewer-toolbar' },
    thumbsBtn,
    fileName,
    el('span', { class: 'spacer' }),
    el('span', { class: 'link-basis', title: '메모·발화는 녹음 당시 내가 화면에 열어둔 페이지에 연결됩니다. 교수님이 실제로 설명한 페이지와 다를 수 있어요.' },
      'ⓘ 페이지 연결 기준'),
    el('span', { class: 'group' }, prevBtn, pageInput, pageTotal, nextBtn),
    el('span', { class: 'group' }, zoomOut, zoomLabel, zoomIn),
    openBtn, fileInput);

  root.append(toolbar, el('div', { class: 'viewer-body' }, thumbs, stage));

  // ---- 입력 ----
  openBtn.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    if (fileInput.files[0]) openMaterial(fileInput.files[0]);
    fileInput.value = '';
  });
  prevBtn.addEventListener('click', () => setPage(store.get().doc.currentPage - 1));
  nextBtn.addEventListener('click', () => setPage(store.get().doc.currentPage + 1));
  pageInput.addEventListener('change', () => setPage(Number(pageInput.value) || 1));
  zoomIn.addEventListener('click', () => stepZoom(1));
  zoomOut.addEventListener('click', () => stepZoom(-1));
  zoomLabel.addEventListener('click', () => setDoc({ zoom: 1 }));
  thumbsBtn.addEventListener('click', () => {
    showThumbs = !showThumbs;
    thumbs.hidden = !showThumbs;
    thumbsBtn.setAttribute('aria-pressed', String(showThumbs));
    thumbsKey = '';
    scrolledTo = null;
    renderThumbs(store.get());
  });

  function stepZoom(dir) {
    const z = store.get().doc.zoom;
    const idx = ZOOMS.findIndex((v) => v >= z - 1e-6);
    const next = ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (idx === -1 ? ZOOMS.length - 1 : idx) + dir))];
    setDoc({ zoom: next });
  }

  document.addEventListener('keydown', (e) => {
    const { doc } = store.get();
    if (!doc.kind || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest('input, textarea, select, [contenteditable], dialog')) return;
    const keys = {
      ArrowLeft: () => setPage(doc.currentPage - 1), PageUp: () => setPage(doc.currentPage - 1),
      ArrowRight: () => setPage(doc.currentPage + 1), PageDown: () => setPage(doc.currentPage + 1),
      Home: () => setPage(1), End: () => setPage(doc.pageCount),
      '+': () => stepZoom(1), '=': () => stepZoom(1), '-': () => stepZoom(-1), 0: () => setDoc({ zoom: 1 }),
    };
    if (keys[e.key]) { keys[e.key](); e.preventDefault(); }
  });

  stage.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('dragover'); });
  stage.addEventListener('dragleave', () => stage.classList.remove('dragover'));
  stage.addEventListener('drop', (e) => {
    e.preventDefault();
    stage.classList.remove('dragover');
    const file = e.dataTransfer.files[0];
    if (file) openMaterial(file);
  });

  // 창 크기가 바뀌면 다시 그린다
  let resizeTimer;
  let lastWidth = 0;
  new ResizeObserver(() => {
    if (Math.abs(stage.clientWidth - lastWidth) < 4) return;
    lastWidth = stage.clientWidth;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { renderedKey = ''; render(store.get()); }, 150);
  }).observe(stage);

  // ---- 그리기 ----
  function emptyView() {
    return el('div', { class: 'drop-zone' },
      el('div', { class: 'drop-title' }, '강의자료(PDF·PPTX)를 끌어다 놓거나 열어 주세요'),
      el('div', { class: 'drop-sub' }, '자료 없이 녹음만 먼저 시작해도 됩니다. 이때 메모에는 페이지가 연결되지 않아요.'),
      el('div', { class: 'actions' },
        el('button', { class: 'btn primary', onClick: () => fileInput.click() }, '자료 열기'),
        store.get().mode === 'demo' && el('button', { class: 'btn', onClick: openDemoMaterial }, '데모 자료로 시작')));
  }

  function slideView(slide, pageNo, zoom) {
    const [title = '', ...rest] = (slide?.text ?? '').split('\n').map((t) => t.trim()).filter(Boolean);
    return el('article', { class: 'text-slide', style: `--zoom:${zoom}`, 'aria-label': `${pageNo}페이지` },
      el('h2', {}, title || `${pageNo}페이지`),
      rest.length ? el('ul', {}, rest.map((b) => el('li', {}, b))) : el('p', { class: 'muted' }, '(텍스트가 없는 슬라이드)'),
      el('span', { class: 'slide-no' }, String(pageNo)));
  }

  async function renderPdfPage(doc, key) {
    const pdf = await openPdf(doc.file);
    const page = await pdf.getPage(doc.currentPage);
    if (renderedKey !== key) return;
    renderTask?.cancel();
    const base = page.getViewport({ scale: 1 });
    const fit = Math.max(0.3, (stage.clientWidth - 32) / base.width);
    const css = fit * doc.zoom;
    const dpr = window.devicePixelRatio || 1;
    const viewport = page.getViewport({ scale: css * dpr });
    const canvas = el('canvas', { role: 'img', 'aria-label': `${doc.currentPage}페이지` });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
    renderTask = page.render({ canvasContext: canvas.getContext('2d'), viewport });
    try {
      await renderTask.promise;
      if (renderedKey === key) stage.replaceChildren(canvas);
    } catch (err) {
      if (err?.name !== 'RenderingCancelledException') throw err;
    }
  }

  async function render(state) {
    const { doc } = state;
    const locked = isRecordingActive(state);
    fileName.textContent = doc.name;
    fileName.title = doc.name;
    pageTotal.textContent = doc.pageCount ? `/ ${doc.pageCount}` : '';
    pageInput.value = doc.pageCount ? doc.currentPage : '';
    pageInput.max = doc.pageCount || 1;
    pageInput.disabled = !doc.pageCount;
    prevBtn.disabled = !doc.pageCount || doc.currentPage <= 1;
    nextBtn.disabled = !doc.pageCount || doc.currentPage >= doc.pageCount;
    for (const b of [zoomIn, zoomOut, zoomLabel, thumbsBtn]) b.disabled = !doc.pageCount;
    zoomLabel.textContent = doc.zoom === 1 ? '맞춤' : `${Math.round(doc.zoom * 100)}%`;
    openBtn.disabled = locked;
    openBtn.title = locked ? '녹음 중에는 자료를 바꿀 수 없습니다' : 'PDF·PPTX 열기';

    thumbs.hidden = !showThumbs || !doc.pageCount;
    renderThumbs(state);

    const key = `${state.lecture.id}:${doc.kind}:${doc.name}:${doc.currentPage}:${doc.zoom}:${doc.loading ?? ''}`;
    if (key === renderedKey) return;
    renderedKey = key;

    if (doc.loading) {
      stage.replaceChildren(el('div', { class: 'empty' }, doc.loading));
      return;
    }
    if (!doc.kind) {
      stage.replaceChildren(emptyView());
      return;
    }
    if (doc.kind === 'slides') {
      stage.replaceChildren(slideView(doc.slides[doc.currentPage - 1], doc.currentPage, doc.zoom));
      return;
    }
    if (doc.kind === 'pdf' && doc.file) {
      try {
        await renderPdfPage(doc, key);
      } catch (err) {
        console.error(err);
        if (renderedKey === key) stage.replaceChildren(el('div', { class: 'viewer-error' }, `페이지를 그리지 못했습니다: ${err.message}`));
      }
    }
  }

  // ---- 페이지 목록 (썸네일) ----
  const thumbObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      thumbObserver.unobserve(entry.target);
      drawThumb(entry.target);
    }
  }, { root: thumbs, rootMargin: '200px' });

  async function drawThumb(item) {
    const { doc } = store.get();
    if (doc.kind !== 'pdf' || !doc.file) return;
    try {
      const pdf = await openPdf(doc.file);
      const page = await pdf.getPage(Number(item.dataset.page));
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 200 / base.width });
      const canvas = el('canvas', { 'aria-hidden': 'true' });
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
      item.querySelector('.thumb-img')?.replaceChildren(canvas);
    } catch { /* 썸네일 실패는 무시 */ }
  }

  function renderThumbs(state) {
    if (!showThumbs || !state.doc.pageCount) { thumbsKey = ''; return; }
    const { doc, memos } = state;
    const counts = new Map();
    for (const m of memos) counts.set(m.page, (counts.get(m.page) ?? 0) + 1);
    const key = `${state.lecture.id}:${doc.kind}:${doc.name}:${doc.pageCount}`;
    if (key !== thumbsKey) {
      thumbsKey = key;
      thumbObserver.disconnect();
      thumbs.replaceChildren(...Array.from({ length: doc.pageCount }, (_, i) => {
        const pageNo = i + 1;
        const item = el('button', { class: 'thumb', dataset: { page: pageNo }, onClick: () => setPage(pageNo), 'aria-label': `${pageNo}페이지로 이동` },
          el('span', { class: 'thumb-img' }, doc.kind === 'slides'
            ? el('span', { class: 'thumb-text' }, (doc.slides[i]?.text ?? '').split('\n')[0] || `${pageNo}`) : ''),
          el('span', { class: 'thumb-foot' }, el('span', {}, String(pageNo)), el('span', { class: 'thumb-count' })));
        if (doc.kind === 'pdf') thumbObserver.observe(item);
        return item;
      }));
    }
    for (const item of thumbs.children) {
      const pageNo = Number(item.dataset.page);
      const current = pageNo === doc.currentPage;
      item.classList.toggle('current', current);
      if (current) item.setAttribute('aria-current', 'page'); else item.removeAttribute('aria-current');
      const n = counts.get(pageNo) ?? 0;
      const badge = item.querySelector('.thumb-count');
      badge.textContent = n ? `메모 ${n}` : '';
      if (current && scrolledTo !== `${thumbsKey}:${pageNo}`) {
        scrolledTo = `${thumbsKey}:${pageNo}`;
        item.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  store.subscribe(render);
}
