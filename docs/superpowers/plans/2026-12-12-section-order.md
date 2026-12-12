# Порядок розділів гаманця — план реалізації

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Розділи гаманця (вбудовані й свої групи) переставляються стрілками; порядок спільний для гаманця, кільця й вибору рахунку.

**Architecture:** Сервер зберігає повний порядок ідентифікаторів розділів у новій таблиці; клієнт зливає його з типовим порядком і будує з нього і гаманець, і вибір рахунку.

**Tech Stack:** Express 5 + SQLite, React 19 + TypeScript, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-12-section-order-design.md`

## Global Constraints

- Вбудовані id: `bank`, `cash`, `crypto`, `stocks`, `goal`, `debt-owed-to-me`, `debt-owed-by-me`; свої — `group:<id>`.
- Типовий порядок: `bank, cash, group:* (за sortIndex), crypto, stocks, goal, debt-owed-to-me, debt-owed-by-me`.
- Відмова — 400 `REORDER_INVALID`, нічого не змінюється. Запис — `withTransaction`.
- `closed` у порядок не входить, завжди останній.

## Review Focus

1. **Нова група після збереженого порядку** — не має зникнути й не має стрибати в кінець: стає після свого типового попередника. Тест: Task 2 (`orderSections`).
2. **Видалена група в збереженому порядку** — просто пропускається. Тест: Task 2.
3. **Крок поруч із порожнім розділом** — міняється з видимим сусідом, а не з невидимим. Тест: Task 3 (сторінка).
4. **Група у виборі рахунку, що збирає два розділи** — стоїть там, де перший із них. Тест: Task 2 (`sortAccountPickerItems`).

---

### Task 1: Сервер

**Files:** `server/migrations-list.js` (+`accountSectionOrder`), `server/user-tables.js`, `server/account-groups.js` (+`BUILTIN_SECTION_IDS`, `readSectionOrder`, `saveSectionOrder`), `server/index.js`, `server/sync.js`; tests `server/migrations-list.test.js`, `server/account-groups-api.test.js`.

**Interfaces — Produces:** `POST /api/account-sections/reorder { ids: string[] } → 200 { ok: true }`; `/api/sync` → `accountSectionOrder: string[]`; `GET /api/account-sections/order → string[]` (для тестів і відладки).

- [ ] Тести: міграція 009 створює таблицю й зміна піднімає `accounts_v`; API — зберігає й повертає порядок; невідомий id чи чужа група — 400 і нічого не змінено; групам переписується `sort_index` за місцем у списку.
- [ ] RED → реалізація → GREEN; повний серверний набір. Commit `feat: сервер зберігає порядок розділів гаманця`.

### Task 2: Спільний порядок на клієнті й вибір рахунку

**Files:** create `src/utils/accountSections.ts` (+test); modify `src/context/SyncContext.tsx`, `src/context/PortfolioContext.tsx`, `src/components/settings/DangerZoneSection.tsx` (ключ `denga_account_section_order_v1`), `src/utils/accountPicker.ts`, `src/pages/AddTransaction.tsx`.

**Interfaces — Produces:**
- `BUILTIN_SECTION_IDS`, `type WalletSectionId = string`.
- `defaultSectionOrder(groups: readonly AccountGroup[]): string[]`.
- `orderSections(defaults: readonly string[], saved: readonly string[]): string[]`.
- `walletSectionIdOf(item: { section: string; debtDirection?: string | null; groupId?: string | null }): string`.
- `usePortfolio().accountSectionOrder: string[]` (збережений, сирий).
- `sortAccountPickerItems(items, locale, sectionOrder?: readonly string[])`; `AccountPickerItem.customGroup` отримує `id`.

- [ ] Тести `orderSections`: збережений порядок; новий id після типового попередника; видалений пропущено; порожній збережений = типовий. Тест пікера: порядок `[crypto, bank, …]` ставить «Крипту» перед «Картами»; `[stocks, …, crypto]` — акції перед криптою всередині групи.
- [ ] RED → реалізація → GREEN. Commit `feat: вибір рахунку йде в порядку розділів`.

### Task 3: Стрілки на всіх розділах

**Files:** `src/pages/Accounts.tsx`, `src/pages/Accounts.reorder.test.tsx`.

- [ ] Тести сторінки: у заголовку «Карти» є «Нижче», першого розділу немає «Вище»; клік шле `/api/account-sections/reorder` із повним порядком (сусід — видимий розділ, порожні на місці); «Закриті» без стрілок.
- [ ] Реалізація: розділи будуються з `orderSections`; `movable` для кожного видимого, крім `closed`; `handleMoveGroup` → `handleMoveSection`.
- [ ] Повний набір, lint, build. Commit `feat: розділи гаманця переставляються стрілками`.

### Task 4: Перевірка

- [ ] Браузер (бекенд у режимі api на тимчасовій базі): підняти «Готівку» над «Картами», групу — на самий верх; перезавантаження тримає; у виборі рахунку той самий порядок.
