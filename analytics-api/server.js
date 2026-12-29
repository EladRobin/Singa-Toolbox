import express from "express";
import crypto from "node:crypto";

const app = express();
app.disable("x-powered-by");
const PORT = process.env.PORT || 10000;
const PROPERTY_ID = process.env.GA_PROPERTY_ID || "569558172";
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "https://singa-toolbox.onrender.com";
const REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || "https://singa-analytics-api.onrender.com/oauth2/callback";
const OAUTH_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const pendingStates = new Map();

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin === ALLOWED_ORIGIN) { res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN); res.setHeader("Vary", "Origin"); }
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

function oauthCredentials() {
  const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
  if (!clientId || !clientSecret) throw new Error("Google OAuth client credentials are not configured.");
  return { clientId, clientSecret };
}

function dateRange(req) {
  const allowed = new Set(["7daysAgo", "30daysAgo", "90daysAgo"]);
  return { startDate: allowed.has(req.query.startDate) ? req.query.startDate : "30daysAgo", endDate: req.query.endDate === "yesterday" ? "yesterday" : "today" };
}

async function exchangeGoogleToken(params) {
  const { clientId, clientSecret } = oauthCredentials();
  const response = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...params, client_id: clientId, client_secret: clientSecret })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail = data.error_description || data.error || `Google token endpoint returned HTTP ${response.status}`;
    throw new Error(String(detail));
  }
  return data;
}

async function getFreshAccessToken() {
  const refreshToken = process.env.GOOGLE_OAUTH_REFRESH_TOKEN;
  if (!refreshToken) throw new Error("Google OAuth refresh token is not configured.");
  const tokens = await exchangeGoogleToken({ grant_type: "refresh_token", refresh_token: refreshToken });
  if (!tokens.access_token) throw new Error("Google did not return an access token.");
  return tokens.access_token;
}

async function runAnalyticsReport(body) {
  const token = await getFreshAccessToken();
  const response = await fetch(`https://analyticsdata.googleapis.com/v1beta/properties/${PROPERTY_ID}:runReport`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data.error?.message || `Google Analytics API returned HTTP ${response.status}`;
    throw new Error(message);
  }
  return data;
}

app.get("/healthz", (_req, res) => res.json({
  ok: true,
  configured: Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET && process.env.GOOGLE_OAUTH_REFRESH_TOKEN),
  oauthClientConfigured: Boolean(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET),
  refreshTokenConfigured: Boolean(process.env.GOOGLE_OAUTH_REFRESH_TOKEN),
  propertyConfigured: Boolean(PROPERTY_ID)
}));

app.get("/oauth2/start", (_req, res) => {
  try {
    const { clientId } = oauthCredentials();
    const state = crypto.randomBytes(24).toString("hex");
    pendingStates.set(state, Date.now());
    for (const [key, created] of pendingStates) if (Date.now() - created > 10 * 60 * 1000) pendingStates.delete(key);
    const url = new URL(GOOGLE_AUTH_URL);
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: REDIRECT_URI,
      response_type: "code",
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      scope: OAUTH_SCOPE,
      state
    }).toString();
    res.redirect(url.toString());
  } catch (error) { res.status(503).type("text").send(error.message); }
});

app.get("/oauth2/callback", async (req, res) => {
  const state = String(req.query.state || ""), created = pendingStates.get(state);
  pendingStates.delete(state);
  if (!created || Date.now() - created > 10 * 60 * 1000) return res.status(400).type("text").send("Authorization session expired. Start again from /oauth2/start.");
  if (req.query.error) return res.status(400).type("text").send("Google authorization was not completed: " + String(req.query.error));
  try {
    const tokens = await exchangeGoogleToken({
      grant_type: "authorization_code",
      code: String(req.query.code || ""),
      redirect_uri: REDIRECT_URI
    });
    if (!tokens.refresh_token) return res.status(400).type("text").send("Google did not return a refresh token. Revoke this app's access and authorize again.");
    res.setHeader("Cache-Control", "no-store");
    res.type("html").send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Singa Analytics authorization</title></head><body style="font:16px Arial;max-width:760px;margin:40px auto;padding:0 18px;line-height:1.6"><h2>Google authorization successful</h2><p>Copy the refresh token below into Render as <b>GOOGLE_OAUTH_REFRESH_TOKEN</b>. Treat it like a password. Do not send it in chat or add it to GitHub.</p><textarea readonly style="width:100%;height:130px">${tokens.refresh_token}</textarea><p>After saving it in Render, close this page.</p></body></html>`);
  } catch (error) { console.error("oauth_callback_error", error.message); res.status(500).type("text").send("Could not complete Google authorization. Check Render logs."); }
});

app.get("/api/overview", async (req, res) => {
  try {
    const range = dateRange(req);
    const report = await runAnalyticsReport({
      dateRanges: [range],
      metrics: [{ name:"totalUsers" }, { name:"sessions" }, { name:"screenPageViews" }, { name:"eventCount" }]
    });
    const values = report.rows?.[0]?.metricValues || [];
    res.json({ range, users:Number(values[0]?.value||0), sessions:Number(values[1]?.value||0), pageViews:Number(values[2]?.value||0), events:Number(values[3]?.value||0) });
  } catch (error) { console.error("overview_error", error.message); res.status(500).json({error:"analytics_query_failed",message:error.message}); }
});

app.get("/api/tool-clicks", async (req, res) => {
  try {
    const report = await runAnalyticsReport({
      dateRanges: [dateRange(req)],
      dimensions: [{ name:"eventName" }],
      metrics: [{ name:"eventCount" }],
      dimensionFilter: { filter:{ fieldName:"eventName", stringFilter:{ matchType:"EXACT", value:"click_tool" } } },
      limit: 100
    });
    res.json({rows:(report.rows||[]).map(row=>({event:row.dimensionValues?.[0]?.value||"click_tool",clicks:Number(row.metricValues?.[0]?.value||0)}))});
  } catch (error) { console.error("tool_clicks_error",error.message); res.status(500).json({error:"analytics_query_failed",message:error.message}); }
});

app.listen(PORT,"0.0.0.0",()=>console.log(`Singa Analytics API listening on ${PORT}`));
