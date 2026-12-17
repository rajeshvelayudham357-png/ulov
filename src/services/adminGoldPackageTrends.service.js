import { QueryTypes } from "sequelize";

import { sequelize } from "../config/database.js";
import {
  BONUS_PACKAGE_DEFAULTS,
  LOW_BALANCE_OFFER_PACKAGE_ID,
  buildBonusPackagesFromSettings,
  buildLowBalanceOfferPackage,
  getGoldPackageById,
} from "../constants/goldPackages.js";
import { getAppSettings } from "./appSettings.service.js";
import { SUCCESSFUL_PAYMENT_STATUSES } from "./adminGrowthMetrics.service.js";
import {
  addIstDays,
  istDateKeyToUtcRange,
  toIstDateKey,
} from "./adminRevenueTime.service.js";
import {
  buildRegularPackagesFromSettings,
  getRegularGoldPackagesForAdmin,
  readRegularPackSettingsRow,
} from "./regularGoldPackages.service.js";

const roundMoney = (value) =>
  Math.round((Number(value) || 0) * 100) / 100;

const displayName = (row) =>
  row.nickname ||
  (row.name && row.name !== "New User" ? row.name : null) ||
  row.username ||
  row.publicUserId ||
  row.phone ||
  `User ${row.userId || row.id}`;

const packageKeyOf = (packageId, amount, coins) =>
  `${Number(packageId) || 0}:${roundMoney(amount)}:${Number(coins) || 0}`;

const parsePackageKey = (key) => {
  const [id, amount, coins] = String(key || "").split(":");
  const packageId = Number(id);
  const parsedAmount = Number(amount);
  const parsedCoins = Number(coins);

  if (
    !Number.isFinite(packageId) ||
    !Number.isFinite(parsedAmount) ||
    !Number.isFinite(parsedCoins)
  ) {
    return null;
  }

  return {
    packageId,
    amount: roundMoney(parsedAmount),
    coins: parsedCoins,
  };
};

const listConfiguredPacks = async (settings) => {
  const regular = await getRegularGoldPackagesForAdmin();
  const packs = regular.packs.map((pack) => ({
    id: Number(pack.id),
    price: Number(pack.price) || 0,
    coins: Number(pack.coins) || 0,
    title: `${pack.title} · ₹${pack.price} · ${pack.coins} coins`,
    shortLabel: pack.title,
  }));

  for (const slot of BONUS_PACKAGE_DEFAULTS) {
    const price = Number(settings?.[`bonusPack${slot.slot}Price`] ?? slot.defaultPrice) || slot.defaultPrice;
    const coins = Number(settings?.[`bonusPack${slot.slot}Coins`] ?? slot.defaultCoins) || slot.defaultCoins;
    packs.push({
      id: slot.id,
      price,
      coins,
      title: `${slot.badge} · ₹${price} · ${coins} coins`,
      shortLabel: slot.badge,
    });
  }

  const offerPrice = Number(settings?.lowBalanceOfferPrice ?? 699) || 699;
  const offerCoins = Number(settings?.lowBalanceOfferCoins ?? 2500) || 2500;
  packs.push({
    id: LOW_BALANCE_OFFER_PACKAGE_ID,
    price: offerPrice,
    coins: offerCoins,
    title: `Low balance offer · ₹${offerPrice} · ${offerCoins} coins`,
    shortLabel: "Low balance",
  });

  return packs.filter((pack) => pack.price > 0 && pack.coins > 0);
};

const loadCatalog = async () => {
  const settings = await getAppSettings();
  const regularRow = await readRegularPackSettingsRow();
  return {
    regular: buildRegularPackagesFromSettings(regularRow),
    bonus: buildBonusPackagesFromSettings(settings),
    offer: buildLowBalanceOfferPackage(settings),
  };
};

const titleFor = (catalog, packageId, amount, coins) => {
  const known = getGoldPackageById(
    packageId,
    catalog.regular,
    catalog.bonus,
    catalog.offer
  );

  if (known?.isLowBalanceOffer) {
    return `Low balance offer · ₹${known.price}`;
  }

  if (known?.isBonus) {
    return `${known.badge || "Bonus"} · ₹${known.price} · ${known.coins} coins`;
  }

  if (known) {
    return `₹${known.price} · ${known.coins} coins`;
  }

  if (Number(packageId) > 0) {
    return `Pack ${packageId} · ₹${roundMoney(amount)} · ${Number(coins) || 0} coins`;
  }

  return `₹${roundMoney(amount)} · ${Number(coins) || 0} coins`;
};

export const getGoldPackageTrends = async ({
  from,
  to,
  packageKey = "",
} = {}) => {
  const today = toIstDateKey(new Date());
  const fromKey = String(from || addIstDays(today, -29)).trim();
  const toKey = String(to || today).trim();
  const fromRange = istDateKeyToUtcRange(fromKey);
  const toRange = istDateKeyToUtcRange(toKey);
  const selected = parsePackageKey(packageKey);

  const replacements = {
    fromUtc: fromRange.start,
    toUtc: toRange.end,
    paymentStatuses: SUCCESSFUL_PAYMENT_STATUSES,
  };

  const packageRows = await sequelize.query(
    `SELECT
       COALESCE(po.packageId, 0) AS packageId,
       ROUND(po.amount, 2) AS amount,
       po.coins AS coins,
       COUNT(*) AS purchases,
       COUNT(DISTINCT po.userId) AS uniqueUsers,
       COALESCE(SUM(po.amount), 0) AS revenue,
       COALESCE(SUM(po.coins), 0) AS coinsSold
     FROM payment_orders po
     WHERE po.status IN (:paymentStatuses)
       AND po.updatedAt >= :fromUtc
       AND po.updatedAt <= :toUtc
     GROUP BY COALESCE(po.packageId, 0), ROUND(po.amount, 2), po.coins
     ORDER BY purchases DESC, revenue DESC`,
    { replacements, type: QueryTypes.SELECT }
  );

  const catalog = await loadCatalog();
  const settings = await getAppSettings();
  const soldPackages = packageRows.map((row) => {
    const packageId = Number(row.packageId) || 0;
    const amount = roundMoney(row.amount);
    const coins = Number(row.coins) || 0;
    return {
      key: packageKeyOf(packageId, amount, coins),
      packageId,
      title: titleFor(catalog, packageId, amount, coins),
      shortLabel: "",
      amount,
      coins,
      purchases: Number(row.purchases) || 0,
      uniqueUsers: Number(row.uniqueUsers) || 0,
      revenue: roundMoney(row.revenue),
      coinsSold: Number(row.coinsSold) || 0,
    };
  });

  const soldByKey = new Map(soldPackages.map((pack) => [pack.key, pack]));
  const configured = await listConfiguredPacks(settings);
  const packages = [];

  for (const pack of configured) {
    const key = packageKeyOf(pack.id, pack.price, pack.coins);
    const sold = soldByKey.get(key);
    if (sold) {
      packages.push({
        ...sold,
        title: pack.title,
        shortLabel: pack.shortLabel,
      });
      soldByKey.delete(key);
    } else {
      packages.push({
        key,
        packageId: pack.id,
        title: pack.title,
        shortLabel: pack.shortLabel,
        amount: roundMoney(pack.price),
        coins: pack.coins,
        purchases: 0,
        uniqueUsers: 0,
        revenue: 0,
        coinsSold: 0,
      });
    }
  }

  for (const sold of soldByKey.values()) {
    packages.push(sold);
  }

  packages.sort(
    (left, right) =>
      right.purchases - left.purchases ||
      left.packageId - right.packageId
  );

  const summary = packages.reduce(
    (acc, pack) => {
      acc.purchases += pack.purchases;
      acc.uniquePackages += 1;
      acc.revenue = roundMoney(acc.revenue + pack.revenue);
      acc.coinsSold += pack.coinsSold;
      return acc;
    },
    { purchases: 0, uniquePackages: 0, revenue: 0, coinsSold: 0 }
  );

  const uniqueUserRows = await sequelize.query(
    `SELECT COUNT(DISTINCT po.userId) AS uniqueUsers
     FROM payment_orders po
     WHERE po.status IN (:paymentStatuses)
       AND po.updatedAt >= :fromUtc
       AND po.updatedAt <= :toUtc`,
    { replacements, type: QueryTypes.SELECT }
  );
  summary.uniqueUsers = Number(uniqueUserRows[0]?.uniqueUsers) || 0;

  const trendReplacements = { ...replacements };
  const trendFilter = [];
  if (selected) {
    trendFilter.push("COALESCE(po.packageId, 0) = :packageId");
    trendFilter.push("ROUND(po.amount, 2) = :amount");
    trendFilter.push("po.coins = :coins");
    trendReplacements.packageId = selected.packageId;
    trendReplacements.amount = selected.amount;
    trendReplacements.coins = selected.coins;
  }

  const trendRows = await sequelize.query(
    `SELECT
       DATE(DATE_ADD(po.updatedAt, INTERVAL 330 MINUTE)) AS day,
       COUNT(*) AS purchases,
       COALESCE(SUM(po.amount), 0) AS revenue
     FROM payment_orders po
     WHERE po.status IN (:paymentStatuses)
       AND po.updatedAt >= :fromUtc
       AND po.updatedAt <= :toUtc
       ${trendFilter.length ? `AND ${trendFilter.join(" AND ")}` : ""}
     GROUP BY DATE(DATE_ADD(po.updatedAt, INTERVAL 330 MINUTE))
     ORDER BY day ASC`,
    { replacements: trendReplacements, type: QueryTypes.SELECT }
  );

  let buyers = [];
  if (selected) {
    const buyerRows = await sequelize.query(
      `SELECT
         u.id AS userId,
         u.name,
         u.nickname,
         u.username,
         u.phone,
         u.publicUserId,
         COUNT(*) AS purchases,
         COALESCE(SUM(po.amount), 0) AS amount,
         COALESCE(SUM(po.coins), 0) AS coins,
         MAX(po.updatedAt) AS lastPaidAt
       FROM payment_orders po
       JOIN users u ON u.id = po.userId
       WHERE po.status IN (:paymentStatuses)
         AND po.updatedAt >= :fromUtc
         AND po.updatedAt <= :toUtc
         AND COALESCE(po.packageId, 0) = :packageId
         AND ROUND(po.amount, 2) = :amount
         AND po.coins = :coins
       GROUP BY u.id, u.name, u.nickname, u.username, u.phone, u.publicUserId
       ORDER BY purchases DESC, lastPaidAt DESC
       LIMIT 500`,
      { replacements: trendReplacements, type: QueryTypes.SELECT }
    );

    buyers = buyerRows.map((row) => ({
      id: Number(row.userId),
      displayName: displayName(row),
      phone: row.phone || "—",
      publicUserId: row.publicUserId || "",
      purchases: Number(row.purchases) || 0,
      amount: roundMoney(row.amount),
      coins: Number(row.coins) || 0,
      lastPaidAt: row.lastPaidAt,
    }));
  }

  return {
    from: fromKey,
    to: toKey,
    selectedKey: selected ? packageKeyOf(selected.packageId, selected.amount, selected.coins) : null,
    summary,
    packages,
    trend: trendRows.map((row) => ({
      day: String(row.day).slice(0, 10),
      purchases: Number(row.purchases) || 0,
      revenue: roundMoney(row.revenue),
    })),
    buyers,
  };
};
