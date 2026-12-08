const fs = require("node:fs");
const path = require("node:path");
const Database = require("better-sqlite3");
const {
  BACKUPS_PATH,
  DATABASE_PATH,
  LEGACY_REVIEWS_PATH,
  LEGACY_SUPPORT_STATE_PATH,
  LEGACY_USERS_PATH,
  REVIEWS_PATH,
  SUPPORT_STATE_PATH,
  USERS_PATH,
} = require("./config");

const SCHEMA = `
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    username TEXT NOT NULL DEFAULT '',
    first_name TEXT NOT NULL DEFAULT '',
    last_name TEXT NOT NULL DEFAULT '',
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    subscription_active INTEGER NOT NULL DEFAULT 0,
    subscription_updated_at TEXT,
    trial_started_at TEXT,
    trial_expires_at TEXT,
    trial_expiry_notified_at TEXT,
    vpn_client_id TEXT,
    vpn_subscription_url TEXT,
    blocked INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT,
    username TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL DEFAULT '',
    content_type TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS bot_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    payload TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS trial_claims (
    user_id TEXT PRIMARY KEY,
    claimed_at TEXT NOT NULL
  );
`;

const UPSERT_USER = `
  INSERT INTO users (
    id, chat_id, username, first_name, last_name, first_seen_at, last_seen_at,
    subscription_active, subscription_updated_at, trial_started_at, trial_expires_at,
    trial_expiry_notified_at,
    vpn_client_id, vpn_subscription_url, blocked
  ) VALUES (
    @id, @chatId, @username, @firstName, @lastName, @firstSeenAt, @lastSeenAt,
    @subscriptionActive, @subscriptionUpdatedAt, @trialStartedAt, @trialExpiresAt,
    @trialExpiryNotifiedAt,
    @vpnClientId, @vpnSubscriptionUrl, @blocked
  )
  ON CONFLICT(id) DO UPDATE SET
    chat_id = excluded.chat_id,
    username = excluded.username,
    first_name = excluded.first_name,
    last_name = excluded.last_name,
    first_seen_at = excluded.first_seen_at,
    last_seen_at = excluded.last_seen_at,
    subscription_active = excluded.subscription_active,
    subscription_updated_at = excluded.subscription_updated_at,
    trial_started_at = excluded.trial_started_at,
    trial_expires_at = excluded.trial_expires_at,
    trial_expiry_notified_at = excluded.trial_expiry_notified_at,
    vpn_client_id = excluded.vpn_client_id,
    vpn_subscription_url = excluded.vpn_subscription_url,
    blocked = excluded.blocked
`;

function openDatabase(filePath = DATABASE_PATH) {
  const database = new Database(filePath);
  database.exec(SCHEMA);
  try {
    const userColumns = new Set(database.prepare("PRAGMA table_info(users)").all().map((column) => column.name));
    if (!userColumns.has("vpn_client_id")) {
      database.exec("ALTER TABLE users ADD COLUMN vpn_client_id TEXT");
    }
    if (!userColumns.has("vpn_subscription_url")) {
      database.exec("ALTER TABLE users ADD COLUMN vpn_subscription_url TEXT");
    }
    if (!userColumns.has("trial_expiry_notified_at")) {
      database.exec("ALTER TABLE users ADD COLUMN trial_expiry_notified_at TEXT");
    }
    database.exec(`
      INSERT OR IGNORE INTO trial_claims (user_id, claimed_at)
      SELECT id, trial_started_at FROM users WHERE trial_started_at IS NOT NULL
    `);
    fs.chmodSync(filePath, 0o600);
    for (const suffix of ["-wal", "-shm"]) {
      const sidecarPath = `${filePath}${suffix}`;
      if (fs.existsSync(sidecarPath)) {
        fs.chmodSync(sidecarPath, 0o600);
      }
    }
  } catch (error) {
    database.close();
    throw new Error(`Could not restrict database file permissions: ${error.message}`);
  }
  return database;
}

function withDatabase(filePath, operation) {
  const database = openDatabase(filePath);
  try {
    return operation(database);
  } finally {
    database.close();
  }
}

function emptySupportState() {
  return {
    routes: new Map(),
    supportChatIds: new Set(),
    pendingReviews: new Set(),
    pendingBroadcasts: new Map(),
    adminViews: new Map(),
  };
}

function parseLegacyJson(filePath, validate, label) {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  let value;
  try {
    value = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (error) {
    throw new Error(`Could not migrate ${label} from ${filePath}: ${error.message}`);
  }
  if (!validate(value)) {
    throw new Error(`Could not migrate ${label} from ${filePath}: invalid data format.`);
  }
  return value;
}

function migrateLegacyJson(
  databasePath = DATABASE_PATH,
  legacyPaths = {
    supportState: LEGACY_SUPPORT_STATE_PATH,
    users: LEGACY_USERS_PATH,
    reviews: LEGACY_REVIEWS_PATH,
  },
) {
  const alreadyMigrated = withDatabase(databasePath, (database) => database
    .prepare("SELECT 1 FROM metadata WHERE key = ?")
    .get("legacy_json_migrated"));
  if (alreadyMigrated) {
    return;
  }

  const supportState = parseLegacyJson(
    legacyPaths.supportState,
    (value) => Array.isArray(value.routes) && Array.isArray(value.supportChatIds),
    "support state",
  );
  const users = parseLegacyJson(legacyPaths.users, Array.isArray, "user registry");
  const reviews = parseLegacyJson(legacyPaths.reviews, Array.isArray, "review registry");

  withDatabase(databasePath, (database) => {
    const migrate = database.transaction(() => {
      const marker = database.prepare("SELECT value FROM metadata WHERE key = ?").get("legacy_json_migrated");
      if (marker) {
        return;
      }

      if (users) {
        const insertUser = database.prepare(UPSERT_USER);
        for (const user of users) {
          if (user.id === undefined || user.chatId === undefined) {
            throw new Error("Could not migrate user registry: every user must have id and chatId.");
          }
          insertUser.run(toUserRow(user));
        }
      }

      if (reviews) {
        const insertReview = database.prepare(`
          INSERT INTO reviews (user_id, username, name, text, content_type, created_at)
          VALUES (@userId, @username, @name, @text, @contentType, @createdAt)
        `);
        for (const review of reviews) {
          insertReview.run(toReviewRow(review));
        }
      }

      if (supportState) {
        database.prepare("INSERT INTO bot_state (id, payload) VALUES (1, ?)").run(
          JSON.stringify(normalizeSupportState(supportState)),
        );
      }

      database.prepare("INSERT INTO metadata (key, value) VALUES (?, ?)").run(
        "legacy_json_migrated",
        new Date().toISOString(),
      );
    });

    try {
      migrate();
    } catch (error) {
      throw new Error(`Could not migrate legacy JSON data to SQLite: ${error.message}`);
    }
  });
}

function normalizeSupportState(state) {
  return {
    routes: state.routes,
    supportChatIds: state.supportChatIds.map(String),
    pendingReviews: (state.pendingReviews || []).map(String),
    pendingBroadcasts: state.pendingBroadcasts || [],
    adminViews: state.adminViews || [],
  };
}

function loadSupportState(filePath = SUPPORT_STATE_PATH) {
  return withDatabase(filePath, (database) => {
    const row = database.prepare("SELECT payload FROM bot_state WHERE id = 1").get();
    if (!row) {
      return emptySupportState();
    }
    try {
      const state = JSON.parse(row.payload);
      if (!Array.isArray(state.routes) || !Array.isArray(state.supportChatIds)) {
        throw new Error("Invalid support state format.");
      }
      return {
        routes: new Map(state.routes),
        supportChatIds: new Set(state.supportChatIds.map(String)),
        pendingReviews: new Set((state.pendingReviews || []).map(String)),
        pendingBroadcasts: new Map(state.pendingBroadcasts || []),
        adminViews: new Map(state.adminViews || []),
      };
    } catch (error) {
      throw new Error(`Could not load support state from SQLite: ${error.message}`);
    }
  });
}

function saveSupportState(state, filePath = SUPPORT_STATE_PATH) {
  const payload = JSON.stringify(normalizeSupportState({
    routes: [...state.routes],
    supportChatIds: [...state.supportChatIds],
    pendingReviews: [...(state.pendingReviews || new Set())],
    pendingBroadcasts: [...(state.pendingBroadcasts || new Map())],
    adminViews: [...(state.adminViews || new Map())],
  }));
  withDatabase(filePath, (database) => {
    database.prepare(`
      INSERT INTO bot_state (id, payload) VALUES (1, ?)
      ON CONFLICT(id) DO UPDATE SET payload = excluded.payload
    `).run(payload);
  });
}

function toUserRow(user) {
  return {
    id: String(user.id),
    chatId: String(user.chatId ?? user.id),
    username: user.username || "",
    firstName: user.firstName || "",
    lastName: user.lastName || "",
    firstSeenAt: user.firstSeenAt || new Date().toISOString(),
    lastSeenAt: user.lastSeenAt || new Date().toISOString(),
    subscriptionActive: user.subscriptionActive === true ? 1 : 0,
    subscriptionUpdatedAt: user.subscriptionUpdatedAt || null,
    trialStartedAt: user.trialStartedAt || null,
    trialExpiresAt: user.trialExpiresAt || null,
    trialExpiryNotifiedAt: user.trialExpiryNotifiedAt || null,
    vpnClientId: user.vpnClientId || null,
    vpnSubscriptionUrl: user.vpnSubscriptionUrl || null,
    blocked: user.blocked === true ? 1 : 0,
  };
}

function fromUserRow(row) {
  return {
    id: row.id,
    chatId: row.chat_id,
    username: row.username,
    firstName: row.first_name,
    lastName: row.last_name,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
    subscriptionActive: row.subscription_active === 1,
    subscriptionUpdatedAt: row.subscription_updated_at,
    trialStartedAt: row.trial_started_at,
    trialExpiresAt: row.trial_expires_at,
    trialExpiryNotifiedAt: row.trial_expiry_notified_at,
    vpnClientId: row.vpn_client_id,
    vpnSubscriptionUrl: row.vpn_subscription_url,
    blocked: row.blocked === 1,
  };
}

function loadUsers(filePath = USERS_PATH) {
  return withDatabase(filePath, (database) => new Map(
    database.prepare("SELECT * FROM users").all().map((row) => {
      const user = fromUserRow(row);
      return [user.id, user];
    }),
  ));
}

function saveUsers(users, filePath = USERS_PATH) {
  withDatabase(filePath, (database) => {
    const save = database.transaction(() => {
      database.exec("DELETE FROM users");
      const insert = database.prepare(UPSERT_USER);
      for (const user of users.values()) {
        insert.run(toUserRow(user));
      }
    });
    save();
  });
}

function hasTrialClaim(userId, filePath = USERS_PATH) {
  return withDatabase(filePath, (database) => Boolean(
    database.prepare("SELECT 1 FROM trial_claims WHERE user_id = ?").get(String(userId)),
  ));
}

function recordTrialClaim(userId, claimedAt, filePath = USERS_PATH) {
  return withDatabase(filePath, (database) => database.prepare(`
    INSERT OR IGNORE INTO trial_claims (user_id, claimed_at) VALUES (?, ?)
  `).run(String(userId), claimedAt).changes === 1);
}

function registerUser(users, message) {
  const id = String(message.from.id);
  const existing = users.get(id);
  users.set(id, {
    id,
    chatId: String(message.chat.id),
    username: message.from.username || "",
    firstName: message.from.first_name || existing?.firstName || "",
    lastName: message.from.last_name || existing?.lastName || "",
    firstSeenAt: existing?.firstSeenAt || new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    subscriptionActive: existing?.subscriptionActive === true,
    subscriptionUpdatedAt: existing?.subscriptionUpdatedAt || null,
    trialStartedAt: existing?.trialStartedAt || null,
    trialExpiresAt: existing?.trialExpiresAt || null,
    trialExpiryNotifiedAt: existing?.trialExpiryNotifiedAt || null,
    vpnClientId: existing?.vpnClientId || null,
    vpnSubscriptionUrl: existing?.vpnSubscriptionUrl || null,
    blocked: false,
  });
}

function toReviewRow(review) {
  return {
    userId: review.userId === undefined ? null : String(review.userId),
    username: review.username || "",
    name: review.name || "",
    text: review.text || "",
    contentType: review.contentType || "",
    createdAt: review.createdAt || "",
  };
}

function loadReviews(filePath = REVIEWS_PATH) {
  return withDatabase(filePath, (database) => database.prepare(`
    SELECT user_id AS userId, username, name, text, content_type AS contentType, created_at AS createdAt
    FROM reviews ORDER BY id
  `).all());
}

function saveReviews(reviews, filePath = REVIEWS_PATH) {
  withDatabase(filePath, (database) => {
    const save = database.transaction(() => {
      database.exec("DELETE FROM reviews");
      const insert = database.prepare(`
        INSERT INTO reviews (user_id, username, name, text, content_type, created_at)
        VALUES (@userId, @username, @name, @text, @contentType, @createdAt)
      `);
      for (const review of reviews) {
        insert.run(toReviewRow(review));
      }
    });
    save();
  });
}

async function backupDatabase(
  sourcePath = DATABASE_PATH,
  backupDirectory = BACKUPS_PATH,
) {
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`SQLite database does not exist: ${sourcePath}`);
  }
  fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
  fs.chmodSync(backupDirectory, 0o700);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const destinationPath = path.join(backupDirectory, `bot-${timestamp}.sqlite`);
  const database = new Database(sourcePath, { readonly: true });
  try {
    await database.backup(destinationPath);
  } finally {
    database.close();
  }
  fs.chmodSync(destinationPath, 0o600);
  return destinationPath;
}

module.exports = {
  backupDatabase,
  hasTrialClaim,
  loadReviews,
  loadSupportState,
  loadUsers,
  migrateLegacyJson,
  registerUser,
  recordTrialClaim,
  saveReviews,
  saveSupportState,
  saveUsers,
};
