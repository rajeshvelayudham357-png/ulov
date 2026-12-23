import { QueryTypes } from "sequelize";
import { sequelize } from "../config/database.js";

let tableReady = false;
const LIVE_TIMEOUT_MS = 2 * 60 * 1000;

const inferGameFromPayload = (payload) => {
  const type = String(payload?.type || "").toLowerCase();
  if (type === "select-game" && payload?.gameId) {
    return String(payload.gameId);
  }
  if (type.startsWith("tod-")) return "truth-or-dare";
  if (type.startsWith("wyr-")) return "would-you-rather";
  if (type.startsWith("quiz-")) return "quick-quiz";
  if (type.startsWith("ttt-")) return "tic-tac-toe";
  return "truth-or-dare";
};

const ensureTable = async () => {
  if (tableReady) {
    return;
  }

  await sequelize.query(
    `CREATE TABLE IF NOT EXISTS call_game_sessions (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      sessionKey VARCHAR(120) NOT NULL,
      callSessionId VARCHAR(64) NULL,
      userAId BIGINT NOT NULL,
      userBId BIGINT NOT NULL,
      currentGame VARCHAR(40) NOT NULL DEFAULT 'truth-or-dare',
      gamesPlayed VARCHAR(255) NOT NULL DEFAULT '',
      actionCount INT NOT NULL DEFAULT 1,
      lastActionType VARCHAR(40) NOT NULL DEFAULT 'select-game',
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      startedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      lastActivityAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      endedAt DATETIME NULL,
      UNIQUE KEY unique_call_game_session_key (sessionKey),
      INDEX idx_call_game_status (status, lastActivityAt),
      INDEX idx_call_game_users (userAId, userBId)
    )`
  );

  tableReady = true;
};

const getSessionKey = (userAId, userBId, callSessionId) => {
  if (callSessionId != null && String(callSessionId).trim() !== "") {
    return `call:${String(callSessionId).trim()}`;
  }
  const hourBucket = new Date().toISOString().slice(0, 13);
  return `pair:${userAId}:${userBId}:${hourBucket}`;
};

export const recordCallGameEvent = async ({
  fromUserId,
  toUserId,
  callSessionId,
  payload,
}) => {
  const a = Number(fromUserId);
  const b = Number(toUserId);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 0 || b <= 0) {
    return;
  }

  await ensureTable();

  const userAId = Math.min(a, b);
  const userBId = Math.max(a, b);
  const sessionKey = getSessionKey(userAId, userBId, callSessionId);
  const game = inferGameFromPayload(payload);
  const actionType = String(payload?.type || "action").slice(0, 40);

  const [existing] = await sequelize.query(
    `SELECT id, gamesPlayed
     FROM call_game_sessions
     WHERE sessionKey = :sessionKey
     LIMIT 1`,
    { replacements: { sessionKey }, type: QueryTypes.SELECT }
  );

  if (!existing) {
    await sequelize.query(
      `INSERT IGNORE INTO call_game_sessions
       (sessionKey, callSessionId, userAId, userBId, currentGame, gamesPlayed, actionCount, lastActionType, status, startedAt, lastActivityAt)
       VALUES (:sessionKey, :callSessionId, :userAId, :userBId, :game, :game, 1, :actionType, 'active', NOW(), NOW())`,
      {
        replacements: {
          sessionKey,
          callSessionId: callSessionId != null ? String(callSessionId) : null,
          userAId,
          userBId,
          game,
          actionType,
        },
      }
    );
    return;
  }

  const playedSet = new Set(
    String(existing.gamesPlayed || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  );
  playedSet.add(game);
  const gamesPlayed = Array.from(playedSet).join(",").slice(0, 255);

  await sequelize.query(
    `UPDATE call_game_sessions
     SET currentGame = :game,
         gamesPlayed = :gamesPlayed,
         actionCount = actionCount + 1,
         lastActionType = :actionType,
         status = 'active',
         lastActivityAt = NOW(),
         endedAt = NULL
     WHERE id = :id`,
    {
      replacements: {
        id: existing.id,
        game,
        gamesPlayed,
        actionType,
      },
    }
  );
};

export const markCallGameSessionEnded = async ({
  callerId,
  receiverId,
  callSessionId,
  userId,
} = {}) => {
  await ensureTable();

  if (callSessionId != null && String(callSessionId).trim() !== "") {
    await sequelize.query(
      `UPDATE call_game_sessions
       SET status = 'ended', endedAt = NOW()
       WHERE callSessionId = :callSessionId AND status = 'active'`,
      { replacements: { callSessionId: String(callSessionId).trim() } }
    );
    return;
  }

  if (callerId && receiverId) {
    const userAId = Math.min(Number(callerId), Number(receiverId));
    const userBId = Math.max(Number(callerId), Number(receiverId));
    await sequelize.query(
      `UPDATE call_game_sessions
       SET status = 'ended', endedAt = NOW()
       WHERE userAId = :userAId AND userBId = :userBId AND status = 'active'`,
      { replacements: { userAId, userBId } }
    );
    return;
  }

  if (userId) {
    const uid = Number(userId);
    await sequelize.query(
      `UPDATE call_game_sessions
       SET status = 'ended', endedAt = NOW()
       WHERE (userAId = :uid OR userBId = :uid) AND status = 'active'`,
      { replacements: { uid } }
    );
  }
};

export const getAdminCallGames = async ({
  status = "all",
  game = "",
  date = "",
  search = "",
  limit = 200,
} = {}) => {
  await ensureTable();

  const staleCutoff = new Date(Date.now() - LIVE_TIMEOUT_MS);
  await sequelize.query(
    `UPDATE call_game_sessions
     SET status = 'ended', endedAt = COALESCE(endedAt, lastActivityAt)
     WHERE status = 'active' AND lastActivityAt < :staleCutoff`,
    { replacements: { staleCutoff } }
  );

  const normalizedStatus = String(status || "all").trim().toLowerCase();
  const normalizedGame = String(game || "").trim().toLowerCase();
  const whereParts = ["1 = 1"];
  const replacements = {
    limit: Math.min(Math.max(Number(limit) || 200, 1), 500),
  };

  if (normalizedStatus === "active" || normalizedStatus === "ended") {
    whereParts.push("g.status = :status");
    replacements.status = normalizedStatus;
  }

  if (normalizedGame) {
    whereParts.push(
      "(g.currentGame = :game OR FIND_IN_SET(:game, g.gamesPlayed) > 0)"
    );
    replacements.game = normalizedGame;
  }

  if (date && /^\d{4}-\d{2}-\d{2}$/.test(String(date).trim())) {
    const start = new Date(`${String(date).trim()}T00:00:00.000+05:30`);
    const end = new Date(`${String(date).trim()}T23:59:59.999+05:30`);
    whereParts.push("g.startedAt BETWEEN :start AND :end");
    replacements.start = start;
    replacements.end = end;
  }

  const rows = await sequelize.query(
    `SELECT
      g.*,
      ua.name AS userAName,
      ua.nickname AS userANickname,
      ua.username AS userAUsername,
      ua.phone AS userAPhone,
      ua.publicUserId AS userAPublicId,
      ua.gender AS userAGender,
      ub.name AS userBName,
      ub.nickname AS userBNickname,
      ub.username AS userBUsername,
      ub.phone AS userBPhone,
      ub.publicUserId AS userBPublicId,
      ub.gender AS userBGender
    FROM call_game_sessions g
    LEFT JOIN users ua ON ua.id = g.userAId
    LEFT JOIN users ub ON ub.id = g.userBId
    WHERE ${whereParts.join(" AND ")}
    ORDER BY (g.status = 'active') DESC, g.lastActivityAt DESC
    LIMIT :limit`,
    { replacements, type: QueryTypes.SELECT }
  );

  const pickName = (nick, name, username, pubId, phone, id) =>
    nick ||
    (name && name !== "New User" ? name : null) ||
    username ||
    pubId ||
    phone ||
    `User ${id}`;

  let mapped = rows.map((row) => ({
    id: Number(row.id),
    callSessionId: row.callSessionId,
    currentGame: row.currentGame,
    gamesPlayed: String(row.gamesPlayed || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    actionCount: Number(row.actionCount) || 0,
    lastActionType: row.lastActionType,
    status: row.status,
    startedAt: row.startedAt,
    lastActivityAt: row.lastActivityAt,
    endedAt: row.endedAt,
    userA: {
      id: Number(row.userAId),
      name: pickName(
        row.userANickname,
        row.userAName,
        row.userAUsername,
        row.userAPublicId,
        row.userAPhone,
        row.userAId
      ),
      phone: row.userAPhone || "",
      publicUserId: row.userAPublicId || "",
      gender: row.userAGender || "",
    },
    userB: {
      id: Number(row.userBId),
      name: pickName(
        row.userBNickname,
        row.userBName,
        row.userBUsername,
        row.userBPublicId,
        row.userBPhone,
        row.userBId
      ),
      phone: row.userBPhone || "",
      publicUserId: row.userBPublicId || "",
      gender: row.userBGender || "",
    },
  }));

  const q = String(search || "").trim().toLowerCase();
  if (q) {
    mapped = mapped.filter((row) => {
      const hay = [
        row.callSessionId,
        row.currentGame,
        ...row.gamesPlayed,
        row.userA.name,
        row.userA.phone,
        row.userA.publicUserId,
        String(row.userA.id),
        row.userB.name,
        row.userB.phone,
        row.userB.publicUserId,
        String(row.userB.id),
      ]
        .filter(Boolean)
        .map((v) => String(v).toLowerCase());
      return hay.some((v) => v.includes(q));
    });
  }

  const liveNow = mapped.filter((r) => r.status === "active").length;
  const uniqueSet = new Set();
  const gameCounts = new Map();
  let totalActions = 0;

  for (const r of mapped) {
    uniqueSet.add(r.userA.id);
    uniqueSet.add(r.userB.id);
    totalActions += r.actionCount;
    for (const g of r.gamesPlayed) {
      gameCounts.set(g, (gameCounts.get(g) || 0) + 1);
    }
  }

  let mostPopularGame = "—";
  let topCount = 0;
  for (const [g, count] of gameCounts.entries()) {
    if (count > topCount) {
      topCount = count;
      mostPopularGame = g;
    }
  }

  return {
    summary: {
      liveNow,
      totalSessions: mapped.length,
      uniquePlayers: uniqueSet.size,
      totalActions,
      mostPopularGame,
    },
    rows: mapped,
  };
};
