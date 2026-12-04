import express from 'express';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { openDb, availability, createBooking, getBooking, listBookings, assignEmployee, deleteEmployee, SLOTS, STATUSES } from './db.js';
import { hashPassword, checkPassword, makeSession, readSession, cookieOpts, rateLimit, securityHeaders } from './security.js';
import { notifyCustomer, notifyAdmin, sendReminders, googleReviews, waLink, messages } from './notify.js';

const PROPERTY_TYPES = ['residencial', 'airbnb', 'oficina', 'comercio', 'area_publica'];
const SERVICES = ['general', 'profunda', 'airbnb', 'post_obra', 'ventanas', 'aire', 'mantenimiento'];
const BOOK_AHEAD_DAYS = 60;

// Today in Santo Domingo (UTC-4 all year).
const sdToday = (now = Date.now()) => new Date(now - 4 * 3600e3).toISOString().slice(0, 10);
const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

export function validDate(date, now) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '') || isNaN(Date.parse(date + 'T00:00:00Z'))) return false;
  if (new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) return false; // rejects 2026-02-31
  const today = sdToday(now);
  return date > today && date <= addDays(today, BOOK_AHEAD_DAYS) && new Date(date + 'T00:00:00Z').getUTCDay() !== 0;
}

const str = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= max ? v.trim() : null;
const int = (v, min, max) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null; };

export function validateBooking(body, now) {
  const errors = [];
  const b = {
    name: str(body.name, 80), phone: str(body.phone, 20), email: str(body.email, 120), address: str(body.address, 200),
    property_type: PROPERTY_TYPES.includes(body.property_type) ? body.property_type : null,
    service: SERVICES.includes(body.service) ? body.service : null,
    rooms: int(body.rooms, 0, 50), bathrooms: int(body.bathrooms, 0, 50),
    date: validDate(body.date, now) ? body.date : null, time: SLOTS.includes(body.time) ? body.time : null,
    notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : '', lang: body.lang === 'en' ? 'en' : 'es',
  };
  if (b.phone && !/^\+?[0-9 ()-]{10,20}$/.test(b.phone)) b.phone = null;
  if (b.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(b.email)) b.email = null;
  for (const k of ['name', 'phone', 'email', 'address', 'property_type', 'service', 'rooms', 'bathrooms', 'date', 'time']) if (b[k] == null) errors.push(k);
  if (!(body.consent === true || body.consent === 'on')) errors.push('consent');
  return { b, errors };
}

export function createApp(db, { secret = process.env.SESSION_SECRET || randomBytes(32).toString('hex'), secure = process.env.NODE_ENV === 'production', bookingLimit = 10 } = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (process.env.TRUST_PROXY) app.set('trust proxy', 1);
  app.use(securityHeaders);
  app.use(express.json({ limit: '10kb' }));

  // ---- public API
  app.get('/api/availability', (req, res) => {
    if (!validDate(req.query.date)) return res.json({ date: req.query.date, slots: [] });
    res.json({ date: req.query.date, slots: availability(db, req.query.date) });
  });

  app.post('/api/bookings', rateLimit({ windowMs: 3600e3, max: bookingLimit }), async (req, res) => {
    if (!req.is('application/json')) return res.status(415).json({ error: 'json_required' });
    const { b, errors } = validateBooking(req.body || {});
    if (errors.length) return res.status(400).json({ error: 'invalid', fields: errors });
    const booking = createBooking(db, b);
    if (!booking) return res.status(409).json({ error: 'slot_full' });
    res.status(201).json({ code: booking.code, date: booking.date, time: booking.time, status: booking.status });
    // after the reply: the customer never waits on mail or WhatsApp
    notifyCustomer(db, booking, 'confirm').catch(console.error);
    notifyAdmin(db, booking).catch(console.error);
  });

  app.get('/api/reviews', async (_req, res) => res.json({ reviews: await googleReviews() }));

  // ---- admin auth
  const cookie = req => Object.fromEntries((req.headers.cookie || '').split(/;\s*/).map(c => c.split('=')).filter(([k, v]) => k && v));
  const auth = (req, res, next) => {
    const id = readSession(secret, cookie(req).aura_session);
    if (!id || !db.prepare('SELECT 1 FROM admins WHERE id = ?').get(id)) return res.status(401).json({ error: 'login_required' });
    // CSRF: the cookie is SameSite=Strict and every change must be JSON, which a cross-site form cannot send
    if (req.method !== 'GET' && !req.is('application/json')) return res.status(415).json({ error: 'json_required' });
    req.adminId = id; next();
  };

  app.post('/api/admin/login', rateLimit({ windowMs: 15 * 60e3, max: 10 }), (req, res) => {
    const { username, password } = req.body || {};
    const a = typeof username === 'string' && db.prepare('SELECT * FROM admins WHERE username = ?').get(username);
    if (!a || typeof password !== 'string' || !checkPassword(password, a.pass_hash)) return res.status(401).json({ error: 'bad_credentials' });
    res.cookie('aura_session', makeSession(secret, a.id), cookieOpts(secure)).json({ username: a.username });
  });
  app.post('/api/admin/logout', (_req, res) => res.clearCookie('aura_session', { path: '/' }).json({ ok: true }));
  app.get('/api/admin/me', auth, (req, res) => res.json(db.prepare('SELECT username FROM admins WHERE id = ?').get(req.adminId)));

  // ---- admin data
  app.get('/api/admin/bookings', auth, (req, res) => {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : undefined;
    const status = STATUSES.includes(req.query.status) ? req.query.status : undefined;
    res.json(listBookings(db, { date, status }).map(b => ({ ...b, wa: waLink(b.phone, messages.confirm(b).text) })));
  });

  app.patch('/api/admin/bookings/:id', auth, async (req, res) => {
    const id = int(req.params.id, 1, 1e9);
    const before = id && getBooking(db, id);
    if (!before) return res.status(404).json({ error: 'not_found' });
    const { status, employee_id } = req.body || {};
    if (employee_id !== undefined) {
      const err = assignEmployee(db, id, employee_id === null ? null : int(employee_id, 1, 1e9));
      if (err) return res.status(409).json({ error: err });
    }
    if (status !== undefined) {
      if (!STATUSES.includes(status)) return res.status(400).json({ error: 'bad_status' });
      db.prepare('UPDATE bookings SET status = ? WHERE id = ?').run(status, id);
    }
    const after = getBooking(db, id);
    if (after.status === 'completado' && !after.review_sent) {
      db.prepare('UPDATE bookings SET review_sent = 1 WHERE id = ?').run(id);
      await notifyCustomer(db, after, 'review');
    }
    res.json(getBooking(db, id));
  });

  app.get('/api/admin/employees', auth, (_req, res) => res.json(db.prepare(`SELECT e.*,
    (SELECT COUNT(*) FROM bookings b WHERE b.employee_id = e.id AND b.status = 'en_proceso') busy FROM employees e ORDER BY e.name`).all()));
  app.post('/api/admin/employees', auth, (req, res) => {
    const name = str(req.body?.name, 80), phone = req.body?.phone ? str(req.body.phone, 20) : null;
    if (!name) return res.status(400).json({ error: 'invalid' });
    const { lastInsertRowid } = db.prepare('INSERT INTO employees (name, phone) VALUES (?, ?)').run(name, phone);
    res.status(201).json(db.prepare('SELECT * FROM employees WHERE id = ?').get(lastInsertRowid));
  });
  app.patch('/api/admin/employees/:id', auth, (req, res) => {
    const { active, name } = req.body || {}, id = int(req.params.id, 1, 1e9);
    if (name !== undefined) { // rename
      const n = str(name, 80);
      if (!n) return res.status(400).json({ error: 'invalid' });
      const r = db.prepare('UPDATE employees SET name = ? WHERE id = ?').run(n, id);
      return r.changes ? res.json({ ok: true }) : res.status(404).json({ error: 'not_found' });
    }
    if (typeof active !== 'boolean') return res.status(400).json({ error: 'invalid' });
    const r = db.prepare('UPDATE employees SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
    if (!r.changes) return res.status(404).json({ error: 'not_found' });
    res.json({ ok: true });
  });
  app.delete('/api/admin/employees/:id', auth, (req, res) =>
    deleteEmployee(db, int(req.params.id, 1, 1e9)) ? res.json({ ok: true }) : res.status(404).json({ error: 'not_found' }));

  app.get('/api/admin/contacts', auth, (_req, res) => res.json(db.prepare(`SELECT ct.*, b.code FROM contacts ct
    LEFT JOIN bookings b ON b.id = ct.booking_id ORDER BY ct.id DESC LIMIT 200`).all()));

  app.use('/api', (_req, res) => res.status(404).json({ error: 'not_found' }));
  app.use(express.static(fileURLToPath(new URL('./public', import.meta.url)), { extensions: ['html'] }));
  app.use((err, _req, res, _next) => { if (!(err.status < 500)) console.error(err); res.status(err.status || 500).json({ error: err.status === 400 ? 'bad_request' : 'server_error' }); });
  return app;
}

export function seedAdmin(db, username, password) {
  if (!username || !password || password.length < 10) throw new Error('El usuario necesita una contraseña de 10 caracteres o más.');
  db.prepare('INSERT INTO admins (username, pass_hash) VALUES (?, ?) ON CONFLICT(username) DO UPDATE SET pass_hash = excluded.pass_hash')
    .run(username, hashPassword(password));
}

// The client's team (8 employees) so every day starts bookable; the owner renames them in the panel.
export function seedStaff(db, n = Number(process.env.STAFF_COUNT || 8)) {
  if (db.prepare('SELECT 1 FROM employees').get()) return;
  const add = db.prepare('INSERT INTO employees (name) VALUES (?)');
  for (let i = 1; i <= n; i++) add.run(`Empleado ${i}`);
  console.log(`${n} empleados creados: cámbiales el nombre en el panel.`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try { process.loadEnvFile(); } catch {}
  if (!process.env.SESSION_SECRET) console.warn('SESSION_SECRET no está en .env: las sesiones se cierran al reiniciar.');
  const db = openDb();
  if (!db.prepare('SELECT 1 FROM admins').get()) {
    if (!process.env.ADMIN_USER) { console.error('No hay administradores. Pon ADMIN_USER y ADMIN_PASSWORD en .env.'); process.exit(1); }
    seedAdmin(db, process.env.ADMIN_USER, process.env.ADMIN_PASSWORD);
    console.log(`Administrador ${process.env.ADMIN_USER} creado.`);
    seedStaff(db); // first start only: a team the owner deleted must not come back
  }
  setInterval(() => sendReminders(db).catch(console.error), 3600e3);
  sendReminders(db).catch(console.error);
  const port = Number(process.env.PORT || 3000);
  createApp(db).listen(port, () => console.log(`A&C Aura Cleaning en http://localhost:${port}`));
}
