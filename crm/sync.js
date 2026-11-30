'use strict';
/* FRM sync: sign in with your email, and your data follows you across devices.
   Data lives in Supabase, locked to your account by Row Level Security
   (see supabase-setup.sql). The key below is the "publishable" key: it is
   meant to be public and grants nothing on its own without a signed-in user. */

const SUPABASE_URL = 'https://wznfrgxyzuczpiuhqyac.supabase.co';
const SUPABASE_KEY = 'sb_publishable_7KT3aKAslV2djHI8nlWT1w_TYBM5fty';
const SYNC_KEY = 'frm.sync.v1';
const TABLE = 'frm_records';
const COLS = ['contacts', 'interactions', 'followups', 'events', 'intros'];

const sb = window.supabase ? window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY) : null;
let user = null;
let syncing = false, pushTimer = null, pendingRender = false;
const sync = {
  status: sb ? 'signed-out' : 'unavailable', // signed-out | syncing | synced | offline | error | unavailable
  lastSynced: null, error: '', codeSentTo: '',
};

/* Local bookkeeping: which records changed here and haven't reached the cloud yet. */
function loadSyncState() {
  try { const s = JSON.parse(localStorage.getItem(SYNC_KEY)); if (s && typeof s === 'object') return Object.assign({ userId: null, lastPull: null, dirty: {} }, s); } catch (e) { /* ignore */ }
  return { userId: null, lastPull: null, dirty: {} };
}
let state = loadSyncState();
function saveSyncState() { try { localStorage.setItem(SYNC_KEY, JSON.stringify(state)); } catch (e) { /* ignore */ } }

/* A fingerprint of every record, used to spot what changed on each save. */
function snapshot() {
  const m = new Map();
  COLS.forEach(c => (db[c] || []).forEach(r => m.set(`${c}/${r.id}`, JSON.stringify(r))));
  m.set('meta/dismissed', JSON.stringify(db.dismissed || []));
  return m;
}
let shadow = snapshot();

/* Called by app.js after every local save. */
function onLocalSave() {
  const now = snapshot();
  if (user) {
    now.forEach((v, k) => { if (shadow.get(k) !== v) state.dirty[k] = 1; });
    shadow.forEach((v, k) => { if (!now.has(k)) state.dirty[k] = 1; });
    saveSyncState();
    clearTimeout(pushTimer);
    pushTimer = setTimeout(syncNow, 1200);
  }
  shadow = now;
}

const splitKey = k => { const i = k.indexOf('/'); return [k.slice(0, i), k.slice(i + 1)]; };

async function push() {
  const keys = Object.keys(state.dirty);
  for (let i = 0; i < keys.length; i += 500) {
    const chunk = keys.slice(i, i + 500);
    const sent = chunk.map(k => shadow.get(k));
    const rows = chunk.map((k, j) => {
      const [collection, id] = splitKey(k);
      return sent[j] === undefined
        ? { user_id: user.id, collection, id, data: null, deleted: true }
        : { user_id: user.id, collection, id, data: JSON.parse(sent[j]), deleted: false };
    });
    const { error } = await sb.from(TABLE).upsert(rows, { onConflict: 'user_id,collection,id' });
    if (error) throw error;
    // Only clear what didn't change again while we were uploading.
    chunk.forEach((k, j) => { if (shadow.get(k) === sent[j]) delete state.dirty[k]; });
    saveSyncState();
  }
}

async function pull() {
  // Look back a minute past the last pull so a change saved at the same moment isn't missed.
  const since = state.lastPull ? new Date(new Date(state.lastPull).getTime() - 60000).toISOString() : null;
  let changed = false, newest = state.lastPull, from = 0;
  for (;;) {
    let q = sb.from(TABLE).select('collection,id,data,deleted,updated_at').order('updated_at', { ascending: true }).range(from, from + 999);
    if (since) q = q.gte('updated_at', since);
    const { data, error } = await q;
    if (error) throw error;
    for (const row of data) {
      if (!newest || row.updated_at > newest) newest = row.updated_at;
      const k = `${row.collection}/${row.id}`;
      if (state.dirty[k]) continue; // a newer edit from this device is on its way up
      if (shadow.get(k) === (row.deleted ? undefined : JSON.stringify(row.data))) continue;
      if (row.collection === 'meta') { if (row.id === 'dismissed') db.dismissed = row.deleted ? [] : (row.data || []); }
      else if (COLS.includes(row.collection)) {
        const list = db[row.collection], idx = list.findIndex(r => r.id === row.id);
        if (row.deleted) { if (idx >= 0) list.splice(idx, 1); }
        else if (idx >= 0) list[idx] = row.data; else list.push(row.data);
      } else continue;
      changed = true;
    }
    if (data.length < 1000) break;
    from += 1000;
  }
  state.lastPull = newest;
  saveSyncState();
  if (changed) {
    shadow = snapshot();
    try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* ignore */ }
    softRender();
  }
}

async function syncNow() {
  if (!sb || !user || syncing) return;
  if (!navigator.onLine) { setStatus('offline'); return; }
  syncing = true; setStatus('syncing');
  try {
    await push();
    await pull();
    sync.lastSynced = new Date().toISOString();
    setStatus(Object.keys(state.dirty).length ? 'syncing' : 'synced');
  } catch (e) {
    sync.error = (e && e.message) || String(e);
    setStatus(navigator.onLine ? 'error' : 'offline');
  } finally {
    syncing = false;
    if (Object.keys(state.dirty).length && sync.status === 'syncing') { clearTimeout(pushTimer); pushTimer = setTimeout(syncNow, 1500); }
  }
}

function setStatus(s) {
  sync.status = s;
  const dot = document.getElementById('syncdot');
  if (dot) { dot.dataset.s = s; dot.title = statusText(); }
  if (location.hash.startsWith('#/settings') && !document.querySelector('#modal[open]') && !document.activeElement?.matches('#sync-email, #sync-code')) softRender();
}
function statusText() {
  return {
    'signed-out': 'Not syncing. Sign in on the Data tab to sync across devices.',
    syncing: 'Syncing…',
    synced: `Synced${sync.lastSynced ? ' ' + new Date(sync.lastSynced).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''}`,
    offline: 'Offline. Changes are saved here and will sync when you are back online.',
    error: `Sync problem: ${sync.error}`,
    unavailable: 'Sync could not load. Your data is still saved on this device.',
  }[sync.status] || '';
}

/* Re-draw without yanking the screen out from under someone typing. */
function softRender() {
  if (document.querySelector('#modal[open]')) { pendingRender = true; return; }
  const a = document.activeElement;
  if (a && a.id === 'q') { drawPeopleList(); return; }
  // Don't redraw under someone typing (e.g. notes while sorting); catch up on the next sync.
  if (a && a.closest && a.closest('#view') && a.matches('input, textarea, select')) return;
  render();
}
document.getElementById('modal').addEventListener('close', () => { if (pendingRender) { pendingRender = false; render(); } });

/* ---------- sign in / out ---------- */
async function startSync(u) {
  user = u;
  if (state.userId !== u.id) {
    // First sign-in on this device: upload everything already here, then fetch the rest.
    state = { userId: u.id, lastPull: null, dirty: {} };
    shadow = snapshot();
    shadow.forEach((v, k) => { if (k !== 'meta/dismissed' || (db.dismissed || []).length) state.dirty[k] = 1; });
    saveSyncState();
  }
  await syncNow();
  if (sync.status === 'synced' && !state.welcomed) { state.welcomed = true; saveSyncState(); toast('Signed in. Your data now syncs across devices.'); }
  render();
}

if (sb) {
  sb.auth.onAuthStateChange((event, session) => {
    const u = session ? session.user : null;
    // Don't call Supabase from inside this callback; hand off to the next tick.
    if (u && (!user || user.id !== u.id)) setTimeout(() => startSync(u), 0);
    else if (!u && user) { user = null; setStatus('signed-out'); render(); }
    else if (!u) setStatus('signed-out');
  });
  setInterval(syncNow, 60000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncNow(); });
  window.addEventListener('online', syncNow);
}

async function sendCode(email) {
  const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname, shouldCreateUser: true } });
  if (error) { toast(error.message); return; }
  sync.codeSentTo = email; render();
  setTimeout(() => document.getElementById('sync-code')?.focus(), 50);
}
async function verifyCode(code) {
  const { error } = await sb.auth.verifyOtp({ email: sync.codeSentTo, token: code.replace(/\s/g, ''), type: 'email' });
  if (error) { toast(error.message.includes('expired') || error.message.includes('invalid') ? 'That code didn’t work. Check it, or send a new one.' : error.message); return; }
  sync.codeSentTo = '';
}
async function signOut() {
  if (Object.keys(state.dirty).length) {
    await syncNow();
    if (Object.keys(state.dirty).length && !confirm('Some recent changes have not reached the cloud yet (are you offline?). Sign out anyway and lose them?')) return;
  }
  if (!confirm('Sign out? Your data is removed from this device but stays safe in your account. Sign in again to get it back.')) return;
  await sb.auth.signOut();
  user = null;
  state = { userId: null, lastPull: null, dirty: {} }; saveSyncState();
  db = blank(); try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* ignore */ }
  shadow = snapshot();
  setStatus('signed-out'); location.hash = '#/today'; render(); toast('Signed out.');
}

/* ---------- UI: the card on the Data tab ---------- */
function syncCardHTML() {
  if (!sb) return `<div class="card" style="padding:16px;margin-bottom:16px"><h3>Sync across devices</h3><p class="sub" style="margin-top:6px">${statusText()}</p></div>`;
  if (user) {
    const pending = Object.keys(state.dirty).length;
    return `<div class="card" style="padding:16px;margin-bottom:16px">
      <h3>Sync across devices <span class="badge ${sync.status === 'synced' ? 'ok' : sync.status === 'error' ? 'late' : 'soon'}">${esc({ synced: 'On', syncing: 'Syncing', offline: 'Offline', error: 'Problem' }[sync.status] || 'On')}</span></h3>
      <p class="sub" style="margin:6px 0 12px">Signed in as <b>${esc(user.email)}</b>. Sign in with the same email on your phone, laptop or anywhere else to see the same people and notes. ${esc(statusText())}${pending ? ` (${pending} change${pending > 1 ? 's' : ''} waiting)` : ''}</p>
      <div class="btn-row"><button class="btn" data-act="sync-now">Sync now</button><button class="btn ghost" data-act="sign-out">Sign out</button></div></div>`;
  }
  if (sync.codeSentTo) {
    return `<div class="card" style="padding:16px;margin-bottom:16px"><h3>Check your email</h3>
      <p class="sub" style="margin:6px 0 12px">We sent a sign-in email to <b>${esc(sync.codeSentTo)}</b>. Type the code from it here, or tap the link in it on this device.</p>
      <form id="sync-code-form" class="btn-row" style="align-items:center"><input id="sync-code" inputmode="numeric" autocomplete="one-time-code" placeholder="Code" style="max-width:180px" required>
        <button class="btn primary" type="submit">Sign in</button><button class="btn ghost" type="button" data-act="sync-restart">Use a different email</button></form></div>`;
  }
  return `<div class="card" style="padding:16px;margin-bottom:16px"><h3>Sync across devices</h3>
    <p class="sub" style="margin:6px 0 12px">Sign in with your email to keep your phone and laptop in sync. No password: we email you a code. What's already on this device is added to your account.</p>
    <form id="sync-email-form" class="btn-row" style="align-items:center"><input id="sync-email" type="email" autocomplete="email" placeholder="you@example.com" style="max-width:280px" required>
      <button class="btn primary" type="submit">Email me a sign-in code</button></form></div>`;
}

document.addEventListener('submit', e => {
  if (e.target.id === 'sync-email-form') { e.preventDefault(); sendCode(document.getElementById('sync-email').value.trim()); }
  if (e.target.id === 'sync-code-form') { e.preventDefault(); verifyCode(document.getElementById('sync-code').value); }
});
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  if (el.dataset.act === 'sync-now') syncNow();
  if (el.dataset.act === 'sign-out') signOut();
  if (el.dataset.act === 'sync-restart') { sync.codeSentTo = ''; render(); }
});
const isSignedIn = () => !!user;
