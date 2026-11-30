'use strict';

// Stateless OAuth relay. MIRO_CLIENT_SECRET is a Cloudflare secret, never a build asset.
const CLIENT_ID = '3458764692014435628';
const REDIRECT_URI = 'https://opale-auth.boquelbryan6.workers.dev/callback';
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const reply = (status, message) => new Response(JSON.stringify({ error: message }), { status, headers: { ...headers, 'Content-Type': 'application/json' } });

async function handle(request, env, fetcher = fetch) {
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/figma/callback') {
    const state = url.searchParams.get('state') || '';
    const match = /^([a-f0-9]{64})\.(\d{1,5})$/.exec(state);
    const port = match && Number(match[2]);
    const code = url.searchParams.get('code');
    if (!match || port < 1024 || port > 65535 || !code || code.length > 4096) return reply(400, 'Invalid authorization response');
    const local = new URL(`http://127.0.0.1:${port}/oauth/figma`);
    local.searchParams.set('state', state); local.searchParams.set('code', code);
    return new Response(null, { status: 302, headers: { ...headers, Location: local.href } });
  }
  if (request.method === 'POST' && url.pathname === '/figma/token') {
    if (!env.FIGMA_CLIENT_SECRET) return reply(503, 'Service not configured');
    if (request.headers.has('origin') || !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '') || Number(request.headers.get('content-length') || 0) > 8192) return reply(400, 'Invalid request');
    let body; try { const raw = await request.text(); if (raw.length > 8192) return reply(413, 'Request too large'); body = JSON.parse(raw); } catch { return reply(400, 'Invalid request'); }
    const grant = body?.grant_type;
    if (!['authorization_code', 'refresh_token'].includes(grant)) return reply(400, 'Invalid grant');
    const key = grant === 'authorization_code' ? 'code' : 'refresh_token';
    if (typeof body[key] !== 'string' || !body[key] || body[key].length > 4096) return reply(400, 'Invalid grant');
    const params = new URLSearchParams({ grant_type: grant, [key]: body[key] });
    if (grant === 'authorization_code') {
      if (typeof body.code_verifier !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(body.code_verifier)) return reply(400, 'Invalid verifier');
      params.set('redirect_uri', 'https://opale-auth.boquelbryan6.workers.dev/figma/callback'); params.set('code_verifier', body.code_verifier);
    }
    let response;
    try { response = await fetcher('https://api.figma.com/v1/oauth/token', { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Basic ${btoa(`wv20eeXwS9AGCk3pJmZ77O:${env.FIGMA_CLIENT_SECRET}`)}` }, body: params.toString() }); }
    catch { return reply(502, 'Figma unavailable'); }
    if (!response.ok) return reply(response.status >= 500 ? 502 : 401, 'Figma authorization failed');
    const data = await response.text(); if (data.length > 65536) return reply(502, 'Invalid Figma response');
    return new Response(data, { headers: { ...headers, 'Content-Type': 'application/json' } });
  }
  if (request.method === 'GET' && url.pathname === '/callback') {
    const state = url.searchParams.get('state') || '';
    const match = /^([a-f0-9]{64})\.(\d{1,5})$/.exec(state);
    const port = match && Number(match[2]);
    const code = url.searchParams.get('code');
    const failure = url.searchParams.get('error');
    if (!match || port < 1024 || port > 65535 || (!code && !failure) || (code && code.length > 4096)) return reply(400, 'Invalid authorization response');
    const local = new URL(`http://127.0.0.1:${port}/oauth/miro`);
    local.searchParams.set('state', state);
    if (code) local.searchParams.set('code', code);
    else local.searchParams.set('error', 'access_denied');
    return new Response(null, { status: 302, headers: { ...headers, Location: local.href } });
  }
  if (request.method !== 'POST' || url.pathname !== '/token') return reply(404, 'Not found');
  if (!env.MIRO_CLIENT_SECRET) return reply(503, 'Service not configured');
  if (request.headers.has('origin') || !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '') || Number(request.headers.get('content-length') || 0) > 8192) return reply(400, 'Invalid request');
  let body; try { const raw = await request.text(); if (raw.length > 8192) return reply(413, 'Request too large'); body = JSON.parse(raw); } catch { return reply(400, 'Invalid request'); }
  const grant = body?.grant_type;
  if (!['authorization_code', 'refresh_token'].includes(grant)) return reply(400, 'Invalid grant');
  const key = grant === 'authorization_code' ? 'code' : 'refresh_token';
  if (typeof body[key] !== 'string' || !body[key] || body[key].length > 4096) return reply(400, 'Invalid grant');
  const params = new URLSearchParams({ grant_type: grant, client_id: CLIENT_ID, client_secret: env.MIRO_CLIENT_SECRET, [key]: body[key] });
  if (grant === 'authorization_code') params.set('redirect_uri', REDIRECT_URI);
  let response;
  try { response = await fetcher(`https://api.miro.com/v1/oauth/token?${params}`, { method: 'POST', redirect: 'manual' }); } catch { return reply(502, 'Miro unavailable'); }
  if (!response.ok) return reply(response.status >= 500 ? 502 : 401, 'Miro authorization failed');
  const data = await response.text();
  if (data.length > 65536) return reply(502, 'Invalid Miro response');
  return new Response(data, { headers: { ...headers, 'Content-Type': 'application/json' } });
}

export default { fetch(request, env) { return handle(request, env); } };
export { handle };
