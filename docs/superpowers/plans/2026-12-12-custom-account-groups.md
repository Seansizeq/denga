# Свої групи рахунків — план реалізації

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Людина створює свої групи рахунків (назва + колір), кладе в них банківські й готівкові рахунки і бачить їх окремими розділами в гаманці та у виборі рахунку.

**Architecture:** Нова таблиця `account_groups` і колонка `account_portfolio.group_id`. Тип рахунку (`section`) лишається `bank`/`cash`, тож уся логіка «звичайних грошей» не змінюється. Група — лише те, під яким заголовком рахунок показується. Групи їдуть у знімку `/api/sync` поруч із рахунками.

**Tech Stack:** Express 5 + SQLite (`sqlite`/`sqlite3`), React 19 + TypeScript, CSS Modules, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-12-custom-account-groups-design.md`

## Global Constraints

- У групу потрапляє лише рахунок із `section` `bank` або `cash`. Інакше — 400 з `code: 'ACCOUNT_GROUP_SECTION'`.
- Новий рахунок, створений у групі, — `section = 'bank'`. Перенесений рахунок свій `section` зберігає.
- Назва групи: обрізана, внутрішні пробіли згорнуті, 1–40 символів, унікальна в межах користувача без урахування регістру (`ACCOUNT_GROUP_NAME_TAKEN`, 409).
- Не більше 20 груп на людину (`ACCOUNT_GROUP_LIMIT`, 409).
- Колір — лише з палітри `ACCOUNT_GROUP_COLORS` (див. Task 2), інакше 400 `ACCOUNT_GROUP_COLOR`.
- Видалення групи ставить `group_id = NULL` її рахункам у тій самій транзакції. Ні рахунки, ні операції, ні баланси не змінюються.
- Виконані міграції не редагуються. Нова — `008-account-groups`.
- Кожен запис іде через `withTransaction(db, …)`.
- Тексти — у `uk`, `ru`, `en` одночасно (тип `Dict` у `src/i18n/dictionary.ts` не дасть пропустити).
- Коміти — українською, у стилі `feat: …`, з рядком `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Рахунок із `group_id` чужої або видаленої групи** (застарілий кеш, гонка видалення). Він має показуватися у своєму Банку/Готівці, а не зникати. Тест: Task 6, `resolveAccountGroup` з невідомим id → `null`.
2. **Рахунок у групі змінили на крипту чи борг через форму.** Сервер скидає `group_id`, а не тримає крипту в «грошовій» групі. Тест: Task 3, `PUT` з `section: 'crypto'` без `groupId` → `groupId === null`.
3. **Старий клієнт робить `PUT /api/accounts/:key` без поля `groupId`.** Група має лишитися, а не злетіти. Тест: Task 3.
4. **Зміна лише групи (перейменування) після деплою.** `/api/sync` має віддати 200, а не 304. Тест: Task 3 (ETag до і після `PUT /api/account-groups/:id` різний).
5. **Дубль назви з іншим регістром чи зайвими пробілами** («Конверти» і « конверти »). Тест: Task 2.

---

### Task 1: Міграція `008-account-groups`

**Files:**
- Modify: `server/migrations-list.js` (новий експорт `accountGroups`, додати в кінець `MIGRATIONS`)
- Modify: `server/user-tables.js` (`'account_groups'` перед `'user_data_version'`)
- Test: `server/migrations-list.test.js`

**Interfaces:**
- Produces: таблиця `account_groups (id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL, normalized_name TEXT NOT NULL, color TEXT NOT NULL, sort_index INTEGER NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (user_id, id))`, унікальний індекс `idx_account_groups_user_name ON account_groups(user_id, normalized_name)`, колонка `account_portfolio.group_id TEXT` (nullable), тригери `trg_accv_group_insert|update|delete` на `account_groups`, що піднімають `accounts_v` (той самий шаблон `bump`, що в `003`).

- [ ] **Step 1: Write the failing test** у `migrations-list.test.js`, блок `describe('008 — свої групи рахунків')`:
  - `it('створює таблицю груп і колонку group_id')`: `PRAGMA table_info(account_groups)` містить `id, user_id, name, normalized_name, color, sort_index, created_at, updated_at`; `PRAGMA table_info(account_portfolio)` містить `group_id`.
  - `it('зміна групи піднімає accounts_v')`: insert рядка в `account_groups` для `u1` → `SELECT accounts_v FROM user_data_version WHERE user_id = 'u1'` більше, ніж до insert; те саме для update.
  - `it('не дає одній людині дві групи з однаковою normalized_name')`: другий insert з тим самим `(user_id, normalized_name)` кидає `UNIQUE constraint failed`; для іншого `user_id` — проходить.
- [ ] **Step 2: Run** `npx vitest run server/migrations-list.test.js` → нові тести FAIL (`no such table: account_groups`).
- [ ] **Step 3: Implement** `export const accountGroups = { id: '008-account-groups', run: async (tx) => … }`. Колонку додавати через `ALTER TABLE … ADD COLUMN group_id TEXT`, перевіривши `PRAGMA table_info` (міграція не має падати, якщо колонка вже є).
- [ ] **Step 4: Run** `npx vitest run server/migrations-list.test.js server/user-tables.test.js server/db-schema.test.js` → PASS.
- [ ] **Step 5: Commit** `feat: таблиця своїх груп рахунків`.

### Task 2: Модуль груп на сервері

**Files:**
- Create: `server/account-groups.js`
- Create: `src/constants/accountGroupColors.ts`
- Test: `server/account-groups.test.js` (на `initDb()` у тимчасовій теці, як `migrations-list.test.js`)

**Interfaces:**
- Consumes: схема з Task 1.
- Produces:
  - `src/constants/accountGroupColors.ts`: `export const ACCOUNT_GROUP_COLORS = ['#2EC4B6', '#E86FB0', '#B5D334', '#C08457', '#5C6BC0', '#D4A5FF'] as const;`
  - `server/account-groups.js`:
    - `export const ACCOUNT_GROUP_COLORS` — та сама палітра (сервер не імпортує з `src/`; тест звіряє дві копії).
    - `export const ACCOUNT_GROUP_LIMIT = 20; export const ACCOUNT_GROUP_NAME_MAX = 40;`
    - `export const MONEY_SECTIONS = ['bank', 'cash'];`
    - `export class AccountGroupError extends Error { constructor(status: number, code: string, error: string) }` з полями `status`, `code`.
    - `export const listAccountGroups = (db, userId) => Promise<Array<{ id, name, color, sortIndex }>>` — порядок `sort_index ASC, created_at ASC`.
    - `export const createAccountGroup = (tx, userId, { name, color }) => Promise<{ id, name, color, sortIndex }>` — `id = randomUUID()`, `sortIndex = max + 10`.
    - `export const updateAccountGroup = (tx, userId, id, { name, color }) => Promise<group>` — 404 `ACCOUNT_GROUP_NOT_FOUND` для чужої/відсутньої.
    - `export const deleteAccountGroup = (tx, userId, id) => Promise<{ releasedAccounts: number }>` — спершу `UPDATE account_portfolio SET group_id = NULL, updatedAt = ? WHERE user_id = ? AND group_id = ?`, потім `DELETE`.
    - `export const resolveGroupIdForAccount = (tx, userId, { groupId, section, currentGroupId }) => Promise<string | null>` — правило для `POST`/`PUT /api/accounts`: `groupId === undefined` → `MONEY_SECTIONS.includes(section) ? currentGroupId ?? null : null`; `null`/`''` → `null`; рядок → перевірити, що група цього користувача існує (інакше 400 `ACCOUNT_GROUP_NOT_FOUND`) і що `section` ∈ `MONEY_SECTIONS` (інакше 400 `ACCOUNT_GROUP_SECTION`).

- [ ] **Step 1: Write the failing tests:**
  - `створює групу й повертає її в списку` — `createAccountGroup(db,'u1',{name:'  Конверти  ', color:'#2EC4B6'})` → `name === 'Конверти'`; `listAccountGroups(db,'u1')` має її, `listAccountGroups(db,'u2')` порожній.
  - `відмовляє в дублі назви без урахування регістру` — друга `{name:' конверти '}` → `AccountGroupError` з `status 409`, `code 'ACCOUNT_GROUP_NAME_TAKEN'`.
  - `відмовляє в порожній і задовгій назві` — `''` і `'я'.repeat(41)` → `400 ACCOUNT_GROUP_NAME`; `'я'.repeat(40)` проходить.
  - `відмовляє в кольорі не з палітри` — `'#000000'` → `400 ACCOUNT_GROUP_COLOR`.
  - `не дає завести 21-шу групу` → `409 ACCOUNT_GROUP_LIMIT`.
  - `видалення повертає рахунки без зміни балансу` — рахунок `bank` з `primary_amount 500` і `group_id` групи; після `deleteAccountGroup` → `releasedAccounts === 1`, `group_id IS NULL`, `primary_amount === 500`, групи в списку немає.
  - `не чіпає чужу групу` — `updateAccountGroup`/`deleteAccountGroup` від `u2` → `404 ACCOUNT_GROUP_NOT_FOUND`.
  - `resolveGroupIdForAccount` — чотири випадки з інтерфейсу вище, включно з `section 'crypto'` + `groupId` → `400 ACCOUNT_GROUP_SECTION` і `section 'crypto'` + `undefined` + `currentGroupId` → `null`.
  - `палітра однакова на сервері й клієнті` — `import { ACCOUNT_GROUP_COLORS as client } from '../src/constants/accountGroupColors'`, `expect([...client]).toEqual(ACCOUNT_GROUP_COLORS)`.
- [ ] **Step 2: Run** `npx vitest run server/account-groups.test.js` → FAIL (модуля немає).
- [ ] **Step 3: Implement** модуль і константу.
- [ ] **Step 4: Run** `npx vitest run server/account-groups.test.js` → PASS.
- [ ] **Step 5: Commit** `feat: створення, зміна й видалення своїх груп на сервері`.

### Task 3: Маршрути, рахунки й знімок

**Files:**
- Modify: `server/index.js` — нові маршрути поруч із `/api/accounts` (~7330); `ACCOUNTS_SELECT` (+`group_id AS groupId`); `/api/sync` (+`accountGroups`); `POST /api/accounts` (~7485) і `PUT /api/accounts/:key` (~7632) — `group_id` через `resolveGroupIdForAccount`, обидва `SELECT` повернення рядка — з `groupId`.
- Modify: `server/sync.js` — `SYNC_SHAPE_VERSION = 2`.
- Test: `server/account-groups-api.test.js` (новий, спавнить `server/api.js` за зразком `account-lifecycle.test.js`, `PORT = 3236`, `USER = 'acctgroups'`)

**Interfaces:**
- Consumes: Task 2.
- Produces (HTTP):
  - `GET /api/account-groups` → `200 [{ id, name, color, sortIndex }]`
  - `POST /api/account-groups` `{ name, color }` → `201 group`
  - `PUT /api/account-groups/:id` `{ name, color }` → `200 group`
  - `DELETE /api/account-groups/:id` → `200 { releasedAccounts }`
  - Помилки `AccountGroupError` → `res.status(e.status).json({ error, code })`.
  - Рядок рахунку всюди має `groupId: string | null`.
  - `/api/sync` → `{ …, accounts, accountGroups }`.
  - `POST /api/accounts`: новий рахунок з `groupId` і без явного `section` не буває: клієнт сам шле `section: 'bank'` (Task 6).

- [ ] **Step 1: Write the failing tests:**
  - `створює групу й рахунок у ній` — `POST /api/account-groups` → 201; `POST /api/accounts` з `section:'bank', groupId` → 201, `body.groupId === group.id`; `GET /api/accounts` повертає той самий `groupId`.
  - `витрата з рахунку групи списує баланс` — `POST /api/transactions` (`type:'expense', amount:100, currency:'UAH', categoryId:'food', date:'2026-12-12', accountKey`) → 201, баланс 900 з 1000.
  - `PUT без groupId групу зберігає` — `PUT /api/accounts/:key` з тими ж полями без `groupId` → `groupId` той самий.
  - `PUT із section crypto групу скидає` — рахунок без операцій, `PUT` з `section:'crypto', iconTone:'crypto', primaryCurrency:'BTC'` → `groupId === null`.
  - `groupId на борг — 400` — `POST /api/accounts` з `section:'debt', groupId` → 400, `code 'ACCOUNT_GROUP_SECTION'`.
  - `видалення групи лишає рахунок і баланс` — `DELETE /api/account-groups/:id` → `releasedAccounts 1`; рахунок є, `groupId null`, баланс 900.
  - `знімок віддає групи і помічає їхню зміну` — `GET /api/sync` → `accountGroups` містить групу, запам'ятати `ETag`; `PUT /api/account-groups/:id` з новою назвою; `GET /api/sync` з `If-None-Match: <старий>` → 200 і нова назва.
- [ ] **Step 2: Run** `npx vitest run server/account-groups-api.test.js` → FAIL (404 на маршрутах).
- [ ] **Step 3: Implement** маршрути й інтеграцію. `currentGroupId` для `PUT` читати з наявного рядка всередині тієї ж `withTransaction`.
- [ ] **Step 4: Run** `npx vitest run server` → PASS (крім відомого флакаючого `ScanReceipt`, він клієнтський і тут не запускається).
- [ ] **Step 5: Commit** `feat: API своїх груп і група в рахунку`.

### Task 4: Групи в даних клієнта

**Files:**
- Create: `src/utils/accountGroups.ts`
- Create: `src/api/accountGroups.ts`
- Modify: `src/context/SyncContext.tsx` (поле `accountGroups` у `SyncPayload` і в значенні контексту, `usePersistedState` з ключем `'denga_account_groups_v1'`)
- Modify: `src/context/PortfolioContext.tsx` (прокинути `accountGroups`)
- Test: `src/utils/accountGroups.test.ts`

**Interfaces:**
- Produces:
  - `export type AccountGroup = { id: string; name: string; color: string; sortIndex: number };`
  - `export const parseAccountGroups = (raw: unknown): AccountGroup[]` — відкидає рядки без `id`/`name`, сортує за `sortIndex`.
  - `export const isMoneySection = (section: string): boolean` — `bank` | `cash`.
  - `export const resolveAccountGroup = (row: { section: string; groupId?: string | null }, groups: ReadonlyMap<string, AccountGroup>): AccountGroup | null` — `null`, якщо секція не грошова або групи немає в мапі.
  - `src/api/accountGroups.ts`: `createAccountGroup(input: { name: string; color: string }): Promise<AccountGroup>`, `updateAccountGroup(id: string, input): Promise<AccountGroup>`, `deleteAccountGroup(id: string): Promise<{ releasedAccounts: number }>`. Непрохідна відповідь → `throw new AccountSaveError(body.code ?? '')` (той самий клас з `AccountEditSheet`).
  - `usePortfolio()` → додатково `accountGroups: AccountGroup[]`.

- [ ] **Step 1: Write the failing tests** у `accountGroups.test.ts`: `parseAccountGroups` відкидає `{ id: '' }` і `null`, сортує `[{sortIndex:20},{sortIndex:10}]`; `resolveAccountGroup` → група для `bank` і `cash`, `null` для `crypto` з тим самим `groupId`, `null` для невідомого id, `null` для `groupId: null`.
- [ ] **Step 2: Run** `npx vitest run src/utils/accountGroups.test.ts` → FAIL.
- [ ] **Step 3: Implement** утиліту, API-клієнт і контексти.
- [ ] **Step 4: Run** `npx vitest run src/utils/accountGroups.test.ts src/context` і `npx tsc -b` → PASS.
- [ ] **Step 5: Commit** `feat: групи рахунків у знімку на клієнті`.

### Task 5: Створення й правка групи

**Files:**
- Create: `src/components/ui/AccountGroupSheet.tsx` + `AccountGroupSheet.module.css`
- Modify: `src/components/ui/SectionPickerSheet.tsx` (+ `.module.css`)
- Modify: `src/i18n/dictionary.ts`, `src/i18n/locales/{uk,ru,en}.ts` (розділ `balance`)
- Test: `src/components/ui/AccountGroupSheet.test.tsx`

**Interfaces:**
- Consumes: Task 4 (`AccountGroup`, API-функції), `ACCOUNT_GROUP_COLORS`.
- Produces:
  - `AccountGroupSheet` props: `{ group: AccountGroup | null; accountCount: number; onClose(): void; onSave(input: { name: string; color: string }): Promise<void>; onDelete?(): Promise<void> }`. `group === null` — створення (кнопки «Видалити» немає).
  - `SectionPickerSheet` props додатково: `groups: AccountGroup[]; onSelectGroup(groupId: string): void; onCreateGroup(): void; onEditGroup(group: AccountGroup): void`.
  - Ключі `balance`: `customGroupAdd`, `customGroupNew`, `customGroupEdit`, `customGroupName`, `customGroupColor`, `customGroupDelete`, `customGroupDeleteConfirm` (з `{count}`), `customGroupErrorNameTaken`, `customGroupErrorLimit`, `customGroupErrorName`.
  - uk-тексти: «Своя група», «Нова група», «Група», «Назва групи», «Колір», «Видалити групу», «Рахунків у групі: {count}. Вони повернуться в Банк або Готівку, нічого не видалиться.», «Група з такою назвою вже є», «Можна мати до 20 груп», «Назва має бути від 1 до 40 символів».

- [ ] **Step 1: Write the failing tests** (`@testing-library/react`, як у сусідніх `*.test.tsx`): «Зберегти» вимкнене з порожньою назвою; ввід «Конверти» + клік по другому кольору → `onSave` з `{ name: 'Конверти', color: ACCOUNT_GROUP_COLORS[1] }`; відмова з `code 'ACCOUNT_GROUP_NAME_TAKEN'` показує текст `customGroupErrorNameTaken`; для `group !== null` кнопка видалення спершу показує підтвердження з кількістю рахунків, і лише друге натискання викликає `onDelete`.
- [ ] **Step 2: Run** `npx vitest run src/components/ui/AccountGroupSheet.test.tsx` → FAIL.
- [ ] **Step 3: Implement** шторку (на `BottomSheet`) і плитки в пікері: свої групи після п'яти вбудованих (кольорова плитка з назвою, ✎-кнопка в куті з `aria-label={t('balance','customGroupEdit')}`, `stopPropagation`), далі «+ Своя група».
- [ ] **Step 4: Run** той самий тест і `npx tsc -b` → PASS.
- [ ] **Step 5: Commit** `feat: шторка своєї групи і плитки в пікері типу`.

### Task 6: Гаманець і форма рахунку

**Files:**
- Modify: `src/pages/Accounts.tsx`
- Modify: `src/components/ui/AccountEditSheet.tsx`
- Test: `src/utils/accountGroups.test.ts` (+ `buildGroupSections`), `src/components/ui/AccountEditSheet.test.tsx` (новий або наявний)

**Interfaces:**
- Consumes: Task 4, Task 5.
- Produces:
  - `EditableAccount.groupId: string | null`; `AccountEditSheet` prop `groups: AccountGroup[]`; у тілі запиту з `handleSaveAccount` — `groupId: next.groupId`.
  - У `src/utils/accountGroups.ts`: `export const splitByGroup = <T extends { section: string; groupId?: string | null }>(rows: readonly T[], groups: readonly AccountGroup[]) => { ungrouped: T[]; byGroup: Array<{ group: AccountGroup; rows: T[] }> }` — `byGroup` у порядку груп, без порожніх.

- [ ] **Step 1: Write the failing tests:**
  - `splitByGroup`: рахунок `bank` з групою A йде в A, а не в `ungrouped`; `crypto` з `groupId` A лишається в `ungrouped`; рахунок із невідомим `groupId` — в `ungrouped`; порожня група B у `byGroup` відсутня.
  - `AccountEditSheet`: для `section 'bank'` у списку «Розділ» є опція з назвою групи; для `section 'crypto'` її немає; вибір групи → `onSave` отримує `groupId` групи й `section 'bank'`; вибір «Готівка» після групи → `groupId null, section 'cash'`.
- [ ] **Step 2: Run** обидва тести → FAIL.
- [ ] **Step 3: Implement:**
  - Форма: значення селекта — `group:<id>` або `section`; підпис над балансом — назва групи, якщо вона є.
  - `Accounts.tsx`: `parsePortfolioRow` читає `groupId`; `rowsFor('bank'|'cash')` бере лише `ungrouped`; після розділу `cash` — розділ на кожну групу з `id: \`group:${group.id}\``, `title: group.name`, підсумком через ту саму `sumSectionFiat`-логіку; колір частки на кільці — `group.color`; `createEmptyAccount(section, existing, groupId = null)`; пікер типу отримує `groups`, `onSelectGroup` → `createEmptyAccount('bank', portfolio, id)`, `onCreateGroup`/`onEditGroup` → `AccountGroupSheet`; після створення групи одразу відкривається форма нового рахунку в ній; після будь-якої зміни групи — `refreshAccounts()`.
- [ ] **Step 4: Run** `npx vitest run src` і `npx tsc -b` → PASS (флакаючий `ScanReceipt.test.tsx` — перезапустити окремо, регресію в ньому не шукати).
- [ ] **Step 5: Commit** `feat: свої групи в гаманці й у формі рахунку`.

### Task 7: Групи у виборі рахунку операції

**Files:**
- Modify: `src/utils/accountPicker.ts`
- Modify: `src/pages/AddTransaction.tsx` (`accountMetaByKey` +`groupId`; обидва `sortAccountPickerItems`; обидва місця з `group: accountGroupLabels[…]`)
- Test: `src/utils/accountPicker.test.ts`

**Interfaces:**
- Produces:
  - `AccountPickerItem.customGroup?: { name: string; sortIndex: number } | null`.
  - Порядок груп: банк → готівка → свої групи (за `sortIndex`, далі назвою) → крипта/акції → борги.
  - `export const accountPickerGroupLabel = (item: AccountPickerItem, labels: Record<AccountPickerGroup, string>): string` — `item.customGroup?.name ?? labels[getAccountPickerGroup(item.section)]`.

- [ ] **Step 1: Write the failing test** `places custom groups between cash and crypto`: елементи `bank`, `cash`, `bank` з `customGroup {name:'Конверти', sortIndex:10}`, `crypto` → порядок ключів `[bank, cash, envelope, crypto]`; `accountPickerGroupLabel` для конверта → `'Конверти'`, для звичайного банку → `labels.bank`. Наявний тест не змінюється й проходить.
- [ ] **Step 2: Run** `npx vitest run src/utils/accountPicker.test.ts` → FAIL.
- [ ] **Step 3: Implement** і підключити в `AddTransaction.tsx` (група з `resolveAccountGroup`).
- [ ] **Step 4: Run** `npx vitest run src/utils/accountPicker.test.ts src/pages/AddTransaction.test.tsx` і `npx tsc -b` → PASS.
- [ ] **Step 5: Commit** `feat: рахунки своєї групи у виборі рахунку стоять під її назвою`.

### Task 8: Наскрізна перевірка

- [ ] **Step 1:** `npm run lint`, `npx tsc -b`, `npm test` → без помилок (окрім відомого флакаючого `ScanReceipt`, перезапуск окремо).
- [ ] **Step 2:** Підняти бекенд локально без polling бота (див. пам'ять «Локальный npm run dev роняет прод-бота») і Vite; відкрити `http://localhost:5173/accounts?dev=1`.
- [ ] **Step 3:** У браузері: «Додати рахунок» → «+ Своя група» → «Конверти», колір → форма рахунку в групі → «Їжа», 1000 ₴ → у гаманці розділ «Конверти» з підсумком 1 000 ₴ і частка на кільці → витрата 100 ₴ з «Їжі» у формі операції (рахунок стоїть під «Конверти») → баланс 900 ₴ → ✎ на плитці → видалити групу → «Їжа» в «Банку» з 900 ₴.
- [ ] **Step 4:** Скриншот гаманця з групою — користувачу.
