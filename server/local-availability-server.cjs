const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PORT = Number(process.env.UTU_AVAILABILITY_PORT || 8787);
const HOST = process.env.UTU_AVAILABILITY_HOST || "127.0.0.1";
const TIMEZONE = "America/Chicago";
const CALENDAR_ID = "c_9e75bf3b2069b5cb68bce4be625c4b2b95baef1339a9203afb9651b6154c6c1f@group.calendar.google.com";
const DEFAULT_DAYS = 7;

function hermesHome() {
  if (process.env.HERMES_HOME) return process.env.HERMES_HOME;
  if (process.env.LOCALAPPDATA) return path.join(process.env.LOCALAPPDATA, "hermes");
  return path.join(os.homedir(), ".hermes");
}

const TOKEN_PATH = process.env.GOOGLE_TOKEN_PATH || path.join(hermesHome(), "google_token.json");
const CLIENT_SECRET_PATH = process.env.GOOGLE_CLIENT_SECRET_PATH || path.join(hermesHome(), "google_client_secret.json");

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function hasCredentialFiles() {
  return {
    tokenPath: TOKEN_PATH,
    clientSecretPath: CLIENT_SECRET_PATH,
    hasTokenFile: fs.existsSync(TOKEN_PATH),
    hasClientSecretFile: fs.existsSync(CLIENT_SECRET_PATH),
  };
}

function clientConfig(clientSecretFile) {
  const root = clientSecretFile.installed || clientSecretFile.web || clientSecretFile;
  return {
    clientId: root.client_id,
    clientSecret: root.client_secret,
    tokenUri: root.token_uri || "https://oauth2.googleapis.com/token",
  };
}

async function accessTokenFromLocalHermesCredentials() {
  const files = hasCredentialFiles();
  if (!files.hasTokenFile || !files.hasClientSecretFile) {
    const missing = [];
    if (!files.hasTokenFile) missing.push("Hermes Google token file");
    if (!files.hasClientSecretFile) missing.push("Hermes Google OAuth client file");
    const error = new Error(`${missing.join(" and ")} missing. Keep using mock mode until local server-side OAuth is configured.`);
    error.statusCode = 503;
    error.publicMessage = error.message;
    throw error;
  }

  const token = readJson(TOKEN_PATH);
  const client = clientConfig(readJson(CLIENT_SECRET_PATH));
  const tokenAccess = token.access_token || token.token;
  const expiryMs = Number(token.expiry_date || Date.parse(token.expiry || ""));

  if (tokenAccess && expiryMs > Date.now() + 60000) {
    return tokenAccess;
  }

  const refreshToken = token.refresh_token;
  const clientId = token.client_id || client.clientId;
  const clientSecret = token.client_secret || client.clientSecret;
  const tokenUri = token.token_uri || client.tokenUri;

  if (!refreshToken || !clientId || !clientSecret) {
    const error = new Error("Local Google OAuth credentials cannot refresh safely. Re-authorize Hermes Google Workspace access before using real read-only availability.");
    error.statusCode = 503;
    error.publicMessage = error.message;
    throw error;
  }

  const response = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });

  if (!response.ok) {
    const error = new Error("Google OAuth refresh failed. Keep using mock mode until Hermes Google auth is refreshed.");
    error.statusCode = 503;
    error.publicMessage = error.message;
    throw error;
  }

  const refreshed = await response.json();
  if (!refreshed.access_token) {
    const error = new Error("Google OAuth refresh did not return a usable access token.");
    error.statusCode = 503;
    error.publicMessage = error.message;
    throw error;
  }
  return refreshed.access_token;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function centralDateFromOffset(offsetDays = 0, baseDate = new Date()) {
  const utcNoon = Date.UTC(baseDate.getUTCFullYear(), baseDate.getUTCMonth(), baseDate.getUTCDate() + offsetDays, 12, 0, 0);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(utcNoon));
  const lookup = Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
  return `${lookup.year}-${lookup.month}-${lookup.day}`;
}

function slot(date, hour, status, message) {
  return {
    date,
    start: `${date}T${pad(hour)}:00:00-05:00`,
    end: `${date}T${pad(hour + 1)}:00:00-05:00`,
    status,
    message,
  };
}

function candidateSlots(startDate, days) {
  const base = startDate ? new Date(`${startDate}T12:00:00-05:00`) : new Date();
  const slots = [];
  for (let day = 0; day < days; day += 1) {
    const date = centralDateFromOffset(day, base);
    slots.push(
      slot(date, 10, "available", "Available."),
      slot(date, 14, "available", "Available."),
      slot(date, 18, "approval_required", "Needs approval before confirmation."),
    );
  }
  return slots;
}

function overlaps(slotStart, slotEnd, busyStart, busyEnd) {
  return slotStart < busyEnd && slotEnd > busyStart;
}

async function freeBusy(startDate, days) {
  const accessToken = await accessTokenFromLocalHermesCredentials();
  const start = `${startDate}T00:00:00-05:00`;
  const endDate = centralDateFromOffset(days, new Date(`${startDate}T12:00:00-05:00`));
  const end = `${endDate}T23:59:59-05:00`;

  const response = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + accessToken,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      timeMin: start,
      timeMax: end,
      timeZone: TIMEZONE,
      items: [{ id: CALENDAR_ID }],
    }),
  });

  if (!response.ok) {
    const error = new Error(`Google Calendar freeBusy failed with HTTP ${response.status}.`);
    error.statusCode = 502;
    error.publicMessage = "Real read-only availability could not be loaded. Mock mode is still safe.";
    throw error;
  }

  const data = await response.json();
  return data.calendars?.[CALENDAR_ID]?.busy || [];
}

async function realReadonlyAvailability(url) {
  const startDate = url.searchParams.get("start") || centralDateFromOffset(0);
  const days = Math.min(Number(url.searchParams.get("days") || DEFAULT_DAYS), 14);
  const slots = candidateSlots(startDate, days);
  const busy = await freeBusy(startDate, days);
  const safeSlots = slots.map((candidate) => {
    const candidateStart = new Date(candidate.start);
    const candidateEnd = new Date(candidate.end);
    const isBusy = busy.some((block) => overlaps(candidateStart, candidateEnd, new Date(block.start), new Date(block.end)));
    if (!isBusy) return candidate;
    return {
      date: candidate.date,
      start: candidate.start,
      end: candidate.end,
      status: "unavailable",
      message: "Unavailable.",
    };
  });

  return {
    mode: "real-readonly",
    calendarName: "UDA Bookings",
    timezone: TIMEZONE,
    slots: safeSlots,
    message: "Real read-only UDA Bookings availability. Private calendar details are intentionally stripped.",
  };
}

function mockAvailability(url) {
  const startDate = url.searchParams.get("start") || centralDateFromOffset(0);
  const days = Math.min(Number(url.searchParams.get("days") || DEFAULT_DAYS), 14);
  const slots = [];
  const base = new Date(`${startDate}T12:00:00-05:00`);
  for (let day = 0; day < days; day += 1) {
    const date = centralDateFromOffset(day, base);
    slots.push(
      slot(date, 10, "available", "Available prototype slot."),
      slot(date, 14, "approval_required", "Needs approval before confirmation."),
      slot(date, 18, "unavailable", "Unavailable."),
    );
  }
  return {
    mode: "mock",
    timezone: TIMEZONE,
    slots,
    message: "Mock availability only. No Google Calendar request was made.",
  };
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "http://127.0.0.1:4173",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Accept",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body, null, 2));
}

async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);

  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return;
  }

  try {
    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, { ok: true, mode: "local-only", credentialGate: hasCredentialFiles() });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/availability") {
      const mode = url.searchParams.get("mode") || "mock";
      const body = mode === "real-readonly" ? await realReadonlyAvailability(url) : mockAvailability(url);
      sendJson(res, 200, body);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/booking-holds") {
      sendJson(res, 501, {
        status: "disabled",
        publicMessage: "Booking holds are not implemented in this milestone. No booking was created.",
      });
      return;
    }

    if (req.method === "DELETE" && url.pathname.startsWith("/api/booking-holds/")) {
      sendJson(res, 501, {
        status: "disabled",
        publicMessage: "Booking hold deletion is a future contract only. No booking record exists in this milestone.",
      });
      return;
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (error) {
    sendJson(res, error.statusCode || 500, {
      status: "error",
      publicMessage: error.publicMessage || "Local availability server error.",
    });
  }
}

if (process.argv.includes("--check")) {
  const files = hasCredentialFiles();
  const safe = {
    hasTokenFile: files.hasTokenFile,
    hasClientSecretFile: files.hasClientSecretFile,
    tokenPath: files.hasTokenFile ? "present outside public repo" : "missing",
    clientSecretPath: files.hasClientSecretFile ? "present outside public repo" : "missing",
    realReadonlyPossible: files.hasTokenFile && files.hasClientSecretFile,
    browserCredentialExposure: false,
    eventDetailsReturned: false,
    createsEvents: false,
  };
  console.log(JSON.stringify(safe, null, 2));
} else {
  http.createServer(handler).listen(PORT, HOST, () => {
    console.log(`Local UDA availability server listening at http://${HOST}:${PORT}`);
    console.log("Default mode is safe read-only. POST/DELETE booking holds are disabled.");
  });
}
