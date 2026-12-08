const { REVIEWS_PER_PAGE, USERS_PER_PAGE, VPN_PLANS } = require("./config");

function mainKeyboard(isAdmin = false) {
  if (isAdmin) {
    return adminKeyboard();
  }

  const buttons = [
    "💳 Тарифы",
    "🔐 Подключить VPN",
    "💬 Поддержка",
    "⭐ Оставить отзыв",
    "🎁 Пробный период — 1 час",
  ];
  return {
    keyboard: buttonRows(buttons),
    resize_keyboard: true,
    is_persistent: true,
  };
}

function adminKeyboard() {
  return {
    keyboard: buttonRows([
      "📣 Массовая рассылка",
      "👥 Список пользователей",
      "✅ Активные подписки",
      "⭐ Отзывы",
      "📊 Выгрузить отчёты",
    ]),
    resize_keyboard: true,
    is_persistent: true,
  };
}

function exportReportsKeyboard() {
  return {
    keyboard: [
      [{ text: "👥 Выгрузить пользователей" }, { text: "⭐ Выгрузить отзывы" }],
      [{ text: "↩️ В меню админа" }],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

function tariffsKeyboard() {
  return {
    keyboard: [
      [{ text: VPN_PLANS[0].label }, { text: VPN_PLANS[1].label }],
      [{ text: VPN_PLANS[2].label }, { text: VPN_PLANS[3].label }],
      [{ text: "↩️ Назад" }],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

function paymentKeyboard(paymentUrl) {
  return {
    inline_keyboard: [[{ text: "💳 Перейти к оплате", url: paymentUrl }]],
  };
}

function buttonRows(labels) {
  const rows = [];
  for (let index = 0; index < labels.length; index += 2) {
    rows.push(labels.slice(index, index + 2).map((text) => ({ text })));
  }
  return rows;
}

function getReply(text, isAdmin = false) {
  const normalizedText = normalizeButtonText(text);
  const command = normalizedText.split(/\s+/, 1)[0].split("@", 1)[0];
  const selection = command.startsWith("/") ? command : normalizedText;

  switch (selection) {
    case "/start":
      return {
        text: isAdmin
          ? "Панель администратора. Выберите нужное действие:"
          : "Здравствуйте! Это бот VPN-сервиса. Выберите нужный раздел:",
        reply_markup: mainKeyboard(isAdmin),
      };
    case "/help":
      return {
        text: `Доступные команды:\n/start — открыть меню\n/plans — информация о тарифах\n/connect — подключение VPN\n/support — связь с поддержкой\n/review — оставить отзыв\n/cancel — отменить текущее действие${isAdmin ? "\n/admin — панель администратора" : ""}`,
        reply_markup: mainKeyboard(isAdmin),
      };
    case "/admin":
    case "панель администратора":
      return {
        text: isAdmin
          ? "Панель администратора.\nВыберите массовую рассылку, список пользователей, активные подписки, отзывы или выгрузку отчётов. Для возврата к панели отправьте /admin.\nДля ответа в поддержку используйте Reply на сообщении пользователя."
          : "У вас нет доступа к панели администратора.",
        reply_markup: isAdmin ? adminKeyboard() : mainKeyboard(false),
      };
    case "назад":
      return {
        text: isAdmin ? "Панель администратора." : "Главное меню.",
        reply_markup: mainKeyboard(isAdmin),
      };
    case "/plans":
    case "тарифы":
      return {
        text: "💳 Выберите тариф VPN:",
        reply_markup: tariffsKeyboard(),
      };
    case "/connect":
    case "подключить vpn":
      return {
        text: "Активной VPN-подписки нет. Получите доступ через кнопку «Пробный период — 1 час» или обратитесь в поддержку.",
        reply_markup: mainKeyboard(isAdmin),
      };
    case "/support":
    case "поддержка":
      return {
        text: "Напишите сообщение для поддержки — его получат оба администратора. Чтобы выйти из поддержки, отправьте /cancel.",
        reply_markup: mainKeyboard(isAdmin),
      };
    case "/review":
    case "оставить отзыв":
      return {
        text: "Напишите отзыв о сервисе следующим сообщением. Отзыв увидят администраторы. Для отмены отправьте /cancel.",
        reply_markup: mainKeyboard(isAdmin),
      };
    default:
      return {
        text: "Не понял запрос. Выберите раздел в меню или отправьте /help.",
        reply_markup: mainKeyboard(isAdmin),
      };
  }
}

function findPlanByButtonText(text) {
  const normalizedText = normalizeButtonText(text);
  return VPN_PLANS.find((plan) => normalizeButtonText(plan.label) === normalizedText);
}

function normalizeButtonText(text) {
  return String(text).replace(/\p{Extended_Pictographic}|\uFE0F/gu, "").trim().toLowerCase();
}

function cleanUserText(value, maxLength = 60) {
  return String(value || "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function getReviewContentType(message) {
  if (message.photo) return "фото";
  if (message.video) return "видео";
  if (message.document) return "документ";
  if (message.voice) return "голосовое сообщение";
  if (message.audio) return "аудио";
  if (message.video_note) return "видеосообщение";
  if (message.sticker) return "стикер";
  return "сообщение";
}

function setSubscription(users, userId, active) {
  const user = users.get(String(userId));
  if (!user) {
    return false;
  }
  user.subscriptionActive = active;
  user.subscriptionUpdatedAt = new Date().toISOString();
  return true;
}

function isTrialActive(user, now = Date.now()) {
  const expiresAt = Date.parse(user.trialExpiresAt || "");
  return Number.isFinite(expiresAt) && expiresAt > now;
}

function formatUserList(users, page = 1, activeOnly = false) {
  const matchingUsers = [...users.values()]
    .filter((user) => !activeOnly || user.subscriptionActive || isTrialActive(user))
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  const pageCount = Math.max(1, Math.ceil(matchingUsers.length / USERS_PER_PAGE));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const pageUsers = matchingUsers.slice((safePage - 1) * USERS_PER_PAGE, safePage * USERS_PER_PAGE);
  const heading = activeOnly
    ? "Пользователи с активной подпиской или пробным периодом"
    : "Пользователи бота";
  const lines = pageUsers.map((user, index) => {
    const name = escapeHtml(cleanUserText([user.firstName, user.lastName].filter(Boolean).join(" "), 32) || "Без имени");
    const username = user.username ? `@${escapeHtml(cleanUserText(user.username, 24))}` : "не указан";
    const subscription = user.subscriptionActive
      ? "✅ Активна"
      : isTrialActive(user)
        ? `🎁 Пробный период до ${escapeHtml(new Date(user.trialExpiresAt).toLocaleString("ru-RU"))}`
        : "❌ Не активна";
    const contactStatus = user.blocked ? "\n   └ Бот заблокирован" : "";
    return `<b>${(safePage - 1) * USERS_PER_PAGE + index + 1}. ${name}</b>\n   ├ ${username}\n   ├ ID: <code>${escapeHtml(user.id)}</code>\n   └ Подписка: ${subscription}${contactStatus}`;
  });

  return {
    text: `<b>${heading}</b>\nВсего: <b>${matchingUsers.length}</b> · Страница <b>${safePage}/${pageCount}</b>${lines.length ? `\n\n${lines.join("\n\n")}` : "\n\nПока никого нет."}`,
    total: matchingUsers.length,
    page: safePage,
    pageCount,
  };
}

function formatReviewList(reviews, page = 1) {
  const sortedReviews = [...reviews].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const pageCount = Math.max(1, Math.ceil(sortedReviews.length / REVIEWS_PER_PAGE));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const pageReviews = sortedReviews.slice(
    (safePage - 1) * REVIEWS_PER_PAGE,
    safePage * REVIEWS_PER_PAGE,
  );
  const entries = pageReviews.map((review, index) => {
    const number = (safePage - 1) * REVIEWS_PER_PAGE + index + 1;
    const name = escapeHtml(cleanUserText(review.name, 32) || "Без имени");
    const username = review.username
      ? `@${escapeHtml(cleanUserText(review.username, 24))}`
      : "не указан";
    const date = escapeHtml(new Date(review.createdAt).toLocaleString("ru-RU", {
      dateStyle: "short",
      timeStyle: "short",
      timeZone: "UTC",
    }));
    const text = review.text
      ? escapeHtml(cleanUserText(review.text, 100))
      : `Вложение: ${escapeHtml(review.contentType || "медиа")}`;
    const truncated = review.text && review.text.length > 100 ? "…" : "";
    return `<b>${number}. ${name}</b> · ${date}\n   ├ ${username} · ID: <code>${escapeHtml(review.userId)}</code>\n   └ ${text}${truncated}`;
  });

  return {
    text: `<b>Отзывы пользователей</b>\nВсего: <b>${sortedReviews.length}</b> · Страница <b>${safePage}/${pageCount}</b>${entries.length ? `\n\n${entries.join("\n\n")}` : "\n\nПока отзывов нет."}`,
    total: sortedReviews.length,
    page: safePage,
    pageCount,
  };
}

function userListKeyboard(page, pageCount) {
  const controls = [];
  if (page > 1) {
    controls.push({ text: "⬅️ Предыдущая" });
  }
  if (page < pageCount) {
    controls.push({ text: "Следующая ➡️" });
  }

  const keyboard = [];
  if (controls.length) {
    keyboard.push(controls);
  }
  keyboard.push([{ text: "↩️ В меню админа" }]);
  return { keyboard, resize_keyboard: true, is_persistent: true };
}

function broadcastKeyboard() {
  return {
    keyboard: [
      [{ text: "✅ Подтвердить рассылку" }, { text: "❌ Отмена" }],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

function parsePage(text) {
  const normalizedText = normalizeButtonText(text);
  if (
    normalizedText === "список пользователей"
    || normalizedText === "активные подписки"
    || normalizedText === "/users"
    || normalizedText === "/subscriptions"
    || normalizedText === "отзывы"
    || normalizedText === "/reviews"
  ) {
    return 1;
  }
  const value = text.trim().split(/\s+/)[1] || "1";
  return /^\d+$/.test(value) && Number(value) > 0 ? Number(value) : null;
}

module.exports = {
  adminKeyboard,
  broadcastKeyboard,
  exportReportsKeyboard,
  formatReviewList,
  formatUserList,
  findPlanByButtonText,
  getReply,
  getReviewContentType,
  isTrialActive,
  mainKeyboard,
  normalizeButtonText,
  paymentKeyboard,
  parsePage,
  setSubscription,
  tariffsKeyboard,
  userListKeyboard,
};
