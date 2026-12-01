import { RecordingStatus } from './status.js';

const SAMPLE_RATE = 16000;
const CHUNK_SECONDS = 6; // Whisper는 Vosk처럼 단어 단위 실시간이 아니라 구간 단위로 처리한다
const SILENCE_RMS_THRESHOLD = 0.01; // 이보다 조용한 구간은 인식을 시도하지 않는다 (무음에서의 환각 방지)
const SCRIPT_PROCESSOR_BUFFER_SIZE = 4096;

function rms(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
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
  constructor({ onUtterance, onStatus, onPending, getElapsed }) {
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
    this.worker.postMessage({ type: 'load' });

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
  }

  handleWorkerMessage(data) {
    if (data.type === 'ready') {
      this._resolveReady();
      return;
    }

    if (data.type === 'result') {
      if (data.text) {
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
    if (rms(samples) < SILENCE_RMS_THRESHOLD) {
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
      if (totalLength >= SAMPLE_RATE * CHUNK_SECONDS) {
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
