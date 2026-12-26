import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { OutcomeType, SupportedLanguage, TmsAddress, TmsNdrEvent, TmsShipmentDetail } from "./schemas.ts";

export interface ShipmentRow {
  awb: string;
  ndr_id: string | null;
  brand: string;
  reason_code: string;
  courier_remark: string | null;
  attempt_no: number;
  attempted_at: string | null;
  payment_mode: string;
  payment_link: string | null;
  cod_amount: number;
  customer_name: string;
  customer_phone_masked: string | null;
  customer_phone_enc: string | null;
  preferred_language: string | null;
  address_line1: string;
  address_landmark: string | null;
  address_city: string;
  address_pincode: string;
  items_json: string;
  tms_status: string;
  internal_status: string;
  outcome: OutcomeType | null;
  next_attempt_date: string | null;
  next_attempt_slot: string | null;
  opted_out: number;
  source: string;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface ConversationRow {
  id: string;
  awb: string;
  channel: string;
  language: SupportedLanguage;
  status: string;
  owner: string;
  is_eval: number;
  eval_key_hash: string | null;
  tms_key_ref: string | null;
  last_outcome: OutcomeType | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
}

export interface MessageRow {
  id: number;
  conversation_id: string;
  role: string;
  text: string;
  masked_text: string;
  language: string | null;
  intent: string | null;
  tms_action: string | null;
  tms_verified: number;
  created_at: string;
}

export interface ShipmentEventRow {
  id: number;
  awb: string;
  source: string;
  event_type: string;
  detail: string;
  metadata_json: string | null;
  created_at: string;
}

export interface OutcomeRow {
  id: number;
  awb: string;
  conversation_id: string;
  outcome_type: OutcomeType;
  details_json: string;
  tms_write_status: string;
  tms_response_json: string | null;
  created_at: string;
}

export interface IdempotencyRow {
  idempotency_key: string;
  awb: string;
  operation: string;
  request_hash: string;
  status: string;
  response_json: string | null;
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface OptOutRow {
  awb: string;
  conversation_id: string | null;
  reason: string;
  tms_synced: number;
  tms_response_json: string | null;
  created_at: string;
}

// Simple ephemeral encryption key for storing customer phone securely at rest if needed in SQLite
const ENCRYPTION_KEY = process.env.PII_ENCRYPTION_KEY
  ? crypto.createHash("sha256").update(process.env.PII_ENCRYPTION_KEY).digest()
  : crypto.randomBytes(32);

export function maskPhoneDisplay(phone?: string | null): string | null {
  if (!phone) return null;
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 4) return "****";
  return `${digits.slice(0, 2)}${"*".repeat(Math.max(2, digits.length - 4))}${digits.slice(-2)}`;
}

export function encryptSecret(value?: string | null): string | null {
  if (!value) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", ENCRYPTION_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

export function hashApiKey(key: string): string {
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
}

export class AppDatabase {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;
  // In-memory store for eval TMS keys keyed by conversation id / hash (avoids logging or returning keys)
  private readonly sessionKeys = new Map<string, string>();
  private defaultTenantKey: string | null = process.env.TMS_API_KEY?.trim() || null;

  constructor(dbPath = process.env.DATABASE_PATH || "./data/dellivery.db") {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      const dir = path.dirname(path.resolve(dbPath));
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS tms_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        tenant_id TEXT,
        tenant_name TEXT,
        api_key_masked TEXT,
        api_key_enc TEXT,
        api_key_plain_server TEXT,
        last_synced_at TEXT,
        total_remote_ndrs INTEGER DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS shipments (
        awb TEXT PRIMARY KEY,
        ndr_id TEXT,
        brand TEXT NOT NULL,
        reason_code TEXT NOT NULL,
        courier_remark TEXT,
        attempt_no INTEGER DEFAULT 1,
        attempted_at TEXT,
        payment_mode TEXT DEFAULT 'COD',
        payment_link TEXT,
        cod_amount REAL DEFAULT 0,
        customer_name TEXT NOT NULL,
        customer_phone_masked TEXT,
        customer_phone_enc TEXT,
        preferred_language TEXT,
        address_line1 TEXT NOT NULL,
        address_landmark TEXT,
        address_city TEXT NOT NULL,
        address_pincode TEXT NOT NULL,
        items_json TEXT DEFAULT '[]',
        tms_status TEXT DEFAULT 'NDR',
        internal_status TEXT DEFAULT 'OPEN',
        outcome TEXT,
        next_attempt_date TEXT,
        next_attempt_slot TEXT,
        opted_out INTEGER DEFAULT 0,
        source TEXT DEFAULT 'tms_sandbox',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        awb TEXT NOT NULL,
        channel TEXT DEFAULT 'whatsapp_web',
        language TEXT DEFAULT 'en',
        status TEXT DEFAULT 'OPEN',
        owner TEXT DEFAULT 'AI',
        is_eval INTEGER DEFAULT 0,
        eval_key_hash TEXT,
        tms_key_ref TEXT,
        last_outcome TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        closed_at TEXT,
        FOREIGN KEY (awb) REFERENCES shipments(awb)
      );

      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        role TEXT NOT NULL,
        text TEXT NOT NULL,
        masked_text TEXT NOT NULL,
        language TEXT,
        intent TEXT,
        tms_action TEXT,
        tms_verified INTEGER DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES conversations(id)
      );

      CREATE TABLE IF NOT EXISTS shipment_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        awb TEXT NOT NULL,
        source TEXT NOT NULL,
        event_type TEXT NOT NULL,
        detail TEXT NOT NULL,
        metadata_json TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (awb) REFERENCES shipments(awb)
      );

      CREATE TABLE IF NOT EXISTS outcomes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        awb TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        outcome_type TEXT NOT NULL,
        details_json TEXT NOT NULL,
        tms_write_status TEXT NOT NULL,
        tms_response_json TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (awb) REFERENCES shipments(awb),
        FOREIGN KEY (conversation_id) REFERENCES conversations(id)
      );

      CREATE TABLE IF NOT EXISTS idempotency_records (
        idempotency_key TEXT PRIMARY KEY,
        awb TEXT NOT NULL,
        operation TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        response_json TEXT,
        attempts INTEGER DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS customer_opt_outs (
        awb TEXT PRIMARY KEY,
        conversation_id TEXT,
        reason TEXT NOT NULL,
        tms_synced INTEGER DEFAULT 0,
        tms_response_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_conversations_awb ON conversations(awb);
      CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_events_awb ON shipment_events(awb);
      CREATE INDEX IF NOT EXISTS idx_outcomes_awb ON outcomes(awb);
      CREATE INDEX IF NOT EXISTS idx_shipments_status ON shipments(internal_status);
      CREATE INDEX IF NOT EXISTS idx_shipments_reason ON shipments(reason_code);
    `);

    // Restore server-side sandbox tenant key if previously provisioned
    const row = this.db
      .prepare("SELECT api_key_plain_server FROM tms_config WHERE id = 1")
      .get() as { api_key_plain_server: string | null } | undefined;
    if (!this.defaultTenantKey && row?.api_key_plain_server) {
      this.defaultTenantKey = row.api_key_plain_server;
    }
  }

  public setDefaultTmsTenant(tenantId: string, tenantName: string, apiKey: string, totalRemoteNdrs = 0): void {
    const now = new Date().toISOString();
    const masked = `${apiKey.slice(0, 7)}...${apiKey.slice(-4)}`;
    this.defaultTenantKey = apiKey;
    this.db
      .prepare(
        `INSERT INTO tms_config (id, tenant_id, tenant_name, api_key_masked, api_key_enc, api_key_plain_server, total_remote_ndrs, created_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           tenant_id = excluded.tenant_id,
           tenant_name = excluded.tenant_name,
           api_key_masked = excluded.api_key_masked,
           api_key_enc = excluded.api_key_enc,
           api_key_plain_server = excluded.api_key_plain_server,
           total_remote_ndrs = excluded.total_remote_ndrs`,
      )
      .run(tenantId, tenantName, masked, encryptSecret(apiKey), apiKey, totalRemoteNdrs, now);
  }

  public updateLastSync(totalRemoteNdrs: number): void {
    this.db
      .prepare("UPDATE tms_config SET last_synced_at = ?, total_remote_ndrs = ? WHERE id = 1")
      .run(new Date().toISOString(), totalRemoteNdrs);
  }

  public getTmsConfigPublic(): {
    connected: boolean;
    tenant_id: string | null;
    tenant_name: string | null;
    api_key_masked: string | null;
    last_synced_at: string | null;
    total_remote_ndrs: number;
    has_env_key: boolean;
  } {
    const row = this.db
      .prepare(
        "SELECT tenant_id, tenant_name, api_key_masked, last_synced_at, total_remote_ndrs FROM tms_config WHERE id = 1",
      )
      .get() as
      | {
          tenant_id: string | null;
          tenant_name: string | null;
          api_key_masked: string | null;
          last_synced_at: string | null;
          total_remote_ndrs: number;
        }
      | undefined;

    const envKey = process.env.TMS_API_KEY?.trim();
    return {
      connected: Boolean(this.defaultTenantKey),
      tenant_id: row?.tenant_id ?? (envKey ? "env-configured" : null),
      tenant_name: row?.tenant_name ?? (envKey ? "Environment Tenant" : null),
      api_key_masked:
        row?.api_key_masked ?? (envKey ? `${envKey.slice(0, 7)}...${envKey.slice(-4)}` : null),
      last_synced_at: row?.last_synced_at ?? null,
      total_remote_ndrs: row?.total_remote_ndrs ?? 0,
      has_env_key: Boolean(envKey),
    };
  }

  public getDefaultTmsKey(): string | null {
    return this.defaultTenantKey;
  }

  public registerConversationTmsKey(conversationId: string, apiKey: string): string {
    const ref = hashApiKey(apiKey);
    this.sessionKeys.set(ref, apiKey);
    this.sessionKeys.set(`conv:${conversationId}`, apiKey);
    return ref;
  }

  public resolveTmsKeyForConversation(conversationId: string): string | null {
    const byConv = this.sessionKeys.get(`conv:${conversationId}`);
    if (byConv) return byConv;
    const conv = this.getConversation(conversationId);
    if (conv?.tms_key_ref) {
      const byRef = this.sessionKeys.get(conv.tms_key_ref);
      if (byRef) return byRef;
    }
    return this.defaultTenantKey;
  }

  public upsertShipmentFromNdr(ndr: TmsNdrEvent, detail?: TmsShipmentDetail | null): ShipmentRow {
    const now = new Date().toISOString();
    const existing = this.getShipment(ndr.awb);
    const optedOut = detail?.opted_out || existing?.opted_out === 1 ? 1 : 0;
    const tmsStatus = detail?.status ?? (ndr.status === "closed" ? "CLOSED" : "NDR");
    const paymentMode = detail?.payment_mode ?? ndr.payment_mode ?? "COD";
    const paymentLink = detail?.payment_link ?? existing?.payment_link ?? null;
    const nextDate = detail?.next_attempt?.date ?? existing?.next_attempt_date ?? null;
    const nextSlot = detail?.next_attempt?.slot ?? existing?.next_attempt_slot ?? null;
    const address = detail?.address ?? ndr.address;
    const internalStatus = existing
      ? existing.internal_status
      : optedOut
        ? "OPTED_OUT"
        : tmsStatus !== "NDR" && tmsStatus !== "OPEN"
          ? "RESOLVED"
          : "OPEN";

    this.db
      .prepare(
        `INSERT INTO shipments (
          awb, ndr_id, brand, reason_code, courier_remark, attempt_no, attempted_at,
          payment_mode, payment_link, cod_amount, customer_name, customer_phone_masked,
          customer_phone_enc, preferred_language, address_line1, address_landmark,
          address_city, address_pincode, items_json, tms_status, internal_status,
          outcome, next_attempt_date, next_attempt_slot, opted_out, source,
          created_at, updated_at, resolved_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(awb) DO UPDATE SET
          ndr_id = COALESCE(excluded.ndr_id, shipments.ndr_id),
          brand = excluded.brand,
          reason_code = excluded.reason_code,
          courier_remark = COALESCE(excluded.courier_remark, shipments.courier_remark),
          attempt_no = excluded.attempt_no,
          attempted_at = COALESCE(excluded.attempted_at, shipments.attempted_at),
          payment_mode = excluded.payment_mode,
          payment_link = COALESCE(excluded.payment_link, shipments.payment_link),
          cod_amount = excluded.cod_amount,
          customer_name = excluded.customer_name,
          customer_phone_masked = COALESCE(excluded.customer_phone_masked, shipments.customer_phone_masked),
          preferred_language = COALESCE(excluded.preferred_language, shipments.preferred_language),
          address_line1 = excluded.address_line1,
          address_landmark = COALESCE(excluded.address_landmark, shipments.address_landmark),
          address_city = excluded.address_city,
          address_pincode = excluded.address_pincode,
          items_json = excluded.items_json,
          tms_status = excluded.tms_status,
          next_attempt_date = COALESCE(excluded.next_attempt_date, shipments.next_attempt_date),
          next_attempt_slot = COALESCE(excluded.next_attempt_slot, shipments.next_attempt_slot),
          opted_out = MAX(shipments.opted_out, excluded.opted_out),
          updated_at = excluded.updated_at`,
      )
      .run(
        ndr.awb,
        ndr.ndr_id,
        ndr.brand,
        ndr.reason_code,
        ndr.courier_remark ?? null,
        ndr.attempt_no ?? 1,
        ndr.attempted_at ?? now,
        paymentMode,
        paymentLink,
        ndr.cod_amount ?? 0,
        ndr.customer?.name || "Customer",
        maskPhoneDisplay(ndr.customer?.phone),
        encryptSecret(ndr.customer?.phone),
        ndr.customer?.preferred_language ?? null,
        address?.line1 || "Unknown address",
        address?.landmark ?? null,
        address?.city || "Unknown city",
        address?.pincode || "000000",
        JSON.stringify(ndr.items ?? []),
        tmsStatus,
        internalStatus,
        existing?.outcome ?? null,
        nextDate,
        nextSlot,
        optedOut,
        "tms_sandbox",
        existing?.created_at ?? now,
        now,
        existing?.resolved_at ?? null,
      );

    if (!existing) {
      this.addShipmentEvent(
        ndr.awb,
        "tms",
        "NDR_INGESTED",
        `${ndr.reason_code}${ndr.courier_remark ? ` · ${ndr.courier_remark}` : ""}`,
        { ndr_id: ndr.ndr_id, attempt_no: ndr.attempt_no, cod_amount: ndr.cod_amount },
        ndr.attempted_at || now,
      );
    }

    if (detail?.timeline?.length) {
      const existingEvents = this.db
        .prepare("SELECT event_type, created_at FROM shipment_events WHERE awb = ?")
        .all(ndr.awb) as Array<{ event_type: string; created_at: string }>;
      const seen = new Set(existingEvents.map((e) => `${e.event_type}:${e.created_at}`));
      for (const item of detail.timeline) {
        const key = `${item.event}:${item.at}`;
        if (!seen.has(key)) {
          this.addShipmentEvent(ndr.awb, "tms", item.event, item.detail, undefined, item.at);
          seen.add(key);
        }
      }
    }

    return this.getShipment(ndr.awb)!;
  }

  public getShipment(awb: string): ShipmentRow | null {
    const row = this.db
      .prepare("SELECT * FROM shipments WHERE awb = ?")
      .get(awb) as ShipmentRow | undefined;
    return row ?? null;
  }

  public listShipments(filters: {
    status?: string;
    reason?: string;
    search?: string;
    limit?: number;
  }): ShipmentRow[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filters.status && filters.status !== "ALL") {
      clauses.push("internal_status = ?");
      params.push(filters.status);
    }
    if (filters.reason && filters.reason !== "ALL") {
      if (filters.reason === "ADDRESS_ISSUE") {
        clauses.push("(reason_code = 'ADDRESS_ISSUE' OR reason_code = 'WRONG_ADDRESS')");
      } else {
        clauses.push("reason_code = ?");
        params.push(filters.reason);
      }
    }
    if (filters.search && filters.search.trim().length > 0) {
      const like = `%${filters.search.trim()}%`;
      clauses.push(
        "(awb LIKE ? OR brand LIKE ? OR customer_name LIKE ? OR address_city LIKE ? OR courier_remark LIKE ?)",
      );
      params.push(like, like, like, like, like);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filters.limit ?? 100, 1), 250);
    params.push(limit);

    return this.db
      .prepare(`SELECT * FROM shipments ${whereSql} ORDER BY updated_at DESC LIMIT ?`)
      .all(...params) as unknown as ShipmentRow[];
  }

  public updateShipmentAfterWrite(
    awb: string,
    patch: {
      tms_status?: string;
      internal_status?: string;
      outcome?: OutcomeType | null;
      payment_mode?: string;
      payment_link?: string | null;
      next_attempt_date?: string | null;
      next_attempt_slot?: string | null;
      address?: TmsAddress;
      opted_out?: boolean;
      resolved?: boolean;
    },
  ): void {
    const current = this.getShipment(awb);
    if (!current) return;
    const now = new Date().toISOString();
    const resolvedAt =
      patch.resolved === true
        ? current.resolved_at ?? now
        : current.resolved_at;

    this.db
      .prepare(
        `UPDATE shipments SET
          tms_status = ?,
          internal_status = ?,
          outcome = ?,
          payment_mode = ?,
          payment_link = ?,
          next_attempt_date = ?,
          next_attempt_slot = ?,
          address_line1 = ?,
          address_landmark = ?,
          address_city = ?,
          address_pincode = ?,
          opted_out = ?,
          resolved_at = ?,
          updated_at = ?
        WHERE awb = ?`,
      )
      .run(
        patch.tms_status ?? current.tms_status,
        patch.internal_status ?? current.internal_status,
        patch.outcome !== undefined ? patch.outcome : current.outcome,
        patch.payment_mode ?? current.payment_mode,
        patch.payment_link !== undefined ? patch.payment_link : current.payment_link,
        patch.next_attempt_date !== undefined ? patch.next_attempt_date : current.next_attempt_date,
        patch.next_attempt_slot !== undefined ? patch.next_attempt_slot : current.next_attempt_slot,
        patch.address?.line1 ?? current.address_line1,
        patch.address?.landmark !== undefined ? patch.address.landmark : current.address_landmark,
        patch.address?.city ?? current.address_city,
        patch.address?.pincode ?? current.address_pincode,
        patch.opted_out !== undefined ? (patch.opted_out ? 1 : 0) : current.opted_out,
        resolvedAt,
        now,
        awb,
      );
  }

  public createConversation(params: {
    id?: string;
    awb: string;
    language: SupportedLanguage;
    isEval?: boolean;
    evalKeyHash?: string | null;
    tmsKeyRef?: string | null;
  }): ConversationRow {
    const id = params.id || `conv_${crypto.randomBytes(6).toString("hex")}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO conversations (
          id, awb, channel, language, status, owner, is_eval, eval_key_hash, tms_key_ref, created_at, updated_at
        ) VALUES (?, ?, 'whatsapp_web', ?, 'OPEN', 'AI', ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        params.awb,
        params.language,
        params.isEval ? 1 : 0,
        params.evalKeyHash ?? null,
        params.tmsKeyRef ?? null,
        now,
        now,
      );

    // Mark shipment as contacted if still OPEN
    const shipment = this.getShipment(params.awb);
    if (shipment && shipment.internal_status === "OPEN") {
      this.updateShipmentAfterWrite(params.awb, { internal_status: "CONTACTED" });
    }

    return this.getConversation(id)!;
  }

  public getConversation(id: string): ConversationRow | null {
    const row = this.db
      .prepare("SELECT * FROM conversations WHERE id = ?")
      .get(id) as ConversationRow | undefined;
    return row ?? null;
  }

  public getLatestConversationForAwb(awb: string): ConversationRow | null {
    const row = this.db
      .prepare("SELECT * FROM conversations WHERE awb = ? ORDER BY created_at DESC LIMIT 1")
      .get(awb) as ConversationRow | undefined;
    return row ?? null;
  }

  public updateConversation(
    id: string,
    patch: {
      language?: SupportedLanguage;
      status?: string;
      owner?: string;
      last_outcome?: OutcomeType | null;
      last_error?: string | null;
      closed?: boolean;
    },
  ): ConversationRow | null {
    const cur = this.getConversation(id);
    if (!cur) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE conversations SET
          language = ?, status = ?, owner = ?, last_outcome = ?, last_error = ?,
          closed_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.language ?? cur.language,
        patch.status ?? cur.status,
        patch.owner ?? cur.owner,
        patch.last_outcome !== undefined ? patch.last_outcome : cur.last_outcome,
        patch.last_error !== undefined ? patch.last_error : cur.last_error,
        patch.closed ? cur.closed_at ?? now : cur.closed_at,
        now,
        id,
      );
    return this.getConversation(id);
  }

  public addMessage(params: {
    conversation_id: string;
    role: "customer" | "agent" | "human_operator" | "system";
    text: string;
    masked_text: string;
    language?: string | null;
    intent?: string | null;
    tms_action?: string | null;
    tms_verified?: boolean;
  }): MessageRow {
    const now = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO messages (conversation_id, role, text, masked_text, language, intent, tms_action, tms_verified, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.conversation_id,
        params.role,
        params.text,
        params.masked_text,
        params.language ?? null,
        params.intent ?? null,
        params.tms_action ?? null,
        params.tms_verified ? 1 : 0,
        now,
      );
    this.db
      .prepare("UPDATE conversations SET updated_at = ? WHERE id = ?")
      .run(now, params.conversation_id);
    return this.db
      .prepare("SELECT * FROM messages WHERE id = ?")
      .get(Number(res.lastInsertRowid)) as unknown as MessageRow;
  }

  public getMessages(conversationId: string): MessageRow[] {
    return this.db
      .prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC")
      .all(conversationId) as unknown as MessageRow[];
  }

  public addShipmentEvent(
    awb: string,
    source: string,
    eventType: string,
    detail: string,
    metadata?: Record<string, unknown>,
    createdAt?: string,
  ): void {
    this.db
      .prepare(
        `INSERT INTO shipment_events (awb, source, event_type, detail, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        awb,
        source,
        eventType,
        detail,
        metadata ? JSON.stringify(metadata) : null,
        createdAt || new Date().toISOString(),
      );
  }

  public getShipmentTimeline(awb: string): ShipmentEventRow[] {
    return this.db
      .prepare("SELECT * FROM shipment_events WHERE awb = ? ORDER BY created_at DESC, id DESC")
      .all(awb) as unknown as ShipmentEventRow[];
  }

  public recordOutcome(params: {
    awb: string;
    conversation_id: string;
    outcome_type: OutcomeType;
    details: Record<string, unknown>;
    tms_write_status: "verified" | "failed" | "reconciled" | "not_required";
    tms_response?: unknown;
  }): void {
    this.db
      .prepare(
        `INSERT INTO outcomes (awb, conversation_id, outcome_type, details_json, tms_write_status, tms_response_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.awb,
        params.conversation_id,
        params.outcome_type,
        JSON.stringify(params.details),
        params.tms_write_status,
        params.tms_response ? JSON.stringify(params.tms_response) : null,
        new Date().toISOString(),
      );
  }

  public getOutcomesForAwb(awb: string): OutcomeRow[] {
    return this.db
      .prepare("SELECT * FROM outcomes WHERE awb = ? ORDER BY id DESC")
      .all(awb) as unknown as OutcomeRow[];
  }

  public getIdempotencyRecord(key: string): IdempotencyRow | null {
    const row = this.db
      .prepare("SELECT * FROM idempotency_records WHERE idempotency_key = ?")
      .get(key) as IdempotencyRow | undefined;
    return row ?? null;
  }

  public upsertIdempotencyRecord(params: {
    idempotency_key: string;
    awb: string;
    operation: string;
    request_hash: string;
    status: "IN_PROGRESS" | "SUCCEEDED" | "FAILED" | "RECONCILED";
    response_json?: string | null;
    attempts: number;
    last_error?: string | null;
  }): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO idempotency_records (
          idempotency_key, awb, operation, request_hash, status, response_json, attempts, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(idempotency_key) DO UPDATE SET
          status = excluded.status,
          response_json = COALESCE(excluded.response_json, idempotency_records.response_json),
          attempts = excluded.attempts,
          last_error = excluded.last_error,
          updated_at = excluded.updated_at`,
      )
      .run(
        params.idempotency_key,
        params.awb,
        params.operation,
        params.request_hash,
        params.status,
        params.response_json ?? null,
        params.attempts,
        params.last_error ?? null,
        now,
        now,
      );
  }

  public listRecentIdempotency(limit = 30): IdempotencyRow[] {
    return this.db
      .prepare("SELECT * FROM idempotency_records ORDER BY updated_at DESC LIMIT ?")
      .all(limit) as unknown as IdempotencyRow[];
  }

  public recordOptOut(params: {
    awb: string;
    conversation_id: string | null;
    reason: string;
    tms_synced: boolean;
    tms_response?: unknown;
  }): void {
    this.db
      .prepare(
        `INSERT INTO customer_opt_outs (awb, conversation_id, reason, tms_synced, tms_response_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(awb) DO UPDATE SET
           tms_synced = MAX(customer_opt_outs.tms_synced, excluded.tms_synced),
           tms_response_json = COALESCE(excluded.tms_response_json, customer_opt_outs.tms_response_json)`,
      )
      .run(
        params.awb,
        params.conversation_id,
        params.reason,
        params.tms_synced ? 1 : 0,
        params.tms_response ? JSON.stringify(params.tms_response) : null,
        new Date().toISOString(),
      );
    this.updateShipmentAfterWrite(params.awb, {
      opted_out: true,
      internal_status: "OPTED_OUT",
      resolved: true,
    });
  }

  public isOptedOut(awb: string): boolean {
    const row = this.db
      .prepare("SELECT awb FROM customer_opt_outs WHERE awb = ?")
      .get(awb);
    if (row) return true;
    const ship = this.getShipment(awb);
    return ship?.opted_out === 1;
  }

  public listOptOuts(limit = 30): OptOutRow[] {
    return this.db
      .prepare("SELECT * FROM customer_opt_outs ORDER BY created_at DESC LIMIT ?")
      .all(limit) as unknown as OptOutRow[];
  }

  public listConversationsWithContext(filters?: {
    status?: string;
    search?: string;
    limit?: number;
  }): Array<{
    id: string;
    awb: string;
    channel: string;
    language: string;
    status: string;
    owner: string;
    last_outcome: string | null;
    last_error: string | null;
    created_at: string;
    updated_at: string;
    closed_at: string | null;
    brand: string;
    customer_name: string;
    reason_code: string;
    cod_amount: number;
    payment_mode: string;
    shipment_status: string;
    tms_status: string;
    message_count: number;
    last_message_text: string | null;
    last_message_role: string | null;
    last_message_at: string | null;
  }> {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

    if (filters?.status && filters.status !== "ALL") {
      if (filters.status === "ACTIVE") {
        clauses.push("c.status IN ('OPEN', 'CONTACTED')");
      } else if (filters.status === "PENDING") {
        clauses.push("c.status IN ('OPEN', 'CONTACTED') AND (SELECT role FROM messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1) = 'customer'");
      } else if (filters.status === "ESCALATED") {
        clauses.push("(c.status = 'HUMAN_REVIEW' OR c.owner = 'HUMAN')");
      } else if (filters.status === "RESOLVED") {
        clauses.push("c.status IN ('RESOLVED', 'CLOSED', 'OPTED_OUT')");
      } else {
        clauses.push("c.status = ?");
        params.push(filters.status);
      }
    }

    if (filters?.search?.trim()) {
      const like = `%${filters.search.trim()}%`;
      clauses.push("(c.awb LIKE ? OR s.customer_name LIKE ? OR s.brand LIKE ? OR c.id LIKE ?)");
      params.push(like, like, like, like);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filters?.limit ?? 100, 1), 200);
    params.push(limit);

    return this.db
      .prepare(
        `SELECT
          c.id, c.awb, c.channel, c.language, c.status, c.owner, c.last_outcome, c.last_error,
          c.created_at, c.updated_at, c.closed_at,
          s.brand, s.customer_name, s.reason_code, s.cod_amount, s.payment_mode,
          s.internal_status AS shipment_status, s.tms_status,
          (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count,
          (SELECT m.text FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_message_text,
          (SELECT m.role FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_message_role,
          (SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id ORDER BY m.id DESC LIMIT 1) AS last_message_at
        FROM conversations c
        JOIN shipments s ON s.awb = c.awb
        ${where}
        ORDER BY c.updated_at DESC
        LIMIT ?`,
      )
      .all(...params) as unknown as Array<{
      id: string;
      awb: string;
      channel: string;
      language: string;
      status: string;
      owner: string;
      last_outcome: string | null;
      last_error: string | null;
      created_at: string;
      updated_at: string;
      closed_at: string | null;
      brand: string;
      customer_name: string;
      reason_code: string;
      cod_amount: number;
      payment_mode: string;
      shipment_status: string;
      tms_status: string;
      message_count: number;
      last_message_text: string | null;
      last_message_role: string | null;
      last_message_at: string | null;
    }>;
  }

  public getRecentActivity(limit = 20): Array<{
    id: number;
    awb: string;
    source: string;
    event_type: string;
    detail: string;
    created_at: string;
    brand: string | null;
    customer_name: string | null;
  }> {
    return this.db
      .prepare(
        `SELECT e.id, e.awb, e.source, e.event_type, e.detail, e.created_at, s.brand, s.customer_name
         FROM shipment_events e
         LEFT JOIN shipments s ON s.awb = e.awb
         ORDER BY e.created_at DESC, e.id DESC
         LIMIT ?`,
      )
      .all(Math.min(Math.max(limit, 1), 100)) as unknown as Array<{
      id: number;
      awb: string;
      source: string;
      event_type: string;
      detail: string;
      created_at: string;
      brand: string | null;
      customer_name: string | null;
    }>;
  }

  public getMetrics(): {
    total_ndr: number;
    contacted: number;
    resolved: number;
    rescued: number;
    rto_confirmed: number;
    human_review: number;
    opted_out: number;
    rescued_percentage: number;
    avg_time_to_resolve_minutes: number;
    by_reason: Record<string, number>;
    by_outcome: Record<string, number>;
    by_status: Record<string, number>;
    by_language: Record<string, number>;
    daily_trend: Array<{ date: string; ndrs: number; resolved: number; rescued: number }>;
    idempotency_total: number;
    idempotency_reconciled: number;
  } {
    const shipments = this.db
      .prepare("SELECT * FROM shipments")
      .all() as unknown as ShipmentRow[];

    const total = shipments.length;
    const convAwbs = new Set(
      (
        this.db
          .prepare("SELECT DISTINCT awb FROM conversations")
          .all() as unknown as Array<{ awb: string }>
      ).map((r) => r.awb),
    );

    let contacted = 0;
    let resolved = 0;
    let rescued = 0;
    let rto = 0;
    let humanReview = 0;
    let optedOut = 0;
    let totalResolveMs = 0;
    let resolvedWithTime = 0;
    const byReason: Record<string, number> = {};
    const byOutcome: Record<string, number> = {};
    const byStatus: Record<string, number> = {};
    const byLanguage: Record<string, number> = {};
    const trendMap = new Map<string, { date: string; ndrs: number; resolved: number; rescued: number }>();

    for (const s of shipments) {
      byReason[s.reason_code] = (byReason[s.reason_code] || 0) + 1;
      byStatus[s.internal_status] = (byStatus[s.internal_status] || 0) + 1;
      const langKey = s.preferred_language || "en";
      byLanguage[langKey] = (byLanguage[langKey] || 0) + 1;

      const day = (s.attempted_at || s.created_at).slice(0, 10);
      if (!trendMap.has(day)) {
        trendMap.set(day, { date: day, ndrs: 0, resolved: 0, rescued: 0 });
      }
      const bucket = trendMap.get(day)!;
      bucket.ndrs += 1;

      if (s.outcome) {
        byOutcome[s.outcome] = (byOutcome[s.outcome] || 0) + 1;
      }
      if (convAwbs.has(s.awb) || s.internal_status !== "OPEN") {
        contacted += 1;
      }
      if (s.opted_out === 1 || s.internal_status === "OPTED_OUT") {
        optedOut += 1;
      }
      if (s.internal_status === "HUMAN_REVIEW" || s.outcome === "HUMAN_REVIEW") {
        humanReview += 1;
      }
      if (s.outcome === "RTO_CONFIRMED" || s.internal_status === "RTO") {
        rto += 1;
      }
      const isRescued =
        s.outcome === "REATTEMPT_SCHEDULED" ||
        s.outcome === "ADDRESS_UPDATED" ||
        s.outcome === "PREPAID_REQUESTED";
      if (isRescued) {
        rescued += 1;
        bucket.rescued += 1;
      }
      if (["RESOLVED", "RTO", "OPTED_OUT"].includes(s.internal_status)) {
        resolved += 1;
        bucket.resolved += 1;
        if (s.resolved_at) {
          const diff = new Date(s.resolved_at).getTime() - new Date(s.created_at).getTime();
          if (diff >= 0 && Number.isFinite(diff)) {
            totalResolveMs += diff;
            resolvedWithTime += 1;
          }
        }
      }
    }

    const dailyTrend = Array.from(trendMap.values()).sort((a, b) => a.date.localeCompare(b.date));

    const idemTotal = (
      this.db.prepare("SELECT COUNT(*) as c FROM idempotency_records").get() as { c: number }
    ).c;
    const idemReconciled = (
      this.db
        .prepare("SELECT COUNT(*) as c FROM idempotency_records WHERE status = 'RECONCILED'")
        .get() as { c: number }
    ).c;

    return {
      total_ndr: total,
      contacted,
      resolved,
      rescued,
      rto_confirmed: rto,
      human_review: humanReview,
      opted_out: optedOut,
      rescued_percentage: resolved > 0 ? Number(((rescued / resolved) * 100).toFixed(1)) : 0,
      avg_time_to_resolve_minutes:
        resolvedWithTime > 0
          ? Number((totalResolveMs / resolvedWithTime / 60000).toFixed(1))
          : 0,
      by_reason: byReason,
      by_outcome: byOutcome,
      by_status: byStatus,
      by_language: byLanguage,
      daily_trend: dailyTrend,
      idempotency_total: idemTotal,
      idempotency_reconciled: idemReconciled,
    };
  }
}
