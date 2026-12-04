import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createTreatments, APPROVED_RULES } from '../treatments.js';
import { temporaryDatabase } from './helpers.mjs';

const service = (id, duration, category = 'PERSONALISED SKIN CARE') => ({ id, duration, durationLabel: duration + ' min', name: id, en: { category, name: id }, uk: { name: id } });
// One synthetic treatment for every approved duration, plus two durations outside the approved table.
const SERVICES = [20, 25, 30, 45, 60, 90, 120, 75, 35].map(minutes => service('t' + minutes, minutes, minutes === 35 ? 'BROWS & LASHES' : 'PERSONALISED SKIN CARE'));
function database(path = ':memory:') {
  const db = new DatabaseSync(path);
  db.exec("CREATE TABLE IF NOT EXISTS bookings (id TEXT PRIMARY KEY, day TEXT, time TEXT, service TEXT, name TEXT, email TEXT, status TEXT, duration INTEGER, phone TEXT, buffer INTEGER)");
  return db;
}
const quiet = { log() {}, error() {}, warn() {} };

test('the approved table is applied to every treatment with a listed duration (FT-01 to FT-07)', () => {
  const treatments = createTreatments({ db: database(), services: SERVICES, log: quiet });
  const expected = { 20: [30, 'whatsapp'], 25: [30, 'whatsapp'], 30: [30, 'whatsapp'], 45: [15, 'whatsapp'], 60: [0, 'whatsapp'], 90: [30, 'online'], 120: [0, 'online'] };
  for (const [minutes, [preparation, method]] of Object.entries(expected)) {
    const item = treatments.get('t' + minutes);
    assert.deepEqual([item.duration, item.preparation, item.method, item.needsReview], [Number(minutes), preparation, method, false], minutes + ' min');
    assert.equal(item.duration + item.preparation, { 20: 50, 25: 55, 30: 60, 45: 60, 60: 60, 90: 120, 120: 120 }[minutes], 'total reserved time');
  }
  assert.deepEqual(Object.keys(APPROVED_RULES).map(Number), [20, 25, 30, 45, 60, 90, 120]);
});

test('treatments with other durations keep their previous behaviour and are marked for review', () => {
  const db = database();
  db.exec('CREATE TABLE service_buffers (service_id TEXT PRIMARY KEY, minutes INTEGER NOT NULL)');
  db.prepare('INSERT INTO service_buffers VALUES (?, ?)').run('t75', 25);
  const treatments = createTreatments({ db, services: SERVICES, log: quiet });
  assert.deepEqual(treatments.needsReview().map(item => [item.id, item.duration, item.preparation, item.method]), [['t75', 75, 25, 'whatsapp'], ['t35', 35, 5, 'whatsapp']]);
  assert.equal(db.prepare("SELECT count(*) AS n FROM treatment_settings WHERE service_id IN ('t75','t35')").get().n, 0, 'no rule is stored for them');
});

test('the migration runs once, never overwrites Olena’s settings and creates no duplicates', () => {
  const db = database();
  const first = createTreatments({ db, services: SERVICES, log: quiet });
  assert.deepEqual(first.update('t90', { duration: 90, preparation: 10, method: 'whatsapp' }), { ok: true });
  const second = createTreatments({ db, services: SERVICES, log: quiet });
  assert.deepEqual([second.get('t90').preparation, second.get('t90').method], [10, 'whatsapp']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM treatment_settings').get().n, 7);
  // Running the seeding again after removing the marker still inserts nothing twice and keeps the change.
  db.prepare("DELETE FROM settings WHERE key = 'treatment_settings_v1'").run();
  const third = createTreatments({ db, services: SERVICES, log: quiet });
  assert.equal(db.prepare('SELECT count(*) AS n FROM treatment_settings').get().n, 7);
  assert.equal(third.get('t90').preparation, 10);
});

test('a database with appointments is backed up before the migration', () => {
  const temporary = temporaryDatabase();
  try {
    const db = database(temporary.path);
    db.prepare("INSERT INTO bookings VALUES ('b1','2030-01-01','10:00','t90','Synthetic','','confirmed',90,'0600000000',15)").run();
    const logged = [];
    createTreatments({ db, services: SERVICES, databasePath: temporary.path, log: { log: line => logged.push(line), error() {} }, now: () => new Date('2026-12-04T12:00:00Z') });
    const backup = temporary.path + '.backup-2026-12-04-before-treatment-settings';
    assert.ok(existsSync(backup));
    assert.match(logged.join('\n'), /backed up/);
    const copy = new DatabaseSync(backup);
    assert.equal(copy.prepare('SELECT name FROM bookings').get().name, 'Synthetic', 'the backup holds the existing appointment');
    assert.equal(copy.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = 'treatment_settings'").get().n, 0, 'taken before the new table existed');
    copy.close();
    assert.ok(readFileSync(backup).length > 0);
  } finally {
    temporary.remove();
  }
});

test('settings are validated', () => {
  const treatments = createTreatments({ db: database(), services: SERVICES, log: quiet });
  for (const input of [{ duration: 4, preparation: 0, method: 'online' }, { duration: 241, preparation: 0, method: 'online' }, { duration: 60, preparation: 121, method: 'online' },
    { duration: 60, preparation: 0, method: 'phone' }, { duration: 60.5, preparation: 0, method: 'online' }, null]) {
    assert.equal(treatments.update('t60', input).ok, false, JSON.stringify(input));
  }
  assert.equal(treatments.update('unknown', { duration: 60, preparation: 0, method: 'online' }).ok, false);
  assert.equal(treatments.update('t60', { duration: 60, preparation: 0, method: 'online' }).ok, true, 'zero preparation time is allowed');
  assert.equal(treatments.get('t60').durationLabel, '60 min');
  treatments.update('t60', { duration: 70, preparation: 0, method: 'online' });
  assert.equal(treatments.get('t60').durationLabel, '70 min', 'the public label follows a changed duration');
});
