import { apiFetch } from './client';
import { parseAccountGroups, type AccountGroup } from '../utils/accountGroups';

export type AccountGroupInput = { name: string; color: string };

/** Відмова сервера; `code` — те, що шторка групи перекладає людині. */
export class AccountGroupSaveError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code || 'ACCOUNT_GROUP_SAVE_FAILED');
    this.name = 'AccountGroupSaveError';
    this.code = code;
  }
}

const send = async (url: string, method: string, body?: AccountGroupInput): Promise<unknown> => {
  const res = await apiFetch(url, {
    method,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const payload = (await res.json().catch(() => null)) as { code?: unknown } | null;
  if (!res.ok) throw new AccountGroupSaveError(typeof payload?.code === 'string' ? payload.code : '');
  return payload;
};

const one = (payload: unknown): AccountGroup => {
  const [group] = parseAccountGroups([payload]);
  if (!group) throw new AccountGroupSaveError('');
  return group;
};

export const createAccountGroup = async (input: AccountGroupInput): Promise<AccountGroup> =>
  one(await send('/api/account-groups', 'POST', input));

export const updateAccountGroup = async (id: string, input: AccountGroupInput): Promise<AccountGroup> =>
  one(await send(`/api/account-groups/${encodeURIComponent(id)}`, 'PUT', input));

export const deleteAccountGroup = async (id: string): Promise<{ releasedAccounts: number }> => {
  const payload = (await send(`/api/account-groups/${encodeURIComponent(id)}`, 'DELETE')) as {
    releasedAccounts?: unknown;
  } | null;
  return { releasedAccounts: Number(payload?.releasedAccounts) || 0 };
};
