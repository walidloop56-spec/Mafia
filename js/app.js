import {
  db,
  ref,
  set,
  get,
  update,
  push,
  remove,
  onValue,
  onDisconnect,
  generateRoomCode,
  getOrCreatePlayerId,
} from "./firebase.js";

import {
  ROLES,
  ROLE_META,
  TIMINGS,
  assignRoles,
  resolveNightActions,
  resolveDayVotes,
  checkWinCondition,
  hasReachedThreshold,
} from "./game-rules.js";

const MAX_PLAYERS = 8;
const playerId = getOrCreatePlayerId();

let currentRoomCode = null;
let roomUnsubscribe = null;
let timerInterval = null;
let latestRoom = null;
let jokerSelection = [];
let lastHandledPhaseKey = null;

// عناصر الواجهة
const screens = {
  home: document.getElementById("home-screen"),
  lobby: document.getElementById("lobby-screen"),
  game: document.getElementById("game-screen"),
};

const el = {
  playerName: document.getElementById("player-name"),
  roomCodeInput: document.getElementById("room-code-input"),
  createRoomBtn: document.getElementById("create-room-btn"),
  joinRoomBtn: document.getElementById("join-room-btn"),
  homeError: document.getElementById("home-error"),

  lobbyCode: document.getElementById("lobby-room-code"),
  copyCodeBtn: document.getElementById("copy-code-btn"),
  lobbyCount: document.getElementById("lobby-count"),
  lobbyList: document.getElementById("lobby-players-list"),
  readyBtn: document.getElementById("ready-btn"),
  startGameBtn: document.getElementById("start-game-btn"),
  leaveLobbyBtn: document.getElementById("leave-lobby-btn"),
  lobbyStatus: document.getElementById("lobby-status"),

  phaseBadge: document.getElementById("phase-badge"),
  aliveCount: document.getElementById("alive-count"),
  timer: document.getElementById("game-timer"),
  myRoleIcon: document.getElementById("my-role-icon"),
  myRoleName: document.getElementById("my-role-name"),
  gamePlayersList: document.getElementById("game-players-list"),

  chatHint: document.getElementById("chat-mode-hint"),
  chatMessages: document.getElementById("chat-messages"),
  chatForm: document.getElementById("chat-form"),
  chatInput: document.getElementById("chat-input"),
  chatSendBtn: document.getElementById("chat-send-btn"),

  dayControls: document.getElementById("day-controls"),
  skipDayBtn: document.getElementById("skip-day-btn"),
  skipVotesCount: document.getElementById("skip-votes-count"),
  requestVoteBtn: document.getElementById("request-vote-btn"),
  voteReqCount: document.getElementById("vote-req-count"),

  votingBox: document.getElementById("voting-box"),
  votingTargets: document.getElementById("voting-targets"),
  finalizeVoteBtn: document.getElementById("finalize-vote-btn"),

  nightBox: document.getElementById("night-box"),
  nightInstruction: document.getElementById("night-role-instruction"),
  nightTargets: document.getElementById("night-targets"),
  nightResultHint: document.getElementById("night-result-hint"),

  deadBox: document.getElementById("dead-box"),

  modalOverlay: document.getElementById("modal-overlay"),
  modalIcon: document.getElementById("modal-icon"),
  modalTitle: document.getElementById("modal-title"),
  modalMessage: document.getElementById("modal-message"),
  modalRolesSummary: document.getElementById("modal-roles-summary"),
  modalCloseBtn: document.getElementById("modal-close-btn"),
};

function showScreen(name) {
  Object.values(screens).forEach((s) => s.classList.remove("active"));
  screens[name].classList.add("active");
}

function showHomeError(msg) {
  el.homeError.textContent = msg;
  el.homeError.classList.remove("hidden");
}

function getPlayerName() {
  return (el.playerName.value || "").trim() || "لاعب";
}

function formatTime(sec) {
  const safe = Math.max(0, Math.floor(sec));
  const m = String(Math.floor(safe / 60)).padStart(2, "0");
  const s = String(safe % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function roomRef(path = "") {
  return ref(db, `rooms/${currentRoomCode}${path ? "/" + path : ""}`);
}

async function sendSystemMessage(text) {
  if (!currentRoomCode) return;
  await push(roomRef("chat"), {
    system: true,
    text,
    createdAt: Date.now(),
  });
}

// إنشاء غرفة
el.createRoomBtn.addEventListener("click", async () => {
  el.homeError.classList.add("hidden");
  const name = getPlayerName();
  const code = generateRoomCode();
  const rRef = ref(db, `rooms/${code}`);

  await set(rRef, {
    code,
    hostId: playerId,
    status: "lobby", // lobby | playing | finished
    round: 1,
    phase: "day1", // day1 | night | day
    phaseEndsAt: null,
    votingUnlocked: false,
    skipVotes: {},
    voteRequests: {},
    dayVotes: {},
    nightActions: { byActor: {}, jokerSwap: null },
    elderResults: {},
    winner: null,
    players: {
      [playerId]: {
        id: playerId,
        name,
        ready: false,
        alive: true,
        role: null,
        joinedAt: Date.now(),
      },
    },
  });

  attachRoom(code);
});

// الانضمام لغرفة
el.joinRoomBtn.addEventListener("click", async () => {
  el.homeError.classList.add("hidden");
  const code = (el.roomCodeInput.value || "").trim().toUpperCase();
  if (!code) return showHomeError("أدخل كود الغرفة أولاً.");

  const snap = await get(ref(db, `rooms/${code}`));
  if (!snap.exists()) return showHomeError("الغرفة غير موجودة.");

  const room = snap.val();
  const players = room.players || {};
  const exists = Boolean(players[playerId]);
  if (!exists && Object.keys(players).length >= MAX_PLAYERS) {
    return showHomeError("الغرفة ممتلئة (الحد الأقصى 8 لاعبين).");
  }

  await set(ref(db, `rooms/${code}/players/${playerId}`), {
    id: playerId,
    name: getPlayerName(),
    ready: false,
    alive: true,
    role: players[playerId]?.role || null,
    joinedAt: players[playerId]?.joinedAt || Date.now(),
  });

  attachRoom(code);
});

function attachRoom(code) {
  currentRoomCode = code;
  if (roomUnsubscribe) roomUnsubscribe();

  const pRef = roomRef(`players/${playerId}`);
  onDisconnect(pRef).remove();

  const rRef = roomRef();
  roomUnsubscribe = onValue(rRef, (snap) => {
    if (!snap.exists()) {
      detachRoom();
      showScreen("home");
      return;
    }
    latestRoom = snap.val();
    renderRoom(latestRoom);
  });
}

function detachRoom() {
  if (roomUnsubscribe) {
    roomUnsubscribe();
    roomUnsubscribe = null;
  }
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  currentRoomCode = null;
  latestRoom = null;
  lastHandledPhaseKey = null;
}

el.copyCodeBtn.addEventListener("click", () => {
  if (!currentRoomCode) return;
  navigator.clipboard?.writeText(currentRoomCode);
  el.lobbyStatus.textContent = "تم نسخ كود الغرفة ✅";
});

el.leaveLobbyBtn.addEventListener("click", async () => {
  if (currentRoomCode) {
    await remove(roomRef(`players/${playerId}`));
  }
  detachRoom();
  showScreen("home");
});

el.readyBtn.addEventListener("click", async () => {
  if (!latestRoom) return;
  const currentReady = Boolean(latestRoom.players?.[playerId]?.ready);
  await update(roomRef(`players/${playerId}`), { ready: !currentReady });
});

el.startGameBtn.addEventListener("click", async () => {
  if (!latestRoom || latestRoom.hostId !== playerId) return;
  const players = latestRoom.players || {};
  const ids = Object.keys(players);
  if (ids.length < 2) return;

  const assignments = assignRoles(ids);
  const updates = {
    status: "playing",
    round: 1,
    phase: "day1",
    phaseEndsAt: Date.now() + TIMINGS.DAY_SECONDS * 1000,
    votingUnlocked: false,
    skipVotes: {},
    voteRequests: {},
    dayVotes: {},
    nightActions: { byActor: {}, jokerSwap: null },
    elderResults: {},
    winner: null,
  };

  ids.forEach((id) => {
    updates[`players/${id}/role`] = assignments[id];
    updates[`players/${id}/alive`] = true;
  });

  lastHandledPhaseKey = null;
  await update(roomRef(), updates);
  await sendSystemMessage("☀️ بدأ اليوم الأول (التعارف). أمامكم 10 دقائق للنقاش، أو 5 أصوات لتخطي اليوم.");
});

// الشات
el.chatForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!latestRoom || !currentRoomCode) return;
  const text = (el.chatInput.value || "").trim();
  if (!text) return;

  const me = latestRoom.players?.[playerId];
  if (!me?.alive) return;

  const isNight = latestRoom.phase === "night";
  const isMafiaNight = isNight && me.role === ROLES.MAFIA;

  await push(roomRef("chat"), {
    senderId: playerId,
    senderName: me.name || "لاعب",
    text,
    channel: isMafiaNight ? "mafia" : "public",
    createdAt: Date.now(),
  });

  el.chatInput.value = "";
});

// تخطي اليوم (5 أصوات)
el.skipDayBtn.addEventListener("click", async () => {
  if (!latestRoom || !latestRoom.players?.[playerId]?.alive) return;
  const current = Boolean(latestRoom.skipVotes?.[playerId]);
  await set(roomRef(`skipVotes/${playerId}`), current ? null : true);
});

// طلب تفعيل التصويت (5 أصوات)
el.requestVoteBtn.addEventListener("click", async () => {
  if (!latestRoom || !latestRoom.players?.[playerId]?.alive) return;
  const current = Boolean(latestRoom.voteRequests?.[playerId]);
  await set(roomRef(`voteRequests/${playerId}`), current ? null : true);
});

// اعتماد نتيجة التصويت (للمضيف فقط)
el.finalizeVoteBtn.addEventListener("click", async () => {
  if (!latestRoom || latestRoom.hostId !== playerId || latestRoom.phase !== "day") return;
  el.finalizeVoteBtn.disabled = true;
  try {
    await finalizeDayVoting();
  } finally {
    el.finalizeVoteBtn.disabled = false;
  }
});

function renderRoom(room) {
  if (room.status === "lobby") {
    showScreen("lobby");
    renderLobby(room);
    return;
  }

  showScreen("game");
  renderGame(room);
  ensureHostTimer(room);
}

function renderLobby(room) {
  const players = Object.values(room.players || {});
  el.lobbyCode.textContent = room.code;
  el.lobbyCount.textContent = players.length;

  el.lobbyList.innerHTML = "";
  players.forEach((p) => {
    const li = document.createElement("li");
    if (p.ready) li.classList.add("ready");
    li.innerHTML = `<span>${escapeHtml(p.name)}${p.id === room.hostId ? " 👑" : ""}</span><span>${p.ready ? "✅ مستعد" : "⏳"}</span>`;
    el.lobbyList.appendChild(li);
  });

  const me = room.players?.[playerId];
  el.readyBtn.textContent = me?.ready ? "إلغاء الاستعداد" : "أنا مستعد ✅";

  const allReady = players.length >= 2 && players.every((p) => p.ready);
  const isHost = room.hostId === playerId;
  el.startGameBtn.classList.toggle("hidden", !(isHost && allReady));
  el.lobbyStatus.textContent = allReady
    ? "الجميع مستعد! يمكن للمضيف بدء الجولة الآن."
    : `بانتظار جاهزية اللاعبين (الحد الأقصى ${MAX_PLAYERS}).`;
}

function renderGame(room) {
  const players = room.players || {};
  const me = players[playerId];
  const alivePlayers = Object.values(players).filter((p) => p.alive);

  const isNight = room.phase === "night";
  const isDay1 = room.phase === "day1";

  el.phaseBadge.className = `phase-badge ${isNight ? "night" : "day"}`;
  el.phaseBadge.textContent = isNight
    ? `🌙 الليل ${room.round} (30 ثانية)`
    : isDay1
      ? `☀️ اليوم 1 - التعارف`
      : `☀️ اليوم ${room.round} - النقاش`;

  el.aliveCount.textContent = `الأحياء: ${alivePlayers.length}`;

  const roleMeta = ROLE_META[me?.role] || { icon: "🎭", name: "مواطن" };
  el.myRoleIcon.textContent = roleMeta.icon;
  el.myRoleName.textContent = roleMeta.name;

  // قائمة اللاعبين (بدون كشف الأدوار)
  el.gamePlayersList.innerHTML = "";
  Object.values(players).forEach((p) => {
    const li = document.createElement("li");
    if (!p.alive) li.classList.add("dead");
    li.innerHTML = `<span>${escapeHtml(p.name)}${p.id === playerId ? " (أنت)" : ""}</span><span>${p.alive ? "🟢" : "💀"}</span>`;
    el.gamePlayersList.appendChild(li);
  });

  // الشات
  renderChat(room.chat || {}, me, room.phase);

  // حالة اللاعب الميت
  const isDead = !me?.alive;
  el.deadBox.classList.toggle("hidden", !isDead);
  el.chatInput.disabled = isDead;
  if (el.chatSendBtn) el.chatSendBtn.disabled = isDead;

  if (isDead) {
    el.dayControls.classList.add("hidden");
    el.votingBox.classList.add("hidden");
    el.finalizeVoteBtn.classList.add("hidden");
    el.nightBox.classList.add("hidden");
  } else if (isNight) {
    el.dayControls.classList.add("hidden");
    el.votingBox.classList.add("hidden");
    el.finalizeVoteBtn.classList.add("hidden");
    el.nightBox.classList.remove("hidden");
    renderNightControls(room, me);
  } else {
    el.nightBox.classList.add("hidden");
    renderDayControls(room, players);
  }

  // نهاية اللعبة
  if (room.status === "finished" && room.winner) {
    renderGameOverModal(room);
  } else {
    el.modalOverlay.classList.add("hidden");
  }
}

function renderChat(chatObj, me, phase) {
  const isNight = phase === "night";
  const isMafia = me?.alive && me?.role === ROLES.MAFIA;
  el.chatHint.textContent = isNight && isMafia ? "شات المافيا السري 🔪" : "مفتوح للجميع";

  const msgs = Object.values(chatObj).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  el.chatMessages.innerHTML = "";

  msgs.forEach((m) => {
    if (m.channel === "mafia" && !(isNight && isMafia)) return;
    const div = document.createElement("div");
    if (m.system) {
      div.className = "msg system";
      div.textContent = m.text;
    } else {
      div.className = "msg";
      const tag = m.channel === "mafia" ? " [مافيا]" : "";
      div.innerHTML = `<span class="sender">${escapeHtml(m.senderName)}${tag}:</span>${escapeHtml(m.text)}`;
    }
    el.chatMessages.appendChild(div);
  });

  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
}

function renderDayControls(room, players) {
  const isDay1 = room.phase === "day1";
  el.dayControls.classList.remove("hidden");

  const skipCheck = hasReachedThreshold(room.skipVotes || {}, players, TIMINGS.SKIP_THRESHOLD);
  el.skipVotesCount.textContent = skipCheck.count;

  if (isDay1) {
    el.requestVoteBtn.classList.add("hidden");
    el.votingBox.classList.add("hidden");
    el.finalizeVoteBtn.classList.add("hidden");
  } else {
    el.requestVoteBtn.classList.remove("hidden");
    const voteReq = hasReachedThreshold(room.voteRequests || {}, players, TIMINGS.VOTE_UNLOCK_THRESHOLD);
    el.voteReqCount.textContent = voteReq.count;

    if (room.votingUnlocked) {
      el.votingBox.classList.remove("hidden");
      renderVotingTargets(room, players);
      el.finalizeVoteBtn.classList.toggle("hidden", room.hostId !== playerId);
    } else {
      el.votingBox.classList.add("hidden");
      el.finalizeVoteBtn.classList.add("hidden");
    }
  }
}

function renderVotingTargets(room, players) {
  const myVote = room.dayVotes?.[playerId];
  el.votingTargets.innerHTML = "";

  Object.values(players)
    .filter((p) => p.alive && p.id !== playerId)
    .forEach((target) => {
      const count = Object.entries(room.dayVotes || {}).filter(([, t]) => t === target.id).length;
      const btn = document.createElement("button");
      btn.className = `target-btn ${myVote === target.id ? "selected" : ""}`;
      btn.innerHTML = `<span>${escapeHtml(target.name)}</span><span>${count} صوت</span>`;
      btn.addEventListener("click", async () => {
        await set(roomRef(`dayVotes/${playerId}`), target.id);
      });
      el.votingTargets.appendChild(btn);
    });
}

function renderNightControls(room, me) {
  const players = room.players || {};
  const role = me.role;
  const meta = ROLE_META[role] || ROLE_META[ROLES.CITIZEN];
  el.nightInstruction.textContent = `${meta.icon} ${meta.description}`;
  el.nightTargets.innerHTML = "";
  el.nightResultHint.classList.add("hidden");

  if (role === ROLES.CITIZEN) {
    el.nightTargets.innerHTML = `<p class="box-desc">انتظر انتهاء الـ 30 ثانية...</p>`;
    return;
  }

  if (role === ROLES.JOKER) {
    const currentSwap = room.nightActions?.jokerSwap?.pair || [];
    el.nightInstruction.textContent = "🃏 اختر لاعبين اثنين لقلب أدوارهما لهذه الليلة فقط:";
    Object.values(players)
      .filter((p) => p.alive)
      .forEach((target) => {
        const selected = jokerSelection.includes(target.id) || currentSwap.includes(target.id);
        const btn = document.createElement("button");
        btn.className = `target-btn ${selected ? "selected" : ""}`;
        btn.textContent = escapeHtml(target.name);
        btn.addEventListener("click", async () => {
          if (jokerSelection.includes(target.id)) {
            jokerSelection = jokerSelection.filter((id) => id !== target.id);
          } else {
            jokerSelection = [...jokerSelection.slice(-1), target.id];
          }
          if (jokerSelection.length === 2) {
            await set(roomRef("nightActions/jokerSwap"), {
              by: playerId,
              pair: jokerSelection,
            });
          }
          renderNightControls(room, me);
        });
        el.nightTargets.appendChild(btn);
      });
    return;
  }

  const myChoice = room.nightActions?.byActor?.[playerId];
  Object.values(players)
    .filter((p) => p.alive && (role === ROLES.DOCTOR || p.id !== playerId))
    .forEach((target) => {
      const btn = document.createElement("button");
      btn.className = `target-btn ${myChoice === target.id ? "selected" : ""}`;
      btn.textContent = escapeHtml(target.name);
      btn.addEventListener("click", async () => {
        await set(roomRef(`nightActions/byActor/${playerId}`), target.id);
      });
      el.nightTargets.appendChild(btn);
    });

  const elderResult = room.elderResults?.[room.round]?.[playerId];
  if (role === ROLES.ELDER && elderResult) {
    const rMeta = ROLE_META[elderResult.revealedRole];
    el.nightResultHint.textContent = `🔮 كشفت أن (${elderResult.targetName}) دوره هذه الليلة: ${rMeta?.name || elderResult.revealedRole}`;
    el.nightResultHint.classList.remove("hidden");
  }
}

function renderGameOverModal(room) {
  const players = Object.values(room.players || {});
  el.modalIcon.textContent = room.winner === "mafia" ? "🔪" : "🏆";
  el.modalTitle.textContent = room.winner === "mafia" ? "فوز المافيا!" : "فوز المواطنين!";
  el.modalMessage.textContent =
    room.winner === "mafia"
      ? "تعادل عدد المافيا مع المواطنين وسيطروا على المدينة."
      : "تم طرد جميع أعضاء المافيا بنجاح.";

  el.modalRolesSummary.innerHTML = players
    .map((p) => {
      const meta = ROLE_META[p.role] || { icon: "🎭", name: "مواطن" };
      return `<div>${escapeHtml(p.name)} — ${meta.icon} <strong>${meta.name}</strong></div>`;
    })
    .join("");

  el.modalOverlay.classList.remove("hidden");
}

el.modalCloseBtn.addEventListener("click", () => {
  el.modalOverlay.classList.add("hidden");
});

// مؤقت المضيف + انتقالات المراحل
function ensureHostTimer() {
  if (timerInterval) clearInterval(timerInterval);

  timerInterval = setInterval(async () => {
    if (!latestRoom || latestRoom.status !== "playing") return;
    const remaining = Math.max(0, Math.ceil(((latestRoom.phaseEndsAt || Date.now()) - Date.now()) / 1000));
    el.timer.textContent = formatTime(remaining);

    if (latestRoom.hostId !== playerId) return;

    const players = latestRoom.players || {};
    const phaseKey = `${latestRoom.round}-${latestRoom.phase}`;

    if (latestRoom.phase === "day1" || latestRoom.phase === "day") {
      const skipCheck = hasReachedThreshold(latestRoom.skipVotes || {}, players, TIMINGS.SKIP_THRESHOLD);
      const voteReq =
        latestRoom.phase === "day"
          ? hasReachedThreshold(latestRoom.voteRequests || {}, players, TIMINGS.VOTE_UNLOCK_THRESHOLD)
          : { reached: false };

      if (latestRoom.phase === "day" && voteReq.reached && !latestRoom.votingUnlocked) {
        await update(roomRef(), { votingUnlocked: true });
        await sendSystemMessage("🗳️ وافق 5 لاعبين! تم تفعيل التصويت الآن.");
      }

      if (skipCheck.reached || remaining <= 0) {
        if (lastHandledPhaseKey === phaseKey) return;
        lastHandledPhaseKey = phaseKey;
        await startNightPhase(latestRoom);
      }
    } else if (latestRoom.phase === "night" && remaining <= 0) {
      if (lastHandledPhaseKey === phaseKey) return;
      lastHandledPhaseKey = phaseKey;
      await resolveNightAndStartDay(latestRoom);
    }
  }, 500);
}

async function startNightPhase(room) {
  jokerSelection = [];
  await update(roomRef(), {
    phase: "night",
    phaseEndsAt: Date.now() + TIMINGS.NIGHT_SECONDS * 1000,
    votingUnlocked: false,
    skipVotes: {},
    voteRequests: {},
    dayVotes: {},
    nightActions: { byActor: {}, jokerSwap: null },
  });
  await sendSystemMessage(`🌙 بدأ الليل ${room.round} (30 ثانية). نفّذ قدرتك السرية الآن.`);
}

async function resolveNightAndStartDay(room) {
  const players = room.players || {};
  const result = resolveNightActions(players, room.nightActions || {});

  const updates = {
    phase: "day",
    phaseEndsAt: Date.now() + TIMINGS.DAY_SECONDS * 1000,
    votingUnlocked: false,
    skipVotes: {},
    voteRequests: {},
    dayVotes: {},
  };

  if (result.killedPlayerId) {
    updates[`players/${result.killedPlayerId}/alive`] = false;
  }

  Object.entries(result.elderInspections).forEach(([elderId, info]) => {
    updates[`elderResults/${room.round}/${elderId}`] = {
      targetId: info.targetId,
      targetName: players[info.targetId]?.name || "لاعب",
      revealedRole: info.revealedRole,
    };
  });

  const nextPlayers = structuredClone(players);
  if (result.killedPlayerId && nextPlayers[result.killedPlayerId]) {
    nextPlayers[result.killedPlayerId].alive = false;
  }
  const win = checkWinCondition(nextPlayers);
  if (win) {
    updates.status = "finished";
    updates.winner = win.winner;
  }

  await update(roomRef(), updates);
  await sendSystemMessage(result.announcement);
  if (win) await sendSystemMessage(`${win.title} ${win.message}`);
}

export async function finalizeDayVoting() {
  if (!latestRoom || latestRoom.hostId !== playerId || latestRoom.phase !== "day") return;
  const players = latestRoom.players || {};
  const outcome = resolveDayVotes(players, latestRoom.dayVotes || {});

  const nextRound = (latestRoom.round || 1) + 1;
  const updates = {
    round: nextRound,
    phase: "day",
    phaseEndsAt: Date.now() + TIMINGS.DAY_SECONDS * 1000,
    votingUnlocked: false,
    voteRequests: {},
    skipVotes: {},
    dayVotes: {},
  };

  if (outcome.expelledPlayerId) {
    updates[`players/${outcome.expelledPlayerId}/alive`] = false;
  }

  const nextPlayers = structuredClone(players);
  if (outcome.expelledPlayerId && nextPlayers[outcome.expelledPlayerId]) {
    nextPlayers[outcome.expelledPlayerId].alive = false;
  }

  const win = checkWinCondition(nextPlayers);
  if (win) {
    updates.status = "finished";
    updates.winner = win.winner;
  }

  lastHandledPhaseKey = null;
  await update(roomRef(), updates);
  await sendSystemMessage(outcome.announcement);
  if (win) await sendSystemMessage(`${win.title} ${win.message}`);
}

function escapeHtml(str = "") {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}