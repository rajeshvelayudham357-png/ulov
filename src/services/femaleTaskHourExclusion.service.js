import { QueryTypes } from "sequelize";
import { sequelize } from "../config/database.js";

let tableReady = false;

export const ensureHourExclusionsTable = async () => {
  if (tableReady) return;
  await sequelize.query(
    `CREATE TABLE IF NOT EXISTS female_task_hour_exclusions (
      userId BIGINT NOT NULL PRIMARY KEY,
      reason VARCHAR(255) NULL,
      createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`
  );
  tableReady = true;
};

export const isTaskHoursHiddenForUser = async (userId) => {
  await ensureHourExclusionsTable();
  const id = Number(userId);
  if (!Number.isFinite(id) || id <= 0) return false;

  const rows = await sequelize.query(
    "SELECT userId FROM female_task_hour_exclusions WHERE userId = :userId LIMIT 1",
    {
      replacements: { userId: id },
      type: QueryTypes.SELECT,
    }
  );
  return rows.length > 0;
};

export const listTaskHourExclusions = async () => {
  await ensureHourExclusionsTable();
  return sequelize.query(
    `SELECT
        e.userId,
        e.reason,
        e.createdAt,
        COALESCE(NULLIF(u.nickname, ''), NULLIF(u.name, 'New User'), u.username, CONCAT('Creator #', e.userId)) AS name,
        u.username,
        u.phone,
        u.gender
     FROM female_task_hour_exclusions e
     LEFT JOIN users u ON u.id = e.userId
     ORDER BY e.createdAt DESC`,
    { type: QueryTypes.SELECT }
  );
};

export const addTaskHourExclusion = async ({ userId, reason = "" }) => {
  await ensureHourExclusionsTable();
  const id = Number(userId);
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error("Please provide a valid Creator User ID.");
  }

  const [user] = await sequelize.query(
    `SELECT id, gender,
            COALESCE(NULLIF(nickname, ''), NULLIF(name, 'New User'), username, CONCAT('Creator #', id)) AS name
     FROM users WHERE id = :userId LIMIT 1`,
    {
      replacements: { userId: id },
      type: QueryTypes.SELECT,
    }
  );

  if (!user) {
    throw new Error(`Creator #${id} not found.`);
  }

  const cleanReason = String(reason || "").trim().slice(0, 255) || null;
  await sequelize.query(
    `INSERT INTO female_task_hour_exclusions (userId, reason)
     VALUES (:userId, :reason)
     ON DUPLICATE KEY UPDATE reason = VALUES(reason)`,
    {
      replacements: { userId: id, reason: cleanReason },
    }
  );

  return listTaskHourExclusions();
};

export const removeTaskHourExclusion = async (userId) => {
  await ensureHourExclusionsTable();
  const id = Number(userId);
  if (!Number.isFinite(id) || id <= 0) {
    throw new Error("Invalid Creator User ID.");
  }

  await sequelize.query(
    "DELETE FROM female_task_hour_exclusions WHERE userId = :userId",
    {
      replacements: { userId: id },
    }
  );

  return listTaskHourExclusions();
};

export const listFemaleCreatorsForDropdown = async () => {
  return sequelize.query(
    `SELECT
        u.id AS userId,
        COALESCE(NULLIF(u.nickname, ''), NULLIF(u.name, 'New User'), u.username, CONCAT('Creator #', u.id)) AS name,
        u.username,
        u.phone,
        u.online
     FROM users u
     WHERE LOWER(u.gender) = 'female'
     ORDER BY name ASC, u.id DESC
     LIMIT 1000`,
    { type: QueryTypes.SELECT }
  );
};
