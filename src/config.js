const fs = require("node:fs");
const path = require("node:path");

const API_BASE_URL = "https://api.telegram.org";
const POLL_RETRY_DELAY_MS = 3000;
const BROADCAST_DELAY_MS = 40;
const DATA_DIRECTORY = path.join(__dirname, "..");
const DATABASE_PATH = path.join(DATA_DIRECTORY, "bot.sqlite");
const BACKUPS_PATH = path.join(DATA_DIRECTORY, "backups");
const LEGACY_SUPPORT_STATE_PATH = path.join(DATA_DIRECTORY, "support-state.json");
const LEGACY_USERS_PATH = path.join(DATA_DIRECTORY, "users.json");
const LEGACY_REVIEWS_PATH = path.join(DATA_DIRECTORY, "reviews.json");
const SUPPORT_STATE_PATH = DATABASE_PATH;
const USERS_PATH = DATABASE_PATH;
const REVIEWS_PATH = DATABASE_PATH;
const USERS_PER_PAGE = 10;
const REVIEWS_PER_PAGE = 5;
const TRIAL_DURATION_MS = 60 * 60 * 1000;
const TRIAL_ACCOUNT_RETENTION_MS = 10 * 60 * 60 * 1000;
const VPN_PLANS = [
  { id: "24h", title: "24 часа", price: 50, label: "⏱ 24 часа — 50 ₽", paymentEnv: "PAYMENT_URL_24_HOURS" },
  { id: "7d", title: "7 дней", price: 100, label: "📅 7 дней — 100 ₽", paymentEnv: "PAYMENT_URL_7_DAYS" },
  { id: "1m", title: "1 месяц", price: 150, label: "🗓 1 месяц — 150 ₽", paymentEnv: "PAYMENT_URL_1_MONTH" },
  { id: "3m", title: "3 месяца", price: 300, label: "🌟 3 месяца — 300 ₽", paymentEnv: "PAYMENT_URL_3_MONTHS" },
];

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

function getPaymentUrl(plan) {
  const value = (process.env[plan.paymentEnv] || "").trim();
  if (!value) {
    return "";
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${plan.paymentEnv} must be a valid HTTPS payment URL.`);
  }
  if (url.protocol !== "https:") {
    throw new Error(`${plan.paymentEnv} must use HTTPS.`);
  }
  return url.toString();
}

module.exports = {
  API_BASE_URL,
  BACKUPS_PATH,
  BROADCAST_DELAY_MS,
  DATABASE_PATH,
  DATA_DIRECTORY,
  LEGACY_REVIEWS_PATH,
  LEGACY_SUPPORT_STATE_PATH,
  LEGACY_USERS_PATH,
  POLL_RETRY_DELAY_MS,
  REVIEWS_PATH,
  REVIEWS_PER_PAGE,
  SUPPORT_STATE_PATH,
  TRIAL_ACCOUNT_RETENTION_MS,
  TRIAL_DURATION_MS,
  USERS_PATH,
  USERS_PER_PAGE,
  VPN_PLANS,
  getPaymentUrl,
  loadEnvFile,
  parseAdminIds,
};
