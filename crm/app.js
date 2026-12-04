'use strict';
/* FRM: a friend relationship manager. Data is saved in this browser (localStorage)
   and, once you sign in on the Data tab, synced across devices by sync.js. */

const KEY = 'kith.v1';
const TYPES = ['Coffee', 'Meal', 'Call', 'Video call', 'Event', 'Hangout', 'Meeting', 'Message', 'Other'];
const CADENCES = [[0, 'No reminders'], [1, 'Daily'], [7, 'Weekly'], [14, 'Every 2 weeks'], [30, 'Monthly'], [60, 'Every 2 months'], [90, 'Every 3 months'], [180, 'Every 6 months'], [365, 'Yearly'], [-1, 'Big life moments only']];
/* What kind of relationship it is, with the catch-up rhythm suggested for each. */
const STAGES = [
  ['new-friend', 'New friendship', 'Someone you recently clicked with'],
  ['new-contact', 'New contact', 'Just met; not sure where it goes'],
  ['develop', 'Want to develop', 'Someone you want to get closer to'],
  ['maintain', 'Maintain', 'Solid already; keep it that way'],
  ['slow', 'Let it slow down', 'Fine to drift; check in now and then'],
  ['connection', 'Just a connection', 'Good to know; no reminders'],
];
const STAGE_RHYTHM = { 'new-friend': 7, 'new-contact': 30, develop: 30, maintain: 90, slow: 365, connection: 0 };
const isConnection = c => c.stage === 'connection';
const myPeople = () => db.contacts.filter(c => !c.archived && !isConnection(c));
const stageLabel = v => (STAGES.find(s => s[0] === v) || [])[1] || '';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const norm = s => String(s || '').toLowerCase().trim();

/* ---------- storage ---------- */
function blank() { return { version: 1, contacts: [], interactions: [], followups: [], events: [], intros: [], dismissed: [], lastExport: null }; }
function load() {
  try { const raw = localStorage.getItem(KEY); if (raw) return Object.assign(blank(), JSON.parse(raw)); } catch (e) { /* fall through */ }
  return blank();
}
let db = load();
function save() {
  let ok = true;
  try { localStorage.setItem(KEY, JSON.stringify(db)); }
  catch (e) { ok = false; toast('Could not save on this device. Export a backup from the Data tab.'); }
  if (typeof onLocalSave === 'function') onLocalSave();
  return ok;
}
const signedIn = () => typeof isSignedIn === 'function' && isSignedIn();
try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) { /* optional */ }

/* ---------- dates ---------- */
function isoLocal(d = new Date()) { return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
const todayISO = () => isoLocal();
function addDays(iso, n) { const d = new Date(iso + 'T00:00'); d.setDate(d.getDate() + n); return isoLocal(d); }
function diffDays(a, b) { return Math.round((new Date(b + 'T00:00') - new Date(a + 'T00:00')) / 86400000); }
function fmtDate(iso) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00');
  const opts = { month: 'short', day: 'numeric' };
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString(undefined, opts);
}
function rel(iso) {
  if (!iso) return '';
  const n = diffDays(iso, todayISO());
  if (n === 0) return 'today';
  if (n === 1) return 'yesterday';
  if (n === -1) return 'tomorrow';
  if (n < 0) return `in ${-n} days`;
  if (n < 60) return `${n} days ago`;
  if (n < 730) return `${Math.round(n / 30)} months ago`;
  return `${Math.round(n / 365)} years ago`;
}

/* ---------- helpers over the data ---------- */
const splitList = s => { const out = []; String(s || '').split(',').map(x => x.trim()).filter(Boolean).forEach(x => { if (!out.some(o => norm(o) === norm(x))) out.push(x); }); return out; };
const mergeList = (a, b) => splitList([...(a || []), ...(b || [])].join(','));
const person = id => db.contacts.find(c => c.id === id);
const active = () => db.contacts.filter(c => !c.archived);
const nameOf = id => (person(id) || {}).name || 'Someone (deleted)';
const firstName = c => (c.name || '').split(/\s+/)[0];
const initials = name => (name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('');
const byDateDesc = (a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || '');
const interactionsOf = id => db.interactions.filter(i => i.contactIds.includes(id)).sort(byDateDesc);
const openFollowups = id => db.followups.filter(f => !f.done && (!id || f.contactId === id)).sort((a, b) => (a.due || '9').localeCompare(b.due || '9'));
const pairKey = (a, b) => [a, b].sort().join('|');
function lastContact(c) { const i = interactionsOf(c.id)[0]; return i ? i.date : (c.metOn || (c.createdAt || '').slice(0, 10)); }
function reconnectOverdue(c) { if (!(c.cadence > 0)) return null; const over = diffDays(addDays(lastContact(c), c.cadence), todayISO()); return over >= 0 ? over : null; }
function nextBirthday(c) {
  if (!c.birthday) return null;
  const md = c.birthday.slice(-5), t = todayISO(), y = +t.slice(0, 4);
  const iso = `${y}-${md}`;
  return iso >= t ? iso : `${y + 1}-${md}`;
}
function roleLine(c) { return [c.role, c.company].filter(Boolean).join(' at '); }

function termMatch(a, b) {
  a = norm(a); b = norm(b);
  if (!a || !b) return false;
  return a === b || (a.length > 3 && b.includes(a)) || (b.length > 3 && a.includes(b));
}
/* Who can help whom: someone's "can help with" matches another's "looking for". */
function introSuggestions(onlyIds) {
  const pool = onlyIds ? active().filter(c => onlyIds.includes(c.id)) : active();
  const made = new Set(db.intros.map(i => pairKey(i.aId, i.bId)));
  const dismissed = new Set(db.dismissed || []);
  const givers = pool.filter(c => (c.offers || []).length), takers = pool.filter(c => (c.needs || []).length);
  const found = new Map();
  for (const g of givers) for (const t of takers) {
    if (g === t) continue;
    const key = pairKey(g.id, t.id);
    if (made.has(key) || dismissed.has(key)) continue;
    g.offers.forEach(o => t.needs.forEach(n => {
      if (!termMatch(o, n)) return;
      if (!found.has(key)) found.set(key, { a: g, b: t, key, reasons: [] });
      found.get(key).reasons.push(`${g.name} can help ${t.name} with “${n}”`);
    }));
  }
  const out = [...found.values()].map(s => {
    const shared = (s.a.tags || []).filter(t => (s.b.tags || []).some(u => norm(u) === norm(t)));
    return { ...s, shared, score: s.reasons.length * 2 + shared.length };
  });
  return out.sort((x, y) => y.score - x.score);
}

/* ---------- UI helpers ---------- */
let toastTimer;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600); }
const pills = (arr, cls = '') => (arr || []).map(x => `<span class="pill ${cls}">${esc(x)}</span>`).join('');
const avatar = (c, lg) => `<div class="avatar${lg ? ' lg' : ''}" aria-hidden="true">${esc(initials(c.name))}</div>`;
function dueBadge(due) {
  if (!due) return '';
  const n = diffDays(todayISO(), due);
  const cls = n < 0 ? 'late' : n <= 2 ? 'soon' : '';
  const txt = n < 0 ? `${-n}d late` : n === 0 ? 'today' : n === 1 ? 'tomorrow' : fmtDate(due);
  return `<span class="badge ${cls}">${txt}</span>`;
}
const opts = (list, sel) => list.map(([v, l]) => `<option value="${esc(v)}"${String(v) === String(sel) ? ' selected' : ''}>${esc(l)}</option>`).join('');

/* ---------- modal ---------- */
function modal(title, body, onSubmit, { submit = 'Save', setup } = {}) {
  const dlg = $('#modal');
  dlg.innerHTML = `<form class="modal-form">
    <header><h2>${esc(title)}</h2><button type="button" class="icon-btn" data-close aria-label="Close">×</button></header>
    <div class="modal-body">${body}</div>
    <footer><button type="button" class="btn ghost" data-close>Cancel</button><button type="submit" class="btn primary">${esc(submit)}</button></footer>
  </form>`;
  const form = $('form', dlg);
  $$('[data-close]', dlg).forEach(b => b.addEventListener('click', () => dlg.close()));
  form.addEventListener('submit', e => {
    e.preventDefault();
    if (onSubmit(form) === false) return;
    dlg.close(); save(); render();
  });
  if (setup) setup(form);
  dlg.showModal();
  const firstInput = $('input:not([type=hidden]), textarea', form);
  if (firstInput) firstInput.focus();
}

/* A type-ahead to pick existing people or add new ones by name. */
function personPicker(el, ids = [], { single = false, placeholder = 'Type a name…' } = {}) {
  let sel = ids.filter(person).map(id => ({ id }));
  el.innerHTML = `<div class="chips"></div><input type="text" autocomplete="off" placeholder="${esc(placeholder)}" aria-label="Person"><div class="sug"></div>`;
  const chips = $('.chips', el), inp = $('input', el), sug = $('.sug', el);
  let hl = 0;
  const label = s => s.id ? nameOf(s.id) : `${s.name} (new)`;
  function draw() {
    chips.innerHTML = sel.map((s, i) => `<span class="chip">${esc(label(s))}<button type="button" data-i="${i}" aria-label="Remove ${esc(label(s))}">×</button></span>`).join('');
    inp.style.display = single && sel.length ? 'none' : '';
  }
  function matches() {
    const q = norm(inp.value);
    if (!q) return [];
    return active().filter(c => norm(c.name).includes(q) && !sel.some(s => s.id === c.id))
      .sort((a, b) => norm(a.name).indexOf(q) - norm(b.name).indexOf(q)).slice(0, 6);
  }
  function showSug() {
    const q = inp.value.trim();
    const m = matches();
    const items = m.map(c => `<button type="button" data-id="${c.id}">${esc(c.name)} ${c.company ? `<small>· ${esc(c.company)}</small>` : ''}</button>`);
    if (q && !m.some(c => norm(c.name) === norm(q)) && !sel.some(s => s.name && norm(s.name) === norm(q))) items.push(`<button type="button" data-new="1">＋ Add “${esc(q)}” as a new person</button>`);
    hl = Math.min(hl, Math.max(items.length - 1, 0));
    sug.innerHTML = items.map((h, i) => i === hl ? h.replace('<button', '<button class="hl"') : h).join('');
  }
  function addExisting(id) { sel.push({ id }); inp.value = ''; hl = 0; draw(); showSug(); if (!single) inp.focus(); }
  function addNew(name) {
    const ex = db.contacts.find(c => norm(c.name) === norm(name));
    if (ex) { if (!sel.some(s => s.id === ex.id)) sel.push({ id: ex.id }); }
    else if (!sel.some(s => s.name && norm(s.name) === norm(name))) sel.push({ name });
    inp.value = ''; hl = 0; draw(); showSug();
  }
  chips.addEventListener('click', e => { const b = e.target.closest('button[data-i]'); if (b) { sel.splice(+b.dataset.i, 1); draw(); inp.focus(); } });
  sug.addEventListener('mousedown', e => e.preventDefault());
  sug.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.id) addExisting(b.dataset.id); else addNew(inp.value.trim());
  });
  inp.addEventListener('input', () => { hl = 0; showSug(); });
  inp.addEventListener('blur', () => setTimeout(() => { sug.innerHTML = ''; }, 100));
  inp.addEventListener('keydown', e => {
    const btns = $$('button', sug);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); hl = (hl + (e.key === 'ArrowDown' ? 1 : -1) + btns.length) % Math.max(btns.length, 1); showSug(); }
    else if (e.key === 'Enter') { if (inp.value.trim()) { e.preventDefault(); (btns[hl] || btns[0])?.click(); } }
    else if (e.key === 'Backspace' && !inp.value && sel.length) { sel.pop(); draw(); }
  });
  draw();
  return {
    /* Returns contact ids, creating any new people typed in. */
    resolve() {
      if (inp.value.trim()) addNew(inp.value.trim());
      return sel.map(s => {
        if (s.id) { const p = person(s.id); if (p && p.archived) { p.archived = false; p.needsReview = false; } return s.id; }
        const c = newContact({ name: s.name });
        return c.id;
      });
    },
    count() { return sel.length + (inp.value.trim() ? 1 : 0); },
  };
}

function newContact(fields) {
  const now = new Date().toISOString();
  const c = Object.assign({ id: uid(), name: '', role: '', company: '', email: '', phone: '', location: '', link: '', howMet: '', metOn: todayISO(), tags: [], offers: [], needs: [], birthday: '', cadence: 0, about: '', createdAt: now, updatedAt: now }, fields);
  db.contacts.push(c);
  return c;
}

/* ---------- forms ---------- */
function fuRow(text = '', due = addDays(todayISO(), 7)) {
  return `<div class="furow"><input name="fu_text" placeholder="e.g. Send them the article on X" value="${esc(text)}"><input type="date" name="fu_due" value="${esc(due)}" aria-label="Due date"><button type="button" class="icon-btn" data-rmfu aria-label="Remove follow-up">×</button></div>`;
}

function openLog({ ids = [], eventId = '', date = '', edit = null } = {}) {
  const it = edit ? db.interactions.find(i => i.id === edit) : null;
  if (it) { ids = it.contactIds; eventId = it.eventId || ''; date = it.date; }
  if (eventId && !date) date = (db.events.find(e => e.id === eventId) || {}).date || '';
  date = date || todayISO();
  const evs = [...db.events].sort(byDateDesc);
  let picker;
  const body = `
    <label>Who did you talk to?</label><div class="picker" id="lp"></div>
    <div class="row">
      <label>Date<input type="date" name="date" value="${esc(date)}" required></label>
      <label>Type<select name="type">${opts(TYPES.map(t => [t, t]), it ? it.type : (eventId ? 'Event' : 'Coffee'))}</select></label>
    </div>
    ${evs.length ? `<label>At an event?<select name="eventId"><option value="">No event</option>${opts(evs.map(e => [e.id, `${e.name} (${fmtDate(e.date)})`]), eventId)}</select></label>` : ''}
    <label>What did you talk about?<textarea name="notes" rows="6" placeholder="What they're working on, what they're stuck on, family/pet names, anything worth remembering…">${esc(it ? it.notes : '')}</textarea></label>
    ${it ? '' : `<details class="more"><summary>Learned something to help connect them? (optional)</summary>
      <label>They can help others with <span class="hint">(comma separated)</span><input name="offers" placeholder="e.g. fundraising, web design, real estate"></label>
      <label>They're looking for <span class="hint">(comma separated)</span><input name="needs" placeholder="e.g. a co-founder, a new job, investors"></label>
      <label>Tags<input name="tags" placeholder="e.g. founder, Houston, climbing"></label>
    </details>`}
    <fieldset><legend>Follow-ups</legend><div id="furows">${it ? '' : fuRow('', '')}</div>
      <button type="button" class="btn small ghost" id="addfu">＋ Add another</button></fieldset>`;
  modal(it ? 'Edit conversation' : 'Log a conversation', body, form => {
    if (!picker.count()) { toast('Add at least one person.'); $('#lp input').focus(); return false; }
    const contactIds = picker.resolve();
    const f = new FormData(form);
    const rec = it || { id: uid(), createdAt: new Date().toISOString() };
    Object.assign(rec, { contactIds, date: f.get('date'), type: f.get('type'), eventId: f.get('eventId') || '', notes: (f.get('notes') || '').trim() });
    if (!it) db.interactions.push(rec);
    if (rec.eventId) { const ev = db.events.find(e => e.id === rec.eventId); if (ev) ev.contactIds = mergeIds(ev.contactIds, contactIds); }
    if (!it) {
      const offers = splitList(f.get('offers')), needs = splitList(f.get('needs')), tags = splitList(f.get('tags'));
      contactIds.forEach(id => { const c = person(id); c.offers = mergeList(c.offers, offers); c.needs = mergeList(c.needs, needs); c.tags = mergeList(c.tags, tags); c.updatedAt = new Date().toISOString(); });
    }
    const texts = f.getAll('fu_text'), dues = f.getAll('fu_due');
    texts.forEach((t, i) => { if (t.trim()) contactIds.forEach(cid => db.followups.push({ id: uid(), contactId: cid, text: t.trim(), due: dues[i] || '', done: false, createdAt: new Date().toISOString() })); });
    toast(it ? 'Saved.' : `Logged with ${contactIds.map(nameOf).join(', ')}.`);
  }, {
    setup(form) {
      picker = personPicker($('#lp', form), ids);
      $('#addfu', form).addEventListener('click', () => $('#furows', form).insertAdjacentHTML('beforeend', fuRow()));
      $('#furows', form).addEventListener('click', e => { if (e.target.closest('[data-rmfu]')) e.target.closest('.furow').remove(); });
    },
  });
}
const mergeIds = (a, b) => [...new Set([...(a || []), ...(b || [])])];

function openPerson(id) {
  const c = id ? person(id) : null;
  const v = c || { name: '', metOn: todayISO(), tags: [], offers: [], needs: [], cadence: 0 };
  const body = `
    <label>Name<input name="name" required value="${esc(v.name)}" autocomplete="off"></label>
    <div class="row"><label>Role<input name="role" value="${esc(v.role)}" placeholder="e.g. Product designer"></label>
      <label>Company<input name="company" value="${esc(v.company)}"></label></div>
    <div class="row"><label>Email<input type="email" name="email" value="${esc(v.email)}"></label>
      <label>Phone<input type="tel" name="phone" value="${esc(v.phone)}"></label></div>
    <div class="row"><label>City<input name="location" value="${esc(v.location)}"></label>
      <label>LinkedIn / website<input name="link" value="${esc(v.link)}" placeholder="https://"></label></div>
    <div class="row"><label>How you met<input name="howMet" value="${esc(v.howMet)}" placeholder="e.g. Sarah's dinner party"></label>
      <label>Met on<input type="date" name="metOn" value="${esc(v.metOn)}"></label></div>
    <label>Can help others with <span class="hint">(comma separated)</span><input name="offers" value="${esc((v.offers || []).join(', '))}" placeholder="e.g. hiring engineers, marketing, intros to investors"></label>
    <label>Looking for <span class="hint">(comma separated)</span><input name="needs" value="${esc((v.needs || []).join(', '))}" placeholder="e.g. a new job, a designer, investors"></label>
    <label>Tags <span class="hint">(comma separated)</span><input name="tags" value="${esc((v.tags || []).join(', '))}" placeholder="e.g. friend, founder, run club"></label>
    <div class="row"><label>Relationship<select name="stage"><option value="">Not set</option>${opts(STAGES.map(x => [x[0], x[1]]), v.stage || '')}</select></label>
      <label>Catch up<select name="cadence">${opts(CADENCES, v.cadence || 0)}</select></label></div>
    <div class="row"><label>Birthday <span class="hint">(any year is fine)</span><input type="date" name="birthday" value="${esc(v.birthday)}"></label><span></span></div>
    <label>About them<textarea name="about" rows="4" placeholder="Partner's name, kids, pets, favorite food, what they care about…">${esc(v.about)}</textarea></label>`;
  modal(c ? `Edit ${c.name}` : 'Add a person', body, form => {
    const f = Object.fromEntries(new FormData(form));
    const data = {
      name: f.name.trim(), role: f.role.trim(), company: f.company.trim(), email: f.email.trim(), phone: f.phone.trim(),
      location: f.location.trim(), link: f.link.trim(), howMet: f.howMet.trim(), metOn: f.metOn, birthday: f.birthday,
      cadence: +f.cadence || 0, stage: f.stage || '', about: f.about.trim(), offers: splitList(f.offers), needs: splitList(f.needs), tags: splitList(f.tags),
      updatedAt: new Date().toISOString(),
    };
    if (data.stage) data.needsReview = false;
    if (c) Object.assign(c, data);
    else { const n = newContact(data); location.hash = `#/person/${n.id}`; }
    toast('Saved.');
  });
}

function openFollowup({ contactId = '', edit = null } = {}) {
  const fu = edit ? db.followups.find(f => f.id === edit) : null;
  let picker;
  modal(fu ? 'Edit follow-up' : 'Add a follow-up', `
    <label>For</label><div class="picker" id="fp"></div>
    <label>What to do<input name="text" required value="${esc(fu ? fu.text : '')}" placeholder="e.g. Intro them to my accountant"></label>
    <label>Due<input type="date" name="due" value="${esc(fu ? fu.due : addDays(todayISO(), 7))}"></label>`,
  form => {
    const ids = picker.resolve();
    const f = new FormData(form);
    const rec = fu || { id: uid(), done: false, createdAt: new Date().toISOString() };
    Object.assign(rec, { contactId: ids[0] || '', text: f.get('text').trim(), due: f.get('due') });
    if (!fu) db.followups.push(rec);
  }, { setup(form) { picker = personPicker($('#fp', form), [fu ? fu.contactId : contactId].filter(Boolean), { single: true, placeholder: 'Optional: who is this about?' }); } });
}

function openEvent(id) {
  const ev = id ? db.events.find(e => e.id === id) : null;
  let picker;
  modal(ev ? 'Edit event' : 'New event', `
    <label>Name<input name="name" required value="${esc(ev ? ev.name : '')}" placeholder="e.g. Founders dinner"></label>
    <div class="row"><label>Date<input type="date" name="date" required value="${esc(ev ? ev.date : todayISO())}"></label>
      <label>Where<input name="location" value="${esc(ev ? ev.location : '')}"></label></div>
    <label>Who's coming / who came</label><div class="picker" id="ep"></div>
    <label>Notes<textarea name="notes" rows="4" placeholder="Goals for the event, who should meet whom, what to prepare…">${esc(ev ? ev.notes : '')}</textarea></label>`,
  form => {
    const f = new FormData(form);
    const rec = ev || { id: uid(), createdAt: new Date().toISOString() };
    Object.assign(rec, { name: f.get('name').trim(), date: f.get('date'), location: f.get('location').trim(), notes: f.get('notes').trim(), contactIds: picker.resolve() });
    if (!ev) { db.events.push(rec); location.hash = `#/event/${rec.id}`; }
  }, { setup(form) { picker = personPicker($('#ep', form), ev ? ev.contactIds : []); } });
}

function openIntro({ aId = '', bId = '', reason = '' } = {}) {
  let pa, pb;
  modal('Record an introduction', `
    <label>Introduce</label><div class="picker" id="ia"></div>
    <label>To</label><div class="picker" id="ib"></div>
    <label>Why they should meet<textarea name="reason" rows="3">${esc(reason)}</textarea></label>
    <label>Date<input type="date" name="date" value="${todayISO()}"></label>`,
  form => {
    if (!pa.count() || !pb.count()) { toast('Pick both people.'); return false; }
    const a = pa.resolve()[0], b = pb.resolve()[0];
    if (a === b) { toast('Pick two different people.'); return false; }
    const f = new FormData(form);
    db.intros.push({ id: uid(), aId: a, bId: b, reason: f.get('reason').trim(), date: f.get('date'), status: 'made', createdAt: new Date().toISOString() });
    toast('Intro recorded. It shows up on both people.');
  }, { submit: 'Save intro', setup(form) { pa = personPicker($('#ia', form), [aId].filter(Boolean), { single: true }); pb = personPicker($('#ib', form), [bId].filter(Boolean), { single: true }); } });
}

function introMessage(intro) {
  const a = person(intro.aId), b = person(intro.bId);
  if (!a || !b) return '';
  const desc = c => { const r = roleLine(c); return r ? `${firstName(c)} is ${/^[aeiou]/i.test(r) ? 'an' : 'a'} ${r}.` : ''; };
  return `Hi ${firstName(a)} and ${firstName(b)},\n\nI wanted to connect you two. ${intro.reason || 'I think you would get a lot out of talking.'}\n\n${[desc(a), desc(b)].filter(Boolean).join(' ')}\n\nI'll let you two take it from here!`.replace(/\n\n\n+/g, '\n\n');
}

/* ---------- views ---------- */
function followupItem(f, showWho = true) {
  const c = person(f.contactId);
  return `<div class="item">
    <button class="check${f.done ? ' done' : ''}" data-act="fu-toggle" data-id="${f.id}" aria-label="${f.done ? 'Mark not done' : 'Mark done'}">${f.done ? '✓' : ''}</button>
    <div class="grow"><div class="${f.done ? 'struck' : ''}">${esc(f.text)}</div>
      ${showWho && c ? `<div class="meta"><a href="#/person/${c.id}">${esc(c.name)}</a></div>` : ''}</div>
    <div class="actions">${f.done ? '' : dueBadge(f.due)}<button class="icon-btn" data-act="fu-edit" data-id="${f.id}" aria-label="Edit">✎</button></div>
  </div>`;
}
function suggestionItem(s) {
  return `<div class="item"><div class="grow">
      <div class="title"><a class="title" href="#/person/${s.a.id}">${esc(s.a.name)}</a> ⇄ <a class="title" href="#/person/${s.b.id}">${esc(s.b.name)}</a></div>
      <div class="meta">${s.reasons.map(esc).join('<br>')}${s.shared.length ? `<br>Both: ${s.shared.map(esc).join(', ')}` : ''}</div></div>
    <div class="actions"><button class="btn small" data-act="intro-make" data-a="${s.a.id}" data-b="${s.b.id}" data-reason="${esc(s.reasons[0])}">Introduce</button>
      <button class="icon-btn" data-act="intro-dismiss" data-key="${esc(s.key)}" aria-label="Not a good match" title="Not a good match">×</button></div></div>`;
}

function viewToday() {
  if (!active().length) {
    return `<div class="card hero-empty">
      <h2>Remember everyone you meet</h2>
      <p>After you meet or catch up with someone, tap <b>Log a conversation</b>. Jot down what you talked about, what they can help with, what they're looking for, and anything to follow up on. FRM reminds you when to follow up and suggests who to introduce.</p>
      <div class="btn-row" style="justify-content:center"><a class="btn primary" href="#/import">Import your contacts</a><button class="btn" data-act="log">Log a conversation</button><button class="btn" data-act="sample">Try with sample people</button></div>
    </div>`;
  }
  const t = todayISO();
  const fus = openFollowups().filter(f => !f.due || f.due <= addDays(t, 7));
  const later = openFollowups().length - fus.length;
  const recon = active().map(c => ({ c, over: reconnectOverdue(c) })).filter(x => x.over !== null).sort((a, b) => b.over - a.over);
  const bdays = active().map(c => ({ c, d: nextBirthday(c) })).filter(x => x.d && diffDays(t, x.d) <= 30).sort((a, b) => a.d.localeCompare(b.d));
  const sugg = introSuggestions().slice(0, 4);
  const upcoming = db.events.filter(e => e.date >= t).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 3);
  const needBackup = !signedIn() && (!db.lastExport || diffDays(db.lastExport.slice(0, 10), t) > 14);
  const hour = new Date().getHours();
  return `
    <div class="page-head"><div><h1>Good ${hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'evening'}</h1>
      <p class="sub">${myPeople().length} people · ${openFollowups().length} open follow-ups</p></div></div>
    ${(() => { const n = db.contacts.filter(c => c.needsReview && !c.archived).length; return n ? `<div class="banner"><span><b>${n}</b> imported ${n === 1 ? 'contact is' : 'contacts are'} waiting to be sorted. Do a few at a time.</span><a class="btn small primary" href="#/sort">Continue sorting</a></div>` : ''; })()}
    ${needBackup ? `<div class="banner"><span>Your notes are only on this device. Sign in to sync and back them up automatically.</span><a class="btn small" href="#/settings">Turn on sync</a></div>` : ''}
    <section class="section"><h2>Follow-ups <span class="count">due this week</span></h2>
      <div class="card list">${fus.length ? fus.map(f => followupItem(f)).join('') : `<div class="empty">Nothing due. Nice.</div>`}
      ${later ? `<a class="item meta" href="#/people">＋ ${later} more later</a>` : ''}</div></section>
    ${recon.length ? `<section class="section"><h2>Reach out <span class="count">time to check in</span></h2><div class="card list">
      ${recon.slice(0, 8).map(({ c }) => `<div class="item">${avatar(c)}<div class="grow"><a class="title" href="#/person/${c.id}">${esc(c.name)}</a>
        <div class="meta">Last talked ${rel(lastContact(c))}${roleLine(c) ? ` · ${esc(roleLine(c))}` : ''}</div></div>
        <div class="actions"><button class="btn small" data-act="log" data-person="${c.id}">Log</button></div></div>`).join('')}</div></section>` : ''}
    ${bdays.length ? `<section class="section"><h2>Birthdays <span class="count">next 30 days</span></h2><div class="card list">
      ${bdays.map(({ c, d }) => `<div class="item">${avatar(c)}<div class="grow"><a class="title" href="#/person/${c.id}">${esc(c.name)}</a><div class="meta">${fmtDate(d)}</div></div><span class="badge ${d === t ? 'soon' : ''}">${d === t ? 'today 🎉' : rel(d)}</span></div>`).join('')}</div></section>` : ''}
    ${upcoming.length ? `<section class="section"><h2>Upcoming events</h2><div class="card list">
      ${upcoming.map(e => `<a class="item" href="#/event/${e.id}"><div class="grow"><div class="title">${esc(e.name)}</div><div class="meta">${fmtDate(e.date)}${e.location ? ` · ${esc(e.location)}` : ''} · ${(e.contactIds || []).length} people</div></div><span class="badge">${rel(e.date)}</span></a>`).join('')}</div></section>` : ''}
    <section class="section"><h2>People who could help each other</h2><div class="card list">
      ${sugg.length ? sugg.map(suggestionItem).join('') : `<div class="empty">Add what people <b>can help with</b> and what they're <b>looking for</b>, and matches show up here.</div>`}</div></section>`;
}

const peopleState = { q: '', tag: '', sort: 'recent', group: '' };
function viewPeople() {
  const tags = {};
  myPeople().forEach(c => (c.tags || []).forEach(t => { const k = norm(t); tags[k] = tags[k] || { label: t, n: 0 }; tags[k].n++; }));
  const tagList = Object.entries(tags).sort((a, b) => b[1].n - a[1].n).slice(0, 20);
  return `
    <div class="page-head"><div><h1>People</h1><p class="sub">${myPeople().length} in your network${(() => { const n = active().filter(isConnection).length; return n ? ` · ${n} ${n === 1 ? 'connection' : 'connections'}` : ''; })()}</p></div>
      <div class="btn-row"><a class="btn" href="#/import">Import</a>${db.contacts.some(c => c.linkedin) ? '<a class="btn" href="#/linkedin">LinkedIn</a>' : ''}<button class="btn primary" data-act="new-person">＋ Add person</button></div></div>
    <div class="toolbar"><input type="search" id="q" placeholder="Search names, companies, notes, “can help with”…" value="${esc(peopleState.q)}" aria-label="Search people">
      <select id="group" aria-label="Show" style="width:auto">${opts(peopleGroups(), peopleState.group)}</select>
      <select id="sort" aria-label="Sort" style="width:auto">${opts([['recent', 'Recently talked'], ['name', 'Name'], ['stale', 'Longest since talked'], ['added', 'Recently added']], peopleState.sort)}</select></div>
    ${tagList.length ? `<div class="tagbar">${tagList.map(([k, v]) => `<button class="pill${peopleState.tag === k ? ' on' : ''}" data-act="tag" data-tag="${esc(k)}">${esc(v.label)} ${v.n}</button>`).join('')}</div>` : ''}
    <div class="card list" id="plist"></div>`;
}
function peopleGroups() {
  const n = f => db.contacts.filter(f).length;
  const conns = n(c => !c.archived && isConnection(c));
  const g = [['', conns ? 'My people' : 'Everyone']];
  STAGES.forEach(([v, l]) => { const k = n(c => !c.archived && c.stage === v); if (k) g.push([v, `${l} (${k})`]); });
  const review = n(c => !c.archived && c.needsReview), hidden = n(c => c.archived), toRemove = n(c => c.linkedin && c.linkedin.remove && !c.linkedin.removedOn);
  if (review) g.push(['review', `To sort (${review})`]);
  if (toRemove) g.push(['li-remove', `To remove on LinkedIn (${toRemove})`]);
  if (conns) g.push(['all', 'Everyone, including connections']);
  if (hidden) g.push(['hidden', `Hidden (${hidden})`]);
  return g;
}
function drawPeopleList() {
  const el = $('#plist'); if (!el) return;
  const q = norm(peopleState.q);
  const grp = peopleState.group;
  let list = db.contacts.filter(c => {
    if (grp === 'hidden' ? !c.archived : c.archived) return false;
    if (grp === '' && isConnection(c) && !q) return false; // connections stay out of the main list unless you search
    if (grp === 'review' && !c.needsReview) return false;
    if (grp === 'li-remove' && !(c.linkedin && c.linkedin.remove && !c.linkedin.removedOn)) return false;
    if (grp && !['hidden', 'review', 'all', 'li-remove'].includes(grp) && c.stage !== grp) return false;
    if (peopleState.tag && !(c.tags || []).some(t => norm(t) === peopleState.tag)) return false;
    if (!q) return true;
    const hay = [c.name, c.role, c.company, c.location, c.howMet, c.about, c.email, c.linkedin ? c.linkedin.position + ' ' + c.linkedin.company : '', ...(c.tags || []), ...(c.offers || []), ...(c.needs || []),
      ...interactionsOf(c.id).map(i => i.notes)].join(' ').toLowerCase();
    return q.split(/\s+/).every(w => hay.includes(w));
  });
  const lc = new Map(list.map(c => [c.id, lastContact(c)]));
  const sorters = {
    recent: (a, b) => lc.get(b.id).localeCompare(lc.get(a.id)),
    stale: (a, b) => lc.get(a.id).localeCompare(lc.get(b.id)),
    name: (a, b) => a.name.localeCompare(b.name),
    added: (a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''),
  };
  list.sort(sorters[peopleState.sort] || sorters.recent);
  el.innerHTML = list.length ? list.map(c => {
    const n = openFollowups(c.id).length, over = reconnectOverdue(c);
    return `<a class="item" href="#/person/${c.id}">${avatar(c)}<div class="grow">
      <div class="title">${esc(c.name)}</div>
      <div class="meta">${[roleLine(c), c.location].filter(Boolean).map(esc).join(' · ') || '&nbsp;'}</div>
      <div>${c.stage ? `<span class="pill stage">${esc(stageLabel(c.stage))}</span>` : c.needsReview && !c.archived ? '<span class="pill need">to sort</span>' : ''}${pills((c.tags || []).slice(0, 3))}</div></div>
      <div class="actions" style="flex-direction:column;align-items:flex-end;gap:4px"><span class="meta">${rel(lc.get(c.id))}</span>
      ${n ? `<span class="badge soon">${n} to do</span>` : ''}${over !== null ? `<span class="badge late">check in</span>` : ''}</div></a>`;
  }).join('') : `<div class="empty">${db.contacts.length ? 'No one matches.' : 'No people yet. Log a conversation or add someone.'}</div>`;
}

function viewPerson(id) {
  const c = person(id);
  if (!c) return `<div class="empty">That person was not found. <a href="#/people">Back to people</a></div>`;
  const ints = interactionsOf(id);
  const fusOpen = openFollowups(id), fusDone = db.followups.filter(f => f.done && f.contactId === id);
  const intros = db.intros.filter(i => i.aId === id || i.bId === id).sort(byDateDesc);
  const sugg = introSuggestions().filter(s => s.a.id === id || s.b.id === id).slice(0, 5);
  const evs = db.events.filter(e => (e.contactIds || []).includes(id)).sort(byDateDesc);
  const fact = (k, v) => v ? `<div class="fact"><div class="k">${k}</div><div class="v">${v}</div></div>` : '';
  const safeLink = /^https?:\/\//i.test(c.link || '') ? c.link : (c.link ? 'https://' + c.link : '');
  const cad = CADENCES.find(x => x[0] === (c.cadence || 0));
  return `
    <p class="sub" style="margin-bottom:12px"><a href="#/people">← People</a></p>
    <div class="profile">${avatar(c, true)}<div class="grow"><h1>${esc(c.name)}</h1>
      <p class="sub">${[roleLine(c), c.location].filter(Boolean).map(esc).join(' · ')}</p></div>
      <button class="btn" data-act="edit-person" data-id="${c.id}">Edit</button></div>
    ${c.archived ? `<div class="banner"><span>${esc(firstName(c))} is hidden: not shown in your lists, reminders or intro ideas.</span><button class="btn small" data-act="unhide" data-id="${c.id}">Show again</button></div>` : ''}
    ${c.needsReview && !c.archived ? `<div class="banner"><span>Imported and not sorted yet.</span><a class="btn small" href="#/sort">Sort contacts</a></div>` : ''}
    <div class="btn-row" style="margin-bottom:16px">
      <button class="btn primary" data-act="log" data-person="${c.id}">Log conversation</button>
      <button class="btn" data-act="fu-new" data-person="${c.id}">＋ Follow-up</button>
      <button class="btn" data-act="intro-new" data-a="${c.id}">Introduce to…</button>
      ${c.email ? `<a class="btn" href="mailto:${esc(c.email)}">Email</a>` : ''}${c.phone ? `<a class="btn" href="sms:${esc(c.phone)}">Text</a><a class="btn" href="tel:${esc(c.phone)}">Call</a>` : ''}
    </div>
    <div class="card">
      <div class="facts">
        ${fact('Relationship', c.stage ? `<span class="pill stage">${esc(stageLabel(c.stage))}</span>` : '<span class="sub">Not set</span>')}
        ${fact('Can help with', (c.offers || []).length ? pills(c.offers, 'offer') : '<span class="sub">Not noted yet</span>')}
        ${fact('Looking for', (c.needs || []).length ? pills(c.needs, 'need') : '<span class="sub">Not noted yet</span>')}
        ${fact('How you met', esc([c.howMet, c.metOn ? fmtDate(c.metOn) : ''].filter(Boolean).join(', ')))}
        ${fact('Last talked', esc(rel(lastContact(c))))}
        ${fact('Catch up', esc(cad ? cad[1] : '') + (reconnectOverdue(c) !== null ? ' <span class="badge late">due</span>' : ''))}
        ${fact('Birthday', c.birthday ? esc(new Date(c.birthday + 'T00:00').toLocaleDateString(undefined, { month: 'long', day: 'numeric' })) : '')}
        ${fact('Email', c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : '')}
        ${fact('Phone', c.phone ? `<a href="tel:${esc(c.phone)}">${esc(c.phone)}</a>` : '')}
        ${fact('LinkedIn', c.linkedin ? `${typeof liSummary === 'function' ? liSummary(c) : ''}${c.linkedin.removedOn ? ` · removed ${esc(fmtDate(c.linkedin.removedOn))}` : ''}<br>${typeof liProfileLink === 'function' ? liProfileLink(c) : ''}` : '')}
        ${fact('Link', safeLink && !(c.linkedin && c.link === c.linkedin.url) ? `<a href="${esc(safeLink)}" target="_blank" rel="noopener">${esc(c.link)}</a>` : '')}
        ${fact('Tags', pills(c.tags))}
      </div>
      ${c.about ? `<div class="about">${esc(c.about)}</div>` : ''}
    </div>
    <section class="section"><h2>Follow-ups <span class="count">${fusOpen.length} open</span></h2><div class="card list">
      ${fusOpen.length ? fusOpen.map(f => followupItem(f, false)).join('') : `<div class="empty">No open follow-ups.</div>`}
      ${fusDone.length ? `<details><summary class="item meta" style="cursor:pointer">${fusDone.length} done</summary><div class="list">${fusDone.map(f => followupItem(f, false)).join('')}</div></details>` : ''}
    </div></section>
    ${sugg.length || intros.length ? `<section class="section"><h2>Introductions</h2><div class="card list">
      ${sugg.map(suggestionItem).join('')}
      ${intros.map(i => introItem(i, id)).join('')}</div></section>` : ''}
    <section class="section"><h2>Conversations <span class="count">${ints.length}</span></h2><div class="card list">
      ${ints.length ? ints.map(i => interactionItem(i, id)).join('') : `<div class="empty">No conversations logged yet.</div>`}</div></section>
    ${evs.length ? `<section class="section"><h2>Events</h2><div class="card list">${evs.map(e => `<a class="item" href="#/event/${e.id}"><div class="grow"><div class="title">${esc(e.name)}</div><div class="meta">${fmtDate(e.date)}</div></div></a>`).join('')}</div></section>` : ''}
    <p style="margin-top:32px" class="btn-row">${c.linkedin && !c.linkedin.removedOn ? `<button class="btn small ghost" data-act="li-flag" data-id="${c.id}">${c.linkedin.remove ? 'Keep on LinkedIn' : 'Mark to remove on LinkedIn'}</button>` : ''}${c.archived ? '' : `<button class="btn small ghost" data-act="hide" data-id="${c.id}">Hide ${esc(firstName(c))}</button>`}<button class="btn small ghost danger" data-act="del-person" data-id="${c.id}">Delete ${esc(c.name)}</button></p>`;
}
function interactionItem(i, viewerId) {
  const others = i.contactIds.filter(x => x !== viewerId);
  const ev = i.eventId ? db.events.find(e => e.id === i.eventId) : null;
  return `<div class="item"><div class="grow">
    <div class="meta"><b>${esc(fmtDate(i.date))}</b> · ${esc(i.type)}${ev ? ` at <a href="#/event/${ev.id}">${esc(ev.name)}</a>` : ''}${others.length ? ` · with ${others.map(x => `<a href="#/person/${x}">${esc(nameOf(x))}</a>`).join(', ')}` : ''}</div>
    ${i.notes ? `<div class="note">${esc(i.notes)}</div>` : ''}</div>
    <div class="actions"><button class="icon-btn" data-act="int-edit" data-id="${i.id}" aria-label="Edit">✎</button></div></div>`;
}
function introItem(i, viewerId) {
  const other = viewerId ? (i.aId === viewerId ? i.bId : i.aId) : null;
  const who = other ? `Introduced to <a class="title" href="#/person/${other}">${esc(nameOf(other))}</a>`
    : `<a class="title" href="#/person/${i.aId}">${esc(nameOf(i.aId))}</a> ⇄ <a class="title" href="#/person/${i.bId}">${esc(nameOf(i.bId))}</a>`;
  return `<div class="item"><div class="grow"><div>${who}</div>
    <div class="meta">${esc(fmtDate(i.date))}${i.reason ? ` · ${esc(i.reason)}` : ''}</div></div>
    <div class="actions"><button class="badge ${i.status === 'connected' ? 'ok' : ''}" style="border:0;cursor:pointer" data-act="intro-status" data-id="${i.id}" title="Tap to change">${i.status === 'connected' ? 'They connected ✓' : 'Intro sent'}</button>
      <button class="icon-btn" data-act="intro-copy" data-id="${i.id}" aria-label="Copy intro message" title="Copy intro message">⧉</button>
      <button class="icon-btn" data-act="intro-del" data-id="${i.id}" aria-label="Delete intro">×</button></div></div>`;
}

function viewEvents() {
  const t = todayISO();
  const up = db.events.filter(e => e.date >= t).sort((a, b) => a.date.localeCompare(b.date));
  const past = db.events.filter(e => e.date < t).sort(byDateDesc);
  const row = e => `<a class="item" href="#/event/${e.id}"><div class="grow"><div class="title">${esc(e.name)}</div>
    <div class="meta">${fmtDate(e.date)}${e.location ? ` · ${esc(e.location)}` : ''} · ${(e.contactIds || []).length} people</div></div><span class="badge">${rel(e.date)}</span></a>`;
  return `<div class="page-head"><div><h1>Events</h1><p class="sub">Gatherings you host or go to</p></div><button class="btn primary" data-act="new-event">＋ New event</button></div>
    <section class="section"><h2>Upcoming</h2><div class="card list">${up.length ? up.map(row).join('') : `<div class="empty">No upcoming events.</div>`}</div></section>
    <section class="section"><h2>Past</h2><div class="card list">${past.length ? past.map(row).join('') : `<div class="empty">None yet.</div>`}</div></section>`;
}
function viewEvent(id) {
  const ev = db.events.find(e => e.id === id);
  if (!ev) return `<div class="empty">Event not found. <a href="#/events">Back to events</a></div>`;
  const people = (ev.contactIds || []).map(person).filter(Boolean);
  const ints = db.interactions.filter(i => i.eventId === id).sort(byDateDesc);
  const sugg = introSuggestions(ev.contactIds || []);
  return `<p class="sub" style="margin-bottom:12px"><a href="#/events">← Events</a></p>
    <div class="page-head"><div><h1>${esc(ev.name)}</h1><p class="sub">${fmtDate(ev.date)} (${rel(ev.date)})${ev.location ? ` · ${esc(ev.location)}` : ''}</p></div>
      <div class="btn-row"><button class="btn" data-act="edit-event" data-id="${ev.id}">Edit</button><button class="btn primary" data-act="log" data-event="${ev.id}">Log a conversation here</button></div></div>
    ${ev.notes ? `<div class="card about" style="border-top:0">${esc(ev.notes)}</div>` : ''}
    <section class="section"><h2>People <span class="count">${people.length}</span></h2><div class="card list">
      ${people.length ? people.map(c => `<a class="item" href="#/person/${c.id}">${avatar(c)}<div class="grow"><div class="title">${esc(c.name)}</div><div class="meta">${esc(roleLine(c))}</div>
        <div>${pills((c.offers || []).slice(0, 3), 'offer')}${pills((c.needs || []).slice(0, 3), 'need')}</div></div></a>`).join('') : `<div class="empty">Add who's coming with Edit.</div>`}</div></section>
    <section class="section"><h2>Who should meet here</h2><div class="card list">
      ${sugg.length ? sugg.map(suggestionItem).join('') : `<div class="empty">No matches among these people yet.</div>`}</div></section>
    ${ints.length ? `<section class="section"><h2>Conversations</h2><div class="card list">${ints.map(i => interactionItem(i)).join('')}</div></section>` : ''}
    <p style="margin-top:32px"><button class="btn small ghost danger" data-act="del-event" data-id="${ev.id}">Delete event</button></p>`;
}

function viewIntros() {
  const sugg = introSuggestions();
  const made = [...db.intros].sort(byDateDesc);
  return `<div class="page-head"><div><h1>Introductions</h1><p class="sub">Connect people who can help each other</p></div><button class="btn primary" data-act="intro-new">＋ Record intro</button></div>
    <section class="section"><h2>Suggested <span class="count">${sugg.length}</span></h2>
      <p class="sub" style="margin-bottom:10px">Based on what each person <span class="pill offer">can help with</span> and is <span class="pill need">looking for</span>.</p>
      <div class="card list">${sugg.length ? sugg.slice(0, 30).map(suggestionItem).join('') : `<div class="empty">No suggestions yet. Fill in “Can help with” and “Looking for” on people.</div>`}</div></section>
    <section class="section"><h2>Made <span class="count">${made.length}</span></h2><div class="card list">
      ${made.length ? made.map(i => introItem(i)).join('') : `<div class="empty">No intros recorded yet.</div>`}</div></section>`;
}

function viewSettings() {
  const on = signedIn();
  return `<div class="page-head"><div><h1>Your data</h1><p class="sub">${on ? 'Saved on this device and synced to your account.' : 'Saved on this device. Sign in to sync it.'}</p></div></div>
    ${typeof syncCardHTML === 'function' ? syncCardHTML() : ''}
    ${typeof assistantCardHTML === 'function' ? assistantCardHTML() : ''}
    <div class="card" style="padding:16px;margin-bottom:16px">
      <h3>Import contacts</h3>
      <p class="sub" style="margin:6px 0 12px">Bring in people from your phone, Google, Outlook or a spreadsheet, then sort them a few at a time.</p>
      <div class="btn-row"><a class="btn primary" href="#/import">Import contacts</a><a class="btn" href="#/linkedin">LinkedIn connections</a>${db.contacts.some(c => c.needsReview && !c.archived) ? '<a class="btn" href="#/sort">Continue sorting</a>' : ''}</div>
    </div>
    <div class="card" style="padding:16px">
      <h3>Backup file</h3>
      <p class="sub" style="margin:6px 0 12px">A copy of everything you can keep yourself. ${on ? 'Restoring one replaces your data on every device.' : ''}${db.lastExport ? ` Last backup: ${rel(db.lastExport.slice(0, 10))}.` : ' You have not backed up yet.'}</p>
      <div class="btn-row"><button class="btn primary" data-act="export">Download backup (.json)</button>
        <label class="btn" style="margin:0;color:var(--text)">Restore from backup<input type="file" accept="application/json,.json" id="importfile" hidden></label>
        <button class="btn" data-act="csv">Export people (.csv)</button></div>
    </div>
    <div class="card" style="padding:16px;margin-top:16px">
      <h3>On your phone</h3>
      <p class="sub" style="margin-top:6px">Open this page in Safari or Chrome and choose <b>Add to Home Screen</b>. It then opens like an app and works offline.</p>
    </div>
    <div class="card" style="padding:16px;margin-top:16px">
      <h3>Start over</h3>
      <p class="sub" style="margin:6px 0 12px">${db.contacts.length} people, ${db.interactions.length} conversations, ${db.followups.length} follow-ups, ${db.events.length} events, ${db.intros.length} intros.</p>
      <button class="btn danger" data-act="wipe">${on ? 'Delete all my data (every device)' : 'Delete all data on this device'}</button>
    </div>`;
}

/* ---------- import / export ---------- */
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function exportJSON() {
  db.lastExport = new Date().toISOString(); save();
  download(`frm-backup-${todayISO()}.json`, JSON.stringify(db, null, 2), 'application/json');
  render();
}
function exportCSV() {
  const cols = ['name', 'role', 'company', 'email', 'phone', 'location', 'link', 'howMet', 'metOn', 'birthday', 'stage', 'tags', 'offers', 'needs', 'about', 'lastTalked'];
  const cell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = db.contacts.map(c => cols.map(k => cell(k === 'stage' ? stageLabel(c.stage) : k === 'lastTalked' ? lastContact(c) : Array.isArray(c[k]) ? c[k].join(', ') : c[k])).join(','));
  download(`frm-people-${todayISO()}.csv`, [cols.join(','), ...rows].join('\n'), 'text/csv');
}
function importJSON(file) {
  const r = new FileReader();
  r.onload = () => {
    try {
      const data = JSON.parse(r.result);
      if (!data || !Array.isArray(data.contacts)) throw new Error('bad');
      if (!confirm(`Replace what's on this device with the backup (${data.contacts.length} people)?`)) return;
      db = Object.assign(blank(), data); save(); toast('Backup restored.'); location.hash = '#/today'; render();
    } catch (e) { toast('That file is not an FRM backup.'); }
  };
  r.readAsText(file);
}

function loadSample() {
  const mk = f => newContact(f);
  const t = todayISO();
  const a = mk({ name: 'Maya Chen', role: 'Founder', company: 'Loop Health', location: 'Austin', howMet: 'Climbing gym', metOn: addDays(t, -40), tags: ['founder', 'climbing'], offers: ['healthcare industry', 'fundraising'], needs: ['a designer', 'office space'], cadence: 30, about: 'Has a dog named Biscuit. Training for a half marathon in March.' });
  const b = mk({ name: 'Jordan Ellis', role: 'Product designer', company: 'Freelance', location: 'Austin', howMet: 'Friend of Sam', metOn: addDays(t, -20), tags: ['design'], offers: ['design', 'branding'], needs: ['new clients', 'investors'], cadence: 60 });
  const c = mk({ name: 'Priya Raman', role: 'Partner', company: 'North Fund', location: 'Dallas', howMet: 'Startup mixer', metOn: addDays(t, -95), tags: ['investor'], offers: ['investors', 'fundraising advice'], needs: ['healthcare founders'], cadence: 90, birthday: `2000-${addDays(t, 9).slice(5)}` });
  const d = mk({ name: 'Sam Ortiz', role: 'Commercial real estate broker', location: 'Austin', howMet: 'College', metOn: '2015-09-01', tags: ['friend'], offers: ['office space'], needs: [], cadence: 30 });
  const ev = { id: uid(), name: 'Founders dinner', date: addDays(t, 12), location: 'My place', notes: 'Small dinner, 8 people. Goal: get Maya and Priya talking.', contactIds: [a.id, c.id, d.id], createdAt: new Date().toISOString() };
  db.events.push(ev);
  db.interactions.push({ id: uid(), contactIds: [a.id], date: addDays(t, -40), type: 'Coffee', eventId: '', notes: 'Raising a seed round in the spring. Struggling to find a designer for the app. Wants an office near downtown.', createdAt: new Date().toISOString() });
  db.interactions.push({ id: uid(), contactIds: [b.id], date: addDays(t, -6), type: 'Meal', eventId: '', notes: 'Went full-time freelance last month. Looking for 2 to 3 steady clients.', createdAt: new Date().toISOString() });
  db.followups.push({ id: uid(), contactId: a.id, text: 'Send Maya the pitch deck template', due: addDays(t, -1), done: false, createdAt: new Date().toISOString() });
  db.followups.push({ id: uid(), contactId: b.id, text: 'Share Jordan’s portfolio with two friends', due: addDays(t, 3), done: false, createdAt: new Date().toISOString() });
  save(); render(); toast('Sample people added. Delete them any time.');
}

/* ---------- actions ---------- */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const d = el.dataset, act = d.act;
  const find = (arr) => arr.find(x => x.id === d.id);
  switch (act) {
    case 'log': openLog({ ids: d.person ? [d.person] : [], eventId: d.event || '' }); break;
    case 'int-edit': openLog({ edit: d.id }); break;
    case 'new-person': openPerson(); break;
    case 'edit-person': openPerson(d.id); break;
    case 'del-person': {
      const c = person(d.id);
      if (!confirm(`Delete ${c.name} and their follow-ups? Conversations with other people are kept.`)) return;
      db.contacts = db.contacts.filter(x => x.id !== d.id);
      db.followups = db.followups.filter(f => f.contactId !== d.id);
      db.intros = db.intros.filter(i => i.aId !== d.id && i.bId !== d.id);
      db.interactions = db.interactions.map(i => ({ ...i, contactIds: i.contactIds.filter(x => x !== d.id) })).filter(i => i.contactIds.length);
      db.events.forEach(ev => { ev.contactIds = (ev.contactIds || []).filter(x => x !== d.id); });
      save(); location.hash = '#/people'; toast('Deleted.'); break;
    }
    case 'hide': { const c = person(d.id); c.archived = true; c.updatedAt = new Date().toISOString(); save(); render(); toast(`${c.name} hidden. Find them under People → Hidden.`); break; }
    case 'unhide': { const c = person(d.id); c.archived = false; c.updatedAt = new Date().toISOString(); save(); render(); toast('Showing again.'); break; }
    case 'fu-new': openFollowup({ contactId: d.person }); break;
    case 'fu-edit': openFollowup({ edit: d.id }); break;
    case 'fu-toggle': { const f = find(db.followups); f.done = !f.done; f.doneAt = f.done ? new Date().toISOString() : null; save(); render(); if (f.done) toast('Done ✓'); break; }
    case 'new-event': openEvent(); break;
    case 'edit-event': openEvent(d.id); break;
    case 'del-event': {
      if (!confirm('Delete this event? Conversations logged there are kept.')) return;
      db.events = db.events.filter(x => x.id !== d.id);
      db.interactions.forEach(i => { if (i.eventId === d.id) i.eventId = ''; });
      save(); location.hash = '#/events'; break;
    }
    case 'intro-new': openIntro({ aId: d.a || '' }); break;
    case 'intro-make': openIntro({ aId: d.a, bId: d.b, reason: d.reason }); break;
    case 'intro-dismiss': db.dismissed = [...(db.dismissed || []), d.key]; save(); render(); toast('Hidden.'); break;
    case 'intro-status': { const i = find(db.intros); i.status = i.status === 'connected' ? 'made' : 'connected'; save(); render(); break; }
    case 'intro-del': if (confirm('Delete this intro record?')) { db.intros = db.intros.filter(x => x.id !== d.id); save(); render(); } break;
    case 'intro-copy': {
      const msg = introMessage(find(db.intros));
      (navigator.clipboard ? navigator.clipboard.writeText(msg) : Promise.reject()).then(() => toast('Intro message copied.'), () => prompt('Copy this intro message:', msg));
      break;
    }
    case 'tag': peopleState.tag = peopleState.tag === d.tag ? '' : d.tag; render(); break;
    case 'export': exportJSON(); break;
    case 'csv': exportCSV(); break;
    case 'sample': loadSample(); break;
    case 'wipe':
      if (prompt(`This deletes everything${signedIn() ? ' in your account, on every device' : ' on this device'}. Type DELETE to confirm.`) === 'DELETE') { db = blank(); save(); location.hash = '#/today'; render(); toast('All data deleted.'); }
      break;
  }
});

/* ---------- router ---------- */
let lastView = '';
function render() {
  const [v, id] = (location.hash.replace(/^#\/?/, '') || 'today').split('/');
  const views = { today: viewToday, people: viewPeople, person: viewPerson, events: viewEvents, event: viewEvent, intros: viewIntros, settings: viewSettings, ...(window.FRM_VIEWS || {}) };
  const fn = views[v] || viewToday;
  const key = v + '/' + (id || '');
  const y = window.scrollY;
  $('#view').innerHTML = fn(id);
  if (key === lastView) window.scrollTo(0, y); else window.scrollTo(0, 0);
  lastView = key;
  const navKey = { person: 'people', event: 'events', import: 'people', sort: 'people', linkedin: 'people' }[v] || (views[v] ? v : 'today');
  $$('.nav a').forEach(a => a.classList.toggle('active', a.dataset.nav === navKey));
  if (v === 'people') {
    drawPeopleList();
    $('#q').addEventListener('input', e => { peopleState.q = e.target.value; drawPeopleList(); });
    $('#sort').addEventListener('change', e => { peopleState.sort = e.target.value; drawPeopleList(); });
    $('#group').addEventListener('change', e => { peopleState.group = e.target.value; drawPeopleList(); });
  }
  if (v === 'import' && typeof drawImportList === 'function') drawImportList();
  const imp = $('#importfile'); if (imp) imp.addEventListener('change', e => e.target.files[0] && importJSON(e.target.files[0]));
}
window.addEventListener('hashchange', render);
window.addEventListener('storage', e => { if (e.key === KEY) { db = load(); render(); } });
render();

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
