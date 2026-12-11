import { describe, expect, it } from 'vitest';
import { planAccountClosing, planAccountRemoval } from './account-closing.js';

describe('planAccountRemoval', () => {
  it('рахунок без жодної операції видаляється як і раніше', () => {
    expect(planAccountRemoval({ section: 'bank', operationCount: 0 })).toEqual({ ok: true });
  });

  it('рахунок з операціями не видаляється — інакше вони лишилися б сиротами', () => {
    const plan = planAccountRemoval({ section: 'bank', operationCount: 143 });
    expect(plan.ok).toBe(false);
    expect(plan.code).toBe('ACCOUNT_HAS_OPERATIONS');
    expect(plan.status).toBe(409);
    // Кількість їде до людини: «закрити» замість «видалити» має бути з причиною.
    expect(plan.operationCount).toBe(143);
  });

  it('рахунок цілі веде сама ціль', () => {
    expect(planAccountRemoval({ section: 'goal', operationCount: 0 })).toMatchObject({
      ok: false,
      code: 'GOAL_ACCOUNT_READONLY',
    });
  });

  it('сміття замість кількості не відкриває шлях до видалення наосліп', () => {
    expect(planAccountRemoval({ section: 'cash', operationCount: Number.NaN })).toEqual({ ok: true });
    expect(planAccountRemoval({ section: 'cash' })).toEqual({ ok: true });
  });
});

describe('planAccountClosing', () => {
  it('відкритий рахунок закривається', () => {
    expect(planAccountClosing({ section: 'bank', closedAt: null, closed: true })).toEqual({
      ok: true,
      changed: true,
    });
  });

  it('закритий — відкривається назад', () => {
    expect(planAccountClosing({ section: 'bank', closedAt: '2026-11-09T10:00:00.000Z', closed: false })).toEqual({
      ok: true,
      changed: true,
    });
  });

  it('повторне натискання не помилка, але й нічого не міняє', () => {
    expect(planAccountClosing({ section: 'cash', closedAt: '2026-11-09T10:00:00.000Z', closed: true })).toEqual({
      ok: true,
      changed: false,
    });
    expect(planAccountClosing({ section: 'cash', closedAt: null, closed: false })).toEqual({
      ok: true,
      changed: false,
    });
  });

  it('рахунок цілі не закривається окремо від цілі', () => {
    expect(planAccountClosing({ section: 'goal', closedAt: null, closed: true })).toMatchObject({
      ok: false,
      code: 'GOAL_ACCOUNT_READONLY',
    });
  });
});
