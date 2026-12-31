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
  CARD_BACK_IMAGE,
  TIMINGS,
  assignRoles,
  resolveNightActions,
  resolveDayVotes,
  checkWinCondition,
  hasReachedThreshold,
} from "./game-rules.js";

const MAX_PLAYERS = 8;
const REVEAL_TIMEOUT_SECONDS = 45;
const playerId = getOrCreatePlayerId();

let currentRoomCode = null;
let roomUnsubscribe = null;
let timerInterval = null;
let latestRoom = null;
let jokerSelection = [];
let selectedCardSlot = null;
let pendingJoinCode = null;
let lastHandledPhaseKey = null;

// عناصر الواجهة
const screens = {
  home: document.getElementById("home-screen"),
  lobby: document.getElementById("lobby-screen"),
  reveal: document.getElementById("card-reveal-screen"),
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

  cardsDeck: document.getElementById("cards-deck"),
  revealStatus: document.getElementById("reveal-status"),
  confirmRoleBtn: document.getElementById("confirm-role-btn"),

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

  joinNameModal: document.getElementById("join-name-modal"),
  joinModalCode: document.getElementById("join-modal-code"),
  joinModalNameInput: document.getElementById("join-modal-name-input"),
  confirmJoinNameBtn: document.getElementById("confirm-join-name-btn"),
  cancelJoinNameBtn: document.getElementById("cancel-join-name-btn"),

  modalOverlay: document.getElementById("modal-overlay"),
  modalIcon: document.getElementById("modal-icon"),
  modalTitle: document.getElementById("modal-title"),
  modalMessage: document.getElementById("modal-message"),
  modalRolesSummary: document.getElementById("modal-roles-summary"),
  playAgainBtn: document.getElementById("play-again-btn"),
  modalCloseBtn: document.getElementById("modal-close-btn"),
};

function showScreen(name) {
  Object.values(screens).forEach((s) => s.classList.remove("active"));
  screens[name]?.classList.add("active");
}

function showHomeError(msg) {
  el.homeError.textContent = msg;
  el.homeError.classList.remove("hidden");
}

function getPlayerName(overrideName = "") {
  return (overrideName || el.playerName.value || "").trim();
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
  const name = getPlayerName() || "لاعب";
  el.playerName.value = name;

  const code = generateRoomCode();
  const rRef = ref(db, `rooms/${code}`);

  await set(rRef, {
    code,
    hostId: playerId,
    status: "lobby", // lobby | revealing | playing | finished
    round: 1,
    phase: "day1", // day1 | night | day
    phaseEndsAt: null,
    votingUnlocked: false,
    skipVotes: {},
    voteRequests: {},
    dayVotes: {},
    nightActions: { byActor: {}, jokerSwap: null },
    elderResults: {},
    cardReveals: {},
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

// الانضمام لغرفة (مع طلب الاسم إذا كان فارغاً)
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

  const typedName = getPlayerName();
  if (!typedName && !exists) {
    pendingJoinCode = code;
    el.joinModalCode.textContent = code;
    el.joinModalNameInput.value = players[playerId]?.name || "";
    el.joinNameModal.classList.remove("hidden");
    el.joinModalNameInput.focus();
    return;
  }

  await joinRoomWithName(code, typedName || players[playerId]?.name || "لاعب", room);
});

el.confirmJoinNameBtn.addEventListener("click", async () => {
  const name = (el.joinModalNameInput.value || "").trim();
  if (!name) {
    el.joinModalNameInput.focus();
    return;
  }
  const code = pendingJoinCode;
  pendingJoinCode = null;
  el.joinNameModal.classList.add("hidden");
  el.playerName.value = name;

  if (!code) return;
  const snap = await get(ref(db, `rooms/${code}`));
  if (!snap.exists()) return showHomeError("الغرفة غير موجودة.");
  await joinRoomWithName(code, name, snap.val());
});

el.cancelJoinNameBtn.addEventListener("click", () => {
  pendingJoinCode = null;
  el.joinNameModal.classList.add("hidden");
});

async function joinRoomWithName(code, name, room) {
  const players = room.players || {};
  const existing = players[playerId];
  const isPlaying = room.status === "playing" || room.status === "revealing";

  await set(ref(db, `rooms/${code}/players/${playerId}`), {
    id: playerId,
    name,
    ready: isPlaying ? Boolean(existing?.ready) : false,
    alive: isPlaying ? Boolean(existing?.alive ?? true) : true,
    role: isPlaying ? existing?.role || null : null,
    joinedAt: existing?.joinedAt || Date.now(),
  });

  attachRoom(code);
}

function attachRoom(code) {
  currentRoomCode = code;
  if (roomUnsubscribe) roomUnsubscribe();

  const pRef = roomRef(`players/${playerId}`);
  onDisconnect(pRef).remove();

  const rRef = roomRef();
  roomUnsubscribe = onValue(rRef, async (snap) => {
    if (!snap.exists()) {
      detachRoom();
      showScreen("home");
      return;
    }
    const room = snap.val();
    latestRoom = room;

    // نقل المضيف تلقائياً إذا غادر
    await ensureHostOwnership(room);

    renderRoom(latestRoom);
  });
}

async function ensureHostOwnership(room) {
  const players = room.players || {};
  const ids = Object.keys(players);
  if (ids.length === 0) return;

  if (!room.hostId || !players[room.hostId]) {
    const sorted = [...ids].sort(
      (a, b) => (players[a]?.joinedAt || 0) - (players[b]?.joinedAt || 0)
    );
    const nextHostId = sorted[0];
    if (nextHostId === playerId) {
      await update(roomRef(), { hostId: nextHostId });
    }
  }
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
  jokerSelection = [];
  selectedCardSlot = null;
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

// بدء الجولة -> الانتقال لشاشة سحب وقلب البطاقات
el.startGameBtn.addEventListener("click", async () => {
  if (!latestRoom || latestRoom.hostId !== playerId) return;
  const players = latestRoom.players || {};
  const ids = Object.keys(players);
  if (ids.length < 2) return;

  const assignments = assignRoles(ids);
  const updates = {
    status: "revealing",
    round: 1,
    phase: "day1",
    phaseEndsAt: Date.now() + REVEAL_TIMEOUT_SECONDS * 1000,
    votingUnlocked: false,
    skipVotes: {},
    voteRequests: {},
    dayVotes: {},
    nightActions: { byActor: {}, jokerSwap: null },
    elderResults: null,
    cardReveals: {},
    chat: null,
    winner: null,
  };

  ids.forEach((id) => {
    updates[`players/${id}/role`] = assignments[id];
    updates[`players/${id}/alive`] = true;
  });

  selectedCardSlot = null;
  jokerSelection = [];
  lastHandledPhaseKey = null;

  await update(roomRef(), updates);
  await sendSystemMessage("🃏 تم توزيع البطاقات! اقلب بطاقتك لمعرفة دورك السري.");
});

// قلب البطاقة في شاشة السحب
el.cardsDeck.querySelectorAll(".role-card-slot").forEach((slotBtn) => {
  slotBtn.addEventListener("click", () => {
    if (!latestRoom || latestRoom.status !== "revealing") return;
    if (selectedCardSlot !== null) return; // سحب بطاقة واحدة فقط

    const slotIndex = Number(slotBtn.dataset.slot);
    selectedCardSlot = slotIndex;
    renderCardReveal(latestRoom);
  });
});

// تأكيد معرفة الدور والدخول للجولة
el.confirmRoleBtn.addEventListener("click", async () => {
  if (!latestRoom || !currentRoomCode || selectedCardSlot === null) return;
  await set(roomRef(`cardReveals/${playerId}`), true);
  el.confirmRoleBtn.disabled = true;
  el.revealStatus.textContent = "تم تسجيل جاهزيتك ✅ بانتظار باقي اللاعبين...";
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

// إعادة اللعب (العودة للوبي)
el.playAgainBtn.addEventListener("click", async () => {
  if (!latestRoom || !currentRoomCode) return;
  const players = latestRoom.players || {};
  const updates = {
    status: "lobby",
    phase: "day1",
    phaseEndsAt: null,
    votingUnlocked: false,
    skipVotes: {},
    voteRequests: {},
    dayVotes: {},
    nightActions: { byActor: {}, jokerSwap: null },
    elderResults: null,
    cardReveals: {},
    winner: null,
  };
  Object.keys(players).forEach((id) => {
    updates[`players/${id}/ready`] = false;
    updates[`players/${id}/alive`] = true;
    updates[`players/${id}/role`] = null;
  });

  selectedCardSlot = null;
  jokerSelection = [];
  lastHandledPhaseKey = null;
  el.modalOverlay.classList.add("hidden");

  if (latestRoom.hostId === playerId) {
    await update(roomRef(), updates);
  }
});

function renderRoom(room) {
  if (room.status === "lobby") {
    showScreen("lobby");
    renderLobby(room);
    return;
  }

  if (room.status === "revealing") {
    showScreen("reveal");
    renderCardReveal(room);
    ensureHostTimer(room);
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

function renderCardReveal(room) {
  const me = room.players?.[playerId];
  const role = me?.role || ROLES.CITIZEN;
  const meta = ROLE_META[role] || ROLE_META[ROLES.CITIZEN];
  const reveals = room.cardReveals || {};
  const totalPlayers = Object.keys(room.players || {}).length;
  const revealedCount = Object.values(reveals).filter(Boolean).length;

  const slots = el.cardsDeck.querySelectorAll(".role-card-slot");
  slots.forEach((slotEl) => {
    const idx = Number(slotEl.dataset.slot);
    const backImg = slotEl.querySelector(".role-card-back img");
    const frontImg = slotEl.querySelector(".reveal-role-img");
    const labelEl = slotEl.querySelector(".reveal-role-label");

    if (backImg) backImg.src = CARD_BACK_IMAGE;

    const isChosen = selectedCardSlot === idx;
    slotEl.classList.toggle("flipped", isChosen);
    slotEl.classList.toggle("dimmed", selectedCardSlot !== null && !isChosen);
    slotEl.disabled = selectedCardSlot !== null;

    if (isChosen) {
      if (frontImg) {
        frontImg.src = meta.image;
        frontImg.alt = `بطاقة ${meta.name}`;
      }
      if (labelEl) labelEl.textContent = `${meta.icon} ${meta.name}`;
    }
  });

  const iConfirmed = Boolean(reveals[playerId]);
  el.confirmRoleBtn.disabled = selectedCardSlot === null || iConfirmed;
  el.confirmRoleBtn.textContent = iConfirmed
    ? "تم تأكيد دورك ✅"
    : "فهمت دوري — ابدأ الجولة 🚀";

  el.revealStatus.textContent =
    selectedCardSlot === null
      ? "اضغط على إحدى البطاقات لقلبها وكشف دورك."
      : `جاهزية اللاعبين: ${revealedCount} / ${totalPlayers}`;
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
      btn.type = "button";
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
    const activePair = jokerSelection.length > 0 ? jokerSelection : currentSwap;
    el.nightInstruction.textContent = "🃏 اختر لاعبين اثنين لقلب أدوارهما لهذه الليلة فقط:";

    Object.values(players)
      .filter((p) => p.alive)
      .forEach((target) => {
        const selected = activePair.includes(target.id);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `target-btn ${selected ? "selected" : ""}`;
        btn.textContent = escapeHtml(target.name);
        btn.addEventListener("click", async () => {
          if (jokerSelection.includes(target.id)) {
            jokerSelection = jokerSelection.filter((id) => id !== target.id);
          } else {
            jokerSelection = [...jokerSelection.slice(-1), target.id];
          }
          if (jokerSelection.length === 2 && jokerSelection[0] !== jokerSelection[1]) {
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
    .filter((p) => {
      if (!p.alive) return false;
      if (role === ROLES.DOCTOR) return true;
      if (role === ROLES.MAFIA) return p.id !== playerId && p.role !== ROLES.MAFIA;
      return p.id !== playerId;
    })
    .forEach((target) => {
      const btn = document.createElement("button");
      btn.type = "button";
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

  el.playAgainBtn.classList.toggle("hidden", room.hostId !== playerId);
  el.modalOverlay.classList.remove("hidden");
}

el.modalCloseBtn.addEventListener("click", () => {
  el.modalOverlay.classList.add("hidden");
});

// مؤقت المضيف + انتقالات المراحل
function ensureHostTimer() {
  if (timerInterval) clearInterval(timerInterval);

  timerInterval = setInterval(async () => {
    if (!latestRoom || latestRoom.status === "finished") return;

    const remaining = Math.max(
      0,
      Math.ceil(((latestRoom.phaseEndsAt || Date.now()) - Date.now()) / 1000)
    );
    el.timer.textContent = formatTime(remaining);

    if (latestRoom.hostId !== playerId) return;

    const players = latestRoom.players || {};
    const ids = Object.keys(players);

    // انتقال من شاشة قلب البطاقات إلى اليوم 1
    if (latestRoom.status === "revealing") {
      const reveals = latestRoom.cardReveals || {};
      const allRevealed = ids.length >= 2 && ids.every((id) => Boolean(reveals[id]));
      const revealKey = `reveal-${latestRoom.round}-${latestRoom.phaseEndsAt}`;
      if (allRevealed || remaining <= 0) {
        if (lastHandledPhaseKey === revealKey) return;
        lastHandledPhaseKey = revealKey;
        await update(roomRef(), {
          status: "playing",
          phase: "day1",
          phaseEndsAt: Date.now() + TIMINGS.DAY_SECONDS * 1000,
        });
        await sendSystemMessage("☀️ بدأ اليوم الأول (التعارف). أمامكم 10 دقائق للنقاش، أو 5 أصوات لتخطي اليوم.");
      }
      return;
    }

    if (latestRoom.status !== "playing") return;

    const phaseKey = `${latestRoom.round}-${latestRoom.phase}-${latestRoom.phaseEndsAt}`;

    if (latestRoom.phase === "day1" || latestRoom.phase === "day") {
      const skipCheck = hasReachedThreshold(
        latestRoom.skipVotes || {},
        players,
        TIMINGS.SKIP_THRESHOLD
      );
      const voteReq =
        latestRoom.phase === "day"
          ? hasReachedThreshold(
              latestRoom.voteRequests || {},
              players,
              TIMINGS.VOTE_UNLOCK_THRESHOLD
            )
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
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}