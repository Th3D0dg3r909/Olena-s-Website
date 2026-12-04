async function initializePlanner() {
const language = document.documentElement.lang;
const locale = { nl: 'nl-NL', en: 'en-GB', uk: 'uk-UA' }[language];
let dictionary = {};
if (language !== 'en') {
  const response = await fetch('/planner-translations.json');
  if (!response.ok) throw new Error();
  dictionary = (await response.json())[language] || {};
}
const t = text => dictionary[text] || text;
const status = document.querySelector('#status');
const list = document.querySelector('#bookings');
const labels = { pending: t("Pending"), confirmed: t("Confirmed"), declined: t("Declined") };
// When the session has ended, show the login page again; after logging in Olena returns to the same day.
function toLogin(code) {
  const next = new URLSearchParams({ lang: language });
  if (date.value) next.set('day', date.value);
  if (code === 'session_expired') next.set('expired', '1');
  window.location.replace('/admin?' + next);
  return new Promise(() => {});
}
async function checked(response) {
  const result = await response.json();
  if (response.status === 401) return toLogin(result.code);
  if (!response.ok) throw new Error(result.error);
  return result;
}
async function request(method, body, endpoint = 'bookings') {
  return checked(await fetch('/api/admin/' + endpoint + '?lang=' + language, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Olena-Request': '1' },
    body: JSON.stringify(body),
  }));
}
document.querySelector('#logout').addEventListener('click', async () => {
  await fetch('/api/auth/logout?lang=' + language, { method: 'POST', headers: { 'X-Olena-Request': '1' } }).catch(() => {});
  window.location.replace('/admin?lang=' + language + '&logged-out=1');
});
const date = document.querySelector('#planning-day');
const schedule = document.querySelector('#planning-slots');
const planningStatus = document.querySelector('#planning-status');
let planning;
let bookings = [];

async function load() {
  [bookings, planning] = await Promise.all([request('GET'), request('GET', undefined, 'planning')]);
  if (!date.value) {
    const selected = new URLSearchParams(window.location.search).get('day');
    date.value = selected && /^\d{4}-\d{2}-\d{2}$/.test(selected) && !Number.isNaN(Date.parse(selected)) ? selected : planning.today;
  }
  render();
}
const view = document.querySelector('#calendar-view');
const calendar = document.querySelector('#calendar');
if (window.matchMedia('(max-width: 42rem)').matches) view.value = 'day';
const shortDate = new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
function shiftDay(day, amount) {
  const next = new Date(day);
  next.setUTCDate(next.getUTCDate() + amount);
  return next.toISOString().slice(0, 10);
}
function timeMinutes(time) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}
const clock = total => String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');
const sourceLabels = { online: t('Online booking'), manual: t('Entered manually') };
// "Treatment 10:00–11:30 (90 min) · Preparation 11:30–12:00 (30 min)": the whole reserved period of an appointment.
function reservationText(booking) {
  const start = timeMinutes(booking.time);
  const end = start + booking.duration;
  const preparation = booking.buffer || 0;
  return t('Treatment') + ' ' + booking.time + '–' + clock(end) + ' (' + booking.duration + t(' min') + ') · ' +
    (preparation ? t('Preparation') + ' ' + clock(end) + '–' + clock(end + preparation) + ' (' + preparation + t(' min') + ')' : t('No preparation time'));
}
function selectDay(day) {
  date.value = day;
  date.dispatchEvent(new Event('change'));
}
function renderCalendar() {
  const start = view.value === 'week'
    ? shiftDay(date.value, -((new Date(date.value).getUTCDay() + 6) % 7))
    : date.value;
  const days = Array.from({ length: view.value === 'week' ? 7 : 1 }, (_, index) => shiftDay(start, index));
  calendar.className = 'calendar-board ' + view.value;
  calendar.replaceChildren();
  document.querySelector('#selected-day').textContent = view.value === 'week'
    ? shortDate.format(new Date(start)) + ' – ' + shortDate.format(new Date(days[6]))
    : dayFormat.format(new Date(start));
  const axis = document.createElement('div');
  axis.className = 'calendar-axis';
  const spacer = document.createElement('div');
  spacer.className = 'calendar-heading';
  spacer.textContent = t("Time");
  axis.append(spacer);
  for (let hour = 10; hour < 21; hour++) {
    const label = document.createElement('div');
    label.className = 'calendar-hour-label';
    label.textContent = hour + ':00';
    axis.append(label);
  }
  calendar.append(axis);
  for (const day of days) {
    const column = document.createElement('div');
    column.className = 'calendar-column';
    const header = document.createElement('button');
    header.type = 'button';
    header.className = 'calendar-heading' + (day === date.value ? ' selected-day' : '');
    header.textContent = shortDate.format(new Date(day));
    header.setAttribute('aria-pressed', String(day === date.value));
    header.addEventListener('click', () => selectDay(day));
    const timeline = document.createElement('div');
    timeline.className = 'calendar-timeline';
    for (let hour = 10; hour < 21; hour++) {
      const time = hour + ':00';
      const free = planning.free.some(slot => slot.day === day && slot.time === time);
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'calendar-hour';
      cell.disabled = !free;
      cell.setAttribute('aria-label', shortDate.format(new Date(day)) + ' ' + time + (free ? t(", manage availability") : t(", unavailable")));
      if (free) {
        cell.textContent = '+';
        cell.addEventListener('click', () => {
          selectDay(day);
          const control = [...schedule.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === t("Block") + t(" at ") + time);
          control?.focus();
        });
      }
      timeline.append(cell);
    }
    const entries = [
      ...bookings.filter(booking => booking.day === day && booking.status !== 'declined'),
      ...planning.blocked.filter(slot => slot.day === day).map(slot => ({ ...slot, duration: 60, status: 'blocked', name: t("Blocked") })),
    ];
    for (const entry of entries) {
      const offset = timeMinutes(entry.time) - 600;
      if (offset < 0 || offset >= 660) continue;
      // The treatment and the preparation time after it are drawn as two blocks, together the reserved period.
      const treatment = Math.min(entry.duration, 660 - offset);
      const preparation = Math.min(entry.buffer || 0, 660 - offset - treatment);
      const source = entry.status !== 'blocked' && sourceLabels[entry.source] ? entry.source : '';
      const event = document.createElement('button');
      event.type = 'button';
      event.className = 'calendar-event ' + entry.status + (source ? ' source-' + source : '') + ' start-' + offset + ' duration-' + treatment;
      event.textContent = entry.time + ' · ' + entry.name;
      event.title = entry.status === 'blocked' ? t("Blocked") + ' · ' + entry.time + '–' + clock(timeMinutes(entry.time) + 60)
        : [entry.name, entry.service, reservationText(entry), sourceLabels[source], labels[entry.status]].filter(Boolean).join(' · ');
      event.setAttribute('aria-label', event.title);
      event.addEventListener('click', () => {
        selectDay(day);
        const target = entry.id
          ? [...list.querySelectorAll('article')].find(card => card.dataset.bookingId === entry.id)
          : [...schedule.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === t("Unblock") + t(" at ") + entry.time);
        target?.focus();
      });
      timeline.append(event);
      if (preparation > 0) {
        const prep = document.createElement('div');
        prep.className = 'calendar-prep start-' + (offset + treatment) + ' duration-' + preparation;
        prep.title = t('Preparation time') + ' · ' + clock(600 + offset + treatment) + '–' + clock(600 + offset + treatment + preparation);
        prep.setAttribute('aria-hidden', 'true');
        timeline.append(prep);
      }
    }
    column.append(header, timeline);
    calendar.append(column);
  }
}
view.addEventListener('change', () => { if (planning && date.value) renderCalendar(); });
function render() {
  const day = date.value;
  if (!day) return;
  document.querySelector('#sidebar-date').textContent = shortDate.format(new Date(day));
  for (const link of document.querySelectorAll('.language-switch a')) {
    const url = new URL(link.href);
    url.searchParams.set('day', day);
    link.href = url.href;
  }
  renderCalendar();
  const dailyBookings = bookings.filter(booking => booking.day === day).sort((a, b) => a.time.localeCompare(b.time));
  schedule.replaceChildren();
  const slots = [
    ...planning.free.map(slot => ({ ...slot, blocked: false })),
    ...planning.blocked.map(slot => ({ ...slot, blocked: true })),
  ].filter(slot => slot.day === day).sort((a, b) => a.time.localeCompare(b.time));
  for (const slot of slots) {
    const button = document.createElement('button');
    const row = document.createElement('div');
    row.className = 'planner-slot';
    const time = document.createElement('strong');
    time.textContent = slot.time;
    const badge = document.createElement('span');
    badge.className = 'planner-badge ' + (slot.blocked ? 'blocked' : 'free');
    badge.textContent = slot.blocked ? t("Blocked") : t("Available");
    button.textContent = slot.blocked ? t("Unblock") : t("Block");
    button.setAttribute('aria-label', button.textContent + t(" at ") + slot.time);
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await request('PATCH', { ...slot, blocked: !slot.blocked }, 'planning');
        planningStatus.textContent = slot.blocked ? t("Time slot unblocked.") : t("Time slot blocked.");
        await load();
      } catch (error) {
        planningStatus.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    });
    row.append(time, badge, button);
    schedule.append(row);
  }
  if (!slots.length) schedule.textContent = t("No available or blocked time slots for this date.");

  list.replaceChildren(...dailyBookings.map(booking => {
    const card = document.createElement('article');
    card.dataset.bookingId = booking.id;
    card.tabIndex = -1;
    const heading = document.createElement('h3');
    const details = document.createElement('p');
    const contact = document.createElement('a');
    heading.textContent = booking.service;
    details.textContent = booking.name;
    const reservation = document.createElement('p');
    reservation.className = 'booking-reservation';
    reservation.textContent = reservationText(booking);
    const badge = document.createElement('span');
    badge.className = 'planner-badge ' + booking.status;
    badge.textContent = labels[booking.status];
    contact.textContent = booking.phone || booking.email || '';
    contact.href = booking.phone ? 'tel:' + booking.phone.replace(/[^+0-9]/g, '') : 'mailto:' + encodeURIComponent(booking.email || '');
    card.append(badge);
    if (sourceLabels[booking.source]) {
      const origin = document.createElement('span');
      origin.className = 'planner-badge source-' + booking.source;
      origin.textContent = sourceLabels[booking.source];
      card.append(' ', origin);
    }
    card.append(heading, details, reservation);
    if (contact.textContent) card.append(contact);
    if (['pending', 'confirmed'].includes(booking.status)) {
      const actions = document.createElement('div');
      for (const [next, label] of (booking.status === 'pending' ? [['confirmed', t("Confirm")], ['declined', t("Decline")]] : [['declined', t("Cancel appointment")]])) {
        const button = document.createElement('button');
        button.textContent = label;
        button.addEventListener('click', async () => {
          if (booking.status === 'confirmed' && !window.confirm(t("Cancel this appointment?"))) return;
          for (const control of actions.children) control.disabled = true;
          try {
            await request('PATCH', { id: booking.id, status: next });
            status.textContent = t("Request updated.");
            await load();
          } catch (error) {
            status.textContent = error.message;
            for (const control of actions.children) control.disabled = false;
          }
        });
        actions.append(button);
      }
      if (booking.status === 'confirmed') {
        const move = document.createElement('button');
        move.type = 'button';
        move.className = 'reschedule-booking';
        move.textContent = t('Reschedule');
        move.addEventListener('click', () => openReschedule(card, booking, move));
        actions.append(move);
      }
      card.append(actions);
    }
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'delete-booking';
    remove.textContent = t('Delete client details');
    remove.setAttribute('aria-label', t('Delete client details') + ' — ' + booking.name + ', ' + booking.time);
    remove.addEventListener('click', async () => {
      const upcoming = booking.status !== 'declined' && booking.day >= planning.today;
      const question = t('Permanently delete this booking with the name and phone number of the client? This cannot be undone.') +
        (upcoming ? '\n\n' + t('This appointment has not taken place yet. Its time becomes available again.') : '');
      if (!window.confirm(question)) return;
      remove.disabled = true;
      try {
        await request('DELETE', { id: booking.id });
        status.textContent = t('Client details deleted.');
        await load();
      } catch (error) {
        status.textContent = error.message;
        remove.disabled = false;
      }
    });
    card.append(remove);
    return card;
  }));
  if (!dailyBookings.length) list.textContent = t("No requests or appointments on this date.");
}
// Moving an appointment keeps its treatment and preparation time; only free start times are offered.
function openReschedule(card, booking, trigger) {
  if (card.querySelector('.reschedule-form')) return;
  trigger.disabled = true;
  const form = document.createElement('form');
  form.className = 'reschedule-form';
  const dayLabel = document.createElement('label');
  dayLabel.textContent = t('New date');
  const dayInput = document.createElement('input');
  dayInput.type = 'date';
  dayInput.required = true;
  dayInput.min = planning.today;
  dayInput.value = booking.day;
  dayLabel.append(dayInput);
  const timeLabel = document.createElement('label');
  timeLabel.textContent = t('New start time');
  const timeSelect = document.createElement('select');
  timeSelect.required = true;
  timeLabel.append(timeSelect);
  const message = document.createElement('p');
  message.setAttribute('role', 'status');
  const save = document.createElement('button');
  save.type = 'submit';
  save.textContent = t('Save new time');
  save.disabled = true;
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'secondary-action';
  cancel.textContent = t('Keep current time');
  const close = () => { form.remove(); trigger.disabled = false; trigger.focus(); };
  cancel.addEventListener('click', close);
  async function refresh() {
    timeSelect.replaceChildren();
    save.disabled = true;
    message.textContent = t('Loading available times…');
    try {
      const response = await fetch('/api/admin/availability?lang=' + language + '&booking=' + encodeURIComponent(booking.id) + '&day=' + encodeURIComponent(dayInput.value));
      if (response.status === 401) return checked(response);
      if (!response.ok) throw new Error(t('Could not load available times.'));
      const times = await response.json();
      timeSelect.replaceChildren(...times.map(time => new Option(time, time, false, dayInput.value === booking.day && time === booking.time)));
      message.textContent = times.length ? '' : t('No available times for this date and treatment.');
      save.disabled = !times.length;
    } catch (error) {
      message.textContent = error.message;
    }
  }
  dayInput.addEventListener('change', refresh);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    save.disabled = true;
    try {
      await request('PATCH', { id: booking.id, day: dayInput.value, time: timeSelect.value });
      date.value = dayInput.value;
      status.textContent = t('Appointment rescheduled.');
      await load();
    } catch (error) {
      message.textContent = error.message;
      save.disabled = false;
    }
  });
  form.append(dayLabel, timeLabel, save, cancel, message);
  card.append(form);
  refresh();
  dayInput.focus();
}
const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' });
for (const button of document.querySelectorAll('[data-step]')) {
  button.addEventListener('click', () => {
    if (!planning) return;
    const next = new Date(date.value || planning.today);
    next.setUTCDate(next.getUTCDate() + Number(button.dataset.step) * (view.value === 'week' ? 7 : 1));
    date.value = next.toISOString().slice(0, 10);
    date.dispatchEvent(new Event('change'));
  });
}
document.querySelector('#today').addEventListener('click', () => {
  if (!planning) return;
  date.value = planning.today;
  date.dispatchEvent(new Event('change'));
});
date.addEventListener('change', () => {
  planningStatus.textContent = '';
  status.textContent = '';
  if (planning) render();
});
const manualPanel = document.querySelector('#manual-appointment');
const manualForm = document.querySelector('#manual-booking');
const manualStatus = document.querySelector('#manual-status');
const manualSave = manualForm.querySelector('button');
let availabilitySequence = 0;
let savingAppointment = false;
async function refreshManualAvailability() {
  const sequence = ++availabilitySequence;
  manualSave.disabled = true;
  manualForm.elements.time.replaceChildren();
  if (!manualForm.elements.service.value || !manualForm.elements.day.value) return;
  manualStatus.textContent = t('Loading available times…');
  try {
    const response = await fetch('/api/admin/availability?lang=' + language + '&service=' + encodeURIComponent(manualForm.elements.service.value) + '&day=' + encodeURIComponent(manualForm.elements.day.value));
    if (response.status === 401) return checked(response);
    if (!response.ok) throw new Error(t('Could not load available times.'));
    const times = await response.json();
    if (sequence !== availabilitySequence) return;
    manualForm.elements.time.replaceChildren(...times.map(time => new Option(time, time)));
    manualStatus.textContent = times.length ? '' : t('No available times for this date and treatment.');
    manualSave.disabled = savingAppointment || !times.length;
  } catch (error) {
    if (sequence === availabilitySequence) manualStatus.textContent = error.message;
  }
}
manualPanel.addEventListener('toggle', () => {
  if (!manualPanel.open) return;
  manualForm.elements.day.value = date.value || planning?.today || '';
  refreshManualAvailability();
});
manualForm.elements.service.addEventListener('change', refreshManualAvailability);
manualForm.elements.day.addEventListener('change', refreshManualAvailability);
manualForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (savingAppointment || manualSave.disabled) return;
  savingAppointment = true;
  const values = Object.fromEntries(new FormData(manualForm));
  manualSave.disabled = true;
  for (const control of manualForm.elements) control.disabled = true;
  manualStatus.textContent = t('Saving appointment…');
  try {
    await request('POST', values);
    manualForm.reset();
    manualPanel.open = false;
    date.value = values.day;
    status.textContent = t('Appointment added.');
    await load().catch(() => {
      status.textContent += ' ' + t('Could not load the planner. Please refresh the page.');
    });
  } catch (error) {
    // Keep client details while refreshing a time that may have just been booked.
    await refreshManualAvailability();
    manualStatus.textContent = error.message;
  } finally {
    savingAppointment = false;
    for (const control of manualForm.elements) control.disabled = false;
    manualSave.disabled = !manualForm.elements.time.value;
  }
});
// Treatment settings: duration, preparation time after the treatment and booking method, per treatment.
let treatmentSettings = [];
const manualReservation = document.querySelector('#manual-reservation');
function describeManualReservation() {
  const selected = treatmentSettings.find(item => item.id === manualForm.elements.service.value);
  manualReservation.textContent = selected
    ? t('Reserved: {treatment} min treatment + {preparation} min preparation = {total} min')
      .replace('{treatment}', selected.duration).replace('{preparation}', selected.preparation).replace('{total}', selected.duration + selected.preparation)
    : '';
}
manualForm.elements.service.addEventListener('change', describeManualReservation);
async function loadTreatments() {
  treatmentSettings = await request('GET', undefined, 'treatments');
  const previousService = manualForm.elements.service.value;
  manualForm.elements.service.replaceChildren(...treatmentSettings.map(service => new Option(
    service.name + ' · ' + t('{treatment} min + {preparation} min preparation').replace('{treatment}', service.duration).replace('{preparation}', service.preparation), service.id
  )));
  if (previousService) manualForm.elements.service.value = previousService;
  describeManualReservation();
  if (manualPanel.open) await refreshManualAvailability();
  document.querySelector('#treatment-review').hidden = !treatmentSettings.some(service => service.needsReview);
  const container = document.querySelector('#treatment-settings');
  container.replaceChildren();
  for (const service of treatmentSettings) {
    const form = document.createElement('form');
    form.className = 'treatment-setting' + (service.needsReview ? ' needs-review' : '');
    const title = document.createElement('h3');
    title.textContent = service.name;
    if (service.needsReview) {
      const flag = document.createElement('span');
      flag.className = 'planner-badge pending';
      flag.textContent = t('Needs review');
      title.append(' ', flag);
    }
    const field = (label, input) => { const wrapper = document.createElement('label'); wrapper.textContent = label; wrapper.append(input); return wrapper; };
    const number = (value, min, max) => {
      const input = document.createElement('input');
      Object.assign(input, { type: 'number', min: String(min), max: String(max), step: '5', required: true, value: String(value) });
      return input;
    };
    const duration = number(service.duration, 5, 240);
    const preparation = number(service.preparation, 0, 120);
    const method = document.createElement('select');
    method.append(new Option(t('Direct online booking'), 'online'), new Option(t('WhatsApp request only'), 'whatsapp'));
    method.value = service.method;
    const save = document.createElement('button');
    save.type = 'submit';
    save.textContent = t('Save');
    form.append(title, field(t('Treatment duration (minutes)'), duration), field(t('Preparation time after treatment (minutes)'), preparation),
      field(t('Booking method'), method), save);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      save.disabled = true;
      const message = document.querySelector('#treatment-status');
      try {
        await request('PATCH', { id: service.id, duration: Number(duration.value), preparation: Number(preparation.value), method: method.value }, 'treatments');
        message.textContent = service.name + ': ' + t('Settings saved. They apply to new appointments; existing appointments keep their reserved time.');
        await loadTreatments();
        await load();
      } catch (error) {
        message.textContent = error.message;
      } finally {
        save.disabled = false;
      }
    });
    container.append(form);
  }
}
loadTreatments().catch(error => { document.querySelector('#treatment-status').textContent = error.message; });
load().catch(error => { status.textContent = error.message; });

}
initializePlanner().catch(() => {
  document.querySelector('#status').textContent = {
    nl: 'De planner kon niet worden geladen. Vernieuw de pagina.',
    en: 'Could not load the planner. Please refresh the page.',
    uk: 'Не вдалося завантажити планувальник. Оновіть сторінку.'
  }[document.documentElement.lang];
});
