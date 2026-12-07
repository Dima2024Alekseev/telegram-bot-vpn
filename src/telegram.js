const { API_BASE_URL } = require("./config");

async function telegramRequest(token, method, payload) {
  const response = await fetch(`${API_BASE_URL}/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Telegram API ${method} returned an invalid response (HTTP ${response.status}).`);
  }

  if (!response.ok || !result.ok) {
    throw new Error(`Telegram API ${method} failed: ${result.description || `HTTP ${response.status}`}`);
  }

  return result.result;
}

async function sendReply(token, chatId, reply) {
  const payload = { chat_id: chatId, text: reply.text };
  if (reply.parse_mode) {
    payload.parse_mode = reply.parse_mode;
  }
  if (reply.reply_markup) {
    payload.reply_markup = reply.reply_markup;
  }
  await telegramRequest(token, "sendMessage", payload);
}

module.exports = { sendReply, telegramRequest };
