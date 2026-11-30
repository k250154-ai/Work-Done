// One-time helper: node scripts/get-token.mjs <path-to-client_secret.json>   (or GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET env)
import http from 'node:http';
import { readFileSync } from 'node:fs';

let id = process.env.GOOGLE_CLIENT_ID, secret = process.env.GOOGLE_CLIENT_SECRET;
if (process.argv[2]) {
  const j = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  ({ client_id: id, client_secret: secret } = j.web || j.installed);
}
if (!id || !secret) { console.error('Pass the client_secret json path as argv[2] or set GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET'); process.exit(1); }

const redirect = 'http://localhost:8765/callback';
const scopes = ['classroom.courses.readonly', 'classroom.coursework.me.readonly', 'classroom.courseworkmaterials.readonly', 'classroom.announcements.readonly', 'classroom.topics.readonly', 'drive.readonly']
  .map((s) => `https://www.googleapis.com/auth/${s}`);
const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
  client_id: id, redirect_uri: redirect, response_type: 'code', access_type: 'offline', prompt: 'consent', scope: scopes.join(' '),
});

const srv = http.createServer(async (req, res) => {
  const u = new URL(req.url, redirect);
  if (u.pathname !== '/callback') { res.statusCode = 404; return res.end(); }
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code: u.searchParams.get('code') || '', client_id: id, client_secret: secret, redirect_uri: redirect, grant_type: 'authorization_code' }),
  });
  const j = await r.json();
  res.end(j.refresh_token ? 'Done. Check your terminal, you can close this tab.' : 'Failed, see terminal.');
  console.log(j.refresh_token ? `\nGOOGLE_REFRESH_TOKEN=${j.refresh_token}\n` : j);
  srv.close();
});
srv.listen(8765, () => console.log('Open this URL in your browser:\n\n' + url + '\n'));
