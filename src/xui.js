const { randomUUID } = require("node:crypto");

function getXuiConfig() {
  const required = [
    "XUI_BASE_URL",
    "XUI_USERNAME",
    "XUI_PASSWORD",
    "XUI_INBOUND_ID",
    "XUI_SUBSCRIPTION_BASE_URL",
  ];
  const missing = required.filter((name) => !(process.env[name] || "").trim());
  if (missing.length) {
    throw new Error(`Missing 3x-ui settings: ${missing.join(", ")}`);
  }

  const panelUrl = parseUrl(process.env.XUI_BASE_URL, "XUI_BASE_URL", ["http:", "https:"]);
  const subscriptionBaseUrl = parseUrl(
    process.env.XUI_SUBSCRIPTION_BASE_URL,
    "XUI_SUBSCRIPTION_BASE_URL",
    ["http:", "https:"],
  );
  const inboundId = Number(process.env.XUI_INBOUND_ID);
  if (!Number.isSafeInteger(inboundId) || inboundId <= 0) {
    throw new Error("XUI_INBOUND_ID must be a positive integer.");
  }

  panelUrl.pathname = `${panelUrl.pathname.replace(/\/+$/, "")}/`;
  return {
    panelUrl,
    username: process.env.XUI_USERNAME,
    password: process.env.XUI_PASSWORD,
    inboundId,
    subscriptionBaseUrl: subscriptionBaseUrl.toString().replace(/\/+$/, ""),
  };
}

function parseUrl(value, name, allowedProtocols) {
  const protocolLabel = allowedProtocols.includes("http:") ? "HTTP or HTTPS" : "HTTPS";
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid ${protocolLabel} URL.`);
  }
  if (!allowedProtocols.includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error(`${name} must be a ${protocolLabel} URL without credentials, query, or fragment.`);
  }
  return url;
}

async function requestJson(
  url,
  options,
  stage,
  { allowNotFound = false, allowFailure = false } = {},
) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) });
  if (allowNotFound && response.status === 404) {
    return { result: null, response, notFound: true };
  }
  const contentType = response.headers.get("content-type") || "unknown";
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(
      `3x-ui ${stage} returned a non-JSON response (HTTP ${response.status}; content-type ${contentType}).`,
    );
  }
  if ((!response.ok || result?.success === false) && !allowFailure) {
    const detail = typeof result?.msg === "string"
      ? result.msg.replace(/[\r\n\t]+/g, " ").trim().slice(0, 160)
      : "";
    throw new Error(`3x-ui ${stage} failed (HTTP ${response.status})${detail ? `: ${detail}` : ""}.`);
  }
  return { result, response };
}

async function updateExistingClient(email, expiryTime, clientCsrf, config) {
  const updateClientUrl = new URL(
    `panel/api/clients/update/${encodeURIComponent(email)}`,
    config.panelUrl,
  );
  await requestJson(updateClientUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-CSRF-Token": clientCsrf.token,
      ...(clientCsrf.cookie ? { cookie: clientCsrf.cookie } : {}),
    },
    body: JSON.stringify({ email, expiryTime, enable: true }),
  }, "updateClient");
}

async function findExistingClient(email, clientCsrf, config) {
  const getClientUrl = new URL(
    `panel/api/clients/get/${encodeURIComponent(email)}`,
    config.panelUrl,
  );
  const { result, response, notFound } = await requestJson(getClientUrl, {
    method: "GET",
    headers: clientCsrf.cookie ? { cookie: clientCsrf.cookie } : {},
  }, "getClient", { allowNotFound: true, allowFailure: true });
  if (notFound) {
    return null;
  }
  if (!response.ok) {
    throw new Error(`3x-ui getClient failed (HTTP ${response.status}).`);
  }
  if (result?.success === false) {
    if (/not found|record not found/i.test(result.msg || "")) {
      return null;
    }
    throw new Error(`3x-ui getClient failed (HTTP ${response.status}).`);
  }

  const existingClient = result?.obj?.client || result?.obj;
  if (!existingClient || typeof existingClient.subId !== "string" || !existingClient.subId) {
    return null;
  }
  return existingClient;
}

function mergeSessionCookies(previousCookie, response) {
  const cookies = response.headers.getSetCookie?.()
    || [response.headers.get("set-cookie")].filter(Boolean);
  const cookieJar = new Map(
    (previousCookie || "").split(/;\s*/).filter(Boolean).map((cookie) => {
      const separator = cookie.indexOf("=");
      return [cookie.slice(0, separator), cookie];
    }),
  );
  for (const cookie of cookies) {
    const pair = cookie.split(";", 1)[0];
    const separator = pair.indexOf("=");
    if (separator > 0) {
      cookieJar.set(pair.slice(0, separator), pair);
    }
  }
  return [...cookieJar.values()].join("; ");
}

async function getCsrfToken(panelUrl, cookie = "") {
  const csrfUrl = new URL("csrf-token", panelUrl);
  const { result, response } = await requestJson(csrfUrl, {
    method: "GET",
    headers: cookie ? { cookie } : {},
  }, "csrf-token");
  if (typeof result?.obj !== "string" || !result.obj) {
    throw new Error("3x-ui csrf-token response did not contain a token.");
  }
  return {
    token: result.obj,
    cookie: mergeSessionCookies(cookie, response),
  };
}

async function createTrialSubscription(user, expiresAt) {
  const config = getXuiConfig();
  const loginCsrf = await getCsrfToken(config.panelUrl);
  const loginUrl = new URL("login", config.panelUrl);
  const { response: loginResponse } = await requestJson(loginUrl, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "X-CSRF-Token": loginCsrf.token,
      ...(loginCsrf.cookie ? { cookie: loginCsrf.cookie } : {}),
    },
    body: new URLSearchParams({ username: config.username, password: config.password }),
  }, "login");
  const loginCookie = mergeSessionCookies(loginCsrf.cookie, loginResponse);
  const clientCsrf = await getCsrfToken(config.panelUrl, loginCookie);
  const existingSubId = getSubscriptionId(user.vpnSubscriptionUrl);
  const reusingClient = Boolean(user.vpnClientId && existingSubId);
  const clientId = reusingClient ? user.vpnClientId : randomUUID();
  const subId = reusingClient ? existingSubId : randomUUID();
  const expiryTime = Date.parse(expiresAt);
  if (!Number.isFinite(expiryTime)) {
    throw new Error("Trial expiration time is invalid.");
  }

  const client = {
    id: clientId,
    email: `tg-${user.id}-trial`,
    enable: true,
    limitIp: 0,
    totalGB: 0,
    expiryTime,
    tgId: Number(user.id),
    subId,
    comment: `Telegram trial for ${user.id}`,
  };
  const headers = {
    "content-type": "application/json",
    "X-CSRF-Token": clientCsrf.token,
    ...(clientCsrf.cookie ? { cookie: clientCsrf.cookie } : {}),
  };

  if (reusingClient) {
    await updateExistingClient(client.email, expiryTime, clientCsrf, config);
    return {
      clientId,
      subscriptionUrl: `${config.subscriptionBaseUrl}/${subId}`,
    };
  }

  const addClientUrl = new URL("panel/api/clients/add", config.panelUrl);
  let addClientResult;
  try {
    addClientResult = await requestJson(addClientUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({ client, inboundIds: [config.inboundId] }),
    }, "addClient", { allowNotFound: true });
  } catch (error) {
    if (!/email already in use/i.test(error.message)) {
      throw error;
    }
    const existingClient = await findExistingClient(client.email, clientCsrf, config);
    if (!existingClient) {
      throw error;
    }
    await updateExistingClient(client.email, expiryTime, clientCsrf, config);
    return {
      clientId: existingClient.id || existingClient.uuid || clientId,
      subscriptionUrl: `${config.subscriptionBaseUrl}/${existingClient.subId}`,
    };
  }

  if (addClientResult.notFound) {
    const legacyAddClientUrl = new URL("panel/api/inbounds/addClient", config.panelUrl);
    try {
      await requestJson(legacyAddClientUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          id: config.inboundId,
          settings: JSON.stringify({ clients: [{ ...client, tgId: String(user.id) }] }),
        }),
      }, "addClient legacy endpoint");
    } catch (error) {
      throw new Error(`Current addClient endpoint returned HTTP 404; ${error.message}`);
    }
  }

  return {
    clientId,
    subscriptionUrl: `${config.subscriptionBaseUrl}/${subId}`,
  };
}

function getSubscriptionId(subscriptionUrl) {
  if (!subscriptionUrl) {
    return "";
  }
  try {
    return new URL(subscriptionUrl).pathname.split("/").filter(Boolean).at(-1) || "";
  } catch {
    return "";
  }
}

module.exports = { createTrialSubscription, getXuiConfig };