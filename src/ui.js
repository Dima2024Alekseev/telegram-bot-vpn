const { REVIEWS_PER_PAGE, USERS_PER_PAGE } = require("./config");

function mainKeyboard(isAdmin = false) {
  const keyboard = [
    [{ text: "Тарифы" }],
    [{ text: "Подключить VPN" }],
    [{ text: "Поддержка" }],
    [{ text: "Оставить отзыв" }],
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

function adminKeyboard() {
  return {
    keyboard: [
      [{ text: "Массовая рассылка" }],
      [{ text: "Список пользователей" }],
      [{ text: "Активные подписки" }],
      [{ text: "Отзывы" }],
      [{ text: "Назад" }],
    ],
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
        text: `Доступные команды:\n/start — открыть меню\n/plans — информация о тарифах\n/connect — подключение VPN\n/support — связь с поддержкой\n/review — оставить отзыв\n/cancel — отменить текущее действие${isAdmin ? "\n/admin — панель администратора" : ""}`,
        reply_markup: mainKeyboard(isAdmin),
      };
    case "/admin":
    case "панель администратора":
      return {
        text: isAdmin
          ? "Панель администратора.\nВыберите массовую рассылку, список пользователей, активные подписки или отзывы. Для возврата в главное меню нажмите «Назад».\nДля ответа в поддержку используйте Reply на сообщении пользователя."
          : "У вас нет доступа к панели администратора.",
        reply_markup: isAdmin ? adminKeyboard() : mainKeyboard(false),
      };
    case "назад":
      return {
        text: "Главное меню.",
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

function formatUserList(users, page = 1, activeOnly = false) {
  const matchingUsers = [...users.values()]
    .filter((user) => !activeOnly || user.subscriptionActive)
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  const pageCount = Math.max(1, Math.ceil(matchingUsers.length / USERS_PER_PAGE));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const pageUsers = matchingUsers.slice((safePage - 1) * USERS_PER_PAGE, safePage * USERS_PER_PAGE);
  const heading = activeOnly ? "Пользователи с активной подпиской" : "Пользователи бота";
  const lines = pageUsers.map((user, index) => {
    const name = escapeHtml(cleanUserText([user.firstName, user.lastName].filter(Boolean).join(" "), 32) || "Без имени");
    const username = user.username ? `@${escapeHtml(cleanUserText(user.username, 24))}` : "не указан";
    const subscription = user.subscriptionActive ? "✅ Активна" : "❌ Не активна";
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
  keyboard.push([{ text: "В меню админа" }]);
  return { keyboard, resize_keyboard: true, is_persistent: true };
}

function broadcastKeyboard() {
  return {
    keyboard: [
      [{ text: "Подтвердить рассылку" }, { text: "Отмена" }],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

function parsePage(text) {
  const normalizedText = text.trim().toLowerCase();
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
  formatReviewList,
  formatUserList,
  getReply,
  getReviewContentType,
  mainKeyboard,
  parsePage,
  setSubscription,
  userListKeyboard,
};
