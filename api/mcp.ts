import type { IncomingMessage, ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { buildServer } from "../lib/server.js";

type Req = IncomingMessage & { query?: Record<string, string | string[]>; body?: unknown };

function secretMatches(given: string | undefined): boolean {
  const expected = process.env.MCP_SECRET;
  if (!expected || expected.length < 24 || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export default async function handler(req: Req, res: ServerResponse) {
  const q = req.query?.secret;
  const secret = Array.isArray(q) ? q[0] : q;

  // Same 404 for missing/wrong secret so the endpoint can't be probed.
  if (!secretMatches(secret)) {
    res.statusCode = 404;
    res.end("Not found");
    return;
  }

  if (req.method !== "POST") {
    // Stateless server: no SSE stream or sessions to resume/delete.
    res.statusCode = 405;
    res.setHeader("Allow", "POST");
    res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }));
    return;
  }

  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless
    enableJsonResponse: true,
  });
  res.on("close", () => {
    transport.close();
    server.close();
  });

  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (e) {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "Internal server error" }, id: null }));
    }
  }
}
