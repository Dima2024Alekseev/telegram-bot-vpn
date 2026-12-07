const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { getReply, getCallbackReply, loadEnvFile } = require("../main");

test("start command returns the main menu", () => {
  const reply = getReply("/start");
  assert.match(reply.text, /Здравствуйте/);
  assert.equal(reply.reply_markup.inline_keyboard.length, 3);
});

test("commands with a bot username are recognized", () => {
  assert.match(getReply("/help@sample_bot").text, /Доступные команды/);
});

test("connection flow does not claim that VPN access was issued", () => {
  assert.match(getReply("/connect").text, /пока не подключена/);
});

test("menu callbacks open their corresponding sections", () => {
  assert.match(getCallbackReply("plans").text, /Тарифы пока не настроены/);
  assert.match(getCallbackReply("connect").text, /VPN-конфигурации пока не подключена/);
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
