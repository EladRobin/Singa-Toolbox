import express from "express";
import { BetaAnalyticsDataClient } from "@google-analytics/data";

const app = express();
app.disable("x-powered-by");

const PORT = process.env.PORT || 10000;
const PROPERTY_ID = process.env.GA_PROPERTY_ID || "569558172";
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "https://singa-toolbox.onrender.com";

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin === ALLOWED_ORIGIN) {
    res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGIN);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

function getClient() {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    const credentials = JSON.parse(raw);
    return new BetaAnalyticsDataClient({ credentials });
  } catch {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON");
  }
}

function dateRange(req) {
  const allowed = new Set(["7daysAgo", "30daysAgo", "90daysAgo"]);
  const startDate = allowed.has(req.query.startDate) ? req.query.startDate : "30daysAgo";
  const endDate = req.query.endDate === "yesterday" ? "yesterday" : "today";
  return { startDate, endDate };
}

app.get("/healthz", (_req, res) => res.json({ ok: true, configured: Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_JSON), propertyConfigured: Boolean(PROPERTY_ID) }));

app.get("/api/overview", async (req, res) => {
  try {
    const client = getClient();
    if (!client) return res.status(503).json({ error: "analytics_not_configured", message: "Google Analytics service credentials have not been configured yet." });
    const [report] = await client.runReport({
      property: `properties/${PROPERTY_ID}`,
      dateRanges: [dateRange(req)],
      metrics: [{ name: "totalUsers" }, { name: "sessions" }, { name: "screenPageViews" }, { name: "eventCount" }]
    });
    const values = report.rows?.[0]?.metricValues || [];
    res.json({
      range: dateRange(req),
      users: Number(values[0]?.value || 0),
      sessions: Number(values[1]?.value || 0),
      pageViews: Number(values[2]?.value || 0),
      events: Number(values[3]?.value || 0)
    });
  } catch (error) {
    console.error("overview_error", error.message);
    res.status(500).json({ error: "analytics_query_failed", message: error.message });
  }
});

app.get("/api/tool-clicks", async (req, res) => {
  try {
    const client = getClient();
    if (!client) return res.status(503).json({ error: "analytics_not_configured", message: "Google Analytics service credentials have not been configured yet." });
    const [report] = await client.runReport({
      property: `properties/${PROPERTY_ID}`,
      dateRanges: [dateRange(req)],
      dimensions: [{ name: "eventName" }],
      metrics: [{ name: "eventCount" }],
      dimensionFilter: { filter: { fieldName: "eventName", stringFilter: { matchType: "EXACT", value: "click_tool" } } },
      limit: 100
    });
    res.json({ rows: (report.rows || []).map(row => ({ event: row.dimensionValues?.[0]?.value || "click_tool", clicks: Number(row.metricValues?.[0]?.value || 0) })) });
  } catch (error) {
    console.error("tool_clicks_error", error.message);
    res.status(500).json({ error: "analytics_query_failed", message: error.message });
  }
});

app.listen(PORT, "0.0.0.0", () => console.log(`Singa Analytics API listening on ${PORT}`));
