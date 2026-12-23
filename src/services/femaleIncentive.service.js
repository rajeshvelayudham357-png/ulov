import { Op, QueryTypes } from "sequelize";

import { sequelize } from "../config/database.js";
import {
  ALLOWED_INCENTIVE_METRICS,
  DEFAULT_DIAMOND_SETTINGS,
  DEFAULT_FEMALE_INCENTIVES,
} from "../constants/femaleIncentives.js";
import {
  CallHistory,
  Earning,
  Wallet,
  WalletTransaction,
} from "../models/index.js";
import { getFemaleOnlineTimeStats } from "./femaleOnlineTime.service.js";

let incentiveTablesReady = false;

const getTodayKey = () => {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
};

const getDayBoundsUtc = (dateKey) => {
  const start = new Date(`${dateKey}T00:00:00.000+05:30`);
  const end = new Date(`${dateKey}T23:59:59.999+05:30`);
  return { start, end };
};

const slugifyId = (title) =>
  String(title || "incentive")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48) || "incentive";

const ensureIncentiveTables = async () => {
  if (incentiveTablesReady) {
    return;
  }

  await sequelize.query(
    `CREATE TABLE IF NOT EXISTS female_incentives (
      id VARCHAR(64) NOT NULL PRIMARY KEY,
      title VARCHAR(160) NOT NULL,
      description TEXT NULL,
      cadence VARCHAR(20) NOT NULL DEFAULT 'daily',
      metric VARCHAR(40) NOT NULL DEFAULT 'video_minutes',
      targetValue INT NOT NULL DEFAULT 60,
      rewardDiamonds INT NOT NULL DEFAULT 100,
      active TINYINT(1) NOT NULL DEFAULT 1,
      sortOrder INT NOT NULL DEFAULT 0,
      deletedAt DATETIME NULL,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`
  );

  await sequelize.query(
    `CREATE TABLE IF NOT EXISTS female_incentive_claims (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      userId BIGINT NOT NULL,
      incentiveId VARCHAR(64) NOT NULL,
      claimKey VARCHAR(32) NOT NULL,
      rewardDiamonds INT NOT NULL DEFAULT 0,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY unique_female_incentive_claim (userId, incentiveId, claimKey)
    )`
  );

  await sequelize.query(
    `CREATE TABLE IF NOT EXISTS female_diamond_wallets (
      userId BIGINT NOT NULL PRIMARY KEY,
      balance INT NOT NULL DEFAULT 0,
      totalEarned INT NOT NULL DEFAULT 0,
      totalConverted INT NOT NULL DEFAULT 0,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`
  );

  await sequelize.query(
    `CREATE TABLE IF NOT EXISTS female_diamond_transactions (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      userId BIGINT NOT NULL,
      type VARCHAR(32) NOT NULL,
      diamonds INT NOT NULL,
      walletCoins INT NOT NULL DEFAULT 0,
      inrAmount DECIMAL(12, 2) NOT NULL DEFAULT 0.00,
      referenceId VARCHAR(80) NULL,
      description VARCHAR(255) NULL,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_female_diamond_tx_user (userId, createdAt)
    )`
  );

  await sequelize.query(
    `CREATE TABLE IF NOT EXISTS female_diamond_settings (
      id INT NOT NULL PRIMARY KEY,
      coinsPerDiamond DECIMAL(10, 4) NOT NULL DEFAULT 0.2000,
      inrPerDiamond DECIMAL(10, 4) NOT NULL DEFAULT 0.1000,
      minConvertDiamonds INT NOT NULL DEFAULT 100,
      updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`
  );

  await sequelize.query(
    `INSERT IGNORE INTO female_diamond_settings (id, coinsPerDiamond, inrPerDiamond, minConvertDiamonds)
     VALUES (1, :coinsPerDiamond, :inrPerDiamond, :minConvertDiamonds)`,
    { replacements: DEFAULT_DIAMOND_SETTINGS }
  );

  for (const item of DEFAULT_FEMALE_INCENTIVES) {
    await sequelize.query(
      `INSERT IGNORE INTO female_incentives
       (id, title, description, cadence, metric, targetValue, rewardDiamonds, active, sortOrder)
       VALUES (:id, :title, :description, :cadence, :metric, :targetValue, :rewardDiamonds, 1, :sortOrder)`,
      { replacements: item }
    );
  }

  incentiveTablesReady = true;
};

const normalizeIncentive = (row) => ({
  id: row.id,
  title: row.title,
  description: row.description ?? "",
  cadence: row.cadence === "lifetime" ? "lifetime" : "daily",
  metric: row.metric || "video_minutes",
  targetValue: Math.max(1, Number(row.targetValue) || 1),
  rewardDiamonds: Math.max(0, Number(row.rewardDiamonds) || 0),
  active: Boolean(row.active),
  sortOrder: Number(row.sortOrder) || 0,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export const getDiamondSettings = async () => {
  await ensureIncentiveTables();

  const [row] = await sequelize.query(
    `SELECT coinsPerDiamond, inrPerDiamond, minConvertDiamonds, updatedAt
     FROM female_diamond_settings
     WHERE id = 1
     LIMIT 1`,
    { type: QueryTypes.SELECT }
  );

  return {
    coinsPerDiamond: Number(row?.coinsPerDiamond ?? DEFAULT_DIAMOND_SETTINGS.coinsPerDiamond),
    inrPerDiamond: Number(row?.inrPerDiamond ?? DEFAULT_DIAMOND_SETTINGS.inrPerDiamond),
    minConvertDiamonds: Math.max(
      1,
      Math.floor(Number(row?.minConvertDiamonds ?? DEFAULT_DIAMOND_SETTINGS.minConvertDiamonds))
    ),
    updatedAt: row?.updatedAt ?? null,
  };
};

export const updateDiamondSettings = async (patch = {}) => {
  await ensureIncentiveTables();
  const current = await getDiamondSettings();

  const coinsPerDiamond =
    patch.coinsPerDiamond !== undefined
      ? Number(patch.coinsPerDiamond)
      : current.coinsPerDiamond;
  const inrPerDiamond =
    patch.inrPerDiamond !== undefined
      ? Number(patch.inrPerDiamond)
      : current.inrPerDiamond;
  const minConvertDiamonds =
    patch.minConvertDiamonds !== undefined
      ? Math.floor(Number(patch.minConvertDiamonds))
      : current.minConvertDiamonds;

  if (!Number.isFinite(coinsPerDiamond) || coinsPerDiamond <= 0) {
    throw new Error("coinsPerDiamond must be greater than 0");
  }
  if (!Number.isFinite(inrPerDiamond) || inrPerDiamond < 0) {
    throw new Error("inrPerDiamond must be 0 or greater");
  }
  if (!Number.isFinite(minConvertDiamonds) || minConvertDiamonds < 1) {
    throw new Error("minConvertDiamonds must be at least 1");
  }

  await sequelize.query(
    `UPDATE female_diamond_settings
     SET coinsPerDiamond = :coinsPerDiamond,
         inrPerDiamond = :inrPerDiamond,
         minConvertDiamonds = :minConvertDiamonds
     WHERE id = 1`,
    { replacements: { coinsPerDiamond, inrPerDiamond, minConvertDiamonds } }
  );

  return getDiamondSettings();
};

export const getFemaleDiamondWallet = async (
  userId,
  { includeTransactions = false, limit = 25 } = {}
) => {
  await ensureIncentiveTables();

  await sequelize.query(
    `INSERT IGNORE INTO female_diamond_wallets (userId, balance, totalEarned, totalConverted)
     VALUES (:userId, 0, 0, 0)`,
    { replacements: { userId } }
  );

  const [walletRow] = await sequelize.query(
    `SELECT userId, balance, totalEarned, totalConverted, updatedAt
     FROM female_diamond_wallets
     WHERE userId = :userId
     LIMIT 1`,
    { replacements: { userId }, type: QueryTypes.SELECT }
  );

  const settings = await getDiamondSettings();
  const wallet = {
    userId: Number(userId),
    balance: Math.max(0, Number(walletRow?.balance ?? 0)),
    totalEarned: Math.max(0, Number(walletRow?.totalEarned ?? 0)),
    totalConverted: Math.max(0, Number(walletRow?.totalConverted ?? 0)),
    updatedAt: walletRow?.updatedAt ?? null,
  };

  if (!includeTransactions) {
    return { wallet, settings };
  }

  const transactions = await sequelize.query(
    `SELECT id, type, diamonds, walletCoins, inrAmount, referenceId, description, createdAt
     FROM female_diamond_transactions
     WHERE userId = :userId
     ORDER BY createdAt DESC
     LIMIT :limit`,
    {
      replacements: {
        userId,
        limit: Math.min(Math.max(Number(limit) || 25, 1), 100),
      },
      type: QueryTypes.SELECT,
    }
  );

  return {
    wallet,
    settings,
    transactions: transactions.map((tx) => ({
      id: Number(tx.id),
      type: tx.type,
      diamonds: Number(tx.diamonds) || 0,
      walletCoins: Number(tx.walletCoins) || 0,
      inrAmount: Number(tx.inrAmount) || 0,
      referenceId: tx.referenceId ?? null,
      description: tx.description ?? "",
      createdAt: tx.createdAt,
    })),
  };
};

export const listAdminIncentives = async ({ includeInactive = true } = {}) => {
  await ensureIncentiveTables();

  const whereClause = includeInactive
    ? "deletedAt IS NULL"
    : "deletedAt IS NULL AND active = 1";

  const rows = await sequelize.query(
    `SELECT * FROM female_incentives
     WHERE ${whereClause}
     ORDER BY cadence ASC, metric ASC, targetValue ASC, sortOrder ASC`,
    { type: QueryTypes.SELECT }
  );

  return rows.map(normalizeIncentive);
};

export const createAdminIncentive = async (input = {}) => {
  await ensureIncentiveTables();

  const title = String(input.title || "").trim();
  if (!title) {
    throw new Error("Incentive title is required");
  }

  const cadence = input.cadence === "lifetime" ? "lifetime" : "daily";
  const metric = ALLOWED_INCENTIVE_METRICS.includes(input.metric)
    ? input.metric
    : "video_minutes";
  const targetValue = Math.max(1, Math.floor(Number(input.targetValue) || 0));
  const rewardDiamonds = Math.max(
    1,
    Math.floor(Number(input.rewardDiamonds) || 0)
  );
  const description = String(input.description || "").trim();
  const active = input.active === false ? 0 : 1;
  const sortOrder = Number(input.sortOrder) || 0;
  const id = `${cadence}_${slugifyId(title)}_${Date.now().toString(36).slice(-4)}`;

  await sequelize.query(
    `INSERT INTO female_incentives
     (id, title, description, cadence, metric, targetValue, rewardDiamonds, active, sortOrder)
     VALUES (:id, :title, :description, :cadence, :metric, :targetValue, :rewardDiamonds, :active, :sortOrder)`,
    {
      replacements: {
        id,
        title,
        description,
        cadence,
        metric,
        targetValue,
        rewardDiamonds,
        active,
        sortOrder,
      },
    }
  );

  const [created] = await sequelize.query(
    `SELECT * FROM female_incentives WHERE id = :id LIMIT 1`,
    { replacements: { id }, type: QueryTypes.SELECT }
  );

  return normalizeIncentive(created);
};

export const updateAdminIncentive = async (id, patch = {}) => {
  await ensureIncentiveTables();

  const [existing] = await sequelize.query(
    `SELECT * FROM female_incentives WHERE id = :id AND deletedAt IS NULL LIMIT 1`,
    { replacements: { id }, type: QueryTypes.SELECT }
  );

  if (!existing) {
    throw new Error("Incentive not found");
  }

  const title =
    patch.title !== undefined ? String(patch.title).trim() : existing.title;
  if (!title) {
    throw new Error("Incentive title is required");
  }

  const description =
    patch.description !== undefined
      ? String(patch.description).trim()
      : existing.description ?? "";
  const cadence =
    patch.cadence === "lifetime" || patch.cadence === "daily"
      ? patch.cadence
      : existing.cadence;
  const metric =
    patch.metric && ALLOWED_INCENTIVE_METRICS.includes(patch.metric)
      ? patch.metric
      : existing.metric;
  const targetValue =
    patch.targetValue !== undefined
      ? Math.max(1, Math.floor(Number(patch.targetValue) || 1))
      : Number(existing.targetValue);
  const rewardDiamonds =
    patch.rewardDiamonds !== undefined
      ? Math.max(1, Math.floor(Number(patch.rewardDiamonds) || 1))
      : Number(existing.rewardDiamonds);
  const active =
    patch.active !== undefined ? (patch.active ? 1 : 0) : existing.active;
  const sortOrder =
    patch.sortOrder !== undefined
      ? Number(patch.sortOrder) || 0
      : Number(existing.sortOrder) || 0;

  await sequelize.query(
    `UPDATE female_incentives
     SET title = :title,
         description = :description,
         cadence = :cadence,
         metric = :metric,
         targetValue = :targetValue,
         rewardDiamonds = :rewardDiamonds,
         active = :active,
         sortOrder = :sortOrder
     WHERE id = :id`,
    {
      replacements: {
        id,
        title,
        description,
        cadence,
        metric,
        targetValue,
        rewardDiamonds,
        active,
        sortOrder,
      },
    }
  );

  const [updated] = await sequelize.query(
    `SELECT * FROM female_incentives WHERE id = :id LIMIT 1`,
    { replacements: { id }, type: QueryTypes.SELECT }
  );

  return normalizeIncentive(updated);
};

export const deleteAdminIncentive = async (id) => {
  await ensureIncentiveTables();

  const [existing] = await sequelize.query(
    `SELECT id FROM female_incentives WHERE id = :id AND deletedAt IS NULL LIMIT 1`,
    { replacements: { id }, type: QueryTypes.SELECT }
  );

  if (!existing) {
    throw new Error("Incentive not found");
  }

  await sequelize.query(
    `UPDATE female_incentives SET deletedAt = NOW(), active = 0 WHERE id = :id`,
    { replacements: { id } }
  );

  return { success: true, id };
};

const getMetricCurrentValue = (metric, cadence, stats) => {
  const isLifetime = cadence === "lifetime";
  switch (metric) {
    case "video_minutes":
      return isLifetime ? stats.totalVideoMinutes : stats.todayVideoMinutes;
    case "audio_minutes":
      return isLifetime ? stats.totalAudioMinutes : stats.todayAudioMinutes;
    case "total_minutes":
      return isLifetime
        ? stats.totalVideoMinutes + stats.totalAudioMinutes
        : stats.todayVideoMinutes + stats.todayAudioMinutes;
    case "online_minutes":
      return isLifetime ? stats.totalOnlineMinutes : stats.todayOnlineMinutes;
    case "total_calls":
      return isLifetime ? stats.lifetimeCalls : stats.todayCalls;
    case "video_calls":
      return isLifetime ? stats.lifetimeVideoCalls : stats.todayVideoCalls;
    case "gold_earned":
      return isLifetime ? stats.totalGold : stats.goldEarnedToday;
    default:
      return 0;
  }
};

const computeIncentiveStats = async (userId, dateKey) => {
  const { start, end } = getDayBoundsUtc(dateKey);

  const [todayCalls, lifetimeCalls, todayGoldRow, totalGoldRow, onlineStats] =
    await Promise.all([
      CallHistory.findAll({
        where: {
          receiverId: userId,
          status: { [Op.in]: ["completed", "ended"] },
          createdAt: { [Op.between]: [start, end] },
        },
        attributes: ["type", "duration"],
        raw: true,
      }),
      CallHistory.findAll({
        where: {
          receiverId: userId,
          status: { [Op.in]: ["completed", "ended"] },
        },
        attributes: ["type", "duration"],
        raw: true,
      }),
      Earning.sum("coins", {
        where: {
          userId,
          createdAt: { [Op.between]: [start, end] },
        },
      }),
      Earning.sum("coins", { where: { userId } }),
      getFemaleOnlineTimeStats(userId, dateKey).catch(() => ({
        todayOnlineMinutes: 0,
        totalOnlineMinutes: 0,
      })),
    ]);

  let todayVideoSec = 0;
  let todayAudioSec = 0;
  let todayVideoCalls = 0;
  for (const call of todayCalls) {
    const dur = Math.max(0, Number(call.duration) || 0);
    if (String(call.type).toLowerCase() === "video") {
      todayVideoSec += dur;
      todayVideoCalls += 1;
    } else {
      todayAudioSec += dur;
    }
  }

  let totalVideoSec = 0;
  let totalAudioSec = 0;
  let lifetimeVideoCalls = 0;
  for (const call of lifetimeCalls) {
    const dur = Math.max(0, Number(call.duration) || 0);
    if (String(call.type).toLowerCase() === "video") {
      totalVideoSec += dur;
      lifetimeVideoCalls += 1;
    } else {
      totalAudioSec += dur;
    }
  }

  return {
    todayVideoMinutes: Math.floor(todayVideoSec / 60),
    todayAudioMinutes: Math.floor(todayAudioSec / 60),
    totalVideoMinutes: Math.floor(totalVideoSec / 60),
    totalAudioMinutes: Math.floor(totalAudioSec / 60),
    todayCalls: todayCalls.length,
    lifetimeCalls: lifetimeCalls.length,
    todayVideoCalls,
    lifetimeVideoCalls,
    todayOnlineMinutes: Number(onlineStats?.todayOnlineMinutes) || 0,
    totalOnlineMinutes: Number(onlineStats?.totalOnlineMinutes) || 0,
    goldEarnedToday: Math.max(0, Number(todayGoldRow) || 0),
    totalGold: Math.max(0, Number(totalGoldRow) || 0),
  };
};

export const getFemaleIncentiveOverview = async (userId) => {
  await ensureIncentiveTables();
  const dateKey = getTodayKey();

  const [stats, incentiveRows, claimRows, diamondData] = await Promise.all([
    computeIncentiveStats(userId, dateKey),
    listAdminIncentives({ includeInactive: false }),
    sequelize.query(
      `SELECT incentiveId, claimKey
       FROM female_incentive_claims
       WHERE userId = :userId AND (claimKey = :dateKey OR claimKey = 'lifetime')`,
      { replacements: { userId, dateKey }, type: QueryTypes.SELECT }
    ),
    getFemaleDiamondWallet(userId),
  ]);

  const claimedSet = new Set(
    claimRows.map((row) => `${row.incentiveId}:${row.claimKey}`)
  );

  const incentives = incentiveRows.map((item) => {
    const claimKey = item.cadence === "lifetime" ? "lifetime" : dateKey;
    const currentValue = getMetricCurrentValue(item.metric, item.cadence, stats);
    const completed = currentValue >= item.targetValue;
    const claimed = claimedSet.has(`${item.id}:${claimKey}`);

    return {
      ...item,
      currentValue,
      remainingValue: Math.max(0, item.targetValue - currentValue),
      completed,
      claimed,
      claimable: completed && !claimed,
    };
  });

  return {
    activityDate: dateKey,
    stats,
    diamondWallet: diamondData.wallet,
    diamondSettings: diamondData.settings,
    incentives,
    dailyIncentives: incentives.filter((item) => item.cadence === "daily"),
    lifetimeIncentives: incentives.filter((item) => item.cadence === "lifetime"),
  };
};

export const claimFemaleIncentive = async (userId, incentiveId) => {
  await ensureIncentiveTables();

  const overview = await getFemaleIncentiveOverview(userId);
  const item = overview.incentives.find((i) => i.id === incentiveId);

  if (!item) {
    throw new Error("Incentive not found");
  }
  if (item.claimed) {
    throw new Error("Incentive already claimed");
  }
  if (!item.claimable) {
    throw new Error("Incentive target not completed yet");
  }

  const claimKey =
    item.cadence === "lifetime" ? "lifetime" : overview.activityDate;
  const transaction = await sequelize.transaction();

  try {
    await sequelize.query(
      `INSERT INTO female_incentive_claims
       (userId, incentiveId, claimKey, rewardDiamonds)
       VALUES (:userId, :incentiveId, :claimKey, :rewardDiamonds)`,
      {
        replacements: {
          userId,
          incentiveId: item.id,
          claimKey,
          rewardDiamonds: item.rewardDiamonds,
        },
        transaction,
      }
    );

    await sequelize.query(
      `INSERT INTO female_diamond_wallets (userId, balance, totalEarned, totalConverted)
       VALUES (:userId, :diamonds, :diamonds, 0)
       ON DUPLICATE KEY UPDATE
         balance = balance + VALUES(balance),
         totalEarned = totalEarned + VALUES(totalEarned)`,
      {
        replacements: { userId, diamonds: item.rewardDiamonds },
        transaction,
      }
    );

    await sequelize.query(
      `INSERT INTO female_diamond_transactions
       (userId, type, diamonds, walletCoins, inrAmount, referenceId, description)
       VALUES (:userId, 'claim', :diamonds, 0, 0, :referenceId, :description)`,
      {
        replacements: {
          userId,
          diamonds: item.rewardDiamonds,
          referenceId: `${item.id}:${claimKey}`,
          description: `Incentive reward: ${item.title}`,
        },
        transaction,
      }
    );

    const [walletRow] = await sequelize.query(
      `SELECT balance, totalEarned, totalConverted
       FROM female_diamond_wallets
       WHERE userId = :userId
       LIMIT 1`,
      { replacements: { userId }, type: QueryTypes.SELECT, transaction }
    );

    await transaction.commit();

    return {
      success: true,
      incentiveId: item.id,
      title: item.title,
      rewardDiamonds: item.rewardDiamonds,
      diamondBalance: Number(walletRow?.balance ?? item.rewardDiamonds),
      diamondTotalEarned: Number(walletRow?.totalEarned ?? item.rewardDiamonds),
      message: `+${item.rewardDiamonds} diamonds added to your Diamond Wallet`,
    };
  } catch (error) {
    await transaction.rollback();
    if (String(error?.message ?? "").includes("unique_female_incentive_claim")) {
      throw new Error("Incentive already claimed");
    }
    throw error;
  }
};

export const convertFemaleDiamonds = async (userId, rawDiamonds) => {
  await ensureIncentiveTables();

  const diamonds = Math.floor(Number(rawDiamonds) || 0);
  if (!Number.isFinite(diamonds) || diamonds <= 0) {
    throw new Error("Enter a valid diamond amount to convert");
  }

  const settings = await getDiamondSettings();
  if (diamonds < settings.minConvertDiamonds) {
    throw new Error(
      `Minimum ${settings.minConvertDiamonds} diamonds required to convert`
    );
  }

  const walletCoins = Math.round(diamonds * settings.coinsPerDiamond);
  const inrAmount = Number((diamonds * settings.inrPerDiamond).toFixed(2));
  if (walletCoins <= 0) {
    throw new Error("Conversion amount must be greater than 0");
  }

  const transaction = await sequelize.transaction();

  try {
    await sequelize.query(
      `INSERT IGNORE INTO female_diamond_wallets (userId, balance, totalEarned, totalConverted)
       VALUES (:userId, 0, 0, 0)`,
      { replacements: { userId }, transaction }
    );

    const [diamondWallet] = await sequelize.query(
      `SELECT balance FROM female_diamond_wallets WHERE userId = :userId FOR UPDATE`,
      { replacements: { userId }, type: QueryTypes.SELECT, transaction }
    );

    const currentBalance = Number(diamondWallet?.balance ?? 0);
    if (diamonds > currentBalance) {
      throw new Error("Insufficient diamond balance");
    }

    await sequelize.query(
      `UPDATE female_diamond_wallets
       SET balance = balance - :diamonds,
           totalConverted = totalConverted + :diamonds
       WHERE userId = :userId`,
      { replacements: { userId, diamonds }, transaction }
    );

    let wallet = await Wallet.findOne({ where: { userId }, transaction });
    if (!wallet) {
      wallet = await Wallet.create({ userId, balance: 0 }, { transaction });
    }
    wallet.balance = Number(wallet.balance ?? 0) + walletCoins;
    await wallet.save({ transaction });

    await WalletTransaction.create(
      {
        userId,
        type: "diamond_convert",
        amount: walletCoins,
        description: `Converted ${diamonds} diamonds to wallet`,
      },
      { transaction }
    );

    await Earning.create(
      {
        userId,
        callId: null,
        coins: walletCoins,
        amount: inrAmount,
        duration: 0,
        status: "paid",
      },
      { transaction }
    );

    await sequelize.query(
      `INSERT INTO female_diamond_transactions
       (userId, type, diamonds, walletCoins, inrAmount, referenceId, description)
       VALUES (:userId, 'convert', :negDiamonds, :walletCoins, :inrAmount, :referenceId, :description)`,
      {
        replacements: {
          userId,
          negDiamonds: -diamonds,
          walletCoins,
          inrAmount,
          referenceId: `convert:${Date.now()}`,
          description: `Converted ${diamonds} diamonds to ₹${inrAmount.toFixed(2)} (${walletCoins} coins)`,
        },
        transaction,
      }
    );

    await transaction.commit();

    return {
      success: true,
      diamondsConverted: diamonds,
      walletCoinsCredited: walletCoins,
      inrAmountCredited: inrAmount,
      diamondBalance: currentBalance - diamonds,
      walletBalance: Number(wallet.balance ?? 0),
      message: `Converted ${diamonds} diamonds to ₹${inrAmount.toFixed(2)} in your wallet`,
    };
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
};

export const listFemaleIncentiveClaims = async ({
  date,
  incentiveId,
  cadence = "all",
  metric = "",
  search = "",
  limit = 500,
} = {}) => {
  await ensureIncentiveTables();

  const normalizedCadence = String(cadence || "all").trim().toLowerCase();
  const normalizedMetric = String(metric || "").trim().toLowerCase();
  const claimDate = date ? String(date).trim() : "";
  const whereParts = ["1 = 1"];
  const replacements = {
    limit: Math.min(Math.max(Number(limit) || 500, 1), 1000),
  };

  if (normalizedCadence === "daily") {
    whereParts.push("c.claimKey <> 'lifetime'");
    if (claimDate) {
      whereParts.push("c.claimKey = :claimKey");
      replacements.claimKey = claimDate;
    }
  } else if (normalizedCadence === "lifetime") {
    whereParts.push("c.claimKey = 'lifetime'");
  } else if (claimDate) {
    whereParts.push("c.claimKey = :claimKey");
    replacements.claimKey = claimDate;
  }

  if (incentiveId) {
    whereParts.push("c.incentiveId = :incentiveId");
    replacements.incentiveId = String(incentiveId).trim();
  }

  if (normalizedMetric) {
    whereParts.push("i.metric = :metric");
    replacements.metric = normalizedMetric;
  }

  const [settings, incentives, rows] = await Promise.all([
    getDiamondSettings(),
    listAdminIncentives({ includeInactive: true }),
    sequelize.query(
      `SELECT
        c.id,
        c.userId,
        c.incentiveId,
        c.claimKey,
        c.rewardDiamonds,
        c.createdAt,
        u.name,
        u.nickname,
        u.username,
        u.phone,
        u.publicUserId,
        i.title AS incentiveTitle,
        i.cadence AS incentiveCadence,
        i.metric AS incentiveMetric,
        i.targetValue AS incentiveTarget
      FROM female_incentive_claims c
      JOIN users u ON u.id = c.userId
      LEFT JOIN female_incentives i ON i.id = c.incentiveId
      WHERE ${whereParts.join(" AND ")}
      ORDER BY c.createdAt DESC
      LIMIT :limit`,
      {
        replacements,
        type: QueryTypes.SELECT,
      }
    ),
  ]);

  const getDisplayName = (row) =>
    row.nickname ||
    (row.name && row.name !== "New User" ? row.name : null) ||
    row.username ||
    row.publicUserId ||
    row.phone ||
    `User ${row.userId}`;

  let mapped = rows.map((row) => {
    const rewardDiamonds = Math.max(0, Number(row.rewardDiamonds) || 0);
    const approxInr = Number(
      (rewardDiamonds * Number(settings.inrPerDiamond || 0)).toFixed(2)
    );
    return {
      id: Number(row.id),
      userId: Number(row.userId),
      displayName: getDisplayName(row),
      phone: row.phone || "",
      publicUserId: row.publicUserId || "",
      incentiveId: row.incentiveId,
      incentiveTitle: row.incentiveTitle || row.incentiveId,
      cadence:
        row.incentiveCadence ||
        (row.claimKey === "lifetime" ? "lifetime" : "daily"),
      metric: row.incentiveMetric || "",
      targetValue: Number(row.incentiveTarget) || 0,
      claimKey: row.claimKey,
      rewardDiamonds,
      approxInr,
      createdAt: row.createdAt,
    };
  });

  const query = String(search || "").trim().toLowerCase();
  if (query) {
    const compact = query.replace(/[^a-z0-9]/g, "");
    mapped = mapped.filter((row) => {
      const values = [
        row.displayName,
        row.phone,
        row.publicUserId,
        row.incentiveId,
        row.incentiveTitle,
        row.metric,
        String(row.userId),
      ]
        .filter(Boolean)
        .map((v) => String(v).toLowerCase());

      return values.some((val) => {
        const compactVal = val.replace(/[^a-z0-9]/g, "");
        return val.includes(query) || (compact && compactVal.includes(compact));
      });
    });
  }

  const uniqueUsers = new Set(mapped.map((row) => row.userId)).size;
  const totalRewardDiamonds = mapped.reduce(
    (sum, row) => sum + Number(row.rewardDiamonds || 0),
    0
  );
  const approxInrTotal = Number(
    (totalRewardDiamonds * Number(settings.inrPerDiamond || 0)).toFixed(2)
  );

  return {
    summary: {
      totalClaims: mapped.length,
      uniqueUsers,
      totalRewardDiamonds,
      approxInrTotal,
      inrPerDiamond: Number(settings.inrPerDiamond || 0),
      cadence: normalizedCadence,
      claimDate: normalizedCadence === "lifetime" ? "lifetime" : claimDate || "all",
      incentiveId: incentiveId || null,
      metric: normalizedMetric || null,
    },
    incentives: incentives.map((item) => ({
      id: item.id,
      title: item.title,
      cadence: item.cadence,
      metric: item.metric,
    })),
    rows: mapped,
  };
};
