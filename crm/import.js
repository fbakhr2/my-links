'use strict';
/* FRM: import contacts (iPhone / Mac / Google / Outlook files, or Android's contact picker),
   then sort them a round at a time: what kind of relationship, and how often to catch up.
   Loaded before app.js; it only calls app.js helpers once the page is running. */

window.FRM_VIEWS = window.FRM_VIEWS || {};

/* ---------- parsing ---------- */
const plural = (n, one, many) => (n === 1 ? one : many);
const uniq = arr => [...new Set(arr.filter(Boolean))];
const phoneKey = p => { const d = String(p || '').replace(/\D/g, ''); return d.length >= 7 ? d.slice(-10) : ''; };

function decodeQP(s) {
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '=' && /^[0-9A-F]{2}$/i.test(s.substr(i + 1, 2))) { bytes.push(parseInt(s.substr(i + 1, 2), 16)); i += 2; }
    else bytes.push(s.charCodeAt(i) & 0xff);
  }
  try { return new TextDecoder('utf-8').decode(new Uint8Array(bytes)); } catch (e) { return s; }
}
const vUnescape = s => s.replace(/\\n/gi, '\n').replace(/\\([,;:\\])/g, '$1');
const vSplit = s => s.split(/(?<!\\);/);

function normBday(s) {
  s = String(s || '').trim();
  if (!s) return '';
  let y = 2000, m, d, x;
  if ((x = s.match(/^(\d{4})-?(\d{2})-?(\d{2})/))) { y = +x[1]; m = +x[2]; d = +x[3]; }
  else if ((x = s.match(/^--(\d{2})-?(\d{2})/))) { m = +x[1]; d = +x[2]; }
  else if ((x = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/))) { m = +x[1]; d = +x[2]; if (x[3]) y = x[3].length === 2 ? 1900 + +x[3] : +x[3]; }
  else { const t = new Date(s); if (isNaN(t)) return ''; y = t.getFullYear(); m = t.getMonth() + 1; d = t.getDate(); }
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return '';
  if (y < 1900) y = 2000; // iPhone saves "no year" birthdays as 1604
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function parseVCF(text) {
  const raw = text.replace(/\r\n?/g, '\n').split('\n');
  const lines = [];
  for (const l of raw) {
    const prev = lines[lines.length - 1];
    if (/^[ \t]/.test(l) && prev !== undefined) lines[lines.length - 1] = prev + l.slice(1);
    else if (prev !== undefined && /QUOTED-PRINTABLE/i.test(prev.split(':')[0]) && prev.endsWith('=')) lines[lines.length - 1] = prev.slice(0, -1) + l;
    else lines.push(l);
  }
  const out = [];
  let cur = null;
  for (const line of lines) {
    if (/^BEGIN:VCARD/i.test(line)) { cur = { emails: [], phones: [], urls: [], cats: [] }; continue; }
    if (/^END:VCARD/i.test(line)) { if (cur) out.push(cur); cur = null; continue; }
    if (!cur) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const head = line.slice(0, i), parts = head.split(';');
    const key = parts[0].split('.').pop().toUpperCase();
    let val = line.slice(i + 1);
    if (/ENCODING=QUOTED-PRINTABLE/i.test(head)) val = decodeQP(val);
    switch (key) {
      case 'FN': cur.name = vUnescape(val); break;
      case 'N': { const [last, first, middle] = vSplit(val).map(vUnescape); Object.assign(cur, { first, middle, last }); break; }
      case 'ORG': cur.company = vUnescape(vSplit(val)[0] || ''); break;
      case 'TITLE': cur.role = vUnescape(val); break;
      case 'EMAIL': cur.emails.push(vUnescape(val)); break;
      case 'TEL': cur.phones.push(vUnescape(val).replace(/^tel:/i, '')); break;
      case 'NOTE': cur.note = vUnescape(val); break;
      case 'BDAY': cur.bday = val; break;
      case 'ADR': if (!cur.city) cur.city = vUnescape(vSplit(val)[3] || ''); break;
      case 'URL': cur.urls.push(vUnescape(val)); break;
      case 'CATEGORIES': cur.cats.push(...vUnescape(val).split(',')); break;
    }
  }
  return out;
}

function parseCSVRows(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split('\n')[0];
  const delim = (first.match(/\t/g) || []).length > (first.match(/,/g) || []).length ? '\t' : (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ';' : ',';
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
    else if (ch === '"') q = true;
    else if (ch === delim) { row.push(f); f = ''; }
    else if (ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (ch !== '\r') f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}

/* Works with Google Contacts CSV, Outlook CSV, FRM's own export, and most generic spreadsheets. */
function parseCSV(text) {
  const rows = parseCSVRows(text);
  if (rows.length < 2) return [];
  const h = rows[0].map(x => x.trim().toLowerCase());
  const col = test => h.findIndex(test);
  const cols = test => h.map((x, i) => (test(x) ? i : -1)).filter(i => i >= 0);
  const notMeta = x => !/type|label|display|kind/.test(x);
  const ix = {
    name: col(x => ['name', 'full name', 'display name', 'fn', 'contact name'].includes(x)),
    first: col(x => ['first name', 'given name', 'first'].includes(x)),
    middle: col(x => ['middle name', 'additional name'].includes(x)),
    last: col(x => ['last name', 'family name', 'surname', 'last'].includes(x)),
    company: col(x => ['company', 'organization', 'organization name', 'organization 1 - name', 'org', 'employer'].includes(x)),
    role: col(x => ['job title', 'organization title', 'organization 1 - title', 'role', 'position'].includes(x)),
    note: col(x => ['notes', 'note', 'about', 'comments'].includes(x)),
    bday: col(x => x.includes('birthday') || x === 'bday'),
    howMet: col(x => x === 'howmet' || x === 'how you met' || x === 'how we met'),
    offers: col(x => x === 'offers' || x === 'can help with'),
    needs: col(x => x === 'needs' || x === 'looking for'),
  };
  const emailCols = cols(x => /e-?mail/.test(x) && notMeta(x));
  const phoneCols = cols(x => /phone|mobile|^tel/.test(x) && notMeta(x));
  const cityCols = cols(x => x.includes('city') || x === 'location');
  const urlCols = cols(x => (x.includes('website') || x === 'link' || x === 'url') && notMeta(x));
  const catCols = cols(x => ['labels', 'group membership', 'tags', 'categories', 'groups'].includes(x));
  const get = (r, i) => (i >= 0 ? (r[i] || '').trim() : '');
  const multi = (r, list) => list.flatMap(i => get(r, i).split(/\s*:::\s*/)).filter(Boolean);
  return rows.slice(1).map(r => ({
    name: get(r, ix.name), first: get(r, ix.first), middle: get(r, ix.middle), last: get(r, ix.last),
    company: get(r, ix.company), role: get(r, ix.role), note: get(r, ix.note), bday: get(r, ix.bday),
    emails: multi(r, emailCols), phones: multi(r, phoneCols), city: cityCols.map(i => get(r, i)).find(Boolean) || '',
    urls: multi(r, urlCols), cats: catCols.flatMap(i => get(r, i).split(/\s*:::\s*|,|;/)),
    howMet: get(r, ix.howMet), offers: get(r, ix.offers), needs: get(r, ix.needs),
  }));
}

function cleanLabels(cats) {
  return splitList((cats || []).map(c => c.trim()).filter(c => c && !c.startsWith('*') && !/^(my ?contacts|starred|imported on .*)$/i.test(c)).join(','));
}

function toCandidate(r) {
  const emails = uniq((r.emails || []).map(e => e.trim()).filter(e => e.includes('@')));
  const phones = uniq((r.phones || []).map(p => p.trim()).filter(p => /\d{3}/.test(p)));
  let name = (r.name || '').replace(/\s+/g, ' ').trim();
  if (!name) name = [r.first, r.middle, r.last].filter(Boolean).join(' ').trim();
  if (!name) name = (r.company || '').trim() || emails[0] || phones[0] || '';
  if (!name) return null;
  let about = (r.note || '').trim();
  const extra = [...emails.slice(1), ...phones.slice(1)];
  if (extra.length) about = [about, `Also: ${extra.join(', ')}`].filter(Boolean).join('\n\n');
  return {
    name, company: (r.company || '').trim(), role: (r.role || '').trim(), email: emails[0] || '', phone: phones[0] || '',
    location: (r.city || '').trim(), link: (r.urls || []).find(Boolean) || '', birthday: normBday(r.bday), about,
    tags: cleanLabels(r.cats), offers: splitList(r.offers), needs: splitList(r.needs), howMet: (r.howMet || '').trim(),
    keys: uniq([...emails.map(e => 'e:' + e.toLowerCase()), ...phones.map(phoneKey).filter(Boolean).map(k => 'p:' + k)]),
    sel: true, match: null,
  };
}
const FILL = ['company', 'role', 'email', 'phone', 'location', 'link', 'birthday', 'howMet'];
function mergeInto(target, src) {
  FILL.forEach(k => { if (!target[k] && src[k]) target[k] = src[k]; });
  if (src.about && !(target.about || '').includes(src.about)) target.about = [target.about, src.about].filter(Boolean).join('\n\n');
  target.tags = mergeList(target.tags, src.tags);
  target.offers = mergeList(target.offers, src.offers);
  target.needs = mergeList(target.needs, src.needs);
}

/* ---------- import state + flow ---------- */
const imp = { step: 'choose', cands: [], noName: 0, dupes: 0, q: '', source: '', result: null };
const SHOW_MAX = 300;

function loadCandidates(raws, source) {
  const all = raws.map(toCandidate).filter(Boolean);
  // The same person can appear twice in one file (e.g. phone + email accounts): merge by email or phone.
  const out = [], byKey = new Map();
  for (const c of all) {
    const t = c.keys.map(k => byKey.get(k)).find(Boolean);
    if (t) { mergeInto(t, c); t.keys = uniq([...t.keys, ...c.keys]); } else out.push(c);
    c.keys.forEach(k => byKey.set(k, t || c));
  }
  // Match people already in FRM so they get updated instead of duplicated.
  const idx = new Map();
  db.contacts.forEach(c => {
    if (c.email) idx.set('e:' + c.email.toLowerCase(), c.id);
    const pk = phoneKey(c.phone); if (pk) idx.set('p:' + pk, c.id);
    const n = norm(c.name); if (n.includes(' ')) idx.set('n:' + n, c.id);
  });
  out.forEach(c => {
    const n = norm(c.name);
    c.match = c.keys.map(k => idx.get(k)).find(Boolean) || (n.includes(' ') ? idx.get('n:' + n) : null) || null;
    if (c.match && person(c.match) && person(c.match).archived) c.sel = false;
  });
  out.sort((a, b) => a.name.localeCompare(b.name));
  Object.assign(imp, { step: 'preview', kind: 'contacts', cands: out, noName: raws.length - all.length, dupes: all.length - out.length, q: '', source });
  location.hash = '#/import'; render();
}

async function readFiles(files) {
  if (typeof tryLinkedIn === 'function' && await tryLinkedIn(files)) return;
  const raws = [];
  for (const f of files) {
    const text = await f.text();
    if (/BEGIN:VCARD/i.test(text)) raws.push(...parseVCF(text));
    else raws.push(...parseCSV(text));
  }
  if (!raws.length) { toast('No contacts found in that file. Use a .vcf (vCard) or .csv file.'); return; }
  loadCandidates(raws, files.length === 1 ? files[0].name : `${files.length} files`);
}

const canPick = () => 'contacts' in navigator && 'ContactsManager' in window;
async function pickFromPhone() {
  try {
    const props = await navigator.contacts.getProperties();
    const want = ['name', 'email', 'tel', 'address'].filter(p => props.includes(p));
    const res = await navigator.contacts.select(want, { multiple: true });
    if (!res.length) return;
    loadCandidates(res.map(r => ({ name: (r.name || [])[0] || '', emails: r.email || [], phones: r.tel || [], city: ((r.address || [])[0] || {}).city || '', urls: [], cats: [] })), 'your phone');
  } catch (e) { toast('Could not open your contacts.'); }
}

function commitImport() {
  if (imp.kind === 'linkedin') { commitLinkedIn(); return; }
  let added = 0, merged = 0;
  const now = new Date().toISOString();
  imp.cands.filter(c => c.sel).forEach(c => {
    const { keys, sel, match, ...data } = c;
    const ex = match && person(match);
    if (ex) {
      mergeInto(ex, data);
      if (!ex.stage && !ex.archived) ex.needsReview = true; // no relationship set yet: sort them too
      ex.updatedAt = now; merged++;
    }
    else { newContact({ ...data, metOn: '', needsReview: true, source: 'import' }); added++; }
  });
  save();
  imp.result = { added, merged };
  imp.step = 'done'; imp.cands = [];
  render();
}

function filteredCands() {
  const q = norm(imp.q);
  return imp.cands.filter(c => !q || [c.name, c.company, c.email, c.phone, c.about].join(' ').toLowerCase().includes(q));
}
function drawImportList() {
  const el = $('#implist'); if (!el) return;
  const list = filteredCands();
  el.innerHTML = list.length ? list.slice(0, SHOW_MAX).map(c => {
    const i = imp.cands.indexOf(c), ex = c.match && person(c.match);
    return `<label class="item irow"><input type="checkbox" data-imp="${i}" ${c.sel ? 'checked' : ''}>
      <div class="grow"><div class="title">${esc(c.name)}</div>
        <div class="meta">${[roleLine(c), c.email || c.phone].filter(Boolean).map(esc).join(' · ') || '&nbsp;'}</div>
        <div>${c.kind === 'linkedin'
          ? `${c.linkedin.messages ? `<span class="pill offer">messaged ${c.linkedin.messages}×</span>` : ''}${ex ? `<span class="badge soon">${ex.archived ? 'hidden earlier' : `matches ${esc(ex.name)} (by ${c.matchHow})`}</span>` : ''}`
          : `${c.about ? '<span class="pill">has notes</span>' : ''}${c.birthday ? '<span class="pill">birthday</span>' : ''}${ex ? `<span class="badge soon">${ex.archived ? 'hidden earlier' : 'already in FRM: adds missing details'}</span>` : ''}`}</div></div></label>`;
  }).join('') + (list.length > SHOW_MAX ? `<div class="empty">Showing ${SHOW_MAX} of ${list.length}. Search to find others. “Select all” still covers all ${list.length}.</div>` : '')
    : '<div class="empty">No one matches.</div>';
  updateImportCount();
}
function updateImportCount() {
  const n = imp.cands.filter(c => c.sel).length;
  const b = $('#imp-go'); if (b) { b.textContent = `Import ${n} ${imp.kind === 'linkedin' ? 'connection' : 'contact'}${n === 1 ? '' : 's'}`; b.disabled = !n; }
}

window.FRM_VIEWS.import = function viewImport() {
  if (imp.step === 'done' && typeof lastView === 'string' && lastView !== 'import/') { imp.step = 'choose'; imp.result = null; }
  if (imp.step === 'preview' && imp.cands.length && imp.kind === 'linkedin') {
    const already = imp.cands.filter(c => c.match).length, fresh = imp.cands.length - already, talked = imp.cands.filter(c => c.linkedin.messages).length;
    return `<p class="sub" style="margin-bottom:12px"><a href="#/import" data-act="imp-reset">← Choose a different file</a></p>
      <div class="page-head"><div><h1>Import LinkedIn connections</h1>
        <p class="sub">Found <b>${imp.cands.length}</b> ${plural(imp.cands.length, 'connection', 'connections')}.${imp.withMessages ? ` You've messaged ${talked} of them.` : ''}${imp.dupes ? ` ${imp.dupes} ${plural(imp.dupes, 'duplicate was', 'duplicates were')} combined.` : ''}</p></div></div>
      <div class="card" style="padding:14px 16px;margin-bottom:12px"><ul class="sub" style="margin:0;padding-left:18px">
        <li><b>${already}</b> ${plural(already, 'is', 'are')} already in FRM: ${plural(already, 'they get', 'they get')} their LinkedIn profile, job and connection date added. Check the matches below.</li>
        <li><b>${fresh}</b> ${plural(fresh, 'comes', 'come')} in as <b>Just a connection</b>: no reminders and kept out of your main list, but searchable and used for intro ideas. You can review them afterwards.</li></ul></div>
      <div class="toolbar"><input type="search" id="impq" placeholder="Search…" value="${esc(imp.q)}" aria-label="Search connections">
        <button class="btn small" data-act="imp-all">Select all</button><button class="btn small" data-act="imp-none">Select none</button></div>
      <div class="card list" id="implist"></div>
      <div class="sticky-bar"><button class="btn primary" id="imp-go" data-act="imp-go">Import</button></div>`;
  }
  if (imp.step === 'preview' && imp.cands.length) {
    const already = imp.cands.filter(c => c.match).length;
    return `<p class="sub" style="margin-bottom:12px"><a href="#/import" data-act="imp-reset">← Choose a different file</a></p>
      <div class="page-head"><div><h1>Import contacts</h1>
        <p class="sub">Found <b>${imp.cands.length}</b> ${plural(imp.cands.length, 'person', 'people')} in ${esc(imp.source)}.${already ? ` ${already} ${already === 1 ? 'is' : 'are'} already in FRM and will just get any missing details.` : ''}${imp.dupes ? ` ${imp.dupes} ${plural(imp.dupes, 'duplicate was', 'duplicates were')} combined.` : ''}${imp.noName ? ` ${imp.noName} ${plural(imp.noName, 'entry', 'entries')} with no name, email or phone ${imp.noName === 1 ? 'was' : 'were'} left out.` : ''}</p></div></div>
      <p class="sub" style="margin-bottom:12px">Untick anyone you don't want in FRM (old coworkers, plumbers, your dentist's office…). You'll sort the rest next, a few at a time.</p>
      <div class="toolbar"><input type="search" id="impq" placeholder="Search…" value="${esc(imp.q)}" aria-label="Search contacts to import">
        <button class="btn small" data-act="imp-all">Select all</button><button class="btn small" data-act="imp-none">Select none</button></div>
      <div class="card list" id="implist"></div>
      <div class="sticky-bar"><button class="btn primary" id="imp-go" data-act="imp-go">Import</button></div>`;
  }
  if (imp.step === 'done' && imp.result && imp.result.kind === 'linkedin') {
    const { added, merged, messaged } = imp.result;
    return `<div class="card hero-empty"><h2>Added ${added} LinkedIn ${plural(added, 'connection', 'connections')}</h2>
      <p>${merged ? `${merged} ${plural(merged, 'person', 'people')} already in FRM got their LinkedIn details. ` : ''}The new ones are filed as <b>Just a connection</b>, so your main list and reminders stay focused on people you actually keep up with.${messaged ? ` You've messaged ${messaged} of them; they come first when you review.` : ''}</p>
      <div class="btn-row" style="justify-content:center"><a class="btn primary" href="#/sort/linkedin">Review connections</a><a class="btn" href="#/linkedin">LinkedIn overview</a></div></div>`;
  }
  if (imp.step === 'done' && imp.result) {
    const { added, merged } = imp.result;
    return `<div class="card hero-empty"><h2>Imported ${added} ${added === 1 ? 'person' : 'people'}</h2>
      <p>${merged ? `${merged} ${plural(merged, 'person', 'people')} already in FRM got any missing details filled in. ` : ''}Next, go through them and tell FRM what each relationship is and how often you want to catch up. It goes a few at a time, and you can stop whenever you like.</p>
      <div class="btn-row" style="justify-content:center"><a class="btn primary" href="#/sort">Start sorting</a><a class="btn" href="#/today">Later</a></div></div>`;
  }
  return `<div class="page-head"><div><h1>Import contacts</h1><p class="sub">Bring in the people from your phone or email. Notes, birthdays, companies and job titles come along too.</p></div></div>
    <div class="card" style="padding:16px">
      <div class="btn-row">
        <label class="btn primary" style="margin:0;color:var(--on-navy)">Choose a contacts file<input type="file" id="impfile" accept=".vcf,.vcard,.csv,.txt,.zip,text/vcard,text/x-vcard,text/csv,application/zip" multiple hidden></label>
        ${canPick() ? '<button class="btn" data-act="imp-pick">Pick from this phone</button>' : ''}
      </div>
      <p class="sub" style="margin-top:10px">Works with .vcf (vCard) files from iPhone, Mac and Google, .csv files from Google, Outlook and spreadsheets, and LinkedIn's data export (.zip or Connections.csv). The file is read on this device.</p>
    </div>
    <section class="section"><h2>How to get your contacts file</h2><div class="card list">
      <details class="item help"><summary><b>iPhone</b></summary><ol>
        <li>Open the <b>Contacts</b> app and tap <b>Lists</b> (top left).</li>
        <li>Press and hold <b>All Contacts</b> (or one of your lists), then tap <b>Export</b>.</li>
        <li>Tap <b>Save to Files</b>. Then come back here, tap <b>Choose a contacts file</b> and pick it.</li></ol>
        <p class="sub">On an older iPhone: go to icloud.com/contacts on a computer, select all, and choose <b>Export vCard</b>.</p></details>
      <details class="item help"><summary><b>Google / Gmail / Android</b></summary><ol>
        <li>Go to <b>contacts.google.com</b> and click <b>Export</b> (left side, or the ⋮ menu).</li>
        <li>Choose <b>vCard</b> or <b>Google CSV</b> and export.</li>
        <li>Choose that file here.</li></ol>${canPick() ? '' : '<p class="sub">On an Android phone in Chrome you may also see a <b>Pick from this phone</b> button above.</p>'}</details>
      <details class="item help"><summary><b>Mac</b></summary><ol>
        <li>Open <b>Contacts</b>, click any contact, press <b>⌘A</b> to select everyone.</li>
        <li><b>File → Export → Export vCard</b>, then choose that file here.</li></ol></details>
      <details class="item help"><summary><b>LinkedIn connections</b></summary><ol>
        <li>On LinkedIn, open <b>Settings → Data privacy → Get a copy of your data</b>.</li>
        <li>Choose <b>Want something in particular?</b>, tick <b>Connections</b> (and <b>Messages</b> so FRM knows who you've actually talked to), then <b>Request archive</b>.</li>
        <li>When LinkedIn emails you, download the <b>.zip</b> and choose it here.</li></ol>
        <p class="sub">Connections come in quietly as <b>Just a connection</b> and are matched to people you already have. <a href="#/linkedin">More about LinkedIn in FRM</a>.</p></details>
      <details class="item help"><summary><b>Outlook</b></summary><ol>
        <li>In Outlook on the web go to <b>People</b>, then <b>Manage contacts → Export contacts</b>.</li>
        <li>Choose that .csv file here.</li></ol></details>
    </div></section>`;
};

/* ---------- sorting, a round at a time ---------- */
const RHYTHMS = [[1, 'Daily'], [7, 'Weekly'], [30, 'Monthly'], [90, 'Every 3 months'], [365, 'Yearly'], [-1, 'Big life moments'], [0, 'No reminders']];
const SORT_SIZES = [10, 25, 50];
const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } };
const sortS = { mode: 'contacts', started: false, size: +(lsGet('frm.sortSize') || 25), history: [], skipped: new Set(), current: null, draft: null, sortedThisRound: 0 };

const toSort = () => (sortS.mode === 'linkedin' ? liToReview() : db.contacts.filter(c => c.needsReview && !c.archived));
function sortQueue() {
  const q = toSort().filter(c => !sortS.skipped.has(c.id));
  if (sortS.mode === 'linkedin') return q.sort((a, b) => (b.linkedin.messages || 0) - (a.linkedin.messages || 0) || (b.linkedin.lastMessaged || '').localeCompare(a.linkedin.lastMessaged || '') || (b.linkedin.connectedOn || '').localeCompare(a.linkedin.connectedOn || '') || a.name.localeCompare(b.name));
  return q.sort((a, b) => a.name.localeCompare(b.name));
}
function currentSortContact() {
  let c = sortS.current && person(sortS.current);
  if (!c) { c = sortQueue()[0] || null; sortS.current = c ? c.id : null; sortS.draft = null; }
  if (c && (!sortS.draft || sortS.draft.id !== c.id)) {
    sortS.draft = {
      id: c.id, stage: c.archived ? 'hide' : (c.stage || ''), cadence: c.stage && c.stage !== 'connection' ? (c.cadence || 0) : null, rhythmTouched: false,
      about: c.about || '', howMet: c.howMet || '', tags: (c.tags || []).join(', '), offers: (c.offers || []).join(', '), needs: (c.needs || []).join(', '),
      remove: !!(c.linkedin && c.linkedin.remove),
    };
  }
  return c;
}

window.FRM_VIEWS.sort = function viewSort(id) {
  const mode = id === 'linkedin' ? 'linkedin' : 'contacts';
  if (mode !== sortS.mode) Object.assign(sortS, { mode, started: false, history: [], skipped: new Set(), current: null, draft: null, sortedThisRound: 0 });
  const left = toSort().length;
  const li = mode === 'linkedin';
  if (!sortS.started && li) {
    if (!left) return `<div class="card hero-empty"><h2>All connections reviewed</h2><p>Nothing waiting. New connections show up here after you update from LinkedIn.</p>
      <div class="btn-row" style="justify-content:center"><a class="btn primary" href="#/linkedin">LinkedIn overview</a></div></div>`;
    return `<div class="card hero-empty"><h2>${left} LinkedIn ${plural(left, 'connection', 'connections')} to review</h2>
      <p>For each one: leave them as <b>Just a connection</b> (already picked; just press Save), say you actually know them by picking a relationship, or tick <b>remove on LinkedIn</b>. People you've messaged come first. Progress saves after every person.</p>
      <p class="sub" style="margin-bottom:10px">How many per round?</p>
      <div class="btn-row" style="justify-content:center">${SORT_SIZES.map(n => `<button class="btn${n === sortS.size ? ' primary' : ''}" data-act="sort-start" data-n="${n}">${n} at a time</button>`).join('')}</div></div>`;
  }
  if (!sortS.started) {
    if (!left) return `<div class="card hero-empty"><h2>Everyone's sorted</h2><p>No one is waiting to be sorted. Import more contacts any time.</p>
      <div class="btn-row" style="justify-content:center"><a class="btn primary" href="#/people">See people</a><a class="btn" href="#/import">Import contacts</a></div></div>`;
    return `<div class="card hero-empty"><h2>${left} ${left === 1 ? 'person' : 'people'} to sort</h2>
      <p>For each person, pick what kind of relationship it is and how often you'd like to catch up. FRM uses that to remind you who to reach out to. Go a round at a time and take a break whenever you like. Your progress is saved after every person.</p>
      <p class="sub" style="margin-bottom:10px">How many per round?</p>
      <div class="btn-row" style="justify-content:center">${SORT_SIZES.map(n => `<button class="btn${n === sortS.size ? ' primary' : ''}" data-act="sort-start" data-n="${n}">${n} at a time</button>`).join('')}</div></div>`;
  }
  if (sortS.history.length >= sortS.size) {
    return `<div class="card hero-empty"><h2>Round done 🎉</h2><p>You sorted ${sortS.sortedThisRound} ${sortS.sortedThisRound === 1 ? 'person' : 'people'} this round.${left ? ` ${left} left.` : ''}</p>
      <div class="btn-row" style="justify-content:center">${left ? `<button class="btn primary" data-act="sort-continue">Keep going (${Math.min(sortS.size, left)} more)</button>` : ''}<button class="btn" data-act="sort-break">Take a break</button></div></div>`;
  }
  const c = currentSortContact();
  if (!c) {
    if (sortS.skipped.size && left) return `<div class="card hero-empty"><h2>Only skipped people left</h2><p>You skipped ${left} ${left === 1 ? 'person' : 'people'}. Go through them again, or leave them for another day.</p>
      <div class="btn-row" style="justify-content:center"><button class="btn primary" data-act="sort-retry">Go through skipped</button><button class="btn" data-act="sort-break">Take a break</button></div></div>`;
    sortS.started = false;
    if (li) return `<div class="card hero-empty"><h2>All connections reviewed 🎉</h2><p>${liToRemove().length ? `${liToRemove().length} marked to remove on LinkedIn.` : ''}</p>
      <div class="btn-row" style="justify-content:center"><a class="btn primary" href="#/linkedin">LinkedIn overview</a></div></div>`;
    return `<div class="card hero-empty"><h2>All sorted 🎉</h2><p>Everyone you imported has a place now. Check <b>Today</b> for who to reach out to.</p>
      <div class="btn-row" style="justify-content:center"><a class="btn primary" href="#/today">Go to Today</a><a class="btn" href="#/people">See people</a></div></div>`;
  }
  const d = sortS.draft;
  const n = sortS.history.length + 1;
  const pct = Math.round((sortS.history.length / sortS.size) * 100);
  const rhythm = d.cadence === null ? (STAGE_RHYTHM[d.stage] ?? null) : d.cadence;
  const contact = [c.email, c.phone, c.location].filter(Boolean).map(esc).join(' · ');
  return `<div class="sort-top"><div class="progress" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div>
      <div class="sub">${n} of ${Math.min(sortS.size, sortS.history.length + left)} this round · ${left} left to ${li ? 'review' : 'sort'}</div></div>
    <div class="card sort-card">
      <div class="profile">${avatar(c, true)}<div class="grow"><h2>${esc(c.name)}</h2>
        ${c.linkedin && c.role === c.linkedin.position && c.company === c.linkedin.company ? '' : `<p class="sub">${esc(roleLine(c))}</p>`}${contact ? `<p class="sub">${contact}</p>` : ''}
        ${c.birthday ? `<p class="sub">Birthday: ${esc(new Date(c.birthday + 'T00:00').toLocaleDateString(undefined, { month: 'long', day: 'numeric' }))}</p>` : ''}
        ${c.linkedin ? `<p class="sub">LinkedIn: ${liSummary(c)}</p><p class="sub">${liProfileLink(c)}</p>` : ''}</div></div>
      <h3 class="q">What kind of relationship is this?</h3>
      <div class="choices">${STAGES.map(([v, l, h], i) => `<button type="button" class="choice${d.stage === v ? ' on' : ''}" data-act="sort-stage" data-v="${v}" aria-pressed="${d.stage === v}"><b>${esc(l)}</b><small>${esc(h)}</small><kbd>${i + 1}</kbd></button>`).join('')}
        <button type="button" class="choice muted${d.stage === 'hide' ? ' on' : ''}" data-act="sort-stage" data-v="hide" aria-pressed="${d.stage === 'hide'}"><b>Don't keep track</b><small>Hide them from FRM</small><kbd>0</kbd></button></div>
      ${c.linkedin ? `<label class="radio" style="margin-top:14px"><input type="checkbox" data-draft-check="remove" ${d.remove ? 'checked' : ''}> <span><b>Remove this connection on LinkedIn</b><br><span class="hint">Adds them to your removal checklist on the LinkedIn page.</span></span></label>` : ''}
      ${d.stage === 'hide' ? '' : `
      ${d.stage === 'connection' ? '' : `<h3 class="q">How often do you want to catch up?</h3>`}
      <div class="choices chips"${d.stage === 'connection' ? ' hidden' : ''}>${RHYTHMS.map(([v, l]) => `<button type="button" class="choice${rhythm === v ? ' on' : ''}" data-act="sort-rhythm" data-v="${v}" aria-pressed="${rhythm === v}">${esc(l)}</button>`).join('')}</div>
      <label>Notes${c.about ? ' <span class="hint">(from your contacts)</span>' : ''}<textarea data-draft="about" rows="3" placeholder="Anything worth remembering about them…">${esc(d.about)}</textarea></label>
      <details class="more"><summary>More details (optional)</summary>
        <label>How you met<input data-draft="howMet" value="${esc(d.howMet)}" placeholder="e.g. college, work, Sarah's wedding"></label>
        <label>Tags<input data-draft="tags" value="${esc(d.tags)}" placeholder="e.g. family, college, Houston"></label>
        <label>Can help others with<input data-draft="offers" value="${esc(d.offers)}" placeholder="e.g. marketing, real estate"></label>
        <label>Looking for<input data-draft="needs" value="${esc(d.needs)}" placeholder="e.g. a new job, a co-founder"></label>
      </details>`}
      <div class="sort-actions">
        <button class="btn ghost" data-act="sort-back" ${sortS.history.length ? '' : 'disabled'}>← Back</button>
        <button class="btn" data-act="sort-skip">Skip for now</button>
        <button class="btn primary" data-act="sort-save">Save &amp; next</button>
      </div>
      <p class="sub keyhint">Keys: 1–${STAGES.length} pick a relationship, 0 hide, Enter save, S skip.</p>
    </div>
    <p style="text-align:center;margin-top:16px"><button class="btn ghost" data-act="sort-break">Take a break</button></p>`;
};

function sortSave() {
  const c = currentSortContact(); if (!c) return;
  const d = sortS.draft;
  if (!d.stage) { toast('Pick what kind of relationship this is (or Skip).'); return; }
  if (c.linkedin) { c.linkedin.reviewed = true; c.linkedin.remove = !!d.remove; }
  if (d.stage === 'hide') { c.archived = true; }
  else {
    Object.assign(c, {
      archived: false, stage: d.stage, cadence: d.stage === 'connection' ? 0 : d.cadence === null ? STAGE_RHYTHM[d.stage] : d.cadence,
      about: d.about.trim(), howMet: d.howMet.trim(), tags: splitList(d.tags), offers: splitList(d.offers), needs: splitList(d.needs),
    });
  }
  const first = !sortS.history.includes(c.id);
  c.needsReview = false; c.updatedAt = new Date().toISOString();
  save();
  if (first) { sortS.history.push(c.id); sortS.sortedThisRound++; }
  sortS.skipped.delete(c.id);
  sortS.current = null; sortS.draft = null;
  if (d.stage === 'hide') toast(`${c.name} hidden. Find them under People → Hidden.`);
  render(); window.scrollTo(0, 0);
}
function sortSkip() {
  const c = currentSortContact(); if (!c) return;
  sortS.skipped.add(c.id);
  if (!sortS.history.includes(c.id)) sortS.history.push(c.id);
  sortS.current = null; sortS.draft = null; render(); window.scrollTo(0, 0);
}
function sortBack() {
  const last = sortS.history.pop(); if (!last) return;
  const c = person(last);
  if (c && !c.needsReview && !sortS.skipped.has(last)) sortS.sortedThisRound = Math.max(0, sortS.sortedThisRound - 1);
  sortS.skipped.delete(last);
  sortS.current = last; sortS.draft = null; render(); window.scrollTo(0, 0);
}
function sortBreak() {
  sortS.started = false; sortS.history = []; sortS.sortedThisRound = 0; sortS.current = null; sortS.draft = null;
  location.hash = sortS.mode === 'linkedin' ? '#/linkedin' : '#/today';
  toast(sortS.mode === 'linkedin' ? 'Progress saved. Pick up any time from the LinkedIn page.' : 'Progress saved. Pick up any time from Today.');
}

document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const d = el.dataset;
  switch (d.act) {
    case 'imp-pick': pickFromPhone(); break;
    case 'imp-reset': e.preventDefault(); imp.step = 'choose'; imp.cands = []; render(); break;
    case 'imp-all': filteredCands().forEach(c => { c.sel = true; }); drawImportList(); break;
    case 'imp-none': filteredCands().forEach(c => { c.sel = false; }); drawImportList(); break;
    case 'imp-go': commitImport(); break;
    case 'sort-start': sortS.size = +d.n; lsSet('frm.sortSize', d.n); sortS.started = true; sortS.history = []; sortS.sortedThisRound = 0; render(); break;
    case 'sort-continue': sortS.history = []; sortS.sortedThisRound = 0; sortS.current = null; render(); break;
    case 'sort-retry': sortS.skipped.clear(); sortS.current = null; render(); break;
    case 'sort-stage': {
      const dr = sortS.draft; if (!dr) break;
      dr.stage = d.v; if (!dr.rhythmTouched) dr.cadence = null; render(); break;
    }
    case 'sort-rhythm': if (sortS.draft) { sortS.draft.cadence = +d.v; sortS.draft.rhythmTouched = true; render(); } break;
    case 'sort-save': sortSave(); break;
    case 'sort-skip': sortSkip(); break;
    case 'sort-back': sortBack(); break;
    case 'sort-break': sortBreak(); break;
  }
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset && t.dataset.draft && sortS.draft) sortS.draft[t.dataset.draft] = t.value;
  if (t.id === 'impq') { imp.q = t.value; drawImportList(); }
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'impfile' && t.files.length) readFiles([...t.files]);
  if (t.dataset && t.dataset.imp !== undefined) { imp.cands[+t.dataset.imp].sel = t.checked; updateImportCount(); }
  if (t.dataset && t.dataset.draftCheck && sortS.draft) sortS.draft[t.dataset.draftCheck] = t.checked;
});
document.addEventListener('keydown', e => {
  if (!location.hash.startsWith('#/sort') || !sortS.started || !sortS.draft || document.querySelector('#modal[open]')) return;
  if (e.target.matches('input, textarea, select') || e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k >= '1' && k <= String(STAGES.length)) { sortS.draft.stage = STAGES[+k - 1][0]; if (!sortS.draft.rhythmTouched) sortS.draft.cadence = null; render(); }
  else if (k === '0') { sortS.draft.stage = 'hide'; render(); }
  else if (k === 'enter' && !e.target.closest('button')) { e.preventDefault(); sortSave(); }
  else if (k === 's') sortSkip();
});
