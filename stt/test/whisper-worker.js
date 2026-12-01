import { pipeline } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers/+esm';

let transcriberPromise = null;

function getTranscriber() {
  if (!transcriberPromise) {
    transcriberPromise = pipeline('automatic-speech-recognition', 'Xenova/whisper-base', {
      dtype: 'q8',
    });
  }
  return transcriberPromise;
}

self.onmessage = async (event) => {
  const { type } = event.data;

  if (type === 'load') {
    try {
      await getTranscriber();
      self.postMessage({ type: 'ready' });
    } catch (error) {
      self.postMessage({ type: 'error', requestId: null, message: error.message });
    }
    return;
  }

  if (type === 'transcribe') {
    const { samples, requestId } = event.data;
    try {
      const transcriber = await getTranscriber();
      const result = await transcriber(samples, {
        language: 'korean',
        task: 'transcribe',
        // 무음/애매한 구간에서 같은 단어를 계속 반복하는 환각을 줄이기 위한 옵션
        no_repeat_ngram_size: 3,
        repetition_penalty: 1.3,
      });
      self.postMessage({ type: 'result', requestId, text: (result?.text || '').trim() });
    } catch (error) {
      self.postMessage({ type: 'error', requestId, message: error.message });
    }
  }
};
