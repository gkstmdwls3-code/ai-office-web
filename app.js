/* AI 비서실 — 대시보드 로직
   - 세션 토큰은 sessionStorage 에만 둔다.
   - 프런트엔드에는 비밀값이 없다. config.js 의 클라이언트 ID·릴레이 주소만 쓴다. */

(() => {
  "use strict";

  const CFG = window.AI_OFFICE_CONFIG || {};
  const RELAY_URL = String(CFG.RELAY_URL || "").trim().replace(/\/+$/, "");
  const CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "").trim();

  const SESSION_KEY = "aiOffice.session";
  const TURNS_KEY = "aiOffice.turns";
  const DESK_POLL_MS = 25000;
  const ROOM_POLL_MS = 28000;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const state = {
    token: "",
    email: "",
    tab: "desk",
    desk: { target: "pickle", items: [], timer: 0, lastPoll: null, sending: false },
    room: { mode: "single", turns: 4, target: "pickle", items: [], timer: 0, lastSync: null, sending: false, tidy: false },
    acking: new Set(),
  };
   let deferredInstallPrompt = null;

  /* ------------------------------------------------------------------ 유틸 */
  const esc = (value) =>
    String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const roleOf = (source) =>
    source === "pickle"
      ? { key: "pickle", label: "피클 AI", emoji: "🍼" }
      : source === "gemini"
        ? { key: "gemini", label: "제미나이", emoji: "✨" }
        : { key: "muse", label: "메타 뮤즈", emoji: "🪶" };

  const timeText = (iso) => {
    if (!iso) return "";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
  };

  const clockText = (date) =>
    date ? date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }) : "";

  const parseMeetingHeader = (message) => {
    const match = String(message || "").match(/^\[자동 회의\s*(\d+)\s*\/\s*(\d+)\]\s*주제:\s*([^\n]*)/);
    if (!match) return null;
    return { turn: Number(match[1]), max: Number(match[2]), topic: match[3].trim() };
  };

  class ApiError extends Error {
    constructor(status, body) {
      super(`relay ${status}`);
      this.status = status;
      this.body = body || {};
    }
  }

  async function api(path, options = {}) {
    const { method = "GET", body = null, auth = true } = options;
    if (!RELAY_URL) throw new ApiError(0, { detail: "relay_url_missing" });
    const headers = { Accept: "application/json" };
    if (body) headers["Content-Type"] = "application/json";
    if (auth && state.token) headers.Authorization = `Bearer ${state.token}`;

    let response;
    try {
      response = await fetch(RELAY_URL + path, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
      });
    } catch (error) {
      throw new ApiError(0, { detail: "network" });
    }

    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (error) {
        data = null;
      }
    }

    if (response.status === 401) {
      signOut("세션이 만료됐어요. 다시 로그인해 주세요.");
      throw new ApiError(401, data);
    }
    if (!response.ok) throw new ApiError(response.status, data || {});
    return data || {};
  }

  let toastTimer = 0;
  function toast(message) {
    const el = $("#toast");
    el.textContent = message;
    el.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      el.hidden = true;
    }, 3200);
  }

  function handleError(error) {
    if (!error || error.status === 401) return;
    if (error.status === 0) toast("릴레이 서버에 연결하지 못했어요. 잠시 뒤 다시 시도할게요.");
    else if (error.status === 429) toast("요청이 잠깐 몰렸어요. 조금 뒤에 다시 할게요.");
    else if (error.status === 503) toast("서버 설정이 아직 끝나지 않았어요. 관리자 설정을 확인해 주세요.");
    else toast(`요청을 처리하지 못했어요 (${error.status})`);
    console.warn("[ai-office] relay error", error.status, error.body);
  }

  /* ------------------------------------------------------------------ 세션 */
  function readSession() {
    try {
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      if (parsed.expiresAt && Date.now() > Number(parsed.expiresAt)) return null;
      return parsed;
    } catch (error) {
      return null;
    }
  }

  function writeSession(session) {
    try {
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    } catch (error) {
      /* 저장 공간이 막혀도 이번 탭에서는 계속 쓸 수 있게 둔다 */
    }
  }

  function clearSession() {
    try {
      sessionStorage.removeItem(SESSION_KEY);
    } catch (error) {
      /* 무시 */
    }
  }

  function stopAllTimers() {
    window.clearInterval(state.desk.timer);
    window.clearInterval(state.room.timer);
    state.desk.timer = 0;
    state.room.timer = 0;
  }

  function showGate(message) {
    $("#boot").hidden = true;
    $("#app").hidden = true;
    $("#login").hidden = false;
    loadGoogleScript();
    $("#login-hint").textContent = message || "";
  }

  function showApp() {
    $("#boot").hidden = true;
    $("#login").hidden = true;
    $("#app").hidden = false;
    $("#me-email").textContent = state.email || "";
  }

  function signOut(message) {
    stopAllTimers();
    clearSession();
    state.token = "";
    state.email = "";
    state.desk.items = [];
    state.room.items = [];
    state.acking.clear();
    showGate(message || "");
    if (window.google && window.google.accounts && window.google.accounts.id) {
      try {
        window.google.accounts.id.disableAutoSelect();
      } catch (error) {
        /* 무시 */
      }
    }
  }

  /* ------------------------------------------------------------------ Google 로그인 */
  let googleLoaded = false;

  function loadGoogleScript() {
    if (!CLIENT_ID || /YOUR_|PASTE|여기에/i.test(CLIENT_ID)) {
      $("#login-hint").textContent = "config.js 의 GOOGLE_CLIENT_ID 를 먼저 채워 주세요.";
      return;
    }
    if (googleLoaded) {
      renderGoogleButton();
      return;
    }
    googleLoaded = true;
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = () => {
      try {
        window.google.accounts.id.initialize({
          client_id: CLIENT_ID,
          callback: onGoogleCredential,
          auto_select: false,
          ux_mode: "popup",
        });
        renderGoogleButton();
      } catch (error) {
        $("#login-hint").textContent = "Google 로그인을 준비하지 못했어요.";
      }
    };
    script.onerror = () => {
      $("#login-hint").textContent = "Google 로그인 스크립트를 불러오지 못했어요.";
    };
    document.head.appendChild(script);
  }

  function renderGoogleButton() {
    if (!window.google || !window.google.accounts || !window.google.accounts.id) return false;
    const slot = $("#gsi-slot");
    if (!slot) return false;
    try {
      slot.innerHTML = "";
      window.google.accounts.id.renderButton(slot, {
        type: "standard",
        theme: "outline",
        size: "large",
        text: "signin_with",
        shape: "pill",
        logo_alignment: "center",
        width: 264,
      });
      return true;
    } catch (error) {
      return false;
    }
  }

  async function onGoogleCredential(response) {
    if (!response || !response.credential) return;
    $("#login-hint").textContent = "확인 중…";
    try {
      const data = await api("/api/auth/google", {
        method: "POST",
        body: { id_token: response.credential },
        auth: false,
      });
      state.token = data.token;
      state.email = data.email || "";
      writeSession({
        token: data.token,
        email: state.email,
        expiresAt: Date.now() + Number(data.expires_in || 86400) * 1000,
      });
      $("#login-hint").textContent = "";
      showApp();
      setTab("desk");
    } catch (error) {
      if (error.status === 403) $("#login-hint").textContent = "이 계정은 허용 목록(ALLOWED_EMAILS)에 없어요.";
      else if (error.status === 0) $("#login-hint").textContent = "릴레이 서버에 연결하지 못했어요.";
      else $("#login-hint").textContent = "로그인에 실패했어요. 다시 시도해 주세요.";
    }
  }

  /* ------------------------------------------------------------------ 탭 */
  function setTab(tab) {
    state.tab = tab;
    $$(".tab").forEach((button) => {
      const on = button.dataset.tab === tab;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-selected", String(on));
    });
    $("#tab-desk").hidden = tab !== "desk";
    $("#tab-room").hidden = tab !== "room";
    $("#app").classList.toggle("is-room", tab === "room");
    if (tab === "desk") {
      window.clearInterval(state.room.timer);
      state.room.timer = 0;
      loadDesk();
      startDeskPolling();
    } else {
      window.clearInterval(state.desk.timer);
      state.desk.timer = 0;
      syncRoom();
      startRoomPolling();
    }
  }

  function startDeskPolling() {
    window.clearInterval(state.desk.timer);
    state.desk.timer = window.setInterval(() => {
      if (state.tab === "desk" && !document.hidden) loadDesk();
    }, DESK_POLL_MS);
  }

  function startRoomPolling() {
    window.clearInterval(state.room.timer);
    state.room.timer = window.setInterval(() => {
      if (state.tab === "room" && !document.hidden) syncRoom();
    }, ROOM_POLL_MS);
  }

  /* ------------------------------------------------------------------ 확인(ack) */
  async function ack(ids) {
    const fresh = ids.filter((id) => !state.acking.has(id));
    if (!fresh.length) return;
    fresh.forEach((id) => state.acking.add(id));
    try {
      await api("/api/muse-chat/ack", { method: "POST", body: { ids: fresh } });
    } catch (error) {
      fresh.forEach((id) => state.acking.delete(id));
    }
  }

  /* ------------------------------------------------------------------ 비서실 지시 */
  function roleNameForDesk() {
    return roleOf(state.desk.target === "muse" ? "web" : state.desk.target === "gemini" ? "gemini" : "pickle").label;
  }

  function updateDeskHint() {
    const input = $("#desk-input");
    input.placeholder = `${roleNameForDesk()}에게 한 번만 물어볼 내용을 적어 주세요`;
    $$("#desk-target .seg").forEach((button) => {
      const on = button.dataset.target === state.desk.target;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-checked", String(on));
    });
  }

  async function loadDesk() {
    try {
      const data = await api("/api/agent-chat/feed?limit=200");
      const items = (data.items || []).filter((item) => !item.meeting_id);
      state.desk.items = items;
      state.desk.lastPoll = new Date();
      renderDesk();
      const toAck = items.filter((item) => item.status === "done" && !item.acked && item.reply).map((item) => item.id);
      if (toAck.length) ack(toAck);
    } catch (error) {
      handleError(error);
    }
  }

  function renderDesk() {
    const list = $("#desk-list");
    const items = state.desk.items.slice().reverse().slice(0, 30);
    if (!items.length) {
      list.innerHTML = "";
      const empty = document.createElement("li");
      empty.className = "desk-empty";
      empty.textContent = "아직 지시가 없어요. 위에서 대상을 고르고 한 번만 물어보세요.";
      list.appendChild(empty);
      return;
    }
    list.innerHTML = items
      .map((item) => {
        const role = roleOf(item.source);
        const done = item.status === "done" && Boolean(item.reply);
        const answer = done
          ? `<span class="ans-label">${role.emoji} ${esc(role.label)}</span>${esc(item.reply)}`
          : `<span class="waiting">답변을 기다리는 중…</span>`;
        return `<li class="desk-item" data-role="${role.key}">
          <div class="desk-qhead">
            <span class="chip ${role.key}">${role.emoji} ${esc(role.label)}에게</span>
            <span class="stamp">${esc(timeText(item.created_at))}</span>
          </div>
          <p class="desk-question">${esc(item.message)}</p>
          <div class="desk-answer ${done ? "done" : ""}" data-role="${role.key}">${answer}</div>
        </li>`;
      })
      .join("");
  }

  async function sendDesk(event) {
    event.preventDefault();
    const input = $("#desk-input");
    const message = input.value.trim();
    if (!message) {
      input.focus();
      return;
    }
    if (state.desk.sending) return;
    state.desk.sending = true;
    $("#desk-send").disabled = true;
    try {
      await api("/api/muse-chat/send", {
        method: "POST",
        body: { message, target: state.desk.target, meeting_turns: 1 },
      });
      input.value = "";
      await loadDesk();
    } catch (error) {
      handleError(error);
    } finally {
      state.desk.sending = false;
      $("#desk-send").disabled = false;
    }
  }

  /* ------------------------------------------------------------------ 채팅방 */
  function isNearBottom(container) {
    return container.scrollHeight - container.scrollTop - container.clientHeight < 90;
  }

  function scrollToBottom(smooth) {
    const wrap = $("#messages");
    wrap.scrollTo({ top: wrap.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }

  function appendMe(text, iso) {
    const row = document.createElement("div");
    row.className = "msg me";
    row.innerHTML = `<div class="bubble-wrap">
      <div class="bubble">${esc(text)}</div>
      <div class="bubble-meta"><span class="stamp">${esc(timeText(iso))}</span></div>
    </div>`;
    $("#messages").appendChild(row);
  }

  function appendPeer(role, text, iso, turnBadge) {
    const row = document.createElement("div");
    row.className = `msg ${role.key}`;
    row.innerHTML = `<div class="avatar" aria-hidden="true">${role.emoji}</div>
      <div class="bubble-wrap">
        <div class="name">${esc(role.label)}</div>
        <div class="bubble">${esc(text)}</div>
        <div class="bubble-meta">${turnBadge ? `<span class="turn">${esc(turnBadge)}</span>` : ""}<span class="stamp">${esc(timeText(iso))}</span></div>
      </div>`;
    $("#messages").appendChild(row);
  }

  function appendTyping(role) {
    const row = document.createElement("div");
    row.className = `msg ${role.key} typing`;
    row.innerHTML = `<div class="avatar" aria-hidden="true">${role.emoji}</div>
      <div class="bubble-wrap">
        <div class="name">${esc(role.label)}</div>
        <div class="bubble" aria-label="답변 작성 중"><i></i><i></i><i></i></div>
      </div>`;
    $("#messages").appendChild(row);
  }

  function appendBadge(text, extraClass) {
    const row = document.createElement("div");
    row.className = "badge-row";
    row.innerHTML = `<span class="badge ${extraClass || ""}">${esc(text)}</span>`;
    $("#messages").appendChild(row);
  }

  function renderRoom() {
    const wrap = $("#messages");
    const items = state.room.items;
    const nearBottom = isNearBottom(wrap) || items.length <= 1;
    wrap.innerHTML = "";

    if (!items.length) {
      wrap.innerHTML = `<div class="messages-empty"><b>아직 대화가 없어요</b>아래에서 1회 질문을 하거나, 주제를 하나 던져 자동 회의를 시작해 보세요.</div>`;
      return;
    }

    let folded = 0;
    items.forEach((item) => {
      const role = roleOf(item.source);
      const meeting = Boolean(item.meeting_id) && Number(item.max_turns) > 1;
      const header = meeting ? parseMeetingHeader(item.message) : null;
      const turn = meeting ? Number(item.turn_index || (header && header.turn) || 1) : 0;
      const max = meeting ? Number(item.max_turns || (header && header.max) || 1) : 0;

      if (!meeting) {
        appendMe(item.message, item.created_at);
      } else if (turn === 1) {
        appendMe(header ? header.topic : item.message, item.created_at);
      } else if (state.room.tidy) {
        folded += 1;
      } else {
        appendBadge(`🤝 회의 ${turn}/${max} · ${role.label}에게 전달 중`);
      }

      if (item.status === "done" && item.reply) {
        appendPeer(role, item.reply, item.replied_at, meeting ? `${turn}/${max}` : "");
        if (meeting && turn >= max && !state.room.tidy) appendBadge(`🏁 회의 종료 · ${max}턴 완료`, "end");
      } else {
        appendTyping(role);
      }
    });

    if (state.room.tidy && folded) appendBadge(`🧹 중계 배지 ${folded}개 접음 · 화면에서만`, "tidy");
    if (nearBottom) scrollToBottom(false);
  }

  function updateRoomStatus() {
    const pending = state.room.items.some((item) => item.status === "pending");
    const bar = $(".statusbar");
    const label = $("#room-status");
    if (pending) {
      label.textContent = "다음 답변을 기다려요";
      bar.classList.add("is-waiting");
      bar.classList.remove("is-idle");
    } else if (state.room.items.length) {
      label.textContent = "모든 답변이 도착했어요";
      bar.classList.remove("is-waiting");
      bar.classList.add("is-idle");
    } else {
      label.textContent = "다음 답변을 기다려요";
      bar.classList.remove("is-waiting");
      bar.classList.remove("is-idle");
    }
    $("#room-sync").textContent = state.room.lastSync
      ? `마지막 확인 ${clockText(state.room.lastSync)} · 28초마다 동기화`
      : "28초마다 새 소식을 가져와요";
  }

  async function syncRoom() {
    try {
      const data = await api("/api/agent-chat/feed?limit=200");
      state.room.items = data.items || [];
      state.room.lastSync = new Date();
      renderRoom();
      updateRoomStatus();
      const toAck = state.room.items
        .filter((item) => item.status === "done" && !item.acked && item.reply)
        .map((item) => item.id);
      if (toAck.length) ack(toAck);
    } catch (error) {
      handleError(error);
    }
  }

  function meetingOrderText(turns) {
    const order = ["메타 뮤즈", "피클 AI", "제미나이"];
    const names = [];
    for (let index = 1; index <= turns; index += 1) names.push(order[(index - 1) % 3]);
    return `${names.join(" → ")} 순서로 답해요.`;
  }

  function updateRoomComposer() {
    const meeting = state.room.mode === "meeting";
    const turns = state.room.turns;
    $("#turn-pills").hidden = !meeting;
    $("#room-target-row").hidden = meeting;
    $$(".pill").forEach((button) => {
      button.classList.toggle("is-active", Number(button.dataset.turns) === turns);
    });
    $$(".mode").forEach((button) => {
      const on = button.dataset.mode === state.room.mode;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-selected", String(on));
    });
    const input = $("#room-input");
    if (meeting) {
      input.placeholder = `${turns}턴 회의 주제를 적어 주세요 — 뮤즈가 먼저 기획해요`;
      $("#room-hint").textContent = `${turns}턴이면 ${meetingOrderText(turns)}`;
    } else {
      const role = roleOf(state.room.target === "muse" ? "web" : state.room.target === "gemini" ? "gemini" : "pickle");
      input.placeholder = `${role.label}에게 한 번만 물어볼 내용을 적어 주세요`;
      $("#room-hint").textContent = "한 번만 묻고 답을 기다려요.";
    }
  }

  function setMode(mode) {
    state.room.mode = mode === "meeting" ? "meeting" : "single";
    updateRoomComposer();
  }

  function setTurns(turns) {
    const value = [4, 6, 8].includes(Number(turns)) ? Number(turns) : 4;
    state.room.turns = value;
    try {
      sessionStorage.setItem(TURNS_KEY, String(value));
    } catch (error) {
      /* 무시 */
    }
    updateRoomComposer();
  }

  async function sendRoom(event) {
    event.preventDefault();
    const input = $("#room-input");
    const message = input.value.trim();
    if (!message) {
      input.focus();
      return;
    }
    if (state.room.sending) return;
    state.room.sending = true;
    $("#room-send").disabled = true;
    const meeting = state.room.mode === "meeting";
    const body = meeting
      ? { message, meeting_turns: state.room.turns }
      : { message, target: state.room.target, meeting_turns: 1 };
    try {
      await api("/api/muse-chat/send", { method: "POST", body });
      input.value = "";
      autoGrow(input);
      await syncRoom();
      scrollToBottom(true);
    } catch (error) {
      handleError(error);
    } finally {
      state.room.sending = false;
      $("#room-send").disabled = false;
    }
  }

  function autoGrow(textarea) {
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, 180)}px`;
  }

  /* ------------------------------------------------------------------ 이벤트 */
  function bind() {
    $$(".tab").forEach((button) => button.addEventListener("click", () => setTab(button.dataset.tab)));

    $("#logout").addEventListener("click", () => signOut(""));
     const installButton = $("#install-app");
     if (installButton) {
        if (window.matchMedia("display-mode: standalone").matches) installButton.hidden = true;
        installButton.addEventListener("click", async () => {
           if (deferredInstallPrompt) {
              deferredInstallPrompt.prompt();
              await deferredInstallPrompt.userChoice;
              deferredInstallPrompt = null;
              installButton.hidden = true;
           } else {
              toast("크롬 메뉴(⋮) → 앱 설치, 없으면 홈 화면에 추가");
           }
        });
     }
     window.addEventListener("beforeinstallprompt", (event) => {
        event.preventDefault();
        deferredInstallPrompt = event;
     });
     window.addEventListener("appinstalled", () => {
        deferredInstallPrompt = null;
        const installedButton = $("#install-app");
        if (installedButton) installedButton.hidden = true;
     });

    $$("#desk-target .seg").forEach((button) =>
      button.addEventListener("click", () => {
        state.desk.target = ["muse", "gemini"].includes(button.dataset.target) ? button.dataset.target : "pickle";
         updateDeskHint();
        $("#desk-input").focus();
      })
    );

    $("#desk-form").addEventListener("submit", sendDesk);

    $$(".mode").forEach((button) => button.addEventListener("click", () => setMode(button.dataset.mode)));

    $$("#turn-pills .pill").forEach((button) =>
      button.addEventListener("click", () => setTurns(button.dataset.turns))
    );

    $$(".tp").forEach((button) =>
      button.addEventListener("click", () => {
        state.room.target = ["muse", "gemini"].includes(button.dataset.target) ? button.dataset.target : "pickle";
        $$(".tp").forEach((other) => other.classList.toggle("is-active", other === button));
        updateRoomComposer();
      })
    );

    $("#room-form").addEventListener("submit", sendRoom);

    ["#desk-input", "#room-input"].forEach((selector) => {
      const textarea = $(selector);
      textarea.addEventListener("input", () => autoGrow(textarea));
      textarea.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
        if (selector === "#room-input") {
          event.preventDefault();
          $("#room-form").requestSubmit();
        } else if (event.metaKey || event.ctrlKey) {
          event.preventDefault();
          $("#desk-form").requestSubmit();
        }
      });
    });

    $("#tidy").addEventListener("click", () => {
      state.room.tidy = true;
      $("#tidy").disabled = true;
      $("#untidy").disabled = false;
      renderRoom();
    });

    $("#untidy").addEventListener("click", () => {
      state.room.tidy = false;
      $("#tidy").disabled = false;
      $("#untidy").disabled = true;
      renderRoom();
      scrollToBottom(false);
    });

    document.addEventListener("visibilitychange", () => {
      if (document.hidden || !state.token) return;
      if (state.tab === "desk") loadDesk();
      else syncRoom();
    });

    window.addEventListener("online", () => {
      if (!state.token) return;
      if (state.tab === "desk") loadDesk();
      else syncRoom();
    });
  }

  /* ------------------------------------------------------------------ 시작 */
  function restoreTurns() {
    let saved = 0;
    try {
      saved = Number(sessionStorage.getItem(TURNS_KEY) || 0);
    } catch (error) {
      saved = 0;
    }
    state.room.turns = [4, 6, 8].includes(saved) ? saved : 4;
  }

  async function boot() {
    restoreTurns();
    updateDeskHint();
    updateRoomComposer();

    if (!RELAY_URL) {
      showGate("config.js 의 RELAY_URL 을 먼저 채워 주세요.");
      return;
    }

    const session = readSession();
    if (!session) {
      showGate("");
      loadGoogleScript();
      return;
    }

    state.token = session.token;
    state.email = session.email || "";

    try {
      await api("/api/muse-chat/signal");
      showApp();
      setTab("desk");
    } catch (error) {
      if (error.status === 401) return; // signOut 이 화면을 되돌린다
      // 서버가 잠깐 자거나 네트워크가 끊긴 경우: 화면은 열어 두고 폴링이 다시 시도하게 한다
      showApp();
      setTab("desk");
      handleError(error);
    }
  }

  bind();
  boot();
})();
