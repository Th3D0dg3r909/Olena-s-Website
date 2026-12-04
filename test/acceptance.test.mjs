// Acceptance tests FT-01 to FT-31 for the booking rules, run against the real server on a temporary database.
// Browser-only checks (FT-26 interface languages, FT-27 mobile booking, FT-29 WhatsApp) are in browser.test.mjs.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, temporaryDatabase, json } from './helpers.mjs';

const PASSWORD = 'synthetic test password 42';
// Working days (Tuesday, Thursday, Saturday): within the 28-day online booking window for tests that book online,
// and later ones for tests that only use the planner (Olena can add appointments up to a year ahead). Each test
// uses its own days, so tests do not affect each other.
function days(from, to) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + from);
  const found = [];
  for (let i = from; i < to; i++, date.setUTCDate(date.getUTCDate() + 1)) {
    if ([2, 4, 6].includes(date.getUTCDay())) found.push(date.toISOString().slice(0, 10));
  }
  return found;
}
const workingDays = days(1, 28);
const plannerDays = days(30, 200);
const closedDay = (() => { const date = new Date(); date.setUTCDate(date.getUTCDate() + 2); while (date.getUTCDay() !== 1) date.setUTCDate(date.getUTCDate() + 1); return date.toISOString().slice(0, 10); })();
const take = list => { let index = 0; return () => { assert.ok(index < list.length, 'enough test days'); return list[index++]; }; };
const nextDay = take(workingDays.slice(1));
const laterDay = take(plannerDays);

describe('acceptance tests', () => {
  const database = temporaryDatabase();
  let server;
  let cookie;
  let phone = 600000100;
  const admin = (path, options = {}) => fetch(server.url + path, { ...options, headers: { ...json, cookie, ...options.headers } });
  const online = (service, day, time, extra = {}) => fetch(server.url + '/api/bookings?lang=en', {
    method: 'POST', headers: json, body: JSON.stringify({ service, day, time, name: 'Synthetic Online', phone: '0' + phone++, ...extra }),
  });
  const manual = (service, day, time) => admin('/api/admin/bookings?lang=en', {
    method: 'POST', body: JSON.stringify({ service, day, time, name: 'Synthetic Manual', phone: '0' + phone++ }),
  });
  const times = async (service, day) => (await admin('/api/admin/availability?service=' + service + '&day=' + day)).json();
  const publicTimes = async (service, day) => (await (await fetch(server.url + '/api/availability?service=' + service)).json()).slots.filter(slot => slot.day === day).map(slot => slot.time);
  const nextAfter = (list, time) => list.find(candidate => candidate >= time);
  const bookings = async () => (await admin('/api/admin/bookings')).json();
  const options = async () => (await (await fetch(server.url + '/api/options?lang=en')).json()).services;
  const setting = (id, body) => admin('/api/admin/treatments?lang=en', { method: 'PATCH', body: JSON.stringify({ id, ...body }) });

  before(async () => {
    server = await startServer({ ADMIN_PASSWORD: PASSWORD }, database.path);
    const login = await fetch(server.url + '/api/auth/login', { method: 'POST', headers: json, body: JSON.stringify({ username: 'olena', password: PASSWORD }) });
    cookie = login.headers.get('set-cookie').split(';')[0];
  });
  after(async () => {
    await server.stop();
    database.remove();
  });

  test('FT-01 to FT-07: the booking method follows the approved table', async () => {
    const services = await options();
    const methods = durations => [...new Set(services.filter(item => durations.includes(item.duration)).map(item => item.method))];
    for (const minutes of [20, 25, 30, 60]) assert.deepEqual(methods([minutes]), ['whatsapp'], minutes + ' min: WhatsApp only');
    for (const minutes of [90, 120]) assert.deepEqual(methods([minutes]), ['online'], minutes + ' min: direct online booking');
    // FT-04: no treatment lasts 45 minutes at the moment; one set to 45 minutes follows the approved rule (unit test)
    // and is not bookable online when set to WhatsApp (FT-10 below).
    for (const item of services.filter(item => item.method === 'whatsapp' && [20, 25, 30, 60].includes(item.duration))) {
      assert.equal((await fetch(server.url + '/api/availability?service=' + item.id)).status, 400, item.id + ' offers no online times');
    }
  });

  test('FT-08: after a 120-minute treatment at 10:00 the next availability is 12:00', async () => {
    const day = nextDay();
    assert.equal((await online('treatment-2', day, '10:00')).status, 201);
    assert.equal(nextAfter(await times('treatment-15', day), '10:00'), '12:00');
    assert.equal(nextAfter(await publicTimes('treatment-2', day), '10:00'), '12:00');
  });

  test('FT-09: after a 90-minute treatment at 10:00 (plus 30 minutes preparation) the next availability is 12:00', async () => {
    const day = nextDay();
    assert.equal((await online('treatment-1', day, '10:00')).status, 201);
    assert.equal(nextAfter(await times('treatment-15', day), '10:00'), '12:00');
    const booking = (await bookings()).find(item => item.day === day);
    assert.deepEqual([booking.duration, booking.buffer, booking.source], [90, 30, 'online']);
  });

  test('FT-10: a manually registered 45-minute treatment at 10:00 frees 11:00', async () => {
    // No current treatment lasts 45 minutes; set one to the approved 45-minute rule for this test.
    assert.equal((await setting('treatment-25', { duration: 45, preparation: 15, method: 'whatsapp' })).status, 200);
    const day = laterDay();
    assert.equal((await manual('treatment-25', day, '10:00')).status, 201);
    assert.equal(nextAfter(await times('treatment-15', day), '10:00'), '11:00');
  });

  for (const [id, service, minutes, reservedUntil, nextFree] of [
    ['FT-11', 'treatment-15', 60, '11:00', '11:00'],
    ['FT-12', 'treatment-24', 20, '10:50', '11:00'],
    ['FT-13', 'treatment-23', 25, '10:55', '11:00'],
    ['FT-14', 'treatment-18', 30, '11:00', '11:00'],
  ]) {
    test(id + ': a manually registered ' + minutes + '-minute treatment at 10:00 is reserved until ' + reservedUntil, async () => {
      // FT-12 also checks the public online times, which only cover the next four weeks.
      const day = id === 'FT-12' ? nextDay() : laterDay();
      assert.equal((await manual(service, day, '10:00')).status, 201);
      const booking = (await bookings()).find(item => item.day === day);
      const end = 600 + booking.duration + booking.buffer;
      assert.equal(String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0'), reservedUntil);
      assert.equal(booking.source, 'manual');
      // Start times are every 15 minutes, so the next start after a reservation ending at 10:50 or 10:55 is 11:00.
      assert.equal(nextAfter(await times('treatment-15', day), '10:00'), nextFree);
      // A manual appointment blocks online availability in the same way.
      const onlineTimes = id === 'FT-12' ? await publicTimes('treatment-2', day) : await times('treatment-2', day);
      assert.ok(!onlineTimes.some(time => time < '11:00'));
    });
  }

  test('FT-15: overlapping bookings are rejected, online and manual', async () => {
    const day = nextDay();
    assert.equal((await manual('treatment-1', day, '13:00')).status, 201);
    assert.equal((await online('treatment-2', day, '14:00')).status, 409, 'online overlaps a manual appointment');
    assert.equal((await manual('treatment-15', day, '14:15')).status, 409, 'manual overlaps the preparation time');
    assert.equal((await manual('treatment-15', day, '12:15')).status, 409, 'manual would run into the next appointment');
    assert.equal((await manual('treatment-15', day, '12:00')).status, 201, 'back-to-back before the next appointment');
    assert.equal((await manual('treatment-15', day, '15:00')).status, 201, 'back-to-back after treatment and preparation');
  });

  let dayFt16;
  let dayFt17;
  test('FT-16: only one of several simultaneous bookings for the same slot succeeds', async () => {
    const day = dayFt16 = nextDay();
    const results = await Promise.all(Array.from({ length: 6 }, () => online('treatment-2', day, '15:00')));
    assert.deepEqual(results.map(response => response.status).sort(), [201, 409, 409, 409, 409, 409]);
    assert.equal((await bookings()).filter(item => item.day === day).length, 1);
  });

  test('FT-17: cancelling an appointment restores availability', async () => {
    const day = dayFt17 = nextDay();
    const created = await (await online('treatment-2', day, '11:00')).json();
    assert.ok(!(await publicTimes('treatment-2', day)).includes('11:00'));
    assert.equal((await admin('/api/admin/bookings', { method: 'PATCH', body: JSON.stringify({ id: created.id, status: 'declined' }) })).status, 200);
    assert.ok((await publicTimes('treatment-2', day)).includes('11:00'));
  });

  test('FT-18: rescheduling recalculates availability and keeps the reserved time', async () => {
    const day = laterDay();
    const target = laterDay();
    const created = await (await manual('treatment-1', day, '10:00')).json();
    const move = body => admin('/api/admin/bookings?lang=en', { method: 'PATCH', body: JSON.stringify({ id: created.id, ...body }) });
    assert.equal((await move({ day: target, time: '19:30' })).status, 409, 'outside working hours');
    const offered = await (await admin('/api/admin/availability?booking=' + created.id + '&day=' + day)).json();
    assert.ok(offered.includes('10:00') && offered.includes('10:30'), 'its own time is not counted as occupied');
    assert.equal((await move({ day: target, time: '14:00' })).status, 200);
    assert.ok((await times('treatment-2', day)).includes('10:00'), 'the old time is free again');
    assert.ok(!(await times('treatment-2', target)).some(time => time > '12:00' && time < '16:00'), 'the new period 14:00–16:00 is occupied');
    const moved = (await bookings()).find(item => item.id === created.id);
    assert.deepEqual([moved.day, moved.time, moved.duration, moved.buffer], [target, '14:00', 90, 30]);
  });

  test('FT-19: booking on a closed day is rejected', async () => {
    assert.ok(closedDay);
    assert.equal((await online('treatment-2', closedDay, '10:00')).status, 409);
    assert.equal((await manual('treatment-2', closedDay, '10:00')).status, 409);
  });

  test('FT-20: booking a start after 19:00 is rejected', async () => {
    const day = workingDays[0];
    for (const time of ['19:15', '19:30', '20:00']) {
      assert.equal((await online('treatment-2', day, time)).status, 409, 'online ' + time);
      assert.equal((await manual('treatment-24', day, time)).status, 409, 'manual ' + time);
    }
  });

  test('FT-21 and FT-22: 120 and 90-minute treatments may start at 19:00 and end at 21:00', async () => {
    // The evenings of days used earlier in the day are still free.
    assert.equal((await online('treatment-2', dayFt16, '19:00')).status, 201, '120 + 0 ends at 21:00');
    assert.equal((await online('treatment-1', dayFt17, '19:00')).status, 201, '90 + 30 ends at 21:00');
  });

  test('FT-23 and FT-28: a changed preparation time applies to new appointments only', async () => {
    const day = nextDay();
    const before = await (await online('treatment-10', day, '10:00')).json();
    assert.equal((await setting('treatment-10', { duration: 90, preparation: 15, method: 'online' })).status, 200);
    const afterChange = await (await online('treatment-10', day, '14:00')).json();
    const all = await bookings();
    assert.equal(all.find(item => item.id === before.id).buffer, 30, 'existing appointment keeps 30 minutes');
    assert.equal(all.find(item => item.id === afterChange.id).buffer, 15, 'new appointment uses 15 minutes');
    assert.equal(nextAfter(await times('treatment-15', day), '10:00'), '12:00', 'existing reservation unchanged');
    assert.equal(nextAfter(await times('treatment-15', day), '14:00'), '15:45', 'new reservation 14:00–15:45');
  });

  test('FT-24: a changed booking method is reflected by the website and the server', async () => {
    const find = async id => (await options()).find(item => item.id === id);
    assert.equal((await setting('treatment-13', { duration: 90, preparation: 30, method: 'whatsapp' })).status, 200);
    assert.equal((await find('treatment-13')).method, 'whatsapp');
    assert.equal((await online('treatment-13', nextDay(), '10:00')).status, 403);
    assert.equal((await setting('treatment-27', { duration: 60, preparation: 0, method: 'online' })).status, 200);
    assert.equal((await find('treatment-27')).method, 'online');
    assert.equal((await online('treatment-27', nextDay(), '10:00')).status, 201);
  });

  test('FT-25: a direct booking request for a WhatsApp-only treatment is rejected', async () => {
    const count = (await bookings()).length;
    for (const service of ['treatment-24', 'treatment-23', 'treatment-18', 'treatment-15']) {
      const response = await online(service, workingDays[0], '16:00');
      assert.equal(response.status, 403, service);
      assert.equal((await response.json()).code, 'whatsapp_only');
    }
    assert.equal((await bookings()).length, count);
  });

  test('FT-26 (server part): new messages are translated', async () => {
    for (const [language, text] of [['nl', 'Deze behandeling vraag je aan via WhatsApp.'], ['en', 'Please request this treatment via WhatsApp.'], ['uk', 'На цю процедуру потрібно надіслати запит через WhatsApp.']]) {
      const response = await fetch(server.url + '/api/bookings?lang=' + language, { method: 'POST', headers: json, body: JSON.stringify({ service: 'treatment-24', day: workingDays[0], time: '10:00', name: 'Synthetic', phone: '0600000999' }) });
      assert.equal((await response.json()).error, text);
    }
    for (const [language, text] of [['nl', 'Instellingen per behandeling'], ['en', 'Treatment settings'], ['uk', 'Налаштування процедур']]) {
      const html = await (await admin('/admin?lang=' + language)).text();
      assert.match(html, new RegExp(text));
      if (language !== 'en') assert.doesNotMatch(html, /Treatment settings|Online booking|Entered manually|Preparation time/, language + ' planner has no English labels');
    }
  });

  test('Past bookings and invalid input are rejected', async () => {
    const past = new Date();
    past.setUTCDate(past.getUTCDate() - 7);
    while (![2, 4, 6].includes(past.getUTCDay())) past.setUTCDate(past.getUTCDate() - 1);
    const pastDay = past.toISOString().slice(0, 10);
    assert.equal((await online('treatment-2', pastDay, '10:00')).status, 409);
    assert.equal((await manual('treatment-2', pastDay, '10:00')).status, 409);
    for (const extra of [{ name: '' }, { name: '<script>' }, { phone: 'abc' }, { phone: '123' }, { website: 'spam' }]) {
      assert.equal((await online('treatment-2', workingDays[0], '16:00', extra)).status, 400, JSON.stringify(extra));
    }
  });

  test('FT-30: the planner and its data are not accessible without authentication', async () => {
    assert.match(await (await fetch(server.url + '/admin')).text(), /id="login-form"/);
    for (const path of ['/api/admin/bookings', '/api/admin/treatments', '/api/admin/planning']) {
      assert.equal((await fetch(server.url + path)).status, 401, path);
    }
    assert.equal((await fetch(server.url + '/api/admin/treatments', { method: 'PATCH', headers: json, body: JSON.stringify({ id: 'treatment-1', duration: 90, preparation: 0, method: 'online' }) })).status, 401);
  });

  test('FT-31: treatment settings and appointments persist after a restart', async () => {
    const before = await bookings();
    const settingsBefore = await (await admin('/api/admin/treatments')).json();
    await server.stop();
    server = await startServer({ ADMIN_PASSWORD: PASSWORD }, database.path);
    const login = await fetch(server.url + '/api/auth/login', { method: 'POST', headers: json, body: JSON.stringify({ username: 'olena', password: PASSWORD }) });
    cookie = login.headers.get('set-cookie').split(';')[0];
    assert.deepEqual(await bookings(), before);
    assert.deepEqual(await (await admin('/api/admin/treatments')).json(), settingsBefore);
    assert.equal(settingsBefore.find(item => item.id === 'treatment-10').preparation, 15);
  });
});
