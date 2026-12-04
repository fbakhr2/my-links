'use strict';
/* FRM: AI assistant access. Create personal keys that let an assistant (Claude, ChatGPT,
   or any other bot) read, and optionally update, your FRM through the "frm-agent" server.
   Keys are shown once; only a hash is stored. Loaded after sync.js. */

const AGENT_BASE = `${SUPABASE_URL}/functions/v1/frm-agent`;
const agent = { keys: null, loading: false, error: '', server: null };

async function loadAgentKeys() {
  if (!sb || !isSignedIn() || agent.loading) return;
  agent.loading = true;
  let data = null, error = null;
  try { ({ data, error } = await sb.from('frm_agent_tokens').select('id,name,can_write,created_at,last_used_at').is('revoked_at', null).order('created_at', { ascending: false })); }
  catch (e) { error = { message: 'Could not load assistant keys right now.', code: '' }; }
  agent.loading = false;
  if (error) { agent.keys = []; agent.error = /frm_agent_tokens|PGRST205|schema cache/.test(error.message + error.code) ? 'setup' : error.message; }
  else { agent.keys = data; agent.error = ''; }
  if (location.hash.startsWith('#/settings')) softRender();
}

function randomKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return 'frm_' + btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function sha256hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
const fmtWhen = iso => iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : 'never';

function assistantCardHTML() {
  if (!sb) return '';
  const head = `<h3>AI assistant access</h3>
    <p class="sub" style="margin:6px 0 12px">Let a personal assistant (Claude, ChatGPT, or another bot) check who you're overdue with, spot follow-ups you missed, look people up, and log conversations for you. Each assistant gets its own key, which you can turn off any time.</p>`;
  if (!isSignedIn()) return `<div class="card" style="padding:16px;margin-bottom:16px">${head}<p class="sub">Sign in above first. Your assistant connects to your account.</p></div>`;
  if (agent.keys === null) { setTimeout(loadAgentKeys, 0); return `<div class="card" style="padding:16px;margin-bottom:16px">${head}<p class="sub">Loading…</p></div>`; }
  if (agent.error === 'setup') return `<div class="card" style="padding:16px;margin-bottom:16px">${head}<p class="sub">One-time setup needed: run <code>supabase-assistant-setup.sql</code> in Supabase, then deploy the <code>frm-agent</code> function (steps in the README). Then reload this page.</p></div>`;
  const keys = agent.keys.map(k => `<div class="item"><div class="grow"><div class="title">${esc(k.name)}</div>
      <div class="meta">${k.can_write ? 'Can read and make changes' : 'Read only'} · created ${fmtWhen(k.created_at)} · last used ${k.last_used_at ? rel(isoLocal(new Date(k.last_used_at))) : 'never'}</div></div>
      <div class="actions"><button class="btn small ghost danger" data-act="agent-revoke" data-id="${k.id}" data-name="${esc(k.name)}">Turn off</button></div></div>`).join('');
  const server = agent.server === null ? '' : agent.server === true ? '<span class="badge ok">Server ready</span>' : '<span class="badge late">Server not set up yet</span>';
  return `<div class="card" style="padding:16px;margin-bottom:16px">${head}
    ${agent.error ? `<p class="sub" style="color:var(--danger)">${esc(agent.error)}</p>` : ''}
    ${keys ? `<div class="card list" style="box-shadow:none;margin-bottom:12px">${keys}</div>` : ''}
    <div class="btn-row" style="align-items:center"><button class="btn primary" data-act="agent-new">${keys ? 'Connect another assistant' : 'Connect an assistant'}</button>
      <button class="btn ghost" data-act="agent-check">Check server</button>${server}</div></div>`;
}

function openNewKey() {
  modal('Connect an assistant', `
    <label>Name <span class="hint">(so you know which assistant this is)</span><input name="name" required placeholder="e.g. Claude, ChatGPT, my bot" maxlength="60"></label>
    <fieldset><legend>What can it do?</legend>
      <label class="radio"><input type="radio" name="access" value="read" checked> <span><b>Read only</b><br><span class="hint">See people, notes, follow-ups and reminders, and suggest what to do.</span></span></label>
      <label class="radio"><input type="radio" name="access" value="write"> <span><b>Read and make changes</b><br><span class="hint">Also log conversations, add and complete follow-ups, and update people when you ask it to.</span></span></label>
    </fieldset>
    <p class="sub">The assistant will be able to read everything you've written in FRM, including notes about people. Only connect assistants you trust.</p>`,
  form => {
    const f = new FormData(form);
    createKey(String(f.get('name')).trim() || 'Assistant', f.get('access') === 'write');
    return false;
  }, { submit: 'Create key' });
}

async function createKey(name, canWrite) {
  const key = randomKey();
  const { error } = await sb.from('frm_agent_tokens').insert({ name, can_write: canWrite, token_hash: await sha256hex(key), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null });
  if (error) { toast(/frm_agent_tokens|schema cache/.test(error.message) ? 'Run supabase-assistant-setup.sql in Supabase first.' : error.message); return; }
  agent.keys = null;
  $('#modal').close();
  showKey(name, key, canWrite);
}

function showKey(name, key, canWrite) {
  const mcpUrl = `${AGENT_BASE}/mcp/${key}`;
  const copyRow = (label, value, id) => `<label>${label}<div class="copyrow"><input id="${id}" readonly value="${esc(value)}"><button type="button" class="btn small" data-copy="${id}">Copy</button></div></label>`;
  modal(`Connect ${name}`, `
    <div class="banner" style="margin-bottom:14px"><span><b>Copy this now.</b> It's only shown once. Anyone with it can ${canWrite ? 'read and change' : 'read'} your FRM, so keep it private. You can turn it off any time on the Data tab.</span></div>
    ${copyRow('Connector URL <span class="hint">(for Claude, ChatGPT and other apps that support MCP)</span>', mcpUrl, 'k-mcp')}
    <details class="more"><summary>Using a different bot or a script?</summary>
      ${copyRow('API address', `${AGENT_BASE}/api`, 'k-api')}
      ${copyRow('Key <span class="hint">(send as the header "Authorization: Bearer &lt;key&gt;")</span>', key, 'k-key')}
      <p class="sub">Try it: <code>GET ${esc(AGENT_BASE)}/api/get_briefing</code>. <code>GET ${esc(AGENT_BASE)}/api</code> lists everything it can do.</p>
    </details>
    <details class="more"><summary>How to add it to Claude</summary><ol class="sub" style="padding-left:20px">
      <li>On claude.ai open <b>Settings → Connectors</b> and choose <b>Add custom connector</b>.</li>
      <li>Name it <b>FRM</b>, paste the Connector URL, and click <b>Add</b>.</li>
      <li>In a chat, try: “Check FRM. Who am I overdue to catch up with, and what follow-ups did I miss?”</li></ol></details>
    <details class="more"><summary>How to add it to ChatGPT</summary><ol class="sub" style="padding-left:20px">
      <li>In ChatGPT open <b>Settings → Apps &amp; Connectors</b> (you may need to turn on developer mode under Advanced).</li>
      <li>Create a connector, paste the Connector URL, and choose no authentication.</li></ol></details>
    <p><button type="button" class="btn" data-act="agent-test" data-key="${esc(key)}">Test the connection</button> <span id="k-test" class="sub"></span></p>`,
  () => {}, { submit: 'Done' });
}

async function testKey(key) {
  const out = $('#k-test'); if (out) out.textContent = 'Checking…';
  try {
    const res = await fetch(`${AGENT_BASE}/api/get_briefing`, { headers: { Authorization: 'Bearer ' + key } });
    const body = await res.json().catch(() => ({}));
    if (res.ok) out.textContent = `✓ Connected. It sees ${body.people_to_reach_out_to?.length ?? 0} people to reach out to and ${body.overdue_followups?.length ?? 0} overdue follow-ups.`;
    else if (res.status === 404) out.textContent = 'The frm-agent server isn’t deployed yet (see the README).';
    else out.textContent = `Not working yet: ${body.error || body.message || res.status}`;
  } catch (e) { if (out) out.textContent = 'Could not reach the server. Is the frm-agent function deployed?'; }
}

async function checkServer() {
  try { const r = await fetch(AGENT_BASE); const b = await r.json().catch(() => ({})); agent.server = r.ok && Array.isArray(b.tools); }
  catch (e) { agent.server = false; }
  render();
}

document.addEventListener('click', async e => {
  const cp = e.target.closest('[data-copy]');
  if (cp) {
    const inp = document.getElementById(cp.dataset.copy);
    try { await navigator.clipboard.writeText(inp.value); cp.textContent = 'Copied'; } catch (err) { inp.select(); document.execCommand('copy'); cp.textContent = 'Copied'; }
    setTimeout(() => { cp.textContent = 'Copy'; }, 1500);
    return;
  }
  const el = e.target.closest('[data-act]'); if (!el) return;
  const d = el.dataset;
  if (d.act === 'agent-new') openNewKey();
  if (d.act === 'agent-test') testKey(d.key);
  if (d.act === 'agent-check') checkServer();
  if (d.act === 'agent-revoke') {
    if (!confirm(`Turn off the key for “${d.name}”? That assistant will lose access right away.`)) return;
    const { error } = await sb.from('frm_agent_tokens').update({ revoked_at: new Date().toISOString() }).eq('id', d.id);
    if (error) { toast(error.message); return; }
    agent.keys = null; toast('Turned off.'); render();
  }
});
