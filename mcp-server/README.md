# Classroom + Drive MCP server

Remote MCP server (Vercel, single user, no DB) so ChatGPT / Claude.ai / Gemini can read your Google Classroom courses and the Drive files attached to them.
Tools: `list_courses`, `get_course_content`, `read_file`.

## Setup

1. In Google Cloud project `classroombot-514111`: enable **Classroom API** and **Drive API**.
2. On the OAuth client (type "web"), add redirect URI `http://localhost:8765/callback`.
3. OAuth consent screen: add yourself as a test user, or set publishing status to **In production** (in Testing mode refresh tokens expire after 7 days).
4. Get a refresh token (prints it, once):
   ```
   npm install
   node scripts/get-token.mjs "C:\Users\aliab\Downloads\client_secret_917421365986-tq7rrdqgdqcifqkj95gsbrom55gsqrbu.apps.googleusercontent.com.json"
   ```
   Open the printed URL, approve, copy `GOOGLE_REFRESH_TOKEN`.
5. Vercel: import the repo with **Root Directory = `mcp-server`**. Set env vars `MCP_SECRET` (long random string), `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`. Deploy.
6. Connector URL: `https://<app>.vercel.app/mcp/<MCP_SECRET>` (the URL is the secret; keep it private).

## Adding it

- **Claude.ai**: Settings > Connectors > Add custom connector > paste the URL.
- **ChatGPT**: Settings > Apps & Connectors > Advanced > Developer mode > Create > paste the URL, auth "None".
- **Gemini CLI** (`~/.gemini/settings.json`):
  ```json
  { "mcpServers": { "classroom": { "httpUrl": "https://<app>.vercel.app/mcp/<MCP_SECRET>" } } }
  ```
  The gemini.google.com web app may not support custom MCP servers.

## Notes

- Office files (.docx/.pptx) can't be read with `drive.readonly`; the tool returns the link instead.
- `npm test` runs an offline smoke test with stubbed Google APIs.
