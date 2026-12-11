import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { initDb } from './db.js';
import {
  ACCOUNT_GROUP_COLORS,
  AccountGroupError,
  createAccountGroup,
  deleteAccountGroup,
  listAccountGroups,
  resolveGroupIdForAccount,
  updateAccountGroup,
} from './account-groups.js';
import { ACCOUNT_GROUP_COLORS as CLIENT_COLORS } from '../src/constants/accountGroupColors';

let workDir;
let db;
let previousDatabasePath;

beforeEach(async () => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'denga-account-groups-'));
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

const [TEAL, PINK] = ACCOUNT_GROUP_COLORS;

/** Очікує відмову з конкретним статусом і кодом. */
const refusal = async (promise, status, code) => {
  const error = await promise.then(
    () => null,
    (e) => e,
  );
  expect(error).toBeInstanceOf(AccountGroupError);
  expect({ status: error.status, code: error.code }).toEqual({ status, code });
};

const addAccount = (userId, key, section, amount, groupId) =>
  db.run(
    `INSERT INTO account_portfolio
       (account_key, user_id, section, sort_index, name, primary_amount, primary_currency, icon_tone, group_id, updatedAt)
     VALUES (?, ?, ?, 10, ?, ?, 'UAH', ?, ?, ?)`,
    [key, userId, section, key, amount, section, groupId, new Date().toISOString()],
  );

describe('свої групи рахунків', () => {
  it('створює групу й повертає її в списку лише власника', async () => {
    const group = await createAccountGroup(db, 'u1', { name: '  Конверти  ', color: TEAL });
    expect(group).toMatchObject({ name: 'Конверти', color: TEAL });
    expect(typeof group.id).toBe('string');
    expect(await listAccountGroups(db, 'u1')).toEqual([group]);
    expect(await listAccountGroups(db, 'u2')).toEqual([]);
  });

  it('відмовляє в дублі назви без урахування регістру й пробілів', async () => {
    await createAccountGroup(db, 'u1', { name: 'Конверти', color: TEAL });
    await refusal(createAccountGroup(db, 'u1', { name: ' конверти ', color: PINK }), 409, 'ACCOUNT_GROUP_NAME_TAKEN');
  });

  it('відмовляє в порожній і задовгій назві', async () => {
    await refusal(createAccountGroup(db, 'u1', { name: '   ', color: TEAL }), 400, 'ACCOUNT_GROUP_NAME');
    await refusal(createAccountGroup(db, 'u1', { name: 'я'.repeat(41), color: TEAL }), 400, 'ACCOUNT_GROUP_NAME');
    await expect(createAccountGroup(db, 'u1', { name: 'я'.repeat(40), color: TEAL })).resolves.toBeDefined();
  });

  it('відмовляє в кольорі не з палітри', async () => {
    await refusal(createAccountGroup(db, 'u1', { name: 'Конверти', color: '#000000' }), 400, 'ACCOUNT_GROUP_COLOR');
  });

  it('не дає завести 21-шу групу', async () => {
    for (let i = 0; i < 20; i += 1) {
      await createAccountGroup(db, 'u1', { name: `Група ${i}`, color: TEAL });
    }
    await refusal(createAccountGroup(db, 'u1', { name: 'Зайва', color: TEAL }), 409, 'ACCOUNT_GROUP_LIMIT');
  });

  it('ставить нову групу після наявних', async () => {
    const first = await createAccountGroup(db, 'u1', { name: 'Перша', color: TEAL });
    const second = await createAccountGroup(db, 'u1', { name: 'Друга', color: PINK });
    expect(second.sortIndex).toBeGreaterThan(first.sortIndex);
    expect((await listAccountGroups(db, 'u1')).map((g) => g.name)).toEqual(['Перша', 'Друга']);
  });

  it('перейменовує й перефарбовує групу', async () => {
    const group = await createAccountGroup(db, 'u1', { name: 'Конверти', color: TEAL });
    const updated = await updateAccountGroup(db, 'u1', group.id, { name: 'Депозити', color: PINK });
    expect(updated).toMatchObject({ id: group.id, name: 'Депозити', color: PINK });
  });

  it('дозволяє зберегти групу з її ж назвою, але не з чужою', async () => {
    const a = await createAccountGroup(db, 'u1', { name: 'Конверти', color: TEAL });
    await createAccountGroup(db, 'u1', { name: 'Депозити', color: TEAL });
    await expect(updateAccountGroup(db, 'u1', a.id, { name: 'КОНВЕРТИ', color: PINK })).resolves.toBeDefined();
    await refusal(updateAccountGroup(db, 'u1', a.id, { name: 'депозити', color: PINK }), 409, 'ACCOUNT_GROUP_NAME_TAKEN');
  });

  it('видалення повертає рахунки без зміни балансу', async () => {
    const group = await createAccountGroup(db, 'u1', { name: 'Конверти', color: TEAL });
    await addAccount('u1', 'food', 'bank', 500, group.id);
    expect(await deleteAccountGroup(db, 'u1', group.id)).toEqual({ releasedAccounts: 1 });
    const row = await db.get('SELECT group_id AS groupId, primary_amount AS amount FROM account_portfolio WHERE account_key = ?', ['food']);
    expect(row).toEqual({ groupId: null, amount: 500 });
    expect(await listAccountGroups(db, 'u1')).toEqual([]);
  });

  it('не чіпає чужу групу', async () => {
    const group = await createAccountGroup(db, 'u1', { name: 'Конверти', color: TEAL });
    await refusal(updateAccountGroup(db, 'u2', group.id, { name: 'Моя', color: TEAL }), 404, 'ACCOUNT_GROUP_NOT_FOUND');
    await refusal(deleteAccountGroup(db, 'u2', group.id), 404, 'ACCOUNT_GROUP_NOT_FOUND');
    expect(await listAccountGroups(db, 'u1')).toHaveLength(1);
  });

  it('палітра однакова на сервері й клієнті', () => {
    expect([...CLIENT_COLORS]).toEqual(ACCOUNT_GROUP_COLORS);
  });
});

describe('resolveGroupIdForAccount', () => {
  let group;
  beforeEach(async () => {
    group = await createAccountGroup(db, 'u1', { name: 'Конверти', color: TEAL });
  });

  it('без поля groupId лишає поточну групу грошовому рахунку', async () => {
    expect(await resolveGroupIdForAccount(db, 'u1', { groupId: undefined, section: 'cash', currentGroupId: group.id })).toBe(group.id);
    expect(await resolveGroupIdForAccount(db, 'u1', { groupId: undefined, section: 'bank', currentGroupId: null })).toBeNull();
  });

  it('без поля groupId скидає групу, коли рахунок став не грошовим', async () => {
    expect(await resolveGroupIdForAccount(db, 'u1', { groupId: undefined, section: 'crypto', currentGroupId: group.id })).toBeNull();
  });

  it('null чи порожній рядок знімає групу', async () => {
    expect(await resolveGroupIdForAccount(db, 'u1', { groupId: null, section: 'bank', currentGroupId: group.id })).toBeNull();
    expect(await resolveGroupIdForAccount(db, 'u1', { groupId: '', section: 'bank', currentGroupId: group.id })).toBeNull();
  });

  it('приймає власну групу для банку й готівки', async () => {
    expect(await resolveGroupIdForAccount(db, 'u1', { groupId: group.id, section: 'bank' })).toBe(group.id);
    expect(await resolveGroupIdForAccount(db, 'u1', { groupId: group.id, section: 'cash' })).toBe(group.id);
  });

  it('відмовляє для крипти, акцій і боргу', async () => {
    for (const section of ['crypto', 'stocks', 'debt']) {
      await refusal(resolveGroupIdForAccount(db, 'u1', { groupId: group.id, section }), 400, 'ACCOUNT_GROUP_SECTION');
    }
  });

  it('відмовляє для чужої чи неіснуючої групи', async () => {
    await refusal(resolveGroupIdForAccount(db, 'u2', { groupId: group.id, section: 'bank' }), 400, 'ACCOUNT_GROUP_NOT_FOUND');
    await refusal(resolveGroupIdForAccount(db, 'u1', { groupId: 'nope', section: 'bank' }), 400, 'ACCOUNT_GROUP_NOT_FOUND');
  });
});
