/**
 * Що робити з рахунком, яким більше не користуються.
 *
 * Досі вибір був один — «Видалити». Рядок рахунку зникав, а його операції
 * лишалися в історії з ключем, за яким уже нічого не було: місячні витрати
 * рахували покупки, яких не зробив жоден рахунок; капітал падав на залишок без
 * жодного сліду; а видалення такої операції потім не рухало вже нічого —
 * `UPDATE` не знаходив рядка й мовчав.
 *
 * Тому рахунок тепер **закривається**: він лишається в базі з усіма своїми
 * операціями, але зникає з гаманця, з капіталу й з усіх списків, де рахунок
 * вибирають. Видалити можна лише той, по якому ще нічого не записано —
 * тобто справді помилково створений.
 */

/** Секція, рахунки якої веде не людина, а сама ціль. */
const GOAL_SECTION = 'goal';

/**
 * Чи можна видалити рахунок остаточно.
 *
 * @param {{ section?: string, operationCount?: number }} input
 * @returns {{ ok: true } | { ok: false, status: number, code: string, error: string, operationCount?: number }}
 */
export const planAccountRemoval = ({ section, operationCount = 0 } = {}) => {
  if (section === GOAL_SECTION) {
    return {
      ok: false,
      status: 409,
      code: 'GOAL_ACCOUNT_READONLY',
      error: 'a goal account is removed together with its goal',
    };
  }
  const count = Number(operationCount);
  const operations = Number.isFinite(count) && count > 0 ? Math.trunc(count) : 0;
  if (operations > 0) {
    return {
      ok: false,
      status: 409,
      code: 'ACCOUNT_HAS_OPERATIONS',
      error: 'an account with recorded operations is closed, not deleted',
      operationCount: operations,
    };
  }
  return { ok: true };
};

/**
 * Чи можна закрити (або відкрити знову) рахунок.
 *
 * Повторний виклик у той самий бік — не помилка: кнопку могли натиснути двічі,
 * і друге натискання має лишити все як є, а не впасти.
 *
 * @param {{ section?: string, closedAt?: string | null, closed: boolean }} input
 * @returns {{ ok: true, changed: boolean } | { ok: false, status: number, code: string, error: string }}
 */
export const planAccountClosing = ({ section, closedAt, closed } = {}) => {
  if (section === GOAL_SECTION) {
    return {
      ok: false,
      status: 409,
      code: 'GOAL_ACCOUNT_READONLY',
      error: 'a goal account is closed together with its goal',
    };
  }
  const isClosed = Boolean(closedAt);
  return { ok: true, changed: isClosed !== Boolean(closed) };
};
