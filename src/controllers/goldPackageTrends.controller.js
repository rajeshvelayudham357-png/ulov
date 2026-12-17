import { getGoldPackageTrends } from "../services/adminGoldPackageTrends.service.js";

export const getGoldPackageTrendsAdmin = async (req, res) => {
  try {
    const result = await getGoldPackageTrends({
      from: String(req.query.from || "").trim(),
      to: String(req.query.to || "").trim(),
      packageKey: String(req.query.packageKey || "").trim(),
    });
    return res.json(result);
  } catch (error) {
    return res.status(500).json({
      message: error?.message || "Unable to load gold package trends",
    });
  }
};
