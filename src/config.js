const fs = require("node:fs");
const path = require("node:path");

const API_BASE_URL = "https://api.telegram.org";
const POLL_RETRY_DELAY_MS = 3000;
const BROADCAST_DELAY_MS = 40;
const SUPPORT_STATE_PATH = path.join(__dirname, "..", "support-state.json");
const USERS_PATH = path.join(__dirname, "..", "users.json");
const REVIEWS_PATH = path.join(__dirname, "..", "reviews.json");
const USERS_PER_PAGE = 10;
const REVIEWS_PER_PAGE = 5;

function loadEnvFile(filePath = path.join(__dirname, "..", ".env")) {
  let contents;
  try {
    contents = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
  } catch (error) {
    if (error.code === "ENOENT") {
      return;
    }
    throw error;
  }

  for (const [index, rawLine] of contents.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    const separator = line.indexOf("=");
    if (separator < 1) {
      throw new Error(`Invalid .env entry on line ${index + 1}. Expected KEY=value.`);
    }

    const key = line.slice(0, separator).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new Error(`Invalid .env variable name on line ${index + 1}.`);
    }

    let value = line.slice(separator + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.endsWith(quote)) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, "");
    }

    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile();

function parseAdminIds(value = process.env.ADMIN_IDS) {
  if (!value) {
    throw new Error("Set ADMIN_IDS in .env to the two administrator Telegram user IDs, separated by a comma.");
  }

  const rawIds = value.split(",").map((id) => id.trim());
  if (rawIds.length !== 2 || rawIds.some((id) => !/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || BigInt(id) <= 0n)) {
    throw new Error("ADMIN_IDS must contain exactly two positive numeric Telegram user IDs separated by a comma.");
  }
  const ids = rawIds.map((id) => BigInt(id).toString());
  if (ids[0] === ids[1]) {
    throw new Error("ADMIN_IDS must contain two different Telegram user IDs.");
  }

  return new Set(ids);
}

module.exports = {
  API_BASE_URL,
  BROADCAST_DELAY_MS,
  POLL_RETRY_DELAY_MS,
  REVIEWS_PATH,
  REVIEWS_PER_PAGE,
  SUPPORT_STATE_PATH,
  USERS_PATH,
  USERS_PER_PAGE,
  loadEnvFile,
  parseAdminIds,
};
