import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "dotenv/config";
import express from "express";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, "config.json");
const DIST_PATH = path.join(__dirname, "..", "client", "dist");
const PORT = Number(process.env.PORT) || 3000;
const BOT_TOKEN = process.env.BOT_TOKEN;
const ALLOWED_USER_ID = Number(process.env.ALLOWED_USER_ID);
const MAX_LOGS = 20;
const MIN_INTERVAL_MINUTES = 5;

const defaults = {
  enabled: false,
  intervalMinutes: 60,
  jitterMinutes: 0,
  activeHours: { startHour: 0, endHour: 23, timezone: "UTC" },
  message: "",
  disableWebPagePreview: false,
  inlineButton: { enabled: false, text: "", url: "" },
  delayBetweenGroupsMs: 2000,
  groups: [],
  lastPostedAt: 0,
  logs: []
};

if (!BOT_TOKEN || !Number.isSafeInteger(ALLOWED_USER_ID) || ALLOWED_USER_ID <= 0) {
  throw new Error("Set BOT_TOKEN and a valid ALLOWED_USER_ID in the environment.");
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeConfig(input) {
  if (!isRecord(input)) throw new Error("Configuration must be a JSON object.");
  const activeHours = input.activeHours;
  const inlineButton = input.inlineButton;
  if (!isRecord(activeHours) || !isRecord(inlineButton) || !Array.isArray(input.groups)) {
    throw new Error("Configuration has an invalid structure.");
  }

  const intervalMinutes = Number(input.intervalMinutes);
  const jitterMinutes = Number(input.jitterMinutes);
  const startHour = Number(activeHours.startHour);
  const endHour = Number(activeHours.endHour);
  const delayBetweenGroupsMs = Number(input.delayBetweenGroupsMs);
  if (!Number.isFinite(intervalMinutes) || intervalMinutes < MIN_INTERVAL_MINUTES || intervalMinutes > 10080) {
    throw new Error("Interval must be between 5 and 10080 minutes.");
  }
  if (!Number.isFinite(jitterMinutes) || jitterMinutes < 0 || jitterMinutes > 1440) {
    throw new Error("Jitter must be between 0 and 1440 minutes.");
  }
  if (!Number.isInteger(startHour) || startHour < 0 || startHour > 23 ||
      !Number.isInteger(endHour) || endHour < 0 || endHour > 23) {
    throw new Error("Active hours must be whole hours from 0 to 23.");
  }
  if (!Number.isInteger(delayBetweenGroupsMs) || delayBetweenGroupsMs < 0 || delayBetweenGroupsMs > 60000) {
    throw new Error("Delay between groups must be between 0 and 60000 milliseconds.");
  }
  const timezone = String(activeHours.timezone || "UTC");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw new Error("Active-hours timezone is invalid.");
  }

  const groups = input.groups.map((group) => {
    if (!isRecord(group)) throw new Error("Each group must be an object.");
    const id = String(group.id || "").trim();
    const name = String(group.name || "").trim();
    if (!id || id.length > 128 || !name || name.length > 100) {
      throw new Error("Each group needs a valid chat ID and label.");
    }
    if (!/^(?:-?\d{5,20}|@[A-Za-z0-9_]{5,32})$/.test(id)) {
      throw new Error(`Invalid Telegram chat ID: ${id}`);
    }
    return {
      id,
      name,
      active: Boolean(group.active),
      lastStatus: String(group.lastStatus || "").slice(0, 500)
    };
  });
  if (new Set(groups.map((group) => group.id)).size !== groups.length) {
    throw new Error("Group chat IDs must be unique.");
  }

  const message = String(input.message || "");
  if (message.length > 4096) throw new Error("Message cannot exceed 4096 characters.");
  const button = {
    enabled: Boolean(inlineButton.enabled),
    text: String(inlineButton.text || "").trim(),
    url: String(inlineButton.url || "").trim()
  };
  if (button.enabled) {
    if (!button.text || button.text.length > 64) throw new Error("Button text must be 1–64 characters.");
    let url;
    try {
      url = new URL(button.url);
    } catch {
      throw new Error("Button URL must be a valid HTTPS URL.");
    }
    if (url.protocol !== "https:") throw new Error("Button URL must use HTTPS.");
  }

  const logs = Array.isArray(input.logs) ? input.logs.slice(-MAX_LOGS).map((entry) => ({
    timestamp: Number(entry.timestamp) || Date.now(),
    groupName: String(entry.groupName || "").slice(0, 100),
    status: String(entry.status || "").slice(0, 40),
    error: String(entry.error || "").slice(0, 500)
  })) : [];
  return {
    ...defaults,
    enabled: Boolean(input.enabled),
    intervalMinutes,
    jitterMinutes,
    activeHours: { startHour, endHour, timezone },
    message,
    disableWebPagePreview: Boolean(input.disableWebPagePreview),
    inlineButton: button,
    delayBetweenGroupsMs,
    groups,
    lastPostedAt: Math.max(0, Number(input.lastPostedAt) || 0),
    logs
  };
}

async function saveConfig(config) {
  const tempPath = `${CONFIG_PATH}.tmp`;
  await fs.writeFile(tempPath, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  await fs.rename(tempPath, CONFIG_PATH);
}

async function loadConfig() {
  try {
    const parsed = JSON.parse(await fs.readFile(CONFIG_PATH, "utf8"));
    const normalized = normalizeConfig(parsed);
    await saveConfig(normalized);
    return normalized;
  } catch (error) {
    if (error.code === "ENOENT") {
      await saveConfig(defaults);
      return structuredClone(defaults);
    }
    throw new Error(`Unable to load ${CONFIG_PATH}: ${error.message}`);
  }
}

let config = await loadConfig();
let broadcastRunning = false;
let updateOffset = 0;
let discoveryStatus = {
  state: "starting",
  message: "Connecting to Telegram for group discovery."
};
let nextScheduledAt = config.lastPostedAt
  ? config.lastPostedAt + getIntervalMs(config)
  : Date.now() + getIntervalMs(config);

function getIntervalMs(settings) {
  return (settings.intervalMinutes + Math.random() * settings.jitterMinutes) * 60_000;
}

function verifyInitData(initData) {
  if (typeof initData !== "string" || !initData || initData.length > 8192) return false;
  const params = new URLSearchParams(initData);
  const receivedHash = params.get("hash");
  const authDate = Number(params.get("auth_date"));
  const userText = params.get("user");
  if (!receivedHash || !/^[a-f0-9]{64}$/i.test(receivedHash) ||
      !Number.isFinite(authDate) || !userText) return false;

  const ageSeconds = Math.floor(Date.now() / 1000) - authDate;
  if (ageSeconds < -60 || ageSeconds > 86400) return false;

  let user;
  try {
    user = JSON.parse(userText);
  } catch {
    return false;
  }
  if (Number(user.id) !== ALLOWED_USER_ID) return false;

  const dataCheckString = [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secretKey = crypto.createHmac("sha256", "WebAppData").update(BOT_TOKEN).digest();
  const expectedHash = crypto.createHmac("sha256", secretKey).update(dataCheckString).digest();
  const actualHash = Buffer.from(receivedHash, "hex");
  return actualHash.length === expectedHash.length && crypto.timingSafeEqual(actualHash, expectedHash);
}

function getClientConfig() {
  return { ...config, groupDiscovery: { ...discoveryStatus } };
}

function setDiscoveryStatus(state, message) {
  if (discoveryStatus.state === state && discoveryStatus.message === message) return;
  discoveryStatus = { state, message };
  if (state === "error") console.error("Telegram group discovery:", message);
}

async function callTelegram(method, body, timeoutMs = 15_000) {
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(result.description || `Telegram API returned HTTP ${response.status}.`);
  }
  return result.result;
}

function isPresentMember(member) {
  return member?.status === "creator" ||
    member?.status === "administrator" ||
    member?.status === "member" ||
    (member?.status === "restricted" && member.is_member);
}

async function isOwnerInChat(chatId) {
  try {
    return isPresentMember(await callTelegram("getChatMember", { chat_id: chatId, user_id: ALLOWED_USER_ID }));
  } catch (error) {
    console.error(`Could not check owner membership in ${chatId}:`, error.message);
    return false;
  }
}

async function addDiscoveredGroup(chat, lastStatus) {
  const chatId = String(chat.id);
  if (config.groups.some((group) => group.id === chatId)) return;
  config.groups.push({
    id: chatId,
    name: String(chat.title || `Group ${chatId}`).slice(0, 100),
    active: false,
    lastStatus
  });
  await saveConfig(config);
}

// Fires (only when the bot is an admin) when someone joins a group the bot is already in.
async function handleChatMemberUpdate(update) {
  const change = update.chat_member;
  const chat = change?.chat;
  if (!chat || !["group", "supergroup"].includes(chat.type)) return;
  if (Number(change.new_chat_member?.user?.id) !== ALLOWED_USER_ID) return;
  if (!isPresentMember(change.new_chat_member)) return;
  await addDiscoveredGroup(chat, "You joined a group the bot is in; enable it when ready");
}

async function handleMembershipUpdate(update) {
  if (update.chat_member) return handleChatMemberUpdate(update);
  const change = update.my_chat_member;
  const chat = change?.chat;
  if (!chat || !["group", "supergroup"].includes(chat.type)) return;

  const botIsInGroup = isPresentMember(change.new_chat_member);
  const chatId = String(chat.id);
  const existingGroup = config.groups.find((group) => group.id === chatId);

  if (botIsInGroup && !existingGroup) {
    if (Number(change.from?.id) === ALLOWED_USER_ID) {
      await addDiscoveredGroup(chat, "Bot added; enable this group when ready");
    } else if (await isOwnerInChat(chat.id)) {
      await addDiscoveredGroup(chat, "Bot added by another member; you are in this group. Enable when ready");
    }
  } else if (!botIsInGroup && existingGroup && existingGroup.active) {
    existingGroup.active = false;
    existingGroup.lastStatus = "Bot removed; posting disabled";
    await saveConfig(config);
  } else if (!botIsInGroup && existingGroup && existingGroup.lastStatus !== "Bot removed; posting disabled") {
    existingGroup.lastStatus = "Bot removed; posting disabled";
    await saveConfig(config);
  }
}

async function runGroupDiscovery() {
  const endpoint = `https://api.telegram.org/bot${BOT_TOKEN}/getUpdates`;
  while (true) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          offset: updateOffset,
          timeout: 25,
          allowed_updates: ["my_chat_member", "chat_member"]
        }),
        signal: AbortSignal.timeout(35_000)
      });
      const result = await response.json();
      if (!response.ok || !result.ok) {
        throw new Error(result.description || `Telegram API returned HTTP ${response.status}.`);
      }

      setDiscoveryStatus("connected", "Listening for groups the bot joins that you are also a member of. New groups start inactive.");
      for (const update of result.result) {
        await handleMembershipUpdate(update);
        updateOffset = update.update_id + 1;
      }
    } catch (error) {
      setDiscoveryStatus(
        "error",
        `Could not read Telegram group updates: ${error.message}. Check that no webhook or other getUpdates poller is configured.`
      );
      await new Promise((resolve) => setTimeout(resolve, 10_000));
    }
  }
}

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "64kb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  next();
});

app.get("/health", (_req, res) => res.status(200).json({ status: "ok" }));

app.use("/api", (req, res, next) => {
  if (!verifyInitData(req.get("x-telegram-init-data"))) {
    return res.status(401).json({ error: "Unauthorized Telegram Mini App session." });
  }
  next();
});

app.get("/api/config", (_req, res) => {
  res.json(getClientConfig());
});

app.post("/api/config", async (req, res, next) => {
  try {
    const updated = normalizeConfig(req.body);
    await saveConfig(updated);
    config = updated;
    nextScheduledAt = Date.now() + getIntervalMs(config);
    res.json(getClientConfig());
  } catch (error) {
    if (error instanceof SyntaxError) return res.status(400).json({ error: "Invalid JSON body." });
    if (error.code === "ENOENT" || error.code === "EACCES") return next(error);
    res.status(400).json({ error: error.message });
  }
});

async function sendMessage(chatId, text, settings) {
  const payload = {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: settings.disableWebPagePreview
  };
  if (settings.inlineButton.enabled) {
    payload.reply_markup = {
      inline_keyboard: [[{ text: settings.inlineButton.text, url: settings.inlineButton.url }]]
    };
  }
  const response = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000)
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(result.description || `Telegram API returned HTTP ${response.status}.`);
  }
}

function appendLog(target, entry) {
  target.logs = [...target.logs, entry].slice(-MAX_LOGS);
}

async function deliverGroup(group, settings, text) {
  const timestamp = Date.now();
  try {
    await sendMessage(group.id, text, settings);
    group.lastStatus = "Sent";
    appendLog(config, { timestamp, groupName: group.name, status: "Sent", error: "" });
  } catch (error) {
    group.lastStatus = `Failed: ${error.message}`;
    appendLog(config, { timestamp, groupName: group.name, status: "Failed", error: error.message });
  }
}

async function broadcast({ testGroupId } = {}) {
  if (broadcastRunning) throw new Error("A broadcast is already in progress.");
  if (!config.message.trim()) throw new Error("Add a message before posting.");
  const targets = testGroupId
    ? [{ id: testGroupId, name: "Test group", active: true, lastStatus: "" }]
    : config.groups.filter((group) => group.active);
  if (!targets.length) throw new Error("There are no active groups to post to.");

  broadcastRunning = true;
  const settings = structuredClone(config);
  try {
    for (let index = 0; index < targets.length; index += 1) {
      await deliverGroup(targets[index], settings, settings.message);
      if (!testGroupId && index < targets.length - 1 && settings.delayBetweenGroupsMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, settings.delayBetweenGroupsMs));
      }
    }
    if (!testGroupId) {
      config.lastPostedAt = Date.now();
      nextScheduledAt = config.lastPostedAt + getIntervalMs(config);
    }
    await saveConfig(config);
  } finally {
    broadcastRunning = false;
  }
  return testGroupId ? targets[0].lastStatus : { lastPostedAt: config.lastPostedAt, logs: config.logs };
}

app.post("/api/post-now", async (_req, res) => {
  try {
    res.json(await broadcast());
  } catch (error) {
    res.status(error.message.includes("already in progress") ? 409 : 400).json({ error: error.message });
  }
});

app.post("/api/test-group", async (req, res) => {
  try {
    const groupId = String(req.body?.id || "").trim();
    if (!/^(?:-?\d{5,20}|@[A-Za-z0-9_]{5,32})$/.test(groupId)) {
      return res.status(400).json({ error: "Provide a valid Telegram chat ID or @username." });
    }
    const status = await broadcast({ testGroupId: groupId });
    res.json({ status });
  } catch (error) {
    res.status(error.message.includes("already in progress") ? 409 : 400).json({ error: error.message });
  }
});

app.use(express.static(DIST_PATH, { index: false, fallthrough: true }));
app.get("*", async (_req, res, next) => {
  try {
    await fs.access(path.join(DIST_PATH, "index.html"));
    res.sendFile(path.join(DIST_PATH, "index.html"));
  } catch {
    res.status(503).send("Mini App frontend is not built. Run npm run build.");
  }
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: "Internal server error." });
});

function isWithinActiveHours(settings, timestamp = Date.now()) {
  const { startHour, endHour, timezone } = settings.activeHours;
  const hour = Number(new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    hourCycle: "h23"
  }).format(timestamp));
  if (startHour === endHour) return true;
  return startHour < endHour
    ? hour >= startHour && hour < endHour
    : hour >= startHour || hour < endHour;
}

setInterval(async () => {
  if (!config.enabled || broadcastRunning || Date.now() < nextScheduledAt) return;
  if (!isWithinActiveHours(config)) return;
  try {
    await broadcast();
  } catch (error) {
    console.error("Scheduled broadcast failed:", error.message);
    nextScheduledAt = Date.now() + getIntervalMs(config);
  }
}, 30_000).unref();

app.listen(PORT, "0.0.0.0", () => {
  console.log(`Telegram Mini App server listening on port ${PORT}`);
  void runGroupDiscovery();
});
