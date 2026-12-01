# stt

담당: 김유종

실시간 녹음과 음성 인식(Speech-to-Text)을 담당한다. 웹 앱이므로 브라우저 마이크 접근(MediaRecorder API 등)으로 녹음하는 방식을 전제로 한다.

## 범위

- 녹음 시작 시 수업 음성을 계속 받아들인다
- 들어오는 음성을 순차적으로 텍스트로 변환하고 발화 시간과 함께 기록한다
- 자료 페이지를 넘기거나 질문을 입력하는 동안에도 녹음을 유지한다
- 녹음을 중지하면 마지막으로 입력된 음성까지 처리하고 기록에 반영한다
- 녹음 중/음성 처리 중/중지/오류 상태를 화면에 표시할 수 있게 상태값을 넘긴다

## 엔진: Vosk -> Whisper로 교체(2026-12-01)

처음에는 Vosk(`vosk-browser`)로 구현했으나, 실제 강의실 환경(화자-마이크 거리 3~7m)에서 테스트해보니 Vosk/Whisper 둘 다 정확도가 낮게 나왔고, 그중 Whisper가 그나마 문법적으로 말이 되는 한국어를 내놓아 교정 여지가 있어 이쪽으로 교체함. [OpenAI Whisper](https://github.com/openai/whisper) 모델 자체(오픈소스, 무료)를 [Transformers.js](https://github.com/huggingface/transformers.js)로 브라우저에서 직접 돌린다(서버에 보내지 않음 — OpenAI의 유료 Whisper API와는 다름, 오픈소스 요건 유지). 모델: `Xenova/whisper-base`(다국어, 양자화 버전).

**중요한 한계**: 실제 강의실처럼 화자와 마이크가 멀리 떨어진 환경에서는 엔진을 바꿔도 인식률 자체가 크게 좋아지진 않았다(마이크 거리·잡음이 근본 원인으로 보임). 그래서 강의자료(PDF) 내용을 기준으로 STT 텍스트를 보정하는 단계가 사실상 필수다(RAG/`오서영` 담당 쪽 설계에 반영 필요).

## 구성

- `src/recorder.js` — `requestMicrophoneAccess`, `Recorder`: 마이크 접근과 녹음 캡처
- `src/resample.js` — `resampleTo16kMono`: (현재 미사용, 1주차 때 MediaRecorder 청크 방식용으로 만들었다가 `live-pipeline.js`의 연속 스트리밍 방식으로 대체됨)
- `src/status.js` — `RecordingStatus`, `StatusEmitter`: 녹음 상태값 정의
- `src/whisper-worker.js` — Whisper 모델을 로드하고 오디오 구간을 텍스트로 변환하는 Web Worker(메인 스레드 멈춤 방지)
- `src/live-pipeline.js` — `LivePipeline`: 마이크 오디오를 16kHz로 캡처해 6초 단위로 모았다가 `whisper-worker.js`로 보내고, 처리 중 밀린 구간은 버리지 않고 순서대로 이어 처리
- `src/data-sync.js` — `sendUtterance`, `sendUtterances`: 발화를 [`data/`](../data/) API로 전송
- `src/adapter.js` — `createStt`: 위 모듈을 묶어 `frontend/src/services/mock.js`의 `createMockStt`와 같은 인터페이스(`start()`/`stop()`)로 제공

## 사용법

```js
import { createStt } from './src/index.js';

const stt = createStt({ onStatus, onUtterance, onPending, getPageAt, getElapsed });

await stt.start();
// ...
await stt.stop();
```

`frontend/src/services/index.js`에서 `createMockStt` 대신 `createStt`를 쓰면 실제 STT로 교체된다.

## 모델

별도 다운로드 불필요 — `src/whisper-worker.js`가 CDN(jsDelivr)에서 `@huggingface/transformers`와 `Xenova/whisper-base` 모델을 직접 받아온다(양자화 버전, 수십~백MB대, 브라우저 캐시에 저장되어 다음부터는 빠르게 로드됨). 인터넷 연결이 필요하다.

## 테스트

정적 서버로 열어야 한다(`file://`로 직접 열면 모듈 import가 막힌다). 예: `python -m http.server 8080` (stt 폴더 기준)

- `test/whisper-test.html` — 녹음 -> 인식까지 수동 확인
- `test/integration-test.html` — 녹음부터 data API 전송까지 전체 확인(백엔드 서버 실행 필요)

## 주의

- Whisper는 Vosk처럼 단어 단위 실시간 스트리밍이 아니라 몇 초 단위로 끊어서 처리한다(`live-pipeline.js`의 `CHUNK_SECONDS`). 구간이 끊기는 지점의 단어는 손실될 수 있다.
- `confidence`(인식 신뢰도)는 현재 안 넘겨준다 — Vosk는 단어별 신뢰도를 줬지만 Whisper 기본 파이프라인에는 바로 뽑을 수 있는 값이 없어서 뺐다. `frontend/src/components/notes-panel.js`의 "불확실" 표시는 당분간 안 뜬다.
- 추론이 느려서(특히 첫 실행) 화면이 멈춘 것처럼 보일 수 있는데, Worker 안에서 돌아가므로 실제로는 멈추지 않고 뒤에서 순서대로 처리된다.

## 연결

- 발화 기록(텍스트 + 시간)은 [`data/`](../data/)로 넘겨 페이지와 연결한다
- 녹음 상태는 [`frontend/`](../frontend/)에서 표시한다
