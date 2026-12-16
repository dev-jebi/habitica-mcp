import http from "node:http";
import handler from "../api/mcp.js";

process.env.MCP_SECRET = "x".repeat(32);
process.env.HABITICA_USER_ID = "u1";
process.env.HABITICA_API_TOKEN = "t1";
const now = Date.now();
const calls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any) => {
  const u = String(url);
  if (!u.startsWith("https://habitica.com")) return realFetch(url, init);
  calls.push(`${init.method} ${u.replace("https://habitica.com/api/v3", "")} x-client=${init.headers["x-client"]}`);
  let data: any = {};
  if (u.includes("/tasks/user") && init.method === "GET") data = [
    { id: "h1", type: "habit", text: "No phone in bed", up: true, down: true, counterUp: 2, counterDown: 1,
      history: [{ date: now - 3600e3, scoredUp: 1, scoredDown: 0 }, { date: now - 2 * 86400e3, scoredUp: 0, scoredDown: 1 }] },
    { id: "d1", type: "daily", text: "Gym", completed: false, isDue: true, streak: 3, frequency: "weekly",
      repeat: { m: true }, history: [{ date: now - 86400e3, completed: true, isDue: true }] },
    { id: "t1", type: "todo", text: "CA revision", completed: false },
    { id: "r1", type: "reward", text: "Coffee" },
  ];
  else if (u.includes("/score/")) data = { delta: 1.2, hp: 48, mp: 10, exp: 30, gp: 12, lvl: 5 };
  else if (u.includes("/user?")) data = { preferences: { timezoneOffset: -240 }, stats: { lvl: 5, hp: 48, maxHealth: 50, class: "warrior" }, profile: { name: "Jeb" } };
  else if (init.method === "POST") data = { id: "new", ...JSON.parse(init.body) };
  return new Response(JSON.stringify({ success: true, data }), { status: 200 });
}) as any;

const srv = http.createServer(async (req: any, res) => {
  const url = new URL(req.url, "http://x");
  const m = url.pathname.match(/^\/mcp\/(.+)$/);
  req.query = m ? { secret: m[1] } : {};
  let raw = ""; for await (const c of req) raw += c;
  req.body = raw ? JSON.parse(raw) : undefined;
  await handler(req, res);
}).listen(3999, async () => {
  const post = async (path: string, body: any) => {
    const r = await realFetch("http://localhost:3999" + path, { method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });
    return [r.status, await r.text()] as const;
  };
  const good = "/mcp/" + "x".repeat(32);
  console.log("wrong secret:", (await post("/mcp/nope", {}))[0]);
  console.log("init:", (await post(good, { jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } }))[1].slice(0, 120));
  const [, list] = await post(good, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  console.log("tools:", JSON.parse(list).result.tools.map((t: any) => t.name).join(", "));
  const call = async (name: string, args: any) => {
    const [, t] = await post(good, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } });
    const r = JSON.parse(t).result; return (r.isError ? "ERROR " : "") + r.content[0].text;
  };
  console.log("list_tasks:", await call("list_tasks", {}));
  console.log("score:", await call("score_task", { task_id: "d1", direction: "up" }));
  console.log("create:", await call("create_task", { type: "daily", text: "Read 10 pages", difficulty: "easy", frequency: "weekly", repeat: { m: true, w: true } }));
  console.log("history:", await call("get_history", { days: 7 }));
  console.log("stats:", await call("get_user_stats", {}));
  console.log("calls:\n" + calls.join("\n"));
  srv.close();
});
