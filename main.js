const fs = require("node:fs");
const path = require("node:path");

const API_BASE_URL = "https://api.telegram.org";
const POLL_RETRY_DELAY_MS = 3000;
const SUPPORT_STATE_PATH = path.join(__dirname, "support-state.json");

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

function mainKeyboard(isAdmin = false) {
  const keyboard = [
    [{ text: "Тарифы" }],
    [{ text: "Подключить VPN" }],
    [{ text: "Поддержка" }],
  ];
  if (isAdmin) {
    keyboard.push([{ text: "Панель администратора" }]);
  }

  return {
    keyboard,
    resize_keyboard: true,
    is_persistent: true,
  };
}

function getReply(text, isAdmin = false) {
  const normalizedText = text.trim().toLowerCase();
  const command = normalizedText.split(/\s+/, 1)[0].split("@", 1)[0];
  const selection = command.startsWith("/") ? command : normalizedText;

  switch (selection) {
    case "/start":
      return {
        text: "Здравствуйте! Это бот VPN-сервиса. Выберите нужный раздел:",
        reply_markup: mainKeyboard(isAdmin),
      };
    case "/help":
      return {
        text: `Доступные команды:\n/start — открыть меню\n/plans — информация о тарифах\n/connect — подключение VPN\n/support — связь с поддержкой\n/cancel — выйти из режима поддержки${isAdmin ? "\n/admin — панель администратора" : ""}`,
        reply_markup: mainKeyboard(isAdmin),
      };
    case "/admin":
    case "панель администратора":
      return {
        text: isAdmin
          ? "Панель администратора. Чтобы ответить пользователю, ответьте на его скопированное сообщение (Reply)."
          : "У вас нет доступа к панели администратора.",
        reply_markup: mainKeyboard(isAdmin),
      };
    case "/plans":
    case "тарифы":
      return {
        text: "Тарифы пока не настроены. Актуальные условия можно уточнить в поддержке. Нажмите «Поддержка», чтобы написать администраторам.",
        reply_markup: mainKeyboard(isAdmin),
      };
    case "/connect":
    case "подключить vpn":
      return {
        text: "Автоматическая выдача VPN-конфигурации пока не подключена. Нажмите «Поддержка», чтобы узнать о подключении.",
        reply_markup: mainKeyboard(isAdmin),
      };
    case "/support":
    case "поддержка":
      return {
        text: "Напишите сообщение для поддержки — его получат оба администратора. Чтобы выйти из поддержки, отправьте /cancel.",
        reply_markup: mainKeyboard(isAdmin),
      };
    default:
      return {
        text: "Не понял запрос. Выберите раздел в меню или отправьте /help.",
        reply_markup: mainKeyboard(isAdmin),
      };
  }
}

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

function loadSupportState(filePath = SUPPORT_STATE_PATH) {
  try {
    const state = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!Array.isArray(state.routes) || !Array.isArray(state.supportChatIds)) {
      throw new Error("Invalid support state format.");
    }
    return {
      routes: new Map(state.routes),
      supportChatIds: new Set(state.supportChatIds.map(String)),
    };
  } catch (error) {
    if (error.code === "ENOENT") {
      return { routes: new Map(), supportChatIds: new Set() };
    }
    throw new Error(`Could not load support state: ${error.message}`);
  }
}

function saveSupportState(state, filePath = SUPPORT_STATE_PATH) {
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify({
    routes: [...state.routes],
    supportChatIds: [...state.supportChatIds],
  }), { mode: 0o600 });
  fs.renameSync(temporaryPath, filePath);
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

async function handleUpdate(token, update, adminIds, state, statePath = SUPPORT_STATE_PATH) {
  const message = update.message;
  if (!message || message.chat?.type !== "private" || message.from?.id === undefined) {
    return;
  }

  const senderId = String(message.from.id);
  const chatId = message.chat.id;
  const isAdmin = adminIds.has(senderId);
  const text = message.text || "";
  const normalizedText = text.trim().toLowerCase();

  if (isAdmin && message.reply_to_message) {
    const userChatId = state.routes.get(`${senderId}:${message.reply_to_message.message_id}`);
    if (userChatId !== undefined) {
      await telegramRequest(token, "copyMessage", {
        chat_id: userChatId,
        from_chat_id: chatId,
        message_id: message.message_id,
      });
      await sendReply(token, chatId, {
        text: "Ответ отправлен пользователю.",
        reply_markup: mainKeyboard(true),
      });
      return;
    }
  }

  if (normalizedText === "/cancel") {
    state.supportChatIds.delete(String(chatId));
    saveSupportState(state, statePath);
    await sendReply(token, chatId, {
      text: "Вы вышли из режима поддержки.",
      reply_markup: mainKeyboard(isAdmin),
    });
    return;
  }

  if (normalizedText === "/support" || normalizedText === "поддержка") {
    if (isAdmin) {
      await sendReply(token, chatId, {
        text: "Чтобы отвечать на обращения, откройте панель администратора.",
        reply_markup: mainKeyboard(true),
      });
      return;
    }
    state.supportChatIds.add(String(chatId));
    saveSupportState(state, statePath);
    await sendReply(token, chatId, getReply(text || "/support", false));
    return;
  }

  if (isAdmin && (normalizedText === "/admin" || normalizedText === "панель администратора")) {
    await sendReply(token, chatId, getReply(text, true));
    return;
  }

  if (message.text && normalizedText.startsWith("/")) {
    await sendReply(token, chatId, getReply(text, isAdmin));
    return;
  }

  if (!isAdmin && state.supportChatIds.has(String(chatId)) && message.message_id !== undefined) {
    const failures = [];
    for (const adminId of adminIds) {
      try {
        await sendReply(token, Number(adminId), {
          text: `Новое сообщение в поддержку от пользователя ${senderId}${message.from.username ? ` (@${message.from.username})` : ""}. Ответьте реплаем на следующее сообщение, чтобы написать пользователю.`,
        });
        const copied = await telegramRequest(token, "copyMessage", {
          chat_id: Number(adminId),
          from_chat_id: chatId,
          message_id: message.message_id,
        });
        state.routes.set(`${adminId}:${copied.message_id}`, chatId);
        saveSupportState(state, statePath);
      } catch (error) {
        failures.push(adminId);
        console.error(`Failed to deliver support message to administrator ${adminId}:`, error.message);
      }
    }

    await sendReply(token, chatId, failures.length === 0
      ? { text: "Сообщение отправлено администраторам. Ожидайте ответа.", reply_markup: mainKeyboard(false) }
      : {
          text: failures.length === adminIds.size
            ? "Не удалось доставить сообщение администраторам. Попробуйте позже."
            : "Сообщение доставлено не всем администраторам. Попробуйте позже.",
          reply_markup: mainKeyboard(false),
        });
    return;
  }

  if (message.text) {
    await sendReply(token, chatId, getReply(text, isAdmin));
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
  const adminIds = parseAdminIds();
  const state = loadSupportState();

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
          await handleUpdate(token, update, adminIds, state);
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

module.exports = { getReply, handleUpdate, loadEnvFile, loadSupportState, parseAdminIds };