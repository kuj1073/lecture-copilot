# stt

담당: 김유종

실시간 녹음과 음성 인식(Speech-to-Text)을 담당한다. 웹 앱이므로 브라우저 마이크 접근(MediaRecorder API 등)으로 녹음하는 방식을 전제로 한다.

## 범위

- 녹음 시작 시 수업 음성을 계속 받아들인다
- 들어오는 음성을 순차적으로 텍스트로 변환하고 발화 시간과 함께 기록한다
- 자료 페이지를 넘기거나 질문을 입력하는 동안에도 녹음을 유지한다
- 녹음을 중지하면 마지막으로 입력된 음성까지 처리하고 기록에 반영한다
- 녹음 중/음성 처리 중/중지/오류 상태를 화면에 표시할 수 있게 상태값을 넘긴다

## 구성

- `src/recorder.js` — `requestMicrophoneAccess`, `Recorder`: 마이크 접근과 녹음 캡처
- `src/resample.js` — `resampleTo16kMono`: Vosk가 요구하는 16kHz mono로 변환
- `src/status.js` — `RecordingStatus`, `StatusEmitter`: 녹음 상태값 정의
- `src/vosk-worker.js` — `loadVoskModel`, `createRecognizer`: Vosk 모델 로드와 인식기 생성
- `src/utterance-queue.js` — `UtteranceQueue`: 인식 결과를 발화 단위로 모음
- `src/live-pipeline.js` — `LivePipeline`: 오디오를 인식기에 연결하고 상태 전환·오류 처리를 담당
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

한국어 Vosk 소형 모델(`model.tar.gz`)이 필요하다. `test/` 폴더 기준 상대경로로 불러오므로, 테스트 페이지를 열기 전에 `test/model.tar.gz`로 받아둘 것(용량이 커서 저장소에는 포함하지 않음, `.gitignore`에서 제외됨). 실제 프론트엔드에 붙일 때는 `src/adapter.js`의 `MODEL_URL`을 그 서비스 환경에 맞는 경로로 바꿔야 한다.

## 테스트

정적 서버로 열어야 한다(`file://`로 직접 열면 모듈 import가 막힌다). 예: `npx serve .`

- `test/model-load-test.html` — 모델 로드만 단독 확인
- `test/live-pipeline-test.html` — 녹음 -> 인식 -> 발화 큐까지 수동 확인
- `test/integration-test.html` — 녹음부터 data API 전송까지 전체 확인(백엔드 서버 실행 필요)

## 주의

- `vosk-browser`는 번들러용 UMD 빌드만 제공해 `import`로 바로 못 불러온다. `window.Vosk` 전역으로 읽으므로, 이 모듈을 쓰는 HTML에는 `<script src=".../vosk-browser@0.0.8/dist/vosk.js"></script>`를 모듈 스크립트보다 먼저 넣어야 한다(`test/live-pipeline-test.html`, `test/integration-test.html` 참고). `frontend/`에 실제 연결할 때도 `index.html`에 같은 스크립트 태그를 추가해야 한다.
- 모델 URL은 반드시 절대 URL로 넘겨야 한다. `loadVoskModel`/`createModel`은 실제로는 Blob URL 안에서 실행되는 워커가 그 경로를 다시 fetch하는데, 상대 경로(`'model.tar.gz'`)를 주면 워커가 엉뚱한 경로로 풀어서 404가 난다. `new URL('model.tar.gz', window.location.href).href`처럼 절대 URL로 변환해서 넘길 것(`src/adapter.js`, 테스트 페이지들 참고).

## 연결

- 발화 기록(텍스트 + 시간)은 [`data/`](../data/)로 넘겨 페이지와 연결한다
- 녹음 상태는 [`frontend/`](../frontend/)에서 표시한다
