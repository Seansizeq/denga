// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import StatsCategoryChart from './StatsCategoryChart';

vi.mock('../../i18n/LanguageContext', () => ({
  useTranslation: () => ({
    t: (section: string, key: string) => `${section}.${key}`,
    locale: 'en-US',
    displayCurrency: 'USD',
    convertAmount: (amount: number) => amount,
  }),
}));

vi.mock('./categoryDisplay', () => ({
  resolveCategoryDisplay: (id: string) => ({ name: id === 'food' ? 'Food' : 'Taxi', color: '#123456' }),
}));

const byCategory = [
  { id: 'food', total: 300, count: 3 },
  { id: 'taxi', total: 100, count: 1 },
];

const renderChart = () =>
  render(
    <StatsCategoryChart byCategory={byCategory} transactionCount={4} budgets={[]} showBudgets={false} />,
  );

describe('StatsCategoryChart ring', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('leads with the biggest category and shows a tapped arc in the centre until tapped again', () => {
    const { container } = renderChart();
    const center = screen.getByTestId('donut-ring-center');

    expect(center.textContent).toContain('75%');
    expect(center.textContent).toContain('Food');

    const arcs = container.querySelectorAll('circle[stroke="#123456"]');
    expect(arcs).toHaveLength(2);

    fireEvent.click(arcs[1]);
    expect(center.textContent).toContain('Taxi');
    expect(center.textContent).toContain('$100');
    expect(center.textContent).toContain('25%');

    fireEvent.click(arcs[1]);
    expect(center.textContent).toContain('Food');
    expect(center.textContent).not.toContain('$100');
  });

  it('forgets the tapped arc once its category is hidden', () => {
    const { container } = renderChart();
    const center = screen.getByTestId('donut-ring-center');

    fireEvent.click(container.querySelectorAll('circle[stroke="#123456"]')[1]);
    fireEvent.click(screen.getByRole('button', { name: 'stats.hideCategory: Taxi' }));
    fireEvent.click(screen.getByRole('button', { name: 'stats.showCategory: Taxi' }));

    expect(center.textContent).toContain('Food');
    expect(center.textContent).not.toContain('$100');
  });
});
