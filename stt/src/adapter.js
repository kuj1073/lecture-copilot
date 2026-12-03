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
      // &chunk=초 로 한 번에 인식할 구간 길이를 바꿀 수 있음 (기본 base 6초, small 24초)
      const params = new URLSearchParams(globalThis.location?.search ?? '');
      const model = params.get('stt') === 'small' ? 'small' : 'base';
      const chunk = Number(params.get('chunk'));
      pipeline = new LivePipeline({
        model,
        chunkSeconds: Number.isFinite(chunk) && chunk > 0 ? chunk : null,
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
