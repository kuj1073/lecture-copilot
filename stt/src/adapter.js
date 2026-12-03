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

      // 기본(auto): 그래픽카드 가속이 되면 whisper-small(24초 단위), 안 되면 whisper-base(6초 단위)
      // 주소에 ?stt=base 또는 ?stt=small 로 강제할 수 있고, &chunk=초 로 구간 길이를 바꿀 수 있음
      const params = new URLSearchParams(globalThis.location?.search ?? '');
      const model = ['base', 'small'].includes(params.get('stt')) ? params.get('stt') : 'auto';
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
