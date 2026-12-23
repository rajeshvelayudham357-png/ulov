import {
  claimFemaleIncentive,
  convertFemaleDiamonds,
  createAdminIncentive,
  deleteAdminIncentive,
  getDiamondSettings,
  getFemaleDiamondWallet,
  getFemaleIncentiveOverview,
  listAdminIncentives,
  listFemaleIncentiveClaims,
  updateAdminIncentive,
  updateDiamondSettings,
} from "../services/femaleIncentive.service.js";

export const getFemaleIncentivesHandler = async (req, res) => {
  try {
    const overview = await getFemaleIncentiveOverview(req.params.userId);
    return res.json(overview);
  } catch (error) {
    return res.status(500).json({
      message: error?.message ?? "Unable to load incentives",
    });
  }
};

export const claimFemaleIncentiveHandler = async (req, res) => {
  try {
    const { incentiveId } = req.body ?? {};
    if (!incentiveId) {
      return res.status(400).json({ message: "incentiveId is required" });
    }

    const result = await claimFemaleIncentive(req.params.userId, incentiveId);
    return res.json(result);
  } catch (error) {
    const message = error?.message ?? "Unable to claim incentive";
    const status = message.includes("already claimed")
      ? 409
      : message.includes("not completed")
        ? 400
        : message.includes("not found")
          ? 404
          : 500;
    return res.status(status).json({ message });
  }
};

export const getFemaleDiamondWalletHandler = async (req, res) => {
  try {
    const includeTransactions =
      String(req.query.includeTransactions ?? "true") !== "false";
    const limit = Number(req.query.limit) || 25;
    const result = await getFemaleDiamondWallet(req.params.userId, {
      includeTransactions,
      limit,
    });
    return res.json(result);
  } catch (error) {
    return res.status(500).json({
      message: error?.message ?? "Unable to load diamond wallet",
    });
  }
};

export const convertFemaleDiamondsHandler = async (req, res) => {
  try {
    const result = await convertFemaleDiamonds(
      req.params.userId,
      req.body?.diamonds
    );
    return res.json(result);
  } catch (error) {
    const message = error?.message ?? "Unable to convert diamonds";
    const status =
      message.includes("Insufficient") ||
      message.includes("Minimum") ||
      message.includes("valid") ||
      message.includes("greater than 0")
        ? 400
        : 500;
    return res.status(status).json({ message });
  }
};

// Admin handlers
export const listAdminIncentivesHandler = async (_req, res) => {
  try {
    const rows = await listAdminIncentives({ includeInactive: true });
    return res.json(rows);
  } catch (error) {
    return res.status(500).json({
      message: error?.message ?? "Unable to load incentives",
    });
  }
};

export const createAdminIncentiveHandler = async (req, res) => {
  try {
    const created = await createAdminIncentive(req.body ?? {});
    return res.status(201).json(created);
  } catch (error) {
    const message = error?.message ?? "Unable to create incentive";
    return res.status(message.includes("required") ? 400 : 500).json({ message });
  }
};

export const updateAdminIncentiveHandler = async (req, res) => {
  try {
    const updated = await updateAdminIncentive(req.params.id, req.body ?? {});
    return res.json(updated);
  } catch (error) {
    const message = error?.message ?? "Unable to update incentive";
    const status = message.includes("not found")
      ? 404
      : message.includes("required")
        ? 400
        : 500;
    return res.status(status).json({ message });
  }
};

export const deleteAdminIncentiveHandler = async (req, res) => {
  try {
    const result = await deleteAdminIncentive(req.params.id);
    return res.json(result);
  } catch (error) {
    const message = error?.message ?? "Unable to delete incentive";
    return res.status(message.includes("not found") ? 404 : 500).json({ message });
  }
};

export const getDiamondSettingsHandler = async (_req, res) => {
  try {
    const settings = await getDiamondSettings();
    return res.json(settings);
  } catch (error) {
    return res.status(500).json({
      message: error?.message ?? "Unable to load diamond settings",
    });
  }
};

export const updateDiamondSettingsHandler = async (req, res) => {
  try {
    const settings = await updateDiamondSettings(req.body ?? {});
    return res.json(settings);
  } catch (error) {
    const message = error?.message ?? "Unable to update diamond settings";
    return res.status(message.includes("must be") ? 400 : 500).json({ message });
  }
};

export const listAdminIncentiveClaimsHandler = async (req, res) => {
  try {
    const result = await listFemaleIncentiveClaims({
      date: req.query.date ? String(req.query.date) : undefined,
      incentiveId: req.query.incentiveId
        ? String(req.query.incentiveId)
        : undefined,
      cadence: req.query.cadence ? String(req.query.cadence) : "all",
      metric: req.query.metric ? String(req.query.metric) : "",
      search: req.query.search ? String(req.query.search) : "",
      limit: req.query.limit ? Number(req.query.limit) : 500,
    });
    return res.json(result);
  } catch (error) {
    return res.status(500).json({
      message: error?.message ?? "Unable to load claimed incentives",
    });
  }
};
