import { QueryTypes } from "sequelize";
import { sequelize } from "../config/database.js";

const DEFAULT_REWARDS = {
  rank1: 500,
  rank2: 300,
  rank3: 100,
};

let tableReady = false;

const ensureTable = async () => {
  if (tableReady) return;

  await sequelize.query(
    `CREATE TABLE IF NOT EXISTS leaderboard_reward_settings (
      id TINYINT NOT NULL PRIMARY KEY,
      rank1 INT NOT NULL DEFAULT 500,
      rank2 INT NOT NULL DEFAULT 300,
      rank3 INT NOT NULL DEFAULT 100,
      updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`
  );

  await sequelize.query(
    `INSERT IGNORE INTO leaderboard_reward_settings (id, rank1, rank2, rank3)
     VALUES (1, :rank1, :rank2, :rank3)`,
    { replacements: DEFAULT_REWARDS }
  );

  tableReady = true;
};

export const getLeaderboardRewards = async () => {
  await ensureTable();

  const [row] = await sequelize.query(
    `SELECT rank1, rank2, rank3, updatedAt
     FROM leaderboard_reward_settings
     WHERE id = 1
     LIMIT 1`,
    { type: QueryTypes.SELECT }
  );

  return {
    rank1: Math.max(0, Math.floor(Number(row?.rank1 ?? DEFAULT_REWARDS.rank1))),
    rank2: Math.max(0, Math.floor(Number(row?.rank2 ?? DEFAULT_REWARDS.rank2))),
    rank3: Math.max(0, Math.floor(Number(row?.rank3 ?? DEFAULT_REWARDS.rank3))),
    updatedAt: row?.updatedAt ?? null,
  };
};

export const updateLeaderboardRewards = async (patch = {}) => {
  await ensureTable();
  const current = await getLeaderboardRewards();

  const parseReward = (val, fallback) => {
    if (val === undefined) return fallback;
    const n = Math.floor(Number(val));
    if (!Number.isFinite(n) || n < 0) {
      throw new Error("Reward amounts must be 0 or greater");
    }
    return n;
  };

  const next = {
    rank1: parseReward(patch.rank1, current.rank1),
    rank2: parseReward(patch.rank2, current.rank2),
    rank3: parseReward(patch.rank3, current.rank3),
  };

  await sequelize.query(
    `UPDATE leaderboard_reward_settings
     SET rank1 = :rank1,
         rank2 = :rank2,
         rank3 = :rank3,
         updatedAt = NOW()
     WHERE id = 1`,
    { replacements: next }
  );

  return getLeaderboardRewards();
};
