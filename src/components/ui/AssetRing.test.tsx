// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AssetRing from './AssetRing';

vi.mock('../../i18n/LanguageContext', () => ({
  useTranslation: () => ({
    t: (section: string, key: string) => `${section}.${key}`,
    locale: 'en-US',
    displayCurrency: 'USD',
  }),
}));

describe('AssetRing category visibility', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('hides and restores a wallet segment and persists the choice', () => {
    render(
      <AssetRing
        segments={[
          { id: 'bank', label: 'Cards', amount: 100, color: '#ff0000' },
          { id: 'cash', label: 'Cash', amount: 50, color: '#0000ff' },
        ]}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'stats.hideCategory: Cards' }));

    expect(screen.getByRole('button', { name: 'stats.showCategory: Cards' })).toBeTruthy();
    expect(localStorage.getItem('denga.accounts.hiddenSections.v1')).toBe('["bank"]');

    fireEvent.click(screen.getByRole('button', { name: 'stats.showCategory: Cards' }));
    expect(screen.getByRole('button', { name: 'stats.hideCategory: Cards' })).toBeTruthy();
  });
});

describe('AssetRing segment selection', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  const segments = [
    { id: 'bank', label: 'Cards', amount: 150, color: '#ff0000' },
    { id: 'cash', label: 'Cash', amount: 50, color: '#0000ff' },
  ];

  it('shows the total until a segment is picked, then that segment, and back on a second tap', () => {
    render(<AssetRing segments={segments} />);
    const center = screen.getByTestId('asset-ring-center');

    expect(center.textContent).toContain('balance.accountsTotalAssets');
    expect(center.textContent).toContain('$200');

    const cards = screen.getByRole('button', { name: /^Cards/ });
    fireEvent.click(cards);

    expect(cards.getAttribute('aria-pressed')).toBe('true');
    expect(center.textContent).toContain('Cards');
    expect(center.textContent).toContain('$150');
    expect(center.textContent).toContain('75%');
    expect(center.textContent).not.toContain('balance.accountsTotalAssets');

    fireEvent.click(cards);
    expect(cards.getAttribute('aria-pressed')).toBe('false');
    expect(center.textContent).toContain('balance.accountsTotalAssets');
  });

  it('drops the pick when its segment is hidden and says how many are left out of the sum', () => {
    render(<AssetRing segments={segments} />);
    const center = screen.getByTestId('asset-ring-center');

    fireEvent.click(screen.getByRole('button', { name: /^Cards/ }));
    fireEvent.click(screen.getByRole('button', { name: 'stats.hideCategory: Cards' }));

    expect(center.textContent).toContain('balance.accountsTotalAssets');
    expect(center.textContent).toContain('$50');
    expect(screen.getByText('balance.accountsRingHidden')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'stats.showCategory: Cards' }));
    expect(screen.getByRole('button', { name: /^Cards/ }).getAttribute('aria-pressed')).toBe('false');
    expect(center.textContent).toContain('balance.accountsTotalAssets');
  });
});
