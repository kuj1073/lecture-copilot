// pdf.js 로드와 PDF 문서 공유 (뷰어와 텍스트 추출이 같은 문서 객체를 쓴다)

const PDFJS_VERSION = '4.10.38';
const PDFJS_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.min.mjs`;
const PDFJS_WORKER_URL = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${PDFJS_VERSION}/build/pdf.worker.min.mjs`;

let pdfjsPromise = null;
const docs = new WeakMap();

export function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(/* @vite-ignore */ PDFJS_URL)
      .then((lib) => {
        lib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
        return lib;
      })
      .catch((err) => {
        pdfjsPromise = null;
        throw new Error(`PDF 뷰어(pdf.js)를 불러오지 못했습니다. 인터넷 연결을 확인하세요. (${err.message})`);
      });
  }
  return pdfjsPromise;
}

/** Blob → pdf.js 문서 (같은 Blob이면 재사용) */
export function openPdf(blob) {
  if (!docs.has(blob)) {
    const promise = (async () => {
      const pdfjs = await loadPdfjs();
      const data = new Uint8Array(await blob.arrayBuffer());
      return pdfjs.getDocument({ data }).promise;
    })();
    promise.catch(() => docs.delete(blob));
    docs.set(blob, promise);
  }
  return docs.get(blob);
}

/** PDF 한 페이지를 JPEG(base64, 머리말 없음)로 그린다. 본문이 그림인 페이지의 글자 인식용 */
export async function renderPageImage(blob, pageNumber, { maxWidth = 1400, quality = 0.85 } = {}) {
  const pdf = await openPdf(blob);
  const page = await pdf.getPage(pageNumber);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: Math.min(2.5, maxWidth / base.width) });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; // 투명 배경이 JPEG에서 검게 나오지 않게
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  canvas.width = 0; canvas.height = 0;
  return dataUrl.slice(dataUrl.indexOf(',') + 1);
}

/** PDF에서 페이지별 텍스트 추출 (data 서버가 없을 때 RAG 자료로 사용) */
export async function extractPdfText(blob) {
  const pdf = await openPdf(blob);
  const pages = [];
  for (let i = 1; i <= pdf.numPages; i += 1) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    let text = '';
    for (const item of content.items) {
      text += item.str;
      if (item.hasEOL) text += '\n';
      else if (item.str && !item.str.endsWith(' ')) text += ' ';
    }
    pages.push({ page: i, text: text.replace(/[ \t]+\n/g, '\n').trim() });
  }
  return pages;
}
