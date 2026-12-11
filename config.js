/* AI 비서실 — 배포할 때 이 두 값만 채웁니다.
   비밀값(공용 키·세션 키)은 절대 여기에 넣지 않습니다. */
window.AI_OFFICE_CONFIG = {
  // Google Cloud → OAuth 클라이언트 ID (웹 애플리케이션). 릴레이의 GOOGLE_CLIENT_ID 와 같은 값.
  GOOGLE_CLIENT_ID: "YOUR_GOOGLE_CLIENT_ID.apps.googleusercontent.com",

  // Render 에 배포한 릴레이 주소 (끝에 / 없이)
  RELAY_URL: "https://YOUR-RELAY.onrender.com",
};
