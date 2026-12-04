import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { createApp, seedAdmin, seedStaff, validDate } from '../server.js';
import { sendReminders } from '../notify.js';

let db, server, base, cookie = '';
const nextMonday = (() => { // a bookable Monday 7-13 days ahead (Santo Domingo time)
  const d = new Date(Date.now() - 4 * 3600e3 + 7 * 864e5);
  while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
})();
const booking = (o = {}) => ({ name: 'Ana Pérez', phone: '+1 809 555 1234', email: 'ana@test.do', address: 'Calle 1 #2, Piantini',
  property_type: 'residencial', service: 'general', rooms: 2, bathrooms: 1, date: nextMonday, time: '08:00', consent: true, ...o });
const req = (path, { method = 'GET', body, headers = {} } = {}) => fetch(base + path, {
  method, headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
  body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });

before(async () => {
  db = openDb(':memory:');
  seedAdmin(db, 'dueno', 'una-clave-larga-123');
  server = createApp(db, { secret: 'test-secret', bookingLimit: 1000 }).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('dates: only Monday-Saturday, from tomorrow to 60 days', () => {
  assert.equal(validDate(nextMonday), true);
  const sunday = new Date(Date.parse(nextMonday) - 864e5).toISOString().slice(0, 10);
  assert.equal(validDate(sunday), false);
  assert.equal(validDate(new Date(Date.now() - 4 * 3600e3).toISOString().slice(0, 10)), false, 'today');
  assert.equal(validDate('2026-02-31'), false);
  assert.equal(validDate('2099-01-05'), false, 'too far');
  assert.equal(validDate("2026-01-01' OR 1=1"), false);
});

test('no active staff: every slot is full', async () => {
  const { slots } = await (await req(`/api/availability?date=${nextMonday}`)).json();
  assert.deepEqual(slots.map(s => s.free), [0, 0, 0]);
  assert.equal((await req('/api/bookings', { method: 'POST', body: booking() })).status, 409);
});

test('admin API needs login', async () => {
  assert.equal((await req('/api/admin/bookings')).status, 401);
  assert.equal((await req('/api/admin/login', { method: 'POST', body: { username: 'dueno', password: 'mal' } })).status, 401);
  const r = await req('/api/admin/login', { method: 'POST', body: { username: 'dueno', password: 'una-clave-larga-123' } });
  assert.equal(r.status, 200);
  const set = r.headers.get('set-cookie');
  assert.match(set, /HttpOnly/i); assert.match(set, /SameSite=Strict/i);
  cookie = set.split(';')[0];
  assert.equal((await req('/api/admin/me')).status, 200);
});

test('forged session cookie is rejected', async () => {
  const r = await fetch(base + '/api/admin/me', { headers: { Cookie: 'aura_session=1.9999999999999.forged' } });
  assert.equal(r.status, 401);
});

test('booking: capacity = active employees, full slot disabled, auto-confirmed', async () => {
  for (const name of ['Luis', 'María']) assert.equal((await req('/api/admin/employees', { method: 'POST', body: { name } })).status, 201);
  const a = await req('/api/bookings', { method: 'POST', body: booking() });
  assert.equal(a.status, 201);
  const ja = await a.json();
  assert.match(ja.code, /^AC-[A-Z0-9]{6}$/); assert.equal(ja.status, 'confirmado');
  assert.equal((await req('/api/bookings', { method: 'POST', body: booking({ email: 'b@test.do' }) })).status, 201);
  assert.equal((await req('/api/bookings', { method: 'POST', body: booking({ email: 'c@test.do' }) })).status, 409);
  const { slots } = await (await req(`/api/availability?date=${nextMonday}`)).json();
  assert.deepEqual(slots, [{ time: '08:00', free: 0 }, { time: '11:00', free: 2 }, { time: '14:00', free: 2 }]);
});

test('two clients racing for the last place: exactly one wins', async () => {
  const rs = await Promise.all(['x@t.do', 'y@t.do', 'z@t.do'].map(email => req('/api/bookings', { method: 'POST', body: booking({ email, time: '11:00' }) })));
  assert.deepEqual(rs.map(r => r.status).sort(), [201, 201, 409]);
});

test('booking validation at the server', async () => {
  const r = await req('/api/bookings', { method: 'POST', body: booking({ consent: false, email: 'nope', time: '09:30', rooms: -1, service: 'x' }) });
  assert.equal(r.status, 400);
  assert.deepEqual((await r.json()).fields.sort(), ['consent', 'email', 'rooms', 'service', 'time']);
  assert.equal((await req('/api/bookings', { method: 'POST', body: 'name=x', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })).status, 415);
  assert.equal((await req('/api/bookings', { method: 'POST', body: '{bad json' })).status, 400);
});

test('admin: assign employee, no double assignment, completed frees slot and sends review', async () => {
  const list = await (await req(`/api/admin/bookings?date=${nextMonday}&status=confirmado`)).json();
  const at8 = list.filter(b => b.time === '08:00');
  assert.equal(at8.length, 2);
  assert.match(at8[0].wa, /^https:\/\/wa\.me\/18095551234\?text=/);
  const emps = await (await req('/api/admin/employees')).json();
  let r = await req(`/api/admin/bookings/${at8[0].id}`, { method: 'PATCH', body: { employee_id: emps[0].id, status: 'en_proceso' } });
  assert.equal(r.status, 200); assert.equal((await r.json()).employee, emps[0].name);
  r = await req(`/api/admin/bookings/${at8[1].id}`, { method: 'PATCH', body: { employee_id: emps[0].id } });
  assert.equal(r.status, 409); assert.equal((await r.json()).error, 'employee_busy');
  assert.equal((await req(`/api/admin/bookings/${at8[0].id}`, { method: 'PATCH', body: { status: 'volando' } })).status, 400);
  // CSRF guard: a non-JSON change is refused even with a valid cookie
  assert.equal((await req(`/api/admin/bookings/${at8[0].id}`, { method: 'PATCH', body: 'status=cancelado', headers: { 'Content-Type': 'text/plain' } })).status, 415);
  r = await req(`/api/admin/bookings/${at8[0].id}`, { method: 'PATCH', body: { status: 'completado' } });
  assert.equal((await r.json()).review_sent, 1);
  const { slots } = await (await req(`/api/availability?date=${nextMonday}`)).json();
  assert.equal(slots[0].free, 1, 'completed job frees a place');
  const log = await (await req('/api/admin/contacts')).json();
  assert.ok(log.some(c => c.kind === 'review' && c.channel === 'email'));
  assert.ok(log.some(c => c.kind === 'confirm' && c.channel === 'whatsapp'));
});

test('inactive employee lowers capacity', async () => {
  const emps = await (await req('/api/admin/employees')).json();
  assert.equal((await req(`/api/admin/employees/${emps[1].id}`, { method: 'PATCH', body: { active: false } })).status, 200);
  const { slots } = await (await req(`/api/availability?date=${nextMonday}`)).json();
  assert.equal(slots[2].free, 1);
});

test('deleting an employee keeps their bookings, unassigned', async () => {
  const { id } = await (await req('/api/admin/employees', { method: 'POST', body: { name: 'Temporal' } })).json();
  const b = db.prepare('SELECT id, employee_id FROM bookings').get();
  db.prepare('UPDATE bookings SET employee_id = ? WHERE id = ?').run(id, b.id);
  const del = () => req(`/api/admin/employees/${id}`, { method: 'DELETE', body: {} });
  assert.equal((await del()).status, 200);
  assert.equal(db.prepare('SELECT employee_id FROM bookings WHERE id = ?').get(b.id).employee_id, null);
  assert.equal((await del()).status, 404);
  db.prepare('UPDATE bookings SET employee_id = ? WHERE id = ?').run(b.employee_id, b.id);
});

test('reminders go once, the day before', async () => {
  const dayBefore = new Date(Date.parse(nextMonday + 'T12:00:00Z') - 864e5); // noon the day before, UTC
  const n = await sendReminders(db, dayBefore);
  assert.ok(n >= 1);
  assert.equal(await sendReminders(db, dayBefore), 0);
});

test('security headers, no private files served, no reviews without key', async () => {
  const r = await req('/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('x-powered-by'), null);
  for (const p of ['/data/aura.db', '/.env', '/server.js', '/../server.js']) assert.notEqual((await req(p)).status, 200, p);
  assert.deepEqual(await (await req('/api/reviews')).json(), { reviews: [] });
});

test('logout ends the session', async () => {
  await req('/api/admin/logout', { method: 'POST', body: {} });
  cookie = '';
  assert.equal((await req('/api/admin/me')).status, 401);
});

test('a later booking with the same email cannot change an earlier booking contact', async () => {
  const { openDb: open } = await import('../db.js');
  const { createBooking, getBooking } = await import('../db.js');
  const d = open(':memory:');
  d.prepare("INSERT INTO employees (name) VALUES ('A'), ('B')").run();
  const first = createBooking(d, { ...booking(), notes: '', lang: 'es' });
  createBooking(d, { ...booking(), phone: '+1 829 000 0000', name: 'Otro', notes: '', lang: 'es' });
  assert.equal(getBooking(d, first.id).phone, '+1 809 555 1234');
});

test('seeded staff: a full slot on one day leaves the other days free', async () => {
  const { openDb: open, createBooking, availability } = await import('../db.js');
  const d = open(':memory:');
  seedStaff(d, 2); seedStaff(d, 2); // second call does nothing
  assert.equal(d.prepare('SELECT COUNT(*) n FROM employees').get().n, 2);
  for (const email of ['a@t.do', 'b@t.do']) assert.ok(createBooking(d, { ...booking({ email }), notes: '', lang: 'es' }));
  assert.equal(createBooking(d, { ...booking({ email: 'c@t.do' }), notes: '', lang: 'es' }), null);
  assert.deepEqual(availability(d, nextMonday).map(s => s.free), [0, 2, 2]);
  const tuesday = new Date(Date.parse(nextMonday) + 864e5).toISOString().slice(0, 10);
  assert.deepEqual(availability(d, tuesday).map(s => s.free), [2, 2, 2]);
});
