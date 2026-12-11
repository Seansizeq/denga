// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import SectionPickerSheet from './SectionPickerSheet';

vi.mock('../../i18n/LanguageContext', () => ({
  useTranslation: () => ({ t: (section: string, key: string) => `${section}.${key}` }),
}));

const GROUP = { id: 'g1', name: 'Конверти', color: '#2EC4B6', sortIndex: 10 };

const renderPicker = () => {
  const handlers = {
    onSelect: vi.fn(),
    onSelectGroup: vi.fn(),
    onCreateGroup: vi.fn(),
    onEditGroup: vi.fn(),
    onClose: vi.fn(),
  };
  render(<SectionPickerSheet open groups={[GROUP]} {...handlers} />);
  return handlers;
};

describe('SectionPickerSheet зі своїми групами', () => {
  afterEach(cleanup);

  it('плитка групи відкриває новий рахунок у ній', async () => {
    const h = renderPicker();
    await userEvent.click(screen.getByRole('button', { name: 'Конверти' }));
    expect(h.onSelectGroup).toHaveBeenCalledWith('g1');
    expect(h.onSelect).not.toHaveBeenCalled();
  });

  it('олівець на плитці править групу, а не створює рахунок', async () => {
    const h = renderPicker();
    await userEvent.click(screen.getByRole('button', { name: 'balance.customGroupEdit Конверти' }));
    expect(h.onEditGroup).toHaveBeenCalledWith(GROUP);
    expect(h.onSelectGroup).not.toHaveBeenCalled();
  });

  it('«Своя група» відкриває створення групи', async () => {
    const h = renderPicker();
    await userEvent.click(screen.getByRole('button', { name: 'balance.customGroupAdd' }));
    expect(h.onCreateGroup).toHaveBeenCalled();
  });
});
