import { describe, expect, it } from 'vitest';
import { LOCAL_STORAGE_KEYS } from './DangerZoneSection';

describe('DangerZoneSection', () => {
  it('після видалення акаунта прибирає й кеш своїх груп рахунків', () => {
    expect(LOCAL_STORAGE_KEYS).toContain('denga_account_groups_v1');
  });
});

describe('DangerZoneSection — порядок розділів', () => {
  it('прибирає й кеш порядку розділів', () => {
    expect(LOCAL_STORAGE_KEYS).toContain('denga_account_section_order_v1');
  });
});
