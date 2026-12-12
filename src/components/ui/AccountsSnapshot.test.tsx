// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AccountsSnapshot from './AccountsSnapshot';

vi.mock('../../i18n/LanguageContext', () => ({
  useTranslation: () => ({ t: (section: string, key: string) => `${section}.${key}` }),
}));

const row = (id: string, name: string) => ({ id, name, amount: '1 ₴', iconTone: 'bank' as const, section: 'bank' as const });

const sections = [
  { id: 'bank', title: 'Карти', total: '3 ₴', rows: [row('a', 'Альфа'), row('b', 'Бета'), row('c', 'Гама')], rowsReorderable: true },
  {
    id: 'group:g1',
    title: 'Конверти',
    total: '1 ₴',
    rows: [row('d', 'Дельта')],
    rowsReorderable: true,
    movable: { up: false, down: true },
  },
];

const renderSnapshot = (props: Partial<React.ComponentProps<typeof AccountsSnapshot>> = {}) => {
  const handlers = { onRowPress: vi.fn(), onMoveRow: vi.fn(), onMoveSection: vi.fn() };
  render(<AccountsSnapshot sections={sections} reordering {...handlers} {...props} />);
  return handlers;
};

const rowOf = (name: string) => screen.getByText(name).closest('[data-row]') as HTMLElement;

describe('AccountsSnapshot у режимі порядку', () => {
  afterEach(cleanup);

  it('першому немає «Вище», останньому — «Нижче»', () => {
    renderSnapshot();
    expect(within(rowOf('Альфа')).queryByRole('button', { name: 'balance.reorderUp' })).toBeNull();
    expect(within(rowOf('Альфа')).getByRole('button', { name: 'balance.reorderDown' })).toBeTruthy();
    expect(within(rowOf('Гама')).queryByRole('button', { name: 'balance.reorderDown' })).toBeNull();
  });

  it('стрілка рухає рядок у межах його розділу', async () => {
    const h = renderSnapshot();
    await userEvent.click(within(rowOf('Бета')).getByRole('button', { name: 'balance.reorderDown' }));
    expect(h.onMoveRow).toHaveBeenCalledWith('bank', 'b', 1);
  });

  it('тап по рядку нічого не відкриває', async () => {
    const h = renderSnapshot();
    await userEvent.click(screen.getByText('Бета'));
    expect(h.onRowPress).not.toHaveBeenCalled();
  });

  it('поки йде збереження, стрілки вимкнені', () => {
    renderSnapshot({ moveDisabled: true });
    expect(within(rowOf('Бета')).getByRole('button', { name: 'balance.reorderDown' })).toHaveProperty('disabled', true);
  });

  it('групу можна посунути стрілкою в заголовку', async () => {
    const h = renderSnapshot();
    expect(screen.queryByRole('button', { name: 'balance.reorderUp Конверти' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'balance.reorderDown Конверти' }));
    expect(h.onMoveSection).toHaveBeenCalledWith('group:g1', 1);
  });

  it('без режиму порядку стрілок немає, а тап відкриває рахунок', async () => {
    const h = renderSnapshot({ reordering: false });
    expect(screen.queryAllByRole('button', { name: /balance\.reorder/ })).toHaveLength(0);
    await userEvent.click(screen.getByText('Бета'));
    expect(h.onRowPress).toHaveBeenCalledWith('b');
  });
});
