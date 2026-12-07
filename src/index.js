const { startBot } = require("./bot");

startBot().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
