/**
 * Кольори своїх груп рахунків. Жоден не збігається з кольорами вбудованих
 * розділів гаманця (`SECTION_COLORS` в `Accounts.tsx`), щоб частки на кільці
 * не плуталися.
 *
 * Сервер тримає ту саму палітру (`server/account-groups.js`) і приймає лише
 * її; тест звіряє обидві копії.
 */
export const ACCOUNT_GROUP_COLORS = ['#2EC4B6', '#E86FB0', '#B5D334', '#C08457', '#5C6BC0', '#D4A5FF'] as const;

export type AccountGroupColor = typeof ACCOUNT_GROUP_COLORS[number];
