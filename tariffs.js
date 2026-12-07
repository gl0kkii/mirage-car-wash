import { formatPrice, tariffs } from './tariff-data.js';

const motion = matchMedia('(prefers-reduced-motion: reduce)');
const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';
const moscowDate = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function createTariffExperience(root, { getDoorAnchors, moveCamera }) {
  const choices = root.querySelector('.tariffs-choices');
  const detail = root.querySelector('.tariff-detail');
  const summary = detail.querySelector('.tariff-summary');
  const title = summary.querySelector('.tariff-detail-name');
  const description = summary.querySelector('.tariff-detail-description');
  const services = summary.querySelector('.tariff-services');
  const price = summary.querySelector('.tariff-detail-price');
  const back = summary.querySelector('.tariff-back');
  const form = detail.querySelector('.tariff-form');
  const submit = form.querySelector('.tariff-submit');
  const status = form.querySelector('.tariff-form-status');
  const endpoint = import.meta.env.VITE_BOOKING_API_URL || (import.meta.env.DEV ? '/api/bookings' : '');
  const cards = new Map();
  let state = 'closed';
  let transition;
  let selected;
  let sending = false;
  let booked = false;
  let request;

  for (const tariff of tariffs) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'tariff-card';
    card.append(
      label('tariff-card-name', tariff.name),
      label('tariff-card-price', formatPrice(tariff.price)),
      label('tariff-card-description', tariff.description),
    );
    card.addEventListener('click', () => { void select(tariff); });
    choices.querySelector(`[data-side="${tariff.side}"]`).append(card);
    cards.set(tariff.id, card);
  }

  back.addEventListener('click', () => { void returnToChoices(); });
  form.addEventListener('submit', book);
  form.addEventListener('input', ({ target }) => {
    target.setCustomValidity?.('');
    if (target.name === 'date') form.elements.time.setCustomValidity('');
    if (status.dataset.state === 'error') setStatus('');
  });

  async function open() {
    if (state !== 'closed') return;
    const signal = beginTransition();
    root.hidden = false;
    root.inert = true;
    choices.hidden = false;
    choices.inert = true;
    await animateCards(signal, true);
    if (signal.aborted) return;
    root.inert = false;
    choices.inert = false;
    state = 'choices';
  }

  async function select(tariff) {
    if (state !== 'choices') return;
    selected = tariff;
    const side = tariff.side === 'left' ? -1 : 1;
    const signal = beginTransition();
    choices.inert = true;
    const orbit = moveCamera(side, signal);
    await animate(choices, [{ opacity: 1 }, { opacity: 0 }], 310, signal);
    if (signal.aborted) return;
    choices.hidden = true;
    present(tariff);
    detail.hidden = false;
    detail.scrollTop = 0;
    detail.inert = true;
    await Promise.all([
      orbit,
      animate(summary, enterPanel(side), 480, signal, 740),
      animate(form, enterPanel(-side), 480, signal, 795),
    ]);
    if (signal.aborted) return;
    detail.inert = false;
    state = 'detail';
    title.focus({ preventScroll: true });
  }

  async function returnToChoices() {
    if (state !== 'detail' || sending) return;
    const card = cards.get(selected.id);
    const signal = beginTransition();
    detail.inert = true;
    const orbit = moveCamera(0, signal);
    await animate(detail, [{ opacity: 1 }, { opacity: 0 }], 300, signal);
    if (signal.aborted) return;
    detail.hidden = true;
    await orbit;
    if (signal.aborted) return;
    choices.hidden = false;
    await animateCards(signal, false);
    if (signal.aborted) return;
    choices.inert = false;
    state = 'choices';
    card.focus({ preventScroll: true });
  }

  function animateCards(signal, first) {
    const bounds = root.getBoundingClientRect();
    const doors = getDoorAnchors() || { left: { x: 0.34, y: 0.52 }, right: { x: 0.66, y: 0.52 } };
    const bySide = { left: 0, right: 0 };
    const flights = tariffs.map((tariff) => {
      const card = cards.get(tariff.id);
      const to = card.getBoundingClientRect();
      const door = doors[tariff.side];
      const x = bounds.left + bounds.width * door.x - to.left - to.width / 2;
      const y = bounds.top + bounds.height * door.y - to.top - to.height / 2;
      const index = bySide[tariff.side]++;
      const side = tariff.side === 'left' ? -1 : 1;
      const delay = index * (first ? 145 : 65) + (side === 1 ? 65 : 0);
      return animate(card, [
        { opacity: 0, transform: `translate3d(${x}px, ${y}px, 0) perspective(760px) rotateY(${side * 48}deg) rotateZ(${side * 8}deg) scale(0.34)` },
        { opacity: 1, transform: 'translate3d(0, 0, 0) perspective(760px) rotateY(0deg) rotateZ(0deg) scale(1)' },
      ], first ? 730 + index * 35 : 540, signal, delay);
    });
    root.dataset.visible = '';
    return Promise.all(flights);
  }

  function present(tariff) {
    detail.dataset.side = tariff.side;
    title.textContent = tariff.name;
    description.textContent = tariff.description;
    price.textContent = formatPrice(tariff.price);
    services.replaceChildren(...tariff.services.map((service) => {
      const item = document.createElement('li');
      item.textContent = service;
      return item;
    }));
    form.reset();
    for (const input of form.querySelectorAll('input')) input.setCustomValidity('');
    form.elements.date.min = moscowDate.format(new Date());
    booked = false;
    request = undefined;
    submit.disabled = false;
    submit.textContent = 'Записаться на мойку';
    setStatus(endpoint ? '' : 'Демо-тарифы. Онлайн-запись ещё не подключена.');
  }

  async function book(event) {
    event.preventDefault();
    if (sending || booked || state !== 'detail') return;
    if (!endpoint) {
      setStatus('Онлайн-запись ещё не подключена.', 'error');
      return;
    }

    const fields = Object.fromEntries([...new FormData(form)].map(([key, value]) => [key, value.trim()]));
    const digits = fields.phone.replace(/\D/g, '');
    const phoneValid = /^\+?[\d ().-]+$/.test(fields.phone) && digits.length >= 7 && digits.length <= 15;
    form.elements.phone.setCustomValidity(phoneValid ? '' : 'Введите действующий номер телефона.');
    const time = Date.parse(`${fields.date}T${fields.time}:00+03:00`);
    form.elements.time.setCustomValidity(time > Date.now() ? '' : 'Выберите дату и время в будущем.');
    if (!form.reportValidity()) return;

    const payload = { tariffId: selected.id, ...fields };
    const key = JSON.stringify(payload);
    if (request?.key !== key) request = { key, id: crypto.randomUUID() };
    sending = true;
    submit.disabled = true;
    back.disabled = true;
    form.setAttribute('aria-busy', 'true');
    setStatus('Сохраняем запись…');

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, requestId: request.id }),
        signal: AbortSignal.timeout(15000),
      });
      const result = await response.json();
      if (!response.ok) {
        for (const [field, message] of Object.entries(result.error?.fields || {})) {
          if (Object.hasOwn(fields, field)) form.elements[field].setCustomValidity(message);
        }
        setStatus(result.error?.message || 'Запись не сохранилась. Попробуйте ещё раз.', 'error');
        form.reportValidity();
        return;
      }
      if (typeof result.id !== 'string' || result.tariffId !== selected.id
        || result.date !== fields.date || result.time !== fields.time) throw new Error('Invalid booking receipt');
      booked = true;
      submit.textContent = 'Запись подтверждена';
      const [year, month, day] = result.date.split('-');
      setStatus(`${day}.${month}.${year} в ${result.time} (МСК). Номер записи ${result.id}.`, 'success');
    } catch {
      setStatus('Подтверждение не получено. Повторите отправку, чтобы проверить запись.', 'error');
    } finally {
      sending = false;
      submit.disabled = booked;
      back.disabled = false;
      form.removeAttribute('aria-busy');
    }
  }

  function setStatus(message, kind = '') {
    status.textContent = message;
    status.dataset.state = kind;
  }

  function beginTransition() {
    transition?.abort();
    transition = new AbortController();
    state = 'moving';
    return transition.signal;
  }

  function reset() {
    transition?.abort();
    state = 'closed';
    root.hidden = true;
    root.inert = true;
    delete root.dataset.visible;
    detail.hidden = true;
    detail.inert = true;
  }

  function escape() {
    if (state === 'detail') {
      void returnToChoices();
      return true;
    }
    return state === 'moving';
  }

  return { open, reset, escape, isBusy: () => state === 'moving' || sending };
}

function label(className, text) {
  const element = document.createElement('span');
  element.className = className;
  element.textContent = text;
  return element;
}

function enterPanel(side) {
  return [
    { opacity: 0, transform: `translate3d(${side * 26}px, 5px, 0)` },
    { opacity: 1, transform: 'translate3d(0, 0, 0)' },
  ];
}

function animate(element, frames, duration, signal, delay = 0) {
  if (motion.matches || signal.aborted) return Promise.resolve();
  const animation = element.animate(frames, { duration, delay, easing: ease, fill: 'both' });
  const cancel = () => animation.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  return animation.finished.catch(() => {}).finally(() => {
    signal.removeEventListener('abort', cancel);
    animation.cancel();
  });
}
