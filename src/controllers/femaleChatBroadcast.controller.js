import {
  getFemaleChatBroadcastAudience,
  listFemaleDefaultMessages,
  searchFemalesForChatBroadcast,
  sendFemaleChatBroadcast,
} from "../services/adminFemaleChatBroadcast.service.js";

const fail = (res, error, fallback) => {
  const status = Number(error?.status) || 500;
  return res.status(status).json({
    message: error?.message || fallback,
  });
};

export const getFemaleChatBroadcastMessages = async (_req, res) => {
  return res.json({
    messages: listFemaleDefaultMessages(),
  });
};

export const getFemaleChatBroadcastFemales = async (req, res) => {
  try {
    const females = await searchFemalesForChatBroadcast(req.query.search);
    return res.json({ females });
  } catch (error) {
    return fail(res, error, "Unable to load female users");
  }
};

export const getFemaleChatBroadcastAudienceAdmin = async (req, res) => {
  try {
    const femaleId = Number(req.query.femaleId);

    if (!Number.isFinite(femaleId) || femaleId <= 0) {
      return res.status(400).json({
        message: "Select a female user",
      });
    }

    const result = await getFemaleChatBroadcastAudience(femaleId);
    return res.json(result);
  } catch (error) {
    return fail(res, error, "Unable to count male users");
  }
};

export const sendFemaleChatBroadcastAdmin = async (req, res) => {
  try {
    const result = await sendFemaleChatBroadcast({
      femaleId: req.body?.femaleId,
      messageKey: req.body?.messageKey,
      audience: req.body?.audience,
    });

    return res.status(201).json(result);
  } catch (error) {
    console.log("FEMALE CHAT BROADCAST", error);
    return fail(res, error, "Unable to send the message");
  }
};
