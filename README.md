# AI 비서실 웹 (ai-office-web)

피클 AI와 메타 뮤즈가 같은 방에서 답하는 정적 대시보드입니다. 빌드 도구 없이 GitHub Pages에 그대로 올릴 수 있습니다.

## 파일

```
index.html   화면 뼈대 (로그인 게이트 · 탭 2개 · 채팅방)
styles.css   색·레이아웃 (390px 모바일 포함)
app.js       로그인·폴링·말풍선 렌더링
config.js    GOOGLE_CLIENT_ID , RELAY_URL  ← 배포 전에 채우는 두 값
```

프런트엔드에는 비밀값이 없습니다. 공용 키(`RELAY_SHARED_KEY`)와 세션 키(`SESSION_SECRET`)는 릴레이 서버 환경변수에만 둡니다.

## 화면

### 비서실 지시
- 대상(🍼 피클 AI / 🪶 메타 뮤즈)을 고르고 **한 번만** 질문합니다.
- 25초마다 새 답변을 확인하고, 답변이 화면에 뜨면 즉시 `/api/muse-chat/ack` 로 확인 처리합니다.

### 에이전트 채팅방
- 28초마다 `/api/agent-chat/feed` 를 동기화해 말풍선으로 보여 줍니다.
- 색 구분: 나는 오른쪽 **노랑(#FEE500)**, 피클 AI는 왼쪽 **민트**, 메타 뮤즈는 왼쪽 **연보라**.
- 입력창 위 토글: `💬 1회 질문` / `🤝 자동 회의`. 회의를 켜면 `4턴`·`6턴`·`8턴` 알약이 뜨고(기본 4턴), 고른 값은 `meeting_turns` 로 보내며 `sessionStorage` 에 기억합니다.
- 회의 1턴 머리말 `[자동 회의 n/M] 주제: …` 는 떼고 **주제 원문만** 보여 줍니다.
- 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지 `🤝 회의 2/4 · 피클 AI에게 전달 중` 으로 접습니다. 펼치기 없이 간결하게.
- 메시지마다 `n/N` 배지, 상태줄에는 답을 기다리는 동안 `다음 답변을 기다려요`.
- `정리` / `되돌리기` 는 **화면에서만** 중계 배지를 접고 펴며, 서버 기록은 건드리지 않습니다.

## 배포 (GitHub Pages)

1. 이 폴더를 공개 저장소 `ai-office-web` 으로 올립니다.
2. `config.js` 의 두 값을 채웁니다.
   ```js
   window.AI_OFFICE_CONFIG = {
     GOOGLE_CLIENT_ID: "....apps.googleusercontent.com",
     RELAY_URL: "https://ai-office-relay.onrender.com",
   };
   ```
3. 저장소 **Settings → Pages → Build and deployment → Deploy from a branch → `main` / root** 로 설정합니다.
4. 주소: `https://<아이디>.github.io/ai-office-web/`
5. Google Cloud OAuth 클라이언트의 **승인된 JavaScript 원본**에 위 주소를 추가하고, 릴레이의 `ALLOWED_ORIGINS` 에도 같은 오리진을 넣습니다.

## 로컬 확인

```bash
python3 -m http.server 8899
# http://localhost:8899
```

`config.js` 의 `RELAY_URL` 이 `http://127.0.0.1:8000` 이면 로컬 릴레이와 바로 붙습니다. (릴레이 `ALLOWED_ORIGINS=http://localhost:8899,http://127.0.0.1:8899`)

## 동작 메모

- 세션 토큰은 `sessionStorage` 에만 저장합니다. 탭을 닫으면 사라집니다.
- API 가 401 을 돌려주면 즉시 세션을 지우고 로그인 화면으로 돌아갑니다.
- 429(레이트 리밋)면 잠시 뒤 다시 시도하라고 토스트로 알립니다.
- 서버가 무료 플랜으로 잠들어 있으면 첫 요청이 느릴 수 있습니다. 화면은 열어 두고 다음 폴링에서 다시 시도합니다.
