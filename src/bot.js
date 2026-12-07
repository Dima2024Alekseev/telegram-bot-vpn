const {
  POLL_RETRY_DELAY_MS,
  DATABASE_PATH,
  parseAdminIds,
} = require("./config");
const {
  loadReviews,
  loadSupportState,
  loadUsers,
  migrateLegacyJson,
} = require("./storage");
const { telegramRequest } = require("./telegram");
const { handleUpdate } = require("./handler");
const { delay } = require("./broadcast");

async function startBot() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    throw new Error("Set the TELEGRAM_BOT_TOKEN environment variable before starting the bot.");
  }
  const adminIds = parseAdminIds();
  migrateLegacyJson();
  const state = loadSupportState();
  const users = loadUsers();
  const reviews = loadReviews();

  const bot = await telegramRequest(token, "getMe", {});
  console.log(`Bot @${bot.username} is running.`);

  let offset = 0;
  while (true) {
    try {
      const updates = await telegramRequest(token, "getUpdates", {
        offset,
        timeout: 30,
        allowed_updates: ["message"],
      });

      for (const update of updates) {
        try {
          await handleUpdate(
            token,
            update,
            adminIds,
            state,
            DATABASE_PATH,
            users,
            DATABASE_PATH,
            reviews,
            DATABASE_PATH,
          );
        } catch (error) {
          console.error(`Failed to handle Telegram update ${update.update_id}:`, error.message);
        }
        offset = update.update_id + 1;
      }
    } catch (error) {
      console.error("Telegram polling failed:", error.message);
      await delay(POLL_RETRY_DELAY_MS);
    }
  }
}

module.exports = { startBot };
