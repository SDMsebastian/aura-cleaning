// SQLite via Node's built-in driver: one file, no server.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const SLOTS = ['08:00', '11:00', '14:00'];
export const STATUSES = ['pendiente', 'confirmado', 'en_proceso', 'completado', 'cancelado'];
const ACTIVE = "('pendiente','confirmado','en_proceso')"; // statuses that hold a staff member

export function openDb(file = process.env.DB_FILE || 'data/aura.db') {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS employees (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT, active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS bookings (
      id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, customer_id INTEGER NOT NULL REFERENCES customers(id),
      name TEXT NOT NULL, phone TEXT NOT NULL, email TEXT NOT NULL, address TEXT NOT NULL, property_type TEXT NOT NULL, service TEXT NOT NULL, rooms INTEGER NOT NULL, bathrooms INTEGER NOT NULL,
      date TEXT NOT NULL, time TEXT NOT NULL, notes TEXT, lang TEXT NOT NULL DEFAULT 'es',
      status TEXT NOT NULL DEFAULT 'confirmado', employee_id INTEGER REFERENCES employees(id),
      reminder_sent INTEGER NOT NULL DEFAULT 0, review_sent INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE INDEX IF NOT EXISTS bookings_slot ON bookings(date, time);
    CREATE TABLE IF NOT EXISTS contacts (
      id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id), booking_id INTEGER REFERENCES bookings(id),
      channel TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, detail TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, pass_hash TEXT NOT NULL);
  `);
  return db;
}

const activeStaff = db => db.prepare('SELECT COUNT(*) n FROM employees WHERE active = 1').get().n;
const taken = (db, date, time) =>
  db.prepare(`SELECT COUNT(*) n FROM bookings WHERE date = ? AND time = ? AND status IN ${ACTIVE}`).get(date, time).n;

export function availability(db, date) {
  const cap = activeStaff(db);
  return SLOTS.map(time => ({ time, free: Math.max(0, cap - taken(db, date, time)) }));
}

// Inside one write transaction, so two requests cannot both take the last free place.
export function createBooking(db, b) {
  db.exec('BEGIN IMMEDIATE');
  try {
    if (taken(db, b.date, b.time) >= activeStaff(db)) { db.exec('ROLLBACK'); return null; }
    db.prepare(`INSERT INTO customers (name, phone, email) VALUES (?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET name = excluded.name, phone = excluded.phone`).run(b.name, b.phone, b.email);
    const customer = db.prepare('SELECT id FROM customers WHERE email = ?').get(b.email);
    const code = 'AC-' + Math.random().toString(36).slice(2, 8).toUpperCase();
    const { lastInsertRowid } = db.prepare(`INSERT INTO bookings
      (code, customer_id, name, phone, email, address, property_type, service, rooms, bathrooms, date, time, notes, lang)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(code, customer.id, b.name, b.phone, b.email, b.address, b.property_type, b.service,
      b.rooms, b.bathrooms, b.date, b.time, b.notes || null, b.lang);
    db.exec('COMMIT');
    return getBooking(db, Number(lastInsertRowid));
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export const getBooking = (db, id) => db.prepare(`SELECT b.*, e.name employee
  FROM bookings b LEFT JOIN employees e ON e.id = b.employee_id WHERE b.id = ?`).get(id);

export function listBookings(db, { date, status } = {}) {
  const where = [], args = [];
  if (date) { where.push('b.date = ?'); args.push(date); }
  if (status) { where.push('b.status = ?'); args.push(status); }
  return db.prepare(`SELECT b.*, e.name employee
    FROM bookings b LEFT JOIN employees e ON e.id = b.employee_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY b.date, b.time, b.id`).all(...args);
}

// Returns an error string, or null when the employee may take this booking.
export function assignEmployee(db, bookingId, employeeId) {
  const b = getBooking(db, bookingId);
  if (!b) return 'not_found';
  if (employeeId != null) {
    const emp = db.prepare('SELECT * FROM employees WHERE id = ?').get(employeeId);
    if (!emp || !emp.active) return 'employee_unavailable';
    const clash = db.prepare(`SELECT 1 FROM bookings WHERE employee_id = ? AND date = ? AND time = ? AND id != ? AND status IN ${ACTIVE}`)
      .get(employeeId, b.date, b.time, bookingId);
    if (clash) return 'employee_busy';
  }
  db.prepare('UPDATE bookings SET employee_id = ? WHERE id = ?').run(employeeId, bookingId);
  return null;
}

// Their bookings stay, without an employee. Returns false when there is no such employee.
export function deleteEmployee(db, id) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('UPDATE bookings SET employee_id = NULL WHERE employee_id = ?').run(id);
    const { changes } = db.prepare('DELETE FROM employees WHERE id = ?').run(id);
    db.exec('COMMIT');
    return changes > 0;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

export const logContact = (db, c) => db.prepare(`INSERT INTO contacts (customer_id, booking_id, channel, kind, status, detail)
  VALUES (?, ?, ?, ?, ?, ?)`).run(c.customer_id ?? null, c.booking_id ?? null, c.channel, c.kind, c.status, c.detail ?? null);
