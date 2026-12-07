const config = require("./src/config");
const ui = require("./src/ui");
const storage = require("./src/storage");
const telegram = require("./src/telegram");
const broadcast = require("./src/broadcast");
const handler = require("./src/handler");
const bot = require("./src/bot");
const reports = require("./src/reports");

module.exports = Object.assign({}, config, ui, storage, telegram, broadcast, handler, bot, reports);

if (require.main === module) {
  bot.startBot().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
