import { describe, expect, it } from 'vitest';
import { isAccountClosed, openAccountsOnly } from './accountClosing';

describe('isAccountClosed', () => {
  it('бачить закритий рахунок за датою закриття', () => {
    expect(isAccountClosed({ closedAt: '2026-11-09T10:00:00.000Z' })).toBe(true);
  });

  it('відкритий — це будь-яка відсутність дати, хоч як її передали', () => {
    expect(isAccountClosed({ closedAt: null })).toBe(false);
    expect(isAccountClosed({ closedAt: '' })).toBe(false);
    expect(isAccountClosed({ closedAt: '   ' })).toBe(false);
    expect(isAccountClosed({})).toBe(false);
    expect(isAccountClosed(null)).toBe(false);
  });
});

describe('openAccountsOnly', () => {
  it('лишає тільки ті рахунки, що ще приймають операції', () => {
    const rows = [
      { accountKey: 'card' },
      { accountKey: 'old', closedAt: '2026-11-09T10:00:00.000Z' },
      { accountKey: 'cash', closedAt: null },
    ];
    expect(openAccountsOnly(rows).map((r) => r.accountKey)).toEqual(['card', 'cash']);
  });
});
