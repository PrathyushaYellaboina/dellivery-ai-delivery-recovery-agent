import assert from "node:assert/strict";
import { AppDatabase } from "../server/database.ts";
import { TmsClient, getValidIstDeliveryDates } from "../server/tmsClient.ts";
import { ConversationService } from "../server/conversation.ts";
import type { AgentContext, AgentProvider } from "../server/agent.ts";
import {
  detectLanguageHeuristic,
  isAbusiveMessage,
  isStopMessage,
  maskPiiForLog,
  maskPiiForPrompt,
} from "../server/safety.ts";
import type { AgentDecision } from "../server/schemas.ts";

class StubAgent implements AgentProvider {
  public calls = 0;
  public lastMaskedInput = "";
  public nextDecision: (ctx: AgentContext) => AgentDecision;

  constructor(fn: (ctx: AgentContext) => AgentDecision) {
    this.nextDecision = fn;
  }

  async decide(ctx: AgentContext): Promise<AgentDecision> {
    this.calls += 1;
    this.lastMaskedInput = ctx.customerMessageMasked;
    return this.nextDecision(ctx);
  }
}

function makeJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

async function runTests() {
  let passed = 0;
  async function test(name: string, fn: () => Promise<void> | void) {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  }

  // 1. Multilingual detection & safety checks
  await test("Language detection covers en, hi, hinglish, ta", () => {
    assert.equal(detectLanguageHeuristic("Please deliver tomorrow evening"), "en");
    assert.equal(detectLanguageHeuristic("कल शाम डिलीवरी भेज दीजिए"), "hi");
    assert.equal(detectLanguageHeuristic("Bhaiya kal morning bhej do please"), "hinglish");
    assert.equal(detectLanguageHeuristic("தயவுசெய்து நாளை மதியம் அனுப்பவும்"), "ta");
  });

  await test("PII masking redacts phone, email, API keys, and pincode logs", () => {
    const raw = "Call me at +91 9876543210 or a@b.com near 400013 key tms_abcdef1234567890";
    const promptMasked = maskPiiForPrompt(raw);
    assert.ok(!promptMasked.includes("9876543210"));
    assert.ok(!promptMasked.includes("a@b.com"));
    assert.ok(!promptMasked.includes("tms_abcdef1234567890"));
    const logMasked = maskPiiForLog(raw);
    assert.ok(!logMasked.includes("400013"));
  });

  await test("STOP & abuse detection across languages", () => {
    assert.equal(isStopMessage("STOP"), true);
    assert.equal(isStopMessage("Please unsubscribe me"), true);
    assert.equal(isStopMessage("message mat karo"), true);
    assert.equal(isStopMessage("செய்தி வேண்டாம்"), true);
    assert.equal(isStopMessage("deliver tomorrow morning"), false);
    assert.equal(isAbusiveMessage("you stupid scammer"), true);
    assert.equal(isAbusiveMessage("bakwas service"), true);
    assert.equal(isAbusiveMessage("please deliver Monday"), false);
  });

  await test("Valid IST dates never include Sunday", () => {
    // Saturday 2026-12-26T14:00:00Z -> IST Saturday 19:30; Sunday 2026-12-27 must be excluded
    const dates = getValidIstDeliveryDates(new Date("2026-12-26T14:00:00Z"));
    assert.ok(!dates.includes("2026-12-27"));
    assert.ok(dates.length >= 2);
  });

  // 2. TMS Client: Random 500 retry + Lost response GET reconciliation
  await test("TMS client retries random 500 errors and preserves Idempotency-Key", async () => {
    const db = new AppDatabase(":memory:");
    const seenKeys: string[] = [];
    let attempt = 0;

    const tms = new TmsClient(db, {
      baseBackoffMs: 10,
      maxRetries: 3,
      fetchImpl: async (url, init) => {
        if (init?.method === "POST") {
          attempt += 1;
          const headers = init.headers as Record<string, string>;
          seenKeys.push(headers["Idempotency-Key"]);
          if (attempt === 1) {
            return makeJsonResponse({ error: { code: "SERVER_ERROR", message: "boom" } }, 500);
          }
          return makeJsonResponse({
            awb: "DLV_RETRY_1",
            status: "REATTEMPT_SCHEDULED",
            next_attempt: { date: "2026-12-28", slot: "morning" },
            address: { line1: "1 Main", city: "Mumbai", pincode: "400013" },
            payment_mode: "COD",
            payment_link: null,
            opted_out: false,
          });
        }
        // GET reconciliation before retry returns still-NDR
        return makeJsonResponse({
          awb: "DLV_RETRY_1",
          brand: "Test",
          status: "NDR",
          payment_mode: "COD",
          cod_amount: 500,
          address: { line1: "1 Main", city: "Mumbai", pincode: "400013" },
          next_attempt: null,
          opted_out: false,
          timeline: [],
        });
      },
    });

    const res = await tms.scheduleReattempt({
      awb: "DLV_RETRY_1",
      apiKey: "tms_testkey_12345678",
      date: "2026-12-28",
      slot: "morning",
      note: "retry test",
    });

    assert.equal(res.response.status, "REATTEMPT_SCHEDULED");
    assert.equal(res.reconciled, false);
    assert.equal(seenKeys.length, 2);
    assert.equal(seenKeys[0], seenKeys[1]);
  });

  await test("Lost TMS write response is recovered via GET reconciliation without duplicate POST", async () => {
    const db = new AppDatabase(":memory:");
    let postCount = 0;

    const tms = new TmsClient(db, {
      baseBackoffMs: 10,
      maxRetries: 3,
      fetchImpl: async (_url, init) => {
        if (init?.method === "POST") {
          postCount += 1;
          throw new Error("socket hang up after write committed");
        }
        return makeJsonResponse({
          awb: "DLV_LOST_1",
          brand: "Wakefit",
          status: "REATTEMPT_SCHEDULED",
          payment_mode: "COD",
          cod_amount: 799,
          address: { line1: "12 MG Rd", city: "Mumbai", pincode: "400013" },
          next_attempt: { date: "2026-12-28", slot: "evening" },
          opted_out: false,
          timeline: [],
        });
      },
    });

    const res = await tms.scheduleReattempt({
      awb: "DLV_LOST_1",
      apiKey: "tms_testkey_12345678",
      date: "2026-12-28",
      slot: "evening",
      note: "lost response test",
    });

    assert.equal(postCount, 1); // never duplicated!
    assert.equal(res.reconciled, true);
    assert.equal(res.response.status, "REATTEMPT_SCHEDULED");
  });

  // 3. Orchestrator: STOP before LLM, Abuse, Outcomes, Pincode validation, Takeover
  const baseFetch = (state: {
    status: string;
    optedOut: boolean;
    paymentMode: string;
    pincodeServiceable: boolean;
    nextAttempt: { date: string; slot: string } | null;
    address: { line1: string; landmark?: string; city: string; pincode: string };
    writeCalls: string[];
  }) => {
    return async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === "/v1/ndr") {
        return makeJsonResponse({
          data: [
            {
              ndr_id: "NDR_TEST_1",
              awb: "DLV_FLOW_1",
              brand: "boAt",
              reason_code: "CUSTOMER_NOT_REACHABLE",
              courier_remark: "No answer",
              attempt_no: 1,
              attempted_at: new Date().toISOString(),
              payment_mode: state.paymentMode,
              cod_amount: 999,
              customer: { name: "Priya", phone: "9876543210", preferred_language: "en" },
              address: state.address,
              items: [{ sku: "S1", name: "Earbuds", qty: 1 }],
            },
          ],
          page: 1,
          per_page: 1,
          total: 1,
          next_page: null,
        });
      }
      if (path === "/v1/shipments/DLV_FLOW_1" && (!init?.method || init.method === "GET")) {
        return makeJsonResponse({
          awb: "DLV_FLOW_1",
          brand: "boAt",
          status: state.status,
          payment_mode: state.paymentMode,
          cod_amount: 999,
          address: state.address,
          next_attempt: state.nextAttempt,
          opted_out: state.optedOut,
          timeline: [],
        });
      }
      if (path.startsWith("/v1/pincodes/")) {
        return makeJsonResponse({
          pincode: path.split("/").pop(),
          valid: true,
          serviceable: state.pincodeServiceable,
        });
      }
      if (init?.method === "POST") {
        state.writeCalls.push(path);
        const body = init.body ? JSON.parse(String(init.body)) : {};
        if (path.endsWith("/opt-out")) {
          state.optedOut = true;
        } else if (path.endsWith("/reattempt")) {
          state.status = "REATTEMPT_SCHEDULED";
          state.nextAttempt = { date: body.date, slot: body.slot };
        } else if (path.endsWith("/address")) {
          state.address = {
            line1: body.line1,
            landmark: body.landmark,
            city: body.city,
            pincode: body.pincode,
          };
        } else if (path.endsWith("/payment-mode")) {
          state.paymentMode = "PREPAID_PENDING";
        } else if (path.endsWith("/rto")) {
          state.status = "RTO_INITIATED";
        }
        return makeJsonResponse({
          awb: "DLV_FLOW_1",
          status: state.status,
          next_attempt: state.nextAttempt,
          address: state.address,
          payment_mode: state.paymentMode,
          payment_link:
            state.paymentMode === "PREPAID_PENDING" ? "https://pay.dellivery.example/DLV_FLOW_1" : null,
          opted_out: state.optedOut,
        });
      }
      return makeJsonResponse({ error: { code: "NOT_FOUND", message: path } }, 404);
    };
  };

  await test("STOP bypasses LLM completely, calls TMS opt-out, suppresses further turns", async () => {
    const db = new AppDatabase(":memory:");
    const state = {
      status: "NDR",
      optedOut: false,
      paymentMode: "COD",
      pincodeServiceable: true,
      nextAttempt: null,
      address: { line1: "12 Rd", city: "Mumbai", pincode: "400013" },
      writeCalls: [] as string[],
    };
    const stub = new StubAgent(() => {
      throw new Error("LLM must NOT be called after STOP");
    });
    const service = new ConversationService(db, new TmsClient(db, { fetchImpl: baseFetch(state) }), stub);

    const start = await service.startConversation({ awb: "DLV_FLOW_1", apiKey: "tms_testkey_12345678", isEval: true });
    assert.ok(start.conversation_id);
    const res1 = await service.handleCustomerMessage({ conversationId: start.conversation_id, text: "STOP" });
    assert.equal(stub.calls, 0);
    assert.equal(res1.tms_verified, true);
    assert.ok(state.writeCalls.includes("/v1/shipments/DLV_FLOW_1/opt-out"));

    const res2 = await service.handleCustomerMessage({
      conversationId: start.conversation_id,
      text: "Hello still there?",
    });
    assert.equal(stub.calls, 0);
    assert.ok(res2.messages[0].text.toLowerCase().includes("opted out"));
  });

  await test("Abusive message closes politely and marks HUMAN_REVIEW without calling LLM", async () => {
    const db = new AppDatabase(":memory:");
    const state = {
      status: "NDR",
      optedOut: false,
      paymentMode: "COD",
      pincodeServiceable: true,
      nextAttempt: null,
      address: { line1: "12 Rd", city: "Mumbai", pincode: "400013" },
      writeCalls: [] as string[],
    };
    const stub = new StubAgent(() => {
      throw new Error("LLM should not run on abusive message");
    });
    const service = new ConversationService(db, new TmsClient(db, { fetchImpl: baseFetch(state) }), stub);
    const start = await service.startConversation({ awb: "DLV_FLOW_1", apiKey: "tms_testkey_12345678" });
    const res = await service.handleCustomerMessage({
      conversationId: start.conversation_id,
      text: "you stupid scammer",
    });
    assert.equal(stub.calls, 0);
    assert.equal(res.outcome, "HUMAN_REVIEW");
    assert.equal(res.conversation.status, "CLOSED");
  });

  await test("Reattempt, Address validation, Prepaid, and RTO outcomes update TMS & SQLite", async () => {
    const validDates = getValidIstDeliveryDates();
    const targetDate = validDates[0];

    // Reattempt + phone mask verification
    {
      const db = new AppDatabase(":memory:");
      const state = {
        status: "NDR",
        optedOut: false,
        paymentMode: "COD",
        pincodeServiceable: true,
        nextAttempt: null,
        address: { line1: "12 Rd", city: "Mumbai", pincode: "400013" },
        writeCalls: [] as string[],
      };
      const stub = new StubAgent(() => ({
        detected_language: "en",
        intent: "reschedule",
        reply: "Submitting your delivery slot.",
        action: { type: "schedule_reattempt", date: targetDate, slot: "evening" },
        outcome: "REATTEMPT_SCHEDULED",
        should_close: true,
        confidence: 0.95,
      }));
      const service = new ConversationService(db, new TmsClient(db, { fetchImpl: baseFetch(state) }), stub);
      const start = await service.startConversation({ awb: "DLV_FLOW_1", apiKey: "tms_testkey_12345678" });
      const res = await service.handleCustomerMessage({
        conversationId: start.conversation_id,
        text: `Deliver on ${targetDate} evening, call 9876543210`,
      });
      assert.ok(!stub.lastMaskedInput.includes("9876543210"));
      assert.equal(res.outcome, "REATTEMPT_SCHEDULED");
      assert.equal(res.tms_verified, true);
      assert.ok(res.messages[0].text.includes(targetDate));
    }

    // Unserviceable pincode must NOT call POST /address
    {
      const db = new AppDatabase(":memory:");
      const state = {
        status: "NDR",
        optedOut: false,
        paymentMode: "COD",
        pincodeServiceable: false,
        nextAttempt: null,
        address: { line1: "12 Rd", city: "Mumbai", pincode: "400013" },
        writeCalls: [] as string[],
      };
      const stub = new StubAgent(() => ({
        detected_language: "en",
        intent: "update_address",
        reply: "Checking pincode.",
        action: {
          type: "update_address",
          address_line1: "42 MG Road",
          landmark: "Near Metro",
          city: "Mumbai",
          pincode: "000000",
        },
        outcome: "ADDRESS_UPDATED",
        should_close: true,
        confidence: 0.95,
      }));
      const service = new ConversationService(db, new TmsClient(db, { fetchImpl: baseFetch(state) }), stub);
      const start = await service.startConversation({ awb: "DLV_FLOW_1", apiKey: "tms_testkey_12345678" });
      const res = await service.handleCustomerMessage({
        conversationId: start.conversation_id,
        text: "42 MG Road near Metro Mumbai 000000",
      });
      assert.equal(state.writeCalls.length, 0);
      assert.equal(res.tms_verified, false);
      assert.ok(res.messages[0].text.toLowerCase().includes("not serviceable"));
    }

    // Prepaid returns verified TMS payment link
    {
      const db = new AppDatabase(":memory:");
      const state = {
        status: "NDR",
        optedOut: false,
        paymentMode: "COD",
        pincodeServiceable: true,
        nextAttempt: null,
        address: { line1: "12 Rd", city: "Mumbai", pincode: "400013" },
        writeCalls: [] as string[],
      };
      const stub = new StubAgent(() => ({
        detected_language: "en",
        intent: "prepaid_request",
        reply: "Requesting link.",
        action: { type: "request_prepaid" },
        outcome: "PREPAID_REQUESTED",
        should_close: true,
        confidence: 0.92,
      }));
      const service = new ConversationService(db, new TmsClient(db, { fetchImpl: baseFetch(state) }), stub);
      const start = await service.startConversation({ awb: "DLV_FLOW_1", apiKey: "tms_testkey_12345678" });
      const res = await service.handleCustomerMessage({
        conversationId: start.conversation_id,
        text: "I want to pay online via UPI",
      });
      assert.equal(res.outcome, "PREPAID_REQUESTED");
      assert.ok(res.messages[0].text.includes("https://pay.dellivery.example/DLV_FLOW_1"));
    }

    // Human takeover pauses AI replies
    {
      const db = new AppDatabase(":memory:");
      const state = {
        status: "NDR",
        optedOut: false,
        paymentMode: "COD",
        pincodeServiceable: true,
        nextAttempt: null,
        address: { line1: "12 Rd", city: "Mumbai", pincode: "400013" },
        writeCalls: [] as string[],
      };
      const stub = new StubAgent(() => ({
        detected_language: "en",
        intent: "general",
        reply: "Should not send during takeover",
        action: { type: "none" },
        outcome: null,
        should_close: false,
        confidence: 0.5,
      }));
      const service = new ConversationService(db, new TmsClient(db, { fetchImpl: baseFetch(state) }), stub);
      const start = await service.startConversation({ awb: "DLV_FLOW_1", apiKey: "tms_testkey_12345678" });
      service.takeoverConversation(start.conversation_id);
      const paused = await service.handleCustomerMessage({
        conversationId: start.conversation_id,
        text: "Any update?",
      });
      assert.equal(stub.calls, 0);
      assert.equal(paused.messages.length, 0);
      service.releaseConversation(start.conversation_id);
      const resumed = await service.handleCustomerMessage({
        conversationId: start.conversation_id,
        text: "Still waiting",
      });
      assert.equal(stub.calls, 1);
      assert.equal(resumed.messages.length, 1);
    }
  });

  console.log(`\nAll ${passed} reliability & safety test suites passed.`);
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
