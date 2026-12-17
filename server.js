import express from 'express';
import pg from 'pg';
import nodemailer from 'nodemailer';
import bcrypt from 'bcryptjs';
import * as webpush from 'web-push';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const env = process.env;
const PROD = env.NODE_ENV === 'production';
const PORT = Number(env.PORT) || 3000;

// ---------- Konfig ----------
const FIRST_DAY = '2026-12-18';
const LAST_DAY = '2026-12-28';
const CATEGORIES = ['aktivitet', 'middag', 'annet'];
const SESSION_DAYS = 400; // "permanent" innlogging, fornyes mens appen er i bruk

const canon = (raw) => {
  const e = String(raw || '').trim().toLowerCase();
  const [l, d] = e.split('@');
  if (!l || !d) return '';
  if (d === 'gmail.com' || d === 'googlemail.com') return l.split('+')[0].replace(/\./g, '') + '@gmail.com';
  return e;
};

// ALLOWED_EMAILS="a@gmail.com=Navn,b@gmail.com=Navn2,c@gmail.com"
const ALLOWED = new Map();
for (const part of (env.ALLOWED_EMAILS || '').split(',')) {
  const [addr, name] = part.split('=').map((s) => s?.trim());
  const key = canon(addr);
  if (key) ALLOWED.set(key, { email: addr.toLowerCase(), name: name || addr.split('@')[0] });
}
const NAMES = [...ALLOWED.values()].map((p) => p.name);
if (!ALLOWED.size) console.warn('ALLOWED_EMAILS er tom: ingen kan logge inn.');

const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 5 });
const q = (text, params) => pool.query(text, params);

// Støtter både SMTP_* og BREVO_SMTP_LOGIN/BREVO_SMTP_KEY (som de andre basbeta-appene bruker).
const SMTP_USER = env.SMTP_USER || env.BREVO_SMTP_LOGIN;
const SMTP_PASS = env.SMTP_PASSWORD || env.BREVO_SMTP_KEY;
const SMTP_HOST = env.SMTP_HOST || (SMTP_USER ? 'smtp-relay.brevo.com' : '');
const SMTP_PORT = Number(env.SMTP_PORT) || 587;
const mailer = SMTP_HOST
  ? nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_PORT === 465,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 10000,
    })
  : null;

// ---------- Database ----------
async function migrate() {
  await q(`
    CREATE TABLE IF NOT EXISTS otp_codes (
      id SERIAL PRIMARY KEY, email TEXT NOT NULL, code_hash TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL, attempts INT NOT NULL DEFAULT 0,
      used_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE INDEX IF NOT EXISTS otp_codes_email_idx ON otp_codes(email);
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, email TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
      expires_at TIMESTAMPTZ NOT NULL);
    CREATE TABLE IF NOT EXISTS events (
      id SERIAL PRIMARY KEY, day TEXT NOT NULL, category TEXT NOT NULL,
      title TEXT NOT NULL, time TEXT NOT NULL DEFAULT '', done BOOLEAN NOT NULL DEFAULT false,
      created_by TEXT NOT NULL DEFAULT '', updated_by TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now());
    ALTER TABLE events ADD COLUMN IF NOT EXISTS people TEXT NOT NULL DEFAULT '';
    CREATE TABLE IF NOT EXISTS push_subs (
      endpoint TEXT PRIMARY KEY, email TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
}

// Startinnhold fra "Julen 2026.docx". Seedes én gang.
const SEED = [
  ['2026-12-19', 'aktivitet', 'Lage sild. Julemarked?'],
  ['2026-12-20', 'aktivitet', 'Julekonsert Ishavskatedralen', '18:00'],
  ['2026-12-21', 'aktivitet', 'H og A Finland?'],
  ['2026-12-24', 'aktivitet', 'Julegudstjeneste 14:00/16:00'],
  ['2026-12-18', 'middag', 'Restaurant (signatur)', '17:30'],
  ['2026-12-19', 'middag', 'Ribbe?'],
  ['2026-12-21', 'middag', 'Juletorsk?'],
  ['2026-12-22', 'middag', 'Spekemat'],
  ['2026-12-23', 'middag', 'Lutefisk'],
  ['2026-12-24', 'middag', 'Pinnekjøtt'],
  ['2026-12-25', 'middag', 'Koldtbord'],
  ['2026-12-26', 'middag', 'Crispy duck?'],
  ['2026-12-27', 'middag', 'Restaurant (Ruda)'],
];
async function seed() {
  const done = await q(`SELECT 1 FROM settings WHERE key='seeded'`);
  if (done.rowCount) return;
  for (const [day, category, title, time = ''] of SEED) {
    await q(`INSERT INTO events(day,category,title,time,created_by,updated_by) VALUES($1,$2,$3,$4,'Start','Start')`, [day, category, title, time]);
  }
  await q(`INSERT INTO settings(key,value) VALUES('seeded','1')`);
}

async function initVapid() {
  let row = (await q(`SELECT value FROM settings WHERE key='vapid'`)).rows[0];
  if (!row) {
    const keys = webpush.generateVAPIDKeys();
    await q(`INSERT INTO settings(key,value) VALUES('vapid',$1) ON CONFLICT (key) DO NOTHING`, [JSON.stringify(keys)]);
    row = (await q(`SELECT value FROM settings WHERE key='vapid'`)).rows[0];
  }
  const keys = JSON.parse(row.value);
  // Subjekt sendes til push-tjenestene; bruk en nøytral URL, ikke en e-postadresse.
  webpush.setVapidDetails(env.PUBLIC_URL || 'https://basbeta.no', keys.publicKey, keys.privateKey);
  return keys.publicKey;
}

// ---------- Hjelpere ----------
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const dayOk = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= FIRST_DAY && d <= LAST_DAY;
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const rowOut = (r) => ({
  id: r.id, day: r.day, category: r.category, title: r.title, time: r.time, done: r.done,
  createdBy: r.created_by, updatedBy: r.updated_by,
  people: r.people ? r.people.split(',') : [],
});
const dayLabel = (d) => `${Number(d.slice(8))}. des`;

const hits = new Map();
function limited(key, max, windowMs = 3600_000) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) { hits.set(key, arr); return true; }
  arr.push(now); hits.set(key, arr); return false;
}

// ---------- Sanntid (SSE) og push ----------
const streams = new Set();
function broadcast(by) {
  for (const res of streams) res.write(`event: change\ndata: ${JSON.stringify({ by })}\n\n`);
}
async function notifyOthers(actorEmail, title, body, day) {
  const subs = (await q(`SELECT * FROM push_subs WHERE email <> $1`, [actorEmail])).rows;
  const payload = JSON.stringify({ title, body, day });
  await Promise.all(subs.map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400 });
    } catch (err) {
      if (err.statusCode === 404 || err.statusCode === 410) await q(`DELETE FROM push_subs WHERE endpoint=$1`, [s.endpoint]);
      else console.warn('push feilet', err.statusCode || err.message);
    }
  }));
}
async function changed(user, verb, ev) {
  broadcast(user.name);
  notifyOthers(user.email, 'Julen 2026 🎄', `${user.name} ${verb} «${ev.title}» · ${dayLabel(ev.day)}`, ev.day).catch(() => {});
}

// ---------- App ----------
const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
  });
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const o = req.get('origin');
    if (o) { try { if (new URL(o).host !== req.get('host')) return res.status(403).json({ error: 'Forbidden' }); } catch { return res.status(403).end(); } }
  }
  next();
});

app.get('/healthz', (req, res) => res.send('ok'));

const cookieOpts = (req) => ({
  httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/', maxAge: SESSION_DAYS * 86400_000,
});

async function auth(req, res, next) {
  const token = req.get('cookie')?.match(/(?:^|;\s*)cal_session=([^;]+)/)?.[1];
  if (token) {
    const s = (await q(`SELECT * FROM sessions WHERE token_hash=$1 AND expires_at > now()`, [sha(token)])).rows[0];
    const person = s && ALLOWED.get(canon(s.email));
    if (person) {
      req.user = { email: s.email, name: person.name };
      req.token = token;
      if (Date.now() - new Date(s.last_seen).getTime() > 86400_000) {
        await q(`UPDATE sessions SET last_seen=now(), expires_at=now() + interval '${SESSION_DAYS} days' WHERE token_hash=$1`, [s.token_hash]);
        res.cookie('cal_session', token, cookieOpts(req));
      }
      return next();
    }
    if (s) await q(`DELETE FROM sessions WHERE token_hash=$1`, [s.token_hash]);
  }
  res.status(401).json({ error: 'Ikke innlogget' });
}
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// ----- Innlogging med e-postkode -----
app.post('/api/login/start', wrap(async (req, res) => {
  const key = canon(req.body?.email);
  const ip = req.ip || 'ukjent';
  if (!key || limited(`ip:${ip}`, 20) || limited(`em:${key}`, 5)) return res.status(429).json({ error: 'For mange forsøk. Prøv igjen senere.' });
  const person = ALLOWED.get(key);
  if (person) {
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    await q(`INSERT INTO otp_codes(email, code_hash, expires_at) VALUES($1,$2, now() + interval '10 minutes')`, [key, await bcrypt.hash(code, 10)]);
    if (mailer) {
      try {
        const info = await mailer.sendMail({
          from: env.MAIL_FROM || SMTP_USER,
          to: person.email,
          subject: `Koden din til julekalenderen: ${code}`,
          text: `Hei ${person.name}!\n\nKoden din er ${code}. Den gjelder i 10 minutter.\n\nGod jul! 🎄`,
          html: `<div style="font-family:Georgia,serif;max-width:420px;margin:auto;padding:24px;background:#0f3b2e;color:#fff8ec;border-radius:16px;text-align:center">
            <div style="font-size:40px">🎄</div><p>Hei ${person.name}!</p>
            <p style="font-size:38px;letter-spacing:8px;font-weight:bold;color:#f2c14e;margin:12px 0">${code}</p>
            <p style="opacity:.8">Koden gjelder i 10 minutter.</p></div>`,
        });
        console.log(`Kode sendt: accepted=${info.accepted?.length || 0} rejected=${info.rejected?.length || 0} svar=${info.response}`);
      } catch (err) {
        console.error('E-postsending feilet:', err.message);
        return res.status(500).json({ error: 'Kunne ikke sende e-post. Prøv igjen.' });
      }
    } else if (!PROD && env.DEV_LOG_CODES === '1') {
      console.log(`[dev] kode for ${person.email}: ${code}`);
    } else {
      console.error('Ingen SMTP-oppsett (SMTP_HOST eller BREVO_SMTP_LOGIN), kan ikke sende kode.');
      return res.status(500).json({ error: 'E-post er ikke satt opp.' });
    }
  }
  res.json({ ok: true }); // Likt svar uansett om adressen har tilgang
}));

app.post('/api/login/verify', wrap(async (req, res) => {
  const key = canon(req.body?.email);
  const code = String(req.body?.code || '').replace(/\D/g, '');
  const fail = () => res.status(400).json({ error: 'Feil eller utløpt kode.' });
  if (!key || code.length !== 6 || !ALLOWED.has(key) || limited(`v:${req.ip}`, 40)) return fail();
  const row = (await q(`SELECT * FROM otp_codes WHERE email=$1 AND used_at IS NULL AND expires_at > now() ORDER BY id DESC LIMIT 1`, [key])).rows[0];
  if (!row || row.attempts >= 5) return fail();
  if (!(await bcrypt.compare(code, row.code_hash))) {
    await q(`UPDATE otp_codes SET attempts=attempts+1, used_at = CASE WHEN attempts+1 >= 5 THEN now() ELSE NULL END WHERE id=$1`, [row.id]);
    return fail();
  }
  await q(`UPDATE otp_codes SET used_at=now() WHERE id=$1`, [row.id]);
  const token = crypto.randomBytes(32).toString('base64url');
  await q(`INSERT INTO sessions(token_hash, email, expires_at) VALUES($1,$2, now() + interval '${SESSION_DAYS} days')`, [sha(token), key]);
  res.cookie('cal_session', token, cookieOpts(req));
  res.json({ ok: true });
}));

app.post('/api/logout', wrap(auth), wrap(async (req, res) => {
  await q(`DELETE FROM sessions WHERE token_hash=$1`, [sha(req.token)]);
  await q(`DELETE FROM push_subs WHERE email=$1 AND endpoint=$2`, [req.user.email, String(req.body?.endpoint || '')]);
  res.clearCookie('cal_session', { path: '/' });
  res.json({ ok: true });
}));

app.get('/api/me', wrap(auth), (req, res) => res.json({ name: req.user.name, email: ALLOWED.get(canon(req.user.email)).email, first: FIRST_DAY, last: LAST_DAY, people: NAMES }));

// ----- Hendelser -----
app.get('/api/events', wrap(auth), wrap(async (req, res) => {
  const rows = (await q(`SELECT * FROM events ORDER BY day, CASE WHEN time='' THEN 1 ELSE 0 END, time, id`)).rows;
  res.json({ events: rows.map(rowOut) });
}));

function parseEvent(b, partial = false) {
  const out = {};
  if (!partial || 'day' in b) { if (!dayOk(b.day)) return null; out.day = b.day; }
  if (!partial || 'category' in b) { if (!CATEGORIES.includes(b.category)) return null; out.category = b.category; }
  if (!partial || 'title' in b) { out.title = clean(b.title, 120); if (!out.title) return null; }
  if (!partial || 'time' in b) { out.time = clean(b.time, 5); if (out.time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(out.time)) return null; }
  if ('done' in b) out.done = !!b.done;
  if ('people' in b) {
    const ppl = NAMES.filter((n) => Array.isArray(b.people) && b.people.includes(n));
    out.people = (ppl.length ? ppl : NAMES).join(',');
  }
  return out;
}

app.post('/api/events', wrap(auth), wrap(async (req, res) => {
  const e = parseEvent(req.body || {});
  if (!e) return res.status(400).json({ error: 'Ugyldig innhold' });
  if (e.category === 'middag' || e.people === undefined) e.people = NAMES.join(','); // middag er alltid for alle
  const r = (await q(
    `INSERT INTO events(day,category,title,time,done,people,created_by,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7,$7) RETURNING *`,
    [e.day, e.category, e.title, e.time, !!e.done, e.people, req.user.name])).rows[0];
  res.status(201).json(rowOut(r));
  changed(req.user, 'la til', r);
}));

app.patch('/api/events/:id', wrap(auth), wrap(async (req, res) => {
  const id = Number(req.params.id);
  const e = parseEvent(req.body || {}, true);
  if (!Number.isInteger(id) || !e || !Object.keys(e).length) return res.status(400).json({ error: 'Ugyldig innhold' });
  if (e.category === 'middag') e.people = NAMES.join(',');
  const cols = Object.keys(e);
  const sets = cols.map((c, i) => `${c}=$${i + 2}`).join(', ');
  const r = (await q(`UPDATE events SET ${sets}, updated_by=$${cols.length + 2}, updated_at=now() WHERE id=$1 RETURNING *`,
    [id, ...cols.map((c) => e[c]), req.user.name])).rows[0];
  if (!r) return res.status(404).json({ error: 'Finnes ikke' });
  res.json(rowOut(r));
  const onlyDone = cols.length === 1 && cols[0] === 'done';
  changed(req.user, onlyDone ? (r.done ? 'bekreftet' : 'gjorde uavklart') : 'endret', r);
}));

app.delete('/api/events/:id', wrap(auth), wrap(async (req, res) => {
  const r = (await q(`DELETE FROM events WHERE id=$1 RETURNING *`, [Number(req.params.id)])).rows[0];
  if (!r) return res.status(404).json({ error: 'Finnes ikke' });
  res.json({ ok: true });
  changed(req.user, 'slettet', r);
}));

app.get('/api/stream', wrap(auth), (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  streams.add(res);
  req.on('close', () => streams.delete(res));
});
setInterval(() => { for (const res of streams) res.write(': ping\n\n'); }, 25_000).unref();

// ----- Push -----
let VAPID_PUBLIC = '';
app.get('/api/push/key', wrap(auth), (req, res) => res.json({ key: VAPID_PUBLIC }));
app.post('/api/push/subscribe', wrap(auth), wrap(async (req, res) => {
  const s = req.body?.subscription;
  if (!s?.endpoint || !s.keys?.p256dh || !s.keys?.auth || !String(s.endpoint).startsWith('https://')) return res.status(400).json({ error: 'Ugyldig abonnement' });
  await q(`INSERT INTO push_subs(endpoint,email,p256dh,auth) VALUES($1,$2,$3,$4)
           ON CONFLICT (endpoint) DO UPDATE SET email=$2, p256dh=$3, auth=$4`, [s.endpoint, req.user.email, s.keys.p256dh, s.keys.auth]);
  res.json({ ok: true });
}));
app.post('/api/push/unsubscribe', wrap(auth), wrap(async (req, res) => {
  await q(`DELETE FROM push_subs WHERE endpoint=$1 AND email=$2`, [String(req.body?.endpoint || ''), req.user.email]);
  res.json({ ok: true });
}));

// ----- Statiske filer -----
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, file) {
    if (/sw\.js$|index\.html$/.test(file)) res.set('Cache-Control', 'no-cache');
    else if (/manifest/.test(file)) res.set('Content-Type', 'application/manifest+json');
    else res.set('Cache-Control', 'no-cache'); // appen er liten; sw.js håndterer hurtigbuffer
  },
}));
app.use((req, res) => res.status(404).json({ error: 'Ikke funnet' }));
app.use((err, req, res, next) => {
  console.error(err);
  if (!res.headersSent) res.status(500).json({ error: 'Noe gikk galt' });
});

// ----- Oppstart -----
async function purge() {
  await q(`DELETE FROM otp_codes WHERE expires_at < now() - interval '1 hour'`);
  await q(`DELETE FROM sessions WHERE expires_at < now()`);
}
await migrate();
await seed();
if (NAMES.length) await q(`UPDATE events SET people=$1 WHERE people=''`, [NAMES.join(',')]); // eksisterende ting: alle er med
VAPID_PUBLIC = await initVapid();
await purge();
setInterval(() => purge().catch(console.error), 3600_000).unref();
app.listen(PORT, () => console.log(`Julekalender lytter på ${PORT}`));
