const { REVIEWS_PATH, SUPPORT_STATE_PATH, USERS_PATH } = require("./config");
const {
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
} = require("./ui");
const { saveReviews, saveSupportState, registerUser, saveUsers } = require("./storage");
const { telegramRequest, sendReply } = require("./telegram");
const { broadcastMessage } = require("./broadcast");

async function handleUpdate(
  token,
  update,
  adminIds,
  state,
  statePath = SUPPORT_STATE_PATH,
  users = new Map(),
  usersPath = USERS_PATH,
  reviews = [],
  reviewsPath = REVIEWS_PATH,
) {
  state.adminViews ||= new Map();
  state.pendingBroadcasts ||= new Map();
  state.pendingReviews ||= new Set();

  const message = update.message;
  if (!message || message.chat?.type !== "private" || message.from?.id === undefined) {
    return;
  }

  const senderId = String(message.from.id);
  const chatId = message.chat.id;
  const isAdmin = adminIds.has(senderId);
  const text = message.text || "";
  const normalizedText = text.trim().toLowerCase();

  if (!isAdmin) {
    registerUser(users, message);
    saveUsers(users, usersPath);
  }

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
    state.pendingReviews.delete(String(chatId));
    if (isAdmin) {
      state.pendingBroadcasts.delete(senderId);
    }
    saveSupportState(state, statePath);
    await sendReply(token, chatId, {
      text: "Вы вышли из режима поддержки.",
      reply_markup: isAdmin ? adminKeyboard() : mainKeyboard(false),
    });
    return;
  }

  if (!isAdmin && (normalizedText === "/review" || normalizedText === "оставить отзыв")) {
    state.supportChatIds.delete(String(chatId));
    state.pendingReviews.add(String(chatId));
    saveSupportState(state, statePath);
    await sendReply(token, chatId, getReply(text, false));
    return;
  }

  if (!isAdmin && state.pendingReviews.has(String(chatId))) {
    if (
      normalizedText.startsWith("/")
      || ["тарифы", "подключить vpn", "поддержка"].includes(normalizedText)
    ) {
      state.pendingReviews.delete(String(chatId));
      saveSupportState(state, statePath);
    } else {
      state.pendingReviews.delete(String(chatId));
      saveSupportState(state, statePath);
      reviews.push({
        userId: senderId,
        username: message.from.username || "",
        name: [message.from.first_name, message.from.last_name].filter(Boolean).join(" "),
        text: message.text || message.caption || "",
        contentType: getReviewContentType(message),
        createdAt: new Date().toISOString(),
      });
      saveReviews(reviews, reviewsPath);
      let delivered = 0;
      for (const adminId of adminIds) {
        try {
          await sendReply(token, Number(adminId), {
            text: `Новый отзыв от пользователя ${senderId}${message.from.username ? ` (@${message.from.username})` : ""}:`,
          });
          await telegramRequest(token, "copyMessage", {
            chat_id: Number(adminId),
            from_chat_id: chatId,
            message_id: message.message_id,
          });
          delivered += 1;
        } catch (error) {
          console.error(`Failed to deliver review to administrator ${adminId}:`, error.message);
        }
      }

      await sendReply(token, chatId, delivered === adminIds.size
        ? { text: "Спасибо за отзыв! Он сохранён и отправлен администраторам.", reply_markup: mainKeyboard(false) }
        : delivered > 0
          ? { text: "Спасибо! Отзыв сохранён, но доставлен не всем администраторам.", reply_markup: mainKeyboard(false) }
          : { text: "Отзыв сохранён, но уведомить администраторов не удалось.", reply_markup: mainKeyboard(false) });
      return;
    }
  }

  if (isAdmin && normalizedText === "назад") {
    state.pendingBroadcasts.delete(senderId);
    saveSupportState(state, statePath);
    await sendReply(token, chatId, {
      text: "Главное меню.",
      reply_markup: mainKeyboard(true),
    });
    return;
  }

  if (isAdmin && normalizedText === "в меню админа") {
    state.adminViews.delete(senderId);
    saveSupportState(state, statePath);
    await sendReply(token, chatId, {
      text: "Панель администратора.",
      reply_markup: adminKeyboard(),
    });
    return;
  }

  if (isAdmin && state.pendingBroadcasts.has(senderId)) {
    const pending = state.pendingBroadcasts.get(senderId);
    if (pending.phase === "awaiting_message") {
      state.pendingBroadcasts.set(senderId, {
        phase: "confirm",
        chatId: String(chatId),
        messageId: message.message_id,
      });
      saveSupportState(state, statePath);
      await sendReply(token, chatId, {
        text: `Черновик рассылки готов. Получателей: ${[...users.values()].filter((user) => !user.blocked && !adminIds.has(String(user.id))).length}. Отправить это сообщение всем пользователям?`,
        reply_markup: broadcastKeyboard(),
      });
      return;
    }

    if (normalizedText === "отмена") {
      state.pendingBroadcasts.delete(senderId);
      saveSupportState(state, statePath);
      await sendReply(token, chatId, {
        text: "Рассылка отменена.",
        reply_markup: adminKeyboard(),
      });
      return;
    }

    if (normalizedText === "подтвердить рассылку") {
      state.pendingBroadcasts.delete(senderId);
      saveSupportState(state, statePath);
      const result = await broadcastMessage(
        token,
        Number(pending.chatId),
        pending.messageId,
        users,
        adminIds,
        usersPath,
      );
      await sendReply(token, chatId, {
        text: `Рассылка завершена.\nДоставлено: ${result.delivered} из ${result.total}.\nОшибок: ${result.failed}.`,
        reply_markup: adminKeyboard(),
      });
      return;
    }

    await sendReply(token, chatId, {
      text: "Подтвердите рассылку кнопкой или отмените её.",
      reply_markup: broadcastKeyboard(),
    });
    return;
  }

  if (isAdmin && (normalizedText === "массовая рассылка" || normalizedText === "рассылка всем" || normalizedText === "/broadcast")) {
    state.pendingBroadcasts.set(senderId, { phase: "awaiting_message" });
    saveSupportState(state, statePath);
    await sendReply(token, chatId, {
      text: "Отправьте следующим сообщением текст, фото, видео или другой материал для рассылки. Для отмены отправьте /cancel.",
      reply_markup: adminKeyboard(),
    });
    return;
  }

  if (isAdmin && (
    normalizedText === "список пользователей"
    || normalizedText.startsWith("/users")
    || normalizedText === "активные подписки"
    || normalizedText.startsWith("/subscriptions")
  )) {
    const activeOnly = normalizedText === "активные подписки" || normalizedText.startsWith("/subscriptions");
    const page = parsePage(text);
    if (page === null) {
      await sendReply(token, chatId, {
        text: "Номер страницы должен быть положительным числом.",
        reply_markup: adminKeyboard(),
      });
      return;
    }

    state.adminViews.set(senderId, { activeOnly, page });
    saveSupportState(state, statePath);
    const result = formatUserList(users, page, activeOnly);
    await sendReply(token, chatId, {
      text: result.text,
      parse_mode: "HTML",
      reply_markup: userListKeyboard(result.page, result.pageCount),
    });
    return;
  }

  if (isAdmin && (normalizedText === "отзывы" || normalizedText.startsWith("/reviews"))) {
    const page = parsePage(text);
    if (page === null) {
      await sendReply(token, chatId, {
        text: "Номер страницы должен быть положительным числом.",
        reply_markup: adminKeyboard(),
      });
      return;
    }

    state.adminViews.set(senderId, { viewType: "reviews", page });
    saveSupportState(state, statePath);
    const result = formatReviewList(reviews, page);
    await sendReply(token, chatId, {
      text: result.text,
      parse_mode: "HTML",
      reply_markup: userListKeyboard(result.page, result.pageCount),
    });
    return;
  }

  if (isAdmin && ["⬅️ предыдущая", "следующая ➡️"].includes(normalizedText)) {
    const currentView = state.adminViews.get(senderId);
    if (!currentView) {
      await sendReply(token, chatId, {
        text: "Сначала откройте список пользователей или активных подписок.",
        reply_markup: adminKeyboard(),
      });
      return;
    }

    const direction = normalizedText === "следующая ➡️" ? 1 : -1;
    const result = currentView.viewType === "reviews"
      ? formatReviewList(reviews, currentView.page + direction)
      : formatUserList(users, currentView.page + direction, currentView.activeOnly);
    state.adminViews.set(senderId, { ...currentView, page: result.page });
    saveSupportState(state, statePath);
    await sendReply(token, chatId, {
      text: result.text,
      parse_mode: "HTML",
      reply_markup: userListKeyboard(result.page, result.pageCount),
    });
    return;
  }

  if (isAdmin && normalizedText.startsWith("/subscription")) {
    const [, userId, status] = text.trim().split(/\s+/);
    if (!userId || !["on", "off"].includes((status || "").toLowerCase())) {
      await sendReply(token, chatId, {
        text: "Использование: /subscription USER_ID on|off",
        reply_markup: adminKeyboard(),
      });
      return;
    }
    const active = status.toLowerCase() === "on";
    if (!setSubscription(users, userId, active)) {
      await sendReply(token, chatId, {
        text: "Пользователь не найден. Он должен сначала запустить бота.",
        reply_markup: adminKeyboard(),
      });
      return;
    }
    saveUsers(users, usersPath);
    await sendReply(token, chatId, {
      text: `Подписка пользователя ${userId}: ${active ? "активна" : "не активна"}.`,
      reply_markup: adminKeyboard(),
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

  if (
    !isAdmin
    && state.supportChatIds.has(String(chatId))
    && ["тарифы", "подключить vpn", "назад"].includes(normalizedText)
  ) {
    state.supportChatIds.delete(String(chatId));
    saveSupportState(state, statePath);
    await sendReply(token, chatId, getReply(text, false));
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

module.exports = { handleUpdate };
