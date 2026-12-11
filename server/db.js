import sqlite3 from 'sqlite3';
import { open } from 'sqlite';
import path from 'path';
import { fileURLToPath } from 'url';
import { resolveDebtDirectionForMigration } from './debt-direction.js';
import { runCryptoDenominationMigration } from './crypto-denomination-migration.js';
import { runGoalContributionTransferMigration } from './goal-contribution-migration.js';
import { withTransaction } from './transaction.js';
import { runMigrations } from './migrations.js';
import { MIGRATIONS } from './migrations-list.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const getDatabasePath = () =>
  process.env.DATABASE_PATH ? path.resolve(process.env.DATABASE_PATH) : path.resolve(__dirname, '../database.sqlite');

export async function removeRetiredBybitIntegration(db) {
  const assetLinksTable = await db.get(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bybit_asset_accounts'",
  );
  await withTransaction(db, async (tx) => {
    if (assetLinksTable) {
      // Only remove accounts explicitly linked by the retired integration.
      // Older user-created Bybit/Card/overall accounts have no link row and remain untouched.
      await tx.run(
        `DELETE FROM account_portfolio
         WHERE EXISTS (
           SELECT 1 FROM bybit_asset_accounts links
           WHERE links.user_id = account_portfolio.user_id
             AND links.account_key = account_portfolio.account_key
         )`,
      );
    }
    await tx.exec(`
      DROP TABLE IF EXISTS bybit_card_imports;
      DROP TABLE IF EXISTS bybit_asset_accounts;
      DROP TABLE IF EXISTS bybit_card_connections;
    `);
  });
}

export async function initDb() {
  const dbPath = getDatabasePath();
  const db = await open({
    filename: dbPath,
    driver: sqlite3.Database
  });

  // Durability: fewer torn writes on crash; WAL allows safer concurrent read during backup.
  try {
    await db.exec('PRAGMA journal_mode = WAL');
    await db.exec('PRAGMA synchronous = FULL');
    await db.exec('PRAGMA busy_timeout = 8000');
  } catch (e) {
    console.error('[db] PRAGMA setup failed', e);
  }

  await db.exec(`
    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT '',
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'UAH',
      transferToAmount REAL,
      transferToCurrency TEXT,
      categoryId TEXT NOT NULL,
      type TEXT NOT NULL,
      date TEXT NOT NULL,
      note TEXT,
      fromAccountKey TEXT,
      toAccountKey TEXT,
      telegram_user_id INTEGER
    )
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      telegram_id INTEGER PRIMARY KEY,
      chat_id INTEGER NOT NULL,
      timezone TEXT NOT NULL DEFAULT 'Europe/Warsaw'
    )
  `);
  try {
    await db.exec(`ALTER TABLE users ADD COLUMN timezone TEXT NOT NULL DEFAULT 'Europe/Warsaw'`);
  } catch {
    /* already exists */
  }

  await db.exec(`
    CREATE TABLE IF NOT EXISTS bot_active_shifts (
      user_id TEXT PRIMARY KEY,
      started_at TEXT NOT NULL,
      started_day TEXT NOT NULL,
      template_id TEXT,
      salary_rate REAL NOT NULL DEFAULT 0,
      salary_amount REAL NOT NULL DEFAULT 0,
      salary_currency TEXT NOT NULL DEFAULT 'UAH',
      shift_note TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    )
  `);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS bot_report_settings (
      user_id TEXT PRIMARY KEY,
      auto_weekly INTEGER NOT NULL DEFAULT 1,
      auto_monthly INTEGER NOT NULL DEFAULT 1,
      report_currency TEXT NOT NULL DEFAULT 'UAH',
      send_time TEXT NOT NULL DEFAULT '21:00',
      updated_at TEXT NOT NULL
    )
  `);
  try {
    await db.exec(`ALTER TABLE bot_report_settings ADD COLUMN report_currency TEXT NOT NULL DEFAULT 'UAH'`);
  } catch {
    /* already exists */
  }
  await db.exec(`
    CREATE TABLE IF NOT EXISTS bot_report_deliveries (
      user_id TEXT NOT NULL,
      report_type TEXT NOT NULL,
      slot_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, report_type, slot_key)
    )
  `);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS user_reminders (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      time_hhmm TEXT NOT NULL DEFAULT '21:00',
      lead_days INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS reminder_deliveries (
      user_id TEXT NOT NULL,
      reminder_id TEXT NOT NULL,
      slot_key TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, reminder_id, slot_key)
    )
  `);
  try {
    await db.exec(`ALTER TABLE bot_active_shifts ADD COLUMN template_id TEXT`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE bot_active_shifts ADD COLUMN salary_rate REAL NOT NULL DEFAULT 0`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE bot_active_shifts ADD COLUMN salary_amount REAL NOT NULL DEFAULT 0`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE bot_active_shifts ADD COLUMN salary_currency TEXT NOT NULL DEFAULT 'UAH'`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE bot_active_shifts ADD COLUMN shift_note TEXT NOT NULL DEFAULT ''`);
  } catch {
    /* already exists */
  }

  await db.exec(`
    CREATE TABLE IF NOT EXISTS planner_days (
      day TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT '',
      hasShift INTEGER NOT NULL DEFAULT 0,
      workedHours REAL NOT NULL DEFAULT 0,
      salaryRate REAL NOT NULL DEFAULT 0,
      salaryAmount REAL NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      updatedAt TEXT NOT NULL
    )
  `);

  // Backward-compatible migration for existing databases.
  try {
    await db.exec('ALTER TABLE planner_days ADD COLUMN workedHours REAL NOT NULL DEFAULT 0');
  } catch {
    // Column already exists.
  }

  try {
    await db.exec(`ALTER TABLE planner_days ADD COLUMN salary_currency TEXT NOT NULL DEFAULT 'UAH'`);
  } catch {
    /* already exists */
  }

  await db.exec(`
    CREATE TABLE IF NOT EXISTS custom_categories (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT '',
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      normalized_name TEXT NOT NULL,
      icon TEXT NOT NULL,
      color TEXT NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);

  await db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_custom_categories_type_name
    ON custom_categories(user_id, type, normalized_name)
  `);

  // Порядок категорій і перейменування вбудованих. Вбудовані категорії живуть у
  // коді, тому власного рядка не мають — ця таблиця тримає те, що користувач
  // змінив поверх них, і спільний порядок для вбудованих та власних.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS category_prefs (
      user_id TEXT NOT NULL DEFAULT '',
      category_id TEXT NOT NULL,
      type TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      name TEXT,
      icon TEXT,
      color TEXT,
      updatedAt TEXT NOT NULL,
      PRIMARY KEY (user_id, type, category_id)
    )
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'UAH',
      categoryId TEXT NOT NULL DEFAULT 'other_expense',
      cycle TEXT NOT NULL,
      nextChargeDate TEXT NOT NULL,
      note TEXT,
      active INTEGER NOT NULL DEFAULT 1,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);
  try {
    await db.exec(`ALTER TABLE subscriptions ADD COLUMN currency TEXT NOT NULL DEFAULT 'UAH'`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE subscriptions ADD COLUMN categoryId TEXT NOT NULL DEFAULT 'other_expense'`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE subscriptions ADD COLUMN icon TEXT`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE subscriptions ADD COLUMN color TEXT`);
  } catch {
    /* already exists */
  }
  // Рахунок, з якого списується підписка. Без нього автосписання записувало
  // витрату, але баланс жодної картки від цього не зменшувався.
  try {
    await db.exec(`ALTER TABLE subscriptions ADD COLUMN account_key TEXT`);
  } catch {
    /* already exists */
  }

  // Курси й ціни, які пережили б перезапуск. Раніше вони лежали тільки в
  // пам'яті процесу: після кожного деплою застосунок лишався без цін на крипту
  // доти, доки не відповість CoinGecko.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS feature_usage (
      user_id TEXT NOT NULL,
      feature TEXT NOT NULL,
      day TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, feature, day)
    )
  `);
  // Прибирання старих днів шукає за днем, а не перебирає таблицю.
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_feature_usage_day
    ON feature_usage(day)
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS report_queue (
      user_id TEXT NOT NULL,
      report_type TEXT NOT NULL,
      slot_key TEXT NOT NULL,
      chat_id INTEGER NOT NULL,
      timezone TEXT,
      due_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TEXT NOT NULL,
      -- Ключ і є захистом від дублів: повторний такт тієї ж хвилини нічого не
      -- додає, і виграти гонку між перевіркою та вставкою неможливо.
      PRIMARY KEY (user_id, report_type, slot_key)
    )
  `);
  // Розбирач шукає лише те, чий час настав, а не перебирає чергу цілком.
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_report_queue_due
    ON report_queue(due_at)
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS telegram_outbox (
      id TEXT PRIMARY KEY,
      chat_id INTEGER NOT NULL,
      kind TEXT NOT NULL DEFAULT 'message',
      payload TEXT NOT NULL,
      lane TEXT NOT NULL DEFAULT 'bulk',
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT NOT NULL,
      last_error TEXT,
      created_at TEXT NOT NULL
    )
  `);
  // Такт розбору черги шукає рядки, чий час настав, а не перебирає всі.
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_telegram_outbox_due
    ON telegram_outbox(next_attempt_at)
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS app_cache (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS planner_user_settings (
      user_id TEXT PRIMARY KEY,
      default_shift_template_id TEXT,
      automation_token TEXT,
      updated_at TEXT NOT NULL
    )
  `);
  try {
    await db.exec(`ALTER TABLE planner_user_settings ADD COLUMN automation_token TEXT`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE planner_user_settings ADD COLUMN default_shift_template_id TEXT`);
  } catch {
    /* already exists */
  }

  await db.exec(`
    CREATE TABLE IF NOT EXISTS planner_shift_templates (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT '',
      normalized_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL DEFAULT '',
      symbol TEXT NOT NULL DEFAULT '',
      is_full_day INTEGER NOT NULL DEFAULT 1,
      start_time TEXT NOT NULL DEFAULT '09:00',
      end_time TEXT NOT NULL DEFAULT '17:00',
      worked_hours REAL NOT NULL DEFAULT 8,
      salary_rate REAL NOT NULL DEFAULT 0,
      salary_amount REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'UAH',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  // Доганяння давніх баз — після `CREATE`, а не перед ним. Доки ці `ALTER`
  // стояли вище, на свіжій базі вони мовчки падали з «таблиці ще немає», а
  // сам `CREATE` колонки `currency` не мав: шаблони змін до першого
  // перезапуску падали з «no such column: currency». Див. db-schema.test.js.
  try {
    await db.exec(`ALTER TABLE planner_shift_templates ADD COLUMN currency TEXT NOT NULL DEFAULT 'UAH'`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE planner_shift_templates ADD COLUMN salary_rate REAL NOT NULL DEFAULT 0`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE planner_shift_templates ADD COLUMN salary_amount REAL NOT NULL DEFAULT 0`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(
      `UPDATE planner_shift_templates SET normalized_key = normalized_key || '::UAH'
       WHERE normalized_key NOT LIKE '%::UAH' AND normalized_key NOT LIKE '%::PLN'
         AND normalized_key LIKE '%::%' AND normalized_key NOT LIKE '%::%::%'`
    );
  } catch {
    /* ignore */
  }

  await db.exec(`
    CREATE TABLE IF NOT EXISTS planner_shift_entries (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT '',
      day TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      worked_hours REAL NOT NULL DEFAULT 0,
      salary_rate REAL NOT NULL DEFAULT 0,
      salary_amount REAL NOT NULL DEFAULT 0,
      salary_currency TEXT NOT NULL DEFAULT 'UAH',
      note TEXT NOT NULL DEFAULT '',
      template_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  // Час зміни в годиннику людини — окремо від `started_at`/`ended_at`, які є
  // мітками в UTC. Дублювання свідоме: мітки потрібні для порядку й для бота, а
  // «22:00–06:00» треба показати рівно так, як його ввели, без зворотного
  // переведення через пояс, яке на переході на літній час зсуває годину.
  try {
    await db.exec(`ALTER TABLE planner_shift_entries ADD COLUMN start_time TEXT NOT NULL DEFAULT ''`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE planner_shift_entries ADD COLUMN end_time TEXT NOT NULL DEFAULT ''`);
  } catch {
    /* already exists */
  }
  // 'range' — тривалість рахується з часу, 'hours' — названа прямо. Старі рядки
  // часу не мають, тож для них чесне значення саме 'hours'; міграція
  // 004 підніме до 'range' ті, у яких мітки справжні.
  try {
    await db.exec(`ALTER TABLE planner_shift_entries ADD COLUMN entry_mode TEXT NOT NULL DEFAULT 'hours'`);
  } catch {
    /* already exists */
  }
  // Читання завжди йде по дню одного користувача: і шторка дня, і звіт за
  // період. Без індексу кожне таке читання перебирало всі зміни всіх днів.
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_planner_shift_entries_user_day
    ON planner_shift_entries(user_id, day)
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS account_portfolio (
      account_key TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT '',
      section TEXT NOT NULL,
      sort_index INTEGER NOT NULL,
      name TEXT NOT NULL,
      primary_amount REAL NOT NULL,
      primary_currency TEXT NOT NULL,
      sub_text TEXT,
      icon_tone TEXT NOT NULL,
      badge TEXT,
      debt_phrase TEXT,
      updatedAt TEXT NOT NULL
    )
  `);

  try {
    await db.exec(`ALTER TABLE transactions ADD COLUMN user_id TEXT NOT NULL DEFAULT ''`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE transactions ADD COLUMN currency TEXT NOT NULL DEFAULT 'UAH'`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE transactions ADD COLUMN transferToAmount REAL`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE transactions ADD COLUMN transferToCurrency TEXT`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE transactions ADD COLUMN fromAccountKey TEXT`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE transactions ADD COLUMN toAccountKey TEXT`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE custom_categories ADD COLUMN user_id TEXT NOT NULL DEFAULT ''`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE subscriptions ADD COLUMN user_id TEXT NOT NULL DEFAULT ''`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE planner_days ADD COLUMN user_id TEXT NOT NULL DEFAULT ''`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE planner_shift_templates ADD COLUMN user_id TEXT NOT NULL DEFAULT ''`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE account_portfolio ADD COLUMN user_id TEXT NOT NULL DEFAULT ''`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE account_portfolio ADD COLUMN icon_key TEXT`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE account_portfolio ADD COLUMN debt_direction TEXT`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE account_portfolio ADD COLUMN debt_initial_amount REAL`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE account_portfolio ADD COLUMN debt_created_at TEXT`);
  } catch {
    /* already exists */
  }
  // Закритий рахунок. Картку закрили, гаманець продав — рахунок зникає з
  // гаманця й з капіталу, але лишається в базі разом із усіма своїми
  // операціями. Доки цього стану не було, єдиним способом прибрати рахунок із
  // очей було видалення — а воно лишало його операції в історії з ключем, за
  // яким нічого немає: статистика рахувала витрати, яких не зробив жоден
  // рахунок, і видалення такої операції вже нічого не рухало.
  try {
    await db.exec(`ALTER TABLE account_portfolio ADD COLUMN closed_at TEXT`);
  } catch {
    /* already exists */
  }
  await db.exec(`
    CREATE TABLE IF NOT EXISTS debt_events (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      debt_account_key TEXT NOT NULL,
      event_type TEXT NOT NULL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL,
      payment_account_key TEXT,
      transaction_id TEXT,
      date TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL
    )
  `);
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_debt_events_account
    ON debt_events(user_id, debt_account_key, date DESC)
  `);
  try {
    await db.exec(`ALTER TABLE transactions ADD COLUMN debtEventId TEXT`);
  } catch {
    /* already exists */
  }
  // Дохід чи витрата на боргу «я винен», записані до того, як правило знаку
  // зобовʼязання поширилося на них (див. `resolveEffectDelta`). Ставить
  // міграція 006; нові операції цієї позначки не мають.
  try {
    await db.exec(`ALTER TABLE transactions ADD COLUMN legacyDebtSign INTEGER`);
  } catch {
    /* already exists */
  }
  // На скільки операція зрушила свій рахунок, у валюті рахунку на день запису:
  // відкат і правка знімають рівно це, а не перерахунок за курсом дня (див.
  // `transaction-effects.js`). Порожньо в старих записах і там, де рахунку немає.
  try {
    await db.exec(`ALTER TABLE transactions ADD COLUMN accountAmount REAL`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE transactions ADD COLUMN accountCurrency TEXT`);
  } catch {
    /* already exists */
  }
  // Рахунок доходу чи витрати. Раніше він жив у тексті примітки маркером
  // `Account: <ключ>` і ділив із описом 120 символів; переносить міграція 005.
  try {
    await db.exec(`ALTER TABLE transactions ADD COLUMN accountKey TEXT`);
  } catch {
    /* already exists */
  }
  // Суми у валютах звіту за курсом дня операції — див. `fx-history.js`.
  for (const column of ['amountUah', 'amountPln', 'amountUsd']) {
    try {
      await db.exec(`ALTER TABLE transactions ADD COLUMN ${column} REAL`);
    } catch {
      /* already exists */
    }
  }
  await db.exec(`
    CREATE TABLE IF NOT EXISTS fx_daily (
      day TEXT PRIMARY KEY,
      usd_uah REAL,
      usd_pln REAL,
      crypto_json TEXT,
      source TEXT,
      updated_at TEXT NOT NULL
    )
  `);
  await db.exec(`CREATE INDEX IF NOT EXISTS idx_transactions_unstamped ON transactions(amountUsd) WHERE amountUsd IS NULL`);
  await db.run(
    `UPDATE account_portfolio
     SET debt_initial_amount = primary_amount + COALESCE((
           SELECT SUM(t.amount)
           FROM transactions t
           WHERE t.user_id = account_portfolio.user_id
             AND t.categoryId = 'debt_return'
             AND (t.fromAccountKey = account_portfolio.account_key OR t.toAccountKey = account_portfolio.account_key)
         ), 0),
         debt_created_at = COALESCE(debt_created_at, updatedAt)
     WHERE section = 'debt' AND debt_initial_amount IS NULL`
  );
  await db.run(
    `INSERT INTO debt_events
      (id, user_id, debt_account_key, event_type, amount, currency, date, note, created_at)
     SELECT lower(hex(randomblob(16))), a.user_id, a.account_key, 'created',
            COALESCE(a.debt_initial_amount, a.primary_amount), a.primary_currency,
            COALESCE(a.debt_created_at, a.updatedAt), 'Migrated opening balance',
            COALESCE(a.debt_created_at, a.updatedAt)
     FROM account_portfolio a
     WHERE a.section = 'debt'
       AND NOT EXISTS (
         SELECT 1 FROM debt_events e
         WHERE e.user_id = a.user_id AND e.debt_account_key = a.account_key
       )`
  );
  // Infer the direction only for genuinely legacy rows. An explicit modern value
  // must never be overwritten by stale debt_phrase text on a later server restart.
  {
    const debtRows = await db.all(
      `SELECT account_key AS accountKey,
              debt_phrase AS debtPhrase,
              debt_direction AS debtDirection
       FROM account_portfolio
       WHERE section = 'debt'`
    );
    for (const row of debtRows) {
      const resolved = resolveDebtDirectionForMigration(row);
      if (!resolved.shouldUpdate) continue;
      await db.run(
        `UPDATE account_portfolio SET debt_direction = ? WHERE account_key = ?`,
        [resolved.direction, row.accountKey]
      );
    }
  }
  // Remove legacy seed rows (user_id='') that block real users from creating accounts with matching keys
  await db.run(`DELETE FROM account_portfolio WHERE user_id = ''`);
  try {
    await db.exec(`ALTER TABLE users ADD COLUMN fx_baseline_json TEXT`);
  } catch {
    /* already exists */
  }

  await db.exec(`
    CREATE TABLE IF NOT EXISTS category_budgets (
      user_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      monthly_limit REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'UAH',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, category_id)
    )
  `);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS budget_alerts (
      user_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      year_month TEXT NOT NULL,
      level TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, category_id, year_month, level)
    )
  `);

  // Quick-entry templates for the add-transaction screen. Server-side so they
  // follow the user across devices like everything else they own.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS expense_templates (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      amount REAL,
      currency TEXT NOT NULL DEFAULT 'UAH',
      category_id TEXT NOT NULL,
      note TEXT,
      account_key TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_expense_templates_user
    ON expense_templates(user_id, created_at DESC)
  `);

  await db.exec(`
    CREATE TABLE IF NOT EXISTS goals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      target_amount REAL NOT NULL,
      currency TEXT NOT NULL DEFAULT 'UAH',
      deadline TEXT,
      icon TEXT NOT NULL DEFAULT 'target',
      color TEXT NOT NULL DEFAULT '#7C5CFF',
      archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS goal_contributions (
      id TEXT PRIMARY KEY,
      goal_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL
    )
  `);
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_goal_contrib_goal ON goal_contributions(goal_id)
  `);
  try {
    await db.exec(`ALTER TABLE goal_contributions ADD COLUMN transaction_id TEXT`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE goals ADD COLUMN type TEXT NOT NULL DEFAULT 'savings'`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE goal_contributions ADD COLUMN currency TEXT`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE goal_contributions ADD COLUMN source TEXT`);
  } catch {
    /* already exists */
  }
  // Progress a goal starts with — money already earned or already put aside
  // before the goal existed. Counts toward the bar, never a transaction.
  try {
    await db.exec(`ALTER TABLE goals ADD COLUMN baseline_amount REAL NOT NULL DEFAULT 0`);
  } catch {
    /* already exists */
  }
  // Курс фіксується на момент внеску. Доки конверсія рахувалася наживо при
  // кожному читанні, вже зроблений внесок «дихав» разом із курсом і прогрес
  // цілі переписувався заднім числом. Legacy-рядки лишаються з NULL: історичних
  // курсів немає, тож для них конверсія й далі жива (див. sumGoalContributions).
  try {
    await db.exec(`ALTER TABLE goal_contributions ADD COLUMN converted_amount REAL`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE goal_contributions ADD COLUMN fx_rate REAL`);
  } catch {
    /* already exists */
  }
  // Рахунок цілі в гаманці. Прогрес цілі — це його баланс, тож відкладені гроші
  // більше не зникають із капіталу, а лежать на власному рахунку.
  try {
    await db.exec(`ALTER TABLE goals ADD COLUMN account_key TEXT`);
  } catch {
    /* already exists */
  }

  // Привʼязка картки банку до рахунку в гаманці. Токен банку лежить тут же:
  // він потрібен, щоб перевстановити вебхук, якщо банк його вимкне (monobank
  // вимикає після трьох невдалих спроб доставки — вистачить довгого деплою),
  // і щоб підтягнути виписку за пропущений час. Рядок видаляється цілком,
  // коли людина відключає картку, — іншого місця, де цей токен живе, немає.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS bank_links (
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      bank_account_id TEXT NOT NULL,
      account_key TEXT NOT NULL,
      currency TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      token TEXT,
      webhook_token TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, provider, bank_account_id)
    )
  `);
  // Адреса вебхука має власний секрет, не спільний із токеном для ярликів.
  // Інакше «оновити токен» у налаштуваннях тихо відрізало б і банк: посилання
  // в ярликах людина переклеїть, а що банк перестав доставляти — помітить
  // через тиждень за дірою в обліку.
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_bank_links_webhook
    ON bank_links(provider, webhook_token)
  `);

  // Операції, записані автоматично: з вебхука банку або з ярлика на телефоні.
  //
  // Таблиця потрібна з двох причин. Перша — `external_id`: банк повторює
  // доставку, доки не отримає 200, і без унікального ключа кожен повтор ставав
  // би другою такою самою витратою. Друга — картка виправлення живе в
  // бот-процесі, а пишеться операція в API-процесі; памʼять між ними не
  // спільна, тож стан картки має лежати там, де його бачать обидва.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS bank_inbox (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      external_id TEXT NOT NULL,
      transaction_id TEXT,
      merchant TEXT NOT NULL DEFAULT '',
      merchant_key TEXT NOT NULL DEFAULT '',
      amount REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'UAH',
      type TEXT NOT NULL DEFAULT 'expense',
      account_key TEXT,
      account_name TEXT,
      category_id TEXT NOT NULL DEFAULT '',
      category_source TEXT NOT NULL DEFAULT '',
      picker_ids TEXT,
      created_at TEXT NOT NULL
    )
  `);
  await db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_bank_inbox_external
    ON bank_inbox(user_id, provider, external_id)
  `);
  // Перекази між своїми картками (див. `own-transfer.js`): чи списання схоже
  // на переказ і з яким зарахуванням його вже зведено.
  try {
    await db.exec(`ALTER TABLE bank_inbox ADD COLUMN transfer_hint INTEGER NOT NULL DEFAULT 0`);
  } catch {
    /* already exists */
  }
  try {
    await db.exec(`ALTER TABLE bank_inbox ADD COLUMN paired_with TEXT`);
  } catch {
    /* already exists */
  }
  // Старі картки прибираються за строком, а не живуть вічно: після натискання
  // кнопки рядок уже нічого не вирішує, крім захисту від повтору доставки.
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_bank_inbox_created
    ON bank_inbox(created_at)
  `);

  // Кожне списання підписки і запис, що його представляє в обліку: власне
  // автосписання (`autopay`) або операція з банку, з якою його зведено
  // (`bank`, див. `subscription-match.js`). Без цього рядка операція з банку,
  // що прийшла через день після автосписання, не мала б як дізнатися, яку
  // витрату вона дублює.
  //
  // Назва, сума й валюта — знімок на момент списання: звіряти треба з тим, що
  // списали, а не з підпискою, яку відтоді могли змінити чи видалити.
  await db.exec(`
    CREATE TABLE IF NOT EXISTS subscription_charges (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      subscription_id TEXT NOT NULL,
      charge_date TEXT NOT NULL,
      name TEXT NOT NULL,
      amount REAL NOT NULL,
      currency TEXT NOT NULL,
      category_id TEXT NOT NULL,
      source TEXT NOT NULL,
      transaction_id TEXT,
      bank_inbox_id TEXT,
      created_at TEXT NOT NULL
    )
  `);
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_subscription_charges_user_date
    ON subscription_charges(user_id, charge_date)
  `);

  // Чого людина навчила, виправивши категорію на картці. Ключ — назва
  // торговця, зведена до порівнюваного вигляду (див. `bank-category.js`).
  await db.exec(`
    CREATE TABLE IF NOT EXISTS bank_merchant_rules (
      user_id TEXT NOT NULL,
      merchant_key TEXT NOT NULL,
      category_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, merchant_key)
    )
  `);
  // Назва магазину так, як її бачила людина: ключ правила зведений до
  // порівнюваного вигляду («jmp s a biedronka»), а показувати в налаштуваннях
  // треба впізнаване «JMP S.A. BIEDRONKA 468».
  try {
    await db.exec(`ALTER TABLE bank_merchant_rules ADD COLUMN merchant_label TEXT`);
  } catch {
    /* already exists */
  }

  await removeRetiredBybitIntegration(db);

  // Turn legacy free-text crypto positions into real balances. Takes its own
  // file backup first and is a no-op once every crypto account is already
  // denominated in its asset.
  await runCryptoDenominationMigration(db, dbPath);

  // Внески в цілі з рахунку були витратами «Інше» — з'їдали бюджет і статистику,
  // хоча гроші не витрачені, а переклалися. Робить із них перекази; баланси при
  // цьому не рухаються, бо delta списання однакова в обох формах.
  await runGoalContributionTransferMigration(db, dbPath);

  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_transactions_user_date
    ON transactions(user_id, date DESC)
  `);
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_subscriptions_user_active
    ON subscriptions(user_id, active)
  `);
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_planner_days_user_day
    ON planner_days(user_id, day)
  `);
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_planner_shift_templates_user
    ON planner_shift_templates(user_id, updated_at DESC)
  `);
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_planner_shift_entries_user_day
    ON planner_shift_entries(user_id, day, ended_at DESC)
  `);
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_accounts_user_sort
    ON account_portfolio(user_id, sort_index)
  `);
  // Хвилинний такт розсилки шукає рядки на поточну хвилину, а не перебирає
  // користувачів: без цих двох індексів такий пошук читав би обидві таблиці
  // цілком щохвилини.
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_user_reminders_due
    ON user_reminders(time_hhmm, enabled)
  `);
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_bot_report_settings_send_time
    ON bot_report_settings(send_time)
  `);
  // Читання і добір нагадувань конкретної людини — без цього кожен такий запит
  // сканував нагадування всієї бази.
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_user_reminders_user
    ON user_reminders(user_id, kind)
  `);
  // Перевірка бюджету рахує витрати однієї категорії за поточний місяць. Без
  // цього індексу вона доходила до кожної витрати користувача за всю історію —
  // і робила це на кожну нову витрату.
  await db.exec(`
    CREATE INDEX IF NOT EXISTS idx_transactions_user_cat_date
    ON transactions(user_id, categoryId, date)
  `);

  // Кроки, що переливають дані, а не оголошують схему. Виконуються один раз і
  // ведуть власний облік — на відміну від усього вище, яке безпечно повторювати.
  await runMigrations(db, MIGRATIONS);

  return db;
}
