# RAG — 실시간 메모와 강의 질의응답

담당: 오서영

인식 완료된 발화와 강의자료를 받아 메모를 누적하고, 현재 강의의 근거로 질문에 답하는 모듈이다.
Gemini를 사용하는 생성 모드와 키 없이 실행할 수 있는 원문 기반 모드를 제공한다.
코드 변경 범위는 `rag/`이며, 팀 프론트엔드의 mock 교체는 아래 연결 가이드에 따라 연결한다.

## 구현한 담당 기능

| 요구사항 | 구현 |
|---|---|
| 녹음 중 메모 생성 | 발화 수신 즉시 원문 기반 메모를 만들고 Gemini 개선은 별도 작업 큐에서 진행 |
| 개념·설명·예시 정리 | 기본 문장 분류와 AI 메모 생성. 관련 자료를 함께 제공 |
| 불확실성 표시 | STT 신뢰도 부족·미제공, 페이지 미확인, 모델의 불확실성 표시 유지 |
| 기존 내용 보존 | 원문은 불변, AI 개선 전후 메모를 `revisions`에 보존 |
| 질문 근거 검색 | 자료 문장 분할, 키워드 가중 검색, 최근 발화 조회, 검색 실패 시 모델 검색어 확장 |
| 수업 중 답변 | 질문 시점의 자료/발화를 고정한 뒤 근거 기반 답변 생성 |
| 후속 질문 | 현재 강의의 최근 대화로 생략된 주제를 보완하고 최근 6개 대화를 생성기에 제공 |
| 근거 표시 | 자료 페이지·발화 ID·시간 구간, 실제 원문 인용문 반환 |
| 자료·발화 차이 | Gemini가 양쪽 출처를 인용해 차이를 설명. 원문 모드는 수치/부정 표현 차이를 확인 필요로 표시 |
| 근거 부족 | 근거를 찾지 못했거나 모델이 부족하다고 판단하면 `insufficient: true` |
| 동시 사용 | 메모와 질문 큐 분리. AI 응답 대기 중에도 새 발화와 기본 메모 수신 |
| 강의 격리·오류 처리 | 강의 ID 검증, 질문 이후 데이터 제외, 모델 장애 시 원문 결과 유지 |
| 팀 모듈 연결 | HTTP API, 브라우저 클라이언트, 기존 메모 UI용 어댑터, 단독 확인 페이지 |

## 실행

Node.js **24 이상**이 필요하다. 외부 npm 패키지는 사용하지 않는다.

```bash
cd rag
npm test
npm start
```

확인 페이지: **http://127.0.0.1:8010/demo**

키 없이 시작하면 실제 입력에 대한 문장 추출·근거 검색·원문 인용 답변이 동작한다.
이 모드는 예시 답변을 하드코딩한 mock이 아니지만, AI가 내용을 재서술하는 모드는 아니다.
확인 페이지의 발화 입력은 STT가 넘겨주는 텍스트를 재현하기 위한 것이다. 마이크 기능은 `stt/`에서 연결한다.

### Gemini 사용

1. `rag/.env.example`을 `rag/.env`로 복사한다. 기존 `.env`가 있으면 유지한다.
2. `GEMINI_API_KEY=` 뒤에 키를 입력한다. 키는 채팅/브라우저 코드/Git에 넣지 않는다.
3. 필요하면 `GEMINI_MODEL`을 사용할 모델로 변경한다. 기본값은 `gemini-3.5-flash-lite`다.
4. 서버를 다시 시작한다. 건강 상태 확인은 `GET /health` 또는 확인 페이지의 모드 표시로 한다.

`.env`는 Git 제외 대상이며 서버가 키를 읽는다. 브라우저에는 전달하지 않는다.
Gemini REST의 `generateContent`, 별도 `systemInstruction`, JSON 응답 스키마를 사용한다.
참고: [생성 API](https://ai.google.dev/api/generate-content), [구조화 출력](https://ai.google.dev/gemini-api/docs/structured-output).

실제 API 검증은 별도 명령이다. 자동 테스트는 외부 모델을 호출하지 않는다.

```bash
npm run test:live
```

이 명령은 합성 강의 예제로 메모 1회와 답변 1회를 시험하고, 키나 답변 전문 대신 성공 여부를 출력한다.
키가 없으면 종료 코드 2, 호출·출처 검증 실패는 1, 성공은 0이다.

## 프론트엔드 담당자 연결 가이드

기존 `frontend/src/services/index.js`의 mock 메모/QA 자리에서 아래 API를 사용한다.
이 문서의 예시는 연결 방법이며, 다른 담당 소스는 이 브랜치에서 수정하지 않았다.
로컬 통합 시 포트는 data API `8000`, 프론트엔드 `5173`, RAG `8010`으로 분리한다.
프론트엔드 정적 서버는 저장소 루트에서 `python -m http.server 5173`으로 실행할 수 있다.

```js
import { createFrontendRag } from '../../../rag/frontend-adapter.js';

const rag = createFrontendRag({
  lectureId: store.get().lecture.id,
  getElapsed: () => elapsedMs(),
  onMemo: (memo) => addMemo(memo),
  onError: (error) => { /* 오류를 화면에 표시 */ },
});

// 자료 업로드 API가 돌려준 pages 또는 자료 없이 시작할 때 []
await rag.init(pages);

// STT 콜백에서 기존 frontend 형식으로 id/lectureId를 붙인 뒤 호출한다.
// feed는 Promise이며 AI 메모 생성을 기다리지 않고 수신 즉시 끝난다.
rag.feed(utterance).catch(() => { /* onError에서 이미 안내 */ });

// mockAsk를 대체한다. 결과의 text/sources/insufficient를 기존 UI에 전달한다.
const reply = await rag.ask(question, {
  askedAtMs: elapsedMs(),
  currentPage: store.get().doc.currentPage,
});

// 녹음 종료 뒤 남은 AI 메모 처리까지 기다리고 최종 RAG 기록을 보관할 때
await rag.flush();
const ragState = await rag.exportState();
// ragState의 저장은 data 담당의 강의 기록 저장에 연결한다.
```

`createFrontendRag`는 개선된 메모를 `원래ID:v2` 같은 새 ID로 전달한다.
기존 메모 목록의 변경 감지 방식에 맞추며, 원문 메모와 개선본을 함께 남긴다.
원래 논리 메모 ID는 `ragMemoId`, 전체 버전은 `revisions`로 확인한다.
같은 ID를 갱신해서 표시하는 새 UI라면 `createRagClient`를 직접 사용할 수 있다.

강의가 바뀌면 기존 상태를 내보낸 후 `await rag.close()`하고 새 강의 ID로 인스턴스를 생성한다.
자료 없이 시작했다면 나중에 `rag.setPages(pages)`로 자료를 넣을 수 있다.
기록이 쌓인 강의의 기존 자료를 다른 자료로 교체하려면 새 강의 ID를 사용한다.

### 시간·데이터 약속

```js
// 자료: data 파서/API의 pages
[{ page: 1, text: '강의자료 내용' }]

// 발화: frontend가 생성하는 형식
{
  id: 'utt-1', lectureId: 'lecture-1', text: '인식 완료된 발화',
  page: 1, startMs: 1000, endMs: 3000, confidence: 0.93
}
```

- 모든 시각은 **같은 녹음 시작 기준 경과 ms**다. 중지 후 이어서 녹음해도 이 기준을 이어야 한다.
- `receivedAtMs`는 RAG에 인식 완료 발화가 도착한 시각이다. 클라이언트는 `getElapsed()`로 기록한다.
- `startMs <= endMs <= receivedAtMs`여야 한다.
- 질문은 `endMs`와 `receivedAtMs`가 모두 `askedAtMs` 이하인 발화만 사용한다.
- 질문 처리 중 새로 들어온 발화는 그 답변의 고정된 근거 목록에 끼워 넣지 않는다.
- 발화에 주어진 페이지를 유지한다. RAG가 현재 열린 페이지로 과거 발화의 페이지를 바꾸지 않는다.
- `data`의 `{ text, timestamp, page }` 기록만으로는 종료 시각·신뢰도·안정적인 ID를 복원할 수 없다.
  실시간 연동은 STT 원본의 시작/종료 시각과 frontend ID를 사용한다. 없는 정보를 임의로 만들지 않는다.

## HTTP API

기본 주소: `http://127.0.0.1:8010`. POST는 `Content-Type: application/json`이다.

| 메서드 / 경로 | 요청 / 응답 |
|---|---|
| `GET /health` | 서버와 생성 모드 확인 |
| `POST /lectures` | `{ lectureId, pages? }`로 생성. 같은 ID 재시도는 기존 강의를 유지 |
| `POST /lectures/:id/material` | `{ pages }`로 자료 설정 |
| `POST /lectures/:id/utterances` | `{ utterance, receivedAtMs }` → 즉시 `{ memo, pending }` 반환 |
| `GET /lectures/:id/memos` | AI 개선본을 포함한 `{ memos, pending }` |
| `POST /lectures/:id/questions` | `{ question, askedAtMs, currentPage?, limit? }` → 답변 |
| `POST /lectures/:id/flush` | `{}` → 남은 메모 처리 완료 후 메모 반환 |
| `GET /lectures/:id` | 자료·원문·메모 버전·QA가 들어 있는 RAG 상태 내보내기 |
| `DELETE /lectures/:id` | 작업 중단 및 해당 메모리 세션 종료 |

질문 결과는 기존 프론트엔드가 사용하는 `text`, `sources`, `insufficient`를 포함한다.
추가 필드는 `statements`(주장별 인용), `differences`(자료·발화 차이), `uncertain`, `method`, `generationError`다.
`method`는 `gemini` 또는 `extractive`이며, `degraded`는 원문 모드/호출 실패 여부를 나타낸다.
자료 근거는 `{ type: 'page', page }`, 발화 근거는 `{ type: 'utterance', utteranceId, page, startMs, endMs }`다.

## 장애와 보안 동작

- Gemini 요청 제한·오류·시간 초과·잘못된 출처가 발생하면 원문 메모/답변을 유지하고 안전한 오류 코드만 반환한다.
- 인식 전송 실패는 `onError`로 알린다. `retryFailed()`로 재전송할 수 있으며 실패가 남아 있으면 질문에 앞서 알린다.
- 메모 AI 작업 대기는 강의당 최대 8개다. 밀리면 새 발화와 기본 메모는 보존하고 해당 메모에 `queue_full`을 남긴다.
- 지시와 근거를 분리하고 모델에 도구를 제공하지 않는다. 모델이 반환한 ID와 인용문은 실제 전달 근거에 대조한다.
- 인용 검증은 출처 존재와 원문 일치 검증이다. 인용된 내용과 생성 문장의 **의미적 일치까지 기계적으로 증명하는 것은 아니다**.
- 서버는 `127.0.0.1`에만 바인딩한다. 허용한 로컬 Origin·Host만 받고 JSON 요청과 크기를 검사한다.
- `.env`, 서버 소스, 모델 키는 HTTP로 제공하지 않는다. 선택적인 `RAG_API_TOKEN`은 별도 서버 인증에 사용한다.
- 현재 서버는 개인 PC의 개발/팀 연동용이다. 다중 사용자 인증·영구 저장·외부 배포는 담당 서버 설계에 연결해야 한다.

RAG 기록은 메모리에 유지되므로 서버 종료 전 `flush()`와 `exportState()`로 data 담당 저장에 전달한다.
전체 강의 기록은 검색에 넣는 일부 문장과 별도로 보존한다. 원문 모드는 키워드 검색이라 동의어와 복잡한 추론에 한계가 있다.

## 파일과 검증

- `index.js`: 강의 상태, 메모/질문 큐, 후속 질문, 버전 보존
- `src/`: 텍스트 처리, 검색, 메모, 프롬프트·출처 검증, 입력 검증
- `providers/gemini.js`: 서버 전용 Gemini 호출
- `server.js`: 로컬 API와 단독 확인 페이지 제공
- `client.js`, `frontend-adapter.js`: 브라우저/기존 UI 연결
- `examples/integration.html`: 실제 HTTP API로 메모·질문을 확인하는 화면
- `test/`: 기능·오류·격리·시간 제한·모델 응답 검증·HTTP 통합 테스트
- `live-smoke.js`: 별도로 실행하는 실제 Gemini 호출 검증

저장소 루트에서도 `node --test rag/test/*.test.js`로 전체 자동 테스트를 실행할 수 있다.
모델 호출은 테스트 대역으로 검사하며, HTTP 통합 테스트는 임시 로컬 포트에서 서버와 실제 클라이언트를 연결한다.

2026-11-30 검증: 자동 테스트 41개 통과. Gemini 키 미설정으로 `test:live` 실호출은 수행하지 않았다.
실제 STT 마이크 입력부터 팀 프론트엔드까지의 전체 앱 통합 검증은 각 담당 모듈 연결 후 별도로 수행한다.
