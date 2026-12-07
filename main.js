const fs = require("node:fs");
const path = require("node:path");

const API_BASE_URL = "https://api.telegram.org";
const POLL_RETRY_DELAY_MS = 3000;

function loadEnvFile(filePath = path.join(__dirname, ".env")) {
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

const SUPPORT_USERNAME = (process.env.SUPPORT_USERNAME || "").replace(/^@/, "");

function supportKeyboard() {
  if (!SUPPORT_USERNAME) {
    return undefined;
  }

  return {
    inline_keyboard: [[{
      text: "Написать в поддержку",
      url: `https://t.me/${SUPPORT_USERNAME}`,
    }]],
  };
}

function mainKeyboard() {
  return {
    inline_keyboard: [
      [{ text: "Тарифы", callback_data: "plans" }],
      [{ text: "Подключить VPN", callback_data: "connect" }],
      [{ text: "Поддержка", callback_data: "support" }],
    ],
  };
}

function getReply(text) {
  const command = text.trim().split(/\s+/, 1)[0].split("@", 1)[0].toLowerCase();

  switch (command) {
    case "/start":
      return {
        text: "Здравствуйте! Это бот VPN-сервиса. Выберите нужный раздел:",
        reply_markup: mainKeyboard(),
      };
    case "/help":
      return {
        text: "Доступные команды:\n/start — открыть меню\n/plans — информация о тарифах\n/connect — подключение VPN\n/support — связь с поддержкой",
        reply_markup: mainKeyboard(),
      };
    case "/plans":
    case "тарифы":
      return {
        text: "Тарифы пока не настроены. Актуальные условия можно уточнить в поддержке.",
        reply_markup: supportKeyboard(),
      };
    case "/connect":
    case "подключить vpn":
      return {
        text: "Автоматическая выдача VPN-конфигурации пока не подключена. Напишите в поддержку, чтобы узнать о подключении.",
        reply_markup: supportKeyboard(),
      };
    case "/support":
    case "поддержка":
      return {
        text: SUPPORT_USERNAME
          ? "Свяжитесь с поддержкой по кнопке ниже."
          : "Поддержка пока не настроена. Владелец бота может указать её Telegram-имя в SUPPORT_USERNAME.",
        reply_markup: supportKeyboard(),
      };
    default:
      return {
        text: "Не понял запрос. Выберите раздел в меню или отправьте /help.",
        reply_markup: mainKeyboard(),
      };
  }
}

function getCallbackReply(data) {
  switch (data) {
    case "plans":
      return getReply("/plans");
    case "connect":
      return getReply("/connect");
    case "support":
      return getReply("/support");
    default:
      return getReply("");
  }
}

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
  if (reply.reply_markup) {
    payload.reply_markup = reply.reply_markup;
  }
  await telegramRequest(token, "sendMessage", payload);
}

async function handleUpdate(token, update) {
  if (update.callback_query) {
    const callback = update.callback_query;
    await telegramRequest(token, "answerCallbackQuery", { callback_query_id: callback.id });
    if (callback.message?.chat?.id !== undefined) {
      await sendReply(token, callback.message.chat.id, getCallbackReply(callback.data));
    }
    return;
  }

  const message = update.message;
  if (message?.text && message.chat?.id !== undefined) {
    await sendReply(token, message.chat.id, getReply(message.text));
  }
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function startBot() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    throw new Error("Set the TELEGRAM_BOT_TOKEN environment variable before starting the bot.");
  }

  const bot = await telegramRequest(token, "getMe", {});
  console.log(`Bot @${bot.username} is running.`);

  let offset = 0;
  while (true) {
    try {
      const updates = await telegramRequest(token, "getUpdates", {
        offset,
        timeout: 30,
        allowed_updates: ["message", "callback_query"],
      });

      for (const update of updates) {
        try {
          await handleUpdate(token, update);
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

if (require.main === module) {
  startBot().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { getReply, getCallbackReply, loadEnvFile };