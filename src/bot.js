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
const { cleanupExpiredTrialUsers, handleUpdate, notifyExpiredTrials } = require("./handler");
const { delay } = require("./broadcast");

async function startBot() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    throw new Error("Set the TELEGRAM_BOT_TOKEN environment variable before starting the bot.");
  }
  const adminIds = parseAdminIds();
  migrateLegacyJson();
  const state = loadSupportState();
  let users = loadUsers();
  const reviews = loadReviews();

  const bot = await telegramRequest(token, "getMe", {});
  console.log(`Bot @${bot.username} is running.`);

  let offset = 0;
  while (true) {
    try {
      users = loadUsers();
      await notifyExpiredTrials(token, users, DATABASE_PATH);
      const removedUsers = cleanupExpiredTrialUsers(users, DATABASE_PATH);
      if (removedUsers > 0) {
        console.log(`Removed ${removedUsers} users whose trial expired more than 10 hours ago.`);
      }
      const updates = await telegramRequest(token, "getUpdates", {
        offset,
        timeout: 30,
        allowed_updates: ["message"],
      });

      for (const update of updates) {
        users = loadUsers();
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
