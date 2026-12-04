// FRM assistant connection: a Supabase Edge Function named "frm-agent".
//
// Lets an AI assistant (Claude, ChatGPT, or any other bot) read and update your
// FRM data with a personal key you create in FRM's Data tab. Two ways in:
//   • MCP (Model Context Protocol):  POST /frm-agent/mcp/<key>   (or /mcp with "Authorization: Bearer <key>")
//   • Plain JSON for any bot/script: GET|POST /frm-agent/api/<tool>  with "Authorization: Bearer <key>"
//
// Keys are stored only as SHA-256 hashes (table frm_agent_tokens). Every query
// below is filtered to the key owner's user_id, so a key can only ever reach
// its owner's data. Read-only keys cannot change anything.
//
// Deploy with JWT verification OFF (the FRM key is the authentication):
//   supabase functions deploy frm-agent --no-verify-jwt
// or paste this file into Supabase → Edge Functions → Deploy a new function → Via editor.

// deno-lint-ignore-file no-explicit-any
type Rec = Record<string, any>;

const VERSION = '1.1.0';
const env = (k: string): string => {
  const g = globalThis as any;
  return (g.Deno ? g.Deno.env.get(k) : g.process?.env?.[k]) || '';
};

const CORS: Rec = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, content-type, x-frm-key, mcp-session-id, mcp-protocol-version',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (body: unknown, status = 200, extra: Rec = {}) =>
  new Response(JSON.stringify(body, null, 2), { status, headers: { 'Content-Type': 'application/json', ...CORS, ...extra } });

class UserError extends Error {}

/* ---------------- database ---------------- */
function dbHeaders(extra: Rec = {}): Rec {
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!key || !env('SUPABASE_URL')) throw new Error('Server is missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.');
  const h: Rec = { apikey: key, 'Content-Type': 'application/json', ...extra };
  if (key.startsWith('eyJ')) h.Authorization = 'Bearer ' + key;
  return h;
}
async function rest(path: string, init: Rec = {}): Promise<any> {
  const res = await fetch(env('SUPABASE_URL') + '/rest/v1/' + path, { ...init, headers: dbHeaders(init.headers || {}) });
  const text = await res.text();
  if (!res.ok) throw new Error(`Database error ${res.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}
async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}
type Token = { id: string; user_id: string; can_write: boolean; timezone: string | null };
async function authenticate(raw: string | null): Promise<Token | null> {
  const token = (raw || '').trim();
  if (!/^frm_[A-Za-z0-9_-]{20,}$/.test(token)) return null;
  const rows = await rest(`frm_agent_tokens?token_hash=eq.${await sha256(token)}&revoked_at=is.null&select=id,user_id,can_write,timezone`);
  if (!rows || !rows.length) return null;
  const t = rows[0] as Token;
  await rest(`frm_agent_tokens?id=eq.${t.id}`, { method: 'PATCH', headers: { Prefer: 'return=minimal' }, body: JSON.stringify({ last_used_at: new Date().toISOString() }) }).catch(() => {});
  return t;
}

const COLS = ['contacts', 'interactions', 'followups', 'events', 'intros'];
async function loadData(userId: string): Promise<Rec> {
  const d: Rec = { contacts: [], interactions: [], followups: [], events: [], intros: [], dismissed: [] };
  for (let from = 0; ; from += 1000) {
    const rows = await rest(`frm_records?user_id=eq.${userId}&deleted=eq.false&select=collection,id,data&order=collection,id&offset=${from}&limit=1000`);
    for (const r of rows) {
      if (COLS.includes(r.collection) && r.data) d[r.collection].push(r.data);
      else if (r.collection === 'meta' && r.id === 'dismissed') d.dismissed = r.data || [];
    }
    if (rows.length < 1000) break;
  }
  return d;
}
async function put(userId: string, items: [string, Rec][]) {
  if (!items.length) return;
  await rest('frm_records?on_conflict=user_id,collection,id', {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(items.map(([collection, data]) => ({ user_id: userId, collection, id: data.id, data, deleted: false }))),
  });
}

/* ---------------- FRM rules (same as the app) ---------------- */
const STAGES: [string, string][] = [['new-friend', 'New friendship'], ['new-contact', 'New contact'], ['develop', 'Want to develop'], ['maintain', 'Maintain'], ['slow', 'Let it slow down'], ['connection', 'Just a connection']];
const STAGE_RHYTHM: Rec = { 'new-friend': 7, 'new-contact': 30, develop: 30, maintain: 90, slow: 365, connection: 0 };
const CADENCE: Rec = { '0': 'No reminders', '1': 'Daily', '7': 'Weekly', '14': 'Every 2 weeks', '30': 'Monthly', '60': 'Every 2 months', '90': 'Every 3 months', '180': 'Every 6 months', '365': 'Yearly', '-1': 'Big life moments only' };
const TYPES = ['Coffee', 'Meal', 'Call', 'Video call', 'Event', 'Hangout', 'Meeting', 'Message', 'Other'];
const stageLabel = (v: string) => (STAGES.find(s => s[0] === v) || [])[1] || null;
const cadenceLabel = (n: number) => CADENCE[String(n || 0)] || `Every ${n} days`;
const norm = (s: unknown) => String(s ?? '').toLowerCase().trim();
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const nowISO = () => new Date().toISOString();

function todayIn(tz: string | null): string {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); }
  catch { return new Date().toISOString().slice(0, 10); }
}
const addDays = (iso: string, n: number) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const diffDays = (a: string, b: string) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5);
const isDate = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s));
const splitList = (v: unknown): string[] => {
  const arr = Array.isArray(v) ? v : String(v ?? '').split(',');
  const out: string[] = [];
  arr.map(x => String(x).trim()).filter(Boolean).forEach(x => { if (!out.some(o => norm(o) === norm(x))) out.push(x); });
  return out;
};
const mergeList = (a: unknown, b: unknown) => splitList([...(a as any[] || []), ...splitList(b)]);
const clip = (s: string, n = 280) => (s && s.length > n ? s.slice(0, n - 1) + '…' : s || '');

function parseStage(v: unknown): string {
  const s = norm(v).replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  const map: Rec = { 'new friendship': 'new-friend', 'new friend': 'new-friend', 'new contact': 'new-contact', 'want to develop': 'develop', develop: 'develop', maintain: 'maintain', 'let it slow down': 'slow', 'let it slow': 'slow', slow: 'slow', 'just a connection': 'connection', connection: 'connection', 'linkedin connection': 'connection', acquaintance: 'connection' };
  const k = map[s] || (STAGES.find(x => x[0] === norm(v)) || [])[0];
  if (!k) throw new UserError(`Unknown relationship "${v}". Use one of: ${STAGES.map(x => x[1]).join(', ')}.`);
  return k;
}
function parseCadence(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v);
  const s = norm(v);
  if (/^-?\d+$/.test(s)) return +s;
  const map: Rec = { daily: 1, 'every day': 1, weekly: 7, 'every week': 7, biweekly: 14, 'every 2 weeks': 14, 'every two weeks': 14, monthly: 30, 'every month': 30, 'every 2 months': 60, 'every two months': 60, quarterly: 90, 'every 3 months': 90, 'every three months': 90, 'every 6 months': 180, 'twice a year': 180, yearly: 365, annually: 365, 'once a year': 365, 'big life moments': -1, 'big life moments only': -1, 'life moments': -1, none: 0, 'no reminders': 0, never: 0 };
  if (s in map) return map[s];
  throw new UserError(`Unknown catch-up rhythm "${v}". Use one of: ${Object.values(CADENCE).join(', ')}, or a number of days.`);
}

type Ctx = { d: Rec; today: string; byId: Map<string, Rec>; ints: Map<string, Rec[]> };
function makeCtx(d: Rec, today: string): Ctx {
  const byId = new Map<string, Rec>(d.contacts.map((c: Rec) => [c.id, c]));
  const ints = new Map<string, Rec[]>();
  const sorted = [...d.interactions].sort((a: Rec, b: Rec) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
  for (const i of sorted) for (const id of i.contactIds || []) { if (!ints.has(id)) ints.set(id, []); ints.get(id)!.push(i); }
  return { d, today, byId, ints };
}
const nameOf = (ctx: Ctx, id: string) => ctx.byId.get(id)?.name || 'Someone (deleted)';
const lastTalked = (ctx: Ctx, c: Rec): string => (ctx.ints.get(c.id) || [])[0]?.date || c.metOn || String(c.createdAt || '').slice(0, 10) || ctx.today;
const overdueBy = (ctx: Ctx, c: Rec): number | null => {
  if (!(c.cadence > 0)) return null;
  const n = diffDays(addDays(lastTalked(ctx, c), c.cadence), ctx.today);
  return n >= 0 ? n : null;
};
const openFus = (ctx: Ctx, id?: string) => ctx.d.followups.filter((f: Rec) => !f.done && (!id || f.contactId === id)).sort((a: Rec, b: Rec) => (a.due || '9').localeCompare(b.due || '9'));
const nextBirthday = (c: Rec, today: string) => {
  if (!c.birthday) return null;
  const md = String(c.birthday).slice(-5), y = +today.slice(0, 4);
  const iso = `${y}-${md}`;
  return iso >= today ? iso : `${y + 1}-${md}`;
};
function fuOut(ctx: Ctx, f: Rec) {
  const o: Rec = { followup_id: f.id, text: f.text, due: f.due || null, person: f.contactId ? nameOf(ctx, f.contactId) : null, done: !!f.done };
  if (!f.done && f.due) { const n = diffDays(f.due, ctx.today); if (n > 0) o.days_late = n; }
  return o;
}
function personSummary(ctx: Ctx, c: Rec) {
  const last = lastTalked(ctx, c), over = overdueBy(ctx, c);
  const o: Rec = {
    person_id: c.id, name: c.name, role: c.role || null, company: c.company || null,
    relationship: stageLabel(c.stage) || (c.needsReview ? 'Not sorted yet' : null),
    catch_up: cadenceLabel(c.cadence || 0), last_talked: last, days_since_last_talked: diffDays(last, ctx.today),
    open_followups: openFus(ctx, c.id).length,
  };
  if (over !== null) o.days_overdue_to_catch_up = over;
  if ((c.tags || []).length) o.tags = c.tags;
  if (c.archived) o.hidden = true;
  return o;
}
function findPerson(ctx: Ctx, ref: unknown): Rec {
  const r = norm(ref);
  if (!r) throw new UserError('Say which person (name or person_id).');
  const byId = ctx.byId.get(String(ref));
  if (byId) return byId;
  const all = ctx.d.contacts as Rec[];
  const active = all.filter(c => !c.archived);
  for (const pool of [active, all]) {
    const exact = pool.filter(c => norm(c.name) === r);
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) throw new UserError(`More than one person is named "${ref}": ${exact.map(c => `${c.name} (${c.company || c.email || c.id}) [person_id ${c.id}]`).join('; ')}. Use the person_id.`);
  }
  const words = r.split(/\s+/);
  const partial = active.filter(c => words.every(w => norm(c.name).includes(w)));
  if (partial.length === 1) return partial[0];
  if (partial.length > 1) throw new UserError(`"${ref}" matches several people: ${partial.slice(0, 10).map(c => `${c.name} [person_id ${c.id}]`).join('; ')}. Be more specific or use the person_id.`);
  throw new UserError(`No one named "${ref}" in FRM. Use find_people to search, or add_person to add them.`);
}
const termMatch = (a: string, b: string) => { a = norm(a); b = norm(b); return !!a && !!b && (a === b || (a.length > 3 && b.includes(a)) || (b.length > 3 && a.includes(b))); };
function introIdeas(ctx: Ctx, onlyId?: string) {
  const pool = (ctx.d.contacts as Rec[]).filter(c => !c.archived);
  const pk = (a: string, b: string) => [a, b].sort().join('|');
  const made = new Set(ctx.d.intros.map((i: Rec) => pk(i.aId, i.bId)));
  const dismissed = new Set(ctx.d.dismissed || []);
  const found = new Map<string, Rec>();
  const givers = pool.filter(c => (c.offers || []).length), takers = pool.filter(c => (c.needs || []).length);
  for (const g of givers) for (const t of takers) {
    if (g === t || (onlyId && g.id !== onlyId && t.id !== onlyId)) continue;
    const key = pk(g.id, t.id);
    if (made.has(key) || dismissed.has(key)) continue;
    for (const o of g.offers) for (const n of t.needs) {
      if (!termMatch(o, n)) continue;
      if (!found.has(key)) found.set(key, { people: [g.name, t.name], reasons: [] });
      found.get(key)!.reasons.push(`${g.name} can help ${t.name} with "${n}"`);
    }
  }
  return [...found.values()].sort((x, y) => y.reasons.length - x.reasons.length);
}

/* ---------------- tools ---------------- */
type Tool = { name: string; write?: boolean; description: string; inputSchema: Rec; run: (a: Rec, ctx: Ctx, tok: Token) => Promise<unknown> | unknown };
const S = (props: Rec, required: string[] = []) => ({ type: 'object', properties: props, required, additionalProperties: false });
const PERSON = { type: 'string', description: 'Full name (or a unique part of it), or a person_id.' };
const DATE = { type: 'string', description: 'YYYY-MM-DD' };
const LIST = { type: 'array', items: { type: 'string' } };

const TOOLS: Tool[] = [
  {
    name: 'get_briefing',
    description: 'Start here. What needs attention today: overdue and upcoming follow-ups, people who are past their chosen catch-up rhythm (with what was last discussed), upcoming birthdays and events, intro ideas, and how many imported contacts still need sorting.',
    inputSchema: S({ days_ahead: { type: 'integer', minimum: 1, maximum: 60, description: 'How far ahead to look for follow-ups, birthdays and events. Default 7.' } }),
    run(a, ctx) {
      const ahead = Math.min(Math.max(+a.days_ahead || 7, 1), 60), end = addDays(ctx.today, ahead);
      const open = openFus(ctx);
      const active = (ctx.d.contacts as Rec[]).filter(c => !c.archived);
      const reach = active.map(c => ({ c, n: overdueBy(ctx, c) })).filter(x => x.n !== null).sort((x, y) => (y.n as number) - (x.n as number));
      return {
        today: ctx.today,
        overdue_followups: open.filter((f: Rec) => f.due && f.due < ctx.today).map((f: Rec) => fuOut(ctx, f)),
        followups_due_soon: open.filter((f: Rec) => f.due && f.due >= ctx.today && f.due <= end).map((f: Rec) => fuOut(ctx, f)),
        followups_without_date: open.filter((f: Rec) => !f.due).map((f: Rec) => fuOut(ctx, f)),
        people_to_reach_out_to: reach.slice(0, 25).map(({ c }) => {
          const last = (ctx.ints.get(c.id) || [])[0];
          return { ...personSummary(ctx, c), last_conversation: last ? { date: last.date, type: last.type, notes: clip(last.notes) } : null, about: clip(c.about || '', 200) || undefined };
        }),
        more_people_overdue: Math.max(0, reach.length - 25),
        birthdays: active.map(c => ({ c, d: nextBirthday(c, ctx.today) })).filter(x => x.d && x.d <= end).sort((x, y) => x.d!.localeCompare(y.d!)).map(x => ({ name: x.c.name, date: x.d, in_days: diffDays(ctx.today, x.d!) })),
        upcoming_events: (ctx.d.events as Rec[]).filter(e => e.date >= ctx.today && e.date <= end).sort((x, y) => x.date.localeCompare(y.date)).map(e => ({ name: e.name, date: e.date, location: e.location || null, people: (e.contactIds || []).map((id: string) => nameOf(ctx, id)) })),
        intro_ideas: introIdeas(ctx).slice(0, 5),
        contacts_waiting_to_be_sorted: active.filter(c => c.needsReview).length,
      };
    },
  },
  {
    name: 'find_people',
    description: 'Search people by name, company, job, city, tags, notes, what they can help with, what they are looking for, and everything said in logged conversations. Can also filter by relationship type or only people overdue for a catch-up.',
    inputSchema: S({
      query: { type: 'string', description: 'Words to search for, e.g. "real estate", "Austin founder", "Maya". Leave empty to list.' },
      relationship: { type: 'string', description: 'Only this relationship type: New friendship, New contact, Want to develop, Maintain, Let it slow down, Just a connection.' },
      connections: { type: 'string', enum: ['include', 'exclude', 'only'], description: '"Just a connection" people (mostly LinkedIn). Default include.' },
      to_remove_on_linkedin: { type: 'boolean', description: 'Only people on the user\'s "remove on LinkedIn" checklist.' },
      overdue_only: { type: 'boolean', description: 'Only people past their catch-up rhythm.' },
      include_hidden: { type: 'boolean', description: 'Include people hidden from FRM. Default false.' },
      limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Default 25.' },
    }),
    run(a, ctx) {
      const words = norm(a.query).split(/\s+/).filter(Boolean);
      const stage = a.relationship ? parseStage(a.relationship) : null;
      const list = (ctx.d.contacts as Rec[]).filter(c => {
        if (c.archived && !a.include_hidden) return false;
        if (stage && c.stage !== stage) return false;
        if (a.connections === 'exclude' && c.stage === 'connection') return false;
        if (a.connections === 'only' && c.stage !== 'connection') return false;
        if (a.to_remove_on_linkedin && !(c.linkedin && c.linkedin.remove && !c.linkedin.removedOn)) return false;
        if (a.overdue_only && overdueBy(ctx, c) === null) return false;
        if (!words.length) return true;
        const hay = [c.name, c.role, c.company, c.location, c.howMet, c.about, c.email, c.linkedin?.position, c.linkedin?.company, ...(c.tags || []), ...(c.offers || []), ...(c.needs || []), ...(ctx.ints.get(c.id) || []).map(i => i.notes)].join(' ').toLowerCase();
        return words.every(w => hay.includes(w));
      });
      const limit = Math.min(+a.limit || 25, 100);
      return { total: list.length, people: list.slice(0, limit).map(c => ({ ...personSummary(ctx, c), can_help_with: c.offers?.length ? c.offers : undefined, looking_for: c.needs?.length ? c.needs : undefined })) };
    },
  },
  {
    name: 'get_person',
    description: 'Everything about one person: details, relationship and catch-up rhythm, notes, what they can help with and are looking for, all logged conversations, follow-ups, introductions and events.',
    inputSchema: S({ person: PERSON }, ['person']),
    run(a, ctx) {
      const c = findPerson(ctx, a.person);
      return {
        ...personSummary(ctx, c),
        email: c.email || null, phone: c.phone || null, city: c.location || null, link: c.link || null,
        how_met: c.howMet || null, met_on: c.metOn || null, birthday: c.birthday ? String(c.birthday).slice(-5) : null,
        about: c.about || null, can_help_with: c.offers || [], looking_for: c.needs || [],
        linkedin: c.linkedin ? { profile: c.linkedin.url || null, position: c.linkedin.position || null, company: c.linkedin.company || null, connected_on: c.linkedin.connectedOn || null, messages: c.linkedin.messages ?? null, last_messaged: c.linkedin.lastMessaged || null, marked_to_remove: !!c.linkedin.remove, removed_on: c.linkedin.removedOn || null } : null,
        conversations: (ctx.ints.get(c.id) || []).slice(0, 30).map(i => ({ date: i.date, type: i.type, with_others: (i.contactIds || []).filter((x: string) => x !== c.id).map((x: string) => nameOf(ctx, x)), notes: i.notes || '' })),
        followups: ctx.d.followups.filter((f: Rec) => f.contactId === c.id).sort((x: Rec, y: Rec) => Number(x.done) - Number(y.done) || (x.due || '9').localeCompare(y.due || '9')).slice(0, 30).map((f: Rec) => fuOut(ctx, f)),
        introductions: ctx.d.intros.filter((i: Rec) => i.aId === c.id || i.bId === c.id).map((i: Rec) => ({ with: nameOf(ctx, i.aId === c.id ? i.bId : i.aId), date: i.date, reason: i.reason || null, status: i.status === 'connected' ? 'They connected' : 'Intro sent' })),
        events: (ctx.d.events as Rec[]).filter(e => (e.contactIds || []).includes(c.id)).map(e => ({ name: e.name, date: e.date })),
      };
    },
  },
  {
    name: 'list_followups',
    description: 'List follow-ups (things you said you would do for or with someone).',
    inputSchema: S({ status: { type: 'string', enum: ['open', 'overdue', 'done', 'all'], description: 'Default open.' }, person: { ...PERSON, description: 'Only for this person (optional).' } }),
    run(a, ctx) {
      const st = a.status || 'open';
      const pid = a.person ? findPerson(ctx, a.person).id : null;
      const list = (ctx.d.followups as Rec[]).filter(f => (!pid || f.contactId === pid) && (st === 'all' || (st === 'done' ? f.done : !f.done && (st !== 'overdue' || (f.due && f.due < ctx.today)))))
        .sort((x, y) => (x.due || '9').localeCompare(y.due || '9'));
      return { total: list.length, followups: list.slice(0, 100).map(f => fuOut(ctx, f)) };
    },
  },
  {
    name: 'suggest_intros',
    description: 'People who could help each other: one person "can help with" something another is "looking for". Leaves out pairs already introduced or dismissed.',
    inputSchema: S({ person: { ...PERSON, description: 'Only ideas involving this person (optional).' }, limit: { type: 'integer', minimum: 1, maximum: 50 } }),
    run(a, ctx) {
      const id = a.person ? findPerson(ctx, a.person).id : undefined;
      const ideas = introIdeas(ctx, id);
      return { total: ideas.length, ideas: ideas.slice(0, Math.min(+a.limit || 10, 50)) };
    },
  },
  {
    name: 'log_conversation',
    write: true,
    description: 'Record a conversation or hangout with one or more people, with notes and optional follow-ups. People not yet in FRM are added (marked to be sorted). Use this when the user tells you about someone they met or talked to.',
    inputSchema: S({
      people: { ...LIST, description: 'Names (or person_ids) of who was there.' },
      notes: { type: 'string', description: 'What you talked about and anything worth remembering.' },
      date: { ...DATE, description: 'When. Default today.' },
      type: { type: 'string', enum: TYPES, description: 'Default Coffee.' },
      followups: { type: 'array', items: S({ text: { type: 'string' }, due: DATE }, ['text']), description: 'Things to do afterwards. Due defaults to a week out.' },
      can_help_with: { ...LIST, description: 'Things these people can help others with (added to their profile).' },
      looking_for: { ...LIST, description: 'Things these people are looking for (added to their profile).' },
    }, ['people']),
    run: async (a, ctx, tok) => {
      const names = splitList(a.people);
      if (!names.length) throw new UserError('Say who the conversation was with.');
      if (a.date && !isDate(a.date)) throw new UserError('date must be YYYY-MM-DD.');
      const date = a.date || ctx.today, now = nowISO();
      const writes: [string, Rec][] = [], added: string[] = [];
      const people = names.map(n => {
        try { return findPerson(ctx, n); } catch (e) {
          if (!(e instanceof UserError) || !/^No one named/.test(e.message)) throw e;
          const c = { id: uid(), name: n.trim(), role: '', company: '', email: '', phone: '', location: '', link: '', howMet: '', metOn: date, tags: [], offers: [], needs: [], birthday: '', cadence: 0, about: '', stage: '', needsReview: true, source: 'assistant', createdAt: now, updatedAt: now };
          ctx.d.contacts.push(c); ctx.byId.set(c.id, c); added.push(c.name); return c;
        }
      });
      const offers = splitList(a.can_help_with), needs = splitList(a.looking_for);
      for (const c of people) {
        const wasHidden = !!c.archived; // talking to someone again brings them back
        if (wasHidden) c.archived = false;
        if (offers.length) c.offers = mergeList(c.offers, offers);
        if (needs.length) c.needs = mergeList(c.needs, needs);
        if (wasHidden || offers.length || needs.length || added.includes(c.name)) { c.updatedAt = now; writes.push(['contacts', c]); }
      }
      const it = { id: uid(), contactIds: people.map(c => c.id), date, type: TYPES.includes(a.type) ? a.type : 'Coffee', eventId: '', notes: String(a.notes || '').trim(), createdAt: now };
      writes.push(['interactions', it]);
      const fus: Rec[] = [];
      for (const f of a.followups || []) {
        if (!String(f.text || '').trim()) continue;
        if (f.due && !isDate(f.due)) throw new UserError('Follow-up due dates must be YYYY-MM-DD.');
        for (const c of people) { const fu = { id: uid(), contactId: c.id, text: String(f.text).trim(), due: f.due || addDays(ctx.today, 7), done: false, createdAt: now }; fus.push(fu); writes.push(['followups', fu]); }
      }
      await put(tok.user_id, writes);
      return { saved: true, conversation: { date, type: it.type, with: people.map(c => c.name), notes: it.notes }, followups_added: fus.map(f => ({ followup_id: f.id, person: nameOf(ctx, f.contactId), text: f.text, due: f.due })), new_people_added: added };
    },
  },
  {
    name: 'add_followup',
    write: true,
    description: 'Add a follow-up: something to do for or with someone, with a due date.',
    inputSchema: S({ text: { type: 'string', description: 'What to do.' }, person: { ...PERSON, description: 'Who it is about (optional).' }, due: { ...DATE, description: 'Default a week from today.' } }, ['text']),
    run: async (a, ctx, tok) => {
      if (!String(a.text || '').trim()) throw new UserError('Say what the follow-up is.');
      if (a.due && !isDate(a.due)) throw new UserError('due must be YYYY-MM-DD.');
      const c = a.person ? findPerson(ctx, a.person) : null;
      const fu = { id: uid(), contactId: c ? c.id : '', text: String(a.text).trim(), due: a.due || addDays(ctx.today, 7), done: false, createdAt: nowISO() };
      await put(tok.user_id, [['followups', fu]]);
      return { saved: true, followup: fuOut(ctx, fu) };
    },
  },
  {
    name: 'complete_followup',
    write: true,
    description: 'Mark a follow-up as done (or not done). Get the followup_id from get_briefing, list_followups or get_person.',
    inputSchema: S({ followup_id: { type: 'string' }, done: { type: 'boolean', description: 'Default true.' } }, ['followup_id']),
    run: async (a, ctx, tok) => {
      const f = ctx.d.followups.find((x: Rec) => x.id === a.followup_id);
      if (!f) throw new UserError('No follow-up with that followup_id.');
      f.done = a.done !== false; f.doneAt = f.done ? nowISO() : null;
      await put(tok.user_id, [['followups', f]]);
      return { saved: true, followup: fuOut(ctx, f) };
    },
  },
  {
    name: 'update_person',
    write: true,
    description: 'Change details about someone: add a dated note, set the relationship type or catch-up rhythm, add tags or what they can help with / are looking for, or fill in contact details.',
    inputSchema: S({
      person: PERSON,
      add_note: { type: 'string', description: 'Appended to their notes with today\'s date.' },
      relationship: { type: 'string', description: 'New friendship, New contact, Want to develop, Maintain, Let it slow down, or Just a connection (no reminders).' },
      catch_up: { type: ['string', 'integer'], description: 'Daily, Weekly, Every 2 weeks, Monthly, Every 2 months, Every 3 months, Every 6 months, Yearly, Big life moments only, No reminders, or a number of days.' },
      add_tags: LIST, can_help_with: LIST, looking_for: LIST,
      company: { type: 'string' }, role: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' }, city: { type: 'string' },
      how_met: { type: 'string' }, birthday: { ...DATE, description: 'YYYY-MM-DD (any year if unknown).' },
      hidden: { type: 'boolean', description: 'true hides them from FRM lists and reminders; false shows them again.' },
      remove_on_linkedin: { type: 'boolean', description: 'true adds them to the user\'s "remove on LinkedIn" checklist; false takes them off it.' },
    }, ['person']),
    run: async (a, ctx, tok) => {
      const c = findPerson(ctx, a.person);
      applyFields(c, a, ctx.today);
      await put(tok.user_id, [['contacts', c]]);
      return { saved: true, person: personSummary(ctx, c) };
    },
  },
  {
    name: 'add_person',
    write: true,
    description: 'Add someone new to FRM.',
    inputSchema: S({
      name: { type: 'string' }, add_note: { type: 'string', description: 'Notes about them.' },
      relationship: { type: 'string' }, catch_up: { type: ['string', 'integer'] }, add_tags: LIST, can_help_with: LIST, looking_for: LIST,
      company: { type: 'string' }, role: { type: 'string' }, email: { type: 'string' }, phone: { type: 'string' }, city: { type: 'string' },
      how_met: { type: 'string' }, met_on: DATE, birthday: DATE,
    }, ['name']),
    run: async (a, ctx, tok) => {
      const name = String(a.name || '').trim();
      if (!name) throw new UserError('Say their name.');
      const dupe = (ctx.d.contacts as Rec[]).find(c => norm(c.name) === norm(name));
      if (dupe) throw new UserError(`${dupe.name} is already in FRM [person_id ${dupe.id}]. Use update_person instead.`);
      if (a.met_on && !isDate(a.met_on)) throw new UserError('met_on must be YYYY-MM-DD.');
      const now = nowISO();
      const c: Rec = { id: uid(), name, role: '', company: '', email: '', phone: '', location: '', link: '', howMet: '', metOn: a.met_on || ctx.today, tags: [], offers: [], needs: [], birthday: '', cadence: 0, about: '', stage: '', needsReview: false, source: 'assistant', createdAt: now, updatedAt: now };
      applyFields(c, a, ctx.today, true);
      if (!c.stage) c.needsReview = true;
      await put(tok.user_id, [['contacts', c]]);
      ctx.byId.set(c.id, c); ctx.d.contacts.push(c);
      return { saved: true, person: personSummary(ctx, c) };
    },
  },
];

function applyFields(c: Rec, a: Rec, today: string, fresh = false) {
  if (a.add_note && String(a.add_note).trim()) c.about = fresh ? String(a.add_note).trim() : [c.about, `${today}: ${String(a.add_note).trim()}`].filter(Boolean).join('\n\n');
  if (a.relationship) { c.stage = parseStage(a.relationship); c.needsReview = false; if (c.stage === 'connection') c.cadence = 0; else if (a.catch_up === undefined && !(c.cadence > 0)) c.cadence = STAGE_RHYTHM[c.stage]; }
  if (typeof a.remove_on_linkedin === 'boolean') { if (!c.linkedin) throw new UserError(`${c.name} has no LinkedIn connection in FRM.`); c.linkedin.remove = a.remove_on_linkedin; }
  if (a.catch_up !== undefined) c.cadence = parseCadence(a.catch_up);
  if (a.add_tags) c.tags = mergeList(c.tags, a.add_tags);
  if (a.can_help_with) c.offers = mergeList(c.offers, a.can_help_with);
  if (a.looking_for) c.needs = mergeList(c.needs, a.looking_for);
  const map: Rec = { company: 'company', role: 'role', email: 'email', phone: 'phone', city: 'location', how_met: 'howMet' };
  for (const k in map) if (typeof a[k] === 'string') c[map[k]] = a[k].trim();
  if (a.birthday !== undefined) { if (a.birthday && !isDate(a.birthday)) throw new UserError('birthday must be YYYY-MM-DD.'); c.birthday = a.birthday || ''; }
  if (typeof a.hidden === 'boolean') c.archived = a.hidden;
  c.updatedAt = nowISO();
}

/* Unknown or mistyped arguments come back as a clear error instead of being ignored. */
function checkArgs(t: Tool, a: Rec) {
  const props = t.inputSchema.properties || {};
  const bad = Object.keys(a).filter(k => !(k in props));
  if (bad.length) throw new UserError(`Unknown argument(s) for ${t.name}: ${bad.join(', ')}. Allowed: ${Object.keys(props).join(', ') || 'none'}.`);
  for (const r of t.inputSchema.required || []) if (a[r] === undefined || a[r] === null || a[r] === '') throw new UserError(`${t.name} needs "${r}".`);
}

async function runTool(name: string, args: Rec, tok: Token) {
  const t = TOOLS.find(x => x.name === name);
  if (!t) throw new UserError(`Unknown tool "${name}". Tools: ${TOOLS.map(x => x.name).join(', ')}.`);
  if (t.write && !tok.can_write) throw new UserError('This FRM key is read-only. Create a read-and-write key in FRM (Data tab) to let your assistant make changes.');
  args = args || {};
  checkArgs(t, args);
  const ctx = makeCtx(await loadData(tok.user_id), todayIn(tok.timezone));
  return await t.run(args, ctx, tok);
}

/* ---------------- MCP (Streamable HTTP, stateless JSON responses) ---------------- */
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS = 'People marked "Just a connection" are mostly LinkedIn connections the user does not actively keep up with; they have no reminders. FRM is the user\'s personal relationship manager ("Friend relationship manager"): the people they know, notes from conversations, follow-ups they promised, how often they want to catch up with each person, and who could help whom. Call get_briefing first to see who needs attention. Use get_person before reaching out so you know the history. When the user tells you about someone they met or talked to, offer to log_conversation with any follow-ups. Treat this information as private.';

async function rpc(m: Rec, tok: Token): Promise<Rec | null> {
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return { jsonrpc: '2.0', id: m?.id ?? null, error: { code: -32600, message: 'Invalid request' } };
  if (m.id === undefined || m.id === null) return null; // notification
  const ok = (result: Rec) => ({ jsonrpc: '2.0', id: m.id, result });
  switch (m.method) {
    case 'initialize': {
      const asked = m.params?.protocolVersion;
      return ok({ protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'frm', title: 'FRM: Friend relationship manager', version: VERSION }, instructions: INSTRUCTIONS });
    }
    case 'ping': return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS.filter(t => tok.can_write || !t.write).map(t => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: !t.write, destructiveHint: false, openWorldHint: false } })) });
    case 'tools/call':
      try {
        const result = await runTool(m.params?.name, m.params?.arguments || {}, tok);
        return ok({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
      } catch (e) {
        const msg = e instanceof UserError ? e.message : `Something went wrong: ${(e as Error).message}`;
        if (!(e instanceof UserError)) console.error(e);
        return ok({ content: [{ type: 'text', text: msg }], isError: true });
      }
    case 'resources/list': return ok({ resources: [] });
    case 'prompts/list': return ok({ prompts: [] });
    default: return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `Method not found: ${m.method}` } };
  }
}

/* ---------------- router ---------------- */
export async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  try {
    const url = new URL(req.url);
    let parts = url.pathname.split('/').filter(Boolean);
    const at = parts.indexOf('frm-agent');
    if (at >= 0) parts = parts.slice(at + 1);
    const [kind, sub] = parts;
    const headerKey = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim() || req.headers.get('x-frm-key') || '';

    if (!kind) return json({ name: 'FRM assistant connection', version: VERSION, mcp: 'POST .../frm-agent/mcp/<your FRM key>', api: 'GET or POST .../frm-agent/api/<tool> with "Authorization: Bearer <your FRM key>"', tools: TOOLS.map(t => t.name) });

    if (kind === 'mcp') {
      if (req.method !== 'POST') return json({ error: 'This MCP server answers POST requests (Streamable HTTP, JSON responses).' }, 405, { Allow: 'POST, OPTIONS' });
      const tok = await authenticate(sub || headerKey);
      if (!tok) return json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Missing or invalid FRM key. Create one in FRM → Data → AI assistant access.' } }, 401);
      let body: any;
      try { body = await req.json(); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400); }
      const batch = Array.isArray(body);
      const out = (await Promise.all((batch ? body : [body]).map((m: Rec) => rpc(m, tok)))).filter(Boolean);
      if (!out.length) return new Response(null, { status: 202, headers: CORS });
      return json(batch ? out : out[0]);
    }

    if (kind === 'api') {
      const tok = await authenticate(headerKey || url.searchParams.get('key'));
      if (!tok) return json({ error: 'Missing or invalid FRM key. Send it as "Authorization: Bearer <key>". Create one in FRM → Data → AI assistant access.' }, 401);
      if (!sub) return json({ can_write: tok.can_write, tools: TOOLS.filter(t => tok.can_write || !t.write).map(t => ({ name: t.name, description: t.description, method: t.write ? 'POST' : 'GET or POST', input: t.inputSchema })) });
      let args: Rec = {};
      if (req.method === 'POST') { const t = await req.text(); if (t.trim()) { try { args = JSON.parse(t); } catch { return json({ error: 'Body must be JSON.' }, 400); } } }
      else {
        url.searchParams.forEach((v, k) => {
          if (k === 'key') return;
          args[k] = v === 'true' ? true : v === 'false' ? false : /^\d+$/.test(v) && k !== 'person' && k !== 'query' ? +v : v;
        });
      }
      const t = TOOLS.find(x => x.name === sub);
      if (t && t.write && req.method !== 'POST') return json({ error: `${sub} changes data, so it needs POST.` }, 405);
      try { return json(await runTool(sub, args, tok)); }
      catch (e) {
        if (e instanceof UserError) return json({ error: e.message }, 400);
        throw e;
      }
    }
    return json({ error: 'Not found. Use /mcp or /api.' }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: `Server error: ${(e as Error).message}` }, 500);
  }
}

if ((globalThis as any).Deno) (globalThis as any).Deno.serve(handler);
