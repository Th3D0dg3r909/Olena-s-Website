// Booking settings per treatment: treatment duration, preparation time reserved directly after it, and whether
// clients book online or send a WhatsApp request. Settings live in the database so Olena can change them in the
// planner; services.json keeps names, descriptions and prices.
import { existsSync } from 'node:fs';

// Client-approved configuration (December 2026): treatment duration -> preparation time and booking method.
export const APPROVED_RULES = {
  20: { preparation: 30, method: 'whatsapp' },
  25: { preparation: 30, method: 'whatsapp' },
  30: { preparation: 30, method: 'whatsapp' },
  45: { preparation: 15, method: 'whatsapp' },
  60: { preparation: 0, method: 'whatsapp' },
  90: { preparation: 30, method: 'online' },
  120: { preparation: 0, method: 'online' },
};
export const METHODS = ['online', 'whatsapp'];
export const LIMITS = { duration: [5, 240], preparation: [0, 120] };
const MIGRATION_KEY = 'treatment_settings_v1';

export function createTreatments({ db, services, databasePath, log = console, now = () => new Date() }) {
  const tableExists = name => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  const migrated = tableExists('settings') && Boolean(db.prepare('SELECT 1 FROM settings WHERE key = ?').get(MIGRATION_KEY));

  // Before the first migration, back up a database that already holds appointments or settings, exactly as it was.
  if (!migrated && databasePath && databasePath !== ':memory:') {
    const count = name => tableExists(name) ? db.prepare('SELECT count(*) AS n FROM ' + name).get().n : 0;
    const backup = databasePath + '.backup-' + now().toISOString().slice(0, 10) + '-before-treatment-settings';
    if (count('bookings') + count('service_buffers') > 0 && !existsSync(backup)) {
      db.exec("VACUUM INTO '" + backup.replaceAll("'", "''") + "'");
      log.log('Database backed up before the treatment settings migration: ' + backup);
    }
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS service_buffers (service_id TEXT PRIMARY KEY, minutes INTEGER NOT NULL CHECK(minutes >= 0 AND minutes <= 120));
    CREATE TABLE IF NOT EXISTS treatment_settings (
      service_id TEXT PRIMARY KEY,
      duration INTEGER NOT NULL CHECK (duration BETWEEN 5 AND 240),
      preparation INTEGER NOT NULL CHECK (preparation BETWEEN 0 AND 120),
      method TEXT NOT NULL CHECK (method IN ('online', 'whatsapp')),
      updated_at TEXT NOT NULL
    );
  `);

  // One-time, repeatable migration: store the approved rules for every treatment whose duration is in the approved
  // table. Rows that already exist (Olena's own choices) are never overwritten and no duplicates are created.
  if (!migrated) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const insert = db.prepare('INSERT OR IGNORE INTO treatment_settings (service_id, duration, preparation, method, updated_at) VALUES (?,?,?,?,?)');
      for (const service of services) {
        const rule = APPROVED_RULES[service.duration];
        if (rule) insert.run(service.id, service.duration, rule.preparation, rule.method, now().toISOString());
      }
      db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(MIGRATION_KEY, now().toISOString());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  // Treatments without a stored setting keep their previous behaviour (WhatsApp request, the earlier cleanup
  // time) and are marked for review instead of silently receiving a rule.
  function legacyPreparation(service) {
    const override = db.prepare('SELECT minutes FROM service_buffers WHERE service_id = ?').get(service.id);
    return override?.minutes ?? (service.en.category === 'BROWS & LASHES' ? 5 : 15);
  }
  function settingsFor(service) {
    const row = db.prepare('SELECT duration, preparation, method FROM treatment_settings WHERE service_id = ?').get(service.id);
    if (row) return { duration: row.duration, preparation: row.preparation, method: row.method, needsReview: false };
    return { duration: service.duration, preparation: legacyPreparation(service), method: 'whatsapp', needsReview: true };
  }
  const durationLabel = (service, duration) => duration === service.duration ? service.durationLabel : duration + ' min';

  return {
    // Every treatment with its effective settings. `buffer` mirrors `preparation` for existing planner code.
    all() {
      return services.map(service => {
        const settings = settingsFor(service);
        return { ...service, ...settings, buffer: settings.preparation, durationLabel: durationLabel(service, settings.duration) };
      });
    },
    get(id) {
      return this.all().find(service => service.id === id) || null;
    },
    // Returns { ok, error? }. Errors are Dutch keys translated by the server.
    update(id, input) {
      const service = services.find(item => item.id === id);
      if (!service) return { ok: false, error: 'Onbekende behandeling.' };
      const { duration, preparation, method } = input || {};
      const valid = (value, [min, max]) => Number.isInteger(value) && value >= min && value <= max;
      if (!valid(duration, LIMITS.duration) || !valid(preparation, LIMITS.preparation) || !METHODS.includes(method)) {
        return { ok: false, error: 'Controleer de behandelduur (5–240 minuten), de voorbereidingstijd (0–120 minuten) en de boekingsmethode.' };
      }
      if (duration + preparation > 660) return { ok: false, error: 'Behandeling en voorbereiding passen niet binnen een werkdag.' };
      db.prepare(`INSERT INTO treatment_settings (service_id, duration, preparation, method, updated_at) VALUES (?,?,?,?,?)
        ON CONFLICT(service_id) DO UPDATE SET duration = excluded.duration, preparation = excluded.preparation,
        method = excluded.method, updated_at = excluded.updated_at`).run(id, duration, preparation, method, now().toISOString());
      return { ok: true };
    },
    needsReview() {
      return this.all().filter(service => service.needsReview);
    },
  };
}
