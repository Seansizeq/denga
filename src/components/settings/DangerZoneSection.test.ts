import { describe, expect, it } from 'vitest';
import { LOCAL_STORAGE_KEYS } from './DangerZoneSection';

describe('DangerZoneSection', () => {
  it('після видалення акаунта прибирає й кеш своїх груп рахунків', () => {
    expect(LOCAL_STORAGE_KEYS).toContain('denga_account_groups_v1');
  });
});
