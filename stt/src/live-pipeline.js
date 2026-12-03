import { RecordingStatus } from './status.js';

const SAMPLE_RATE = 16000;
// Whisper는 Vosk처럼 단어 단위 실시간이 아니라 구간 단위로 처리한다.
// 몇 초를 넣든 내부적으로 30초 단위로 계산하므로 짧게 자를수록 낭비가 크다(실측 small: 6초 -> 13.6초, 18초 -> 20초 처리).
// 큰 모델은 구간을 길게 모아 보내야 실시간을 따라간다. 대신 글자가 화면에 늦게 뜬다.
const DEFAULT_CHUNK_SECONDS = { base: 6, small: 24 };
const SCRIPT_PROCESSOR_BUFFER_SIZE = 4096;

// 말소리 판별 (무음·잡음 구간에서 Whisper가 문장을 지어내는 환각 방지)
// 구간 전체 평균 크기 하나로만 보면 키보드·마우스 딸깍 소리 몇 번에도 기준을 넘어버려서,
// 30ms 조각으로 나눠 "말처럼 일정 시간 이어지는 소리"가 있을 때만 인식한다.
const FRAME_SIZE = (SAMPLE_RATE * 30) / 1000;
const MIN_ABS_LEVEL = 0.003;   // 주변이 아무리 조용해도 이보다 작은 소리는 말로 보지 않는다
const NOISE_MULTIPLIER = 2.5;  // 주변 소음 크기의 몇 배 이상이어야 말로 볼지
const MIN_VOICED_RATIO = 0.08; // 구간 중 말소리 조각 비율 (6초 기준 약 0.5초)
const MIN_VOICED_RUN = 5;      // 연속 말소리 조각 수 (약 150ms) — 딸깍 소리는 수십 ms라 여기서 걸러진다
const MAX_GAP_FRAMES = 1;      // 음절 안에서 소리가 잠깐 작아지는 조각은 이 개수까지 끊긴 걸로 보지 않는다
const NOISE_FLOOR_RISE = 1.05; // 주변 소음 추정치가 구간마다 올라갈 수 있는 최대 비율 (말소리를 소음으로 착각하지 않게 천천히)
const INITIAL_FLOOR_MAX = 0.005; // 녹음 시작 직후부터 말이 이어지면 그 말소리를 소음으로 착각하지 않도록 첫 추정치에 상한을 둔다

// Whisper가 무음·잡음에서 자주 지어내는 문장들 (영상 자막 학습 데이터의 흔적)
const HALLUCINATION_PATTERNS = [
  /시청\s*해\s*주셔서\s*감사/,
  /구독(과|이나|\s)*좋아요/,
  /다음\s*(영상|시간)에서\s*만나/,
  /MBC\s*뉴스/i,
  /자막\s*(제공|by)/i,
];

function rms(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

/** 구간을 30ms 조각으로 나눠 말소리가 있는지 판단한다. noiseFloor는 이전 구간까지의 주변 소음 추정치 */
export function analyzeSpeech(samples, noiseFloor = null) {
  const frameCount = Math.floor(samples.length / FRAME_SIZE);
  if (frameCount === 0) return { speech: false, voicedRatio: 0, longestRun: 0, noiseFloor };

  const levels = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    levels[f] = rms(samples.subarray(f * FRAME_SIZE, (f + 1) * FRAME_SIZE));
  }
  // 구간 안에서 조용한 쪽 10% 크기를 그 순간의 주변 소음으로 본다
  const chunkFloor = Float32Array.from(levels).sort()[Math.floor(frameCount * 0.1)];
  // 더 조용해지면 바로 따라 내려가고, 시끄러워지면 천천히만 올라간다
  const floor = noiseFloor === null
    ? Math.min(chunkFloor, INITIAL_FLOOR_MAX)
    : Math.min(chunkFloor, noiseFloor * NOISE_FLOOR_RISE);
  const threshold = Math.max(floor * NOISE_MULTIPLIER, MIN_ABS_LEVEL);

  let voiced = 0;
  let run = 0;   // 지금 이어지고 있는 말소리 길이 (잠깐 끊긴 조각 포함)
  let gap = 0;   // 직전 말소리 이후 조용한 조각 수
  let longestRun = 0;
  for (const level of levels) {
    if (level >= threshold) {
      voiced++;
      run = run > 0 && gap <= MAX_GAP_FRAMES ? run + gap + 1 : 1;
      gap = 0;
      if (run > longestRun) longestRun = run;
    } else {
      gap++;
      if (gap > MAX_GAP_FRAMES) run = 0;
    }
  }
  const voicedRatio = voiced / frameCount;
  return {
    speech: voicedRatio >= MIN_VOICED_RATIO && longestRun >= MIN_VOICED_RUN,
    voicedRatio,
    longestRun,
    noiseFloor: floor,
  };
}

export function isLikelyHallucination(text) {
  return text.length < 40 && HALLUCINATION_PATTERNS.some((pattern) => pattern.test(text));
}

function mergeFloat32(chunks) {
  const totalLength = chunks.reduce((sum, c) => sum + c.length, 0);
  const merged = new Float32Array(totalLength);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

export class LivePipeline {
  constructor({ onUtterance, onStatus, onPending, getElapsed, model = 'auto', chunkSeconds = null }) {
    // 구간 길이는 실제로 켜진 모델이 정해진 뒤(ready) 확정한다 (auto면 기기에 따라 base/small)
    this.chunkOverride = chunkSeconds;
    this.chunkSeconds = this.resolveChunk(model);
    this.onUtterance = onUtterance ?? (() => {});
    this.onStatus = onStatus ?? (() => {});
    this.onPending = onPending ?? (() => {});
    this.getElapsed = getElapsed ?? (() => 0);

    this._ready = false;
    this.worker = new Worker(new URL('./whisper-worker.js', import.meta.url), { type: 'module' });
    this.workerReady = new Promise((resolve, reject) => {
      this._resolveReady = (...args) => { this._ready = true; resolve(...args); };
      this._rejectReady = reject;
    });
    this.worker.onmessage = (event) => this.handleWorkerMessage(event.data);
    this.worker.onerror = (event) => {
      this._rejectReady?.(new Error(event.message));
      this.onStatus(RecordingStatus.ERROR);
    };
    this.worker.postMessage({ type: 'load', model });

    this.audioContext = null;
    this.sourceNode = null;
    this.processorNode = null;
    this.buffer = [];
    this.chunkStartMs = 0;
    this.recognizing = false;
    this.pendingTail = null;
    this.pendingTailStartMs = null;
    this._stopping = false;
    this._stopResolve = null;
    this._processingStartMs = null;
    this.noiseFloor = null;
  }

  resolveChunk(size) {
    return Math.min(28, Math.max(3, this.chunkOverride ?? DEFAULT_CHUNK_SECONDS[size] ?? 6));
  }

  handleWorkerMessage(data) {
    if (data.type === 'ready') {
      this.chunkSeconds = this.resolveChunk(data.size);
      console.info(`[stt] 음성 인식 모델 준비 완료: ${data.model} (${data.device === 'webgpu' ? '그래픽카드 가속' : 'CPU'}, ${this.chunkSeconds}초 단위)`);
      this._resolveReady();
      return;
    }

    if (data.type === 'result') {
      // 처리 시간이 음성 길이보다 길면 실시간을 못 따라가고 점점 밀린다 (모델 크기 비교용)
      if (data.audioSeconds) {
        console.info(`[stt] ${data.audioSeconds.toFixed(1)}초 음성 -> ${data.processSeconds.toFixed(1)}초 처리 (${(data.processSeconds / data.audioSeconds).toFixed(2)}배)`);
      }
      if (data.text && isLikelyHallucination(data.text)) {
        console.debug('[stt] 환각으로 보이는 문장 제외:', data.text);
      } else if (data.text) {
        const endMs = Math.round(this.getElapsed());
        const startMs = this._processingStartMs ?? endMs;
        this.onUtterance({ text: data.text, startMs, endMs });
      }
    } else if (data.type === 'error') {
      console.error('[whisper-worker]', data.message);
      if (!this._ready) {
        this._rejectReady(new Error(data.message));
        return;
      }
    }

    this.recognizing = false;
    this.onPending(0);

    if (this.pendingTail) {
      const next = this.pendingTail;
      const nextStartMs = this.pendingTailStartMs;
      this.pendingTail = null;
      this.pendingTailStartMs = null;
      this.sendChunk(next, nextStartMs);
    } else if (this._stopping) {
      this._finishStop();
    }
  }

  sendChunk(samples, startMs) {
    const analysis = analyzeSpeech(samples, this.noiseFloor);
    this.noiseFloor = analysis.noiseFloor;
    if (!analysis.speech) {
      console.debug('[stt] 말소리 없음 - 인식 건너뜀', {
        voicedRatio: analysis.voicedRatio.toFixed(2), longestRun: analysis.longestRun, noiseFloor: analysis.noiseFloor,
      });
      if (this._stopping && !this.recognizing) this._finishStop();
      return;
    }
    this.recognizing = true;
    this.onPending(1);
    this._processingStartMs = startMs;
    this.worker.postMessage({ type: 'transcribe', samples }, [samples.buffer]);
  }

  flushChunk(samples, startMs) {
    if (this.recognizing) {
      // 처리 중이면 버리지 않고 이어서 처리한다 (여러 구간이 밀려도 순서대로 하나씩만 처리)
      if (this.pendingTail) {
        this.pendingTail = mergeFloat32([this.pendingTail, samples]);
      } else {
        this.pendingTail = samples;
        this.pendingTailStartMs = startMs;
      }
      return;
    }
    this.sendChunk(samples, startMs);
  }

  async start(stream) {
    await this.workerReady;

    // sampleRate를 지정 안 하면 브라우저 기본값(44100/48000Hz 등)을 쓰게 되는데,
    // Whisper는 16kHz로 학습된 모델이라 그대로 넘기면 인식률이 떨어진다.
    this.audioContext = new AudioContext({ sampleRate: SAMPLE_RATE });
    this.sourceNode = this.audioContext.createMediaStreamSource(stream);
    this.processorNode = this.audioContext.createScriptProcessor(SCRIPT_PROCESSOR_BUFFER_SIZE, 1, 1);

    this.buffer = [];
    this.chunkStartMs = Math.round(this.getElapsed());

    this.processorNode.onaudioprocess = (event) => {
      const data = event.inputBuffer.getChannelData(0);
      this.buffer.push(new Float32Array(data));

      const totalLength = this.buffer.reduce((sum, b) => sum + b.length, 0);
      if (totalLength >= SAMPLE_RATE * this.chunkSeconds) {
        const merged = mergeFloat32(this.buffer);
        const startMs = this.chunkStartMs;
        this.buffer = [];
        this.chunkStartMs = Math.round(this.getElapsed());
        this.flushChunk(merged, startMs);
      }
    };

    this.sourceNode.connect(this.processorNode);
    this.processorNode.connect(this.audioContext.destination);
    this.onStatus(RecordingStatus.RECORDING);
  }

  stop() {
    return new Promise((resolve) => {
      this.onStatus(RecordingStatus.PROCESSING);
      this._stopResolve = resolve;
      this._stopping = true;

      if (this.buffer.length) {
        const merged = mergeFloat32(this.buffer);
        const startMs = this.chunkStartMs;
        this.buffer = [];
        this.flushChunk(merged, startMs);
      }

      this.teardownAudioGraph();

      if (!this.recognizing && !this.pendingTail) {
        this._finishStop();
      }
    });
  }

  _finishStop() {
    this._stopping = false;
    this.onStatus(RecordingStatus.STOPPED);
    const resolve = this._stopResolve;
    this._stopResolve = null;
    resolve?.();
  }

  teardownAudioGraph() {
    if (this.processorNode) {
      this.processorNode.disconnect();
      this.processorNode.onaudioprocess = null;
      this.processorNode = null;
    }
    if (this.sourceNode) {
      this.sourceNode.disconnect();
      this.sourceNode = null;
    }
    if (this.audioContext && this.audioContext.state !== 'closed') {
      this.audioContext.close();
    }
    this.audioContext = null;
  }
}
