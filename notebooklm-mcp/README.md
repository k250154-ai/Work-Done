# NotebookLM MCP

This is a separate MCP service from the Google Classroom server in `mcp-server/`. It uses the
upstream [`notebooklm-py`](https://github.com/teng-lin/notebooklm-py) remote MCP image (currently
pinned to `0.8.7`) and exposes its Streamable HTTP endpoint locally at
`http://127.0.0.1:9420/mcp`.

## First-time setup (PowerShell)

1. Install Docker Compose and `uv` (`uvx`).
2. From the repository root, enter this folder:

   ```powershell
   Set-Location .\notebooklm-mcp
   ```

3. Bootstrap a dedicated NotebookLM Google account/profile. The profile contains a durable,
   full-account credential; do not use an account whose data you would not entrust to this MCP:

   ```powershell
   New-Item -ItemType Directory -Force .\profile-data | Out-Null
   $env:NOTEBOOKLM_HOME = (Resolve-Path .\profile-data).Path
   uvx --from "notebooklm-py[browser,headless]" notebooklm --profile server login --master-token --account you@example.com
   Remove-Item Env:\NOTEBOOKLM_HOME
   ```

4. Create the local environment file and generate a strong bearer token:

   ```powershell
   Copy-Item .env.example .env
   python -c "import secrets; print(secrets.token_urlsafe(32))"
   ```

   Put the generated value in `NOTEBOOKLM_MCP_TOKEN` in `.env`. Keep `.env` and `profile-data/`
   private; both are ignored by Git.

   On Linux, set `NOTEBOOKLM_UID` and `NOTEBOOKLM_GID` in `.env` to the owner IDs of
   `profile-data` (`id -u` and `id -g`) so the container can update its rotated cookies.

5. Start the server:

   ```powershell
   docker compose up -d
   docker compose logs -f notebooklm-mcp
   ```

   Stop it with `docker compose down`.

## Connect your MCP client

Configure a second Streamable HTTP MCP server:

- URL: `http://127.0.0.1:9420/mcp`
- Header: `Authorization: Bearer <NOTEBOOKLM_MCP_TOKEN>`

The Codex plugin config in `mcp-server/openai-plugin/.mcp.json` already includes this endpoint
alongside `classsync-classroom`. Set `NOTEBOOKLM_MCP_TOKEN` in the environment where the MCP
client starts so its placeholder resolves. This credential is independent of
`CLASSSYNC_BOT_KEY`.

The local Compose service binds only to loopback. Do not change the published host address to
`0.0.0.0` for convenience: the server fronts a full Google account. For remote clients, deploy
the upstream [Docker + tunnel stack](https://github.com/teng-lin/notebooklm-py/tree/main/deploy)
with its bearer/OAuth configuration instead.

## Source and upstream docs

- Source project: <https://github.com/teng-lin/notebooklm-py>
- [MCP guide](https://github.com/teng-lin/notebooklm-py/blob/main/docs/mcp-guide.md)
- [Remote deployment guide](https://github.com/teng-lin/notebooklm-py/tree/main/deploy)
