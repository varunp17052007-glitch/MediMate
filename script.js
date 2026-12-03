'use strict';
/* MediMate – medication reminder assistant (vanilla JS, localStorage only).
   Sections: 1 Helpers · 2 Storage · 3 Dose logic · 4 Stats · 5 Rendering · 6 Medicine form
             7 Reminders · 8 Chatbot · 9 Caregiver/share · 10 Events & init */

/* ---------- 1. Helpers ---------- */
const KEY = 'medimate.v1';
const GRACE_MIN = 60;                       // minutes after due time before a dose counts as missed
const PRESETS = { once: ['08:00'], twice: ['08:00', '20:00'], thrice: ['08:00', '14:00', '20:00'] };
const LABELS = { upcoming: 'Upcoming', due: 'Due now', taken: 'Taken', missed: 'Missed', skipped: 'Skipped' };
const $ = (s, r = document) => r.querySelector(s);
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const fmt = t => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`; };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/* Colour identity: every medicine gets its own colour (derived from its id, so no data migration). */
const PALETTE = ['#7048e8', '#e8590c', '#0b7285', '#c2255c', '#2b8a3e', '#1971c2'];
function medColor(m) { let n = 0; for (const ch of String(m.id)) n += ch.charCodeAt(0); return PALETTE[n % PALETTE.length]; }
function pillIcon(c) {
  return `<svg class="pillico" viewBox="0 0 32 32" aria-hidden="true"><g transform="rotate(-35 16 16)"><rect x="2" y="10.5" width="28" height="11" rx="5.5" fill="#fff" stroke="${c}" stroke-width="2"/><path d="M16 10.5H7.5a5.5 5.5 0 0 0 0 11H16z" fill="${c}"/></g></svg>`;
}
function timeOfDay(d = new Date()) { const h = d.getHours(); return h < 5 ? 'night' : h < 12 ? 'morning' : h < 17 ? 'afternoon' : h < 21 ? 'evening' : 'night'; }
const EMPTY_ART_BOX = (t, d) => `<div class="empty">${EMPTY_ART}<strong>${t}</strong><br>${d}</div>`;
const EMPTY_ART = '<svg viewBox="0 0 96 64" width="96" aria-hidden="true"><rect x="8" y="10" width="80" height="44" rx="12" fill="none" stroke="currentColor" stroke-width="3" opacity=".35"/><circle cx="28" cy="32" r="8" fill="#7048e8"/><circle cx="48" cy="32" r="8" fill="#e8590c"/><circle cx="68" cy="32" r="8" fill="#0b7285"/></svg>';

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.id); toast.id = setTimeout(() => (t.hidden = true), 3500);
}

/* Parse "7:30, 13:00" style text. Returns sorted unique times or null if invalid. */
function parseTimes(str) {
  const parts = str.split(',').map(s => s.trim()).filter(Boolean)
    .map(s => (/^\d:\d\d$/.test(s) ? '0' + s : s));
  if (!parts.length || parts.length > 12 || !parts.every(p => TIME_RE.test(p))) return null;
  return [...new Set(parts)].sort();
}

/* ---------- 2. Storage ---------- */
let state = loadState();
function loadState() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && Array.isArray(s.meds)) return s; } catch (e) { /* ignore */ }
  return { meds: [], logs: {}, snoozes: {}, patient: '' };
}
function saveState() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); }
  catch (e) { toast('Could not save. Browser storage may be full or blocked.'); }
}

/* ---------- 3. Dose logic ---------- */
/* All doses scheduled on a given date. Each has a unique key: date|medId|time */
function dosesFor(date) {
  const ds = ymd(date);
  return state.meds.filter(m => m.start <= ds)
    .flatMap(m => m.times.map(t => ({ key: `${ds}|${m.id}|${t}`, med: m, time: t, date: ds })))
    .sort((a, b) => a.time.localeCompare(b.time));
}
/* upcoming | due | taken | missed | skipped */
function statusOf(d, now = new Date()) {
  const log = state.logs[d.key];
  if (log) return log.status;
  const today = ymd(now);
  if (d.date < today) return 'missed';
  if (d.date > today) return 'upcoming';
  const sn = state.snoozes[d.key];
  if (sn && Date.now() < sn) return 'upcoming';
  const mins = now.getHours() * 60 + now.getMinutes(), due = toMin(d.time);
  if (mins >= due + GRACE_MIN) return 'missed';
  return mins >= due ? 'due' : 'upcoming';
}
function markDose(key, status) {
  if (status === null) delete state.logs[key]; else state.logs[key] = { status, at: Date.now() };
  delete state.snoozes[key]; notified.delete(key);
  if (bannerKey === key) hideBanner();
  saveState(); renderAll();
}

/* ---------- 4. Stats ---------- */
const isMiss = s => s === 'missed' || s === 'skipped';
function dayStats(date) {
  let taken = 0, missed = 0;
  dosesFor(date).forEach(d => { const s = statusOf(d); if (s === 'taken') taken++; else if (isMiss(s)) missed++; });
  return { taken, missed };
}
function weekStats() {
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const dt = addDays(new Date(), -i);
    days.push({ label: dt.toLocaleDateString(undefined, { weekday: 'short' }), ...dayStats(dt) });
  }
  const taken = days.reduce((a, d) => a + d.taken, 0), missed = days.reduce((a, d) => a + d.missed, 0);
  return { days, taken, missed, pct: taken + missed ? Math.round((100 * taken) / (taken + missed)) : null };
}
/* Consecutive fully-taken days. Today only counts once it is complete; pending doses don't break it. */
function currentStreak() {
  let n = 0;
  for (let i = 0; i < 365; i++) {
    const st = dosesFor(addDays(new Date(), -i)).map(d => statusOf(d));
    if (!st.length) { if (i === 0) continue; break; }
    if (st.every(s => s === 'taken')) n++;
    else if (i === 0 && !st.some(isMiss)) continue;
    else break;
  }
  return n;
}
/* Plain-language insights */
function buildInsights() {
  const w = weekStats();
  if (w.pct === null) return ['Add a medicine and mark your doses to see insights here.'];
  const out = [], parts = { morning: 0, afternoon: 0, evening: 0 };
  for (let i = 0; i < 7; i++) dosesFor(addDays(new Date(), -i)).forEach(d => {
    if (isMiss(statusOf(d))) { const h = toMin(d.time) / 60; parts[h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening']++; }
  });
  const [part, n] = Object.entries(parts).sort((a, b) => b[1] - a[1])[0];
  if (n >= 2) out.push(`You usually miss ${part} doses (${n} this week). Try a daily habit cue, like brushing your teeth.`);
  else if (w.missed === 0) out.push('No missed doses this week. Wonderful consistency!');
  out.push(w.pct >= 90 ? `Your weekly adherence is ${w.pct}%. Keep it up!`
    : w.pct >= 70 ? `Your weekly adherence is ${w.pct}%. You are close to 90%, a common goal.`
    : `Your weekly adherence is ${w.pct}%. Consider telling your doctor or pharmacist if doses are hard to keep up with.`);
  const s = currentStreak();
  out.push(s >= 3 ? `${s} perfect days in a row. Great streak!` : 'A new streak starts the next day you take every dose.');
  return out;
}

/* ---------- 5. Rendering ---------- */
function renderAll() { renderToday(); renderMeds(); renderInsights(); renderCaregiver(); }

/* Progress ring, "next dose" line and a small celebration when everything is taken */
let lastDone = -1;
function updateHero(done, total, next) {
  const C = 326.7;
  $('#ringFg').style.strokeDashoffset = total ? C * (1 - done / total) : C;
  $('#ringText').textContent = `${done}/${total}`;
  const tod = timeOfDay(); document.body.dataset.tod = tod;
  const left = total - done;
  $('#greet').textContent = (tod === 'night' ? 'Hello' : 'Good ' + tod) + (total ? (left ? ` · ${left} dose${left > 1 ? 's' : ''} to go today` : ' · all done today') : '');
  const act = $('#nextActions');
  if (next) {
    const due = statusOf(next) === 'due';
    $('#nextLabel').textContent = due ? 'Due now' : 'Next dose';
    $('#nextTime').textContent = fmt(next.time);
    $('#nextName').textContent = `${next.med.name} · ${next.med.dose}`;
    act.innerHTML = `<button class="btn light" data-act="taken" data-key="${next.key}">Taken</button>` +
      (due ? `<button class="btn line" data-act="snooze" data-key="${next.key}">Snooze 10 min</button>` : '');
  } else {
    $('#nextLabel').textContent = total ? 'All done' : 'Next dose';
    $('#nextTime').textContent = total ? '✓' : '–';
    $('#nextName').textContent = total ? 'Every dose for today is taken or past. Well done!' : 'Add a medicine or load demo data to begin.';
    act.innerHTML = '';
  }
  if (total && done === total && lastDone >= 0 && lastDone < total) celebrate();
  lastDone = done;
}
function celebrate() {
  toast('All of today\'s doses taken. Great job!');
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#17703f', '#0b6b74', '#d9472b', '#e0a800'];
  for (let i = 0; i < 24; i++) {
    const c = document.createElement('span'); c.className = 'confetti';
    c.style.left = Math.random() * 100 + 'vw'; c.style.background = colors[i % 4];
    c.style.animationDelay = Math.random() * 0.4 + 's'; document.body.appendChild(c);
    setTimeout(() => c.remove(), 2200);
  }
}

function renderToday() {
  const now = new Date(), list = dosesFor(now), el = $('#todayList');
  $('#todayDate').textContent = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
  $('#todaySummary').textContent = ''; updateHero(0, 0, null);
  if (!state.meds.length) { el.className = 'list'; el.innerHTML = EMPTY_ART_BOX('No medicines yet', 'Add one in the Medicines tab, or press "Load demo data".'); return; }
  if (!list.length) { el.className = 'list'; el.innerHTML = EMPTY_ART_BOX('Nothing due today', 'Enjoy the free day.'); return; }
  const done = list.filter(d => statusOf(d, now) === 'taken').length;
  $('#todaySummary').textContent = `${done} of ${list.length} doses taken`;
  updateHero(done, list.length, list.find(d => ['due', 'upcoming'].includes(statusOf(d, now))));
  el.className = 'list timeline';
  el.innerHTML = list.map(d => {
    const s = statusOf(d, now), open = !['taken', 'skipped'].includes(s);
    return `<article class="dose s-${s}" style="--mc:${medColor(d.med)}">
      <div class="time">${fmt(d.time)}</div>
      <div class="rail"><span class="node"></span></div>
      <div class="body"><div>${pillIcon(medColor(d.med))}<span class="name">${esc(d.med.name)}</span> <span class="meta">${esc(d.med.dose)}</span>
        <span class="pill ${s}">${LABELS[s]}</span></div>
        ${d.med.notes ? `<div class="meta">${esc(d.med.notes)}</div>` : ''}
        <div class="actions">${open
          ? `<button class="btn ok sm" data-act="taken" data-key="${d.key}">Taken</button>
             <button class="btn ghost sm" data-act="skip" data-key="${d.key}">Skip</button>
             ${s === 'due' ? `<button class="btn ghost sm" data-act="snooze" data-key="${d.key}">Snooze 10 min</button>` : ''}`
          : `<button class="btn ghost sm" data-act="undo" data-key="${d.key}">Undo</button>`}</div></div>
    </article>`;
  }).join('');
}

function renderMeds() {
  const el = $('#medList');
  if (!state.meds.length) { el.innerHTML = '<p class="empty">Nothing here yet. Use the form above to add your first medicine.</p>'; return; }
  el.innerHTML = state.meds.map(m => `<article class="medrow">
    <div>${pillIcon(medColor(m))}<span class="name">${esc(m.name)}</span> <span class="meta">${esc(m.dose)}</span>
      <div class="meta">${m.times.map(fmt).join(', ')} · starts ${esc(m.start)}${m.notes ? ' · ' + esc(m.notes) : ''}</div></div>
    <div class="actions"><button class="btn ghost sm" data-act="edit" data-id="${m.id}">Edit</button>
      <button class="btn danger sm" data-act="delete" data-id="${m.id}">Delete</button></div></article>`).join('');
}

/* Blister-pack style week strip: one column per day, one dot per dose */
function blister(days) {
  return `<div class="blister">${days.map(([l, t, m]) => `<div class="bday"><div class="cells">${
    '<i class="c ok"></i>'.repeat(t)}${'<i class="c no"></i>'.repeat(m)}${t + m ? '' : '<i class="c na"></i>'}</div><span>${esc(l)}</span></div>`).join('')}</div>`;
}

let chart;
function renderInsights() {
  const w = weekStats();
  $('#blisterWrap').innerHTML = blister(w.days.map(d => [d.label, d.taken, d.missed]));
  $('#statPct').textContent = w.pct === null ? '–' : w.pct + '%';
  $('#statStreak').textContent = currentStreak();
  $('#tilePct').dataset.tone = w.pct === null ? '' : w.pct >= 90 ? 'good' : w.pct >= 70 ? 'ok' : 'low';
  $('#insightList').innerHTML = buildInsights().map(t => `<li>${esc(t)}</li>`).join('');
  if (typeof Chart === 'undefined') { $('#chartFallback').hidden = false; return; }
  const data = {
    labels: w.days.map(d => d.label),
    datasets: [{ label: 'Taken', data: w.days.map(d => d.taken), backgroundColor: '#17703f' },
               { label: 'Missed', data: w.days.map(d => d.missed), backgroundColor: '#a4221a' }]
  };
  if (chart) { chart.data = data; chart.update(); return; }
  Chart.defaults.color = getComputedStyle(document.documentElement).getPropertyValue('--ink').trim();
  chart = new Chart($('#chart'), { type: 'bar', data, options: { responsive: true,
    scales: { y: { beginAtZero: true, ticks: { precision: 0, font: { size: 14 } } }, x: { ticks: { font: { size: 14 } } } },
    plugins: { legend: { labels: { font: { size: 15 } } } } } });
}

function showView(name) {
  document.querySelectorAll('.view').forEach(v => (v.hidden = v.id !== 'view-' + name));
  document.querySelectorAll('.tab').forEach(t => t.setAttribute('aria-selected', String(t.dataset.view === name)));
  if (name === 'insights' && chart) setTimeout(() => chart.resize(), 0);
}

/* ---------- 6. Medicine form (add / edit / delete) ---------- */
function formError(msg) { const e = $('#formError'); e.textContent = msg; e.hidden = !msg; }
function resetForm() {
  $('#medForm').reset(); $('#medId').value = ''; $('#fStart').value = ymd(new Date());
  $('#customWrap').hidden = true; $('#formTitle').textContent = 'Add a medicine';
  $('#btnCancel').hidden = true; formError('');
}
function submitMedForm(e) {
  e.preventDefault();
  const name = $('#fName').value.trim(), dose = $('#fDose').value.trim(), freq = $('#fFreq').value, start = $('#fStart').value;
  if (!name) return formError('Please enter the medicine name.');
  if (!dose) return formError('Please enter the dose, for example "500 mg".');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return formError('Please choose a start date.');
  const times = freq === 'custom' ? parseTimes($('#fTimes').value) : PRESETS[freq];
  if (!times) return formError('Enter times like 07:30, 13:00 (24-hour, separated by commas).');
  const id = $('#medId').value, med = { id: id || uid(), name, dose, times, start, notes: $('#fNotes').value.trim() };
  if (id) state.meds = state.meds.map(m => (m.id === id ? med : m)); else state.meds.push(med);
  saveState(); resetForm(); renderAll(); toast(id ? 'Medicine updated.' : 'Medicine added.');
}
function editMed(id) {
  const m = state.meds.find(x => x.id === id); if (!m) return;
  const preset = Object.keys(PRESETS).find(k => PRESETS[k].join() === m.times.join());
  $('#medId').value = m.id; $('#fName').value = m.name; $('#fDose').value = m.dose; $('#fStart').value = m.start;
  $('#fNotes').value = m.notes || ''; $('#fFreq').value = preset || 'custom';
  $('#fTimes').value = m.times.join(', '); $('#customWrap').hidden = !!preset;
  $('#formTitle').textContent = 'Edit medicine'; $('#btnCancel').hidden = false;
  showView('meds'); $('#fName').focus();
}
function deleteMed(id) {
  const m = state.meds.find(x => x.id === id);
  if (!m || !confirm(`Delete ${m.name}? Its history will no longer be counted.`)) return;
  state.meds = state.meds.filter(x => x.id !== id); saveState(); renderAll();
}

/* ---------- 7. Reminders (notification + banner + sound) ---------- */
const notified = new Set();     // dose keys already announced in this session
let bannerKey = null, audioCtx = null;

function updateNotifyButton() {
  const b = $('#btnNotify');
  if (!('Notification' in window)) { b.textContent = 'Alerts unsupported'; b.disabled = true; return; }
  b.textContent = { granted: 'Alerts on ✓', denied: 'Alerts blocked' }[Notification.permission] || 'Turn on alerts';
}
function requestNotifyPermission() {
  if (!('Notification' in window)) return toast('This browser does not support notifications. In-app alerts still work.');
  Notification.requestPermission().then(p => {
    updateNotifyButton();
    toast(p === 'granted' ? 'Alerts are on.' : 'Notifications are blocked. You will still see the in-app banner and hear a sound.');
  });
}
function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    [0, 0.25, 0.5].forEach(t => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = 880; g.gain.value = 0.15; o.connect(g); g.connect(audioCtx.destination);
      o.start(audioCtx.currentTime + t); o.stop(audioCtx.currentTime + t + 0.15);
    });
  } catch (e) { /* sound blocked until the user interacts with the page */ }
}
function showBanner(d) {
  bannerKey = d.key; const b = $('#banner');
  b.innerHTML = `<span>Time for ${esc(d.med.name)} (${esc(d.med.dose)}) · ${fmt(d.time)}</span>
    <span class="row" style="margin:0"><button class="btn" data-act="taken" data-key="${d.key}">Taken</button>
    <button class="btn" data-act="snooze" data-key="${d.key}">Snooze 10 min</button>
    <button class="btn" data-act="skip" data-key="${d.key}">Skip</button></span>`;
  b.hidden = false;
}
function hideBanner() { bannerKey = null; $('#banner').hidden = true; }
function snooze(key) {
  state.snoozes[key] = Date.now() + 10 * 60 * 1000; notified.delete(key);
  if (bannerKey === key) hideBanner();
  saveState(); renderToday(); toast('Snoozed for 10 minutes.');
}
/* Runs every 30 seconds: announce each newly due dose once. */
function checkReminders() {
  dosesFor(new Date()).forEach(d => {
    if (statusOf(d) !== 'due' || notified.has(d.key)) return;
    notified.add(d.key);
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification(`Time for ${d.med.name}`, { body: `${d.med.dose} · due at ${fmt(d.time)}` }); } catch (e) { /* ignore */ }
    }
    showBanner(d); beep();
  });
  renderToday();
}

/* ---------- 8. Chatbot (rule-based; swap getBotReply for an LLM later) ---------- */
const chat = { adding: null };   // { step, data } while guiding the user through "add medicine"

/* >>> LLM PLUG-IN POINT <<<
   Replace the body with a call to your own server/proxy that talks to an LLM, e.g.
   return (await fetch('/api/chat', {method:'POST', body: JSON.stringify({text, context: chatContext()})})).text();
   Never put an API key in client-side code. Keep the safety rules from the system prompt. */
async function getBotReply(text) { return ruleBasedReply(text); }

function chatContext() { return { meds: state.meds, today: dosesFor(new Date()).map(d => ({ ...d, status: statusOf(d) })) }; }

function describeNext() {
  const doses = dosesFor(new Date()).map(d => ({ d, s: statusOf(d) }));
  if (!state.meds.length) return 'You have no medicines yet. Say "add medicine" and I will help you set one up.';
  if (!doses.length) return 'No doses are scheduled for today.';
  const line = x => `• ${fmt(x.d.time)} – ${x.d.med.name} ${x.d.med.dose} (${LABELS[x.s]})`;
  const next = doses.find(x => x.s === 'due') || doses.find(x => x.s === 'upcoming');
  const head = next ? `Next up: ${next.d.med.name} at ${fmt(next.d.time)}${next.s === 'due' ? ' (due now)' : ''}.` : 'All of today\'s doses are done or past. Nice work checking in!';
  return `${head}\nToday's doses:\n${doses.map(line).join('\n')}`;
}

function addFlow(text) {
  const f = chat.adding, t = text.trim();
  if (/^(cancel|stop|never ?mind)/i.test(t)) { chat.adding = null; return 'No problem, I cancelled that.'; }
  if (f.step === 'name') { f.data.name = t.slice(0, 60); f.step = 'dose'; return `Got it: ${f.data.name}. What is the dose, as written on the label? (e.g. 500 mg)`; }
  if (f.step === 'dose') { f.data.dose = t.slice(0, 40); f.step = 'freq'; return 'How often? Say "once", "twice", "three times", or give times like 07:30, 19:00.'; }
  let times = null;
  if (/\b(once|1|one)\b/i.test(t)) times = PRESETS.once;
  else if (/\b(twice|2|two)\b/i.test(t)) times = PRESETS.twice;
  else if (/\b(thrice|three|3)\b/i.test(t)) times = PRESETS.thrice;
  else times = parseTimes(t);
  if (!times) return 'Sorry, I did not catch that. Say "once", "twice", "three times", or times like 07:30, 19:00.';
  state.meds.push({ id: uid(), name: f.data.name, dose: f.data.dose, times, start: ymd(new Date()), notes: '' });
  chat.adding = null; saveState(); renderAll();
  return `Added ${f.data.name} ${f.data.dose} at ${times.map(fmt).join(', ')}, starting today. Check the Today tab.`;
}

function ruleBasedReply(text) {
  const t = text.trim(), l = t.toLowerCase();
  if (chat.adding) return addFlow(t);
  // Safety first: never advise on changing doses.
  if (/\b(change|increase|decrease|double|halve|reduce|raise|lower|adjust|stop taking)\b/.test(l) ||
      /how (much|many).*(should|can) i take/.test(l))
    return 'I can\'t advise on changing, doubling or stopping a dose. Please ask your doctor or pharmacist. I\'m happy to help you keep to the plan they gave you.';
  const m = t.match(/add (?:a |new )?(?:medicine|medication|pill|tablet)s?\s+(.+)/i);
  if (m) { chat.adding = { step: 'dose', data: { name: m[1].slice(0, 60) } }; return `Let's add ${m[1]}. What is the dose, as written on the label? (e.g. 500 mg)`; }
  if (/\badd\b.*(medicine|medication|pill|tablet)|new (medicine|medication)/.test(l)) {
    chat.adding = { step: 'name', data: {} }; return 'Sure! What is the name of the medicine? (say "cancel" any time to stop)'; }
  if (/(what'?s|what is|whats) next|next dose|what (do|should) i take|today|schedule/.test(l)) return describeNext();
  if (/miss|forgot|forgotten|skipped/.test(l))
    return 'It happens. Please don\'t double up to make up for it. Check your medicine leaflet, or ask your pharmacist or doctor what to do for this medicine. I can\'t give dosing advice. You can mark the dose as Missed or Skipped on the Today tab so your log stays accurate.';
  if (/adherence|progress|streak|how am i doing/.test(l)) {
    const w = weekStats();
    return w.pct === null ? 'No dose history yet. Mark a few doses as taken and I\'ll show your progress.'
      : `This week: ${w.pct}% adherence (${w.taken} taken, ${w.missed} missed). Current streak: ${currentStreak()} day(s).\n${buildInsights()[0]}`;
  }
  if (/^(hi|hello|hey|good (morning|afternoon|evening))\b/.test(l)) return 'Hello! I\'m MediMate. I can show what\'s next, add a medicine, or show your adherence. What would you like?';
  if (/help|what can you do/.test(l)) return 'Try: "What\'s next?", "Add medicine", "I missed a dose", or "Show my adherence". I can\'t give medical advice, so please ask your doctor or pharmacist about treatment questions.';
  if (/thank/.test(l)) return 'You\'re welcome! Stay well.';
  return 'I\'m not sure I understood. You can ask "What\'s next?", "Add medicine", "I missed a dose" or "Show my adherence". For medical questions, please ask your doctor or pharmacist.';
}

function addChatMsg(text, who) {
  const log = $('#chatLog'), d = document.createElement('div');
  d.className = 'msg ' + who; d.textContent = text; log.appendChild(d); log.scrollTop = log.scrollHeight;
}
async function sendChat(text) {
  if (!text.trim()) return;
  addChatMsg(text, 'me');
  const log = $('#chatLog'), typing = document.createElement('div');
  typing.className = 'msg bot typing'; typing.setAttribute('aria-label', 'MediMate is typing');
  typing.innerHTML = '<i></i><i></i><i></i>'; log.appendChild(typing); log.scrollTop = log.scrollHeight;
  let reply;
  try { [reply] = await Promise.all([getBotReply(text), new Promise(r => setTimeout(r, 600))]); }
  catch (e) { reply = 'Sorry, something went wrong. Please try again.'; }
  typing.remove(); addChatMsg(reply, 'bot');
}

/* ---------- 9. Caregiver view & share link ---------- */
function buildSummary() {
  const w = weekStats();
  return { n: state.patient || '', g: new Date().toLocaleString(), p: w.pct, t: w.taken, m: w.missed, s: currentStreak(),
    d: w.days.map(d => [d.label, d.taken, d.missed]), meds: state.meds.map(m => [m.name, m.dose, m.times.map(fmt).join(', ')]), i: buildInsights() };
}
function renderSummary(s) {
  $('#caregiverBody').innerHTML = `
    <div class="card"><h3>${s.n ? esc(s.n) + ' · ' : ''}Last 7 days</h3>
      <div class="stats"><div class="stat"><span class="num">${s.p === null ? '–' : s.p + '%'}</span><span>adherence (${s.t} taken, ${s.m} missed)</span></div>
      <div class="stat"><span class="num">${s.s}</span><span>day streak</span></div></div>
      ${blister(s.d)}</div>
    <div class="card"><h3>Medicines</h3>${s.meds.length ? '<ul class="insights">' + s.meds.map(m => `<li>${esc(m[0])} ${esc(m[1])} · ${esc(m[2])}</li>`).join('') + '</ul>' : '<p class="empty">No medicines added.</p>'}</div>
    <div class="card"><h3>Insights</h3><ul class="insights">${s.i.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>
    <p class="sub">Generated ${esc(s.g)}. Not medical advice.</p>`;
}
function renderCaregiver() { if (!document.body.classList.contains('shared')) renderSummary(buildSummary()); }
function copyShareLink() {
  const enc = btoa(unescape(encodeURIComponent(JSON.stringify(buildSummary()))));
  const link = location.href.split('#')[0] + '#share=' + enc;
  (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject())
    .then(() => toast('Link copied. It shows a snapshot of today\'s summary.'))
    .catch(() => prompt('Copy this link:', link));
}
function loadSharedView() {
  if (!location.hash.startsWith('#share=')) return false;
  try {
    const s = JSON.parse(decodeURIComponent(escape(atob(location.hash.slice(7)))));
    document.body.classList.add('shared'); $('#shareNote').hidden = false;
    renderSummary(s); showView('caregiver'); return true;
  } catch (e) { toast('This share link is not valid.'); return false; }
}

/* ---------- Demo data ---------- */
function loadDemo() {
  if (state.meds.length && !confirm('Load demo data? This replaces your current data.')) return;
  const start = ymd(addDays(new Date(), -8));
  state = { patient: 'Demo patient', logs: {}, snoozes: {}, meds: [
    { id: uid(), name: 'Metformin', dose: '500 mg', times: ['08:00', '20:00'], start, notes: 'Take with food' },
    { id: uid(), name: 'Amlodipine', dose: '5 mg', times: ['09:00'], start, notes: 'For blood pressure' },
    { id: uid(), name: 'Vitamin D', dose: '1000 IU', times: ['21:00'], start, notes: '' }] };
  for (let i = 7; i >= 1; i--) dosesFor(addDays(new Date(), -i)).forEach(d => {
    const evening = toMin(d.time) >= 1200;
    const miss = (evening && (i % 3 === 0 || i === 5)) || (d.med.name === 'Metformin' && !evening && i === 4);
    if (!miss) state.logs[d.key] = { status: 'taken', at: Date.now() };
  });
  const nowMin = new Date().getHours() * 60 + new Date().getMinutes();   // earlier doses today are already taken
  dosesFor(new Date()).forEach(d => { if (toMin(d.time) + GRACE_MIN <= nowMin) state.logs[d.key] = { status: 'taken', at: Date.now() }; });
  saveState(); notified.clear(); renderAll(); $('#patientName').value = state.patient; toast('Demo data loaded.');
}

/* ---------- Theme (light / dark) ---------- */
function applyTheme() {
  let t = null; try { t = localStorage.getItem('medimate.theme'); } catch (e) { /* ignore */ }
  if (!t) t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  $('#btnTheme').textContent = t === 'dark' ? 'Light mode' : 'Dark mode';
}
function toggleTheme() {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('medimate.theme', t); } catch (e) { /* ignore */ }
  applyTheme();
  if (chart) { chart.destroy(); chart = null; renderInsights(); }   // redraw chart in the new colours
}

/* ---------- 10. Events & init ---------- */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  const { act, key, id, view } = el.dataset;
  if (act === 'tab') showView(view);
  else if (act === 'theme') toggleTheme();
  else if (act === 'taken') markDose(key, 'taken');
  else if (act === 'skip') markDose(key, 'skipped');
  else if (act === 'undo') markDose(key, null);
  else if (act === 'snooze') snooze(key);
  else if (act === 'edit') editMed(id);
  else if (act === 'delete') deleteMed(id);
  else if (act === 'cancelEdit') resetForm();
  else if (act === 'notify') requestNotifyPermission();
  else if (act === 'demo') loadDemo();
  else if (act === 'reset') { if (confirm('Delete all medicines and history from this browser?')) { state = { meds: [], logs: {}, snoozes: {}, patient: '' }; saveState(); hideBanner(); renderAll(); toast('All data cleared.'); } }
  else if (act === 'chip') { showView('chat'); sendChat(el.textContent); }
  else if (act === 'copyLink') copyShareLink();
  else if (act === 'print') window.print();
});
$('#medForm').addEventListener('submit', submitMedForm);
$('#fFreq').addEventListener('change', e => ($('#customWrap').hidden = e.target.value !== 'custom'));
$('#patientName').addEventListener('input', e => { state.patient = e.target.value; saveState(); renderCaregiver(); });
$('#chatForm').addEventListener('submit', e => { e.preventDefault(); const i = $('#chatInput'); const v = i.value; i.value = ''; sendChat(v); });

applyTheme();
(function init() {
  if (loadSharedView()) return;               // read-only shared snapshot: no reminders, no editing
  resetForm(); updateNotifyButton(); $('#patientName').value = state.patient || '';
  renderAll(); showView('today');
  addChatMsg('Hi! I\'m the MediMate assistant. Ask me what\'s next, or say "add medicine". I can\'t give medical advice.', 'bot');
  checkReminders(); setInterval(checkReminders, 30000);     // check every 30 seconds
})();
