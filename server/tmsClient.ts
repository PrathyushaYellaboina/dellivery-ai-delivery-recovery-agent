import crypto from "node:crypto";
import type { AppDatabase } from "./database.ts";
import type {
  DeliverySlot,
  TmsNdrEvent,
  TmsPincodeResponse,
  TmsShipmentDetail,
  TmsWriteResponse,
} from "./schemas.ts";

const DEFAULT_TMS_BASE_URL = "https://d2fx6o52qv8n2b.cloudfront.net";
const ALLOWED_TMS_HOSTS = new Set(["d2fx6o52qv8n2b.cloudfront.net"]);

export function resolveValidatedTmsBaseUrl(): string {
  const raw = process.env.TMS_BASE_URL?.trim() || DEFAULT_TMS_BASE_URL;
  const parsed = new URL(raw);
  if (parsed.protocol !== "https:" && process.env.NODE_ENV === "production") {
    throw new Error("TMS_BASE_URL must use HTTPS in production");
  }
  const extraHosts = (process.env.TMS_ALLOWED_HOSTS || "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean);
  for (const h of extraHosts) ALLOWED_TMS_HOSTS.add(h);
  if (!ALLOWED_TMS_HOSTS.has(parsed.hostname)) {
    throw new Error(`Disallowed TMS host: ${parsed.hostname}`);
  }
  return parsed.origin;
}

/** Per-API-key sliding-window rate limiter enforcing max 28 req / 60s (headroom under 30/min limit). */
class SlidingWindowRateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly maxPerWindow: number;
  private readonly windowMs: number;

  constructor(maxPerWindow = 28, windowMs = 60_000) {
    this.maxPerWindow = maxPerWindow;
    this.windowMs = windowMs;
  }

  public getStatus(apiKey: string): { used: number; limit: number; reset_in_ms: number } {
    const keyHash = hashKey(apiKey);
    const now = Date.now();
    const list = (this.hits.get(keyHash) ?? []).filter((t) => now - t < this.windowMs);
    this.hits.set(keyHash, list);
    const oldest = list[0];
    return {
      used: list.length,
      limit: this.maxPerWindow,
      reset_in_ms: oldest ? Math.max(0, this.windowMs - (now - oldest)) : 0,
    };
  }

  public async acquire(apiKey: string): Promise<void> {
    const keyHash = hashKey(apiKey);
    while (true) {
      const now = Date.now();
      const list = (this.hits.get(keyHash) ?? []).filter((t) => now - t < this.windowMs);
      if (list.length < this.maxPerWindow) {
        list.push(now);
        this.hits.set(keyHash, list);
        return;
      }
      const waitMs = Math.min(Math.max(250, this.windowMs - (now - list[0]) + 50), 15_000);
      this.hits.set(keyHash, list);
      await sleep(waitMs);
    }
  }
}

function hashKey(key: string): string {
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 12);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class TmsApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly responseBody: unknown;

  constructor(message: string, status: number, code = "TMS_ERROR", responseBody: unknown = null) {
    super(message);
    this.name = "TmsApiError";
    this.status = status;
    this.code = code;
    this.responseBody = responseBody;
  }
}

export interface FetchLike {
  (input: string, init?: RequestInit): Promise<Response>;
}

/** Valid IST delivery dates: today through +3 days, excluding Sunday. */
export function getValidIstDeliveryDates(nowDate = new Date()): string[] {
  const istOffsetMs = 5.5 * 60 * 60 * 1000;
  const istNow = new Date(nowDate.getTime() + istOffsetMs);
  const dates: string[] = [];
  for (let offset = 0; offset <= 3; offset += 1) {
    const candidate = new Date(istNow.getTime() + offset * 86_400_000);
    const dayOfWeek = candidate.getUTCDay(); // 0 = Sunday
    if (dayOfWeek === 0) continue;
    const yyyy = candidate.getUTCFullYear();
    const mm = String(candidate.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(candidate.getUTCDate()).padStart(2, "0");
    dates.push(`${yyyy}-${mm}-${dd}`);
  }
  return dates;
}

export class TmsClient {
  public readonly baseUrl: string;
  private readonly db: AppDatabase;
  private readonly fetchImpl: FetchLike;
  private readonly rateLimiter = new SlidingWindowRateLimiter(28, 60_000);
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;

  constructor(
    db: AppDatabase,
    options?: {
      baseUrl?: string;
      fetchImpl?: FetchLike;
      maxRetries?: number;
      baseBackoffMs?: number;
    },
  ) {
    this.db = db;
    this.baseUrl = options?.baseUrl || resolveValidatedTmsBaseUrl();
    this.fetchImpl = options?.fetchImpl || globalThis.fetch.bind(globalThis);
    this.maxRetries = options?.maxRetries ?? 4;
    this.baseBackoffMs = options?.baseBackoffMs ?? 250;
  }

  public getRateLimitStatus(apiKey?: string | null) {
    const key = apiKey || this.db.getDefaultTmsKey();
    if (!key) return { used: 0, limit: 28, reset_in_ms: 0 };
    return this.rateLimiter.getStatus(key);
  }

  public async createSandboxTenant(name = "dellivery-ai-ops"): Promise<{
    tenant_id: string;
    api_key: string;
    ndr_events: number;
  }> {
    const res = await this.requestJson<{
      tenant_id: string;
      api_key: string;
      ndr_events: number;
    }>("/v1/sandbox/tenants", {
      method: "POST",
      body: { name },
      apiKey: null,
      idempotencyKey: null,
    });
    this.db.setDefaultTmsTenant(res.tenant_id, name, res.api_key, res.ndr_events ?? 0);
    return res;
  }

  public async fetchNdrPage(params: {
    apiKey: string;
    status?: "open" | "closed";
    page?: number;
    perPage?: number;
    awb?: string;
  }): Promise<{
    data: TmsNdrEvent[];
    page: number;
    per_page: number;
    total: number;
    next_page: number | null;
  }> {
    const qs = new URLSearchParams();
    if (params.awb) {
      qs.set("awb", params.awb);
    } else {
      if (params.status) qs.set("status", params.status);
      qs.set("page", String(params.page ?? 1));
      qs.set("per_page", String(params.perPage ?? 50));
    }
    return this.requestJson(`/v1/ndr?${qs.toString()}`, {
      method: "GET",
      apiKey: params.apiKey,
    });
  }

  public async fetchAllNdrPages(
    apiKey: string,
    maxPages = 2,
    perPage = 50,
    status: "open" | "closed" = "open",
  ): Promise<{ events: TmsNdrEvent[]; total: number; pagesFetched: number }> {
    const events: TmsNdrEvent[] = [];
    let page = 1;
    let total = 0;
    let pagesFetched = 0;

    while (page <= maxPages) {
      const res = await this.fetchNdrPage({ apiKey, status, page, perPage });
      pagesFetched += 1;
      total = res.total;
      events.push(...(res.data || []));
      if (res.next_page == null || res.data.length === 0) break;
      page = res.next_page;
    }

    return { events, total, pagesFetched };
  }

  public async getShipment(awb: string, apiKey: string): Promise<TmsShipmentDetail> {
    return this.requestJson<TmsShipmentDetail>(`/v1/shipments/${encodeURIComponent(awb)}`, {
      method: "GET",
      apiKey,
    });
  }

  public async checkPincode(pincode: string, apiKey: string): Promise<TmsPincodeResponse> {
    return this.requestJson<TmsPincodeResponse>(
      `/v1/pincodes/${encodeURIComponent(pincode)}`,
      {
        method: "GET",
        apiKey,
      },
    );
  }

  public async createSandboxNdr(
    apiKey: string,
    payload: { reason_code: string; language: string; customer_name: string },
  ): Promise<TmsNdrEvent> {
    return this.requestJson<TmsNdrEvent>("/v1/sandbox/ndr", {
      method: "POST",
      apiKey,
      body: payload,
    });
  }

  public async scheduleReattempt(params: {
    awb: string;
    apiKey: string;
    date: string;
    slot: DeliverySlot;
    note: string;
    idempotencyKey?: string;
  }): Promise<{ response: TmsWriteResponse; idempotencyKey: string; reconciled: boolean }> {
    const payload = { date: params.date, slot: params.slot, note: params.note };
    return this.executeIdempotentWrite({
      awb: params.awb,
      operation: "reattempt",
      path: `/v1/shipments/${encodeURIComponent(params.awb)}/reattempt`,
      payload,
      apiKey: params.apiKey,
      idempotencyKey: params.idempotencyKey,
      reconcileCheck: (shipment) =>
        shipment.status === "REATTEMPT_SCHEDULED" &&
        shipment.next_attempt?.date === params.date &&
        shipment.next_attempt?.slot === params.slot,
    });
  }

  public async updateAddress(params: {
    awb: string;
    apiKey: string;
    line1: string;
    landmark: string;
    city: string;
    pincode: string;
    idempotencyKey?: string;
  }): Promise<{ response: TmsWriteResponse; idempotencyKey: string; reconciled: boolean }> {
    const payload = {
      line1: params.line1,
      landmark: params.landmark,
      city: params.city,
      pincode: params.pincode,
    };
    return this.executeIdempotentWrite({
      awb: params.awb,
      operation: "address",
      path: `/v1/shipments/${encodeURIComponent(params.awb)}/address`,
      payload,
      apiKey: params.apiKey,
      idempotencyKey: params.idempotencyKey,
      reconcileCheck: (shipment) =>
        shipment.address?.pincode === params.pincode &&
        shipment.address?.line1.toLowerCase() === params.line1.toLowerCase(),
    });
  }

  public async convertToPrepaid(params: {
    awb: string;
    apiKey: string;
    idempotencyKey?: string;
  }): Promise<{ response: TmsWriteResponse; idempotencyKey: string; reconciled: boolean }> {
    const payload = { mode: "prepaid" };
    return this.executeIdempotentWrite({
      awb: params.awb,
      operation: "payment_mode",
      path: `/v1/shipments/${encodeURIComponent(params.awb)}/payment-mode`,
      payload,
      apiKey: params.apiKey,
      idempotencyKey: params.idempotencyKey,
      reconcileCheck: (shipment) =>
        shipment.payment_mode === "PREPAID_PENDING" || shipment.payment_mode === "PREPAID",
    });
  }

  public async confirmRto(params: {
    awb: string;
    apiKey: string;
    reason: string;
    idempotencyKey?: string;
  }): Promise<{ response: TmsWriteResponse; idempotencyKey: string; reconciled: boolean }> {
    const payload = { reason: params.reason };
    return this.executeIdempotentWrite({
      awb: params.awb,
      operation: "rto",
      path: `/v1/shipments/${encodeURIComponent(params.awb)}/rto`,
      payload,
      apiKey: params.apiKey,
      idempotencyKey: params.idempotencyKey,
      reconcileCheck: (shipment) => shipment.status.toUpperCase().includes("RTO"),
    });
  }

  public async optOut(params: {
    awb: string;
    apiKey: string;
    idempotencyKey?: string;
  }): Promise<{ response: TmsWriteResponse; idempotencyKey: string; reconciled: boolean }> {
    return this.executeIdempotentWrite({
      awb: params.awb,
      operation: "opt_out",
      path: `/v1/shipments/${encodeURIComponent(params.awb)}/opt-out`,
      payload: {},
      apiKey: params.apiKey,
      idempotencyKey: params.idempotencyKey,
      reconcileCheck: (shipment) => shipment.opted_out === true,
    });
  }

  private async executeIdempotentWrite(params: {
    awb: string;
    operation: string;
    path: string;
    payload: Record<string, unknown>;
    apiKey: string;
    idempotencyKey?: string;
    reconcileCheck: (shipment: TmsShipmentDetail) => boolean;
  }): Promise<{ response: TmsWriteResponse; idempotencyKey: string; reconciled: boolean }> {
    const requestHash = crypto
      .createHash("sha256")
      .update(`${params.awb}:${params.operation}:${JSON.stringify(params.payload)}`)
      .digest("hex");

    const idempotencyKey =
      params.idempotencyKey || `dlv_${params.operation}_${params.awb}_${requestHash.slice(0, 12)}`;

    const existing = this.db.getIdempotencyRecord(idempotencyKey);
    if (existing && (existing.status === "SUCCEEDED" || existing.status === "RECONCILED") && existing.response_json) {
      return {
        response: JSON.parse(existing.response_json) as TmsWriteResponse,
        idempotencyKey,
        reconciled: existing.status === "RECONCILED",
      };
    }

    let attempts = existing?.attempts ?? 0;
    let lastError: string | null = null;

    for (let attempt = 1; attempt <= this.maxRetries; attempt += 1) {
      attempts += 1;
      this.db.upsertIdempotencyRecord({
        idempotency_key: idempotencyKey,
        awb: params.awb,
        operation: params.operation,
        request_hash: requestHash,
        status: "IN_PROGRESS",
        attempts,
        last_error: lastError,
      });

      try {
        const response = await this.requestJsonSingle<TmsWriteResponse>(params.path, {
          method: "POST",
          apiKey: params.apiKey,
          body: params.payload,
          idempotencyKey,
        });

        this.db.upsertIdempotencyRecord({
          idempotency_key: idempotencyKey,
          awb: params.awb,
          operation: params.operation,
          request_hash: requestHash,
          status: "SUCCEEDED",
          response_json: JSON.stringify(response),
          attempts,
          last_error: null,
        });

        return { response, idempotencyKey, reconciled: false };
      } catch (err) {
        const isLostOr5xx =
          !(err instanceof TmsApiError) || err.status >= 500 || err.status === 429 || err.status === 0;
        lastError = err instanceof Error ? err.message : String(err);

        // If a write failed with a network error/timeout/5xx, reconcile against TMS GET before retrying
        // so we never create duplicate reattempts when a write succeeded but its response was lost.
        if (isLostOr5xx && !(err instanceof TmsApiError && err.status === 429)) {
          try {
            const currentState = await this.getShipment(params.awb, params.apiKey);
            if (params.reconcileCheck(currentState)) {
              const reconciledResponse: TmsWriteResponse = {
                awb: currentState.awb,
                status: currentState.status,
                next_attempt: currentState.next_attempt,
                address: currentState.address,
                payment_mode: currentState.payment_mode,
                payment_link: currentState.payment_link ?? null,
                opted_out: currentState.opted_out,
              };
              this.db.upsertIdempotencyRecord({
                idempotency_key: idempotencyKey,
                awb: params.awb,
                operation: params.operation,
                request_hash: requestHash,
                status: "RECONCILED",
                response_json: JSON.stringify(reconciledResponse),
                attempts,
                last_error: "Recovered lost write response via GET reconciliation",
              });
              return { response: reconciledResponse, idempotencyKey, reconciled: true };
            }
          } catch {
            // Reconciliation GET also failed; fall through to backoff retry with the SAME Idempotency-Key
          }
        }

        // Do not retry non-retryable 4xx errors (e.g., SUNDAY, OPTED_OUT, invalid pincode)
        if (err instanceof TmsApiError && err.status >= 400 && err.status < 500 && err.status !== 429) {
          this.db.upsertIdempotencyRecord({
            idempotency_key: idempotencyKey,
            awb: params.awb,
            operation: params.operation,
            request_hash: requestHash,
            status: "FAILED",
            attempts,
            last_error: lastError,
          });
          throw err;
        }

        if (attempt < this.maxRetries) {
          const retryAfterMs =
            err instanceof TmsApiError && err.code === "RATE_LIMITED" && typeof err.responseBody === "object" && err.responseBody !== null && "retryAfterMs" in err.responseBody
              ? Number((err.responseBody as { retryAfterMs?: number }).retryAfterMs ?? 0)
              : 0;
          const jitter = Math.floor(Math.random() * 120);
          const delay = retryAfterMs > 0 ? retryAfterMs : this.baseBackoffMs * 2 ** (attempt - 1) + jitter;
          await sleep(Math.min(delay, 10_000));
          continue;
        }

        this.db.upsertIdempotencyRecord({
          idempotency_key: idempotencyKey,
          awb: params.awb,
          operation: params.operation,
          request_hash: requestHash,
          status: "FAILED",
          attempts,
          last_error: lastError,
        });
        throw err;
      }
    }

    throw new TmsApiError("Exhausted TMS write retries", 503, "RETRY_EXHAUSTED");
  }

  private async requestJson<T>(
    path: string,
    opts: {
      method: "GET" | "POST";
      apiKey: string | null;
      body?: unknown;
      idempotencyKey?: string | null;
    },
  ): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= this.maxRetries; attempt += 1) {
      try {
        return await this.requestJsonSingle<T>(path, opts);
      } catch (err) {
        lastErr = err;
        const retryable =
          !(err instanceof TmsApiError) || err.status >= 500 || err.status === 429 || err.status === 0;
        if (!retryable || attempt === this.maxRetries) {
          throw err;
        }
        const retryAfterMs =
          err instanceof TmsApiError && err.code === "RATE_LIMITED" && typeof err.responseBody === "object" && err.responseBody !== null && "retryAfterMs" in err.responseBody
            ? Number((err.responseBody as { retryAfterMs?: number }).retryAfterMs ?? 0)
            : 0;
        const jitter = Math.floor(Math.random() * 100);
        const delay = retryAfterMs > 0 ? retryAfterMs : this.baseBackoffMs * 2 ** (attempt - 1) + jitter;
        await sleep(Math.min(delay, 10_000));
      }
    }
    throw lastErr;
  }

  private async requestJsonSingle<T>(
    path: string,
    opts: {
      method: "GET" | "POST";
      apiKey: string | null;
      body?: unknown;
      idempotencyKey?: string | null;
    },
  ): Promise<T> {
    if (opts.apiKey) {
      await this.rateLimiter.acquire(opts.apiKey);
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (opts.apiKey) {
      headers.Authorization = `Bearer ${opts.apiKey}`;
    }
    if (opts.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (opts.idempotencyKey) {
      headers["Idempotency-Key"] = opts.idempotencyKey;
    }

    const url = `${this.baseUrl}${path}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12_000);

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: opts.method,
        headers,
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timeoutId);
      throw new TmsApiError(
        err instanceof Error ? err.message : "Network error calling TMS",
        0,
        "NETWORK_ERROR",
      );
    }
    clearTimeout(timeoutId);

    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = { raw: text };
    }

    if (response.status === 429) {
      const retryHeader = response.headers.get("retry-after");
      const retryAfterSec = retryHeader ? Number(retryHeader) : NaN;
      const retryAfterMs = Number.isFinite(retryAfterSec) ? Math.max(500, retryAfterSec * 1000) : 2000;
      throw new TmsApiError("TMS rate limit reached (429)", 429, "RATE_LIMITED", {
        retryAfterMs,
        body: parsed,
      });
    }

    if (!response.ok) {
      const errObj =
        typeof parsed === "object" && parsed !== null && "error" in parsed
          ? (parsed as { error?: { code?: string; message?: string } }).error
          : undefined;
      throw new TmsApiError(
        errObj?.message || `TMS returned HTTP ${response.status}`,
        response.status,
        errObj?.code || `HTTP_${response.status}`,
        parsed,
      );
    }

    return parsed as T;
  }
}
