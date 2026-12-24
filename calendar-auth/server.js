"use strict";

const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const { google } = require("googleapis");
const admin = require("firebase-admin");

const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "32kb" }));
app.use(cors({
  origin: process.env.FRONTEND_ORIGIN || "https://singa-toolbox.onrender.com",
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization"]
}));

const PORT = Number(process.env.PORT || 10000);
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || "https://singa-toolbox.onrender.com";
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET;
const GOOGLE_REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI;
const STATE_SECRET = process.env.STATE_SECRET;
const TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY;

let db = null;
let firebaseInitError = null;

try {
  if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not configured");
  }
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
  if (serviceAccount.private_key) {
    serviceAccount.private_key = serviceAccount.private_key.replace(/\\n/g, "\n");
  }
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
  }
  db = admin.firestore();
} catch (error) {
  firebaseInitError = error.message;
}

function oauthClient() {
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REDIRECT_URI) {
    throw new Error("Google OAuth environment variables are not configured");
  }
  return new google.auth.OAuth2(
    GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET,
    GOOGLE_REDIRECT_URI
  );
}

function encryptionKey() {
  if (!TOKEN_ENCRYPTION_KEY) throw new Error("TOKEN_ENCRYPTION_KEY is not configured");
  const key = Buffer.from(TOKEN_ENCRYPTION_KEY, "base64");
  if (key.length !== 32) throw new Error("TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key");
  return key;
}

function encryptToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: ciphertext.toString("base64")
  };
}

function decryptToken(record) {
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    Buffer.from(record.iv, "base64")
  );
  decipher.setAuthTag(Buffer.from(record.tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(record.data, "base64")),
    decipher.final()
  ]).toString("utf8");
}

function signState(payload) {
  if (!STATE_SECRET) throw new Error("STATE_SECRET is not configured");
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", STATE_SECRET).update(encoded).digest("base64url");
  return encoded + "." + signature;
}

function verifyState(state) {
  if (!STATE_SECRET || typeof state !== "string") throw new Error("Invalid OAuth state");
  const parts = state.split(".");
  if (parts.length !== 2) throw new Error("Invalid OAuth state");
  const expected = crypto.createHmac("sha256", STATE_SECRET).update(parts[0]).digest();
  const actual = Buffer.from(parts[1], "base64url");
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    throw new Error("Invalid OAuth state signature");
  }
  const payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  if (!payload.uid || !payload.exp || payload.exp < Date.now()) {
    throw new Error("OAuth state expired");
  }
  return payload;
}

async function requireFirebaseUser(req, res, next) {
  try {
    if (!db) return res.status(503).json({ error: "Firebase Admin is not configured" });
    const header = req.headers.authorization || "";
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) return res.status(401).json({ error: "Missing Firebase ID token" });
    req.firebaseUser = await admin.auth().verifyIdToken(match[1]);
    next();
  } catch (error) {
    res.status(401).json({ error: "Firebase authentication failed" });
  }
}

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    service: "singa-calendar-auth",
    firebaseConfigured: Boolean(db),
    missingConfiguration: [
      !GOOGLE_CLIENT_ID && "GOOGLE_CLIENT_ID",
      !GOOGLE_CLIENT_SECRET && "GOOGLE_CLIENT_SECRET",
      !GOOGLE_REDIRECT_URI && "GOOGLE_REDIRECT_URI",
      !STATE_SECRET && "STATE_SECRET",
      !TOKEN_ENCRYPTION_KEY && "TOKEN_ENCRYPTION_KEY",
      !db && "FIREBASE_SERVICE_ACCOUNT_JSON"
    ].filter(Boolean)
  });
});

app.post("/auth/google/start", requireFirebaseUser, async (req, res) => {
  try {
    const client = oauthClient();
    const state = signState({
      uid: req.firebaseUser.uid,
      exp: Date.now() + 10 * 60 * 1000,
      nonce: crypto.randomBytes(16).toString("hex")
    });
    const url = client.generateAuthUrl({
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: true,
      scope: ["https://www.googleapis.com/auth/calendar.events.readonly"],
      state
    });
    res.json({ url });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get("/auth/google/callback", async (req, res) => {
  try {
    if (req.query.error) {
      return res.redirect(FRONTEND_ORIGIN + "/?calendar=error&reason=consent_denied");
    }
    const state = verifyState(req.query.state);
    const client = oauthClient();
    const { tokens } = await client.getToken(String(req.query.code || ""));
    if (!tokens.refresh_token) {
      const existing = await db.collection("calendarOAuthTokens").doc(state.uid).get();
      if (!existing.exists) {
        throw new Error("Google did not return a refresh token. Revoke this app's access in Google Account permissions and connect again.");
      }
    } else {
      const encrypted = encryptToken(tokens.refresh_token);
      await db.collection("calendarOAuthTokens").doc(state.uid).set({
        ...encrypted,
        provider: "google",
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }
    res.redirect(FRONTEND_ORIGIN + "/?calendar=connected");
  } catch (error) {
    const reason = encodeURIComponent(error.message.slice(0, 160));
    res.redirect(FRONTEND_ORIGIN + "/?calendar=error&reason=" + reason);
  }
});

app.get("/calendar/events", requireFirebaseUser, async (req, res) => {
  try {
    const snapshot = await db.collection("calendarOAuthTokens").doc(req.firebaseUser.uid).get();
    if (!snapshot.exists) {
      return res.status(404).json({ error: "Google Calendar is not connected", connectRequired: true });
    }
    const refreshToken = decryptToken(snapshot.data());
    const client = oauthClient();
    client.setCredentials({ refresh_token: refreshToken });

    const now = new Date();
    const defaultEnd = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const timeMin = req.query.timeMin ? new Date(String(req.query.timeMin)) : now;
    const timeMax = req.query.timeMax ? new Date(String(req.query.timeMax)) : defaultEnd;
    if (Number.isNaN(timeMin.getTime()) || Number.isNaN(timeMax.getTime())) {
      return res.status(400).json({ error: "Invalid timeMin or timeMax" });
    }

    const calendar = google.calendar({ version: "v3", auth: client });
    const result = await calendar.events.list({
      calendarId: "primary",
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      singleEvents: true,
      orderBy: "startTime",
      maxResults: 250
    });
    res.json({ items: result.data.items || [] });
  } catch (error) {
    console.error("Calendar events request failed", {
      code: error.code || null,
      status: error.response?.status || null,
      message: error.message || "Unknown error",
      reasons: Array.isArray(error.errors) ? error.errors.map(item => ({ reason: item.reason, message: item.message })) : []
    });
    const status = error.code === 401 || error.code === 403 ? 502 : 500;
    res.status(status).json({ error: "Unable to retrieve Google Calendar events" });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("Singa Calendar OAuth service listening on port " + PORT);
  if (firebaseInitError) console.warn("Firebase Admin configuration is missing or invalid.");
});
