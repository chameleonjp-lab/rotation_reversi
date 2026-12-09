const seatKey = "rotation_reversi_cloud_seat_v1";
const roomCode = /^[1-9][0-9]{3}$/;
const statuses = new Set(["waiting", "active", "finished", "closed"]);
const sides = [1, 2];

function serviceOrigin(raw) {
  try {
    const u = new URL(raw);
    if (u.username || u.password || u.search || u.hash || u.pathname !== "/") return null;
    if (u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))) return u.origin;
  } catch { /* An unset or invalid endpoint must not fall back to another service. */ }
  return null;
}

function cleanState(v, roomId) {
  if (!v || v.roomId !== roomId || !statuses.has(v.status) || !sides.includes(v.youColor) ||
      typeof v.matchId !== "string" || !v.matchId || !Number.isSafeInteger(v.version) || v.version < 0 ||
      ![6, 8, 10].includes(v.boardSize) || !["cw", "ccw", "alt"].includes(v.rotationMode) ||
      !Array.isArray(v.board) || v.board.length !== v.boardSize ||
      !v.board.every(row => Array.isArray(row) && row.length === v.boardSize &&
        row.every(cell => cell === 0 || sides.includes(cell))) ||
      !(sides.includes(v.turn) || (v.status !== "active" && v.turn == null)) ||
      !Number.isInteger(v.moveCount) || v.moveCount < 0 || v.moveCount > v.boardSize ** 2 - 4 ||
      !Number.isInteger(v.shiftCount) || v.shiftCount < 0 || v.shiftCount > v.moveCount) return null;
  return v;
}

async function postJson(origin, path, body) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(new URL(path, origin), {
      method: "POST", credentials: "omit", cache: "no-store", signal: controller.signal,
      headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) throw new Error(typeof (data?.code ?? data?.error) === "string" ?
      (data.code ?? data.error) : response.status === 429 ? "limited" : "unavailable");
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

export function createOnlineClient({
  endpoint, Socket = globalThis.WebSocket, fetchJson, storage,
  setTimer = setTimeout, clearTimer = clearTimeout, onState = () => {}, onStatus = () => {},
} = {}) {
  const origin = serviceOrigin(endpoint);
  const configured = !!origin && typeof Socket === "function";
  const post = fetchJson || ((path, body) => postJson(origin, path, body));
  let generation = 0;
  let socket, timer, authTimeout, leaseTimeout;
  let seat, state, authenticated = false, pending = false, failures = 0;
  function closeTransport() {
    clearTimer(timer); clearTimer(authTimeout); clearTimer(leaseTimeout);
    timer = authTimeout = leaseTimeout = undefined;
    const old = socket;
    socket = undefined;
    authenticated = pending = false;
    try { old?.close(); } catch { /* Already closed. */ }
  }
  function forget() {
    generation++;
    closeTransport();
    seat = state = undefined;
    try { storage?.removeItem(seatKey); } catch { /* Private browsing. */ }
  }
  function persist() {
    try { storage?.setItem(seatKey, JSON.stringify({ ...seat, origin })); } catch { /* Active tab can still play. */ }
  }
  function notifyLost(g) {
    if (g !== generation || !seat || timer) return;
    if (failures >= 7) { onStatus("offline"); return; }
    onStatus("reconnecting");
    timer = setTimer(() => { timer = undefined; connect(g); }, Math.min(8000, 500 * 2 ** failures++));
  }
  function connect(g) {
    if (!seat || g !== generation || !configured) return;
    closeTransport();
    let w;
    try {
      const u = new URL("/api/rooms/" + seat.roomId + "/socket", origin);
      u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
      w = new Socket(u.href);
      socket = w;
    } catch { notifyLost(g); return; }
    const current = () => socket === w && g === generation;
    authTimeout = setTimer(() => { if (current() && !authenticated) w.close(); }, 8000);
    w.onopen = () => {
      if (current()) w.send(JSON.stringify({ type: "resume", token: seat.token }));
    };
    w.onmessage = ({ data }) => {
      if (!current() || typeof data !== "string" || data.length > 18000) return;
      let msg;
      try { msg = JSON.parse(data); } catch { return; }
      if (msg?.type === "error") {
        pending = false; clearTimer(leaseTimeout);
        if (["invalid_token", "expired", "room_not_found", "seat_replaced", "unauthorized", "auth_required"].includes(msg.code)) {
          forget();
        }
        onStatus(msg.code || "unavailable");
        return;
      }
      if (msg?.type !== "state") return;
      const next = cleanState(msg.state, seat.roomId);
      if (!next || state && next.version < state.version ||
          state && next.version === state.version && next.matchId !== state.matchId) return;
      authenticated = true; failures = 0;
      clearTimer(authTimeout);
      if (!pending || next.version > pending || next.status !== "active") {
        pending = false; clearTimer(leaseTimeout);
      }
      state = next;
      onStatus("connected");
      onState(next);
      if (next.status === "closed") forget();
    };
    w.onerror = () => { if (current()) w.close(); };
    w.onclose = (event) => {
      if (!current()) return;
      if (event?.code === 4001) { forget(); onStatus("seat_replaced"); return; }
      closeTransport();
      notifyLost(g);
    };
  }
  async function begin(path, body) {
    if (!configured) throw new Error("unavailable");
    if (seat) throw new Error("room_active");
    const g = ++generation;
    closeTransport(); failures = 0;
    onStatus("connecting");
    const info = await post(path, body);
    if (g !== generation) return;
    if (!roomCode.test(info?.roomId ?? "") || typeof info?.token !== "string" || !info.token ||
        info.token.length > 160 || !cleanState(info.state, info.roomId)) throw new Error("unavailable");
    seat = { roomId: info.roomId, token: info.token };
    state = info.state;
    persist();
    onState(state);
    connect(g);
  }
  function send(message) {
    if (!authenticated || socket?.readyState !== 1) return false;
    try { socket.send(JSON.stringify(message)); return true; } catch { return false; }
  }
  return {
    configured,
    get state() { return state; },
    get connected() { return authenticated; },
    create(settings) { return begin("/api/rooms", settings); },
    join(code) {
      if (!roomCode.test(code)) return Promise.reject(new Error("invalid_room"));
      return begin("/api/rooms/" + code + "/join", {});
    },
    restore() {
      if (!configured || seat) return false;
      try {
        const prev = JSON.parse(storage?.getItem(seatKey) ?? "null");
        if (!prev || prev.origin !== origin || !roomCode.test(prev.roomId) ||
            typeof prev.token !== "string" || !prev.token || prev.token.length > 160) return false;
        seat = { roomId: prev.roomId, token: prev.token };
        connect(++generation);
        return true;
      } catch { return false; }
    },
    reconnect() {
      if (!seat || authenticated || socket) return;
      failures = 0; connect(generation);
    },
    move(r, c) {
      if (!state || state.status !== "active" || !state.opponentConnected ||
          state.turn !== state.youColor || pending !== false || !Number.isInteger(r) ||
          !Number.isInteger(c) || r < 0 || c < 0 ||
          r >= state.boardSize || c >= state.boardSize) return false;
      const version = state.version;
      if (!send({ type: "move", r, c, matchId: state.matchId, version })) return false;
      pending = version;
      leaseTimeout = setTimer(() => {
        if (pending === version && socket) socket.close();
      }, 8000);
      return true;
    },
    rematch() {
      return state?.status === "finished" && send({ type: "rematch", matchId: state.matchId });
    },
    leave() {
      send({ type: "leave", matchId: state?.matchId }); forget(); onStatus("left");
    },
  };
}
