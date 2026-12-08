const {
  REVIEWS_PATH,
  SUPPORT_STATE_PATH,
  TRIAL_ACCOUNT_RETENTION_MS,
  TRIAL_DURATION_MS,
  USERS_PATH,
  getPaymentUrl,
} = require("./config");
const QRCode = require("qrcode");
const {
  adminKeyboard,
  broadcastKeyboard,
  exportReportsKeyboard,
  findPlanByButtonText,
  formatReviewList,
  formatUserList,
  getReply,
  getReviewContentType,
  isTrialActive,
  mainKeyboard,
  normalizeButtonText,
  paymentKeyboard,
  parsePage,
  setSubscription,
  userListKeyboard,
} = require("./ui");
const {
  hasTrialClaim,
  recordTrialClaim,
  saveReviews,
  saveSupportState,
  registerUser,
  saveUsers,
} = require("./storage");
const { sendDocument, sendPhoto, telegramRequest, sendReply } = require("./telegram");
const { broadcastMessage } = require("./broadcast");
const { createReviewsXlsx, createUsersXlsx } = require("./reports");
const { createTrialSubscription } = require("./xui");

async function sendSubscriptionDetails(token, chatId, subscriptionUrl) {
  await sendReply(token, chatId, {
    text: `Данную ссылку скопируйте в буфер обмена и вставьте в приложение Happ, Incy, V2toRay или Karing:\n\n${subscriptionUrl}`,
    reply_markup: mainKeyboard(false),
  });

  try {
    const qrCode = await QRCode.toBuffer(subscriptionUrl, {
      type: "png",
      errorCorrectionLevel: "M",
      margin: 2,
      width: 512,
    });
    await sendPhoto(token, chatId, "vpn-subscription-qr.png", qrCode, "QR-код ссылки подписки");
  } catch (error) {
    console.error("Failed to send VPN subscription QR code:", error.message);
  }
}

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
  const normalizedText = normalizeButtonText(text);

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

  if (!isAdmin && normalizedText === "назад") {
    state.supportChatIds.delete(String(chatId));
    state.pendingReviews.delete(String(chatId));
    saveSupportState(state, statePath);
    await sendReply(token, chatId, {
      text: "Главное меню.",
      reply_markup: mainKeyboard(false),
    });
    return;
  }

  const selectedPlan = isAdmin ? undefined : findPlanByButtonText(text);
  if (selectedPlan) {
    state.supportChatIds.delete(String(chatId));
    state.pendingReviews.delete(String(chatId));
    saveSupportState(state, statePath);
    const paymentUrl = getPaymentUrl(selectedPlan);
    await sendReply(token, chatId, paymentUrl
      ? {
          text: `Вы выбрали тариф «${selectedPlan.title}» за ${selectedPlan.price} рублей.`,
          reply_markup: paymentKeyboard(paymentUrl),
        }
      : {
          text: `Вы выбрали тариф «${selectedPlan.title}» за ${selectedPlan.price} рублей, но ссылка на оплату пока не настроена. Напишите в поддержку.`,
          reply_markup: mainKeyboard(false),
        });
    return;
  }

  if (!isAdmin && normalizedText === "пробный период — 1 час") {
    const user = users.get(senderId);
    if (user.trialStartedAt || hasTrialClaim(senderId, usersPath)) {
      const active = isTrialActive(user);
      if (active && user.vpnSubscriptionUrl) {
        await sendSubscriptionDetails(token, chatId, user.vpnSubscriptionUrl);
      } else {
        await sendReply(token, chatId, {
          text: user.trialStartedAt
            ? active
              ? `Пробный период уже активирован и действует до ${new Date(user.trialExpiresAt).toLocaleString("ru-RU")}.`
              : `Пробный период завершился${user.trialExpiresAt ? ` ${new Date(user.trialExpiresAt).toLocaleString("ru-RU")}` : ""}. Он доступен один раз на пользователя. Чтобы продолжить пользоваться VPN, выберите тариф в разделе «Тарифы».`
            : "Вы уже использовали пробный период. Повторно он недоступен. Чтобы подключить VPN, выберите тариф в разделе «Тарифы».",
          reply_markup: mainKeyboard(false),
        });
      }
      return;
    }

    const startedAt = new Date();
    const expiresAt = new Date(startedAt.getTime() + TRIAL_DURATION_MS).toISOString();
    let subscription;
    try {
      subscription = await createTrialSubscription(user, expiresAt);
    } catch (error) {
      console.error(`Failed to provision 3x-ui trial for user ${senderId}:`, error.message);
      await sendReply(token, chatId, {
        text: "Не удалось выдать пробный доступ. Попробуйте позже или обратитесь в поддержку. Пробный период пока не использован.",
        reply_markup: mainKeyboard(false),
      });
      return;
    }
    recordTrialClaim(senderId, startedAt.toISOString(), usersPath);
    user.trialStartedAt = startedAt.toISOString();
    user.trialExpiresAt = expiresAt;
    user.trialExpiryNotifiedAt = null;
    user.vpnClientId = subscription.clientId;
    user.vpnSubscriptionUrl = subscription.subscriptionUrl;
    saveUsers(users, usersPath);
    state.supportChatIds.delete(String(chatId));
    state.pendingReviews.delete(String(chatId));
    saveSupportState(state, statePath);
    await sendReply(token, chatId, {
      text: `Пробный период на 1 час активирован до ${new Date(user.trialExpiresAt).toLocaleString("ru-RU")}!`,
      reply_markup: mainKeyboard(false),
    });
    await sendSubscriptionDetails(token, chatId, user.vpnSubscriptionUrl);
    return;
  }

  if (!isAdmin && ["/connect", "подключить vpn"].includes(normalizedText)) {
    const user = users.get(senderId);
    const hasActiveTrial = user?.vpnSubscriptionUrl && isTrialActive(user);
    if (hasActiveTrial) {
      await sendSubscriptionDetails(token, chatId, user.vpnSubscriptionUrl);
    } else {
      await sendReply(token, chatId, {
        text: user?.trialStartedAt
          ? `Пробный период завершился${user.trialExpiresAt ? ` ${new Date(user.trialExpiresAt).toLocaleString("ru-RU")}` : ""}. Чтобы продолжить пользоваться VPN, выберите тариф в разделе «Тарифы».`
          : "Активной VPN-подписки нет. Получите доступ через кнопку «Пробный период — 1 час» или обратитесь в поддержку.",
        reply_markup: mainKeyboard(false),
      });
    }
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
      text: "Панель администратора.",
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

  if (isAdmin && ["выгрузить отчёты", "выгрузить отчеты"].includes(normalizedText)) {
    state.adminViews.set(senderId, { viewType: "exports" });
    saveSupportState(state, statePath);
    await sendReply(token, chatId, {
      text: "Выберите, какой отчёт выгрузить.",
      reply_markup: exportReportsKeyboard(),
    });
    return;
  }

  if (isAdmin && ["выгрузить пользователей", "/export_users"].includes(normalizedText)) {
    try {
      await sendDocument(token, chatId, "users.xlsx", createUsersXlsx(users));
      await sendReply(token, chatId, {
        text: `Отчёт по пользователям отправлен. Записей: ${users.size}.`,
        reply_markup: exportReportsKeyboard(),
      });
    } catch (error) {
      console.error("Failed to export users report:", error.message);
      await sendReply(token, chatId, {
        text: "Не удалось сформировать или отправить отчёт по пользователям. Попробуйте позже.",
        reply_markup: exportReportsKeyboard(),
      });
    }
    return;
  }

  if (isAdmin && ["выгрузить отзывы", "/export_reviews"].includes(normalizedText)) {
    try {
      await sendDocument(token, chatId, "reviews.xlsx", createReviewsXlsx(reviews));
      await sendReply(token, chatId, {
        text: `Отчёт по отзывам отправлен. Записей: ${reviews.length}.`,
        reply_markup: exportReportsKeyboard(),
      });
    } catch (error) {
      console.error("Failed to export reviews report:", error.message);
      await sendReply(token, chatId, {
        text: "Не удалось сформировать или отправить отчёт по отзывам. Попробуйте позже.",
        reply_markup: exportReportsKeyboard(),
      });
    }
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

  if (isAdmin && ["предыдущая", "следующая"].includes(normalizedText)) {
    const currentView = state.adminViews.get(senderId);
    if (!currentView) {
      await sendReply(token, chatId, {
        text: "Сначала откройте список пользователей или активных подписок.",
        reply_markup: adminKeyboard(),
      });
      return;
    }

    const direction = normalizedText === "следующая" ? 1 : -1;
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

async function notifyExpiredTrials(token, users, usersPath = USERS_PATH, now = Date.now()) {
  let changed = false;
  let notified = 0;

  for (const user of users.values()) {
    const expiresAt = Date.parse(user.trialExpiresAt || "");
    if (
      !user.trialStartedAt
      || !Number.isFinite(expiresAt)
      || expiresAt > now
      || user.trialExpiryNotifiedAt
      || user.subscriptionActive
      || user.blocked
    ) {
      continue;
    }

    try {
      await sendReply(token, Number(user.chatId), {
        text: `Ваш пробный период завершился ${new Date(expiresAt).toLocaleString("ru-RU")}. Чтобы продолжить пользоваться VPN, выберите тариф в разделе «Тарифы».`,
        reply_markup: mainKeyboard(false),
      });
      user.trialExpiryNotifiedAt = new Date(now).toISOString();
      changed = true;
      notified += 1;
    } catch (error) {
      if (/403|blocked|deactivated|chat not found/i.test(error.message)) {
        user.blocked = true;
        changed = true;
      }
      console.error(`Failed to notify user ${user.id} about trial expiration:`, error.message);
    }
  }

  if (changed) {
    saveUsers(users, usersPath);
  }
  return notified;
}

function cleanupExpiredTrialUsers(users, usersPath = USERS_PATH, now = Date.now()) {
  const cleanupBefore = now - TRIAL_ACCOUNT_RETENTION_MS;
  let removed = 0;

  for (const [userId, user] of users) {
    const expiresAt = Date.parse(user.trialExpiresAt || "");
    if (
      user.trialStartedAt
      && !user.subscriptionActive
      && Number.isFinite(expiresAt)
      && expiresAt <= cleanupBefore
    ) {
      users.delete(userId);
      removed += 1;
    }
  }

  if (removed > 0) {
    saveUsers(users, usersPath);
  }
  return removed;
}

module.exports = { cleanupExpiredTrialUsers, handleUpdate, notifyExpiredTrials };
