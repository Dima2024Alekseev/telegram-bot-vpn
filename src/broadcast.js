const { BROADCAST_DELAY_MS } = require("./config");
const { saveUsers } = require("./storage");
const { telegramRequest } = require("./telegram");

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function broadcastMessage(token, adminChatId, messageId, users, adminIds, usersPath) {
  const recipients = [...users.values()].filter(
    (user) => !user.blocked && !adminIds.has(String(user.id)),
  );
  let delivered = 0;
  let failed = 0;

  for (const [index, user] of recipients.entries()) {
    try {
      await telegramRequest(token, "copyMessage", {
        chat_id: Number(user.chatId),
        from_chat_id: adminChatId,
        message_id: messageId,
      });
      delivered += 1;
    } catch (error) {
      failed += 1;
      if (/403|blocked|deactivated|chat not found/i.test(error.message)) {
        user.blocked = true;
        saveUsers(users, usersPath);
      }
      console.error(`Broadcast delivery failed for user ${user.id}:`, error.message);
    }

    if (index < recipients.length - 1) {
      await delay(BROADCAST_DELAY_MS);
    }
  }

  return { delivered, failed, total: recipients.length };
}

module.exports = { broadcastMessage, delay };
