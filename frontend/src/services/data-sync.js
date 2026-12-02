// data 서버로 페이지 이동·발화·메모를 순서대로 보낸다.
// 서버가 꺼져 있거나 재시작돼도 보낼 내용을 버리지 않고 다시 시도한다.

import * as api from './backend.js';

export function createDataSync({ onState = () => {}, retryBaseMs = 3000 } = {}) {
  const queue = [];          // [{ lectureId, label, run }]
  const ready = new Set();   // 서버에 생성(또는 복원)된 강의 ID
  let running = false;
  let retryTimer = null;
  let retryDelay = retryBaseMs;
  let status = 'unknown';

  function report(next = status) {
    status = next;
    onState({ data: status, dataPending: queue.length });
  }

  async function ensureLecture(id) {
    if (ready.has(id)) return;
    try {
      await api.createLecture(id);
    } catch (err) {
      if (err.status !== 409) throw err; // 이미 있으면 그대로 사용
    }
    ready.add(id);
  }

  /** 서버가 재시작돼 강의가 사라졌을 때: 저장본이 있으면 불러오고, 없으면 새로 만든다 */
  async function recoverLecture(id) {
    ready.delete(id);
    try {
      await api.loadLecture(id);
      ready.add(id);
    } catch (err) {
      if (err.status !== 404) throw err;
      await ensureLecture(id);
    }
  }

  function scheduleRetry() {
    if (retryTimer) return;
    retryTimer = setTimeout(() => { retryTimer = null; pump(); }, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 30000);
  }

  async function pump() {
    if (running) return;
    running = true;
    try {
      while (queue.length) {
        const job = queue[0];
        report('syncing');
        try {
          await ensureLecture(job.lectureId);
          try {
            await job.run(job.lectureId);
          } catch (err) {
            if (err.status !== 404) throw err;
            await recoverLecture(job.lectureId);
            await job.run(job.lectureId);
          }
          queue.shift();
          retryDelay = retryBaseMs;
        } catch (err) {
          if (err.status && err.status < 500) {
            // 요청 자체가 잘못된 경우(예: 페이지 번호 범위 밖) — 다시 보내도 실패하므로 건너뛴다
            console.warn(`[data] ${job.label} 건너뜀:`, err.message);
            queue.shift();
            continue;
          }
          console.warn(`[data] ${job.label} 실패, 다시 시도 예정:`, err.message);
          report(err instanceof TypeError ? 'offline' : 'error');
          scheduleRetry();
          return;
        }
      }
      report('ok');
    } finally {
      running = false;
    }
  }

  function enqueue(lectureId, label, run) {
    queue.push({ lectureId, label, run });
    report();
    pump();
  }

  return {
    get pending() { return queue.length; },

    /** 강의 생성 확인 (자료 업로드 전에 호출) */
    async open(lectureId) {
      try {
        await ensureLecture(lectureId);
        report(queue.length ? status : 'ok');
        return true;
      } catch (err) {
        report(err instanceof TypeError ? 'offline' : 'error');
        return false;
      }
    },

    /** 자료 업로드 → data 파서가 뽑은 페이지별 텍스트. 실패하면 null */
    async upload(lectureId, file) {
      try {
        await ensureLecture(lectureId);
        const res = await api.uploadMaterial(lectureId, file);
        return Array.isArray(res.pages) ? res.pages.map((p) => ({ page: p.page, text: p.text ?? '' })) : null;
      } catch (err) {
        console.warn('[data] 자료 업로드 실패:', err.message);
        report(err instanceof TypeError ? 'offline' : status);
        return null;
      }
    },

    page(lectureId, page, atMs) {
      enqueue(lectureId, `페이지 ${page}`, (id) => api.changePage(id, page, atMs));
    },
    utterance(lectureId, u) {
      enqueue(lectureId, '발화', (id) => api.sendStt(id, u.text, u.startMs));
    },
    memo(lectureId, m) {
      enqueue(lectureId, '메모', (id) => api.sendMemo(id, m.text, m.startMs ?? 0));
    },
    save(lectureId) {
      enqueue(lectureId, '저장', (id) => api.saveLecture(id));
    },

    /** 저장된 강의를 서버에서 불러오기 */
    async load(lectureId) {
      const data = await api.loadLecture(lectureId);
      ready.add(lectureId);
      return data;
    },

    retryNow() {
      clearTimeout(retryTimer);
      retryTimer = null;
      retryDelay = retryBaseMs;
      pump();
    },
  };
}
