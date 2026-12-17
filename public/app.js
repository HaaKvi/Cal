const $ = (s, r = document) => r.querySelector(s);
const CATS = [
  { id: 'aktivitet', icon: '🎄', label: 'Aktivitet' },
  { id: 'middag', icon: '🍽️', label: 'Middag' },
  { id: 'annet', icon: '✨', label: 'Annet' },
];
const WD = ['søndag', 'mandag', 'tirsdag', 'onsdag', 'torsdag', 'fredag', 'lørdag'];
const WD3 = ['søn', 'man', 'tir', 'ons', 'tor', 'fre', 'lør'];

const PCOL = ['#d7263d', '#2f9a5f', '#3b82c4', '#b8860b'];
const st = { sheetPeople: [], me: null, events: [], days: [], idx: 0, view: 'day', editing: null, sheetCat: 'aktivitet', armed: false };

// ---------- Hjelpere ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
const dateOf = (iso) => new Date(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const isoOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const todayIso = () => isoOf(new Date());
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const dayNum = (iso) => +iso.slice(8);

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  if (res.status === 401 && !path.startsWith('/api/login')) { showLogin(); throw new Error('Ikke innlogget'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Noe gikk galt');
  return data;
}

let toastTimer;
function toast(msg, action) {
  const t = $('#toast');
  t.replaceChildren(msg);
  if (action) t.append(h('button', { onclick: () => { t.hidden = true; action.fn(); } }, action.label));
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), action ? 6000 : 3000);
}

// ---------- Pynt: lys og snø ----------
(function decorate() {
  const colors = ['#d7263d', '#f2c14e', '#2f9a5f', '#4aa8ff', '#fff8ec'];
  const box = $('#lights');
  for (let i = 0; i < 14; i++) {
    const b = h('i');
    b.style.color = colors[i % colors.length];
    b.style.animationDelay = `${(i % 5) * 0.4}s`;
    box.append(b);
  }
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) { $('#snow').remove(); return; }
  const c = $('#snow'), ctx = c.getContext('2d');
  let W, H, flakes = [];
  const size = () => {
    const dpr = Math.min(devicePixelRatio || 1, 2);
    W = c.width = innerWidth * dpr; H = c.height = innerHeight * dpr;
    flakes = Array.from({ length: innerWidth < 600 ? 38 : 70 }, () => ({
      x: Math.random() * W, y: Math.random() * H, r: (1 + Math.random() * 2.6) * dpr,
      v: (0.4 + Math.random() * 1) * dpr, d: Math.random() * Math.PI * 2,
    }));
  };
  size(); addEventListener('resize', size);
  let t = 0;
  (function frame() {
    if (!document.hidden) {
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(255,255,255,.8)';
      t += 0.01;
      for (const f of flakes) {
        f.y += f.v; f.x += Math.sin(t + f.d) * 0.5;
        if (f.y > H + 5) { f.y = -5; f.x = Math.random() * W; }
        ctx.beginPath(); ctx.arc(f.x, f.y, f.r, 0, 7); ctx.fill();
      }
    }
    requestAnimationFrame(frame);
  })();
})();

// ---------- Innlogging ----------
function showLogin() {
  $('#app').hidden = true; $('#login').hidden = false;
  $('#emailForm').hidden = false; $('#codeForm').hidden = true; $('#loginMsg').textContent = '';
  if (es) { es.close(); es = null; }
}
const msg = (t) => ($('#loginMsg').textContent = t);
$('#emailForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#emailForm button'); btn.disabled = true; msg('Sender kode…');
  try {
    await api('/api/login/start', { method: 'POST', body: { email: $('#email').value } });
    $('#emailForm').hidden = true; $('#codeForm').hidden = false; msg('Koden er på vei til innboksen din.');
    $('#code').value = ''; $('#code').focus();
  } catch (err) { msg(err.message); }
  btn.disabled = false;
});
$('#backBtn').addEventListener('click', () => { $('#emailForm').hidden = false; $('#codeForm').hidden = true; msg(''); });
async function submitCode() {
  const code = $('#code').value.replace(/\D/g, '');
  if (code.length !== 6) return;
  msg('Sjekker…');
  try {
    await api('/api/login/verify', { method: 'POST', body: { email: $('#email').value, code } });
    await boot();
  } catch (err) { msg(err.message); $('#code').select(); }
}
$('#codeForm').addEventListener('submit', (e) => { e.preventDefault(); submitCode(); });
$('#code').addEventListener('input', () => { if ($('#code').value.replace(/\D/g, '').length === 6) submitCode(); });

// ---------- Data ----------
let loadTimer;
async function load() {
  const { events } = await api('/api/events');
  st.events = events;
  render();
}
const loadSoon = () => { clearTimeout(loadTimer); loadTimer = setTimeout(() => load().catch(() => {}), 150); };
const evFor = (day, cat) => st.events.filter((e) => e.day === day && (!cat || e.category === cat));

let es;
function connect() {
  if (es) es.close();
  es = new EventSource('/api/stream');
  es.addEventListener('change', loadSoon);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && st.me) { loadSoon(); if (!es || es.readyState === 2) connect(); } });
addEventListener('online', loadSoon);

// ---------- Rendering ----------
function countdownText() {
  const t = todayIso();
  const diff = Math.round((dateOf('2026-12-24') - dateOf(t)) / 86400000);
  if (diff > 1) return `${diff} dager til julaften 🎅`;
  if (diff === 1) return 'I morgen er det julaften! 🎅';
  if (diff === 0) return 'Det er julaften! 🎄';
  if (t <= '2026-12-26') return 'God jul! 🎄';
  return 'God jul og godt nyttår ✨';
}
function dayTitle(iso) {
  const d = dateOf(iso);
  return `${cap(WD[d.getDay()])} ${d.getDate()}. desember`;
}
function dayHint(iso) {
  if (iso === todayIso()) return 'I dag';
  return { '2026-12-24': 'Julaften 🎄', '2026-12-25': '1. juledag', '2026-12-26': '2. juledag', '2026-12-31': 'Nyttårsaften 🎆' }[iso] || '';
}

function renderStrip() {
  const strip = $('#strip');
  strip.replaceChildren(...st.days.map((iso, i) => {
    const d = dateOf(iso);
    const cats = new Set(evFor(iso).map((e) => e.category));
    return h('button', {
      class: `chip${i === st.idx ? ' on' : ''}${iso === todayIso() ? ' today' : ''}`,
      'data-i': i, 'aria-label': dayTitle(iso),
      onclick: () => { const was = st.view; if (was !== 'day') setView('day'); goTo(i, was === 'day'); },
    },
      iso === '2026-12-24' ? h('span', { class: 'mark' }, '🎄') : null,
      h('small', {}, WD3[d.getDay()]), h('b', {}, d.getDate()),
      h('div', { class: 'dots' }, [...cats].map(() => h('i'))));
  }));
}

// Rundinger med forbokstav: fylt farge = med, nedtonet = ikke med. Middag er alltid for alle, så ingen rundinger der.
function peopleDots(ev, small = false) {
  if (ev.category === 'middag') return null;
  const all = st.me.people;
  return h('div', { class: 'pdots', title: ev.people.join(', ') },
    all.map((n, i) => h('span', {
      class: `pd${small ? ' sm' : ''}${ev.people.includes(n) ? '' : ' off'}`,
      style: ev.people.includes(n) ? `background:${PCOL[i % PCOL.length]}` : '',
    }, n[0])));
}

function itemEl(ev) {
  return h('div', {
    class: `item${ev.done ? ' done' : ''}${!ev.done && ev.title.trim().endsWith('?') ? ' tentative' : ''}`,
    role: 'button', tabindex: '0',
    onclick: () => openSheet({ ev }),
    onkeydown: (e) => { if (e.key === 'Enter') openSheet({ ev }); },
  },
    h('button', { class: 'tick', 'aria-label': ev.done ? 'Gjør uavklart' : 'Marker som avtalt', onclick: (e) => { e.stopPropagation(); toggleDone(ev); } }, '✓'),
    h('div', { class: 'txt' }, h('div', { class: 't' }, ev.title), peopleDots(ev), ev.updatedBy && ev.updatedBy !== 'Start' ? h('div', { class: 'by' }, ev.updatedBy) : null),
    ev.time ? h('span', { class: 'time' }, ev.time) : null);
}

function fillPanel(panel, iso) {
  const hint = dayHint(iso);
  panel.replaceChildren(
    h('h2', {}, dayTitle(iso)),
    h('div', { class: 'hint' }, hint || '\u00a0'),
    ...CATS.map((c) => {
      const list = evFor(iso, c.id);
      return h('div', { class: 'sec' },
        h('div', { class: 'sec-h' }, h('span', {}, c.icon), h('span', {}, c.label),
          h('button', { class: 'add', 'aria-label': `Legg til ${c.label.toLowerCase()}`, onclick: () => openSheet({ day: iso, category: c.id }) }, '+')),
        list.length ? list.map(itemEl)
          : h('button', { class: 'empty', onclick: () => openSheet({ day: iso, category: c.id }) }, 'Ingenting ennå. Trykk for å legge til'));
    }));
}

function renderPager() {
  const pager = $('#pager');
  if (pager.children.length !== st.days.length) {
    pager.replaceChildren(...st.days.map(() => h('div', { class: 'panel' })));
    requestAnimationFrame(() => pager.scrollTo({ left: st.idx * pager.clientWidth }));
  }
  st.days.forEach((iso, i) => fillPanel(pager.children[i], iso));
}

function renderOverview() {
  const box = $('#overview'), keep = box.scrollTop;
  box.replaceChildren(...st.days.map((iso, i) => {
    const lines = CATS.flatMap((c) => evFor(iso, c.id).map((e) => h('div', { class: `ov-line${e.done ? ' done' : ''}` },
      h('span', {}, c.icon), e.time ? h('span', { class: 'time' }, e.time) : null, h('span', { class: 'tx' }, e.title), peopleDots(e, true))));
    return h('button', { class: `ov-day${iso === todayIso() ? ' today' : ''}`, onclick: () => { setView('day'); goTo(i, false); } },
      h('h3', {}, dayTitle(iso), h('em', {}, dayHint(iso))),
      lines.length ? lines : h('div', { class: 'ov-none' }, 'Ingenting planlagt'));
  }));
  box.scrollTop = keep;
}

function render() {
  $('#countdown').textContent = countdownText();
  renderStrip(); renderPager(); renderOverview();
}

function goTo(i, smooth = true) {
  st.idx = i;
  const pager = $('#pager');
  pager.scrollTo({ left: i * pager.clientWidth, behavior: smooth ? 'smooth' : 'auto' });
  highlightChip();
}
function highlightChip() {
  document.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', +c.dataset.i === st.idx));
  $(`.chip[data-i="${st.idx}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
}
let scrollT;
$('#pager').addEventListener('scroll', () => {
  clearTimeout(scrollT);
  scrollT = setTimeout(() => {
    const p = $('#pager');
    const i = Math.round(p.scrollLeft / p.clientWidth);
    if (i !== st.idx && i >= 0 && i < st.days.length) { st.idx = i; highlightChip(); }
  }, 60);
}, { passive: true });
addEventListener('resize', () => { const p = $('#pager'); p.scrollTo({ left: st.idx * p.clientWidth }); });

// Oversikten: dagstripen følger dagen som står øverst mens du blar.
let ovLock = 0, ovRaf = 0;
function scrollOverviewTo(i) {
  const box = $('#overview'), card = box.children[i];
  if (!card) return;
  ovLock = Date.now() + 250;
  box.scrollTop = card.offsetTop - 8;
}
$('#overview').addEventListener('scroll', () => {
  if (ovRaf || Date.now() < ovLock) return;
  ovRaf = requestAnimationFrame(() => {
    ovRaf = 0;
    const box = $('#overview'), top = box.getBoundingClientRect().top;
    let i = [...box.children].findIndex((c) => c.getBoundingClientRect().bottom > top + 40);
    if (i < 0 || box.scrollTop + box.clientHeight >= box.scrollHeight - 2) i = box.children.length - 1;
    if (i !== st.idx) { st.idx = i; highlightChip(); }
  });
}, { passive: true });

function setView(v) {
  st.view = v;
  $('#dayView').hidden = v !== 'day'; $('#overview').hidden = v !== 'overview';
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.view === v));
  if (v === 'overview') requestAnimationFrame(() => scrollOverviewTo(st.idx));
  if (v === 'day') requestAnimationFrame(() => { const p = $('#pager'); p.scrollTo({ left: st.idx * p.clientWidth }); });
}
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));

// ---------- Endre ting ----------
async function toggleDone(ev) {
  const prev = ev.done;
  ev.done = !prev; render();
  try { await api(`/api/events/${ev.id}`, { method: 'PATCH', body: { done: ev.done } }); }
  catch (err) { ev.done = prev; render(); toast(err.message); }
}

function drawWho() {
  $('#whoBox').hidden = st.sheetCat === 'middag';
  const all = st.me.people;
  $('#who').replaceChildren(...all.map((n, i) => h('button', {
    type: 'button', class: st.sheetPeople.includes(n) ? 'on' : '', 'aria-pressed': String(st.sheetPeople.includes(n)),
    onclick: () => {
      const on = st.sheetPeople.includes(n);
      if (on && st.sheetPeople.length === 1) return; // minst én må være med
      st.sheetPeople = on ? st.sheetPeople.filter((x) => x !== n) : all.filter((x) => st.sheetPeople.includes(x) || x === n);
      drawWho();
    },
  }, h('span', { class: 'pd', style: `background:${PCOL[i % PCOL.length]}` }, n[0]), n)));
}
function drawCatSeg() {
  $('#catSeg').replaceChildren(...CATS.map((c) => h('button', {
    type: 'button', role: 'radio', class: st.sheetCat === c.id ? 'on' : '', 'aria-checked': String(st.sheetCat === c.id),
    onclick: () => { st.sheetCat = c.id; drawCatSeg(); drawWho(); },
  }, h('span', {}, c.icon), c.label)));
}
function openSheet({ ev, day, category }) {
  st.editing = ev || null; st.armed = false;
  st.sheetCat = ev ? ev.category : category || 'aktivitet';
  $('#sheetTitle').textContent = ev ? 'Endre' : 'Ny ting 🎁';
  $('#fDay').replaceChildren(...st.days.map((iso) => h('option', { value: iso }, `${WD3[dateOf(iso).getDay()]} ${dayNum(iso)}. des`)));
  $('#fDay').value = ev ? ev.day : day || st.days[st.idx];
  $('#fTitle').value = ev ? ev.title : '';
  $('#fTime').value = ev ? ev.time : '';
  $('#fDone').checked = ev ? ev.done : false;
  const del = $('#delBtn'); del.hidden = !ev; del.textContent = 'Slett'; del.classList.remove('armed');
  $('.actions').classList.toggle('new', !ev);
  st.sheetPeople = ev && ev.people.length ? [...ev.people] : [...st.me.people];
  drawCatSeg(); drawWho();
  $('#scrim').hidden = false; $('#sheet').hidden = false;
  if (!ev) setTimeout(() => $('#fTitle').focus(), 280);
}
function closeSheet() { $('#scrim').hidden = true; $('#sheet').hidden = true; }
$('#scrim').addEventListener('click', closeSheet);
addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeSheet(); $('#menu').hidden = true; } });
$('#fab').addEventListener('click', () => openSheet({ day: st.days[st.idx] }));

$('#sheet').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = { day: $('#fDay').value, category: st.sheetCat, title: $('#fTitle').value, time: $('#fTime').value, done: $('#fDone').checked };
  if (st.sheetCat !== 'middag') body.people = st.sheetPeople;
  if (!body.title.trim()) return;
  const wasEdit = st.editing;
  closeSheet();
  try {
    if (wasEdit) {
      const r = await api(`/api/events/${wasEdit.id}`, { method: 'PATCH', body });
      Object.assign(wasEdit, r);
    } else {
      st.events.push(await api('/api/events', { method: 'POST', body }));
    }
    if (body.day !== st.days[st.idx]) goTo(st.days.indexOf(body.day));
    render(); loadSoon();
  } catch (err) { toast(err.message); }
});

$('#delBtn').addEventListener('click', async () => {
  const ev = st.editing; if (!ev) return;
  if (!st.armed) { st.armed = true; $('#delBtn').textContent = 'Trykk igjen for å slette'; $('#delBtn').classList.add('armed'); return; }
  closeSheet();
  const copy = { day: ev.day, category: ev.category, title: ev.title, time: ev.time, done: ev.done };
  st.events = st.events.filter((x) => x.id !== ev.id); render();
  try {
    await api(`/api/events/${ev.id}`, { method: 'DELETE' });
    toast('Slettet', { label: 'Angre', fn: async () => { try { await api('/api/events', { method: 'POST', body: copy }); loadSoon(); } catch (err) { toast(err.message); } } });
  } catch (err) { toast(err.message); loadSoon(); }
});

// ---------- Meny ----------
$('#menuBtn').addEventListener('click', (e) => { e.stopPropagation(); $('#menu').hidden = !$('#menu').hidden; });
addEventListener('click', (e) => { if (!$('#menu').contains(e.target)) $('#menu').hidden = true; });
$('#logoutBtn').addEventListener('click', async () => {
  let endpoint = '';
  try { const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription(); if (sub) { endpoint = sub.endpoint; await sub.unsubscribe(); } } catch {}
  try { await api('/api/logout', { method: 'POST', body: { endpoint } }); } catch {}
  st.me = null; $('#menu').hidden = true; showLogin();
});

// ---------- Push ----------
const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=')), (c) => c.charCodeAt(0));

async function currentSub() {
  if (!pushSupported) return null;
  return (await navigator.serviceWorker.ready).pushManager.getSubscription();
}
async function refreshBell() {
  const sub = await currentSub().catch(() => null);
  const on = !!sub && Notification.permission === 'granted';
  $('#bellBtn').classList.toggle('on', on);
  $('#bellBtn').textContent = on ? '🔔' : '🔕';
  if (sub) api('/api/push/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } }).catch(() => {});
}
$('#bellBtn').addEventListener('click', async () => {
  if (!pushSupported) {
    return toast(isIOS && !standalone ? 'iPhone: trykk Del → «Legg til på Hjem-skjerm», åpne appen derfra og prøv igjen.' : 'Denne nettleseren støtter ikke push.');
  }
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await api('/api/push/unsubscribe', { method: 'POST', body: { endpoint: sub.endpoint } });
      await sub.unsubscribe(); toast('Varsler er slått av'); return refreshBell();
    }
    if ((await Notification.requestPermission()) !== 'granted') return toast('Varsler er blokkert i innstillingene.');
    const { key } = await api('/api/push/key');
    const s = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(key) });
    await api('/api/push/subscribe', { method: 'POST', body: { subscription: s.toJSON() } });
    toast('Varsler er på 🔔'); refreshBell();
  } catch (err) { toast(err.message || 'Kunne ikke slå på varsler'); }
});

// ---------- Oppstart ----------
async function boot() {
  let me;
  try { me = await api('/api/me'); } catch { return showLogin(); }
  st.me = me;
  st.days = [];
  for (let d = dateOf(me.first); isoOf(d) <= me.last; d.setDate(d.getDate() + 1)) st.days.push(isoOf(d));
  const want = new URLSearchParams(location.search).get('day') || todayIso();
  st.idx = Math.max(0, st.days.indexOf(want));
  $('#login').hidden = true; $('#app').hidden = false;
  $('.avatar').textContent = me.name[0].toUpperCase();
  $('#menuWho').textContent = `Innlogget som ${me.name} (${me.email})`;
  $('#pager').replaceChildren();
  try { await load(); } catch {}
  goTo(st.idx, false);
  // Oversikt er standard. Åpnes appen fra et push-varsel (?day=...), vis den dagen.
  setView(new URLSearchParams(location.search).has('day') ? 'day' : 'overview');
  connect(); refreshBell();
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('message', (e) => { if (e.data?.type === 'open-day') { const i = st.days.indexOf(e.data.day); if (i >= 0) { setView('day'); goTo(i); } loadSoon(); } });
}
boot();
