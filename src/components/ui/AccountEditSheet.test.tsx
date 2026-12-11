// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AccountEditSheet, { AccountSaveError, type EditableAccount } from './AccountEditSheet';

vi.mock('../../i18n/LanguageContext', () => ({
  useTranslation: () => ({
    t: (section: string, key: string) => `${section}.${key}`,
    locale: 'uk-UA',
    displayCurrency: 'UAH',
  }),
}));

Element.prototype.scrollIntoView = () => {};

const GROUP = { id: 'g1', name: 'Конверти', color: '#2EC4B6', sortIndex: 10 };

const account = (overrides: Partial<EditableAccount> = {}): EditableAccount => ({
  accountKey: 'food',
  section: 'bank',
  sortIndex: 10,
  name: 'Їжа',
  primaryAmount: 100,
  primaryCurrency: 'UAH',
  subText: '',
  iconTone: 'bank',
  badge: '',
  iconKey: '',
  debtDirection: null,
  closedAt: null,
  groupId: null,
  ...overrides,
});

const renderSheet = (initial: EditableAccount, onSave = vi.fn(async () => {})) => {
  render(<AccountEditSheet initial={initial} groups={[GROUP]} onClose={() => {}} onSave={onSave} />);
  return onSave;
};

const sectionSelect = () => screen.getByLabelText('accountEditor.fieldSection') as HTMLSelectElement;
const optionLabels = () => [...sectionSelect().options].map((o) => o.textContent);

describe('AccountEditSheet і свої групи', () => {
  afterEach(cleanup);

  it('банківському рахунку пропонує свою групу', () => {
    renderSheet(account());
    expect(optionLabels()).toContain('Конверти');
  });

  it('крипті своїх груп не пропонує', () => {
    renderSheet(account({ section: 'crypto', iconTone: 'crypto', primaryCurrency: 'BTC' }));
    expect(optionLabels()).not.toContain('Конверти');
  });

  it('вибір групи зберігає її й лишає рахунок банківським', async () => {
    const onSave = renderSheet(account());
    await userEvent.selectOptions(sectionSelect(), 'group:g1');
    await userEvent.click(screen.getByRole('button', { name: 'addTx.save' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: 'g1', section: 'bank' }),
      expect.anything(),
    );
  });

  it('вибір «Готівки» виймає рахунок із групи', async () => {
    const onSave = renderSheet(account({ groupId: 'g1' }));
    expect(sectionSelect().value).toBe('group:g1');
    await userEvent.selectOptions(sectionSelect(), 'cash');
    await userEvent.click(screen.getByRole('button', { name: 'addTx.save' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: null, section: 'cash' }),
      expect.anything(),
    );
  });

  it('підписує рахунок назвою його групи', () => {
    renderSheet(account({ groupId: 'g1' }));
    expect(screen.getAllByText('Конверти').length).toBeGreaterThan(0);
  });

  it('не виймає рахунок із групи, якої форма ще не знає', async () => {
    const onSave = renderSheet(account({ groupId: 'not-loaded-yet' }));
    expect(sectionSelect().value).toBe('bank');
    await userEvent.click(screen.getByRole('button', { name: 'addTx.save' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ groupId: 'not-loaded-yet', section: 'bank' }),
      expect.anything(),
    );
  });

  it('коли групу видалили деінде, каже про це й наступне збереження її вже не шле', async () => {
    const onSave = vi
      .fn()
      .mockRejectedValueOnce(new AccountSaveError('ACCOUNT_GROUP_NOT_FOUND'))
      .mockResolvedValueOnce(undefined);
    renderSheet(account(), onSave);
    await userEvent.selectOptions(sectionSelect(), 'group:g1');
    await userEvent.click(screen.getByRole('button', { name: 'addTx.save' }));
    expect(await screen.findByText('balance.customGroupErrorGone')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'addTx.save' }));
    expect(onSave).toHaveBeenLastCalledWith(expect.objectContaining({ groupId: null }), expect.anything());
  });

  it('пояснює, що в групу лягають лише картки й готівка', async () => {
    const onSave = vi.fn().mockRejectedValueOnce(new AccountSaveError('ACCOUNT_GROUP_SECTION'));
    renderSheet(account(), onSave);
    await userEvent.click(screen.getByRole('button', { name: 'addTx.save' }));
    expect(await screen.findByText('balance.customGroupErrorSection')).toBeTruthy();
  });
});
