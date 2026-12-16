# Habitica MCP connector for Claude

Stateless remote MCP server (Streamable HTTP) on Vercel. Calls Habitica API v3.

Tools: list_tasks, score_task, score_checklist_item, create_task, update_task, delete_task, get_history, get_user_stats

## Environment variables (Vercel > Project > Settings > Environment Variables)
- HABITICA_USER_ID   – Habitica > Settings > Site Data / API
- HABITICA_API_TOKEN – same page
- MCP_SECRET         – long random string (24+ chars). Generate: `node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"`

Redeploy after adding them.

## Connector URL
https://<your-project>.vercel.app/mcp/<MCP_SECRET>

Any other path, or a wrong secret, returns 404. Treat the URL like a password.
If it leaks: change MCP_SECRET in Vercel, redeploy, update the connector URL.

## Local test (mocked Habitica, no network)
npm install && npx tsx test/local.ts
