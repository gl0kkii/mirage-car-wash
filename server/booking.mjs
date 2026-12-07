import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const MAX_BODY_BYTES = 4096;
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const moscowClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Moscow', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

class BookingError extends Error {
  constructor(status, code, message, fields) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

function normalizedText(value, limit) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}]/u.test(value)) return '';
  const text = value.normalize('NFC').trim().replace(/ +/g, ' ');
  return text.length <= limit ? text : '';
}

function validDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const utc = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(utc.valueOf()) && utc.toISOString().slice(0, 10) === date;
}

function parseBooking(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new BookingError(400, 'INVALID_BODY', 'Передайте данные записи.');
  }

  const name = normalizedText(body.name, 80);
  const phoneText = normalizedText(body.phone, 32);
  const digits = phoneText.replace(/\D/g, '');
  const car = normalizedText(body.car, 100);
  const plate = normalizedText(body.plate, 20).toUpperCase();
  const tariffId = normalizedText(body.tariffId, 48);
  const date = normalizedText(body.date, 10);
  const time = normalizedText(body.time, 5);
  const requestId = normalizedText(body.requestId, 36).toLowerCase();
  const fields = {};

  if (!/\p{L}/u.test(name)) fields.name = 'Укажите имя.';
  if (!/^\+?[\d ().-]+$/.test(phoneText) || digits.length < 7 || digits.length > 15) {
    fields.phone = 'Укажите действующий номер телефона.';
  }
  if (!car || !/[\p{L}\p{N}]/u.test(car)) fields.car = 'Укажите марку и модель автомобиля.';
  if (!/^[\p{L}\p{N}][\p{L}\p{N} .-]{0,19}$/u.test(plate)) fields.plate = 'Укажите регистрационный номер.';
  if (!validDate(date)) fields.date = 'Выберите корректную дату.';
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) fields.time = 'Выберите корректное время.';
  if (!tariffId) fields.tariffId = 'Выберите тариф.';
  if (!UUID.test(requestId)) fields.requestId = 'Не удалось определить запрос записи.';
  if (Object.keys(fields).length) {
    throw new BookingError(422, 'VALIDATION_ERROR', 'Проверьте поля записи.', fields);
  }

  const phone = phoneText.startsWith('+') ? `+${digits}` : digits;
  return { requestId, tariffId, name, phone, car, plate, date, time };
}

function requireFutureSlot(booking, now) {
  const { year, month, day, hour, minute } = Object.fromEntries(
    moscowClock.formatToParts(now).map(({ type, value }) => [type, value]),
  );
  const today = `${year}-${month}-${day}`;
  if (booking.date < today || (booking.date === today && booking.time <= `${hour}:${minute}`)) {
    const fields = booking.date < today
      ? { date: 'Укажите дату в будущем.' }
      : { time: 'Укажите время в будущем.' };
    throw new BookingError(422, 'VALIDATION_ERROR', 'Проверьте дату и время записи.', fields);
  }
}

function openBookings(filename, tariffs, now) {
  mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(filename);
  database.exec(`
    PRAGMA busy_timeout = 3000;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS bookings (
      id TEXT PRIMARY KEY NOT NULL,
      request_id TEXT UNIQUE NOT NULL,
      tariff_id TEXT NOT NULL,
      price INTEGER NOT NULL CHECK (price >= 0),
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      car TEXT NOT NULL,
      plate TEXT NOT NULL,
      date TEXT NOT NULL,
      time TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (date, time)
    ) STRICT;
  `);
  const priceById = new Map(tariffs.map(({ id, price }) => [id, price]));
  const findRequest = database.prepare(`
    SELECT id, tariff_id AS tariffId, price, name, phone, car, plate, date, time
    FROM bookings WHERE request_id = ?
  `);
  const insertBooking = database.prepare(`
    INSERT INTO bookings (id, request_id, tariff_id, price, name, phone, car, plate, date, time, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(date, time) DO NOTHING
    RETURNING id, tariff_id AS tariffId, date, time, price
  `);

  function save(booking) {
    database.exec('BEGIN IMMEDIATE');
    try {
      const previous = findRequest.get(booking.requestId);
      if (previous) {
        const sameIntent = ['tariffId', 'name', 'phone', 'car', 'plate', 'date', 'time']
          .every((field) => previous[field] === booking[field]);
        if (!sameIntent) throw new BookingError(409, 'REQUEST_CONFLICT', 'Эта попытка записи уже использована.');
        const { id, tariffId, date, time, price } = previous;
        database.exec('COMMIT');
        return { status: 200, confirmation: { id, tariffId, date, time, price } };
      }

      const { requestId, tariffId, name, phone, car, plate, date, time } = booking;
      const price = priceById.get(tariffId);
      if (!Number.isSafeInteger(price) || price < 0) {
        throw new BookingError(422, 'INVALID_TARIFF', 'Выберите доступный тариф.', { tariffId: 'Тариф недоступен.' });
      }
      const currentTime = now();
      requireFutureSlot(booking, currentTime);
      const confirmation = insertBooking.get(
        randomUUID(), requestId, tariffId, price, name, phone, car, plate, date, time, currentTime.toISOString(),
      );
      if (!confirmation) throw new BookingError(409, 'SLOT_TAKEN', 'Это время уже занято. Выберите другое.');
      database.exec('COMMIT');
      return { status: 201, confirmation };
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  return { save, close: () => database.close() };
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new BookingError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Передайте данные записи в JSON.');
  }

  const rejectTooLarge = () => new BookingError(413, 'BODY_TOO_LARGE', 'Данные записи слишком длинные.');
  if (Number(request.headers['content-length']) > MAX_BODY_BYTES) throw rejectTooLarge();
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY_BYTES) throw rejectTooLarge();
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new BookingError(400, 'INVALID_JSON', 'Не удалось прочитать данные записи.');
  }
}

export function createBookingServer({ filename, tariffs, allowedOrigin, now = () => new Date() }) {
  const origin = allowedOrigin ? new URL(allowedOrigin).origin : null;
  const bookings = openBookings(filename, tariffs, now);
  const server = createServer({ headersTimeout: 5000, requestTimeout: 10000, maxHeaderSize: 8192 }, async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    response.setHeader('Vary', 'Origin');
    const reply = (status, data) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify(data));
    };

    try {
      if (request.url !== '/api/bookings') throw new BookingError(404, 'NOT_FOUND', 'Страница не найдена.');
      const requestOrigin = request.headers.origin;
      if (requestOrigin) {
        const allowed = origin ? requestOrigin === origin : /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(requestOrigin);
        if (!allowed) throw new BookingError(403, 'ORIGIN_NOT_ALLOWED', 'Запись с этого адреса недоступна.');
        response.setHeader('Access-Control-Allow-Origin', requestOrigin);
      }
      if (request.method === 'OPTIONS') {
        response.writeHead(204, { 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
        response.end();
        return;
      }
      if (request.method !== 'POST') {
        response.setHeader('Allow', 'POST, OPTIONS');
        throw new BookingError(405, 'METHOD_NOT_ALLOWED', 'Этот способ запроса не поддерживается.');
      }

      const { status, confirmation } = bookings.save(parseBooking(await readJson(request)));
      reply(status, confirmation);
    } catch (error) {
      if (response.destroyed || request.socket.destroyed) return;
      if (!request.readableEnded) {
        response.setHeader('Connection', 'close');
      }
      const issue = error instanceof BookingError
        ? error
        : new BookingError(503, 'BOOKING_UNAVAILABLE', 'Не удалось сохранить запись. Попробуйте ещё раз.');
      reply(issue.status, { error: { code: issue.code, message: issue.message, fields: issue.fields } });
    }
  });
  server.on('close', bookings.close);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.umask(0o077);
  const { tariffs } = await import('../tariff-data.js');
  const filename = resolve(process.env.MIRAGE_BOOKING_DB || join(homedir(), '.mirage-bookings', 'bookings.sqlite'));
  const port = Number(process.env.MIRAGE_BOOKING_PORT || 8780);
  const server = createBookingServer({ filename, tariffs, allowedOrigin: process.env.MIRAGE_BOOKING_ORIGIN });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Запись доступна на http://127.0.0.1:${port}/api/bookings`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
}
