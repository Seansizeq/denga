import fs from 'fs';
import os from 'os';
import path from 'path';
import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initDb } from './db.js';
import { runMigrations } from './migrations.js';
import {
  customCategoriesUserScopedKey,
  legacyDebtSign,
  legacyTransactionCurrencyFromNote,
  plannerDaysToShiftEntries,
  recentSubscriptionCharges,
  transactionAccountColumn,
  userDataVersionCounters,
} from './migrations-list.js';

let workDir;
let db;
let previousDatabasePath;
const silent = { logger: { log: () => {} } };

beforeEach(async () => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'denga-migrations-'));
  previousDatabasePath = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = path.join(workDir, 'test.sqlite');
  db = await initDb();
});

afterEach(async () => {
  await db?.close();
  if (previousDatabasePath === undefined) delete process.env.DATABASE_PATH;
  else process.env.DATABASE_PATH = previousDatabasePath;
  fs.rmSync(workDir, { recursive: true, force: true });
});

const now = () => new Date().toISOString();

const addCategory = (userId, id, name) =>
  db.run(
    `INSERT INTO custom_categories (id, user_id, type, name, normalized_name, icon, color, createdAt, updatedAt)
     VALUES (?, ?, 'expense', ?, ?, 'Coffee', '#7C5CFF', ?, ?)`,
    [id, userId, name, name.toLowerCase(), now(), now()],
  );

describe('001 — власні категорії з ключем у межах користувача', () => {
  // initDb уже прогнав міграції, тож перевіряємо підсумковий стан схеми.
  it('дає двом людям завести категорію з однаковою назвою', async () => {
    const sameId = 'custom:%D0%9A%D0%B0%D0%B2%D0%B0|Coffee|%237C5CFF';

    await addCategory('111', sameId, 'Кава');
    // Саме цей рядок раніше падав з UNIQUE constraint failed і давав 500.
    await addCategory('222', sameId, 'Кава');

    const rows = await db.all('SELECT user_id FROM custom_categories ORDER BY user_id');
    expect(rows.map((r) => r.user_id)).toEqual(['111', '222']);
  });

  it('і далі не дає одній людині завести дубль', async () => {
    await addCategory('111', 'custom:X|Tag|%23FFFFFF', 'Кава');
    await expect(addCategory('111', 'custom:X|Tag|%23FFFFFF', 'Кава')).rejects.toThrow(/UNIQUE/);
  });

  it('унікальність назви теж рахується в межах людини', async () => {
    await addCategory('111', 'custom:A|Tag|%23FFFFFF', 'Кава');
    // Інший id, та сама нормалізована назва — для того самого користувача це дубль.
    await expect(addCategory('111', 'custom:B|Tag|%23FFFFFF', 'Кава')).rejects.toThrow(/UNIQUE/);
    // А для іншого — ні.
    await expect(addCategory('222', 'custom:B|Tag|%23FFFFFF', 'Кава')).resolves.toBeTruthy();
  });

  it('переносить наявні рядки, а не створює порожню таблицю', async () => {
    // Відтворюємо стару таблицю з глобальним ключем і даними в ній.
    await db.exec('DROP TABLE custom_categories');
    await db.exec(`CREATE TABLE custom_categories (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL DEFAULT '', type TEXT NOT NULL,
      name TEXT NOT NULL, normalized_name TEXT NOT NULL, icon TEXT NOT NULL,
      color TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL)`);
    await addCategory('111', 'custom:Стара|Tag|%23FFFFFF', 'Стара');
    await db.run('DELETE FROM app_cache');

    await runMigrations(db, [customCategoriesUserScopedKey], silent);

    const rows = await db.all('SELECT id, user_id, name FROM custom_categories');
    expect(rows).toEqual([{ id: 'custom:Стара|Tag|%23FFFFFF', user_id: '111', name: 'Стара' }]);
  });
});

describe('002 — валюта з примітки', () => {
  const addTx = (id, currency, note) =>
    db.run(
      `INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date, note)
       VALUES (?, '111', 100, ?, 'food', 'expense', ?, ?)`,
      [id, currency, now(), note],
    );

  const runStep = async () => {
    await db.run('DELETE FROM app_cache');
    await runMigrations(db, [legacyTransactionCurrencyFromNote], silent);
  };

  it('переносить валюту з маркера в колонку', async () => {
    await addTx('a', 'UAH', 'Обід Currency: PLN');
    await runStep();
    expect((await db.get("SELECT currency FROM transactions WHERE id = 'a'")).currency).toBe('PLN');
  });

  it('не чіпає примітку, де валюта згадана просто текстом', async () => {
    // Груба заміна за підрядком «UAH» зіпсувала б саме такий рядок.
    await addTx('b', 'PLN', 'переказ у UAH з картки');
    await runStep();
    expect((await db.get("SELECT currency FROM transactions WHERE id = 'b'")).currency).toBe('PLN');
  });

  it('невідомий код згортає до гривні — як робив старий розбір', async () => {
    await addTx('c', 'PLN', 'Currency: EUR');
    await runStep();
    expect((await db.get("SELECT currency FROM transactions WHERE id = 'c'")).currency).toBe('UAH');
  });

  it('не переписує деномінацію крипти', async () => {
    // `normalizeCurrency` згортала BTC до UAH, тож старий код переписав би
    // цей рядок на USD і знищив суму в монеті.
    await addTx('d', 'BTC', 'купівля Currency: USD');
    await runStep();
    expect((await db.get("SELECT currency FROM transactions WHERE id = 'd'")).currency).toBe('BTC');
  });

  it('виконується один раз', async () => {
    await addTx('e', 'UAH', 'Currency: PLN');
    await runStep();
    // Друга спроба нічого не робить, бо крок уже відмічений.
    const second = await runMigrations(db, [legacyTransactionCurrencyFromNote], silent);
    expect(second.applied).toEqual([]);
  });
});

describe('003 — лічильники версії даних', () => {
  const userId = '111';

  const version = () =>
    db.get('SELECT transactions_v AS tx, accounts_v AS acc FROM user_data_version WHERE user_id = ?', [userId]);

  const addTx = (id) =>
    db.run(
      `INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date)
       VALUES (?, ?, 10, 'UAH', 'food', 'expense', ?)`,
      [id, userId, now()],
    );

  it('росте на кожен запис транзакції — і на вставку, і на правку, і на видалення', async () => {
    await addTx('t1');
    const afterInsert = await version();
    expect(afterInsert.tx).toBe(1);

    await db.run("UPDATE transactions SET amount = 20 WHERE id = 't1'");
    expect((await version()).tx).toBe(2);

    await db.run("DELETE FROM transactions WHERE id = 't1'");
    expect((await version()).tx).toBe(3);
  });

  it('рахує рахунки окремо від транзакцій', async () => {
    await addTx('t1');
    await db.run(
      `INSERT INTO account_portfolio (account_key, user_id, section, sort_index, name,
        primary_amount, primary_currency, icon_tone, updatedAt)
       VALUES ('acc', ?, 'cash', 0, 'Готівка', 0, 'UAH', 'neutral', ?)`,
      [userId, now()],
    );

    const v = await version();
    expect(v.tx).toBe(1);
    expect(v.acc).toBe(1);
  });

  it('не змішує версії різних людей', async () => {
    await addTx('t1');
    await db.run(
      `INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date)
       VALUES ('t2', '222', 10, 'UAH', 'food', 'expense', ?)`,
      [now()],
    );

    expect((await version()).tx).toBe(1);
    const other = await db.get("SELECT transactions_v AS tx FROM user_data_version WHERE user_id = '222'");
    expect(other.tx).toBe(1);
  });

  it('стартує з наявних даних, а не з нуля', async () => {
    // Інакше клієнт із кешем «версія 3» вважав би свіжу версію 1 застарілою
    // і не оновився б.
    await db.exec('DROP TRIGGER trg_txv_insert');
    await addTx('old1');
    await addTx('old2');
    await db.run('DELETE FROM user_data_version');
    await db.run('DELETE FROM app_cache');

    await runMigrations(db, [userDataVersionCounters], silent);

    expect((await version()).tx).toBe(2);
  });
});

describe('004 — ручні зміни переїжджають у записи', () => {
  const addDay = (userId, day, patch = {}) =>
    db.run(
      `INSERT INTO planner_days (day, user_id, hasShift, workedHours, salaryRate, salaryAmount, salary_currency, note, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `${userId}:${day}`,
        userId,
        patch.hasShift === undefined ? 1 : patch.hasShift,
        patch.workedHours ?? 8,
        patch.salaryRate ?? 0,
        patch.salaryAmount ?? 800,
        patch.salaryCurrency ?? 'UAH',
        patch.note ?? 'Склад • 🌙',
        now(),
      ],
    );

  const addEntry = (userId, day, patch = {}) =>
    db.run(
      `INSERT INTO planner_shift_entries
       (id, user_id, day, started_at, ended_at, worked_hours, salary_rate, salary_amount,
        salary_currency, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'UAH', ?, ?, ?)`,
      [
        patch.id ?? `e-${day}`,
        userId,
        day,
        patch.startedAt ?? `${day}T06:00:00.000Z`,
        patch.endedAt ?? `${day}T14:00:00.000Z`,
        patch.workedHours ?? 8,
        patch.salaryAmount ?? 500,
        patch.note ?? 'З бота',
        now(),
        now(),
      ],
    );

  const runStep = async () => {
    await db.run('DELETE FROM app_cache');
    await runMigrations(db, [plannerDaysToShiftEntries], silent);
  };

  const entriesOf = (userId, day) =>
    db.all('SELECT * FROM planner_shift_entries WHERE user_id = ? AND day = ?', [userId, day]);

  it('робить із рядка дня справжню зміну', async () => {
    await addDay('111', '2026-05-04', { workedHours: 7.5, salaryAmount: 750, salaryCurrency: 'PLN' });
    await runStep();

    const [entry] = await entriesOf('111', '2026-05-04');
    expect(entry).toMatchObject({
      worked_hours: 7.5,
      salary_amount: 750,
      salary_currency: 'PLN',
      note: 'Склад • 🌙',
      // Часу ніколи не зберігали, тож вигадувати його нема з чого.
      entry_mode: 'hours',
      start_time: '',
    });
  });

  it('не чіпає день, де зміна вже є записом', async () => {
    // Інакше день із запущеною ботом зміною отримав би другу, з тими самими
    // годинами — і місяць виріс би вдвічі.
    await addDay('111', '2026-05-05');
    await addEntry('111', '2026-05-05');
    await runStep();

    expect(await entriesOf('111', '2026-05-05')).toHaveLength(1);
  });

  it('позначений день без годин і грошей лишається просто позначеним', async () => {
    await addDay('111', '2026-05-06', { workedHours: 0, salaryAmount: 0 });
    await runStep();

    expect(await entriesOf('111', '2026-05-06')).toHaveLength(0);
    const day = await db.get("SELECT hasShift FROM planner_days WHERE day = '111:2026-05-06'");
    expect(day.hasShift).toBe(1);
  });

  it('ріже тривалість, набрану без двокрапки', async () => {
    // «8:30» на цифровій клавіатурі виходило як 830 годин.
    await addDay('111', '2026-05-07', { workedHours: 830 });
    await runStep();

    const [entry] = await entriesOf('111', '2026-05-07');
    expect(entry.worked_hours).toBe(24);
  });

  it('відновлює час змін бота з їхніх міток', async () => {
    await db.run('INSERT OR REPLACE INTO users (telegram_id, chat_id, timezone) VALUES (111, 111, ?)', ['UTC']);
    await addEntry('111', '2026-05-08', {
      startedAt: '2026-05-08T09:15:00.000Z',
      endedAt: '2026-05-08T17:45:00.000Z',
    });
    await runStep();

    const [entry] = await entriesOf('111', '2026-05-08');
    expect(entry).toMatchObject({ start_time: '09:15', end_time: '17:45', entry_mode: 'range' });
  });

  it('рядок дня стає сумою своїх змін', async () => {
    await addDay('111', '2026-05-09', { workedHours: 3, salaryAmount: 300 });
    await addEntry('111', '2026-05-09', { id: 'e-extra', workedHours: 5, salaryAmount: 500 });
    await runStep();

    const day = await db.get("SELECT workedHours, salaryAmount FROM planner_days WHERE day = '111:2026-05-09'");
    // Ручна зміна не переносилась (запис уже був), тож день дорівнює запису.
    expect(day).toMatchObject({ workedHours: 5, salaryAmount: 500 });
  });

  it('рахує суму зі ставки, коли рядок дня показував її на льоту', async () => {
    // День зберігав ставку й години окремо, а гроші малював добутком. Запис
    // зміни так не вміє — сума має лягти полем, інакше вона зникне.
    await addDay('111', '2026-05-11', { workedHours: 6.5, salaryRate: 40, salaryAmount: 0 });
    await runStep();

    const [entry] = await entriesOf('111', '2026-05-11');
    expect(entry.salary_amount).toBe(260);
  });
  it('виконується один раз', async () => {
    await addDay('111', '2026-05-10');
    await runStep();
    const second = await runMigrations(db, [plannerDaysToShiftEntries], silent);

    expect(second.applied).toEqual([]);
    expect(await entriesOf('111', '2026-05-10')).toHaveLength(1);
  });
});

describe('005 — рахунок з примітки в колонку', () => {
  const addTx = (id, type, note, extra = {}) =>
    db.run(
      `INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date, note, fromAccountKey, toAccountKey)
       VALUES (?, '111', 100, 'UAH', ?, ?, ?, ?, ?, ?)`,
      [id, type === 'transfer' ? 'transfer' : 'food', type, now(), note, extra.from ?? null, extra.to ?? null],
    );
  const row = (id) => db.get('SELECT accountKey, note FROM transactions WHERE id = ?', [id]);
  const runStep = async () => {
    await db.run('DELETE FROM app_cache');
    await runMigrations(db, [transactionAccountColumn], silent);
  };

  it('переносить рахунок у колонку й прибирає маркер з примітки', async () => {
    await addTx('a', 'expense', 'Хліб Account: u1_card_abc123');
    await runStep();
    expect(await row('a')).toEqual({ accountKey: 'u1_card_abc123', note: 'Хліб' });
  });

  it('примітка, від якої нічого не лишилось, стає порожньою', async () => {
    await addTx('b', 'income', 'Account: usdt');
    await runStep();
    expect(await row('b')).toEqual({ accountKey: 'usdt', note: null });
  });

  it('перекази не чіпає — їхні рахунки й так у власних колонках', async () => {
    await addTx('c', 'transfer', 'Account: x', { from: 'a', to: 'b' });
    await runStep();
    expect(await row('c')).toEqual({ accountKey: null, note: 'Account: x' });
  });

  it('примітку без маркера лишає як є', async () => {
    await addTx('d', 'expense', 'Account у назві магазину немає');
    await runStep();
    expect(await row('d')).toEqual({ accountKey: null, note: 'Account у назві магазину немає' });
  });
});

describe('006 — старе правило знаку боргу', () => {
  const addAccount = (key, section, direction) =>
    db.run(
      `INSERT INTO account_portfolio
        (account_key, user_id, section, sort_index, name, primary_amount, primary_currency, icon_tone, debt_direction, updatedAt)
       VALUES (?, '111', ?, 0, ?, 1000, 'UAH', ?, ?, ?)`,
      [key, section, key, section, direction, now()],
    );
  const addTx = (id, type, extra = {}) =>
    db.run(
      `INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date, accountKey, fromAccountKey, toAccountKey)
       VALUES (?, '111', 100, 'UAH', ?, ?, ?, ?, ?, ?)`,
      [id, extra.category ?? 'food', type, now(), extra.account ?? null, extra.from ?? null, extra.to ?? null],
    );
  const flag = async (id) => (await db.get('SELECT legacyDebtSign FROM transactions WHERE id = ?', [id])).legacyDebtSign;
  const runStep = async () => {
    await db.run('DELETE FROM app_cache');
    await runMigrations(db, [legacyDebtSign], silent);
  };

  beforeEach(async () => {
    await addAccount('owe', 'debt', 'owed_by_me');
    await addAccount('lent', 'debt', 'owed_to_me');
    await addAccount('card', 'bank', null);
  });

  it('позначає дохід і витрату на боргу «я винен»', async () => {
    await addTx('e', 'expense', { account: 'owe' });
    await addTx('i', 'income', { account: 'OWE' });
    await runStep();
    expect(await flag('e')).toBe(1);
    expect(await flag('i')).toBe(1);
  });

  it('позначає старе повернення боргу, що списувало його через fromAccountKey', async () => {
    await addTx('r', 'income', { category: 'debt_return', from: 'owe' });
    await runStep();
    expect(await flag('r')).toBe(1);
  });

  it('не чіпає перекази, борг «мені винні» і звичайні рахунки', async () => {
    await addTx('t', 'transfer', { category: 'transfer', from: 'card', to: 'owe' });
    await addTx('l', 'expense', { account: 'lent' });
    await addTx('c', 'expense', { account: 'card' });
    await runStep();
    expect(await flag('t')).toBeNull();
    expect(await flag('l')).toBeNull();
    expect(await flag('c')).toBeNull();
  });

  it('не чіпає чужий рахунок із тим самим ключем', async () => {
    await db.run(
      `INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date, accountKey)
       VALUES ('x', '222', 100, 'UAH', 'food', 'expense', ?, 'owe')`,
      [now()],
    );
    await runStep();
    expect(await flag('x')).toBeNull();
  });
});

describe('007 — недавні автосписання підписок', () => {
  const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000).toISOString();
  const addSub = (id, userId, name) =>
    db.run(
      `INSERT INTO subscriptions (id, user_id, name, amount, currency, categoryId, cycle, nextChargeDate, active, createdAt, updatedAt)
       VALUES (?, ?, ?, 15.49, 'USD', 'entertainment', 'monthly', '2099-01-01', 1, ?, ?)`,
      [id, userId, name, now(), now()],
    );
  const addTx = (id, userId, note, date, type = 'expense') =>
    db.run(
      `INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date, note)
       VALUES (?, ?, 15.49, 'USD', 'entertainment', ?, ?, ?)`,
      [id, userId, type, date, note],
    );
  const charges = () =>
    db.all(
      `SELECT subscription_id AS sub, transaction_id AS tx, source, name, amount, currency, category_id AS category
       FROM subscription_charges ORDER BY transaction_id`,
    );
  const runStep = async () => {
    await db.run('DELETE FROM app_cache');
    await runMigrations(db, [recentSubscriptionCharges], silent);
  };

  it('записує автосписання останніх днів — і з приміткою підписки перед маркером', async () => {
    await addSub('netflix', '111', 'Netflix');
    await addSub('spotify', '111', 'Spotify Premium');
    await addTx('a', '111', 'Subscription: Netflix', daysAgo(2));
    await addTx('b', '111', 'сімейний • Subscription: Spotify Premium', daysAgo(1));
    await runStep();
    expect(await charges()).toEqual([
      { sub: 'netflix', tx: 'a', source: 'autopay', name: 'Netflix', amount: 15.49, currency: 'USD', category: 'entertainment' },
      { sub: 'spotify', tx: 'b', source: 'autopay', name: 'Spotify Premium', amount: 15.49, currency: 'USD', category: 'entertainment' },
    ]);
  });

  it('не чіпає старі списання, доходи, чужі підписки й видалені підписки', async () => {
    await addSub('netflix', '111', 'Netflix');
    await addTx('old', '111', 'Subscription: Netflix', daysAgo(30));
    await addTx('inc', '111', 'Subscription: Netflix', daysAgo(1), 'income');
    await addTx('other', '222', 'Subscription: Netflix', daysAgo(1));
    await addTx('gone', '111', 'Subscription: Disney+', daysAgo(1));
    await runStep();
    expect(await charges()).toEqual([]);
  });
});

describe('008 — свої групи рахунків', () => {
  const columns = async (table) => (await db.all(`PRAGMA table_info(${table})`)).map((c) => c.name);
  const accountsVersion = async (userId) =>
    (await db.get('SELECT accounts_v AS v FROM user_data_version WHERE user_id = ?', [userId]))?.v ?? 0;
  const addGroup = (userId, id, name) =>
    db.run(
      `INSERT INTO account_groups (id, user_id, name, normalized_name, color, sort_index, created_at, updated_at)
       VALUES (?, ?, ?, ?, '#2EC4B6', 10, ?, ?)`,
      [id, userId, name, name.toLowerCase(), now(), now()],
    );

  it('створює таблицю груп і колонку group_id', async () => {
    expect(await columns('account_groups')).toEqual(
      expect.arrayContaining(['id', 'user_id', 'name', 'normalized_name', 'color', 'sort_index', 'created_at', 'updated_at']),
    );
    expect(await columns('account_portfolio')).toContain('group_id');
  });

  it('зміна групи піднімає accounts_v', async () => {
    const before = await accountsVersion('u1');
    await addGroup('u1', 'g1', 'Конверти');
    const afterInsert = await accountsVersion('u1');
    expect(afterInsert).toBeGreaterThan(before);
    await db.run("UPDATE account_groups SET name = 'Депозити' WHERE id = 'g1'");
    expect(await accountsVersion('u1')).toBeGreaterThan(afterInsert);
  });

  it('не дає одній людині дві групи з однаковою normalized_name', async () => {
    await addGroup('u1', 'g1', 'Конверти');
    await expect(addGroup('u1', 'g2', 'Конверти')).rejects.toThrow(/UNIQUE constraint failed/);
    await expect(addGroup('u2', 'g3', 'Конверти')).resolves.toBeDefined();
  });
});

describe('009 — порядок розділів гаманця', () => {
  const accountsVersion = async (userId) =>
    (await db.get('SELECT accounts_v AS v FROM user_data_version WHERE user_id = ?', [userId]))?.v ?? 0;

  it('створює таблицю, і зміна порядку піднімає accounts_v', async () => {
    const before = await accountsVersion('u1');
    await db.run(
      "INSERT INTO account_section_order (user_id, section_ids, updated_at) VALUES ('u1', '[\"cash\",\"bank\"]', ?)",
      [now()],
    );
    const afterInsert = await accountsVersion('u1');
    expect(afterInsert).toBeGreaterThan(before);
    await db.run("UPDATE account_section_order SET section_ids = '[\"bank\"]' WHERE user_id = 'u1'");
    expect(await accountsVersion('u1')).toBeGreaterThan(afterInsert);
  });
});
