// قواعد لعبة المافيا أونلاين (8 لاعبين)

export const ROLES = {
  MAFIA: "mafia",
  CITIZEN: "citizen",
  ELDER: "elder",
  DOCTOR: "doctor",
  JOKER: "joker",
};

export const ROLE_META = {
  [ROLES.MAFIA]: {
    name: "مافيا",
    icon: "🔪",
    team: "mafia",
    description: "اختر لاعباً لقتله في الليل وتعاون مع زملائك.",
  },
  [ROLES.DOCTOR]: {
    name: "طبيب",
    icon: "🩺",
    team: "citizens",
    description: "اختر لاعباً لحمايته من القتل في هذه الليلة.",
  },
  [ROLES.ELDER]: {
    name: "شيخ",
    icon: "🔮",
    team: "citizens",
    description: "اكشف دور لاعب واحد سراً في هذه الليلة.",
  },
  [ROLES.JOKER]: {
    name: "جوكر",
    icon: "🃏",
    team: "citizens",
    description: "اختر لاعبين لقلب أدوارهما لهذه الليلة فقط.",
  },
  [ROLES.CITIZEN]: {
    name: "مواطن",
    icon: "🧑",
    team: "citizens",
    description: "ليس لديك قدرة ليلية؛ ناقش واكشف المافيا في النهار.",
  },
};

export const TIMINGS = {
  DAY_SECONDS: 600,           // 10 دقائق
  NIGHT_SECONDS: 30,          // 30 ثانية
  SKIP_THRESHOLD: 5,          // 5 لاعبين لتخطي اليوم
  VOTE_UNLOCK_THRESHOLD: 5, // 5 لاعبين لتفعيل التصويت
};

/**
 * توزيع الأدوار عشوائياً لـ 8 لاعبين
 * (مع توزيع احتياطي مرن إذا اختبرت بعدد أقل)
 */
export function assignRoles(playerIds) {
  const count = playerIds.length;
  const pool = [];

  if (count >= 8) {
    pool.push(
      ROLES.MAFIA, ROLES.MAFIA,
      ROLES.DOCTOR, ROLES.ELDER, ROLES.JOKER,
      ROLES.CITIZEN, ROLES.CITIZEN, ROLES.CITIZEN
    );
  } else {
    const mafiaCount = Math.max(1, Math.floor(count / 4));
    for (let i = 0; i < mafiaCount; i++) pool.push(ROLES.MAFIA);
    if (pool.length < count) pool.push(ROLES.DOCTOR);
    if (pool.length < count) pool.push(ROLES.ELDER);
    if (pool.length < count) pool.push(ROLES.JOKER);
    while (pool.length < count) pool.push(ROLES.CITIZEN);
  }

  // Shuffle (Fisher-Yates)
  const shuffledIds = [...playerIds];
  for (let i = shuffledIds.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffledIds[i], shuffledIds[j]] = [shuffledIds[j], shuffledIds[i]];
  }

  const assignments = {};
  shuffledIds.forEach((id, idx) => {
    assignments[id] = pool[idx] || ROLES.CITIZEN;
  });

  return assignments;
}

/**
 * حساب الأدوار الفعّالة لليلة الحالية بعد تطبيق قلب الجوكر (لليلة واحدة فقط)
 */
export function getEffectiveNightRoles(players, nightActions = {}) {
  const effectiveRoles = {};
  Object.entries(players).forEach(([id, p]) => {
    effectiveRoles[id] = p.role;
  });

  const jokerSwap = nightActions.jokerSwap;
  if (
    jokerSwap &&
    Array.isArray(jokerSwap.pair) &&
    jokerSwap.pair.length === 2
  ) {
    const [a, b] = jokerSwap.pair;
    const playerA = players[a];
    const playerB = players[b];
    if (playerA?.alive && playerB?.alive && a !== b) {
      effectiveRoles[a] = playerB.role;
      effectiveRoles[b] = playerA.role;
    }
  }

  return effectiveRoles;
}

/**
 * اختيار هدف المافيا النهائي (أكثر تصويت، أو آخر اختيار عند التعادل)
 */
function resolveMafiaTarget(mafiaVotes = {}, players = {}) {
  const tally = {};
  let latestTarget = null;

  Object.entries(mafiaVotes).forEach(([voterId, targetId]) => {
    if (!players[voterId]?.alive || !players[targetId]?.alive) return;
    tally[targetId] = (tally[targetId] || 0) + 1;
    latestTarget = targetId;
  });

  let bestTarget = null;
  let bestCount = 0;
  Object.entries(tally).forEach(([targetId, count]) => {
    if (count > bestCount) {
      bestCount = count;
      bestTarget = targetId;
    }
  });

  return bestTarget || latestTarget;
}

/**
 * حل أحداث الليل في نهاية الـ 30 ثانية
 * - يُطبّق قلب الجوكر أولاً على الأدوار الفعّالة لليلة
 * - لا يتم كشف هوية الطبيب أبداً
 */
export function resolveNightActions(players, nightActions = {}) {
  const effectiveRoles = getEffectiveNightRoles(players, nightActions);

  const mafiaVotes = {};
  let doctorTarget = null;
  const elderInspections = {};

  Object.entries(players).forEach(([actorId, p]) => {
    if (!p.alive) return;
    const effRole = effectiveRoles[actorId];
    const rawAction = nightActions.byActor?.[actorId];
    if (!rawAction) return;

    if (effRole === ROLES.MAFIA) {
      mafiaVotes[actorId] = rawAction;
    } else if (effRole === ROLES.DOCTOR) {
      doctorTarget = rawAction;
    } else if (effRole === ROLES.ELDER) {
      elderInspections[actorId] = {
        targetId: rawAction,
        revealedRole: effectiveRoles[rawAction] || players[rawAction]?.role,
      };
    }
  });

  const killTarget = resolveMafiaTarget(mafiaVotes, players);
  let killedPlayerId = null;
  let protectedPlayerId = null;
  let announcement = "مرّ الليل بهدوء ولم يُصب أحد.";

  if (killTarget && doctorTarget === killTarget) {
    protectedPlayerId = killTarget;
    const name = players[killTarget]?.name || "لاعب";
    announcement = `🛡️ تم حماية اللاعب (${name}) هذه الليلة!`;
  } else if (killTarget && players[killTarget]?.alive) {
    killedPlayerId = killTarget;
    const name = players[killTarget]?.name || "لاعب";
    announcement = `🩸 تم قتل اللاعب (${name}) خلال الليل.`;
  }

  return {
    effectiveRoles,
    killedPlayerId,
    protectedPlayerId,
    elderInspections,
    announcement,
  };
}

/**
 * فرز أصوات النهار وإخراج صاحب أعلى الأصوات (بدون كشف هويته)
 */
export function resolveDayVotes(players, dayVotes = {}) {
  const tally = {};
  Object.entries(dayVotes).forEach(([voterId, targetId]) => {
    if (!players[voterId]?.alive || !players[targetId]?.alive) return;
    tally[targetId] = (tally[targetId] || 0) + 1;
  });

  let topTarget = null;
  let topCount = 0;
  let tie = false;

  Object.entries(tally).forEach(([targetId, count]) => {
    if (count > topCount) {
      topCount = count;
      topTarget = targetId;
      tie = false;
    } else if (count === topCount && count > 0) {
      tie = true;
    }
  });

  if (!topTarget || tie) {
    return {
      expelledPlayerId: null,
      announcement: "⚖️ تعادلت الأصوات أو لم يكتمل التصويت، ولم يخرج أحد اليوم.",
    };
  }

  const name = players[topTarget]?.name || "لاعب";
  return {
    expelledPlayerId: topTarget,
    announcement: `🚪 تم طرد اللاعب (${name}) بتصويت الأغلبية (هويته تبقى سرية).`,
  };
}

/**
 * فحص شروط الفوز:
 * - فوز المواطنين: طرد/موت جميع المافيا
 * - فوز المافيا: تساوي أو تفوق عدد المافيا مع باقي الأحياء
 */
export function checkWinCondition(players) {
  const alivePlayers = Object.values(players).filter((p) => p.alive);
  const aliveMafia = alivePlayers.filter((p) => p.role === ROLES.MAFIA).length;
  const aliveOthers = alivePlayers.length - aliveMafia;

  if (aliveMafia === 0) {
    return {
      winner: "citizens",
      title: "فوز المواطنين! 🎉",
      message: "تم القضاء على جميع أعضاء المافيا واستعادة المدينة.",
    };
  }

  if (aliveMafia >= aliveOthers) {
    return {
      winner: "mafia",
      title: "فوز المافيا! 🔪",
      message: "تعادل عدد المافيا مع المواطنين وسيطروا على اللعبة.",
    };
  }

  return null;
}

export function hasReachedThreshold(votesMap = {}, players = {}, threshold = 5) {
  const aliveCount = Object.values(players).filter((p) => p.alive).length;
  const effectiveThreshold = Math.min(threshold, Math.max(1, aliveCount));

  let validVotes = 0;
  Object.keys(votesMap).forEach((voterId) => {
    if (players[voterId]?.alive) validVotes += 1;
  });

  return { count: validVotes, threshold: effectiveThreshold, reached: validVotes >= effectiveThreshold };
}