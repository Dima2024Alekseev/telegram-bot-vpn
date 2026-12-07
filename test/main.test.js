const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { getReply, handleUpdate, loadEnvFile, loadSupportState, parseAdminIds } = require("../main");

test("start command returns the main menu", () => {
  const reply = getReply("/start");
  assert.match(reply.text, /Здравствуйте/);
  assert.equal(reply.reply_markup.keyboard.length, 3);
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
  assert.equal(getReply("/start", true).reply_markup.keyboard.length, 4);
});

test("support messages are copied to both admins and replies route back to the user", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "vpn-support-test-"));
  const statePath = path.join(directory, "support-state.json");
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
  }, admins, state, statePath);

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
  }, admins, state, statePath);

  const replyCopy = calls.filter((call) => call.method === "copyMessage").at(-1);
  assert.equal(replyCopy.payload.chat_id, 123456);
  assert.equal(replyCopy.payload.from_chat_id, 111111);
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
