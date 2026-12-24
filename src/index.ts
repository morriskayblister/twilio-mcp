import http from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import twilio from "twilio";

const ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID ?? "";
const AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN ?? "";
const DEFAULT_FROM = process.env.TWILIO_FROM_NUMBER ?? "";
const MCP_AUTH_TOKEN = process.env.MCP_AUTH_TOKEN ?? "";
const PORT = Number(process.env.PORT ?? 10000);

function getClient() {
  if (!ACCOUNT_SID || !AUTH_TOKEN) {
    throw new Error("Twilio is not configured: set TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN.");
  }
  return twilio(ACCOUNT_SID, AUTH_TOKEN);
}

function resolveFrom(from?: string): string {
  const f = from ?? DEFAULT_FROM;
  if (!f) throw new Error("No sender number: pass 'from' or set TWILIO_FROM_NUMBER.");
  return f;
}

function textResult(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}

function errorResult(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return { isError: true, content: [{ type: "text" as const, text: `Twilio error: ${message}` }] };
}

const e164 = z.string().regex(/^\+[1-9]\d{6,14}$/, "Must be E.164 format, e.g. +15555550123");

function createServer(): McpServer {
  const server = new McpServer({ name: "twilio-mcp", version: "1.0.0" });

  server.tool(
    "send_sms",
    "Send an SMS or MMS message via Twilio. Returns the message SID and status.",
    {
      to: e164.describe("Recipient phone number in E.164 format"),
      body: z.string().min(1).max(1600).describe("Message text"),
      from: e164.optional().describe("Sender number in E.164 format (defaults to TWILIO_FROM_NUMBER)"),
      media_url: z.array(z.string().url()).optional().describe("Optional public media URLs for MMS"),
    },
    async ({ to, body, from, media_url }) => {
      try {
        const msg = await getClient().messages.create({
          to,
          from: resolveFrom(from),
          body,
          ...(media_url && media_url.length ? { mediaUrl: media_url } : {}),
        });
        return textResult({ sid: msg.sid, status: msg.status, to: msg.to, from: msg.from, dateCreated: msg.dateCreated });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "get_message",
    "Fetch the details and delivery status of a Twilio message by SID.",
    {
      sid: z.string().regex(/^(SM|MM)[a-f0-9]{32}$/i, "Expected a 34-character message SID starting with SM or MM"),
    },
    async ({ sid }) => {
      try {
        const m = await getClient().messages(sid).fetch();
        return textResult({
          sid: m.sid,
          status: m.status,
          direction: m.direction,
          to: m.to,
          from: m.from,
          body: m.body,
          errorCode: m.errorCode,
          errorMessage: m.errorMessage,
          dateSent: m.dateSent,
          numSegments: m.numSegments,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "list_messages",
    "List recent Twilio messages, optionally filtered by recipient, sender, or date.",
    {
      limit: z.number().int().min(1).max(100).default(20).describe("Maximum number of messages to return"),
      to: e164.optional().describe("Only messages sent to this number"),
      from: e164.optional().describe("Only messages sent from this number"),
      date_sent_after: z.string().optional().describe("ISO 8601 date (YYYY-MM-DD) or datetime; only messages sent after this"),
    },
    async ({ limit, to, from, date_sent_after }) => {
      try {
        const msgs = await getClient().messages.list({
          limit,
          ...(to ? { to } : {}),
          ...(from ? { from } : {}),
          ...(date_sent_after ? { dateSentAfter: new Date(date_sent_after) } : {}),
        });
        return textResult(
          msgs.map((m) => ({
            sid: m.sid,
            status: m.status,
            direction: m.direction,
            to: m.to,
            from: m.from,
            body: m.body,
            dateSent: m.dateSent,
          })),
        );
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "make_call",
    "Place an outbound voice call via Twilio. Either provide a message to speak (text-to-speech) or a TwiML URL that controls the call.",
    {
      to: e164.describe("Number to call in E.164 format"),
      from: e164.optional().describe("Caller ID number in E.164 format (defaults to TWILIO_FROM_NUMBER)"),
      message: z.string().min(1).max(4000).optional().describe("Text to speak to the callee"),
      twiml_url: z.string().url().optional().describe("Public URL returning TwiML instructions for the call"),
    },
    async ({ to, from, message, twiml_url }) => {
      if (!message && !twiml_url) {
        return errorResult(new Error("Provide either 'message' or 'twiml_url'."));
      }
      try {
        const escaped = (message ?? "").replace(/[<>&'"]/g, (c) => `&${({ "<": "lt", ">": "gt", "&": "amp", "'": "apos", '"': "quot" } as Record<string, string>)[c]};`);
        const call = await getClient().calls.create({
          to,
          from: resolveFrom(from),
          ...(twiml_url ? { url: twiml_url } : { twiml: `<Response><Say>${escaped}</Say></Response>` }),
        });
        return textResult({ sid: call.sid, status: call.status, to: call.to, from: call.from });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  server.tool(
    "lookup_phone_number",
    "Look up a phone number with Twilio Lookup v2: validity, country, carrier and line type.",
    {
      phone_number: e164.describe("Phone number to look up in E.164 format"),
      include_line_type: z.boolean().default(true).describe("Include line type intelligence (carrier/line type). May incur extra cost."),
    },
    async ({ phone_number, include_line_type }) => {
      try {
        const res = await getClient().lookups.v2
          .phoneNumbers(phone_number)
          .fetch(include_line_type ? { fields: "line_type_intelligence" } : {});
        return textResult({
          phoneNumber: res.phoneNumber,
          nationalFormat: res.nationalFormat,
          countryCode: res.countryCode,
          valid: res.valid,
          validationErrors: res.validationErrors,
          callingCountryCode: res.callingCountryCode,
          lineTypeIntelligence: res.lineTypeIntelligence,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  return server;
}

function isAuthorized(req: http.IncomingMessage): boolean {
  if (!MCP_AUTH_TOKEN) return true;
  return req.headers.authorization === `Bearer ${MCP_AUTH_TOKEN}`;
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : undefined;
}

const httpServer = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

  if (url.pathname === "/" || url.pathname === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, service: "twilio-mcp" }));
    return;
  }

  if (url.pathname !== "/mcp") {
    res.writeHead(404).end("Not found");
    return;
  }

  if (!isAuthorized(req)) {
    res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "Unauthorized" }));
    return;
  }

  if (req.method !== "POST") {
    // Stateless mode: no server-initiated SSE stream or session termination.
    res.writeHead(405, { "content-type": "application/json", allow: "POST" })
      .end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }));
    return;
  }

  const server = createServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on("close", () => {
    transport.close();
    server.close();
  });

  try {
    const body = await readBody(req);
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  } catch (err) {
    console.error("Request failed:", err);
    if (!res.headersSent) {
      res.writeHead(500, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null }));
    }
  }
});

httpServer.listen(PORT, () => {
  console.log(`twilio-mcp listening on port ${PORT} (MCP endpoint: /mcp)`);
  if (!ACCOUNT_SID || !AUTH_TOKEN) console.warn("Warning: Twilio credentials are not set.");
  if (!MCP_AUTH_TOKEN) console.warn("Warning: MCP_AUTH_TOKEN is not set; /mcp is unauthenticated.");
});
