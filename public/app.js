// Treatments and appointments. Each treatment is either booked online (confirmed immediately) or requested via
// WhatsApp, which Olena confirms personally and enters in her planner. The server decides which applies and
// checks every online booking again; opening WhatsApp never reserves anything on this website.
(() => {
const language = document.documentElement.lang;
const locale = { nl: 'nl-NL', en: 'en-GB', uk: 'uk-UA' }[language];
const copy = {
  nl: {
    request: 'Afspraak aanvragen via WhatsApp',
    book: 'Online boeken',
    message: treatment => 'Hallo Olena, ik wil graag een afspraak aanvragen' + (treatment ? ' voor ' + treatment + '.' : '. Gewenste behandeling: […].') +
      ' Mijn voorkeursdag is: […]. Mijn voorkeurstijd is: […]. Ik begrijp dat de afspraak pas vaststaat na jouw persoonlijke bevestiging.',
    unavailable: 'De behandelingen konden niet worden geladen. Bel of app Olena op 06 47238444.',
    choose: 'Kies een behandeling',
    loadingTimes: 'Beschikbare tijden laden…',
    noTimes: 'Er zijn de komende vier weken geen tijden vrij voor deze behandeling. Stuur Olena een WhatsApp of bel haar.',
    timesFailed: 'De beschikbare tijden konden niet worden geladen. Probeer het later opnieuw of bel Olena.',
    booking: 'Afspraak boeken…',
    confirmed: (treatment, date, time, id) => 'Je afspraak is bevestigd: ' + treatment + ' op ' + date + ' om ' + time + '. Boekingsnummer: ' + id +
      '. Kun je niet komen? Laat het Olena zo snel mogelijk weten via WhatsApp of telefoon.',
    unknown: 'We konden de boeking niet controleren. Bel Olena voordat je opnieuw boekt.',
  },
  en: {
    request: 'Request an appointment via WhatsApp',
    book: 'Book online',
    message: treatment => 'Hello Olena, I would like to request an appointment' + (treatment ? ' for ' + treatment + '.' : '. My preferred treatment is: […].') +
      ' My preferred day is: […]. My preferred time is: […]. I understand that the appointment is only confirmed after your personal confirmation.',
    unavailable: 'The treatments could not be loaded. Please call or WhatsApp Olena on 06 47238444.',
    choose: 'Choose a treatment',
    loadingTimes: 'Loading available times…',
    noTimes: 'There are no free times for this treatment in the next four weeks. Please send Olena a WhatsApp message or call her.',
    timesFailed: 'The available times could not be loaded. Please try again later or call Olena.',
    booking: 'Booking appointment…',
    confirmed: (treatment, date, time, id) => 'Your appointment is confirmed: ' + treatment + ' on ' + date + ' at ' + time + '. Booking reference: ' + id +
      '. Can’t make it? Please let Olena know as soon as possible by WhatsApp or phone.',
    unknown: 'We could not verify your booking. Please call Olena before booking again.',
  },
  uk: {
    request: 'Надіслати запит на запис у WhatsApp',
    book: 'Забронювати онлайн',
    message: treatment => 'Вітаю, Олено! Хочу записатися на процедуру' + (treatment ? ' «' + treatment + '».' : '. Бажана процедура: […].') +
      ' Бажаний день: […]. Бажаний час: […]. Розумію, що запис буде остаточним лише після вашого особистого підтвердження.',
    unavailable: 'Не вдалося завантажити процедури. Зателефонуйте або напишіть Олені у WhatsApp: 06 47238444.',
    choose: 'Виберіть процедуру',
    loadingTimes: 'Завантаження вільного часу…',
    noTimes: 'Найближчі чотири тижні немає вільного часу для цієї процедури. Напишіть Олені у WhatsApp або зателефонуйте.',
    timesFailed: 'Не вдалося завантажити вільний час. Спробуйте пізніше або зателефонуйте Олені.',
    booking: 'Бронювання…',
    confirmed: (treatment, date, time, id) => 'Ваш запис підтверджено: ' + treatment + ', ' + date + ' о ' + time + '. Номер запису: ' + id +
      '. Не зможете прийти? Повідомте Олені якнайшвидше через WhatsApp або телефоном.',
    unknown: 'Не вдалося перевірити запис. Зателефонуйте Олені, перш ніж бронювати ще раз.',
  },
}[language];
const select = document.querySelector('#request-service');
const whatsappPanel = document.querySelector('#whatsapp-request');
const requestLink = document.querySelector('#request-link');
const form = document.querySelector('#online-booking');
const { day, time } = form.elements;
const submit = form.querySelector('button');
const status = document.querySelector('#status');
const formatDay = new Intl.DateTimeFormat(locale, { dateStyle: 'full', timeZone: 'UTC' });
let number = '31647238444';
let services = [];
let slots = [];
let availabilityRequest = 0;
// encodeURIComponent keeps treatment names with &, + or quotes intact in the WhatsApp link.
const whatsappLink = text => 'https://wa.me/' + number + '?text=' + encodeURIComponent(text);
const selected = () => services.find(item => item.id === select.value);
const durationText = item => '€' + item.price + ' · ' + (language === 'uk' ? item.durationLabel.replace('min', 'хв') : item.durationLabel);

function updateTimes() {
  time.replaceChildren(...slots.filter(slot => slot.day === day.value).map(slot => new Option(slot.time, slot.time)));
  submit.disabled = !time.value;
}
async function loadAvailability() {
  const requestId = ++availabilityRequest;
  slots = [];
  day.replaceChildren();
  time.replaceChildren();
  submit.disabled = true;
  status.textContent = copy.loadingTimes;
  try {
    const response = await fetch('/api/availability?lang=' + language + '&service=' + encodeURIComponent(select.value));
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (requestId !== availabilityRequest) return;
    slots = result.slots;
    day.replaceChildren(...[...new Set(slots.map(slot => slot.day))].map(value => new Option(formatDay.format(new Date(value)), value)));
    updateTimes();
    status.textContent = slots.length ? '' : copy.noTimes;
  } catch {
    if (requestId === availabilityRequest) status.textContent = copy.timesFailed;
  }
}
// Shows the online booking form or the WhatsApp request, depending on the chosen treatment.
function showMethod() {
  const treatment = selected();
  const online = treatment?.method === 'online';
  form.hidden = !online;
  whatsappPanel.hidden = online;
  status.textContent = '';
  requestLink.href = whatsappLink(copy.message(treatment?.name));
  if (online) loadAvailability();
}
function card(item) {
  const article = document.createElement('article');
  const category = document.createElement('p');
  category.className = 'treatment-category';
  category.textContent = item.category;
  const heading = document.createElement('h3');
  heading.textContent = item.name;
  const description = document.createElement('p');
  description.className = 'treatment-description';
  description.textContent = item.description;
  const price = document.createElement('strong');
  price.textContent = durationText(item);
  let action;
  if (item.method === 'online') {
    action = document.createElement('button');
    action.type = 'button';
    action.className = 'treatment-request treatment-book';
    action.textContent = copy.book;
    action.addEventListener('click', () => {
      select.value = item.id;
      showMethod();
      document.querySelector('#afspraak').scrollIntoView({ behavior: 'smooth' });
      day.focus({ preventScroll: true });
    });
  } else {
    action = document.createElement('a');
    action.className = 'button treatment-request';
    action.href = whatsappLink(copy.message(item.name));
    action.target = '_blank';
    action.rel = 'noopener noreferrer';
    action.textContent = copy.request;
  }
  action.setAttribute('aria-label', action.textContent + ' — ' + item.name);
  article.append(category, heading, description, price, action);
  return article;
}
async function load() {
  const response = await fetch('/api/options?lang=' + language);
  if (!response.ok) throw new Error();
  const options = await response.json();
  if (/^\d{8,15}$/.test(options.whatsapp)) number = options.whatsapp;
  services = options.services;
  select.replaceChildren(new Option(copy.choose, ''), ...services.map(item => new Option(item.name + ' · ' + durationText(item), item.id)));
  document.querySelector('#services').replaceChildren(...services.map(card));
  for (const contact of document.querySelectorAll('[data-whatsapp]')) contact.href = 'https://wa.me/' + number;
  showMethod();
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  const treatment = selected();
  if (!treatment || !time.value) return;
  submit.disabled = true;
  status.textContent = copy.booking;
  const chosenDay = day.selectedOptions[0]?.textContent;
  try {
    const response = await fetch('/api/bookings?lang=' + language, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Olena-Request': '1' },
      body: JSON.stringify({ service: treatment.id, ...Object.fromEntries(new FormData(form)) }),
    });
    const result = await response.json();
    if (response.ok) {
      form.elements.name.value = '';
      form.elements.phone.value = '';
      await loadAvailability().catch(() => {});
      status.textContent = copy.confirmed(treatment.name, chosenDay, result.time, result.id);
      return;
    }
    if (response.status === 409) await loadAvailability().catch(() => {});
    status.textContent = result.error;
  } catch {
    status.textContent = copy.unknown;
  } finally {
    submit.disabled = !time.value;
  }
});
select.addEventListener('change', showMethod);
day.addEventListener('change', updateTimes);
requestLink.href = whatsappLink(copy.message());
load().catch(() => { status.textContent = copy.unavailable; });
})();
