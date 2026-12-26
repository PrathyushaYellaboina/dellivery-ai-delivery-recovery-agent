import "dotenv/config";
import express from "express";
import path from "node:path";
import fs from "node:fs";
import { createServer as createViteServer } from "vite";
import { AppDatabase, type ShipmentRow } from "./server/database.ts";
import { TmsApiError, TmsClient, getValidIstDeliveryDates } from "./server/tmsClient.ts";
import { GeminiNdrAgent } from "./server/agent.ts";
import { ConversationService } from "./server/conversation.ts";
import {
  CreateConversationRequestSchema,
  EvalCreateConversationRequestSchema,
  EvalSendMessageRequestSchema,
  OperatorMessageRequestSchema,
  SandboxNdrRequestSchema,
  TmsConnectRequestSchema,
} from "./server/schemas.ts";

const PORT = Number(process.env.PORT || 3000);
const EVAL_ENDPOINTS_ENABLED = (process.env.EVAL_ENDPOINTS_ENABLED ?? "true").toLowerCase() === "true";
const OPS_ACCESS_TOKEN = process.env.OPS_ACCESS_TOKEN?.trim() || "";

const db = new AppDatabase(process.env.DATABASE_PATH || "./data/dellivery.db");
const tms = new TmsClient(db);
const agent = new GeminiNdrAgent();
const conversations = new ConversationService(db, tms, agent);

function toPublicShipment(row: ShipmentRow) {
  let items: Array<{ sku: string; name: string; qty: number }> = [];
  try {
    items = JSON.parse(row.items_json);
  } catch {
    items = [];
  }
  const latestConv = db.getLatestConversationForAwb(row.awb);
  return {
    awb: row.awb,
    ndr_id: row.ndr_id,
    brand: row.brand,
    reason_code: row.reason_code,
    courier_remark: row.courier_remark,
    attempt_no: row.attempt_no,
    attempted_at: row.attempted_at,
    payment_mode: row.payment_mode,
    payment_link: row.payment_link,
    cod_amount: row.cod_amount,
    customer_name: row.customer_name,
    customer_phone_masked: row.customer_phone_masked,
    preferred_language: row.preferred_language,
    address: {
      line1: row.address_line1,
      landmark: row.address_landmark,
      city: row.address_city,
      pincode: row.address_pincode,
    },
    items,
    tms_status: row.tms_status,
    internal_status: row.internal_status,
    outcome: row.outcome,
    next_attempt:
      row.next_attempt_date && row.next_attempt_slot
        ? { date: row.next_attempt_date, slot: row.next_attempt_slot }
        : null,
    opted_out: row.opted_out === 1,
    source: row.source,
    conversation_id: latestConv?.id ?? null,
    conversation_owner: latestConv?.owner ?? null,
    conversation_status: latestConv?.status ?? null,
    conversation_language: latestConv?.language ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    resolved_at: row.resolved_at,
  };
}

function requireOpsAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!OPS_ACCESS_TOKEN) return next();
  const auth = req.headers.authorization || "";
  if (auth === `Bearer ${OPS_ACCESS_TOKEN}`) return next();
  return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Valid operator token required" } });
}

function requireEvalEnabled(_req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!EVAL_ENDPOINTS_ENABLED) {
    return res.status(403).json({
      error: { code: "EVAL_DISABLED", message: "Evaluation routes are disabled in this environment." },
    });
  }
  return next();
}

function handleError(res: express.Response, err: unknown) {
  if (err instanceof TmsApiError) {
    return res.status(err.status >= 400 && err.status < 600 ? err.status : 502).json({
      error: { code: err.code, message: err.message },
    });
  }
  const message = err instanceof Error ? err.message : "Internal server error";
  console.error("[API Error]", message);
  return res.status(500).json({ error: { code: "INTERNAL_ERROR", message } });
}

async function ensureBootstrappedSandbox(): Promise<void> {
  if ((process.env.TMS_AUTO_PROVISION ?? "true").toLowerCase() === "false") return;
  try {
    let apiKey = db.getDefaultTmsKey();
    if (!apiKey) {
      const tenant = await tms.createSandboxTenant("dellivery-ai-ops-preview");
      apiKey = tenant.api_key;
    }
    const existingCount = db.listShipments({ limit: 5 }).length;
    if (existingCount === 0 && apiKey) {
      const synced = await tms.fetchAllNdrPages(apiKey, 1, 50, "open");
      for (const ndr of synced.events) {
        db.upsertShipmentFromNdr(ndr);
      }
      db.updateLastSync(synced.total);
      console.log(`[TMS] Synced ${synced.events.length} live NDR events (total available: ${synced.total})`);
    }
  } catch (err) {
    console.warn("[TMS Bootstrap]", err instanceof Error ? err.message : String(err));
  }
}

async function startServer() {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "256kb" }));

  // --- Health ---
  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      eval_endpoints_enabled: EVAL_ENDPOINTS_ENABLED,
      tms_connected: Boolean(db.getDefaultTmsKey()),
      gemini_configured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      valid_ist_dates: getValidIstDeliveryDates(),
    });
  });

  // --- MANDATORY EVALUATION ENDPOINTS ---
  app.post("/api/eval/conversations", requireEvalEnabled, async (req, res) => {
    const parsed = EvalCreateConversationRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: { code: "VALIDATION_ERROR", message: "Expected { awb, tms_api_key }" },
      });
    }
    try {
      const result = await conversations.startConversation({
        awb: parsed.data.awb,
        apiKey: parsed.data.tms_api_key,
        isEval: true,
      });
      return res.status(200).json({
        conversation_id: result.conversation_id,
        messages: result.messages.map((m) => ({ text: m.text })),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post("/api/eval/conversations/:id/messages", requireEvalEnabled, async (req, res) => {
    const parsed = EvalSendMessageRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: { code: "VALIDATION_ERROR", message: "Expected { text }" },
      });
    }
    try {
      const result = await conversations.handleCustomerMessage({
        conversationId: req.params.id,
        text: parsed.data.text,
      });
      return res.status(200).json({
        messages: result.messages.map((m) => ({ text: m.text })),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // --- OPS DASHBOARD ENDPOINTS ---
  app.get("/api/metrics", (_req, res) => {
    try {
      return res.json({
        ...db.getMetrics(),
        valid_ist_dates: getValidIstDeliveryDates(),
        rate_limit: tms.getRateLimitStatus(),
        tms_connected: Boolean(db.getDefaultTmsKey()),
        gemini_configured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.get("/api/shipments", (req, res) => {
    try {
      const status = typeof req.query.status === "string" ? req.query.status : undefined;
      const reason = typeof req.query.reason === "string" ? req.query.reason : undefined;
      const search = typeof req.query.search === "string" ? req.query.search : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : 100;
      const rows = db.listShipments({ status, reason, search, limit });
      return res.json({
        shipments: rows.map(toPublicShipment),
        count: rows.length,
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.get("/api/shipments/:awb", async (req, res) => {
    try {
      const awb = req.params.awb;
      let row = db.getShipment(awb);
      if (!row && db.getDefaultTmsKey()) {
        const apiKey = db.getDefaultTmsKey()!;
        const [ndrRes, detail] = await Promise.all([
          tms.fetchNdrPage({ apiKey, awb }),
          tms.getShipment(awb, apiKey),
        ]);
        if (ndrRes.data?.[0]) {
          row = db.upsertShipmentFromNdr(ndrRes.data[0], detail);
        }
      }
      if (!row) {
        return res.status(404).json({ error: { code: "NOT_FOUND", message: `Shipment ${awb} not found` } });
      }
      const conv = db.getLatestConversationForAwb(awb);
      const outcomes = db.getOutcomesForAwb(awb).map((o) => ({
        id: o.id,
        outcome_type: o.outcome_type,
        details: JSON.parse(o.details_json),
        tms_write_status: o.tms_write_status,
        created_at: o.created_at,
      }));
      return res.json({
        shipment: toPublicShipment(row),
        outcomes,
        conversation: conv,
        messages: conv ? db.getMessages(conv.id) : [],
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.get("/api/shipments/:awb/timeline", (req, res) => {
    try {
      const awb = req.params.awb;
      const row = db.getShipment(awb);
      if (!row) {
        return res.status(404).json({ error: { code: "NOT_FOUND", message: `Shipment ${awb} not found` } });
      }
      const events = db.getShipmentTimeline(awb).map((e) => ({
        id: e.id,
        awb: e.awb,
        source: e.source,
        event_type: e.event_type,
        detail: e.detail,
        metadata: e.metadata_json ? JSON.parse(e.metadata_json) : null,
        created_at: e.created_at,
      }));
      return res.json({ awb, timeline: events });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.get("/api/conversations", (req, res) => {
    try {
      const status = typeof req.query.status === "string" ? req.query.status : undefined;
      const search = typeof req.query.search === "string" ? req.query.search : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : 100;
      const items = db.listConversationsWithContext({ status, search, limit });
      return res.json({ conversations: items, count: items.length });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.get("/api/activity", (req, res) => {
    try {
      const limit = req.query.limit ? Number(req.query.limit) : 20;
      const events = db.getRecentActivity(limit);
      return res.json({ events, count: events.length });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post("/api/conversations", requireOpsAuth, async (req, res) => {
    const parsed = CreateConversationRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Invalid AWB" } });
    }
    const apiKey = db.getDefaultTmsKey();
    if (!apiKey) {
      return res.status(400).json({
        error: { code: "TMS_NOT_CONNECTED", message: "Connect to the TMS sandbox first." },
      });
    }
    try {
      const result = await conversations.startConversation({
        awb: parsed.data.awb,
        apiKey,
        isEval: false,
        preferredLanguage: parsed.data.language,
      });
      const conv = db.getConversation(result.conversation_id)!;
      return res.status(200).json({
        conversation: conv,
        shipment: toPublicShipment(result.shipment),
        messages: db.getMessages(result.conversation_id),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.get("/api/conversations/:id", (req, res) => {
    try {
      const conv = db.getConversation(req.params.id);
      if (!conv) {
        return res.status(404).json({ error: { code: "NOT_FOUND", message: "Conversation not found" } });
      }
      const ship = db.getShipment(conv.awb);
      return res.json({
        conversation: {
          id: conv.id,
          awb: conv.awb,
          channel: conv.channel,
          language: conv.language,
          status: conv.status,
          owner: conv.owner,
          is_eval: conv.is_eval === 1,
          last_outcome: conv.last_outcome,
          last_error: conv.last_error,
          created_at: conv.created_at,
          updated_at: conv.updated_at,
          closed_at: conv.closed_at,
        },
        shipment: ship ? toPublicShipment(ship) : null,
        messages: db.getMessages(conv.id),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post("/api/conversations/:id/messages", requireOpsAuth, async (req, res) => {
    const parsed = EvalSendMessageRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Expected { text }" } });
    }
    try {
      const result = await conversations.handleCustomerMessage({
        conversationId: req.params.id,
        text: parsed.data.text,
      });
      return res.status(200).json({
        messages: db.getMessages(req.params.id),
        latest_reply: result.messages,
        conversation: result.conversation,
        shipment: toPublicShipment(result.shipment),
        outcome: result.outcome,
        tms_verified: result.tms_verified,
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post("/api/conversations/:id/takeover", requireOpsAuth, (req, res) => {
    try {
      const conv = conversations.takeoverConversation(req.params.id);
      return res.json({ conversation: conv });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post("/api/conversations/:id/release", requireOpsAuth, (req, res) => {
    try {
      const conv = conversations.releaseConversation(req.params.id);
      return res.json({ conversation: conv });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post("/api/conversations/:id/operator-reply", requireOpsAuth, (req, res) => {
    const parsed = OperatorMessageRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Expected { text }" } });
    }
    try {
      const message = conversations.sendOperatorMessage(req.params.id, parsed.data.text);
      return res.json({ message, messages: db.getMessages(req.params.id) });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // --- TMS SANDBOX MANAGEMENT ENDPOINTS ---
  app.get("/api/tms/status", (_req, res) => {
    return res.json({
      ...db.getTmsConfigPublic(),
      base_url: tms.baseUrl,
      rate_limit: tms.getRateLimitStatus(),
      valid_ist_dates: getValidIstDeliveryDates(),
      recent_idempotency: db.listRecentIdempotency(25),
      opt_outs: db.listOptOuts(25),
    });
  });

  app.post("/api/tms/connect", requireOpsAuth, async (req, res) => {
    const parsed = TmsConnectRequestSchema.safeParse(req.body || {});
    const name = parsed.success ? parsed.data.name : "dellivery-ai-ops";
    try {
      const tenant = await tms.createSandboxTenant(name);
      const synced = await tms.fetchAllNdrPages(tenant.api_key, 1, 50, "open");
      for (const ndr of synced.events) {
        db.upsertShipmentFromNdr(ndr);
      }
      db.updateLastSync(synced.total);
      return res.json({
        connected: true,
        tenant_id: tenant.tenant_id,
        ndr_events_synced: synced.events.length,
        total_remote_ndrs: synced.total,
        config: db.getTmsConfigPublic(),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post("/api/tms/sync", requireOpsAuth, async (req, res) => {
    const apiKey = db.getDefaultTmsKey();
    if (!apiKey) {
      return res.status(400).json({
        error: { code: "TMS_NOT_CONNECTED", message: "Connect to a TMS sandbox tenant first." },
      });
    }
    try {
      const maxPages = Math.min(Math.max(Number(req.body?.max_pages ?? 1), 1), 4);
      const perPage = Math.min(Math.max(Number(req.body?.per_page ?? 50), 10), 50);
      const synced = await tms.fetchAllNdrPages(apiKey, maxPages, perPage, "open");
      for (const ndr of synced.events) {
        db.upsertShipmentFromNdr(ndr);
      }
      db.updateLastSync(synced.total);
      return res.json({
        synced_count: synced.events.length,
        pages_fetched: synced.pagesFetched,
        total_remote_ndrs: synced.total,
        rate_limit: tms.getRateLimitStatus(apiKey),
      });
    } catch (err) {
      return handleError(res, err);
    }
  });

  app.post("/api/tms/sandbox-ndr", requireOpsAuth, async (req, res) => {
    const parsed = SandboxNdrRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: { code: "VALIDATION_ERROR", message: "Invalid sandbox NDR payload" },
      });
    }
    const apiKey = db.getDefaultTmsKey();
    if (!apiKey) {
      return res.status(400).json({
        error: { code: "TMS_NOT_CONNECTED", message: "Connect to a TMS sandbox tenant first." },
      });
    }
    try {
      const ndr = await tms.createSandboxNdr(apiKey, parsed.data);
      const detail = await tms.getShipment(ndr.awb, apiKey);
      const row = db.upsertShipmentFromNdr(ndr, detail);
      return res.json({ shipment: toPublicShipment(row) });
    } catch (err) {
      return handleError(res, err);
    }
  });

  // Frontend Vite middleware in dev / static dist in prod
  const isProd = process.env.NODE_ENV === "production";
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), "dist");
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distPath, "index.html"));
      });
    }
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Dellivery AI server listening on http://localhost:${PORT}`);
    void ensureBootstrappedSandbox();
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
