// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CategoryPickerSheet from './CategoryPickerSheet';

const CATEGORIES = [
  { id: 'food', name: 'Продукти', icon: 'Utensils', color: '#FF9F0A', isCustom: false },
  { id: 'transport', name: 'Транспорт', icon: 'Car', color: '#0A84FF', isCustom: false },
  { id: 'custom:coffee', name: 'Кава', icon: 'Coffee', color: '#C69C6D', isCustom: true },
];

const renderSheet = (onSelect = vi.fn()) =>
  render(
    <CategoryPickerSheet
      open
      title="Категорія"
      categories={CATEGORIES}
      selectedId="food"
      onSelect={onSelect}
      onClose={() => {}}
      searchPlaceholder="Пошук категорії"
      emptyText="Такої категорії немає"
    />,
  );

describe('CategoryPickerSheet', () => {
  afterEach(cleanup);

  it('keeps focus in the search field while typing', async () => {
    renderSheet();
    const search = screen.getByRole('searchbox', { name: 'Пошук категорії' });
    await userEvent.click(search);
    await userEvent.type(search, 'тра');
    expect(search).toHaveProperty('value', 'тра');
    expect(document.activeElement).toBe(search);
  });

  it('filters by name and says so when nothing matches', async () => {
    renderSheet();
    const search = screen.getByRole('searchbox', { name: 'Пошук категорії' });
    await userEvent.type(search, 'ка');
    expect(screen.queryByText('Кава')).not.toBeNull();
    expect(screen.queryByText('Транспорт')).toBeNull();

    await userEvent.type(search, 'ххх');
    expect(screen.queryByText('Такої категорії немає')).not.toBeNull();
  });

  it('hands back the picked category', async () => {
    const onSelect = vi.fn();
    renderSheet(onSelect);
    await userEvent.click(screen.getByText('Транспорт'));
    expect(onSelect).toHaveBeenCalledWith('transport');
  });
});
