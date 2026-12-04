// 강의 기록 목록 / 설정 대화상자

import { store, isRecordingActive } from '../store.js';
import { el, formatTime, emit } from '../util.js';
import { loadConfig, saveConfig } from '../config.js';
import { listLectures, openLecture, removeLecture, loadLectureFromServer } from '../services/index.js';

export function makeDialog(titleText) {
  const body = el('div', { class: 'dialog-body' });
  const dialog = el('dialog', { class: 'dialog', 'aria-label': titleText },
    el('div', { class: 'dialog-head' },
      el('h2', {}, titleText),
      el('button', { class: 'btn icon', 'aria-label': '닫기', onClick: () => dialog.close() }, '✕')),
    body);
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  return { dialog, body };
}

const toast = (message, type = 'info') => emit('toast', { message, type });

// ───────────── 강의 기록 ─────────────

export async function openLecturesDialog() {
  const { dialog, body } = makeDialog('강의 기록');
  const listEl = el('div', { class: 'lecture-list' }, el('div', { class: 'empty' }, '불러오는 중…'));
  body.append(
    el('p', { class: 'muted' }, '강의 기록은 이 브라우저에 자동 저장됩니다.' + (store.get().mode === 'live' ? ' 녹음을 멈추면 data 서버에도 저장돼요.' : '')),
    listEl);

  if (store.get().mode === 'live') {
    const idInput = el('input', { placeholder: '강의 ID (예: lecture-20261202-…)', 'aria-label': '서버에서 불러올 강의 ID' });
    const form = el('form', { class: 'inline-form' },
      idInput, el('button', { class: 'btn', type: 'submit' }, '서버에서 불러오기'));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = idInput.value.trim();
      if (!id) return;
      try {
        await loadLectureFromServer(id);
        dialog.close();
      } catch (err) {
        toast(`불러오지 못했습니다: ${err.message}`, 'error');
      }
    });
    body.append(el('h3', {}, '다른 기기에서 저장한 강의'),
      el('p', { class: 'muted' }, 'data 서버에 저장된 강의를 ID로 불러옵니다. 서버에는 발화·메모 텍스트만 있어 질문·답변과 자료 화면은 복원되지 않습니다.'),
      form);
  }

  dialog.showModal();

  async function refresh() {
    let items = [];
    try {
      items = await listLectures();
    } catch (err) {
      listEl.replaceChildren(el('div', { class: 'empty' }, `기록을 읽지 못했습니다: ${err.message}`));
      return;
    }
    const currentId = store.get().lecture.id;
    if (!items.length) {
      listEl.replaceChildren(el('div', { class: 'empty' }, '아직 저장된 강의가 없습니다.'));
      return;
    }
    listEl.replaceChildren(...items.map((item) => {
      const current = item.id === currentId;
      const del = el('button', { class: 'btn small' }, '삭제');
      del.addEventListener('click', async () => {
        if (del.dataset.confirm !== '1') {
          del.dataset.confirm = '1';
          del.textContent = '정말 삭제?';
          del.classList.add('danger');
          setTimeout(() => { del.dataset.confirm = ''; del.textContent = '삭제'; del.classList.remove('danger'); }, 3000);
          return;
        }
        try {
          await removeLecture(item.id);
          refresh();
        } catch (err) { toast(err.message, 'error'); }
      });
      return el('div', { class: `lecture-item${current ? ' current' : ''}` },
        el('div', { class: 'lecture-info' },
          el('strong', {}, item.title, current && el('span', { class: 'chip' }, '지금 강의')),
          el('span', { class: 'muted' },
            [new Date(item.createdAt).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' }),
              item.materialName, `녹음 ${formatTime(item.durationMs)}`,
              `발화 ${item.utterances} · 메모 ${item.memos} · 질문 ${item.qa}`].filter(Boolean).join(' · ')),
          el('span', { class: 'muted small' }, `ID: ${item.id}`)),
        el('div', { class: 'lecture-actions' },
          !current && el('button', { class: 'btn primary small', onClick: async () => {
            try { await openLecture(item.id); dialog.close(); } catch (err) { toast(err.message, 'error'); }
          } }, '열기'),
          del));
    }));
  }
  refresh();
}

// ───────────── 설정 ─────────────

export function openSettingsDialog() {
  const { dialog, body } = makeDialog('설정');
  const config = loadConfig({ search: '' });
  const radio = (value, label, desc) => el('label', { class: 'radio' },
    el('input', { type: 'radio', name: 'mode', value, checked: config.mode === value }),
    el('span', {}, el('strong', {}, label), el('span', { class: 'muted' }, desc)));
  const field = (name, label, value, type = 'text') => el('label', { class: 'field' },
    el('span', {}, label), el('input', { name, value, type, spellcheck: 'false' }));

  const form = el('form', { class: 'settings' },
    el('fieldset', {},
      el('legend', {}, '동작 모드'),
      radio('auto', '자동', 'RAG 서버가 켜져 있으면 실제 모드, 아니면 데모 모드'),
      radio('live', '실제 모드', '마이크 + Whisper 음성 인식, RAG 서버, data 서버 사용'),
      radio('demo', '데모 모드', '가짜 발화·메모·답변으로 화면만 확인')),
    el('fieldset', {},
      el('legend', {}, '서버 주소'),
      field('dataUrl', 'data 서버 (기록 저장·자료 파싱)', config.dataUrl),
      field('ragUrl', 'RAG 서버 (메모·질의응답)', config.ragUrl),
      field('ragToken', 'RAG API 토큰 (설정한 경우만)', config.ragToken, 'password')),
    el('p', { class: 'muted' }, '저장하면 페이지를 다시 불러옵니다. 지금 강의는 자동 저장되어 그대로 이어집니다.'),
    el('div', { class: 'dialog-actions' },
      el('button', { class: 'btn', type: 'button', onClick: () => dialog.close() }, '취소'),
      el('button', { class: 'btn primary', type: 'submit' }, '저장')));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (isRecordingActive()) { toast('녹음 중에는 설정을 바꿀 수 없습니다.', 'error'); return; }
    const fd = new FormData(form);
    saveConfig(Object.fromEntries(fd.entries()));
    // 주소창의 ?mode= 가 설정보다 우선하므로 지우고 다시 불러온다
    const url = new URL(location.href);
    url.searchParams.delete('mode');
    location.replace(url.toString());
  });

  body.append(form);
  dialog.showModal();
}
