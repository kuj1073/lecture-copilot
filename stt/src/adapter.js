import { requestMicrophoneAccess } from './recorder.js';
import { LivePipeline } from './live-pipeline.js';

/**
 * frontend/src/services/mock.js의 createMockStt와 같은 인터페이스.
 * services/index.js에서 createMockStt 대신 이걸 쓰면 실제 STT로 교체된다.
 */
export function createStt({ onStatus, onUtterance, onPending, getPageAt, getElapsed }) {
  let pipeline = null;
  let stream = null;

  return {
    async start() {
      onPending(0);

      // 주소에 ?stt=small 을 붙이면 더 큰 Whisper 모델 사용 (기본 base)
      const model = new URLSearchParams(globalThis.location?.search ?? '').get('stt') === 'small' ? 'small' : 'base';
      pipeline = new LivePipeline({
        model,
        onStatus,
        onPending,
        getElapsed,
        onUtterance: ({ text, startMs, endMs }) => {
          onUtterance({
            text,
            startMs,
            endMs,
            page: getPageAt(startMs),
          });
        },
      });

      stream = await requestMicrophoneAccess();
      await pipeline.start(stream);
    },

    async stop() {
      if (!pipeline) return;
      await pipeline.stop();
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
        stream = null;
      }
      pipeline = null;
    },
  };
}
