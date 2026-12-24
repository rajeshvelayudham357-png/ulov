import crypto from "crypto";
import { QueryTypes } from "sequelize";
import { sequelize } from "../config/database.js";
import { getGstSettings, splitInclusiveGst } from "./gstSettings.service.js";
import { getLeaderboardRewards } from "./leaderboardRewards.service.js";

const IST_OFFSET = "+05:30";
const DEFAULT_PASSWORD = process.env.FINANCIAL_SUMMARY_PASSWORD || "357753";

const roundMoney = (value) =>
  Math.round(((Number(value) || 0) + Number.EPSILON) * 100) / 100;

export const verifyFinancialSummaryPassword = (input) => {
  const provided = Buffer.from(String(input ?? "").trim(), "utf8");
  const expected = Buffer.from(String(DEFAULT_PASSWORD).trim(), "utf8");

  if (provided.length === 0 || provided.length !== expected.length) {
    return false;
  }

  return crypto.timingSafeEqual(provided, expected);
};

const parseDateBounds = (from, to) => {
  let start = null;
  let end = null;

  if (from && /^\d{4}-\d{2}-\d{2}$/.test(String(from))) {
    start = new Date(`${from}T00:00:00.000${IST_OFFSET}`);
  }

  if (to && /^\d{4}-\d{2}-\d{2}$/.test(String(to))) {
    end = new Date(`${to}T23:59:59.999${IST_OFFSET}`);
  }

  return { start, end };
};

const buildDateClause = (column, start, end, replacements, prefix) => {
  const parts = [];
  if (start) {
    replacements[`${prefix}Start`] = start;
    parts.push(`${column} >= :${prefix}Start`);
  }
  if (end) {
    replacements[`${prefix}End`] = end;
    parts.push(`${column} <= :${prefix}End`);
  }
  return parts.length > 0 ? ` AND ${parts.join(" AND ")}` : "";
};

export const getFinancialSummary = async ({ from = null, to = null } = {}) => {
  const { start, end } = parseDateBounds(from, to);

  const [gstSettings, diamondSettingRows] = await Promise.all([
    getGstSettings(),
    sequelize.query(
      "SELECT coinsPerDiamond, inrPerDiamond FROM female_diamond_settings WHERE id = 1 LIMIT 1",
      { type: QueryTypes.SELECT }
    ),
  ]);

  const gstPercent = Number(gstSettings?.gstPercent) || 0;
  const diamondRow = diamondSettingRows?.[0] || {};
  const inrPerDiamond = Number(diamondRow.inrPerDiamond) || 0.1;
  const coinsPerDiamond = Number(diamondRow.coinsPerDiamond) || 0.2;
  const inrPerCoin =
    coinsPerDiamond > 0 ? roundMoney(inrPerDiamond / coinsPerDiamond) : 0.5;

  const poRepl = {};
  const poDateSql = buildDateClause("createdAt", start, end, poRepl, "po");

  const wdRepl = {};
  const wdDateSql = buildDateClause("updatedAt", start, end, wdRepl, "wd");

  const icRepl = {};
  const icDateSql = buildDateClause("createdAt", start, end, icRepl, "ic");

  const dtRepl = {};
  const dtDateSql = buildDateClause("createdAt", start, end, dtRepl, "dt");

  const ftRepl = {};
  const ftDateSql = buildDateClause("createdAt", start, end, ftRepl, "ft");

  const fsRepl = {};
  const fsDateSql = buildDateClause("COALESCE(claimedAt, createdAt)", start, end, fsRepl, "fs");

  const [
    revenueRows,
    payoutRows,
    pendingPayoutRows,
    incentiveClaimRows,
    convertedRows,
    taskClaimRows,
    scratchClaimRows,
  ] = await Promise.all([
    sequelize.query(
      `SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
       FROM payment_orders
       WHERE status = 'PAID'${poDateSql}`,
      { replacements: poRepl, type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
       FROM withdraws
       WHERE status = 'approved'${wdDateSql}`,
      { replacements: wdRepl, type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
       FROM withdraws
       WHERE status = 'pending'${wdDateSql}`,
      { replacements: wdRepl, type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT COUNT(*) AS count, COALESCE(SUM(rewardDiamonds), 0) AS diamonds
       FROM female_incentive_claims
       WHERE 1=1${icDateSql}`,
      { replacements: icRepl, type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT COUNT(*) AS count, COALESCE(SUM(inrAmount), 0) AS inr, COALESCE(SUM(ABS(diamonds)), 0) AS diamonds
       FROM female_diamond_transactions
       WHERE type = 'convert'${dtDateSql}`,
      { replacements: dtRepl, type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT COUNT(*) AS count, COALESCE(SUM(rewardCoins), 0) AS coins
       FROM female_task_claims
       WHERE 1=1${ftDateSql}`,
      { replacements: ftRepl, type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT COUNT(*) AS count, COALESCE(SUM(coins), 0) AS coins
       FROM female_scratch_reward_claims
       WHERE 1=1${fsDateSql}`,
      { replacements: fsRepl, type: QueryTypes.SELECT }
    ),
  ]);

  const totalRevenue = roundMoney(revenueRows?.[0]?.total);
  const paidOrderCount = Number(revenueRows?.[0]?.count) || 0;

  const { gstAmount: totalGst, baseRevenue } = splitInclusiveGst(
    totalRevenue,
    gstPercent
  );

  const totalPayouts = roundMoney(payoutRows?.[0]?.total);
  const approvedPayoutCount = Number(payoutRows?.[0]?.count) || 0;
  const pendingPayouts = roundMoney(pendingPayoutRows?.[0]?.total);
  const pendingPayoutCount = Number(pendingPayoutRows?.[0]?.count) || 0;

  const incentiveDiamonds = Number(incentiveClaimRows?.[0]?.diamonds) || 0;
  const incentiveClaimCount = Number(incentiveClaimRows?.[0]?.count) || 0;
  const totalIncentives = roundMoney(incentiveDiamonds * inrPerDiamond);
  const convertedIncentiveInr = roundMoney(convertedRows?.[0]?.inr);
  const convertedIncentiveDiamonds = Number(convertedRows?.[0]?.diamonds) || 0;

  const taskClaimCount = Number(taskClaimRows?.[0]?.count) || 0;
  const taskClaimCoins = Number(taskClaimRows?.[0]?.coins) || 0;
  const taskClaimInr = roundMoney(taskClaimCoins * inrPerCoin);

  const scratchClaimCount = Number(scratchClaimRows?.[0]?.count) || 0;
  const scratchClaimCoins = Number(scratchClaimRows?.[0]?.coins) || 0;
  const scratchClaimInr = roundMoney(scratchClaimCoins * inrPerCoin);

  const totalClaimsCount = taskClaimCount + scratchClaimCount;
  const totalClaimsCoins = taskClaimCoins + scratchClaimCoins;
  const totalClaims = roundMoney(taskClaimInr + scratchClaimInr);

  const totalDeductions = roundMoney(
    totalGst + totalPayouts + totalIncentives + totalClaims
  );
  const finalRevenue = roundMoney(totalRevenue - totalDeductions);
  const profitMarginPercent =
    totalRevenue > 0
      ? roundMoney((finalRevenue / totalRevenue) * 100)
      : 0;

  return {
    range: {
      from: from || null,
      to: to || null,
      timezone: "Asia/Kolkata",
    },
    rates: {
      gstPercent,
      inrPerDiamond,
      coinsPerDiamond,
      inrPerCoin,
    },
    totalRevenue,
    totalGst,
    baseRevenue,
    totalPayouts,
    pendingPayouts,
    totalIncentives,
    totalClaims,
    totalDeductions,
    finalRevenue,
    profitMarginPercent,
    breakdown: {
      paidOrderCount,
      approvedPayoutCount,
      pendingPayoutCount,
      incentiveClaimCount,
      incentiveDiamonds,
      convertedIncentiveInr,
      convertedIncentiveDiamonds,
      taskClaimCount,
      taskClaimCoins,
      taskClaimInr,
      scratchClaimCount,
      scratchClaimCoins,
      scratchClaimInr,
      totalClaimsCount,
      totalClaimsCoins,
    },
    generatedAt: new Date().toISOString(),
  };
};

const MONTH_NAMES = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

const formatMonthLabel = (ym) => {
  const [y, m] = String(ym).split("-");
  const idx = Number(m) - 1;
  return `${MONTH_NAMES[idx] || m} ${y}`;
};

/**
 * Counts how many Friday leaderboard cycle endings fall inside a YYYY-MM calendar month.
 * Weekly cycles run Friday 11:30 PM IST -> next Friday 11:30 PM IST.
 */
const countFridaysInMonth = (ym) => {
  const [y, m] = String(ym).split("-").map(Number);
  if (!y || !m) return 0;
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let fridays = 0;
  for (let d = 1; d <= daysInMonth; d++) {
    if (new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 5) fridays++;
  }
  return fridays;
};

export const getMonthlyFinancialCharts = async () => {
  const [gstSettings, diamondSettingRows, rewardSettings] = await Promise.all([
    getGstSettings(),
    sequelize.query(
      "SELECT coinsPerDiamond, inrPerDiamond FROM female_diamond_settings WHERE id = 1 LIMIT 1",
      { type: QueryTypes.SELECT }
    ),
    getLeaderboardRewards(),
  ]);

  const gstPercent = Number(gstSettings?.gstPercent) || 0;
  const diamondRow = diamondSettingRows?.[0] || {};
  const inrPerDiamond = Number(diamondRow.inrPerDiamond) || 0.1;
  const coinsPerDiamond = Number(diamondRow.coinsPerDiamond) || 0.2;
  const inrPerCoin =
    coinsPerDiamond > 0 ? roundMoney(inrPerDiamond / coinsPerDiamond) : 0.5;
  const weeklyRewardPool = roundMoney(
    (Number(rewardSettings?.rank1) || 0) +
      (Number(rewardSettings?.rank2) || 0) +
      (Number(rewardSettings?.rank3) || 0)
  );

  const [revRows, payRows, incRows, taskRows, scratchRows] = await Promise.all([
    sequelize.query(
      `SELECT DATE_FORMAT(DATE_ADD(createdAt, INTERVAL 330 MINUTE), '%Y-%m') AS month,
              COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
       FROM payment_orders WHERE status = 'PAID'
       GROUP BY month ORDER BY month ASC`,
      { type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT DATE_FORMAT(DATE_ADD(updatedAt, INTERVAL 330 MINUTE), '%Y-%m') AS month,
              COUNT(*) AS count, COALESCE(SUM(amount), 0) AS total
       FROM withdraws WHERE status = 'approved'
       GROUP BY month ORDER BY month ASC`,
      { type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT DATE_FORMAT(DATE_ADD(createdAt, INTERVAL 330 MINUTE), '%Y-%m') AS month,
              COUNT(*) AS count, COALESCE(SUM(rewardDiamonds), 0) AS diamonds
       FROM female_incentive_claims
       GROUP BY month ORDER BY month ASC`,
      { type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT DATE_FORMAT(DATE_ADD(createdAt, INTERVAL 330 MINUTE), '%Y-%m') AS month,
              COUNT(*) AS count, COALESCE(SUM(rewardCoins), 0) AS coins
       FROM female_task_claims
       GROUP BY month ORDER BY month ASC`,
      { type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT DATE_FORMAT(DATE_ADD(COALESCE(claimedAt, createdAt), INTERVAL 330 MINUTE), '%Y-%m') AS month,
              COUNT(*) AS count, COALESCE(SUM(coins), 0) AS coins
       FROM female_scratch_reward_claims
       GROUP BY month ORDER BY month ASC`,
      { type: QueryTypes.SELECT }
    ),
  ]);

  const monthSet = new Set();
  for (const list of [revRows, payRows, incRows, taskRows, scratchRows]) {
    for (const r of list) {
      if (r?.month) monthSet.add(String(r.month));
    }
  }
  const monthsSorted = Array.from(monthSet).sort();

  const byMonth = (rows) => {
    const map = new Map();
    for (const r of rows) {
      if (r?.month) map.set(String(r.month), r);
    }
    return map;
  };

  const revMap = byMonth(revRows);
  const payMap = byMonth(payRows);
  const incMap = byMonth(incRows);
  const taskMap = byMonth(taskRows);
  const scratchMap = byMonth(scratchRows);

  let cumRevenue = 0;
  let cumNet = 0;
  const totals = {
    revenue: 0,
    gst: 0,
    payouts: 0,
    incentives: 0,
    claims: 0,
    weeklyRewards: 0,
    deductions: 0,
    finalRevenue: 0,
    weeks: 0,
  };

  const months = monthsSorted.map((month) => {
    const revenue = roundMoney(revMap.get(month)?.total);
    const paidOrders = Number(revMap.get(month)?.count) || 0;
    const { gstAmount: gst } = splitInclusiveGst(revenue, gstPercent);

    const payouts = roundMoney(payMap.get(month)?.total);
    const approvedPayouts = Number(payMap.get(month)?.count) || 0;

    const incentiveDiamonds = Number(incMap.get(month)?.diamonds) || 0;
    const incentiveCount = Number(incMap.get(month)?.count) || 0;
    const incentives = roundMoney(incentiveDiamonds * inrPerDiamond);

    const taskCoins = Number(taskMap.get(month)?.coins) || 0;
    const taskCount = Number(taskMap.get(month)?.count) || 0;
    const scratchCoins = Number(scratchMap.get(month)?.coins) || 0;
    const scratchCount = Number(scratchMap.get(month)?.count) || 0;
    const claims = roundMoney((taskCoins + scratchCoins) * inrPerCoin);

    const weeks = countFridaysInMonth(month);
    const weeklyRewards = roundMoney(weeks * weeklyRewardPool);

    const deductions = roundMoney(gst + payouts + incentives + claims + weeklyRewards);
    const finalRevenue = roundMoney(revenue - deductions);
    const marginPercent =
      revenue > 0 ? roundMoney((finalRevenue / revenue) * 100) : 0;

    cumRevenue = roundMoney(cumRevenue + revenue);
    cumNet = roundMoney(cumNet + finalRevenue);

    totals.revenue = roundMoney(totals.revenue + revenue);
    totals.gst = roundMoney(totals.gst + gst);
    totals.payouts = roundMoney(totals.payouts + payouts);
    totals.incentives = roundMoney(totals.incentives + incentives);
    totals.claims = roundMoney(totals.claims + claims);
    totals.weeklyRewards = roundMoney(totals.weeklyRewards + weeklyRewards);
    totals.deductions = roundMoney(totals.deductions + deductions);
    totals.finalRevenue = roundMoney(totals.finalRevenue + finalRevenue);
    totals.weeks += weeks;

    return {
      month,
      label: formatMonthLabel(month),
      revenue,
      paidOrders,
      gst,
      payouts,
      approvedPayouts,
      incentives,
      incentiveDiamonds,
      incentiveCount,
      claims,
      taskCoins,
      taskCount,
      scratchCoins,
      scratchCount,
      weeks,
      weeklyRewards,
      deductions,
      finalRevenue,
      marginPercent,
      cumulativeRevenue: cumRevenue,
      cumulativeNet: cumNet,
    };
  });

  return {
    rates: {
      gstPercent,
      inrPerDiamond,
      coinsPerDiamond,
      inrPerCoin,
      weeklyRewardPool,
      weeklyBreakdown: {
        rank1: Number(rewardSettings?.rank1) || 0,
        rank2: Number(rewardSettings?.rank2) || 0,
        rank3: Number(rewardSettings?.rank3) || 0,
      },
    },
    totals,
    months,
    generatedAt: new Date().toISOString(),
  };
};

export const getFinancialLossDiagnostics = async () => {
  const [gstSettings, diamondSettingRows, rewardSettings] = await Promise.all([
    getGstSettings(),
    sequelize.query(
      "SELECT coinsPerDiamond, inrPerDiamond FROM female_diamond_settings WHERE id = 1 LIMIT 1",
      { type: QueryTypes.SELECT }
    ),
    getLeaderboardRewards(),
  ]);

  const gstPercent = Number(gstSettings?.gstPercent) || 0;
  const diamondRow = diamondSettingRows?.[0] || {};
  const inrPerDiamond = Number(diamondRow.inrPerDiamond) || 0.1;
  const coinsPerDiamond = Number(diamondRow.coinsPerDiamond) || 0.2;
  const inrPerCoin =
    coinsPerDiamond > 0 ? roundMoney(inrPerDiamond / coinsPerDiamond) : 0.5;
  const weeklyRewardPool = roundMoney(
    (Number(rewardSettings?.rank1) || 0) +
      (Number(rewardSettings?.rank2) || 0) +
      (Number(rewardSettings?.rank3) || 0)
  );

  const [
    packageRows,
    totalsRow,
    payoutTotalRow,
    callCoinsRow,
    creatorRows,
  ] = await Promise.all([
    sequelize.query(
      `SELECT packageId, coins, amount,
              COUNT(*) AS orders,
              COALESCE(SUM(amount), 0) AS totalRevenue,
              COALESCE(SUM(coins), 0) AS totalCoins
       FROM payment_orders
       WHERE status = 'PAID' AND coins > 0
       GROUP BY packageId, coins, amount
       ORDER BY totalRevenue DESC
       LIMIT 30`,
      { type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT COALESCE(SUM(amount), 0) AS totalRevenue,
              COALESCE(SUM(coins), 0) AS totalCoins
       FROM payment_orders
       WHERE status = 'PAID'`,
      { type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT COALESCE(SUM(amount), 0) AS totalPayouts
       FROM withdraws
       WHERE status = 'approved'`,
      { type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT COALESCE(SUM(coinsSpent), 0) AS totalCoinsSpent
       FROM call_histories
       WHERE coinsSpent > 0`,
      { type: QueryTypes.SELECT }
    ),
    sequelize.query(
      `SELECT
          u.id AS userId,
          COALESCE(NULLIF(u.nickname, ''), NULLIF(u.name, 'New User'), u.username, CONCAT('Creator #', u.id)) AS name,
          u.username,
          COALESCE(w.payoutInr, 0) AS payoutInr,
          COALESCE(w.payoutCount, 0) AS payoutCount,
          COALESCE(tc.taskCoins, 0) AS taskCoins,
          COALESCE(tc.taskCount, 0) AS taskCount,
          COALESCE(sc.scratchCoins, 0) AS scratchCoins,
          COALESCE(sc.scratchCount, 0) AS scratchCount,
          COALESCE(ic.incentiveDiamonds, 0) AS incentiveDiamonds,
          COALESCE(ic.incentiveCount, 0) AS incentiveCount,
          COALESCE(ch.callCoinsGenerated, 0) AS callCoinsGenerated,
          COALESCE(ch.callMinutes, 0) AS callMinutes
       FROM users u
       LEFT JOIN (
          SELECT userId, SUM(amount) AS payoutInr, COUNT(*) AS payoutCount
          FROM withdraws WHERE status = 'approved' GROUP BY userId
       ) w ON w.userId = u.id
       LEFT JOIN (
          SELECT userId, SUM(rewardCoins) AS taskCoins, COUNT(*) AS taskCount
          FROM female_task_claims GROUP BY userId
       ) tc ON tc.userId = u.id
       LEFT JOIN (
          SELECT userId, SUM(coins) AS scratchCoins, COUNT(*) AS scratchCount
          FROM female_scratch_reward_claims GROUP BY userId
       ) sc ON sc.userId = u.id
       LEFT JOIN (
          SELECT userId, SUM(rewardDiamonds) AS incentiveDiamonds, COUNT(*) AS incentiveCount
          FROM female_incentive_claims GROUP BY userId
       ) ic ON ic.userId = u.id
       LEFT JOIN (
          SELECT receiverId AS userId, SUM(coinsSpent) AS callCoinsGenerated, ROUND(SUM(duration) / 60, 1) AS callMinutes
          FROM call_histories WHERE coinsSpent > 0 GROUP BY receiverId
       ) ch ON ch.userId = u.id
       WHERE LOWER(u.gender) = 'female'
         AND (COALESCE(w.payoutInr, 0) > 0 OR COALESCE(tc.taskCoins, 0) > 0 OR COALESCE(sc.scratchCoins, 0) > 0 OR COALESCE(ic.incentiveDiamonds, 0) > 0 OR COALESCE(ch.callCoinsGenerated, 0) > 0)
       ORDER BY (COALESCE(w.payoutInr, 0) + (COALESCE(tc.taskCoins, 0) + COALESCE(sc.scratchCoins, 0)) * :inrPerCoin + COALESCE(ic.incentiveDiamonds, 0) * :inrPerDiamond) DESC
       LIMIT 60`,
      {
        replacements: { inrPerCoin, inrPerDiamond },
        type: QueryTypes.SELECT,
      }
    ),
  ]);

  const totalRevenue = roundMoney(totalsRow?.[0]?.totalRevenue);
  const totalSoldCoins = Number(totalsRow?.[0]?.totalCoins) || 0;
  const { gstAmount: totalGst, baseRevenue } = splitInclusiveGst(totalRevenue, gstPercent);
  const totalPayouts = roundMoney(payoutTotalRow?.[0]?.totalPayouts);
  const totalCoinsSpent = Number(callCoinsRow?.[0]?.totalCoinsSpent) || 0;

  // Unit economics benchmarks
  const avgGrossPerCoin = totalSoldCoins > 0 ? totalRevenue / totalSoldCoins : 0;
  const avgExGstPerCoin = totalSoldCoins > 0 ? baseRevenue / totalSoldCoins : 0;
  const avgPayoutPerSpentCoin = totalCoinsSpent > 0 ? totalPayouts / totalCoinsSpent : 0;
  const avgPayoutPerSoldCoin = totalSoldCoins > 0 ? totalPayouts / totalSoldCoins : 0;

  // Use payout per REAL SOLD coin as the true cash break-even benchmark
  // (call_histories.coinsSpent includes free/bonus coins, which artificially dilutes cost/coin).
  const breakEvenPerCoin = avgPayoutPerSoldCoin;

  // Evaluate each recharge pack
  const packages = packageRows.map((p) => {
    const coins = Number(p.coins) || 0;
    const price = roundMoney(p.amount);
    const orders = Number(p.orders) || 0;
    const rev = roundMoney(p.totalRevenue);
    const soldCoins = Number(p.totalCoins) || 0;
    const grossPerCoin = coins > 0 ? price / coins : 0;
    const exGstPrice = splitInclusiveGst(price, gstPercent).baseRevenue;
    const exGstPerCoin = coins > 0 ? exGstPrice / coins : 0;
    const estCost = soldCoins * breakEvenPerCoin;
    const estNet = roundMoney(splitInclusiveGst(rev, gstPercent).baseRevenue - estCost);
    const marginPerCoin = exGstPerCoin - breakEvenPerCoin;
    const status =
      exGstPerCoin < breakEvenPerCoin
        ? "LOSS"
        : exGstPerCoin < breakEvenPerCoin * 1.18
          ? "TIGHT"
          : "HEALTHY";

    return {
      packageId: p.packageId,
      label: `${coins} coins @ ₹${price}`,
      coins,
      price,
      orders,
      totalRevenue: rev,
      totalCoins: soldCoins,
      coinsPer100Inr: price > 0 ? Math.round((coins / price) * 100) : 0,
      grossPerCoin: Number(grossPerCoin.toFixed(4)),
      exGstPerCoin: Number(exGstPerCoin.toFixed(4)),
      marginPerCoin: Number(marginPerCoin.toFixed(4)),
      estimatedPayoutCost: roundMoney(estCost),
      estimatedNet: estNet,
      status,
    };
  });

  // Sort packs from most underpriced (lowest ex-GST ₹/coin) first for clear visibility
  const cheapestCoinPacks = [...packages].sort((a, b) => a.exGstPerCoin - b.exGstPerCoin);

  // Evaluate creator affordability
  const creators = creatorRows.map((c) => {
    const payoutInr = roundMoney(c.payoutInr);
    const taskCoins = Number(c.taskCoins) || 0;
    const scratchCoins = Number(c.scratchCoins) || 0;
    const incentiveDiamonds = Number(c.incentiveDiamonds) || 0;
    const bonusClaimsInr = roundMoney((taskCoins + scratchCoins) * inrPerCoin);
    const incentiveInr = roundMoney(incentiveDiamonds * inrPerDiamond);
    const callCoinsGenerated = Number(c.callCoinsGenerated) || 0;
    const callMinutes = Number(c.callMinutes) || 0;
    const estRevenueGenerated = roundMoney(callCoinsGenerated * avgExGstPerCoin);
    const totalOutflow = roundMoney(payoutInr + bonusClaimsInr + incentiveInr);
    const netContribution = roundMoney(estRevenueGenerated - totalOutflow);
    const bonusRatioPercent =
      totalOutflow > 0
        ? roundMoney(((bonusClaimsInr + incentiveInr) / totalOutflow) * 100)
        : 0;

    const status =
      netContribution < 0
        ? "LOSS"
        : bonusRatioPercent >= 35
          ? "HIGH_BONUS"
          : "HEALTHY";

    return {
      userId: Number(c.userId),
      name: c.name || `Creator #${c.userId}`,
      username: c.username || "",
      callMinutes,
      callCoinsGenerated,
      estRevenueGenerated,
      payoutInr,
      payoutCount: Number(c.payoutCount) || 0,
      bonusClaimsInr,
      taskCoins,
      scratchCoins,
      incentiveInr,
      incentiveDiamonds,
      totalOutflow,
      netContribution,
      bonusRatioPercent,
      status,
    };
  });

  const lossCreators = [...creators].sort((a, b) => a.netContribution - b.netContribution);

  // High-level loss drivers
  const totalTaskScratchInr = roundMoney(
    creators.reduce((sum, c) => sum + c.bonusClaimsInr, 0)
  );
  const totalIncentiveInr = roundMoney(
    creators.reduce((sum, c) => sum + c.incentiveInr, 0)
  );

  const drivers = [
    {
      side: "Creator Call Payouts",
      amount: totalPayouts,
      pctOfRevenue: totalRevenue > 0 ? roundMoney((totalPayouts / totalRevenue) * 100) : 0,
      severity:
        totalRevenue > 0 && totalPayouts / totalRevenue > 0.55
          ? "CRITICAL"
          : totalRevenue > 0 && totalPayouts / totalRevenue > 0.4
            ? "WARNING"
            : "HEALTHY",
      insight: `Approved withdraws take ${totalRevenue > 0 ? ((totalPayouts / totalRevenue) * 100).toFixed(1) : 0}% of gross revenue (₹${avgPayoutPerSoldCoin.toFixed(3)} per paid coin sold).`,
    },
    {
      side: "Task & Scratch Claims",
      amount: totalTaskScratchInr,
      pctOfRevenue: totalRevenue > 0 ? roundMoney((totalTaskScratchInr / totalRevenue) * 100) : 0,
      severity:
        totalRevenue > 0 && totalTaskScratchInr / totalRevenue > 0.15
          ? "CRITICAL"
          : totalRevenue > 0 && totalTaskScratchInr / totalRevenue > 0.08
            ? "WARNING"
            : "HEALTHY",
      insight: `Creator task + scratch reward claims cost ~₹${totalTaskScratchInr.toLocaleString("en-IN")} (${totalRevenue > 0 ? ((totalTaskScratchInr / totalRevenue) * 100).toFixed(1) : 0}% of gross revenue).`,
    },
    {
      side: "GST Deduction",
      amount: totalGst,
      pctOfRevenue: totalRevenue > 0 ? roundMoney((totalGst / totalRevenue) * 100) : 0,
      severity: "INFO",
      insight: `Inclusive ${gstPercent}% GST removes ₹${totalGst.toLocaleString("en-IN")} before operating costs.`,
    },
    {
      side: "Diamond Incentives",
      amount: totalIncentiveInr,
      pctOfRevenue: totalRevenue > 0 ? roundMoney((totalIncentiveInr / totalRevenue) * 100) : 0,
      severity:
        totalRevenue > 0 && totalIncentiveInr / totalRevenue > 0.1
          ? "WARNING"
          : "HEALTHY",
      insight: `Female diamond incentives cost ₹${totalIncentiveInr.toLocaleString("en-IN")} (@ ₹${inrPerDiamond}/diamond).`,
    },
    {
      side: "Weekly Leaderboard Pool",
      amount: weeklyRewardPool,
      pctOfRevenue: 0,
      severity: "INFO",
      insight: `Current fixed weekly prize pool is ₹${weeklyRewardPool.toLocaleString("en-IN")}/week (Friday 11:30 PM cycle).`,
    },
  ];

  const underpricedPackCount = packages.filter((p) => p.status === "LOSS").length;
  const unprofitableCreatorCount = creators.filter((c) => c.status === "LOSS").length;

  return {
    benchmarks: {
      gstPercent,
      inrPerCoin,
      inrPerDiamond,
      totalRevenue,
      baseRevenue,
      totalSoldCoins,
      totalCoinsSpent,
      avgGrossPerCoin: Number(avgGrossPerCoin.toFixed(4)),
      avgExGstPerCoin: Number(avgExGstPerCoin.toFixed(4)),
      avgPayoutPerSpentCoin: Number(avgPayoutPerSpentCoin.toFixed(4)),
      avgPayoutPerSoldCoin: Number(avgPayoutPerSoldCoin.toFixed(4)),
      underpricedPackCount,
      unprofitableCreatorCount,
    },
    drivers,
    packages: cheapestCoinPacks,
    creators: lossCreators,
    generatedAt: new Date().toISOString(),
  };
};
