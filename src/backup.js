const { backupDatabase } = require("./storage");

backupDatabase()
  .then((backupPath) => {
    console.log(`SQLite backup created: ${backupPath}`);
  })
  .catch((error) => {
    console.error(`SQLite backup failed: ${error.message}`);
    process.exitCode = 1;
  });
