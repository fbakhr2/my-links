'use strict';
/* FRM: LinkedIn connections.
   Reads LinkedIn's data export (Connections.csv, optionally messages.csv, or the whole .zip),
   matches connections to people already in FRM, and brings the rest in quietly as
   "Just a connection": no reminders and out of the main list, but searchable and usable
   for intros. Also keeps a checklist of connections you want to remove on LinkedIn.
   Loaded after import.js; uses its helpers (imp, parseCSVRows, uniq, plural…) at run time. */

const LI_MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad2 = n => String(n).padStart(2, '0');

function liDate(s) {
  s = String(s || '').trim();
  let m;
  if ((m = s.match(/^(\d{1,2})[ -]([A-Za-z]{3})[A-Za-z]*\.?[ -,]+(\d{4})$/))) { const mo = LI_MONTHS[m[2].toLowerCase()]; if (mo) return `${m[3]}-${pad2(mo)}-${pad2(+m[1])}`; }
  if ((m = s.match(/^([A-Za-z]{3})[A-Za-z]*\.? (\d{1,2}),? (\d{4})$/))) { const mo = LI_MONTHS[m[1].toLowerCase()]; if (mo) return `${m[3]}-${pad2(mo)}-${pad2(+m[2])}`; }
  if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})/))) return `${m[1]}-${m[2]}-${m[3]}`;
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/))) { const y = m[3].length === 2 ? 2000 + +m[3] : +m[3]; return `${y}-${pad2(+m[1])}-${pad2(+m[2])}`; }
  return '';
}
/* One spelling per profile, so the same person always matches. */
function liKey(u) {
  u = String(u || '').trim().split(/[?#]/)[0].replace(/\/+$/, '');
  if (!/linkedin\.com\//i.test(u)) return '';
  return u.replace(/^(https?:\/\/)?([a-z]{2,3}\.|www\.)?linkedin\.com/i, 'https://www.linkedin.com').toLowerCase();
}
/* LinkedIn names often carry extras: "Jane Doe, MBA", "Sam Lee (He/Him)", emoji. */
function liName(first, last) {
  return `${first || ''} ${last || ''}`
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[\p{Extended_Pictographic}‍️]/gu, ' ')
    .split(',')[0]
    .replace(/\s+/g, ' ').trim();
}
const nameKey = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z\s'-]/g, ' ').replace(/\s+/g, ' ').trim();
const firstLastKey = s => { const t = nameKey(s).split(' ').filter(Boolean); return t.length >= 2 ? `${t[0]} ${t[t.length - 1]}` : ''; };

const isLinkedInConnections = text => /(^|\n)\s*"?First Name"?\s*,\s*"?Last Name"?/i.test(text) && /Connected On/i.test(text);
const isLinkedInMessages = text => /CONVERSATION ID/i.test(text.slice(0, 2000)) && /SENDER PROFILE URL|FROM/i.test(text.slice(0, 2000));

function parseLinkedInConnections(text) {
  const rows = parseCSVRows(text);
  const h = rows.findIndex(r => norm(r[0]) === 'first name' && r.some(x => norm(x) === 'connected on'));
  if (h < 0) return [];
  const head = rows[h].map(norm), col = n => head.indexOf(n);
  const ix = { first: col('first name'), last: col('last name'), url: col('url'), email: col('email address'), company: col('company'), position: col('position'), on: col('connected on') };
  const get = (r, i) => (i >= 0 ? (r[i] || '').trim() : '');
  return rows.slice(h + 1).map(r => ({ first: get(r, ix.first), last: get(r, ix.last), url: get(r, ix.url), email: get(r, ix.email), company: get(r, ix.company), position: get(r, ix.position), connectedOn: get(r, ix.on) }));
}

/* Who you've actually messaged, and when last. Works out which side of each message is you. */
function parseLinkedInMessages(text) {
  const rows = parseCSVRows(text);
  if (rows.length < 2) return null;
  const head = rows[0].map(x => x.trim().toUpperCase()), col = n => head.indexOf(n);
  const ix = { from: col('FROM'), fromUrl: col('SENDER PROFILE URL'), to: col('TO'), toUrls: col('RECIPIENT PROFILE URLS'), date: col('DATE') };
  const get = (r, i) => (i >= 0 ? (r[i] || '').trim() : '');
  const senderCount = new Map();
  rows.slice(1).forEach(r => { const k = liKey(get(r, ix.fromUrl)) || 'n:' + nameKey(get(r, ix.from)); senderCount.set(k, (senderCount.get(k) || 0) + 1); });
  const self = [...senderCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const byUrl = new Map(), byName = new Map();
  const bump = (map, k, date) => { if (!k) return; const s = map.get(k) || { count: 0, last: '' }; s.count++; if (date > s.last) s.last = date; map.set(k, s); };
  rows.slice(1).forEach(r => {
    const date = liDate(get(r, ix.date).slice(0, 10)) || get(r, ix.date).slice(0, 10);
    const fromUrl = liKey(get(r, ix.fromUrl)), fromName = get(r, ix.from);
    const fromIsSelf = (fromUrl || 'n:' + nameKey(fromName)) === self;
    const toUrls = get(r, ix.toUrls).split(/[,\s]+/).map(liKey).filter(Boolean);
    const toNames = get(r, ix.to).split(',').map(s => s.trim()).filter(Boolean);
    if (!fromIsSelf) { bump(byUrl, fromUrl, date); bump(byName, nameKey(fromName), date); }
    else {
      toUrls.forEach(u => bump(byUrl, u, date));
      if (toNames.length === 1 || toNames.length === toUrls.length) toNames.forEach(n => bump(byName, nameKey(n), date));
    }
  });
  return { byUrl, byName, people: Math.max(byUrl.size, byName.size) };
}

async function loadZip(file) {
  if (!window.JSZip) {
    await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
      s.onload = res; s.onerror = () => rej(new Error('Could not load the zip reader. Unzip the file and choose Connections.csv instead.'));
      document.head.appendChild(s);
    });
  }
  const zip = await window.JSZip.loadAsync(file);
  const out = [];
  for (const name of Object.keys(zip.files)) {
    if (/(^|\/)(connections|messages)\.csv$/i.test(name)) out.push({ name: name.split('/').pop(), text: await zip.files[name].async('string') });
  }
  return out;
}

/* Called by import.js when the chosen files include LinkedIn data. Returns true if handled. */
async function tryLinkedIn(files) {
  let texts = [];
  for (const f of files) {
    if (/\.zip$/i.test(f.name) || f.type === 'application/zip') {
      try { texts.push(...await loadZip(f)); } catch (e) { toast(e.message || 'Could not read that zip file.'); return true; }
    } else texts.push({ name: f.name, text: await f.text() });
  }
  const conns = texts.filter(t => isLinkedInConnections(t.text));
  const msgs = texts.filter(t => isLinkedInMessages(t.text));
  if (!conns.length && !msgs.length) {
    if (files.some(f => /\.zip$/i.test(f.name))) { toast('No Connections.csv found in that zip.'); return true; }
    return false;
  }
  if (!conns.length) { toast('That’s your LinkedIn messages. Choose Connections.csv too (or the whole LinkedIn .zip).'); return true; }
  const rows = conns.flatMap(t => parseLinkedInConnections(t.text));
  const m = msgs.length ? parseLinkedInMessages(msgs.map(t => t.text).join('\n')) : null;
  loadLinkedIn(rows, m, msgs.length ? 'your LinkedIn connections and messages' : 'your LinkedIn connections');
  return true;
}

function loadLinkedIn(rows, msgs, source) {
  const all = rows.map(r => {
    const name = liName(r.first, r.last);
    if (!name) return null;
    const key = liKey(r.url);
    const stats = msgs ? (msgs.byUrl.get(key) || msgs.byName.get(nameKey(name)) || { count: 0, last: '' }) : null;
    return {
      kind: 'linkedin', name, company: r.company, role: r.position, email: (r.email || '').includes('@') ? r.email : '', link: r.url, metOn: liDate(r.connectedOn),
      linkedin: { url: r.url, company: r.company, position: r.position, connectedOn: liDate(r.connectedOn), ...(stats ? { messages: stats.count, lastMessaged: stats.last } : {}) },
      key, sel: true, match: null, matchHow: '',
    };
  }).filter(Boolean);
  const seen = new Set(), out = [];
  for (const c of all) { const k = c.key || 'n:' + nameKey(c.name); if (seen.has(k)) continue; seen.add(k); out.push(c); }

  // Match to people already in FRM: LinkedIn profile, then email, then a name only one person has.
  const byUrl = new Map(), byEmail = new Map(), byName = new Map(), byFL = new Map();
  const addTo = (map, k, id) => { if (!k) return; map.set(k, [...(map.get(k) || []), id]); };
  db.contacts.forEach(c => {
    const u = liKey(c.linkedin && c.linkedin.url) || liKey(c.link); if (u) byUrl.set(u, c.id);
    if (c.email) byEmail.set(c.email.toLowerCase(), c.id);
    addTo(byName, nameKey(c.name), c.id);
    addTo(byFL, firstLastKey(c.name), c.id);
  });
  const one = (map, k) => { const v = k && map.get(k); return v && v.length === 1 ? v[0] : null; };
  out.forEach(c => {
    let id = c.key && byUrl.get(c.key), how = 'LinkedIn profile';
    if (!id && c.email) { id = byEmail.get(c.email.toLowerCase()); how = 'email'; }
    if (!id) { id = one(byName, nameKey(c.name)) || one(byFL, firstLastKey(c.name)); how = 'name'; }
    if (id) { c.match = id; c.matchHow = how; const p = person(id); if (p && p.archived) c.sel = false; }
  });
  out.sort((a, b) => (b.match ? 1 : 0) - (a.match ? 1 : 0) || (b.linkedin.messages || 0) - (a.linkedin.messages || 0) || a.name.localeCompare(b.name));
  Object.assign(imp, { step: 'preview', kind: 'linkedin', cands: out, noName: rows.length - all.length, dupes: all.length - out.length, q: '', source, withMessages: !!msgs });
  location.hash = '#/import'; render();
}

function commitLinkedIn() {
  let added = 0, merged = 0, messaged = 0;
  const now = new Date().toISOString();
  imp.cands.filter(c => c.sel).forEach(c => {
    const ex = c.match && person(c.match);
    if (c.linkedin.messages) messaged++;
    if (ex) {
      const fromLinkedIn = !!ex.linkedin && (ex.source === 'linkedin' || ex.stage === 'connection');
      ex.linkedin = { ...(ex.linkedin || {}), ...c.linkedin };
      // Fill gaps; for people who only came from LinkedIn, keep job details current.
      if (fromLinkedIn) { if (c.company) ex.company = c.company; if (c.role) ex.role = c.role; }
      else { if (!ex.company && c.company) ex.company = c.company; if (!ex.role && c.role) ex.role = c.role; }
      if (!ex.email && c.email) ex.email = c.email;
      if (!ex.link && c.link) ex.link = c.link;
      ex.updatedAt = now; merged++;
    } else {
      newContact({ name: c.name, company: c.company, role: c.role, email: c.email, link: c.link, metOn: c.metOn, howMet: 'LinkedIn', stage: 'connection', cadence: 0, needsReview: false, tags: ['LinkedIn'], source: 'linkedin', linkedin: c.linkedin });
      added++;
    }
  });
  save();
  imp.result = { added, merged, messaged, kind: 'linkedin' };
  imp.step = 'done'; imp.cands = []; imp.kind = '';
  render();
}

/* ---------- helpers used by other screens ---------- */
const liConnections = () => db.contacts.filter(c => c.linkedin && !c.linkedin.removedOn);
const liToReview = () => db.contacts.filter(c => c.linkedin && !c.linkedin.reviewed && !c.linkedin.removedOn && !c.archived);
const liToRemove = () => db.contacts.filter(c => c.linkedin && c.linkedin.remove && !c.linkedin.removedOn);
function liSummary(c) {
  const li = c.linkedin || {};
  const parts = [];
  if (li.position || li.company) parts.push(esc([li.position, li.company].filter(Boolean).join(' at ')));
  if (li.connectedOn) parts.push(`connected ${esc(fmtDate(li.connectedOn))}`);
  if (li.messages) parts.push(`messaged ${li.messages} ${li.messages === 1 ? 'time' : 'times'}${li.lastMessaged ? `, last ${esc(fmtDate(li.lastMessaged))}` : ''}`);
  else if ('messages' in li) parts.push('never messaged');
  return parts.join(' · ');
}
const liProfileLink = c => (c.linkedin && /^https?:\/\//i.test(c.linkedin.url || '') ? `<a href="${esc(c.linkedin.url)}" target="_blank" rel="noopener">Open on LinkedIn ↗</a>` : '');

/* ---------- LinkedIn hub ---------- */
window.FRM_VIEWS.linkedin = function viewLinkedIn() {
  const all = liConnections(), review = liToReview(), remove = liToRemove();
  const removed = db.contacts.filter(c => c.linkedin && c.linkedin.removedOn);
  const known = all.filter(c => c.stage && c.stage !== 'connection').length;
  if (!all.length && !removed.length) {
    return `<div class="page-head"><div><h1>LinkedIn</h1><p class="sub">Bring in your LinkedIn connections without cluttering your list of real relationships.</p></div></div>
      <div class="card hero-empty"><h2>Import your LinkedIn connections</h2>
      <p>People you already have in FRM get their LinkedIn profile, job and connection date added. Everyone else comes in as <b>Just a connection</b>: no reminders and kept out of your main list, but searchable and available for introductions.</p>
      <a class="btn primary" href="#/import">Import from LinkedIn</a></div>${liHowTo()}`;
  }
  return `<div class="page-head"><div><h1>LinkedIn</h1><p class="sub">${all.length} connections in FRM · ${known} you've marked as real relationships · ${remove.length} to remove</p></div>
      <a class="btn" href="#/import">Update from LinkedIn</a></div>
    <div class="card" style="padding:16px">
      <h3>Review your connections</h3>
      <p class="sub" style="margin:6px 0 12px">${review.length ? `${review.length} not reviewed yet. Go a round at a time: keep someone as just a connection (one tap), say you actually know them, or mark them to remove on LinkedIn.${imp.withMessages || all.some(c => c.linkedin.messages) ? ' People you have messaged come first.' : ''}` : 'All reviewed. New connections show up here after you update from LinkedIn.'}</p>
      ${review.length ? '<a class="btn primary" href="#/sort/linkedin">Review connections</a>' : ''}
    </div>
    <section class="section"><h2>To remove on LinkedIn <span class="count">${remove.length}</span></h2>
      <p class="sub" style="margin-bottom:10px">FRM can't remove connections for you (LinkedIn doesn't allow apps to). Open each profile, choose <b>More → Remove connection</b>, then tick it off here.</p>
      <div class="card list">${remove.length ? remove.map(c => `<div class="item"><div class="grow"><a class="title" href="#/person/${c.id}">${esc(c.name)}</a>
          <div class="meta">${liSummary(c)}</div><div class="meta">${liProfileLink(c)}</div></div>
          <div class="actions" style="flex-direction:column;align-items:flex-end;gap:6px"><button class="btn small" data-act="li-removed" data-id="${c.id}">Removed ✓</button><button class="btn small ghost" data-act="li-flag" data-id="${c.id}">Keep</button></div></div>`).join('')
        : '<div class="empty">Nobody marked. Mark people while reviewing, or from their page.</div>'}</div></section>
    ${removed.length ? `<section class="section"><details><summary class="sub" style="cursor:pointer">${removed.length} removed on LinkedIn</summary><div class="card list" style="margin-top:8px">${removed.map(c => `<div class="item"><div class="grow"><a class="title" href="#/person/${c.id}">${esc(c.name)}</a><div class="meta">Removed ${esc(fmtDate(c.linkedin.removedOn))}</div></div></div>`).join('')}</div></details></section>` : ''}
    ${liHowTo()}`;
};

function liHowTo() {
  return `<section class="section"><div class="card list"><details class="item help"><summary><b>How to download your LinkedIn connections</b></summary><ol>
    <li>On LinkedIn, open <b>Settings → Data privacy → Get a copy of your data</b>.</li>
    <li>Choose <b>Want something in particular?</b>, tick <b>Connections</b> (and <b>Messages</b> if you'd like FRM to know who you've talked to), then <b>Request archive</b>.</li>
    <li>LinkedIn emails you a download link, usually within about 10 minutes (messages can take up to a day).</li>
    <li>In FRM go to <b>Import</b> and choose the downloaded <b>.zip</b>, or the <b>Connections.csv</b> inside it.</li></ol></details></div></section>`;
}

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const d = el.dataset;
  if (d.act === 'li-flag') {
    const c = person(d.id); if (!c || !c.linkedin) return;
    c.linkedin.remove = !c.linkedin.remove; c.updatedAt = new Date().toISOString(); save(); render();
    toast(c.linkedin.remove ? 'Added to your LinkedIn removal list.' : 'Kept.');
  }
  if (d.act === 'li-removed') {
    const c = person(d.id); if (!c || !c.linkedin) return;
    c.linkedin.remove = false; c.linkedin.removedOn = todayISO();
    if (!c.stage || c.stage === 'connection') c.archived = true; // not a real relationship: hide from FRM too
    c.updatedAt = new Date().toISOString(); save(); render();
    toast(c.archived ? `${c.name} removed and hidden.` : `${c.name} removed on LinkedIn. Still in FRM as a ${stageLabel(c.stage).toLowerCase()}.`);
  }
});
