// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AccountGroupSheet from './AccountGroupSheet';
import { AccountGroupSaveError } from '../../api/accountGroups';
import { ACCOUNT_GROUP_COLORS } from '../../constants/accountGroupColors';
import { showAppConfirm } from '../../utils/notify';

vi.mock('../../i18n/LanguageContext', () => ({
  useTranslation: () => ({
    // Підтвердження несе кількість рахунків через {count}, як і справжній текст.
    t: (section: string, key: string) =>
      key === 'customGroupDeleteConfirm' ? `${section}.${key} {count}` : `${section}.${key}`,
    locale: 'uk-UA',
    displayCurrency: 'UAH',
  }),
}));

vi.mock('../../utils/notify', () => ({
  showAppConfirm: vi.fn(async () => true),
}));

// jsdom не прокручує: FormSheet підтягує поле у видиму частину при фокусі.
Element.prototype.scrollIntoView = () => {};

const GROUP = { id: 'g1', name: 'Конверти', color: ACCOUNT_GROUP_COLORS[0], sortIndex: 10 };

const renderSheet = (props: Partial<React.ComponentProps<typeof AccountGroupSheet>> = {}) => {
  const onSave = props.onSave ?? vi.fn(async () => {});
  const onDelete = props.onDelete ?? vi.fn(async () => {});
  render(
    <AccountGroupSheet
      group={null}
      accountCount={0}
      onClose={() => {}}
      {...props}
      onSave={onSave}
      onDelete={onDelete}
    />,
  );
  return { onSave, onDelete };
};

const saveButton = () => screen.getByRole('button', { name: /addTx\.(create|save)/ });

describe('AccountGroupSheet', () => {
  afterEach(() => {
    cleanup();
    vi.mocked(showAppConfirm).mockClear();
  });

  it('не дає зберегти групу без назви', () => {
    renderSheet();
    expect(saveButton()).toHaveProperty('disabled', true);
  });

  it('віддає назву й обраний колір', async () => {
    const { onSave } = renderSheet();
    await userEvent.type(screen.getByLabelText('balance.customGroupName'), 'Конверти');
    await userEvent.click(screen.getByRole('button', { name: 'balance.customGroupColor 2' }));
    await userEvent.click(saveButton());
    expect(onSave).toHaveBeenCalledWith({ name: 'Конверти', color: ACCOUNT_GROUP_COLORS[1] });
  });

  it('пояснює, що назва вже зайнята', async () => {
    renderSheet({ onSave: vi.fn(async () => { throw new AccountGroupSaveError('ACCOUNT_GROUP_NAME_TAKEN'); }) });
    await userEvent.type(screen.getByLabelText('balance.customGroupName'), 'Конверти');
    await userEvent.click(saveButton());
    expect(await screen.findByText('balance.customGroupErrorNameTaken')).toBeTruthy();
  });

  it('у новій групі кнопки видалення немає', () => {
    renderSheet();
    expect(screen.queryByRole('button', { name: 'balance.customGroupDelete' })).toBeNull();
  });

  it('видаляє групу лише після підтвердження з кількістю рахунків', async () => {
    const { onDelete } = renderSheet({ group: GROUP, accountCount: 3 });
    vi.mocked(showAppConfirm).mockResolvedValueOnce(false);
    await userEvent.click(screen.getByRole('button', { name: 'balance.customGroupDelete' }));
    expect(onDelete).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'balance.customGroupDelete' }));
    expect(vi.mocked(showAppConfirm).mock.calls[1][0]).toContain('3');
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
