{
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
};
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const MONTH = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DAY = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

/* ---------- sports ---------- */
const GROUPS = [
  ['Swim', /swim/i], ['Run', /run|treadmill|track|jog/i], ['Ride', /cycl|bik|ride|spin|gravel/i],
  ['Hike', /hik|mountaineer|trek/i], ['Walk', /walk/i], ['Ski', /ski|snowboard/i],
  ['Row', /row|paddl|kayak|canoe/i], ['Strength', /strength|weight|hiit|cardio|crossfit|bootcamp/i],
  ['Yoga', /yoga|pilates|breath|stretch|mobility|meditat/i]
];
const groupOf = t => (GROUPS.find(([, r]) => r.test(t)) || ['Other'])[0];
const VERB = { Run: 'ran', Ride: 'rode', Swim: 'swam', Hike: 'hiked', Walk: 'walked', Ski: 'skied', Row: 'rowed' };
const NOUN = { Run: 'Running', Ride: 'Riding', Swim: 'Swimming', Hike: 'Hiking', Walk: 'Walking', Ski: 'Skiing', Row: 'Rowing', Strength: 'Strength', Yoga: 'Yoga and mobility', Other: 'Everything else' };
const DISTANCE_SPORTS = new Set(['Run', 'Ride', 'Swim', 'Hike', 'Walk', 'Ski', 'Row']);
const pretty = t => { t = String(t || 'activity').replace(/[_-]+/g, ' ').trim().toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };

/* ---------- parsing ---------- */
function mk(p) {
  const dt = Date.UTC(p.y, p.mo, p.d);
  const key = `${p.y}-${String(p.mo + 1).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
  return { ...p, key, day: Math.round(dt / 864e5), dow: new Date(dt).getUTCDay(), group: groupOf(p.type), type: pretty(p.type) };
}
function parseStamp(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (m) return { y: +m[1], mo: m[2] - 1, d: +m[3], h: +(m[4] ?? 12), mi: +(m[5] ?? 0) };
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,?\s+(\d{1,2}):(\d{2})\s*([ap]m)?)?/i);
  if (m) { let h = +(m[4] ?? 12); if (m[6]) h = h % 12 + (/p/i.test(m[6]) ? 12 : 0); return { y: +m[3], mo: m[1] - 1, d: +m[2], h, mi: +(m[5] ?? 0) }; }
  return null;
}
const num = s => { s = String(s ?? '').replace(/,/g, '').trim(); if (!s || s === '--') return null; const n = parseFloat(s); return Number.isFinite(n) ? n : null; };
const hms = s => { s = String(s ?? '').trim(); if (!s || s === '--') return 0; return s.split(':').reduce((a, b) => a * 60 + (parseFloat(b) || 0), 0); };

function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows;
}

function fromCsv(rows, imperial) {
  const h = rows[0].map(x => x.replace(/^\uFEFF/, '').trim().toLowerCase());
  const col = (...names) => { for (const n of names) { const i = h.indexOf(n); if (i >= 0) return i; } return -1; };
  const c = { type: col('activity type', 'type'), date: col('date', 'start time', 'start'), title: col('title', 'name'),
    dist: col('distance'), kcal: col('calories'), time: col('time', 'elapsed time', 'duration'), mtime: col('moving time'),
    hr: col('avg hr', 'average heart rate'), mhr: col('max hr', 'max heart rate'), asc: col('total ascent', 'elevation gain') };
  if (c.date < 0) throw new Error('That CSV has no Date column. Export it from Garmin Connect: Activities, All activities, Export CSV.');
  return rows.slice(1).filter(r => r.length > 2).map(r => {
    const p = parseStamp(r[c.date]); if (!p) return null;
    const type = r[c.type] || 'Activity';
    let km = num(r[c.dist]) || 0;
    if (/swim/i.test(type) && km > 20) km = km * (imperial ? 0.9144 : 1) / 1000;
    else if (imperial) km *= 1.609344;
    const el = num(r[c.asc]) || 0;
    return mk({ ...p, id: 'c' + r[c.date] + type, type, name: r[c.title] || '', km,
      sec: hms(r[c.time]) || hms(r[c.mtime]), elev: imperial ? el * 0.3048 : el,
      kcal: num(r[c.kcal]) || 0, avgHr: num(r[c.hr]), maxHr: num(r[c.mhr]) });
  }).filter(Boolean);
}

function fromJson(data) {
  let list = Array.isArray(data) ? data : [data];
  list = list.flatMap(x => x?.summarizedActivitiesExport || x?.activities || (x && (x.activityId || x.startTimeLocal) ? [x] : []));
  if (!list.length) throw new Error('No activities found in that JSON. Look for the file ending in summarizedActivities.json.');
  const out = list.map(a => {
    const api = typeof a.startTimeLocal === 'string';
    let p;
    if (api) p = parseStamp(a.startTimeLocal);
    else {
      const t = a.startTimeLocal ?? a.beginTimestamp ?? a.startTimeGmt; if (t == null) return null;
      const d = new Date(t); p = { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
    }
    if (!p) return null;
    const type = a.activityType?.typeKey || (typeof a.activityType === 'string' ? a.activityType : '') || a.sportType || 'activity';
    // Account export stores centimetres and milliseconds; the Connect API stores metres and seconds.
    return mk({ ...p, id: 'g' + (a.activityId ?? (p.y + '-' + p.mo + '-' + p.d + '-' + p.h + p.mi + type)), type, name: a.name || '',
      km: (a.distance || 0) / (api ? 1000 : 100000),
      sec: (a.duration ?? a.elapsedDuration ?? a.movingDuration ?? 0) / (api ? 1 : 1000),
      elev: (a.elevationGain || 0) / (api ? 1 : 100),
      kcal: a.calories || 0, avgHr: a.avgHr ?? a.averageHR ?? null, maxHr: a.maxHr ?? a.maxHR ?? null, bulk: !api });
  }).filter(Boolean);
  // Some account exports give energy in kilojoules: endurance sessions above ~1400 per hour can only be kJ.
  const r = out.filter(a => a.bulk && a.kcal && a.sec > 900 && /Run|Ride|Swim|Hike/.test(a.group)).map(a => a.kcal / (a.sec / 3600)).sort((x, y) => x - y);
  if (r.length && r[r.length >> 1] > 1400) out.forEach(a => { if (a.bulk) a.kcal /= 4.184; });
  return out;
}

/* ---------- sample data ---------- */
function sample() {
  let s = 20261219;
  const rnd = () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const pick = (lo, hi) => lo + rnd() * (hi - lo);
  const now = new Date(), out = [];
  const end = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  for (const y of [now.getFullYear() - 1, now.getFullYear()]) {
    const boost = y === now.getFullYear() ? 1 : 0.8;
    for (let t = Date.UTC(y, 0, 1); t < Date.UTC(y + 1, 0, 1) && t <= end; t += 864e5) {
      const d = new Date(t), dow = d.getUTCDay(), mo = d.getUTCMonth();
      const season = 0.75 + 0.35 * Math.sin((mo - 2) / 12 * 2 * Math.PI);
      const add = (type, name, km, sec, elev, h, hr) => out.push(mk({ y, mo, d: d.getUTCDate(), h, mi: Math.floor(pick(0, 59)), id: 's' + t + type, type, name, km, sec, elev, kcal: sec / 3600 * pick(380, 720), avgHr: hr, maxHr: hr + Math.round(pick(14, 30)) }));
      if ([1, 3, 5].includes(dow) && rnd() < 0.82 * boost * season) {
        const km = dow === 3 ? pick(8, 13) : pick(5, 9), pace = pick(290, 345);
        add('running', dow === 3 ? 'Tempo run' : 'Easy run', km, km * pace, km * pick(4, 14), rnd() < 0.7 ? 6 : 18, Math.round(pick(140, 158)));
      }
      if (dow === 0 && rnd() < 0.85 * boost) {
        const km = pick(14, 24) + (mo > 6 && mo < 10 ? 6 : 0), pace = pick(310, 360);
        add('running', 'Long run', km, km * pace, km * pick(6, 18), 7, Math.round(pick(142, 152)));
      }
      if (dow === 6 && rnd() < 0.8 * season * boost) {
        const km = pick(40, 95), spd = pick(24, 29);
        add(mo > 3 && mo < 9 ? 'road_biking' : 'indoor_cycling', 'Saturday ride', km, km / spd * 3600, km * pick(5, 13), 8, Math.round(pick(128, 145)));
      }
      if (dow === 2 && rnd() < 0.7 * boost) { const km = pick(1.6, 3); add('lap_swimming', 'Pool swim', km, km * pick(1150, 1320), 0, 19, Math.round(pick(125, 140))); }
      if (dow === 4 && rnd() < 0.65) add('strength_training', 'Gym session', 0, pick(2400, 3600), 0, 18, Math.round(pick(105, 122)));
      if (dow === 6 && mo >= 5 && mo <= 8 && rnd() < 0.3) { const km = pick(9, 18); add('hiking', 'Ridge hike', km, km * pick(800, 1050), km * pick(60, 95), 9, Math.round(pick(118, 132))); }
    }
  }
  return out;
}

/* ---------- state ---------- */
const state = { sources: [], acts: [], unit: LS.get('yir.unit', 'km'), csvUnits: LS.get('yir.csvUnits', 'metric'), year: null, sample: true };

function rebuild() {
  if (!state.sources.length) { state.acts = sample(); state.sample = true; }
  else {
    const seen = new Map();
    for (const src of state.sources) {
      const list = src.kind === 'csv' ? fromCsv(src.rows, state.csvUnits === 'imperial') : src.acts;
      for (const a of list) { const k = `${a.key}T${a.h}:${a.mi}|${a.group}|${Math.round(a.km * 10)}`; if (!seen.has(k)) seen.set(k, a); }
    }
    state.acts = [...seen.values()]; state.sample = false;
  }
  const years = [...new Set(state.acts.map(a => a.y))].sort((a, b) => b - a);
  if (!years.includes(state.year)) state.year = years[0] ?? new Date().getFullYear();
  $('#year').innerHTML = years.map(y => `<option${y === state.year ? ' selected' : ''}>${y}</option>`).join('');
  $('#csvwrap').hidden = !state.sources.some(s => s.kind === 'csv');
  render();
}

/* ---------- formatting ---------- */
const fmt = (n, d = 0) => Number(n).toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });
const dU = () => state.unit === 'mi' ? 'mi' : 'km';
const dist = km => state.unit === 'mi' ? km / 1.609344 : km;
const fDist = (km, d) => fmt(dist(km), d ?? (dist(km) >= 100 ? 0 : 1));
const eU = () => state.unit === 'mi' ? 'ft' : 'm';
const fElev = m => fmt(state.unit === 'mi' ? m / 0.3048 : m);
const fDur = sec => { const h = Math.floor(sec / 3600), m = Math.round(sec % 3600 / 60); return h ? `${h}h ${String(m).padStart(2, '0')}m` : `${m} min`; };
const fPace = secPerKm => { const s = Math.round(state.unit === 'mi' ? secPerKm * 1.609344 : secPerKm); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} /${dU()}`; };
const fDate = a => `${MON[a.mo]} ${a.d}`;
const unit = u => `<span class="unit">${u}</span>`;

/* ---------- stats ---------- */
function compute(year) {
  const acts = state.acts.filter(a => a.y === year);
  const T = { n: acts.length, km: 0, sec: 0, elev: 0, kcal: 0 };
  const groups = {}, months = Array.from({ length: 12 }, () => ({ sec: 0, km: 0, n: 0 })), hours = Array(24).fill(0), dows = Array(7).fill(0), days = new Map();
  for (const a of acts) {
    T.km += a.km; T.sec += a.sec; T.elev += a.elev; T.kcal += a.kcal;
    const g = groups[a.group] ||= { name: a.group, n: 0, km: 0, sec: 0, elev: 0 };
    g.n++; g.km += a.km; g.sec += a.sec; g.elev += a.elev;
    const m = months[a.mo]; m.sec += a.sec; m.km += a.km; m.n++;
    hours[a.h]++; dows[a.dow]++;
    days.set(a.day, (days.get(a.day) || 0) + a.sec);
  }
  const sorted = [...days.keys()].sort((a, b) => a - b);
  let best = { len: 0 }, cur = null;
  for (const d of sorted) {
    if (cur && d === cur.end + 1) { cur.end = d; cur.len++; } else cur = { start: d, end: d, len: 1 };
    if (cur.len > best.len) best = { ...cur };
  }
  const weeks = new Set(acts.map(a => Math.floor((a.day + 4) / 7))).size;
  const top = (list, f) => list.reduce((b, a) => (f(a) > (b ? f(b) : -Infinity) ? a : b), null);
  const runs = acts.filter(a => a.group === 'Run' && a.km >= 4.9 && a.sec > 0);
  const hr = acts.filter(a => a.avgHr > 40);
  const prev = state.acts.filter(a => a.y === year - 1);
  return {
    year, acts, T, days, streak: best, weeks, hours, dows, months,
    groups: Object.values(groups).sort((a, b) => b.sec - a.sec),
    types: Object.values(acts.reduce((m, a) => { const t = m[a.type] ||= { name: a.type, n: 0, sec: 0, km: 0 }; t.n++; t.sec += a.sec; t.km += a.km; return m; }, {})).sort((a, b) => b.n - a.n || b.sec - a.sec),
    longest: top(acts.filter(a => a.km > 0), a => a.km),
    lengthiest: top(acts, a => a.sec),
    climb: top(acts.filter(a => a.elev > 0), a => a.elev),
    fastRun: top(runs, a => -a.sec / a.km),
    hard: top(hr, a => a.avgHr),
    hr: hr.length >= 5 ? { n: hr.length, avg: hr.reduce((s, a) => s + a.avgHr * a.sec, 0) / hr.reduce((s, a) => s + a.sec, 0), max: top(acts.filter(a => a.maxHr), a => a.maxHr) } : null,
    prev: prev.length ? { sec: prev.reduce((s, a) => s + a.sec, 0), km: prev.reduce((s, a) => s + a.km, 0), n: prev.length } : null
  };
}

/* ---------- cards ---------- */
const SAVE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/></svg>';
const SAVE_BTN = `<button class="csave ui" type="button" aria-label="Save this card as an image">${SAVE_ICON}<span>Save</span></button>`;
function cards(S) {
  const { T, year } = S, out = [];
  const lead = S.groups[0];
  const card = (cls, html) => out.push(`<article class="card ${cls}" aria-roledescription="slide">${html}${SAVE_BTN}</article>`);
  if (!T.n) {
    card('coral', `<p class="kick">Year in motion</p><p class="huge">${year}</p><h2>No activities recorded in ${year}.</h2><p class="foot">Pick another year above.</p>`);
    return out;
  }

  // 1 cover
  card('coral', `<p class="kick">Year in motion</p><p class="huge">${year}</p>
    <h2>${fmt(T.n)} activities across ${fmt(S.days.size)} active days.</h2>
    <div class="push">${S.groups.slice(0, 4).map(g => `<span class="chip">${esc(NOUN[g.name])} · ${fmt(g.n)}</span>`).join('')}</div>
    <p class="foot ui">Swipe or use the arrows to see the rest.</p>`);

  // 2 totals
  const yoy = S.prev ? Math.round((T.sec / S.prev.sec - 1) * 100) : null;
  card('teal', `<p class="kick">The totals</p>
    <h2>You moved for <em>${fmt(T.sec / 3600)} hours</em>.</h2>
    <div class="stats push">
      <div><span class="big">${fDist(T.km, 0)}${unit(dU())}</span><br><span class="lbl">Distance</span></div>
      <div><span class="big">${fElev(T.elev)}${unit(eU())}</span><br><span class="lbl">Elevation gain</span></div>
      <div><span class="big">${fmt(T.kcal)}</span><br><span class="lbl">Calories burned</span></div>
      <div><span class="big">${fmt(T.sec / 3600 / S.weeks, 1)}${unit('h')}</span><br><span class="lbl">Per active week</span></div>
    </div>
    <p class="foot">${yoy == null ? `About ${fmt(T.sec / 60 / T.n)} minutes per session on average.` : `${yoy >= 0 ? '+' : ''}${yoy}% time compared with ${year - 1}, over ${fmt(T.n - S.prev.n >= 0 ? T.n - S.prev.n : S.prev.n - T.n)} ${T.n >= S.prev.n ? 'more' : 'fewer'} sessions.`}</p>`);

  // 3 biggest sport
  const leadActs = S.acts.filter(a => a.group === lead.name);
  const isDist = DISTANCE_SPORTS.has(lead.name) && lead.km > 0;
  const leadBest = isDist ? leadActs.reduce((b, a) => a.km > b.km ? a : b) : leadActs.reduce((b, a) => a.sec > b.sec ? a : b);
  const verb = VERB[lead.name];
  card('sky', `<p class="kick">Biggest sport</p>
    <h2><em>${esc(NOUN[lead.name])}</em> was your biggest sport.</h2>
    <p class="huge push">${Math.round(lead.sec / T.sec * 100)}<span class="unit">%</span></p>
    <p class="lbl">of your training time${verb && isDist ? `. You ${verb} ${fDist(lead.km, 0)} ${dU()}` : ''}.</p>
    <div class="stats push">
      <div><span class="big">${fmt(lead.n)}</span><br><span class="lbl">Sessions</span></div>
      <div><span class="big">${fmt(lead.sec / 3600)}${unit('h')}</span><br><span class="lbl">Time</span></div>
      <div><span class="big">${isDist ? fDist(lead.km / lead.n, 1) + unit(dU()) : fmt(lead.sec / 60 / lead.n) + unit('min')}</span><br><span class="lbl">Average session</span></div>
      <div><span class="big">${isDist ? fDist(leadBest.km, 1) + unit(dU()) : fDur(leadBest.sec)}</span><br><span class="lbl">Longest, ${fDate(leadBest)}</span></div>
    </div>`);

  // 4 sports ranked
  const maxG = lead.sec || 1;
  card('white', `<p class="kick">Your sports</p>
    <h2>${S.groups.length > 1 ? `<em>${S.groups.length} sports</em>, ranked by time.` : `All in on <em>${esc(NOUN[lead.name].toLowerCase())}</em>.`}</h2>
    <div class="rows push">${S.groups.slice(0, 6).map(g => `<div class="row"><div class="t"><span>${esc(NOUN[g.name])}</span><span>${fmt(g.sec / 3600)} h${DISTANCE_SPORTS.has(g.name) && g.km ? ` · ${fDist(g.km, 0)} ${dU()}` : ` · ${fmt(g.n)}×`}</span></div><div class="track"><div class="fill" style="width:${(g.sec / maxG * 100).toFixed(1)}%"></div></div></div>`).join('')}</div>
    <p class="foot">${S.groups.length > 6 ? `Plus ${S.groups.length - 6} more. ` : ''}Each bar is hours spent.</p>`);

  // 5 activity types
  const topT = S.types[0], maxT = topT.n;
  card('teal', `<p class="kick">Top activity types</p>
    <h2><em>${esc(topT.name)}</em> was your go-to, ${topT.n === 1 ? 'once' : topT.n === 2 ? 'twice' : fmt(topT.n) + ' times'}.</h2>
    <div class="rows push">${S.types.slice(0, 6).map(t => `<div class="row"><div class="t"><span>${esc(t.name)}</span><span>${fmt(t.n)}× · ${fmt(t.sec / 3600)} h</span></div><div class="track"><div class="fill" style="width:${(t.n / maxT * 100).toFixed(1)}%"></div></div></div>`).join('')}</div>
    <p class="foot">${S.types.length} activity type${S.types.length > 1 ? 's' : ''} as Garmin labels them, ranked by count.</p>`);

  // 4 months
  const maxM = Math.max(...S.months.map(m => m.sec)) || 1;
  const bm = S.months.indexOf(S.months.find(m => m.sec === maxM));
  card('white', `<p class="kick">Month by month</p>
    <h2><em>${MONTH[bm]}</em> was your biggest month.</h2>
    <p class="lbl">${fmt(S.months[bm].sec / 3600, 1)} hours over ${S.months[bm].n} sessions${S.months[bm].km ? `, ${fDist(S.months[bm].km)} ${dU()}` : ''}.</p>
    <div class="cols12 push">${S.months.map((m, i) => `<div class="${i === bm ? 'hi' : ''}" title="${MONTH[i]}: ${fmt(m.sec / 3600, 1)} h"><i style="height:${(m.sec / maxM * 100).toFixed(1)}%"></i><b>${MON[i][0]}</b></div>`).join('')}</div>
    <p class="lbl">Hours per month</p>`);

  // 5 consistency
  const lvl = sec => !sec ? '' : sec < 1800 ? 'l1' : sec < 3600 ? 'l2' : sec < 5400 ? 'l3' : 'l4';
  let cal = '';
  for (let m = 0; m < 12; m++) {
    const f = Math.round(Date.UTC(year, m, 1) / 864e5), n = new Date(Date.UTC(year, m + 1, 0)).getUTCDate();
    let c = '<i class="x"></i>'.repeat(new Date(f * 864e5).getUTCDay());
    for (let d = 0; d < n; d++) c += `<i class="${lvl(S.days.get(f + d) || 0)}"></i>`;
    cal += `<div><b>${MON[m]}</b><div class="mcal">${c}</div></div>`;
  }
  const sd = n => { const x = new Date(n * 864e5); return `${MON[x.getUTCMonth()]} ${x.getUTCDate()}`; };
  const topDow = S.dows.indexOf(Math.max(...S.dows));
  card('teal', `<p class="kick">Consistency</p>
    <h2>Longest streak: <em>${S.streak.len} day${S.streak.len > 1 ? 's' : ''}</em>.</h2>
    <p class="lbl">${S.streak.len > 1 ? `${sd(S.streak.start)} to ${sd(S.streak.end)}` : 'One day at a time'}. Active in ${S.weeks} of 52 weeks.</p>
    <div class="cal push" role="img" aria-label="Calendar of active days in ${year}; brighter squares mean longer sessions">${cal}</div>
    <div class="stats"><div><span class="big">${fmt(S.days.size)}</span><br><span class="lbl">Active days</span></div><div><span class="big">${DAY[topDow].slice(0, 3)}</span><br><span class="lbl">Your favourite day (${S.dows[topDow]} sessions)</span></div></div>`);

  // 6 time of day
  const bands = [['an early riser', 4, 9], ['a morning mover', 9, 12], ['a lunchtime regular', 12, 14], ['an afternoon athlete', 14, 18], ['an evening trainer', 18, 22], ['a night owl', 22, 28]];
  const share = bands.map(([n, a, b]) => [n, a, b, Array.from({ length: b - a }, (_, i) => S.hours[(a + i) % 24]).reduce((x, y) => x + y, 0)]);
  const bb = share.reduce((b, x) => x[3] > b[3] ? x : b);
  const maxH = Math.max(...S.hours) || 1;
  const inBand = h => (h >= bb[1] && h < bb[2]) || h + 24 < bb[2] && h + 24 >= bb[1];
  const hh = h => h === 0 ? '12am' : h < 12 ? h + 'am' : h === 12 ? '12pm' : (h - 12) + 'pm';
  card('coral', `<p class="kick">When you train</p>
    <h2>You're <em>${bb[0]}</em>.</h2>
    <p>${Math.round(bb[3] / T.n * 100)}% of sessions started between ${hh(bb[1])} and ${hh(bb[2] % 24)}. Your most common start: ${hh(S.hours.indexOf(maxH))}.</p>
    <div class="push"><div class="hours">${S.hours.map((n, h) => `<i class="${inBand(h) ? 'hi' : ''}" style="height:${(n / maxH * 100).toFixed(1)}%" title="${hh(h)}: ${n}"></i>`).join('')}</div>
    <div class="axis"><span>12am</span><span>6am</span><span>12pm</span><span>6pm</span><span>11pm</span></div></div>`);

  // 7 highlights
  const recs = [
    S.longest && ['Longest distance', S.longest, `${fDist(S.longest.km)}${unit(dU())}`],
    S.lengthiest && ['Longest session', S.lengthiest, fDur(S.lengthiest.sec)],
    S.climb && S.climb.elev > 50 && ['Most climbing', S.climb, `${fElev(S.climb.elev)}${unit(eU())}`],
    S.fastRun && ['Fastest run pace, 5 km or more', S.fastRun, fPace(S.fastRun.sec / S.fastRun.km).replace(/ \/(\w+)/, (_, u) => unit('/' + u))],
    S.hard && ['Highest average heart rate', S.hard, `${Math.round(S.hard.avgHr)}${unit('bpm')}`]
  ].filter(Boolean);
  card('sky', `<p class="kick">Highlights</p>
    <h2>Your <em>biggest days</em> of ${year}.</h2>
    <ul class="recs push">${recs.map(([k, a, v]) => `<li><span class="k">${k}</span><span class="v">${v}</span><span class="n">${esc(a.name || a.type)} · ${fDate(a)}</span></li>`).join('')}</ul>`);

  // 8 perspective
  const earth = T.km / 40075, ev = T.elev / 8849, frac = Math.min(earth % 1 || (earth ? 1 : 0), 1), C = 2 * Math.PI * 80;
  const laps = Math.floor(earth);
  card('white', `<p class="kick">In perspective</p>
    <h2>${laps >= 1 ? `<em>${fmt(earth, 2)}×</em> around the Earth.` : `<em>${Math.round(earth * 100)}%</em> of the way around the Earth.`}</h2>
    <svg class="ring push" viewBox="0 0 200 200" role="img" aria-label="${Math.round(earth * 100)}% of Earth's circumference">
      <circle cx="100" cy="100" r="80" fill="none" stroke="#bfe8f2" stroke-width="22"/>
      <circle cx="100" cy="100" r="80" fill="none" stroke="#d6372c" stroke-width="22" stroke-linecap="round" stroke-dasharray="${(frac * C).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 100 100)"/>
      <text x="100" y="98" text-anchor="middle" font-size="40" fill="#0b2a2f">${fDist(T.km, 0)}</text>
      <text x="100" y="124" text-anchor="middle" font-size="16" fill="#0b2a2f">${dU()} of 40,075 km</text>
    </svg>
    <div class="stats">
      <div><span class="big">${fmt(ev, 1)}×</span><br><span class="lbl">Everests climbed</span></div>
      <div><span class="big">${fmt(T.sec / 86400, 1)}</span><br><span class="lbl">Full days in motion</span></div>
    </div>`);

  // 9 heart
  if (S.hr) card('teal', `<p class="kick">Heart</p>
    <h2>Your heart averaged <em>${Math.round(S.hr.avg)} bpm</em> while training.</h2>
    <div class="stats push">
      <div><span class="big">${S.hr.max ? Math.round(S.hr.max.maxHr) : '–'}${unit('bpm')}</span><br><span class="lbl">Peak, ${S.hr.max ? esc(S.hr.max.type) + ' on ' + fDate(S.hr.max) : ''}</span></div>
      <div><span class="big">${fmt(S.hr.avg * T.sec / 60 / 1e6, 2)}${unit('M')}</span><br><span class="lbl">Heartbeats while active, about</span></div>
    </div>
    <p class="foot">From ${fmt(S.hr.n)} activities with heart rate recorded, weighted by duration.</p>`);

  // 10 outro
  card('coral', `<p class="kick">That's a wrap</p>
    <p class="huge">${year}</p>
    <h2>${fmt(T.sec / 3600)} hours, ${fDist(T.km, 0)} ${dU()}, ${fmt(S.days.size)} active days. See you out there in ${year + 1}.</h2>
    <p class="foot push ui">Save any card as an image, or use Copy summary below.</p>`);
  return out;
}

function summary(S) {
  const { T } = S;
  if (!T.n) return `No activities in ${S.year}.`;
  return [`My ${S.year} in motion`,
    `${fmt(T.n)} activities on ${fmt(S.days.size)} days, ${fmt(T.sec / 3600)} hours`,
    `${fDist(T.km, 0)} ${dU()} and ${fElev(T.elev)} ${eU()} of climbing`,
    `Biggest sport: ${NOUN[S.groups[0].name]} (${Math.round(S.groups[0].sec / T.sec * 100)}% of time)`,
    `Top activity type: ${S.types[0].name}, ${S.types[0].n}×`,
    `Top sports: ${S.groups.slice(0, 3).map(g => `${NOUN[g.name]} ${fmt(g.sec / 3600)} h`).join(', ')}`,
    `Longest streak: ${S.streak.len} days`,
    S.longest ? `Longest: ${fDist(S.longest.km)} ${dU()} ${S.longest.type.toLowerCase()} on ${fDate(S.longest)}` : ''
  ].filter(Boolean).join('\n');
}

/* ---------- render + deck ---------- */
const deck = $('#deck');
let current = null;
function render() {
  current = compute(state.year);
  deck.innerHTML = cards(current).join('');
  deck.scrollTo({ left: 0, behavior: 'instant' });
  $('#unit').value = state.unit; $('#csvunits').value = state.csvUnits;
  updatePos();
}
const cardEls = () => [...deck.children];
function idx() {
  const mid = deck.scrollLeft + deck.clientWidth / 2; let b = 0, bd = Infinity;
  cardEls().forEach((c, i) => { const d = Math.abs(c.offsetLeft + c.offsetWidth / 2 - mid); if (d < bd) { bd = d; b = i; } });
  return b;
}
function updatePos() { $('#pos').textContent = `${idx() + 1} / ${cardEls().length}`; }
function go(step) {
  const els = cardEls(); const i = Math.max(0, Math.min(els.length - 1, idx() + step));
  els[i]?.scrollIntoView({ inline: 'center', block: 'nearest' });
}
deck.addEventListener('scroll', () => requestAnimationFrame(updatePos), { passive: true });
$('#prev').addEventListener('click', () => go(-1));
$('#next').addEventListener('click', () => go(1));
deck.addEventListener('keydown', e => { if (e.key === 'ArrowRight') { e.preventDefault(); go(1); } if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); } });

$('#year').addEventListener('change', e => { state.year = +e.target.value; render(); });
$('#unit').addEventListener('change', e => { state.unit = e.target.value; LS.set('yir.unit', state.unit); render(); });
$('#csvunits').addEventListener('change', e => { state.csvUnits = e.target.value; LS.set('yir.csvUnits', state.csvUnits); rebuild(); });
$('#copy').addEventListener('click', async e => {
  const b = e.currentTarget;
  try { await navigator.clipboard.writeText(summary(current)); b.textContent = 'Copied'; }
  catch { b.textContent = 'Copy blocked'; }
  setTimeout(() => { b.textContent = 'Copy summary'; }, 1800);
});

/* ---------- save card as image ---------- */
const loadScript = src => new Promise((ok, no) => {
  const s = document.createElement('script'); s.src = src; s.onload = ok;
  s.onerror = () => no(new Error('Could not load the image renderer. Check your connection and try again.'));
  document.head.appendChild(s);
});
let imgLib = null, fontCSS = null, warmed = false, dl;
const loadImgLib = () => imgLib ||= loadScript('https://cdn.jsdelivr.net/npm/html-to-image@1.11.11/dist/html-to-image.js').then(() => window.htmlToImage, e => { imgLib = null; throw e; });
// The image is drawn from an SVG snapshot, which only sees fonts handed to it as data URIs.
async function fontEmbed() {
  if (fontCSS) return fontCSS;
  const blob = await (await fetch('fonts/archivo-latin.woff2')).blob();
  const uri = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(blob); });
  return fontCSS = `@font-face{font-family:"Archivo";font-style:normal;font-weight:400 900;font-stretch:62% 125%;src:url(${uri}) format("woff2")}`;
}
// Inside Claude, files are saved through the platform; elsewhere through the browser.
window.claude?.use?.('downloads').then(n => { dl = n; }, () => { dl = null; });
function preview(blob) {
  const img = $('#shot-img');
  if (img.src) URL.revokeObjectURL(img.src);
  img.src = URL.createObjectURL(blob);
  $('#shot').showModal();
}
async function deliver(blob, name) {
  if (dl) {
    try { await dl.save({ filename: name, data: blob }); return 'Saved'; }
    catch (e) { if (e?.code === 'declined') return 'Cancelled'; preview(blob); return 'Ready'; }
  }
  if (window.claude) { preview(blob); return 'Ready'; }
  const file = new File([blob], name, { type: 'image/png' });
  if (matchMedia('(pointer:coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return 'Shared'; }
    catch (e) { if (e.name === 'AbortError') return 'Cancelled'; preview(blob); return 'Ready'; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return 'Saved';
}
async function saveCard(el, b) {
  const label = b.querySelector('span'), i = cardEls().indexOf(el);
  if (b.disabled) return;
  b.disabled = true; label.textContent = 'Rendering…';
  try {
    const [lib, css] = await Promise.all([loadImgLib(), fontEmbed()]);
    const opts = { pixelRatio: 3, fontEmbedCSS: css, cacheBust: false, filter: n => !n.classList?.contains('ui') };
    if (!warmed) { await lib.toCanvas(el, opts); warmed = true; } // first pass lets Safari finish decoding the font
    const src = await lib.toCanvas(el, opts);
    // Fill the rounded corners with the deck colour so they don't come out transparent.
    const cv = document.createElement('canvas'); cv.width = src.width; cv.height = src.height;
    const ctx = cv.getContext('2d'); ctx.fillStyle = '#0b2a2f'; ctx.fillRect(0, 0, cv.width, cv.height); ctx.drawImage(src, 0, 0);
    const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
    if (!blob) throw new Error('Could not make the image.');
    label.textContent = await deliver(blob, `year-in-motion-${state.year}-${String(i + 1).padStart(2, '0')}.png`);
  } catch (err) {
    status(err?.message || 'Could not make the image.', true);
    label.textContent = 'Failed';
  }
  setTimeout(() => { b.disabled = false; label.textContent = 'Save'; }, 1600);
}
deck.addEventListener('click', e => { const b = e.target.closest('.csave'); if (b) saveCard(b.closest('.card'), b); });
$('#shot-close').addEventListener('click', () => $('#shot').close());

/* ---------- loading files ---------- */
const status = (msg, err) => { const s = $('#status'); s.textContent = msg; s.classList.toggle('err', !!err); };
let zipLib = null;
function loadZipLib() {
  return zipLib ||= new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
    s.onload = () => ok(window.JSZip); s.onerror = () => { zipLib = null; no(new Error('Could not load the zip reader. Unzip the export and drop the summarizedActivities.json file instead.')); };
    document.head.appendChild(s);
  });
}
function readText(name, text) {
  if (/\.json$/i.test(name) || /^\s*[[{]/.test(text)) return { kind: 'json', name, acts: fromJson(JSON.parse(text)) };
  const rows = parseCSV(text);
  if (!rows.length) throw new Error(`${name} is empty.`);
  fromCsv(rows, false); // validates header
  return { kind: 'csv', name, rows };
}
async function handle(files) {
  files = [...files]; if (!files.length) return;
  const found = [], errs = [];
  for (const f of files) {
    try {
      if (/\.zip$/i.test(f.name)) {
        status(`Opening ${f.name} (${fmt(f.size / 1048576, 1)} MB)…`);
        const JSZip = await loadZipLib();
        const zip = await JSZip.loadAsync(f);
        const ents = Object.values(zip.files).filter(z => !z.dir && (/summarizedActivities.*\.json$/i.test(z.name) || /activities.*\.csv$/i.test(z.name)));
        if (!ents.length) throw new Error(`No activity summary inside ${f.name}. Garmin puts it in DI_CONNECT/DI-Connect-Fitness.`);
        let i = 0;
        for (const z of ents) { status(`Reading ${z.name.split('/').pop()} (${++i} of ${ents.length})…`); found.push(readText(z.name, await z.async('string'))); }
      } else {
        status(`Reading ${f.name}…`);
        found.push(readText(f.name, await f.text()));
      }
    } catch (e) { errs.push(`${f.name}: ${e.message}`); }
  }
  if (found.length) {
    state.sources = found; state.year = null; rebuild();
    const years = [...new Set(state.acts.map(a => a.y))].length;
    status(`Loaded ${fmt(state.acts.length)} activities over ${years} year${years > 1 ? 's' : ''} from ${found.map(s => s.name.split('/').pop()).join(', ')}.${errs.length ? ' Skipped: ' + errs.join(' ') : ''}`, false);
  } else status(errs.join(' ') || 'Nothing found in those files.', true);
}
$('#file').addEventListener('change', e => { handle(e.target.files); e.target.value = ''; });
let dragDepth = 0;
addEventListener('dragenter', e => { if (e.dataTransfer?.types?.includes('Files')) { dragDepth++; $('#drop').hidden = false; } });
addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').hidden = true; } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); dragDepth = 0; $('#drop').hidden = true; handle(e.dataTransfer.files); });

rebuild();
}
