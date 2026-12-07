const fs = require("node:fs");
const {
  REVIEWS_PATH,
  SUPPORT_STATE_PATH,
  USERS_PATH,
} = require("./config");

function loadSupportState(filePath = SUPPORT_STATE_PATH) {
  try {
    const state = JSON.parse(fs.readFileSync(filePath, "utf8"));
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
    if (error.code === "ENOENT") {
      return {
        routes: new Map(),
        supportChatIds: new Set(),
        pendingReviews: new Set(),
        pendingBroadcasts: new Map(),
        adminViews: new Map(),
      };
    }
    throw new Error(`Could not load support state: ${error.message}`);
  }
}

function saveSupportState(state, filePath = SUPPORT_STATE_PATH) {
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify({
    routes: [...state.routes],
    supportChatIds: [...state.supportChatIds],
    pendingReviews: [...(state.pendingReviews || new Set())],
    pendingBroadcasts: [...(state.pendingBroadcasts || new Map())],
    adminViews: [...(state.adminViews || new Map())],
  }), { mode: 0o600 });
  fs.renameSync(temporaryPath, filePath);
}

function loadUsers(filePath = USERS_PATH) {
  try {
    const users = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!Array.isArray(users)) {
      throw new Error("User registry must be an array.");
    }
    return new Map(users.map((user) => [String(user.id), user]));
  } catch (error) {
    if (error.code === "ENOENT") {
      return new Map();
    }
    throw new Error(`Could not load user registry: ${error.message}`);
  }
}

function saveUsers(users, filePath = USERS_PATH) {
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify([...users.values()], null, 2), { mode: 0o600 });
  fs.renameSync(temporaryPath, filePath);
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
    blocked: false,
  });
}

function loadReviews(filePath = REVIEWS_PATH) {
  try {
    const reviews = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!Array.isArray(reviews)) {
      throw new Error("Review registry must be an array.");
    }
    return reviews;
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw new Error(`Could not load review registry: ${error.message}`);
  }
}

function saveReviews(reviews, filePath = REVIEWS_PATH) {
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, JSON.stringify(reviews, null, 2), { mode: 0o600 });
  fs.renameSync(temporaryPath, filePath);
}

module.exports = {
  loadReviews,
  loadSupportState,
  loadUsers,
  registerUser,
  saveReviews,
  saveSupportState,
  saveUsers,
};
