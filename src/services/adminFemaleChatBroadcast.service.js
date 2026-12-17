import { QueryTypes } from "sequelize";

import { sequelize } from "../config/database.js";
import { ChatMessage } from "../models/index.js";
import {
  CHAT_MESSAGE_CATALOG,
  FEMALE_MESSAGE_KEYS,
} from "../constants/chatMessages.js";
import { SUCCESSFUL_PAYMENT_STATUSES } from "./adminGrowthMetrics.service.js";
import { emitChatMessage } from "./chatRealtime.service.js";
import { notifyChatMessage } from "./notificationPush.service.js";

export const FEMALE_CHAT_AUDIENCES = ["all", "paying", "non_paying"];

const INSERT_CHUNK = 400;
const NOTIFY_CONCURRENCY = 12;

const displayNameOf = (row) => {
  const name = String(row?.name || "").trim();
  const username = String(row?.username || "").trim();
  const nickname = String(row?.nickname || "").trim();

  if (name && name !== "New User") {
    return name;
  }

  if (username) {
    return username;
  }

  if (nickname) {
    return nickname;
  }

  return name || "User";
};

const audienceSql = (audience) => {
  if (audience === "paying") {
    return `AND EXISTS (
      SELECT 1 FROM payment_orders po
      WHERE po.userId = u.id
        AND po.status IN (:paymentStatuses)
    )`;
  }

  if (audience === "non_paying") {
    return `AND NOT EXISTS (
      SELECT 1 FROM payment_orders po
      WHERE po.userId = u.id
        AND po.status IN (:paymentStatuses)
    )`;
  }

  return "";
};

const recipientWhere = (audience) => `
  FROM users u
  WHERE u.gender IN ('Male', 'male')
    AND COALESCE(u.accountStatus, '') <> 'deleted'
    AND u.id <> :femaleId
    AND NOT EXISTS (
      SELECT 1 FROM blocks b
      WHERE (b.blockerId = :femaleId AND b.blockedUserId = u.id)
         OR (b.blockerId = u.id AND b.blockedUserId = :femaleId)
    )
    ${audienceSql(audience)}
`;

export const listFemaleDefaultMessages = () =>
  FEMALE_MESSAGE_KEYS.map((key) => ({
    key,
    text: CHAT_MESSAGE_CATALOG[key]?.text || key,
  }));

export const searchFemalesForChatBroadcast = async (search = "") => {
  const query = String(search || "").trim();
  const like = `%${query}%`;

  const rows = await sequelize.query(
    `SELECT id, name, username, nickname, phone, publicUserId, avatar
     FROM users
     WHERE LOWER(TRIM(gender)) = 'female'
       AND COALESCE(accountStatus, '') <> 'deleted'
       AND (
         :query = ''
         OR name LIKE :like
         OR username LIKE :like
         OR nickname LIKE :like
         OR phone LIKE :like
         OR publicUserId LIKE :like
         OR CAST(id AS CHAR) = :query
       )
     ORDER BY name ASC, id ASC
     LIMIT 30`,
    {
      replacements: { query, like },
      type: QueryTypes.SELECT,
    }
  );

  return rows.map((row) => ({
    id: Number(row.id),
    displayName: displayNameOf(row),
    username: row.username || "",
    phone: row.phone || "",
    publicUserId: row.publicUserId || "",
    avatar: row.avatar || "",
  }));
};

const loadFemaleSender = async (femaleId) => {
  const rows = await sequelize.query(
    `SELECT id, name, username, nickname, avatar, gender, accountStatus
     FROM users
     WHERE id = :femaleId
     LIMIT 1`,
    {
      replacements: { femaleId },
      type: QueryTypes.SELECT,
    }
  );

  const female = rows[0];

  if (!female || String(female.gender || "").trim().toLowerCase() !== "female") {
    const error = new Error("Select a female user");
    error.status = 400;
    throw error;
  }

  if (String(female.accountStatus || "").toLowerCase() === "deleted") {
    const error = new Error("This female account is deleted");
    error.status = 400;
    throw error;
  }

  return female;
};

const countRecipients = async (femaleId, audience) => {
  const rows = await sequelize.query(
    `SELECT COUNT(*) AS total ${recipientWhere(audience)}`,
    {
      replacements: {
        femaleId,
        paymentStatuses: SUCCESSFUL_PAYMENT_STATUSES,
      },
      type: QueryTypes.SELECT,
    }
  );

  return Number(rows[0]?.total) || 0;
};

export const getFemaleChatBroadcastAudience = async (femaleId) => {
  const female = await loadFemaleSender(femaleId);

  const [all, paying, nonPaying] = await Promise.all([
    countRecipients(female.id, "all"),
    countRecipients(female.id, "paying"),
    countRecipients(female.id, "non_paying"),
  ]);

  return {
    female: {
      id: Number(female.id),
      displayName: displayNameOf(female),
    },
    counts: {
      all,
      paying,
      nonPaying,
    },
  };
};

const listRecipientIds = async (femaleId, audience) => {
  const rows = await sequelize.query(
    `SELECT u.id ${recipientWhere(audience)}`,
    {
      replacements: {
        femaleId,
        paymentStatuses: SUCCESSFUL_PAYMENT_STATUSES,
      },
      type: QueryTypes.SELECT,
    }
  );

  return rows.map((row) => Number(row.id)).filter((id) => Number.isFinite(id) && id > 0);
};

const deliverMessages = async ({ sender, messageKey, messageText, rows }) => {
  let index = 0;

  const worker = async () => {
    while (index < rows.length) {
      const current = index;
      index += 1;
      const row = rows[current];

      if (!row) {
        return;
      }

      const payload = {
        id: Number(row.id),
        senderId: Number(sender.id),
        receiverId: Number(row.receiverId),
        messageKey,
        messageText,
        read: false,
        createdAt: row.createdAt,
      };

      try {
        emitChatMessage(row.receiverId, payload);
        await notifyChatMessage({
          receiverId: Number(row.receiverId),
          senderId: Number(sender.id),
          senderName: displayNameOf(sender),
          messageText,
          senderAvatar: sender.avatar,
        });
      } catch (error) {
        console.log("FEMALE CHAT BROADCAST NOTIFY", error?.message || error);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(NOTIFY_CONCURRENCY, rows.length) }, () => worker())
  );
};

export const sendFemaleChatBroadcast = async ({ femaleId, messageKey, audience }) => {
  const normalizedAudience = String(audience || "").trim().toLowerCase();

  if (!FEMALE_CHAT_AUDIENCES.includes(normalizedAudience)) {
    const error = new Error("Choose all users, paying users, or non-paying users");
    error.status = 400;
    throw error;
  }

  const key = String(messageKey || "").trim();

  if (!FEMALE_MESSAGE_KEYS.includes(key) || !CHAT_MESSAGE_CATALOG[key]) {
    const error = new Error("Choose one of the female default messages");
    error.status = 400;
    throw error;
  }

  const female = await loadFemaleSender(Number(femaleId));
  const messageText = CHAT_MESSAGE_CATALOG[key].text;
  const recipientIds = await listRecipientIds(Number(female.id), normalizedAudience);

  if (!recipientIds.length) {
    return {
      sent: 0,
      audience: normalizedAudience,
      messageKey: key,
      messageText,
      female: {
        id: Number(female.id),
        displayName: displayNameOf(female),
      },
    };
  }

  const [maxRow] = await sequelize.query(
    `SELECT COALESCE(MAX(id), 0) AS maxId FROM chat_messages`,
    { type: QueryTypes.SELECT }
  );
  const maxId = Number(maxRow?.maxId) || 0;
  const createdAt = new Date();

  for (let offset = 0; offset < recipientIds.length; offset += INSERT_CHUNK) {
    const chunk = recipientIds.slice(offset, offset + INSERT_CHUNK);
    await ChatMessage.bulkCreate(
      chunk.map((receiverId) => ({
        senderId: Number(female.id),
        receiverId,
        messageKey: key,
        messageText,
        read: false,
        createdAt,
        updatedAt: createdAt,
      }))
    );
  }

  const inserted = await sequelize.query(
    `SELECT id, receiverId, createdAt
     FROM chat_messages
     WHERE id > :maxId
       AND senderId = :senderId
       AND messageKey = :messageKey`,
    {
      replacements: {
        maxId,
        senderId: Number(female.id),
        messageKey: key,
      },
      type: QueryTypes.SELECT,
    }
  );

  setImmediate(() => {
    deliverMessages({
      sender: female,
      messageKey: key,
      messageText,
      rows: inserted,
    }).catch((error) => {
      console.log("FEMALE CHAT BROADCAST DELIVER", error?.message || error);
    });
  });

  return {
    sent: inserted.length,
    audience: normalizedAudience,
    messageKey: key,
    messageText,
    female: {
      id: Number(female.id),
      displayName: displayNameOf(female),
    },
  };
};
