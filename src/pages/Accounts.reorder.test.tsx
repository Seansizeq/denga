// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Accounts from './Accounts';

const account = (accountKey: string, name: string, section: string, sortIndex: number, groupId: string | null = null) => ({
  accountKey,
  name,
  section,
  sortIndex,
  groupId,
  primaryAmount: 100,
  primaryCurrency: 'UAH',
  iconTone: section,
  subText: '',
  badge: '',
  iconKey: null,
  closedAt: null,
});

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  refreshAccounts: vi.fn(async () => undefined),
  sectionOrder: [] as string[],
}));

vi.mock('../api/client', () => ({ apiFetch: mocks.apiFetch }));

vi.mock('../context/PortfolioContext', () => ({
  usePortfolio: () => ({
    accounts: [
      account('mono', 'Моно', 'bank', 10),
      account('privat', 'Приват', 'bank', 20),
      account('wallet', 'Гаманець', 'cash', 10),
      account('env-a', 'Конверт А', 'cash', 20, 'g1'),
      account('env-b', 'Конверт Б', 'cash', 30, 'g1'),
      { ...account('old', 'Старий', 'bank', 40), closedAt: '2026-01-01T00:00:00.000Z' },
    ],
    accountGroups: [
      { id: 'g1', name: 'Конверти', color: '#E86FB0', sortIndex: 10 },
      { id: 'g-empty', name: 'Порожня', color: '#2EC4B6', sortIndex: 20 },
    ],
    accountSectionOrder: mocks.sectionOrder,
    accountsLoaded: true,
    refreshAccounts: mocks.refreshAccounts,
    cryptoPrices: {},
  }),
}));

vi.mock('../context/TransactionContext', () => ({
  useTransactions: () => ({ transactions: [], refreshTransactions: vi.fn(async () => undefined) }),
}));

vi.mock('../hooks/useDenominationRates', () => ({
  useDenominationRates: () => ({ convert: (amount: number) => amount }),
}));

vi.mock('../i18n/LanguageContext', () => ({
  useTranslation: () => ({
    t: (section: string, key: string) => `${section}.${key}`,
    locale: 'uk-UA',
    displayCurrency: 'UAH',
    fxRates: null,
  }),
}));

const rowOf = (name: string) => screen.getByText(name).closest('[data-row]') as HTMLElement;

const renderAccounts = async () => {
  render(
    <MemoryRouter>
      <Accounts />
    </MemoryRouter>,
  );
  await userEvent.click(screen.getByRole('button', { name: /balance\.reorderStart/ }));
};

const sentBodies = () =>
  mocks.apiFetch.mock.calls.map(([url, init]) => [url, JSON.parse(String((init as RequestInit).body))]);

describe('Accounts: режим «Порядок»', () => {
  afterEach(() => {
    cleanup();
    mocks.apiFetch.mockReset();
    mocks.sectionOrder.length = 0;
  });

  it('поки крок зберігається, другий тап нічого не шле', async () => {
    mocks.apiFetch.mockReturnValue(new Promise(() => {}));
    await renderAccounts();
    const down = within(rowOf('Моно')).getByRole('button', { name: 'balance.reorderDown' });
    await userEvent.click(down);
    await userEvent.click(down);
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
    expect(sentBodies()).toEqual([['/api/accounts/reorder', { keys: ['privat', 'mono'] }]]);
    expect(down).toHaveProperty('disabled', true);
  });

  it('крок у групі шле лише рахунки цієї групи', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    await renderAccounts();
    await userEvent.click(within(rowOf('Конверт Б')).getByRole('button', { name: 'balance.reorderUp' }));
    expect(sentBodies()).toEqual([['/api/accounts/reorder', { keys: ['env-b', 'env-a'] }]]);
  });

  it('у звичайному режимі стрілок немає', () => {
    render(
      <MemoryRouter>
        <Accounts />
      </MemoryRouter>,
    );
    expect(screen.queryAllByRole('button', { name: /balance\.reorder(Up|Down)/ })).toHaveLength(0);
  });

  it('вбудований розділ рухається, і на сервер іде повний порядок', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    await renderAccounts();
    expect(screen.queryByRole('button', { name: 'balance.reorderUp balance.sectionBank' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'balance.reorderUp balance.sectionCash' }));
    expect(sentBodies()).toEqual([[
      '/api/account-sections/reorder',
      { ids: ['cash', 'bank', 'group:g1', 'group:g-empty', 'crypto', 'stocks', 'goal', 'debt-owed-to-me', 'debt-owed-by-me'] },
    ]]);
  });

  it('сусід — видимий розділ, порожні лишаються на місці', async () => {
    mocks.sectionOrder.push('bank', 'crypto', 'cash', 'group:g1');
    mocks.apiFetch.mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
    await renderAccounts();
    await userEvent.click(screen.getByRole('button', { name: 'balance.reorderUp balance.sectionCash' }));
    expect(sentBodies()).toEqual([[
      '/api/account-sections/reorder',
      { ids: ['cash', 'crypto', 'stocks', 'goal', 'debt-owed-to-me', 'debt-owed-by-me', 'bank', 'group:g1', 'group:g-empty'] },
    ]]);
  });

  it('збережений порядок видно на екрані, «Закриті» внизу без стрілок', async () => {
    mocks.sectionOrder.push('group:g1', 'cash', 'bank');
    await renderAccounts();
    const titles = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(titles).toEqual(['Конверти', 'balance.sectionCash', 'balance.sectionBank', 'balance.sectionClosed']);
    expect(screen.queryAllByRole('button', { name: /balance\.sectionClosed/ }).filter((b) => /reorder/.test(b.getAttribute('aria-label') ?? ''))).toHaveLength(0);
  });
});
