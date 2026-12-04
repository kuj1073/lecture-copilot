# lecture-copilot

강의자료 연동 실시간 음성 인식 기반 강의 보조 프로그램

학생이 교수자의 강의자료(PDF·PPT)를 보면서 수업을 들으면, 프로그램이 수업 음성을 실시간으로 텍스트로 변환하고 강의자료와 연결된 메모를 자동으로 쌓는다. 학생은 수업 중간에 궁금한 점을 바로 질문하고 답변을 받을 수 있으며, 그동안에도 녹음과 메모 생성은 계속된다.

오픈소스기초설계 팀 프로젝트(4인 1팀). 플랫폼: **웹 앱**(브라우저에서 접속, 설치 불필요).

## 팀 & 역할

| 역할 | 담당 | 폴더 | 하는 일 |
|---|---|---|---|
| 1 | 홍성조 | [`frontend/`](frontend/) | 강의자료 뷰어, 녹음 상태, 메모·질의응답 화면 |
| 2 | 김유종 | [`stt/`](stt/) | 녹음 캡처, 음성 인식(STT) 연동, 발화-시간-페이지 기록 |
| 3 | 김찬서 | [`data/`](data/) | 강의자료 파싱, 발화-메모-페이지 연결 구조, 기록 보관·불러오기 |
| 4 | 오서영 | [`rag/`](rag/) | 메모 자동 생성, 질의응답(검색+답변 생성), 근거 표시 |

각 폴더의 자세한 설명은 폴더 안 README.md 참고.

## 폴더 구조

```
lecture-copilot/
├── frontend/   # UI (강의자료 뷰어, 녹음/메모/질의응답 화면)
├── stt/        # 음성 인식 파이프라인
├── data/       # 자료 파싱, 발화-메모-페이지 연결, 저장
├── rag/        # 메모 생성 + 질의응답(RAG)
├── docs/       # 기능 정의서, 회의록 등 문서
├── docker/     # 서버별 Dockerfile (data, rag, frontend)
└── docker-compose.yml  # 서버 3개 한 번에 실행
```

## 시작하기

### 준비물

- Docker로 실행하면 Docker만, 직접 실행하면 Python 3.10 이상 + Node.js 24 이상
- 크롬 또는 엣지 (그래픽카드 가속(WebGPU)이 되면 더 정확한 음성 인식 모델을 씀)
- Gemini API 키 (질의응답·메모 생성용, 무료 등급으로 동작)
- 인터넷 연결 (PDF 뷰어와 음성 인식 모델을 처음 한 번 내려받음)

### Gemini 키 넣기 (공통)

`rag/.env.example`을 복사해서 `rag/.env`를 만들고 `GEMINI_API_KEY=`에 키를 넣는다. **`.env`는 `.gitignore`·`.dockerignore`에 들어 있으니 절대 커밋하지 않는다.** 키가 없으면 RAG는 원문 기반 모드(AI 정리 없이 발화 원문 위주)로 동작한다.

### 실행 방법 1: Docker (권장)

Docker(Compose 포함)만 있으면 된다. 저장소 최상위에서:

```bash
docker compose up --build      # 처음 또는 코드를 바꾼 뒤
docker compose up -d           # 이후에는 백그라운드로 실행
docker compose down            # 끄기
```

data(8000)·RAG(8010)·화면(5173) 컨테이너 3개가 한 번에 뜬다. 브라우저에서 `http://localhost:5173/frontend/` 접속. 강의 기록은 `lecture_records/` 폴더에 그대로 남는다. 포트는 이 PC(127.0.0.1)에만 열린다.

음성 인식은 서버가 아니라 **브라우저 안에서** 돌아가므로(마이크·그래픽카드 사용) Docker 안에 들어가지 않는다.

### 실행 방법 2: 직접 실행 (터미널 3개, 모두 저장소 최상위에서)

처음 한 번 `python -m pip install -r requirements.txt`. RAG 서버는 Node 기본 기능만 써서 `npm install`이 필요 없다.

포트는 **data 8000 · RAG 8010 · 화면 5173** 고정이다(data 서버가 5173만 허용).

```bash
python -m uvicorn data.api:app --port 8000   # 1) data 서버
cd rag && npm start                          # 2) RAG 서버 -> http://127.0.0.1:8010/health 에서 provider: gemini 확인
python -m http.server 5173                   # 3) 화면
```

브라우저에서 `http://localhost:5173/frontend/` 접속.

| 주소 뒤에 붙이는 옵션 | 뜻 |
|---|---|
| `?mode=live` | 실제 모드: 마이크 + 음성 인식 + RAG + data 서버 |
| `?mode=demo` | 데모 모드: 서버·마이크 없이 가짜 데이터로 화면만 확인 |
| `&stt=base` / `&stt=small` | 음성 인식 모델 강제 지정. 기본은 자동(그래픽카드 가속 되면 small, 아니면 base) |
| `&chunk=초` | 음성을 몇 초 단위로 잘라 인식할지 (기본 small 24초, base 6초) |

예: `http://localhost:5173/frontend/?mode=live&stt=base`

### 사용 순서

1. 강의 PDF 열기. 글자가 이미지로만 된 페이지는 자동으로 글자 인식(OCR)을 거친다(진행 중 알림이 뜸).
2. 녹음 시작 -> 발화가 페이지별로 쌓이고, 발화마다 강의자료와 연결된 메모가 생긴다. 잘못 알아들은 용어는 강의자료 용어로 고쳐서 "음성 인식 교정: A -> B"로 표시된다.
3. 녹음 중에도 질문 가능. 지금까지의 발화 전체 + 강의자료 전체를 근거로 답하고, 강의에 없는 내용은 "일반 지식"으로 따로 표시한다.
4. 녹음 중지 -> 기록은 브라우저(IndexedDB)와 `lecture_records/`(data 서버, 커밋 안 됨)에 저장된다. 새로고침하거나 다시 접속해도 이어진다.

### 녹음 파일로 시연하기

마이크 대신 녹음 파일이나 강의 영상 소리를 그대로 넣으려면 가상 오디오 케이블([VB-Audio Virtual Cable](https://vb-audio.com/Cable/), 무료)을 쓴다.

1. 설치 후 재부팅하면 소리 장치에 "CABLE Input"(재생)과 "CABLE Output"(녹음)이 생긴다.
2. Windows 볼륨 믹서에서 녹음을 재생할 프로그램의 출력을 **CABLE Input**으로 바꾼다.
3. 크롬 `chrome://settings/content/microphone`에서 마이크를 **CABLE Output**으로 바꾼다. (끝나면 원래 마이크로 되돌리기)

### 테스트

```bash
cd rag && npm test        # RAG
cd frontend && npm test   # 화면
```

### 자주 생기는 문제

- **RAG 서버를 껐다 켰을 때**: RAG는 강의 내용을 메모리에만 들고 있다. 녹음을 멈추고 화면에서 Ctrl+Shift+R(강력 새로고침)을 하면 다시 채워진다.
- **음성 인식이 느릴 때**: F12 콘솔의 `[stt] X초 음성 -> Y초 처리 (Z배)`에서 배수가 1보다 크면 실시간을 못 따라가는 것이다. 노트북은 충전기를 꽂고 절전 모드를 끄거나, `&stt=base`로 가벼운 모델을 쓴다.
- **아무 말도 안 했는데 이상한 문장이 생길 때**: 조용한 구간은 걸러내도록 되어 있지만 잡음이 크면 새어 들어올 수 있다. 마이크를 말하는 사람 가까이 두는 게 가장 효과적이다.
- **짧은 발화에 메모가 안 생길 때**: 8글자 미만 발화는 메모를 만들지 않는다(정상).
