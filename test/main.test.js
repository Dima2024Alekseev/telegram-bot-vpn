const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  formatUserList,
  formatReviewList,
  getReply,
  handleUpdate,
  loadEnvFile,
  loadSupportState,
  loadUsers,
  loadReviews,
  parseAdminIds,
} = require("../main");

test("start command returns the main menu", () => {
  const reply = getReply("/start");
  assert.match(reply.text, /Здравствуйте/);
  assert.equal(reply.reply_markup.keyboard.length, 4);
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
  assert.match(getReply("Тарифы").text, /Тарифы пока не настроены/);
  assert.match(getReply("Подключить VPN").text, /VPN-конфигурации пока не подключена/);
  assert.match(getReply("Поддержка").text, /оба администратора/);
});

test("admin role is limited to the two configured Telegram IDs", () => {
  assert.deepEqual([...parseAdminIds("111111, 222222")], ["111111", "222222"]);
  assert.throws(() => parseAdminIds("111111"), /exactly two/);
  assert.throws(() => parseAdminIds("111111,111111"), /different/);
  assert.match(getReply("/admin", false).text, /нет доступа/);
  assert.match(getReply("/admin", true).text, /Панель администратора/);
  assert.equal(getReply("/start", true).reply_markup.keyboard.length, 5);
});

test("admin panel opens its own keyboard and Back returns to the main menu", () => {
  const panel = getReply("Панель администратора", true);
  assert.deepEqual(panel.reply_markup.keyboard.flat().map((button) => button.text), [
    "Массовая рассылка",
    "Список пользователей",
    "Активные подписки",
    "Отзывы",
    "Назад",
  ]);
  const back = getReply("Назад", true);
  assert.equal(back.text, "Главное меню.");
  assert.deepEqual(back.reply_markup.keyboard.flat().map((button) => button.text), [
    "Тарифы",
    "Подключить VPN",
    "Поддержка",
    "Оставить отзыв",
    "Панель администратора",
  ]);
});

test("admin menu button opens the submenu and Back restores the main keyboard", async (t) => {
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
    "Массовая рассылка",
    "Список пользователей",
    "Активные подписки",
    "Отзывы",
    "Назад",
  ]);

  await handleUpdate("test", update(2, "Назад"), admins, state, statePath);
  assert.deepEqual(calls.at(-1).reply_markup.keyboard.flat().map((button) => button.text), [
    "Тарифы",
    "Подключить VPN",
    "Поддержка",
    "Оставить отзыв",
    "Панель администратора",
  ]);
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
    userUpdate(1, "Оставить отзыв"),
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
    userUpdate(3, "Оставить отзыв"),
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
    "В меню админа",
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
    adminUpdate(1, "Список пользователей"),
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
    "В меню админа",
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
    "В меню админа",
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
  assert.match(calls[0].payload.text, /Тарифы пока не настроены/);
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

  await handleUpdate("test", adminUpdate(1, 1, "Массовая рассылка"), admins, state, statePath, users, usersPath);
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

  await handleUpdate("test", adminUpdate(3, 3, "Подтвердить рассылку"), admins, state, statePath, users, usersPath);
  const deliveries = calls.filter((call) => call.method === "copyMessage");
  assert.deepEqual(deliveries.map((call) => call.payload.chat_id), [333333, 444444]);
  assert.equal(state.pendingBroadcasts.has("111111"), false);
  assert.match(calls.at(-1).payload.text, /Доставлено: 2 из 2/);
  assert.equal(formatUserList(users, 1, true).total, 2);
  assert.match(formatUserList(users, 1, true).text, /бот заблокирован/i);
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
