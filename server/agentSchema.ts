export const AgentDecisionSchemaFields = {
  type: "object",
  properties: {
    detected_language: {
      type: "string",
      enum: ["en", "hi", "hinglish", "ta"],
      description: "Language used in the customer's latest message.",
    },
    intent: {
      type: "string",
      description:
        "Short intent label: reschedule, update_address, prepaid_request, rto_not_ordered, rto_refused, ask_info, off_topic, human_escalation, opt_out.",
    },
    reply: {
      type: "string",
      description:
        "Short polite WhatsApp reply in the customer's exact language. Never claim a TMS write already succeeded.",
    },
    action: {
      type: "object",
      properties: {
        type: {
          type: "string",
          enum: [
            "none",
            "schedule_reattempt",
            "update_address",
            "request_prepaid",
            "confirm_rto",
            "escalate_human",
            "opt_out",
          ],
        },
        date: {
          type: "string",
          description: "YYYY-MM-DD from the provided valid IST dates list, or empty string.",
        },
        slot: {
          type: "string",
          enum: ["morning", "afternoon", "evening", ""],
        },
        note: { type: "string" },
        address_line1: { type: "string" },
        landmark: { type: "string" },
        city: { type: "string" },
        pincode: { type: "string" },
        rto_reason: { type: "string" },
      },
      required: ["type"],
    },
    outcome: {
      type: "string",
      enum: [
        "REATTEMPT_SCHEDULED",
        "ADDRESS_UPDATED",
        "PREPAID_REQUESTED",
        "RTO_CONFIRMED",
        "CUSTOMER_UNREACHABLE",
        "HUMAN_REVIEW",
        "",
      ],
    },
    should_close: { type: "boolean" },
    confidence: { type: "number" },
  },
  required: ["detected_language", "intent", "reply", "action", "should_close", "confidence"],
};
