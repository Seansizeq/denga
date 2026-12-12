# Порядок рахунків — план реалізації

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Людина переставляє рахунки (і свої групи) стрілками ↑ ↓ у режимі «Порядок»; той самий порядок діє у виборі рахунку операції.

**Architecture:** Два маршрути перезаписують `sort_index` для впорядкованого списку ключів. Клієнт міняє місцями сусідів і шле повний новий порядок розділу. Пікер сортує за `sortIndex` замість абетки.

**Tech Stack:** Express 5 + SQLite, React 19 + TypeScript, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-12-account-order-design.md`

## Global Constraints

- Новий порядок: `sort_index = (i + 1) * 10` для `i`-го ключа списку.
- Будь-який ключ/id, що не належить користувачеві, порожній чи дубльований список — 400 `REORDER_INVALID`, нічого не змінюється.
- Запис через `withTransaction`.
- Закриті рахунки не переставляються; вбудовані розділи не переставляються.
- Тексти — `uk`, `ru`, `en`.

## Review Focus

1. **Подвійний тап по стрілці до відповіді сервера** — другий обмін рахується від старого порядку. Очікувано: кнопки вимкнені, поки йде запит. Тест: Task 3 (`disables arrows while saving` через стан `moving`).
2. **Рахунок у групі й поза нею з однаковим section** — обмін має йти в межах того, що людина бачить (група чи розділ), а не всього `bank`. Тест: Task 3 (`sectionKeys` для групи).
3. **Чужий ключ у списку** — 400 і жодних змін. Тест: Task 1.

---

### Task 1: Маршрути перестановки

**Files:**
- Modify: `server/index.js` (поруч із `/api/accounts` і `/api/account-groups`)
- Modify: `server/account-groups.js` (+`reorderAccountGroups`)
- Test: `server/account-groups-api.test.js` (+describe `порядок`)

**Interfaces:**
- Produces: `POST /api/accounts/reorder { keys: string[] }` → `200 { ok: true }`; `POST /api/account-groups/reorder { ids: string[] }` → `200 { ok: true }`; помилка `400 { code: 'REORDER_INVALID' }`.
- `reorderAccountGroups(tx, userId, ids: string[]) => Promise<void>` у `account-groups.js` (кидає `AccountGroupError(400, 'REORDER_INVALID')`).

- [ ] **Step 1:** тести: `переставляє рахунки` (три рахунки `bank`, reorder `[c, a, b]` → `GET /api/accounts` у порядку c, a, b); `чужий ключ — 400 і порядок не змінився`; `переставляє групи` (дві групи, `[g2, g1]` → `GET /api/account-groups` у порядку g2, g1); `дубль у списку — 400`.
- [ ] **Step 2:** `npx vitest run server/account-groups-api.test.js` → нові FAIL (404).
- [ ] **Step 3:** реалізація.
- [ ] **Step 4:** той самий запуск → PASS.
- [ ] **Step 5:** commit `feat: сервер вміє переставляти рахунки й групи`.

### Task 2: Пікер у порядку гаманця

**Files:** Modify `src/utils/accountPicker.ts`, `src/pages/AddTransaction.tsx` (meta +`sortIndex`, обидва списки пікера); Test `src/utils/accountPicker.test.ts`.

**Interfaces:** `AccountPickerItem.sortIndex?: number` (відсутній = `Infinity`, тобто в кінець групи).

- [ ] **Step 1:** тест `sorts by the wallet order inside a section`: `bank` з `sortIndex` 20 «Alpha» і 10 «Zed» → `Zed`, `Alpha`; без `sortIndex` — за абеткою після тих, що мають. Наявні тести не змінюються.
- [ ] **Step 2:** FAIL. **Step 3:** реалізація. **Step 4:** `npx vitest run src/utils/accountPicker.test.ts src/pages/AddTransaction.test.tsx` → PASS.
- [ ] **Step 5:** commit `feat: вибір рахунку йде в порядку гаманця`.

### Task 3: Режим «Порядок» у гаманці

**Files:**
- Create: `src/utils/reorder.ts` (+ test)
- Modify: `src/components/ui/AccountsSnapshot.tsx` (+ `.module.css`), `src/pages/Accounts.tsx` (+ `.module.css`), `src/api/accountGroups.ts` (+`reorderAccountGroups`), i18n.
- Test: `src/utils/reorder.test.ts`, `src/components/ui/AccountsSnapshot.test.tsx`

**Interfaces:**
- `moveItem<T>(list: readonly T[], index: number, delta: -1 | 1): T[] | null` — `null`, коли вихід за межі.
- `AccountsSnapshot` props: `reordering?: boolean; onMoveRow?: (sectionId: string, rowId: string, delta: -1 | 1) => void; onMoveSection?: (sectionId: string, delta: -1 | 1) => void; moveDisabled?: boolean`; секція: `movable?: { up: boolean; down: boolean }`, `rowsReorderable?: boolean`.
- Ключі `balance`: `reorderStart` («Порядок»), `reorderDone` («Готово»), `reorderUp` («Вище»), `reorderDown` («Нижче»), `reorderFailed` («Не вдалося змінити порядок»).

- [ ] **Step 1:** тести: `moveItem` (середина вгору/вниз, краї → `null`); `AccountsSnapshot` у `reordering`: у першого рядка немає «Вище», в останнього — «Нижче»; клік «Нижче» → `onMoveRow(sectionId, rowId, 1)`; тап по рядку не викликає `onRowPress`; `moveDisabled` вимикає стрілки; стрілки секції з `movable` викликають `onMoveSection`.
- [ ] **Step 2:** FAIL. **Step 3:** реалізація: у `Accounts.tsx` стан `reordering` і `moving`; `onMoveRow` бере рядки тієї самої видимої секції (вбудованої чи групи), `moveItem`, `POST /api/accounts/reorder`, `refreshAccounts()`; помилка — тост/рядок `reorderFailed`. Секції груп отримують `movable` за позицією серед груп. Розділ «Закриті» — без `rowsReorderable`. Кнопка «Порядок»/«Готово» поруч із «Додати рахунок» (видно, лише коли є хоч один рахунок).
- [ ] **Step 4:** `npx vitest run src` (крім відомого флака ScanReceipt) і `npx tsc -b` → PASS.
- [ ] **Step 5:** commit `feat: рахунки й групи переставляються стрілками`.

### Task 4: Перевірка

- [ ] `npm run lint`, `npm run build`, `npx vitest run` — зелені (ScanReceipt — відомий флак).
- [ ] Браузер (`?dev=1`, бекенд у режимі api на тимчасовій базі): три картки, «Порядок», опустити першу вниз, «Готово», перезавантаження — порядок тримається; у формі операції рахунки в тому самому порядку.
