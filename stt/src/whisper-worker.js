import { pipeline } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers/+esm';

// 사용할 Whisper 모델. 클수록 한국어 인식이 좋아지지만 처음 내려받는 용량과 처리 시간이 늘어난다.
const MODELS = {
  base: 'Xenova/whisper-base',
  small: 'Xenova/whisper-small',
};

let transcriberPromise = null;
let loadedInfo = null;

// size: 'auto'(기본) | 'base' | 'small'
// auto는 그래픽카드 가속이 되면 small(인식 품질 좋음), 안 되면 base(CPU에서 small은 실시간을 못 따라감)
async function createTranscriber(size = 'auto') {
  // 그래픽카드 가속(WebGPU)을 쓸 수 있으면 먼저 시도하고, 안 되면 CPU(WASM)로 돌린다
  if (self.navigator?.gpu) {
    const chosen = size === 'auto' ? 'small' : size;
    try {
      const adapter = await self.navigator.gpu.requestAdapter();
      if (adapter) {
        const transcriber = await pipeline('automatic-speech-recognition', MODELS[chosen] ?? MODELS.base, {
          device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
        });
        loadedInfo = { size: chosen, model: MODELS[chosen] ?? MODELS.base, device: 'webgpu' };
        return transcriber;
      }
    } catch (error) {
      console.warn('[whisper-worker] WebGPU 사용 실패, CPU로 전환:', error.message);
    }
  }
  const chosen = size === 'auto' ? 'base' : size;
  const transcriber = await pipeline('automatic-speech-recognition', MODELS[chosen] ?? MODELS.base, { dtype: 'q8' });
  loadedInfo = { size: chosen, model: MODELS[chosen] ?? MODELS.base, device: 'wasm' };
  return transcriber;
}

function getTranscriber(size) {
  if (!transcriberPromise) {
    transcriberPromise = createTranscriber(size);
    transcriberPromise.catch(() => { transcriberPromise = null; });
  }
  return transcriberPromise;
}

self.onmessage = async (event) => {
  const { type } = event.data;

  if (type === 'load') {
    try {
      await getTranscriber(event.data.model);
      self.postMessage({ type: 'ready', ...loadedInfo });
    } catch (error) {
      self.postMessage({ type: 'error', message: error.message });
    }
    return;
  }

  if (type === 'transcribe') {
    const { samples } = event.data;
    try {
      const transcriber = await getTranscriber();
      const started = performance.now();
      const result = await transcriber(samples, {
        language: 'korean',
        task: 'transcribe',
        // 처리가 밀려 여러 구간이 합쳐지면 30초를 넘을 수 있는데, Whisper는 한 번에 30초까지만 보므로 나눠서 처리
        chunk_length_s: 30,
        stride_length_s: 5,
        // 무음/애매한 구간에서 같은 단어를 계속 반복하는 환각을 줄이기 위한 옵션
        no_repeat_ngram_size: 3,
        repetition_penalty: 1.3,
      });
      self.postMessage({
        type: 'result', text: (result?.text || '').trim(),
        audioSeconds: samples.length / 16000, processSeconds: (performance.now() - started) / 1000,
      });
    } catch (error) {
      self.postMessage({ type: 'error', message: error.message });
    }
  }
};
