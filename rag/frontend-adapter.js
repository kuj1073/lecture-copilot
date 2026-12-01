import { createRagClient } from './client.js';

/** 기존 addMemo/UI와 연결한다. 메모 개선본은 새 ID로 전달해 원본과 함께 표시한다. */
export function createFrontendRag({ onMemo = () => {}, ...options }) {
  return createRagClient({ ...options, onMemo(memo) {
    onMemo({ ...memo, ragMemoId: memo.id, id: `${memo.id}:v${memo.version}` });
  } });
}
