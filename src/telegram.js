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

async function sendDocument(token, chatId, filename, content) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  const contentType = filename.endsWith(".xlsx")
    ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    : "text/csv;charset=utf-8";
  form.append(
    "document",
    new Blob([content], { type: contentType }),
    filename,
  );

  const response = await fetch(`${API_BASE_URL}/bot${token}/sendDocument`, {
    method: "POST",
    body: form,
  });

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Telegram API sendDocument returned an invalid response (HTTP ${response.status}).`);
  }

  if (!response.ok || !result.ok) {
    throw new Error(`Telegram API sendDocument failed: ${result.description || `HTTP ${response.status}`}`);
  }

  return result.result;
}

async function sendPhoto(token, chatId, filename, content, caption = "") {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("photo", new Blob([content], { type: "image/png" }), filename);
  if (caption) {
    form.append("caption", caption);
  }

  const response = await fetch(`${API_BASE_URL}/bot${token}/sendPhoto`, {
    method: "POST",
    body: form,
  });

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Telegram API sendPhoto returned an invalid response (HTTP ${response.status}).`);
  }

  if (!response.ok || !result.ok) {
    throw new Error(`Telegram API sendPhoto failed: ${result.description || `HTTP ${response.status}`}`);
  }

  return result.result;
}

module.exports = { sendDocument, sendPhoto, sendReply, telegramRequest };
