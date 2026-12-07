const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { unzipSync } = require("fflate");
const {
  formatUserList,
  formatReviewList,
  createReviewsXlsx,
  createUsersXlsx,
  backupDatabase,
  getPaymentUrl,
  isTrialActive,
  VPN_PLANS,
  getReply,
  handleUpdate,
  loadEnvFile,
  loadSupportState,
  loadUsers,
  loadReviews,
  migrateLegacyJson,
  parseAdminIds,
  sendDocument,
  saveSupportState,
  saveUsers,
  saveReviews,
} = require("../main");

test("start command returns the main menu", () => {
  const reply = getReply("/start");
  assert.match(reply.text, /Здравствуйте/);
  assert.equal(reply.reply_markup.keyboard.length, 3);
  assert.deepEqual(reply.reply_markup.keyboard.map((row) => row.length), [2, 2, 1]);
  assert.equal(reply.reply_markup.resize_keyboard, true);
  assert.equal("inline_keyboard" in reply.reply_markup, false);
});

test("commands with a bot username are recognized", () => {
  assert.match(getReply("/help@sample_bot").text, /Доступные команды/);
});

test("connection flow does not claim that VPN access was issued", () => {
  assert.match(getReply("/connect").text, /пока не подключена/);
});

test("reply keyboard labels open their corresponding sections", () => {
  const keyboard = getReply("/start").reply_markup.keyboard.flat().map((button) => button.text);
  assert.deepEqual(keyboard, [
    "💳 Тарифы",
    "🔐 Подключить VPN",
    "💬 Поддержка",
    "⭐ Оставить отзыв",
    "🎁 Пробный период — 1 час",
  ]);
  const plans = getReply("💳 Тарифы");
  assert.match(plans.text, /Выберите тариф/);
  assert.deepEqual(plans.reply_markup.keyboard.flat().map((button) => button.text), VPN_PLANS.map((plan) => plan.label).concat("↩️ Назад"));
  assert.deepEqual(plans.reply_markup.keyboard.map((row) => row.length), [2, 2, 1]);
  assert.match(getReply("🔐 Подключить VPN").text, /VPN-конфигурации пока не подключена/);
  assert.match(getReply("💬 Поддержка").text, /оба администратора/);
  assert.match(getReply("⭐ Оставить отзыв").text, /Напишите отзыв/);
});

test("selecting a tariff returns its configured HTTPS payment link", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-plan-payment-test-"));
  const statePath = path.join(directory, "support-state.json");
  const originalFetch = global.fetch;
  const originalPaymentUrl = process.env.PAYMENT_URL_24_HOURS;
  const calls = [];
  t.after(() => {
    global.fetch = originalFetch;
    if (originalPaymentUrl === undefined) {
      delete process.env.PAYMENT_URL_24_HOURS;
    } else {
      process.env.PAYMENT_URL_24_HOURS = originalPaymentUrl;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  process.env.PAYMENT_URL_24_HOURS = "https://pay.example/checkout/24h";
  global.fetch = async (url, options) => {
    calls.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true, result: { message_id: calls.length } }) };
  };

  await handleUpdate(
    "test",
    {
      update_id: 1,
      message: {
        message_id: 1,
        from: { id: 123456 },
        chat: { id: 123456, type: "private" },
        text: VPN_PLANS[0].label,
      },
    },
    new Set(["111111", "222222"]),
    { routes: new Map(), supportChatIds: new Set(), pendingBroadcasts: new Map() },
    statePath,
    new Map(),
    statePath,
    [],
    statePath,
  );

  assert.match(calls[0].text, /24 часа.*50 рублей/);
  assert.deepEqual(calls[0].reply_markup.inline_keyboard, [[{
    text: "💳 Перейти к оплате",
    url: "https://pay.example/checkout/24h",
  }]]);
  assert.equal(getPaymentUrl(VPN_PLANS[0]), "https://pay.example/checkout/24h");
});

test("payment link configuration accepts HTTPS only", () => {
  const originalPaymentUrl = process.env.PAYMENT_URL_7_DAYS;
  try {
    process.env.PAYMENT_URL_7_DAYS = "http://pay.example/checkout";
    assert.throws(() => getPaymentUrl(VPN_PLANS[1]), /must use HTTPS/);
    process.env.PAYMENT_URL_7_DAYS = "not-a-url";
    assert.throws(() => getPaymentUrl(VPN_PLANS[1]), /valid HTTPS payment URL/);
  } finally {
    if (originalPaymentUrl === undefined) {
      delete process.env.PAYMENT_URL_7_DAYS;
    } else {
      process.env.PAYMENT_URL_7_DAYS = originalPaymentUrl;
    }
  }
});

test("selecting a tariff without a payment link tells the user to contact support", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-plan-unconfigured-test-"));
  const statePath = path.join(directory, "support-state.json");
  const originalFetch = global.fetch;
  const originalPaymentUrl = process.env.PAYMENT_URL_7_DAYS;
  let payload;
  t.after(() => {
    global.fetch = originalFetch;
    if (originalPaymentUrl === undefined) {
      delete process.env.PAYMENT_URL_7_DAYS;
    } else {
      process.env.PAYMENT_URL_7_DAYS = originalPaymentUrl;
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });
  delete process.env.PAYMENT_URL_7_DAYS;
  global.fetch = async (url, options) => {
    payload = JSON.parse(options.body);
    return { ok: true, json: async () => ({ ok: true, result: { message_id: 1 } }) };
  };

  await handleUpdate(
    "test",
    {
      update_id: 1,
      message: {
        message_id: 1,
        from: { id: 123456 },
        chat: { id: 123456, type: "private" },
        text: VPN_PLANS[1].label,
      },
    },
    new Set(["111111", "222222"]),
    { routes: new Map(), supportChatIds: new Set(), pendingBroadcasts: new Map() },
    statePath,
    new Map(),
    statePath,
    [],
    statePath,
  );

  assert.match(payload.text, /ссылка на оплату пока не настроена/);
  assert.match(payload.text, /напишите в поддержку/i);
  assert.equal(payload.reply_markup.inline_keyboard, undefined);
});

test("user can activate the one-hour trial only once and it is saved", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-trial-test-"));
  const statePath = path.join(directory, "support-state.json");
  const usersPath = path.join(directory, "users.json");
  const originalFetch = global.fetch;
  const calls = [];
  t.after(() => {
    global.fetch = originalFetch;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  global.fetch = async (url, options) => {
    calls.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ ok: true, result: { message_id: calls.length } }) };
  };
  const users = new Map();
  const state = { routes: new Map(), supportChatIds: new Set(), pendingBroadcasts: new Map() };
  const trialUpdate = (id) => ({
    update_id: id,
    message: {
      message_id: id,
      from: { id: 123456 },
      chat: { id: 123456, type: "private" },
      text: "🎁 Пробный период — 1 час",
    },
  });

  await handleUpdate(
    "test",
    trialUpdate(1),
    new Set(["111111", "222222"]),
    state,
    statePath,
    users,
    usersPath,
  );
  const startedAt = Date.parse(users.get("123456").trialStartedAt);
  const expiresAt = Date.parse(users.get("123456").trialExpiresAt);
  assert.equal(expiresAt - startedAt, 60 * 60 * 1000);
  assert.equal(isTrialActive(users.get("123456"), startedAt), true);
  assert.equal(isTrialActive(users.get("123456"), expiresAt), false);
  assert.equal(loadUsers(usersPath).get("123456").trialExpiresAt, users.get("123456").trialExpiresAt);
  assert.match(calls[0].text, /Пробный период на 1 час активирован/);
  assert.match(calls[0].text, /Автоматическая выдача VPN-конфигурации пока не подключена/);

  await handleUpdate(
    "test",
    trialUpdate(2),
    new Set(["111111", "222222"]),
    state,
    statePath,
    users,
    usersPath,
  );
  assert.match(calls[1].text, /уже активирован/);
  assert.equal(users.get("123456").trialStartedAt, new Date(startedAt).toISOString());
  assert.equal(formatUserList(users, 1, true).total, 1);
});

test("admin role is limited to the two configured Telegram IDs", () => {
  assert.deepEqual([...parseAdminIds("111111, 222222")], ["111111", "222222"]);
  assert.throws(() => parseAdminIds("111111"), /exactly two/);
  assert.throws(() => parseAdminIds("111111,111111"), /different/);
  assert.match(getReply("/admin", false).text, /нет доступа/);
  assert.match(getReply("/admin", true).text, /Панель администратора/);
  const adminStart = getReply("/start", true);
  assert.match(adminStart.text, /Панель администратора/);
  assert.deepEqual(adminStart.reply_markup.keyboard.map((row) => row.length), [2, 2, 1]);
  assert.deepEqual(adminStart.reply_markup.keyboard.flat().map((button) => button.text), [
    "📣 Массовая рассылка",
    "👥 Список пользователей",
    "✅ Активные подписки",
    "⭐ Отзывы",
    "📊 Выгрузить отчёты",
  ]);
});

test("admin panel is the admin home keyboard", () => {
  const panel = getReply("Панель администратора", true);
  assert.deepEqual(panel.reply_markup.keyboard.flat().map((button) => button.text), [
    "📣 Массовая рассылка",
    "👥 Список пользователей",
    "✅ Активные подписки",
    "⭐ Отзывы",
    "📊 Выгрузить отчёты",
  ]);
  assert.deepEqual(panel.reply_markup.keyboard.map((row) => row.length), [2, 2, 1]);
  const back = getReply("Назад", true);
  assert.equal(back.text, "Панель администратора.");
  assert.deepEqual(back.reply_markup, panel.reply_markup);
  assert.doesNotMatch(JSON.stringify(panel.reply_markup), /Тарифы|Подключить VPN|Поддержка|Оставить отзыв/);
});

test("admin menu and Back both show the admin keyboard", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-admin-menu-test-"));
  const statePath = path.join(directory, "support-state.json");
  const originalFetch = global.fetch;
  const calls = [];
  t.after(() => {
    global.fetch = originalFetch;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  global.fetch = async (url, options) => {
    const payload = JSON.parse(options.body);
    calls.push(payload);
    return { ok: true, json: async () => ({ ok: true, result: { message_id: calls.length } }) };
  };
  const admins = new Set(["111111", "222222"]);
  const state = { routes: new Map(), supportChatIds: new Set(), pendingBroadcasts: new Map() };
  const update = (id, text) => ({
    update_id: id,
    message: {
      message_id: id,
      from: { id: 111111 },
      chat: { id: 111111, type: "private" },
      text,
    },
  });

  await handleUpdate("test", update(1, "Панель администратора"), admins, state, statePath);
  assert.deepEqual(calls.at(-1).reply_markup.keyboard.flat().map((button) => button.text), [
    "📣 Массовая рассылка",
    "👥 Список пользователей",
    "✅ Активные подписки",
    "⭐ Отзывы",
    "📊 Выгрузить отчёты",
  ]);

  await handleUpdate("test", update(2, "Назад"), admins, state, statePath);
  assert.deepEqual(calls.at(-1).reply_markup.keyboard.flat().map((button) => button.text), [
    "📣 Массовая рассылка",
    "👥 Список пользователей",
    "✅ Активные подписки",
    "⭐ Отзывы",
    "📊 Выгрузить отчёты",
  ]);
  assert.doesNotMatch(JSON.stringify(calls.at(-1).reply_markup), /Тарифы|Подключить VPN|Поддержка|Оставить отзыв/);
});

test("Excel reports contain formatted columns and keep user input as text", () => {
  const users = new Map([["123", {
    id: "123",
    chatId: "123",
    firstName: "=HYPERLINK(\"https://example.com\")",
    lastName: "Пользователь",
    username: "+SUM(1,1)",
    subscriptionActive: true,
    subscriptionUpdatedAt: "",
    firstSeenAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-02T00:00:00.000Z",
    blocked: false,
  }]]);
  const userWorkbook = unzipSync(createUsersXlsx(users));
  const userXml = new TextDecoder().decode(userWorkbook["xl/worksheets/sheet1.xml"]);
  const userStyles = new TextDecoder().decode(userWorkbook["xl/styles.xml"]);
  assert.match(userXml, /<autoFilter ref="A1:L2"\/>/);
  assert.match(userXml, /<pane ySplit="1" topLeftCell="A2"/);
  assert.match(userXml, /<c r="C2"[^>]*t="inlineStr"><is><t[^>]*>=HYPERLINK\(&quot;https:\/\/example\.com&quot;\)/);
  assert.match(userXml, /<c r="E2"[^>]*t="inlineStr"><is><t[^>]*>@\+SUM\(1,1\)/);
  assert.doesNotMatch(userXml, /<f>/);
  assert.match(userXml, /Подписка активна/);
  assert.match(userXml, /Пробный период до/);
  assert.match(userStyles, /FF1F4E78/);
  assert.match(userXml, /s="4"/);

  const reviewWorkbook = unzipSync(createReviewsXlsx([{
    userId: "123",
    name: "Пользователь",
    username: "",
    contentType: "сообщение",
    text: "@SUM(1,1)",
    createdAt: "2026-01-03T00:00:00.000Z",
  }]));
  const reviewsXml = new TextDecoder().decode(reviewWorkbook["xl/worksheets/sheet1.xml"]);
  assert.match(reviewsXml, /Дата/);
  assert.match(reviewsXml, /<c r="F2"[^>]*t="inlineStr"><is><t[^>]*>@SUM\(1,1\)/);
  assert.match(reviewsXml, /<autoFilter ref="A1:F2"\/>/);
});

test("admin opens report submenu and downloads user and review Excel reports", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-report-test-"));
  const statePath = path.join(directory, "support-state.json");
  const originalFetch = global.fetch;
  const calls = [];
  t.after(() => {
    global.fetch = originalFetch;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  global.fetch = async (url, options) => {
    const method = url.split("/").pop();
    if (method === "sendDocument") {
      const file = options.body.get("document");
      calls.push({
        method,
        chatId: options.body.get("chat_id"),
        filename: file.name,
        content: Buffer.from(await file.arrayBuffer()),
      });
    } else {
      calls.push({ method, payload: JSON.parse(options.body) });
    }
    return { ok: true, json: async () => ({ ok: true, result: { message_id: calls.length } }) };
  };

  const state = { routes: new Map(), supportChatIds: new Set(), pendingBroadcasts: new Map() };
  const admins = new Set(["111111", "222222"]);
  const users = new Map([["333333", {
    id: "333333",
    chatId: "333333",
    firstName: "Test User",
    lastName: "",
    username: "test_user",
    subscriptionActive: true,
    blocked: false,
    lastSeenAt: "2026-01-01T00:00:00.000Z",
  }]]);
  const reviews = [{
    userId: "333333",
    username: "test_user",
    name: "Test User",
    text: "Отличный сервис",
    contentType: "сообщение",
    createdAt: "2026-01-02T00:00:00.000Z",
  }];
  const update = (id, text) => ({
    update_id: id,
    message: {
      message_id: id,
      from: { id: 111111 },
      chat: { id: 111111, type: "private" },
      text,
    },
  });

  await handleUpdate("test", update(1, "📊 Выгрузить отчёты"), admins, state, statePath);
  assert.deepEqual(calls.at(-1).payload.reply_markup.keyboard.map((row) => row.length), [2, 1]);
  assert.deepEqual(calls.at(-1).payload.reply_markup.keyboard.flat().map((button) => button.text), [
    "👥 Выгрузить пользователей",
    "⭐ Выгрузить отзывы",
    "↩️ В меню админа",
  ]);
  await handleUpdate(
    "test",
    update(2, "👥 Выгрузить пользователей"),
    admins,
    state,
    statePath,
    users,
    path.join(directory, "users.json"),
    reviews,
    path.join(directory, "reviews.json"),
  );
  await handleUpdate(
    "test",
    update(3, "⭐ Выгрузить отзывы"),
    admins,
    state,
    statePath,
    users,
    path.join(directory, "users.json"),
    reviews,
    path.join(directory, "reviews.json"),
  );
  await handleUpdate("test", update(4, "↩️ В меню админа"), admins, state, statePath);
  assert.deepEqual(calls.at(-1).payload.reply_markup.keyboard.flat().map((button) => button.text), [
    "📣 Массовая рассылка",
    "👥 Список пользователей",
    "✅ Активные подписки",
    "⭐ Отзывы",
    "📊 Выгрузить отчёты",
  ]);

  const documents = calls.filter((call) => call.method === "sendDocument");
  assert.deepEqual(documents.map((document) => document.filename), ["users.xlsx", "reviews.xlsx"]);
  assert.match(
    new TextDecoder().decode(unzipSync(documents[0].content)["xl/worksheets/sheet1.xml"]),
    /test_user/,
  );
  assert.match(
    new TextDecoder().decode(unzipSync(documents[1].content)["xl/worksheets/sheet1.xml"]),
    /Отличный сервис/,
  );
  assert.equal(calls.filter((call) => call.method === "sendMessage").length, 4);
});

test("sendDocument uploads XLSX with the correct MIME type", async (t) => {
  const originalFetch = global.fetch;
  let request;
  t.after(() => {
    global.fetch = originalFetch;
  });
  global.fetch = async (url, options) => {
    request = { url, options };
    return { ok: true, json: async () => ({ ok: true, result: {} }) };
  };

  const workbook = createUsersXlsx(new Map());
  await sendDocument("token", 123, "users.xlsx", workbook);
  assert.match(request.url, /sendDocument$/);
  assert.equal(request.options.body.get("chat_id"), "123");
  assert.equal(request.options.body.get("document").name, "users.xlsx");
  const document = request.options.body.get("document");
  assert.equal(document.type, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  assert.equal(Buffer.from(await document.arrayBuffer()).subarray(0, 2).toString(), "PK");
  assert.equal(request.options.headers, undefined);
});

test("user can submit a review to both admins and cancel review mode", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-review-test-"));
  const statePath = path.join(directory, "support-state.json");
  const reviewsPath = path.join(directory, "reviews.json");
  const originalFetch = global.fetch;
  const calls = [];
  t.after(() => {
    global.fetch = originalFetch;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  global.fetch = async (url, options) => {
    const method = url.split("/").pop();
    const payload = JSON.parse(options.body);
    calls.push({ method, payload });
    return { ok: true, json: async () => ({ ok: true, result: { message_id: calls.length } }) };
  };

  const state = {
    routes: new Map(),
    supportChatIds: new Set(["123456"]),
    pendingReviews: new Set(),
    pendingBroadcasts: new Map(),
  };
  const admins = new Set(["111111", "222222"]);
  const reviews = [];
  const userUpdate = (id, text) => ({
    update_id: id,
    message: {
      message_id: id,
      from: { id: 123456, username: "reviewer" },
      chat: { id: 123456, type: "private" },
      text,
    },
  });

  await handleUpdate(
    "test",
    userUpdate(1, "⭐ Оставить отзыв"),
    admins,
    state,
    statePath,
    new Map(),
    path.join(directory, "users.json"),
    reviews,
    reviewsPath,
  );
  assert.equal(state.supportChatIds.has("123456"), false);
  assert.equal(state.pendingReviews.has("123456"), true);
  assert.match(calls.at(-1).payload.text, /Напишите отзыв/);

  await handleUpdate(
    "test",
    userUpdate(2, "Сервисом доволен"),
    admins,
    state,
    statePath,
    new Map(),
    path.join(directory, "users.json"),
    reviews,
    reviewsPath,
  );
  const deliveredReviews = calls.filter((call) => call.method === "copyMessage");
  assert.deepEqual(deliveredReviews.map((call) => call.payload.chat_id), [111111, 222222]);
  assert.equal(state.pendingReviews.has("123456"), false);
  assert.equal(loadReviews(reviewsPath).length, 1);
  assert.equal(loadReviews(reviewsPath)[0].text, "Сервисом доволен");
  assert.equal(loadReviews(reviewsPath)[0].username, "reviewer");
  assert.match(calls.at(-1).payload.text, /Спасибо за отзыв/);

  await handleUpdate(
    "test",
    userUpdate(3, "⭐ Оставить отзыв"),
    admins,
    state,
    statePath,
    new Map(),
    path.join(directory, "users.json"),
    reviews,
    reviewsPath,
  );
  await handleUpdate(
    "test",
    userUpdate(4, "/cancel"),
    admins,
    state,
    statePath,
    new Map(),
    path.join(directory, "users.json"),
    reviews,
    reviewsPath,
  );
  assert.equal(state.pendingReviews.has("123456"), false);
});

test("admin opens paginated HTML review history", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-review-list-test-"));
  const statePath = path.join(directory, "support-state.json");
  const reviewsPath = path.join(directory, "reviews.json");
  const originalFetch = global.fetch;
  const calls = [];
  t.after(() => {
    global.fetch = originalFetch;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  global.fetch = async (url, options) => {
    const payload = JSON.parse(options.body);
    calls.push(payload);
    return { ok: true, json: async () => ({ ok: true, result: { message_id: calls.length } }) };
  };

  const reviews = Array.from({ length: 6 }, (_, index) => ({
    userId: String(100 + index),
    username: `reviewer${index}`,
    name: index === 0 ? "<b>Review & User</b>" : `User ${index}`,
    text: index === 0 ? "<script>& hello" : `Review ${index}`,
    contentType: "сообщение",
    createdAt: `2026-01-0${6 - index}T00:00:00.000Z`,
  }));
  const state = { routes: new Map(), supportChatIds: new Set(), pendingBroadcasts: new Map() };
  const admins = new Set(["111111", "222222"]);
  const update = (id, text) => ({
    update_id: id,
    message: {
      message_id: id,
      from: { id: 111111 },
      chat: { id: 111111, type: "private" },
      text,
    },
  });

  await handleUpdate(
    "test",
    update(1, "Отзывы"),
    admins,
    state,
    statePath,
    new Map(),
    path.join(directory, "users.json"),
    reviews,
    reviewsPath,
  );
  assert.equal(calls.at(-1).parse_mode, "HTML");
  assert.match(calls.at(-1).text, /&lt;script&gt;&amp; hello/);
  assert.match(calls.at(-1).text, /Страница <b>1\/2<\/b>/);
  assert.deepEqual(calls.at(-1).reply_markup.keyboard.flat().map((button) => button.text), [
    "Следующая ➡️",
    "↩️ В меню админа",
  ]);

  await handleUpdate(
    "test",
    update(2, "Следующая ➡️"),
    admins,
    state,
    statePath,
    new Map(),
    path.join(directory, "users.json"),
    reviews,
    reviewsPath,
  );
  assert.match(calls.at(-1).text, /Страница <b>2\/2<\/b>/);
});

test("user list is HTML formatted, safely escaped, and paginated with reply buttons", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-user-list-test-"));
  const statePath = path.join(directory, "support-state.json");
  const originalFetch = global.fetch;
  const calls = [];
  t.after(() => {
    global.fetch = originalFetch;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  global.fetch = async (url, options) => {
    const payload = JSON.parse(options.body);
    calls.push(payload);
    return { ok: true, json: async () => ({ ok: true, result: { message_id: calls.length } }) };
  };

  const users = new Map(Array.from({ length: 11 }, (_, index) => {
    const id = String(300000 + index);
    return [id, {
      id,
      chatId: id,
      firstName: index === 0 ? "<b>Alice & Bob</b>" : `User ${index}`,
      username: index === 0 ? "alice_<test>" : `user${index}`,
      blocked: false,
      subscriptionActive: index % 2 === 0,
      lastSeenAt: `2026-01-${String(11 - index).padStart(2, "0")}`,
    }];
  }));
  const state = { routes: new Map(), supportChatIds: new Set(), pendingBroadcasts: new Map() };
  const admins = new Set(["111111", "222222"]);
  const adminUpdate = (updateId, text) => ({
    update_id: updateId,
    message: {
      message_id: updateId,
      from: { id: 111111 },
      chat: { id: 111111, type: "private" },
      text,
    },
  });

  await handleUpdate(
    "test",
    adminUpdate(1, "👥 Список пользователей"),
    admins,
    state,
    statePath,
    users,
    path.join(directory, "users.json"),
  );
  assert.equal(calls.at(-1).parse_mode, "HTML");
  assert.match(calls.at(-1).text, /&lt;b&gt;Alice &amp; Bob&lt;\/b&gt;/);
  assert.match(calls.at(-1).text, /@alice_&lt;test&gt;/);
  assert.match(calls.at(-1).text, /Страница <b>1\/2<\/b>/);
  assert.deepEqual(calls.at(-1).reply_markup.keyboard.flat().map((button) => button.text), [
    "Следующая ➡️",
    "↩️ В меню админа",
  ]);

  await handleUpdate(
    "test",
    adminUpdate(2, "Следующая ➡️"),
    admins,
    state,
    statePath,
    users,
    path.join(directory, "users.json"),
  );
  assert.match(calls.at(-1).text, /Страница <b>2\/2<\/b>/);
  assert.deepEqual(calls.at(-1).reply_markup.keyboard.flat().map((button) => button.text), [
    "⬅️ Предыдущая",
    "↩️ В меню админа",
  ]);
});

test("support messages are copied to both admins and replies route back to the user", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-support-test-"));
  const statePath = path.join(directory, "support-state.json");
  const usersPath = path.join(directory, "users.json");
  const originalFetch = global.fetch;
  const calls = [];
  let messageId = 100;
  t.after(() => {
    global.fetch = originalFetch;
    fs.rmSync(directory, { recursive: true, force: true });
  });

  global.fetch = async (url, options) => {
    const method = url.split("/").pop();
    const payload = JSON.parse(options.body);
    const result = method === "copyMessage"
      ? { message_id: ++messageId }
      : { message_id: ++messageId };
    calls.push({ method, payload, result });
    return { ok: true, json: async () => ({ ok: true, result }) };
  };

  const state = { routes: new Map(), supportChatIds: new Set(["123456"]) };
  const admins = new Set(["111111", "222222"]);
  await handleUpdate("test", {
    update_id: 1,
    message: {
      message_id: 10,
      from: { id: 123456, username: "test_user" },
      chat: { id: 123456, type: "private" },
      text: "Нужна помощь",
    },
  }, admins, state, statePath, new Map(), usersPath);

  const copiedMessages = calls.filter((call) => call.method === "copyMessage");
  assert.deepEqual(copiedMessages.map((call) => call.payload.chat_id), [111111, 222222]);
  assert.equal(state.routes.size, 2);
  assert.equal(loadSupportState(statePath).routes.size, 2);

  const adminCopy = copiedMessages[0];
  await handleUpdate("test", {
    update_id: 2,
    message: {
      message_id: 20,
      from: { id: 111111 },
      chat: { id: 111111, type: "private" },
      text: "Здравствуйте, чем помочь?",
      reply_to_message: { message_id: adminCopy.result.message_id },
    },
  }, admins, state, statePath, new Map(), usersPath);

  const replyCopy = calls.filter((call) => call.method === "copyMessage").at(-1);
  assert.equal(replyCopy.payload.chat_id, 123456);
  assert.equal(replyCopy.payload.from_chat_id, 111111);
});

test("menu buttons exit support mode instead of being sent to admins", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-support-menu-test-"));
  const statePath = path.join(directory, "support-state.json");
  const originalFetch = global.fetch;
  const calls = [];
  t.after(() => {
    global.fetch = originalFetch;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  global.fetch = async (url, options) => {
    const method = url.split("/").pop();
    const payload = JSON.parse(options.body);
    calls.push({ method, payload });
    return { ok: true, json: async () => ({ ok: true, result: { message_id: calls.length } }) };
  };

  const state = { routes: new Map(), supportChatIds: new Set(["123456"]), pendingBroadcasts: new Map() };
  await handleUpdate("test", {
    update_id: 1,
    message: {
      message_id: 10,
      from: { id: 123456, username: "test_user" },
      chat: { id: 123456, type: "private" },
      text: "Тарифы",
    },
  }, new Set(["111111", "222222"]), state, statePath, new Map(), path.join(directory, "users.json"));

  assert.equal(state.supportChatIds.has("123456"), false);
  assert.equal(calls.some((call) => call.method === "copyMessage"), false);
  assert.equal(calls.length, 1);
  assert.match(calls[0].payload.text, /Выберите тариф/);
  assert.deepEqual(
    calls[0].payload.reply_markup.keyboard.flat().map((button) => button.text),
    VPN_PLANS.map((plan) => plan.label).concat("↩️ Назад"),
  );
});

test("users are registered, subscription status is admin-managed, and lists are admin-only", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-users-test-"));
  const statePath = path.join(directory, "support-state.json");
  const usersPath = path.join(directory, "users.json");
  const originalFetch = global.fetch;
  const calls = [];
  t.after(() => {
    global.fetch = originalFetch;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  global.fetch = async (url, options) => {
    const method = url.split("/").pop();
    const payload = JSON.parse(options.body);
    calls.push({ method, payload });
    return { ok: true, json: async () => ({ ok: true, result: { message_id: calls.length } }) };
  };

  const admins = new Set(["111111", "222222"]);
  const state = { routes: new Map(), supportChatIds: new Set(), pendingBroadcasts: new Map() };
  const users = new Map();
  await handleUpdate("test", {
    update_id: 1,
    message: {
      message_id: 1,
      from: { id: 333333, username: "customer", first_name: "Test" },
      chat: { id: 333333, type: "private" },
      text: "/start",
    },
  }, admins, state, statePath, users, usersPath);
  assert.equal(loadUsers(usersPath).get("333333").subscriptionActive, false);

  await handleUpdate("test", {
    update_id: 2,
    message: {
      message_id: 2,
      from: { id: 111111 },
      chat: { id: 111111, type: "private" },
      text: "/subscription 333333 on",
    },
  }, admins, state, statePath, users, usersPath);
  assert.equal(loadUsers(usersPath).get("333333").subscriptionActive, true);

  await handleUpdate("test", {
    update_id: 3,
    message: {
      message_id: 3,
      from: { id: 111111 },
      chat: { id: 111111, type: "private" },
      text: "Активные подписки",
    },
  }, admins, state, statePath, users, usersPath);
  assert.match(calls.at(-1).payload.text, /@customer/);
  assert.match(calls.at(-1).payload.text, /✅ Активна/);
  assert.equal(calls.at(-1).payload.parse_mode, "HTML");

  await handleUpdate("test", {
    update_id: 4,
    message: {
      message_id: 4,
      from: { id: 333333 },
      chat: { id: 333333, type: "private" },
      text: "/users",
    },
  }, admins, state, statePath, users, usersPath);
  assert.doesNotMatch(calls.at(-1).payload.text, /Пользователи бота: 1/);
});

test("broadcast waits for admin confirmation and copies content to registered users only", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-broadcast-test-"));
  const statePath = path.join(directory, "support-state.json");
  const usersPath = path.join(directory, "users.json");
  const originalFetch = global.fetch;
  const calls = [];
  t.after(() => {
    global.fetch = originalFetch;
    fs.rmSync(directory, { recursive: true, force: true });
  });
  global.fetch = async (url, options) => {
    const method = url.split("/").pop();
    const payload = JSON.parse(options.body);
    calls.push({ method, payload });
    return { ok: true, json: async () => ({ ok: true, result: { message_id: calls.length } }) };
  };

  const admins = new Set(["111111", "222222"]);
  const state = { routes: new Map(), supportChatIds: new Set(), pendingBroadcasts: new Map() };
  const users = new Map([
    ["333333", { id: "333333", chatId: "333333", blocked: false, subscriptionActive: false, lastSeenAt: "2026-01-01" }],
    ["444444", { id: "444444", chatId: "444444", blocked: false, subscriptionActive: true, lastSeenAt: "2026-01-02" }],
    ["555555", { id: "555555", chatId: "555555", blocked: true, subscriptionActive: true, lastSeenAt: "2026-01-03" }],
  ]);
  const adminUpdate = (updateId, messageId, text) => ({
    update_id: updateId,
    message: {
      message_id: messageId,
      from: { id: 111111 },
      chat: { id: 111111, type: "private" },
      text,
    },
  });

  await handleUpdate("test", adminUpdate(1, 1, "📣 Массовая рассылка"), admins, state, statePath, users, usersPath);
  assert.equal(state.pendingBroadcasts.get("111111").phase, "awaiting_message");
  await handleUpdate("test", {
    update_id: 2,
    message: {
      message_id: 2,
      from: { id: 111111 },
      chat: { id: 111111, type: "private" },
      photo: [{ file_id: "photo" }],
    },
  }, admins, state, statePath, users, usersPath);
  assert.equal(state.pendingBroadcasts.get("111111").phase, "confirm");
  assert.equal(calls.filter((call) => call.method === "copyMessage").length, 0);

  await handleUpdate("test", adminUpdate(3, 3, "✅ Подтвердить рассылку"), admins, state, statePath, users, usersPath);
  const deliveries = calls.filter((call) => call.method === "copyMessage");
  assert.deepEqual(deliveries.map((call) => call.payload.chat_id), [333333, 444444]);
  assert.equal(state.pendingBroadcasts.has("111111"), false);
  assert.match(calls.at(-1).payload.text, /Доставлено: 2 из 2/);
  assert.equal(formatUserList(users, 1, true).total, 2);
  assert.match(formatUserList(users, 1, true).text, /бот заблокирован/i);
});

test("legacy JSON data migrates once into the SQLite database without deleting source files", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-migration-test-"));
  const databasePath = path.join(directory, "bot.sqlite");
  const supportPath = path.join(directory, "support-state.json");
  const usersPath = path.join(directory, "users.json");
  const reviewsPath = path.join(directory, "reviews.json");
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const legacyState = {
    routes: [["111111:10", "123456"]],
    supportChatIds: ["123456"],
    pendingReviews: ["123456"],
    pendingBroadcasts: [["111111", { phase: "confirm" }]],
    adminViews: [["111111", { viewType: "reviews", page: 2 }]],
  };
  const legacyUsers = [{
    id: "123456",
    chatId: "123456",
    username: "test_user",
    firstName: "Test",
    lastName: "User",
    firstSeenAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-02T00:00:00.000Z",
    subscriptionActive: true,
    subscriptionUpdatedAt: "2026-01-02T00:00:00.000Z",
    trialStartedAt: "2026-01-03T00:00:00.000Z",
    trialExpiresAt: "2026-01-03T01:00:00.000Z",
    blocked: false,
  }];
  const legacyReviews = [{
    userId: "123456",
    username: "test_user",
    name: "Test User",
    text: "Отличный сервис",
    contentType: "сообщение",
    createdAt: "2026-01-04T00:00:00.000Z",
  }];
  fs.writeFileSync(supportPath, JSON.stringify(legacyState));
  fs.writeFileSync(usersPath, JSON.stringify(legacyUsers));
  fs.writeFileSync(reviewsPath, JSON.stringify(legacyReviews));

  migrateLegacyJson(databasePath, {
    supportState: supportPath,
    users: usersPath,
    reviews: reviewsPath,
  });

  assert.equal(loadUsers(databasePath).get("123456").subscriptionActive, true);
  assert.equal(loadUsers(databasePath).get("123456").trialExpiresAt, legacyUsers[0].trialExpiresAt);
  assert.deepEqual(loadReviews(databasePath), legacyReviews);
  assert.deepEqual([...loadSupportState(databasePath).routes], legacyState.routes);
  assert.deepEqual([...loadSupportState(databasePath).supportChatIds], legacyState.supportChatIds);
  assert.equal(fs.existsSync(supportPath), true);
  assert.equal(fs.existsSync(usersPath), true);
  assert.equal(fs.existsSync(reviewsPath), true);

  fs.writeFileSync(usersPath, "invalid JSON after successful import");
  assert.doesNotThrow(() => migrateLegacyJson(databasePath, {
    supportState: supportPath,
    users: usersPath,
    reviews: reviewsPath,
  }));
  assert.equal(loadReviews(databasePath).length, 1);
});

test("SQLite database backup can be restored and retains stored records", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-backup-test-"));
  const databasePath = path.join(directory, "bot.sqlite");
  const backupDirectory = path.join(directory, "backups");
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const users = new Map([["123456", {
    id: "123456",
    chatId: "123456",
    firstName: "Test",
    lastName: "",
    username: "",
    firstSeenAt: "2026-01-01T00:00:00.000Z",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    subscriptionActive: false,
    blocked: false,
  }]]);
  saveUsers(users, databasePath);
  saveReviews([{
    userId: "123456",
    name: "Test",
    username: "",
    text: "Backup test",
    contentType: "сообщение",
    createdAt: "2026-01-01T00:00:00.000Z",
  }], databasePath);
  saveSupportState({
    routes: new Map(),
    supportChatIds: new Set(["123456"]),
    pendingReviews: new Set(),
    pendingBroadcasts: new Map(),
    adminViews: new Map(),
  }, databasePath);

  const backupPath = await backupDatabase(databasePath, backupDirectory);
  assert.equal(path.dirname(backupPath), backupDirectory);
  assert.equal(loadUsers(backupPath).get("123456").firstName, "Test");
  assert.equal(loadReviews(backupPath)[0].text, "Backup test");
  assert.deepEqual([...loadSupportState(backupPath).supportChatIds], ["123456"]);
});

test("loads .env values without overwriting existing environment variables", (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-bot-test-"));
  const envFile = path.join(directory, ".env");
  const key = "VPN_BOT_TEST_VALUE";
  const previousValue = process.env[key];
  t.after(() => {
    fs.rmSync(directory, { recursive: true, force: true });
    if (previousValue === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = previousValue;
    }
  });

  delete process.env[key];
  fs.writeFileSync(envFile, `${key}="test-value"\n`);
  loadEnvFile(envFile);
  assert.equal(process.env[key], "test-value");

  process.env[key] = "already-set";
  loadEnvFile(envFile);
  assert.equal(process.env[key], "already-set");
});
