import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Кінець життя рахунку, наскрізь: справжній процес API на тимчасовій базі.
 *
 * Досі «Видалити» був єдиним виходом, і рядок рахунку зникав разом із
 * посиланнями на нього — а його операції лишалися в історії з ключем, за яким
 * нічого немає. Тест тримає обидва правила, що це закрили: рахунок із
 * операціями не видаляється зовсім, а закритий зникає з гаманця, не приймає
 * нових операцій і повертається назад цілим.
 *
 * Курс заморожено в `app_cache` ще до старту сервера, інакше перерахунки
 * залежали б від мережі.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const PORT = 3234;
const BASE = `http://127.0.0.1:${PORT}`;
const AUTH = { 'x-telegram-init-data': 'dev-bypass', 'Content-Type': 'application/json' };
const USER = 'acctlifecycle';

let workDir;
let dbPath;
let proc;
const output = [];

const api = async (method, url, body) => {
  const res = await fetch(`${BASE}${url}`, {
    method,
    headers: AUTH,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
};

const accounts = async () => {
  const { body } = await api('GET', '/api/accounts');
  return Object.fromEntries(body.map((row) => [row.name, row]));
};

const createAccount = async (fields) => {
  const res = await api('POST', '/api/accounts', {
    sortIndex: 10,
    primaryCurrency: 'UAH',
    iconTone: fields.section === 'debt' ? 'debt' : fields.section,
    ...fields,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
};

beforeAll(async () => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'denga-account-lifecycle-'));
  dbPath = path.join(workDir, 'test.sqlite');
  const seed = await open({ filename: dbPath, driver: sqlite3.Database });
  await seed.exec('CREATE TABLE IF NOT EXISTS app_cache (key TEXT PRIMARY KEY, value TEXT NOT NULL, updatedAt TEXT NOT NULL)');
  const far = '2999-01-01T00:00:00.000Z';
  await seed.run('INSERT INTO app_cache (key, value, updatedAt) VALUES (?, ?, ?)', [
    'fx_rates',
    JSON.stringify({ base: 'USD', rates: { USD: 1, UAH: 40, PLN: 4 }, updatedAt: far }),
    far,
  ]);
  await seed.close();

  await new Promise((resolve, reject) => {
    proc = spawn(process.execPath, [path.join('server', 'api.js')], {
      cwd: repoRoot,
      env: {
        ...process.env,
        NODE_ENV: 'development',
        ALLOW_DEV_AUTH_BYPASS: '1',
        DEV_AUTH_USER_ID: USER,
        DATABASE_PATH: dbPath,
        PORT: String(PORT),
        TELEGRAM_BOT_TOKEN: '',
        API_RATE_LIMIT_PER_MIN: '100000',
        USER_RATE_LIMIT_PER_MIN: '100000',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const collect = (chunk) => {
      output.push(String(chunk));
      if (/server running/i.test(String(chunk))) resolve();
    };
    proc.stdout.on('data', collect);
    proc.stderr.on('data', collect);
    proc.on('exit', (code) => reject(new Error(`api вийшов з кодом ${code}\n${output.join('')}`)));
    setTimeout(() => reject(new Error(`api не піднявся за 25 с\n${output.join('')}`)), 25_000);
  });
}, 60_000);

afterAll(async () => {
  if (proc && proc.exitCode === null) {
    await new Promise((resolve) => {
      proc.once('exit', resolve);
      proc.kill();
      setTimeout(resolve, 3000);
    });
  }
  fs.rmSync(workDir, { recursive: true, force: true });
});

describe('рахунок, яким більше не користуються', () => {
  let card;
  let cash;
  let expenseId;

  it('порожній рахунок видаляється, як і раніше', async () => {
    const draft = await createAccount({ name: 'Помилка', section: 'cash', primaryAmount: 0 });
    expect((await api('DELETE', `/api/accounts/${draft.accountKey}`)).status).toBe(204);
    expect(await accounts()).not.toHaveProperty('Помилка');
  });

  it('рахунок із операцією не видаляється — його операції лишилися б без рахунку', async () => {
    card = await createAccount({ name: 'Картка', section: 'bank', primaryAmount: 5000 });
    cash = await createAccount({ name: 'Готівка', section: 'cash', primaryAmount: 1000 });

    const expense = await api('POST', '/api/transactions', {
      amount: 500,
      currency: 'UAH',
      categoryId: 'food',
      type: 'expense',
      date: '2026-11-09',
      accountKey: card.accountKey,
    });
    expect(expense.status, JSON.stringify(expense.body)).toBe(201);
    expenseId = expense.body.id;
    expect((await accounts())['Картка'].primaryAmount).toBe(4500);

    const refused = await api('DELETE', `/api/accounts/${card.accountKey}`);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'ACCOUNT_HAS_OPERATIONS', operationCount: 1 });
    // Найголовніше: рахунок на місці, і його витрата теж.
    expect((await accounts())['Картка'].primaryAmount).toBe(4500);
  });

  it('закриття лишає і рахунок, і його історію — але позначає його закритим', async () => {
    const closed = await api('POST', `/api/accounts/${card.accountKey}/close`);
    expect(closed.status, JSON.stringify(closed.body)).toBe(200);
    expect(typeof closed.body.closedAt).toBe('string');

    const row = (await accounts())['Картка'];
    expect(row.closedAt).toBe(closed.body.closedAt);
    // Залишок нікуди не дівся: його просто більше не рахують у капіталі.
    expect(row.primaryAmount).toBe(4500);

    const history = await api('GET', '/api/transactions');
    expect(history.body.some((tx) => tx.id === expenseId)).toBe(true);
  });

  it('закритий рахунок не приймає нових операцій', async () => {
    const expense = await api('POST', '/api/transactions', {
      amount: 100,
      currency: 'UAH',
      categoryId: 'food',
      type: 'expense',
      date: '2026-11-09',
      accountKey: card.accountKey,
    });
    expect(expense.status).toBe(400);
    expect(expense.body).toMatchObject({ code: 'ACCOUNT_NOT_FOUND' });

    const transfer = await api('POST', '/api/transactions', {
      amount: 100,
      currency: 'UAH',
      type: 'transfer',
      date: '2026-11-09',
      fromAccountKey: cash.accountKey,
      toAccountKey: card.accountKey,
    });
    expect(transfer.status).toBe(409);
    expect(transfer.body).toMatchObject({ code: 'TRANSFER_ACCOUNT_CLOSED' });

    // Жодна з відмов нічого не зрушила.
    const rows = await accounts();
    expect(rows['Картка'].primaryAmount).toBe(4500);
    expect(rows['Готівка'].primaryAmount).toBe(1000);
  });

  it('повторне закриття не помилка', async () => {
    expect((await api('POST', `/api/accounts/${card.accountKey}/close`)).status).toBe(200);
  });

  it('рахунок відкривається назад із тим самим залишком і знову приймає операції', async () => {
    const reopened = await api('POST', `/api/accounts/${card.accountKey}/reopen`);
    expect(reopened.status, JSON.stringify(reopened.body)).toBe(200);
    expect(reopened.body.closedAt).toBe(null);
    expect(reopened.body.primaryAmount).toBe(4500);

    const expense = await api('POST', '/api/transactions', {
      amount: 500,
      currency: 'UAH',
      categoryId: 'food',
      type: 'expense',
      date: '2026-11-09',
      accountKey: card.accountKey,
    });
    expect(expense.status, JSON.stringify(expense.body)).toBe(201);
    expect((await accounts())['Картка'].primaryAmount).toBe(4000);
  });

  it('видалити можна знову, щойно жодної операції по рахунку не лишилось', async () => {
    const history = await api('GET', '/api/transactions');
    for (const tx of history.body.filter((row) => row.accountKey === card.accountKey)) {
      expect((await api('DELETE', `/api/transactions/${tx.id}`)).status).toBe(204);
    }
    expect((await api('DELETE', `/api/accounts/${card.accountKey}`)).status).toBe(204);
    expect(await accounts()).not.toHaveProperty('Картка');
  });
});
