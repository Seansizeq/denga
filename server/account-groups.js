import { randomUUID } from 'node:crypto';

/**
 * Свої групи рахунків.
 *
 * Група — лише заголовок у гаманці, під яким стоять банківські й готівкові
 * рахунки. Тип рахунку (`section`) вона не змінює, тож платежі, борги й цілі
 * бачать такий рахунок як звичайні гроші. Видалення групи нічого, крім самої
 * групи, не видаляє: її рахунки повертаються у свої Банк чи Готівку.
 */

/** Та сама палітра, що в `src/constants/accountGroupColors.ts`. */
export const ACCOUNT_GROUP_COLORS = ['#2EC4B6', '#E86FB0', '#B5D334', '#C08457', '#5C6BC0', '#D4A5FF'];
export const ACCOUNT_GROUP_LIMIT = 20;
export const ACCOUNT_GROUP_NAME_MAX = 40;
/** Розділи, рахунки яких можуть лежати у своїй групі. */
export const MONEY_SECTIONS = ['bank', 'cash'];

export class AccountGroupError extends Error {
  constructor(status, code, error) {
    super(error);
    this.name = 'AccountGroupError';
    this.status = status;
    this.code = code;
  }
}

const GROUP_SELECT = `
  SELECT id, name, color, sort_index AS sortIndex
  FROM account_groups`;

const cleanName = (raw) => (typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '');

const validateInput = ({ name, color }) => {
  const clean = cleanName(name);
  if (!clean || [...clean].length > ACCOUNT_GROUP_NAME_MAX) {
    throw new AccountGroupError(400, 'ACCOUNT_GROUP_NAME', `name must be 1–${ACCOUNT_GROUP_NAME_MAX} characters`);
  }
  if (!ACCOUNT_GROUP_COLORS.includes(color)) {
    throw new AccountGroupError(400, 'ACCOUNT_GROUP_COLOR', 'color must be one of the group palette');
  }
  return { name: clean, normalized: clean.toLowerCase(), color };
};

const assertNameFree = async (db, userId, normalized, exceptId = null) => {
  const taken = await db.get(
    'SELECT id FROM account_groups WHERE user_id = ? AND normalized_name = ? AND id IS NOT ? LIMIT 1',
    [userId, normalized, exceptId],
  );
  if (taken) throw new AccountGroupError(409, 'ACCOUNT_GROUP_NAME_TAKEN', 'a group with this name already exists');
};

const readGroup = (db, userId, id) => db.get(`${GROUP_SELECT} WHERE user_id = ? AND id = ?`, [userId, id]);

const readOwnGroup = async (db, userId, id) => {
  const group = await readGroup(db, userId, String(id ?? ''));
  if (!group) throw new AccountGroupError(404, 'ACCOUNT_GROUP_NOT_FOUND', 'group not found');
  return group;
};

export const listAccountGroups = (db, userId) =>
  db.all(`${GROUP_SELECT} WHERE user_id = ? ORDER BY sort_index ASC, created_at ASC`, [userId]);

export const createAccountGroup = async (db, userId, input) => {
  const { name, normalized, color } = validateInput(input ?? {});
  const { count, maxSort } = await db.get(
    'SELECT COUNT(*) AS count, MAX(sort_index) AS maxSort FROM account_groups WHERE user_id = ?',
    [userId],
  );
  if (count >= ACCOUNT_GROUP_LIMIT) {
    throw new AccountGroupError(409, 'ACCOUNT_GROUP_LIMIT', `at most ${ACCOUNT_GROUP_LIMIT} groups`);
  }
  await assertNameFree(db, userId, normalized);
  const id = randomUUID();
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO account_groups (id, user_id, name, normalized_name, color, sort_index, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, userId, name, normalized, color, (maxSort ?? 0) + 10, now, now],
  );
  return readGroup(db, userId, id);
};

export const updateAccountGroup = async (db, userId, id, input) => {
  const group = await readOwnGroup(db, userId, id);
  const { name, normalized, color } = validateInput(input ?? {});
  await assertNameFree(db, userId, normalized, group.id);
  await db.run(
    `UPDATE account_groups SET name = ?, normalized_name = ?, color = ?, updated_at = ?
     WHERE user_id = ? AND id = ?`,
    [name, normalized, color, new Date().toISOString(), userId, group.id],
  );
  return readGroup(db, userId, group.id);
};

export const deleteAccountGroup = async (db, userId, id) => {
  const group = await readOwnGroup(db, userId, id);
  const released = await db.run(
    'UPDATE account_portfolio SET group_id = NULL, updatedAt = ? WHERE user_id = ? AND group_id = ?',
    [new Date().toISOString(), userId, group.id],
  );
  await db.run('DELETE FROM account_groups WHERE user_id = ? AND id = ?', [userId, group.id]);
  return { releasedAccounts: released?.changes ?? 0 };
};

/**
 * Група, з якою рахунок запишеться. `groupId === undefined` — клієнт поля не
 * надіслав (старий клієнт чи форма без змін групи): тоді група лишається, якщо
 * рахунок і далі грошовий, і злітає, якщо його перевели в крипту чи борг.
 */
export const resolveGroupIdForAccount = async (db, userId, { groupId, section, currentGroupId = null }) => {
  const isMoney = MONEY_SECTIONS.includes(section);
  if (groupId === undefined) return isMoney ? currentGroupId ?? null : null;
  if (groupId === null || groupId === '') return null;
  const group = await readGroup(db, userId, String(groupId));
  if (!group) throw new AccountGroupError(400, 'ACCOUNT_GROUP_NOT_FOUND', 'group not found');
  if (!isMoney) {
    throw new AccountGroupError(400, 'ACCOUNT_GROUP_SECTION', 'only bank and cash accounts can be in a group');
  }
  return group.id;
};

/**
 * Впорядкований список ключів для перестановки: непорожній, без дублів, лише
 * рядки. Інакше — `REORDER_INVALID`, і нічого не записується.
 */
export const parseOrderList = (raw) => {
  const list = Array.isArray(raw) ? raw.map((v) => (typeof v === 'string' ? v.trim() : '')) : [];
  if (list.length === 0 || list.some((v) => !v) || new Set(list).size !== list.length) {
    throw new AccountGroupError(400, 'REORDER_INVALID', 'order must be a non-empty list of distinct ids');
  }
  return list;
};

/**
 * Ставить рядкам `sort_index = (i + 1) * 10` у даному порядку. Кожен рядок має
 * належати людині — інакше відмова, і транзакція відкочує вже записане.
 */
export const reorderRows = async (tx, { table, idColumn, sortColumn, userId, ids }) => {
  for (const [i, id] of ids.entries()) {
    const result = await tx.run(
      `UPDATE ${table} SET ${sortColumn} = ? WHERE user_id = ? AND ${idColumn} = ?`,
      [(i + 1) * 10, userId, id],
    );
    if (!result?.changes) {
      throw new AccountGroupError(400, 'REORDER_INVALID', 'unknown id in the order');
    }
  }
};

export const reorderAccountGroups = (tx, userId, rawIds) =>
  reorderRows(tx, {
    table: 'account_groups',
    idColumn: 'id',
    sortColumn: 'sort_index',
    userId,
    ids: parseOrderList(rawIds),
  });


/** Вбудовані розділи гаманця, як їх називає клієнт (`src/utils/accountSections.ts`). */
export const BUILTIN_SECTION_IDS = [
  'bank',
  'cash',
  'crypto',
  'stocks',
  'goal',
  'debt-owed-to-me',
  'debt-owed-by-me',
];

/** Збережений порядок розділів; `[]` — людина ще нічого не рухала. */
export const readSectionOrder = async (db, userId) => {
  const row = await db.get('SELECT section_ids AS ids FROM account_section_order WHERE user_id = ?', [userId]);
  try {
    const ids = JSON.parse(row?.ids ?? '[]');
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
  } catch {
    return [];
  }
};

/**
 * Повний порядок розділів. Кожен id — вбудований розділ чи своя група цієї
 * людини. Своїм групам заодно переписується `sort_index` за їхнім місцем, щоб
 * усе, що читає порядок груп напряму, бачило те саме.
 */
export const saveSectionOrder = async (tx, userId, rawIds) => {
  const ids = parseOrderList(rawIds);
  const groupIds = ids.filter((id) => id.startsWith('group:')).map((id) => id.slice('group:'.length));
  const unknownBuiltin = ids.some((id) => !id.startsWith('group:') && !BUILTIN_SECTION_IDS.includes(id));
  if (unknownBuiltin || groupIds.some((id) => !id)) {
    throw new AccountGroupError(400, 'REORDER_INVALID', 'unknown section in the order');
  }
  if (groupIds.length) {
    await reorderRows(tx, {
      table: 'account_groups',
      idColumn: 'id',
      sortColumn: 'sort_index',
      userId,
      ids: groupIds,
    });
  }
  await tx.run(
    `INSERT INTO account_section_order (user_id, section_ids, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET section_ids = excluded.section_ids, updated_at = excluded.updated_at`,
    [userId, JSON.stringify(ids), new Date().toISOString()],
  );
};
