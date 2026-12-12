import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Свої групи рахунків наскрізь: справжній процес API на тимчасовій базі.
 * Група — лише заголовок: рахунок у ній поводиться як звичайні гроші, а
 * видалення групи не чіпає ні рахунок, ні баланс.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const PORT = 3236;
const BASE = `http://127.0.0.1:${PORT}`;
const AUTH = { 'x-telegram-init-data': 'dev-bypass', 'Content-Type': 'application/json' };
const USER = 'acctgroups';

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
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'denga-account-groups-api-'));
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


const TEAL = '#2EC4B6';

describe('свої групи рахунків через API', () => {
  let group;
  let account;

  it('створює групу й рахунок у ній', async () => {
    const created = await api('POST', '/api/account-groups', { name: 'Конверти', color: TEAL });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    group = created.body;
    account = await createAccount({ name: 'Їжа', section: 'bank', primaryAmount: 1000, groupId: group.id });
    expect(account.groupId).toBe(group.id);
    expect((await accounts())['Їжа'].groupId).toBe(group.id);
    expect((await api('GET', '/api/account-groups')).body).toEqual([group]);
  });

  it('витрата з рахунку групи списує баланс', async () => {
    const expense = await api('POST', '/api/transactions', {
      amount: 100,
      currency: 'UAH',
      categoryId: 'food',
      type: 'expense',
      date: '2026-12-12',
      accountKey: account.accountKey,
    });
    expect(expense.status, JSON.stringify(expense.body)).toBe(201);
    expect((await accounts())['Їжа'].primaryAmount).toBe(900);
  });

  it('PUT без groupId групу зберігає', async () => {
    const res = await api('PUT', `/api/accounts/${account.accountKey}`, {
      name: 'Їжа і побут',
      section: 'bank',
      sortIndex: 10,
      primaryCurrency: 'UAH',
      iconTone: 'bank',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.groupId).toBe(group.id);
    expect((await accounts())['Їжа і побут'].groupId).toBe(group.id);
  });

  it('PUT із section crypto групу скидає', async () => {
    const coin = await createAccount({ name: 'Скарбничка', section: 'cash', primaryAmount: 0, groupId: group.id });
    const res = await api('PUT', `/api/accounts/${coin.accountKey}`, {
      name: 'Скарбничка',
      section: 'crypto',
      sortIndex: 10,
      primaryCurrency: 'BTC',
      iconTone: 'crypto',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.groupId).toBeNull();
  });

  it('groupId на борг — 400', async () => {
    const res = await api('POST', '/api/accounts', {
      name: 'Мишко',
      section: 'debt',
      sortIndex: 10,
      primaryAmount: 100,
      primaryCurrency: 'UAH',
      iconTone: 'debt',
      groupId: group.id,
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('ACCOUNT_GROUP_SECTION');
  });

  it('знімок віддає групи і помічає їхню зміну', async () => {
    const first = await fetch(`${BASE}/api/sync`, { headers: AUTH });
    expect(first.status).toBe(200);
    const etag = first.headers.get('ETag');
    expect((await first.json()).accountGroups).toEqual([group]);

    const renamed = await api('PUT', `/api/account-groups/${group.id}`, { name: 'Депозити', color: TEAL });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);

    const second = await fetch(`${BASE}/api/sync`, { headers: { ...AUTH, 'If-None-Match': etag } });
    expect(second.status).toBe(200);
    expect((await second.json()).accountGroups.map((g) => g.name)).toEqual(['Депозити']);
  });

  it('видалення групи лишає рахунок і баланс', async () => {
    const res = await api('DELETE', `/api/account-groups/${group.id}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ releasedAccounts: 1 });
    const row = (await accounts())['Їжа і побут'];
    expect(row.groupId).toBeNull();
    expect(row.primaryAmount).toBe(900);
    expect((await api('GET', '/api/account-groups')).body).toEqual([]);
  });

  it('дубль назви — 409 з кодом', async () => {
    await api('POST', '/api/account-groups', { name: 'Відпустка', color: TEAL });
    const res = await api('POST', '/api/account-groups', { name: ' відпустка ', color: TEAL });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('ACCOUNT_GROUP_NAME_TAKEN');
  });
});

describe('порядок рахунків і груп', () => {
  const keysInOrder = async (names) => {
    const { body } = await api('GET', '/api/accounts');
    return body.filter((row) => names.includes(row.name)).map((row) => row.name);
  };

  it('переставляє рахунки', async () => {
    const a = await createAccount({ name: 'Порядок А', section: 'bank', primaryAmount: 0 });
    const b = await createAccount({ name: 'Порядок Б', section: 'bank', primaryAmount: 0 });
    const c = await createAccount({ name: 'Порядок В', section: 'bank', primaryAmount: 0 });
    const res = await api('POST', '/api/accounts/reorder', { keys: [c.accountKey, a.accountKey, b.accountKey] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await keysInOrder(['Порядок А', 'Порядок Б', 'Порядок В'])).toEqual(['Порядок В', 'Порядок А', 'Порядок Б']);
  });

  it('невідомий ключ — 400, і порядок не змінився', async () => {
    const before = await keysInOrder(['Порядок А', 'Порядок Б', 'Порядок В']);
    const { body } = await api('GET', '/api/accounts');
    const a = body.find((row) => row.name === 'Порядок А');
    const res = await api('POST', '/api/accounts/reorder', { keys: ['not-mine', a.accountKey] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('REORDER_INVALID');
    expect(await keysInOrder(['Порядок А', 'Порядок Б', 'Порядок В'])).toEqual(before);
  });

  it('чужий ключ після своїх — відкат уже записаного', async () => {
    const before = await keysInOrder(['Порядок А', 'Порядок Б', 'Порядок В']);
    const { body } = await api('GET', '/api/accounts');
    const keyOf = (name) => body.find((row) => row.name === name).accountKey;
    const res = await api('POST', '/api/accounts/reorder', {
      keys: [keyOf('Порядок Б'), keyOf('Порядок А'), 'not-mine'],
    });
    expect(res.status).toBe(400);
    expect(await keysInOrder(['Порядок А', 'Порядок Б', 'Порядок В'])).toEqual(before);
  });

  it('дубль чи порожній список — 400', async () => {
    const { body } = await api('GET', '/api/accounts');
    const a = body.find((row) => row.name === 'Порядок А');
    expect((await api('POST', '/api/accounts/reorder', { keys: [a.accountKey, a.accountKey] })).status).toBe(400);
    expect((await api('POST', '/api/accounts/reorder', { keys: [] })).status).toBe(400);
  });

  it('переставляє групи', async () => {
    const g1 = (await api('POST', '/api/account-groups', { name: 'Перша група', color: TEAL })).body;
    const g2 = (await api('POST', '/api/account-groups', { name: 'Друга група', color: TEAL })).body;
    const res = await api('POST', '/api/account-groups/reorder', { ids: [g2.id, g1.id] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const names = (await api('GET', '/api/account-groups')).body.map((g) => g.name).filter((n) => n.endsWith('група'));
    expect(names).toEqual(['Друга група', 'Перша група']);
    const bad = await api('POST', '/api/account-groups/reorder', { ids: ['nope', g1.id] });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('REORDER_INVALID');
  });
});

describe('порядок розділів гаманця', () => {
  const order = async () => (await api('GET', '/api/account-sections/order')).body;

  it('спочатку порожній, потім тримає збережений порядок', async () => {
    expect(await order()).toEqual([]);
    const res = await api('POST', '/api/account-sections/reorder', { ids: ['cash', 'bank', 'crypto'] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await order()).toEqual(['cash', 'bank', 'crypto']);
    const sync = await api('GET', '/api/sync');
    expect(sync.body.accountSectionOrder).toEqual(['cash', 'bank', 'crypto']);
  });

  it('невідомий розділ чи чужа група — 400, порядок той самий', async () => {
    for (const ids of [['bank', 'savings'], ['bank', 'group:not-mine'], ['bank', 'bank'], []]) {
      const res = await api('POST', '/api/account-sections/reorder', { ids });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('REORDER_INVALID');
    }
    expect(await order()).toEqual(['cash', 'bank', 'crypto']);
  });

  it('свої групи отримують sort_index за місцем у списку', async () => {
    const groups = (await api('GET', '/api/account-groups')).body;
    const [first, second] = groups;
    const res = await api('POST', '/api/account-sections/reorder', {
      ids: [`group:${second.id}`, 'bank', `group:${first.id}`],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const after = (await api('GET', '/api/account-groups')).body.map((g) => g.id);
    expect(after.indexOf(second.id)).toBeLessThan(after.indexOf(first.id));
  });
});
