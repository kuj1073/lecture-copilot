# frontend

담당: 홍성조

웹 프론트엔드(브라우저) 화면 구성과 사용자 입력을 담당한다. 빌드 도구 없이 순수 HTML/CSS/JS(ES 모듈)로 작성했다.

## 범위

- **강의자료 뷰어**: PDF·PPTX 강의자료를 불러와 페이지 단위로 표시, 이전/다음 페이지 이동, 현재 열어둔 페이지 파악
- **녹음 상태 영역**: 녹음 시작·중지, 녹음 중 표시, 경과 시간, 처리 상태(녹음 중/음성 처리 중/중지/오류) 표시
- **메모 영역**: 계속 쌓이는 강의 메모 표시, 메모와 연결된 페이지·시간 확인
- **질문·답변 영역**: 질문 입력, 답변 표시, 답변 근거(자료 페이지·발화 구간) 표시, 이전 질문과 답변 확인

## 연결

- 녹음 상태·발화 기록은 [`stt/`](../stt/)에서 받는다 (`stt/src/adapter.js`의 `createStt`)
- 메모·질문답변 결과는 [`rag/`](../rag/)에서 받는다 (`rag/client.js`의 `createRagClient`)
- 자료 파싱·기록 저장·불러오기는 [`data/`](../data/) API를 쓴다 (`src/services/backend.js`)

---

## 실행 방법

포트는 팀 약속대로 **data 8000 · RAG 8010 · 프론트엔드 5173**을 쓴다.
data 서버의 CORS가 5173만 허용하므로 프론트엔드는 꼭 5173에서 띄운다.

```bash
# 1) data 서버 (저장소 최상위에서)
python -m pip install -r requirements.txt
python -m uvicorn data.api:app --reload          # → 127.0.0.1:8000

# 2) RAG 서버 (Node.js — 버전은 rag/README.md 참고)
cd rag && npm start                              # → 127.0.0.1:8010

# 3) 프론트엔드 정적 서버 (저장소 최상위에서)
python -m http.server 5173
# 브라우저에서 http://localhost:5173/frontend/ 접속
```

- **모드**: 오른쪽 위 ⚙ 설정에서 고른다. 기본은 "자동"(RAG 서버가 켜져 있으면 실제 모드, 아니면 데모 모드).
  주소창에 `?mode=demo` / `?mode=live`를 붙여도 된다.
  - **실제 모드**: 마이크 + Whisper 음성 인식, RAG 서버, data 서버 사용
  - **데모 모드**: 서버·마이크 없이 가짜 발화·메모·답변으로 화면 확인 ("데모 자료로 시작" 버튼)
- **인터넷 필요**: PDF 뷰어(pdf.js)와 Whisper 모델을 CDN에서 받는다. Whisper는 처음 한 번 1~2분 걸릴 수 있다.
- **마이크 권한**: `localhost` 주소에서는 바로 허용 창이 뜬다. 다른 PC에서 IP로 접속하면 HTTPS가 아니라 마이크가 막힌다.

## 기능

| 영역 | 기능 |
|---|---|
| 뷰어 | PDF 열기(버튼·드래그 앤 드롭), PPTX 열기(data 서버가 추출한 텍스트로 슬라이드 표시), 페이지 이동(버튼·번호 입력·←→·Home/End), 확대·축소(+/−/0), 페이지 목록(썸네일 + 페이지별 메모 수), "페이지 연결 기준" 안내 |
| 녹음 | 시작·중지·이어서 녹음(시간 이어짐), 모델 준비 중 / 녹음 중 / 남은 음성 처리 중 / 중지 / 오류 표시, 인식 대기 건수, 마이크 권한 거부·모델 로드 실패 안내 |
| 메모 | 메모 / 발화 기록 탭 분리, 페이지 칩 → 페이지 이동, 시간 칩 → 근거 발화 강조, AI 정리본의 "원문 보기", 확인 필요 표시, 현재 페이지만 보기, 검색 |
| 질문·답변 | Enter 전송(`/` 키로 입력창 이동), 답변 대기 중에도 녹음·메모 계속, 주장별 근거 칩(자료 p.N / 발화 시각), 근거 원문 보기, 자료·발화 차이 표시, 근거 부족 안내, 실패 시 다시 시도, 질문 시점 기준 표시 |
| 강의 관리 | 강의 이름 바꾸기, 새 강의, 강의 기록 목록(열기·삭제), 새로고침해도 마지막 강의 자동 복원, data 서버에서 ID로 불러오기, Markdown 내보내기 |
| 안정성 | 브라우저(IndexedDB)에 자동 저장, data 서버가 꺼지면 보낼 내용을 쌓아두고 자동 재시도(상단 DATA 표시), RAG 연결이 끊기면 발화는 계속 기록하고 복구 후 메모 재생성, 녹음 중 페이지 닫기 경고 |

다른 자료를 열면 이전 기록과 섞이지 않게 **새 강의로 자동 분리**된다(이전 강의는 "강의 기록"에 남음).

## 파일 구조

```
frontend/
├── index.html
├── css/style.css
├── package.json                # npm test (node --test)
├── src/
│   ├── main.js                 # 설정 확인 → 서비스 초기화 → 화면 마운트
│   ├── config.js               # 모드·서버 주소 설정
│   ├── store.js                # 공유 상태 + 갱신 함수 (pageAt: 발화 시점의 페이지 찾기)
│   ├── lecture-io.js           # 저장·복원·data 응답 변환·Markdown (순수 함수)
│   ├── archive.js              # IndexedDB 보관
│   ├── pdf.js                  # pdf.js 로드, PDF 텍스트 추출
│   ├── util.js                 # DOM 도우미(textContent만 사용), 이벤트 버스
│   ├── services/
│   │   ├── index.js            # ★ stt·rag·data 연결 지점 (녹음, 질문, 자료, 강의 관리)
│   │   ├── backend.js          # data API 호출
│   │   ├── data-sync.js        # data 서버 전송 큐 (순서 보장·재시도·서버 재시작 복구)
│   │   └── mock.js             # 데모 모드용 가짜 STT·RAG
│   └── components/
│       ├── topbar.js           # 강의 이름, 모드·연결 상태, 메뉴
│       ├── viewer.js           # 강의자료 뷰어
│       ├── recorder-panel.js   # 녹음 상태
│       ├── notes-panel.js      # 강의 메모 / 발화 기록
│       ├── qa-panel.js         # 질문·답변
│       ├── dialogs.js          # 강의 기록 목록, 설정
│       └── toast.js            # 알림
└── test/                       # node 단위 테스트
```

## 데이터 형식

```js
// 발화 (stt → frontend → rag, data)
{ id, lectureId, text, startMs, endMs, page, confidence }   // 시각은 녹음 시작 기준 ms, page는 발화 당시 열어둔 페이지

// 메모 (rag → frontend). 같은 id가 다시 오면 최신 버전으로 바꾸고 이전 버전은 revisions에 보존
{ id, kind: 'concept'|'explain'|'example', text, page, startMs, endMs, utteranceIds, uncertain, uncertaintyReasons,
  version, generationStatus: 'extractive'|'pending'|'done'|'fallback', revisions }

// 답변 (rag → frontend)
{ text, insufficient, statements: [{ text, citations: [{ id, quote, source }] }], differences, sources, method }
// source: { type: 'page', page } | { type: 'utterance', utteranceId, page, startMs, endMs }

// 페이지 이동 이력 (frontend → data /page)
[{ page, atMs }]
```

## 테스트

```bash
cd frontend && npm test     # 또는 저장소 최상위에서 node --test frontend/test/*.test.js
```

단위 테스트 18개: 페이지 연결(`pageAt`), 메모 버전 보존, 저장·복원, data 응답 변환, Markdown 내보내기, 설정, data 전송 큐(순서·서버 꺼짐·재시작·잘못된 요청).

브라우저에서는 다음을 확인했다(헤드리스 Chrome):
- 데모 모드 전체 흐름
- 실제 RAG 서버 + data 로직 연동: 발화 9건이 열어둔 페이지(1·2·3)에 맞게 저장되고 질문에 근거가 붙음
- 새로고침 후 복원과 수업 후 질문, PPTX 열기
- 서버가 꺼졌다 켜졌을 때 복구, 좁은 화면

data 서버는 이 환경에 FastAPI·PyMuPDF를 설치할 수 없어서, 같은 경로를 내는 대역 서버로 `data/lecture_manager.py`를 실행해 확인했다.
실제 마이크 + Whisper는 브라우저에서 직접 확인해야 한다.

## 팀원에게 전달할 점

- **data (김찬서)**
  - 질문·답변을 저장하는 API가 없어 질문·답변은 브라우저에만 보관된다. `/qa` 같은 기록 종류가 생기면 `data-sync.js`에 한 줄 추가하면 된다.
  - 강의 목록 API(`GET /lectures`)가 없어 "서버에서 불러오기"는 강의 ID를 직접 입력해야 한다.
  - 기존 `services/integration.js`가 하던 일(강의 생성·자료 업로드·페이지/발화/메모 전송)은 `services/data-sync.js`로 옮겼다. 서버가 꺼졌을 때 재시도하고, 서버가 재시작되면 `/load`로 복구하는 기능을 더했다.
- **stt (김유종)**
  - Whisper는 신뢰도를 주지 않는다. 그래서 RAG가 모든 메모에 "음성 인식 신뢰도 미제공"을 붙이는데, 화면에서는 이 사유만으로는 "확인 필요"를 띄우지 않는다.
  - 모델 준비 중에는 `onStatus`가 오지 않아 프론트엔드가 "모델 준비 중"을 직접 표시한다.
- **rag (오서영)**
  - `createFrontendRag` 대신 `createRagClient`를 직접 써서 같은 메모 id를 최신 버전으로 갱신하고, 원래 메모를 "원문 보기"로 보여준다.
  - 저장된 강의를 다시 열어 질문하면 지난 발화를 RAG에 다시 넣는다. Gemini 모드에서는 이때 AI 메모 작업이 다시 돌 수 있다(큐 8개 제한).
