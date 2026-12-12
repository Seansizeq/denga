import express from 'express';
import cors from 'cors';
import TelegramBot from 'node-telegram-bot-api';
import dotenv from 'dotenv';
import crypto from 'crypto';
import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { v4 as uuidv4 } from 'uuid';
import { getDatabasePath, initDb } from './db.js';
import { withTransaction } from './transaction.js';
import { deleteUserData } from './user-tables.js';
import { createExpiringMap } from './expiring-map.js';
import { OUTBOX_BATCH, drainOutbox, enqueueOutbox, outboxDepth } from './telegram-outbox.js';
import {
  FEEDBACK_MAX_LENGTH,
  buildFeedbackPhotoCaption,
  buildFeedbackReport,
  normalizeFeedbackImage,
  normalizeFeedbackText,
} from './feedback-report.js';
import { createHealthHandlers, createRequestMetrics } from './health.js';
import { consumeQuota, pruneQuotas, quotaStats, refundQuota } from './feature-quota.js';
import {
  REPORT_DRAIN_BATCH,
  claimDueReports,
  enqueueReport,
  failReport,
  removeReport,
  reportDueAt,
  reportQueueStats,
} from './report-queue.js';
import {
  SYNC_TRANSACTION_LIMIT,
  matchesEtag,
  parseHistoryPage,
  readUserDataVersion,
  syncEtag,
} from './sync.js';
import { startScheduledDatabaseBackups } from './backup.js';
import { installGracefulShutdown, DEFAULT_SHUTDOWN_BUDGET_MS } from './shutdown.js';
import { createReceiptScanHandler } from './receipt-scan.js';
import {
  collectDebtOverdrafts,
  collectDenominationMismatches,
  isBalanceCorrection,
  BALANCE_CORRECTION_CATEGORY_ID,
  computeNetDeltas,
  getTransactionAccountEffects,
  isLiabilityAccount,
  keepsBooking,
  resolveEffectDelta,
  resolveEffectDeltaInAccountUnit,
  validateTransferPayload,
  withoutBooking,
} from './transaction-effects.js';
import {
  buildDebtHistory,
  buildDebtMovementTransfer,
  DEBT_MOVEMENT_KINDS,
  debtTransferCategoryId,
  pickDebtMentioned,
  resolveDebtMovementAmounts,
  validateDebtMovement,
} from './debt.js';
import {
  contributionInGoalCurrency as contributionInGoalCurrencyPure,
  freezeContributionConversion,
  sumGoalContributions as sumGoalContributionsPure,
} from './goal-progress.js';
import {
  GOAL_SECTION,
  USER_CREATABLE_SECTIONS,
  backfillGoalAccount,
  deleteGoalAccount,
  ensureGoalAccount,
  getGoalAccountBalance,
  planGoalRefund,
  rebaseGoalAccount,
  shrinkContribution,
  syncGoalAccount,
} from './goal-account.js';
import { createAccountKey } from './account-key.js';
import { planAccountBalanceEdit } from './account-edit.js';
import { planAccountClosing, planAccountRemoval } from './account-closing.js';
import { moveCategoryReferences, releaseCategoryReferences } from './category-references.js';
import {
  addSubscriptionCycle,
  parseIsoDate,
  rollForwardChargeDate,
  toIsoDate,
} from './subscription-schedule.js';
import {
  findBankOperationForCharge,
  findChargeForBankOperation,
  matchWindow,
  shiftDay,
} from './subscription-match.js';
import { legacyDebtPhraseForDirection } from './debt-direction.js';
import {
  DEFAULT_INIT_DATA_MAX_AGE_SEC,
  verifyTelegramInitData,
} from './telegram-auth.js';
import { automationKey, clientIpKey, rateLimitMiddleware } from './rate-limit.js';
import { isOriginAllowed, parseAllowedOrigins } from './cors-policy.js';
import { selectMonthStartAndLatestPrices } from './crypto-history.js';
import { daySetQueryBounds, getPreviousFullWeekDaySet, monthQueryBounds } from './report-periods.js';
import { deliverReportToTelegram } from './report-delivery.js';
import { renderFinancialReportCardPng } from './report-card.js';
import { createReportRenderPool } from './report-render-pool.js';
import {
  TELEGRAM_DEFAULT_RATE_PER_SEC,
  createTelegramQueue,
  wrapBotWithQueue,
} from './telegram-queue.js';
import {
  buildZoneClocks,
  clockForZone,
  collectDueTimes,
  dueRemindersQuery,
  dueReportTypes,
  dueReportsQuery,
  isReminderDue,
} from './auto-reports-schedule.js';
import {
  attemptSmartTransaction,
  parseSmartTransaction,
  isSmartTransactionEnabled,
} from './smart-transaction.js';
import {
  BOT_TRANSACTION_CATEGORIES,
  buildSmartTransactionCategories,
} from './smart-transaction-categories.js';
import {
  getTelegramTransactionImage,
  parseTelegramTransactionImage,
} from './telegram-transaction-image.js';
import {
  buildSmartConfirmationPayload,
  buildSmartMissText,
  buildSmartSavedPayload,
  buildSmartTransactionKeyboard,
  formatSmartAmount,
  parseSmartDebtCallback,
} from './smart-transaction-message.js';
import {
  applySmartFillChoice,
  buildSmartAccountOptions,
  buildSmartCategoryOptions,
  guessSmartAccount,
  nextSmartQuestion,
  parseSmartFillCallback,
} from './smart-transaction-fill.js';
import { PAIR_WINDOW_MS, findTransferPair, isTransferLike } from './own-transfer.js';
import {
  extractCustomEmojiReferences,
  formatSmartTransactionEmojiSetup,
  readSmartTransactionEmojiIds,
} from './telegram-premium-emoji.js';
import {
  DENOMINATIONS,
  convertDenomination,
  isCryptoDenomination,
  normalizeDenomination,
} from './denomination.js';
import {
  TEMPLATES_PER_USER_MAX,
  mapTemplateRow,
  validateTemplatePayload,
} from './expense-templates.js';
import {
  AUTOMATION_NOTE_MAX,
  buildOptionsPayload,
  buildResultMessage,
  normalizeAutomationBody,
  resolveAutomationAccount,
  unknownFieldsWarning,
  validateAutomationTransaction,
} from './automation-transaction.js';
import {
  clampWorkedHours,
  normalizeShiftInput,
  shiftInstants,
  summarizeDayEntries,
} from './planner-shift.js';
import { merchantKey, resolveBankCategory } from './bank-category.js';
import { notificationText, parseBankNotification } from './bank-notification.js';
import { fiatAmountsAt, nbuDayRates, nbuRatesUrl, stampedAmount, transactionDay } from './fx-history.js';
import {
  BANK_CARD_CATEGORY_LIMIT,
  buildBankCardKeyboard,
  buildBankCardResult,
  buildBankCardText,
  buildBankCategoryKeyboard,
  createBankCardId,
  parseBankCallback,
} from './bank-card.js';
import {
  MonobankError,
  describeMonobankAccounts,
  fetchMonobankClientInfo,
  normalizeStatementEvent,
  setMonobankWebhook,
  statementToEntry,
} from './monobank.js';
import {
  AccountGroupError,
  createAccountGroup,
  deleteAccountGroup,
  listAccountGroups,
  parseOrderList,
  readSectionOrder,
  reorderAccountGroups,
  saveSectionOrder,
  reorderRows,
  resolveGroupIdForAccount,
  updateAccountGroup,
} from './account-groups.js';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();

const app = express();

/**
 * Маршрути стану реєструються найпершими — раніше за статику й за заглушку
 * SPA, яка інакше перехоплює будь-який невідомий шлях і віддає `index.html`
 * зі статусом 200. Саме це й сталося при першій спробі: `/healthz` бадьоро
 * відповідав сторінкою застосунку, тобто перевірка стану завжди «проходила».
 *
 * Обробники зʼявляються пізніше — їм потрібна база. Доки їх немає, чесна
 * відповідь «ще піднімаюся», а не «все гаразд»: саме за цим і стежить nginx.
 */
let healthHandlers = null;
const notReady = (_req, res) => res.status(503).json({ ok: false, reason: 'starting' });
app.get('/healthz', (req, res) => (healthHandlers ? healthHandlers.healthz(req, res) : notReady(req, res)));
app.get('/metrics', (req, res) => (healthHandlers ? healthHandlers.metrics(req, res) : notReady(req, res)));
const port = process.env.PORT || 3001;
const botToken = process.env.TELEGRAM_BOT_TOKEN;
const smartTransactionEmojiIds = readSmartTransactionEmojiIds();
const hasSmartTransactionPremiumEmoji = Object.keys(smartTransactionEmojiIds).length > 0;

const isTelegramBadRequest = (error) =>
  Number(error?.response?.body?.error_code ?? error?.response?.statusCode) === 400;

/**
 * Середовище вважається бойовим, доки явно не сказано протилежне.
 *
 * Перевірка навмисно не `NODE_ENV !== 'production'`: на сервері ця змінна не
 * виставляється взагалі — pm2 запускає `npm run start` як є. Звична форма
 * мовчки дозволяла б обхід авторизації саме там, де він найнебезпечніший.
 * Забути щось виставити має вести до суворішої поведінки, а не до м'якшої.
 */
const IS_PRODUCTION = process.env.NODE_ENV !== 'development';

/**
 * Обхід авторизації існує лише для локальної розробки без Telegram. У бойовому
 * середовищі прапорець ігнорується: одна зайва змінна оточення інакше
 * перетворює кожен запит на «dev-user» без жодної перевірки.
 *
 * Саме ігнорується, а не валить процес: вимкнений обхід уже безпечний, а
 * зупинка зробила б із друкарської помилки в .env падіння продакшену.
 */
const DEV_AUTH_BYPASS = process.env.ALLOW_DEV_AUTH_BYPASS === '1' && !IS_PRODUCTION;
if (process.env.ALLOW_DEV_AUTH_BYPASS === '1' && IS_PRODUCTION) {
  console.error(
    '[auth] ALLOW_DEV_AUTH_BYPASS=1 проігноровано: обхід дозволений лише за NODE_ENV=development.'
  );
}

/**
 * Без токена підпис initData перевіряти нічим, а «пропустити» в такому стані
 * означає віддати чужі гроші тому, хто попросить. Мовчазна робота небезпечніша
 * за недоступний сервіс, тож процес не піднімається взагалі. Перевірка стоїть
 * до створення бота, щоб не встигло початися опитування Telegram.
 */
if (!botToken && !DEV_AUTH_BYPASS) {
  console.error(
    '[auth] TELEGRAM_BOT_TOKEN не задано — підпис initData перевіряти нічим. Старт скасовано.'
  );
  process.exit(1);
}

/**
 * Роль процесу.
 *
 * Досі один процес робив усе: віддавав API, тримав опитування Telegram, малював
 * звіти й крутив планувальники. На одному користувачі це зручно, на масштабі —
 * ні: малювання картки з'їдає ядро, яке в цей момент мало б відповідати на
 * запити, а підняти другий інстанс API неможливо, бо разом із ним піднялося б
 * і друге опитування Telegram. Два поллери на один токен — це апдейти, що
 * приходять навперемін, тобто половина загублених повідомлень.
 *
 *   `api` — лише HTTP. Можна запускати кількома копіями (pm2 cluster).
 *   `bot` — опитування Telegram, планувальники, рендер звітів, бекапи.
 *           Рівно один процес.
 *   `all` — і те, і те в одному процесі. Значення за замовчуванням: так
 *           поводиться розробка й будь-який досі не переведений сервер.
 */
const ROLES = ['all', 'api', 'bot'];
const DENGA_ROLE = (() => {
  const raw = String(process.env.DENGA_ROLE ?? 'all').trim().toLowerCase();
  if (ROLES.includes(raw)) return raw;
  // Не падаємо, але й не вгадуємо: невідома роль означає «роби все», тобто
  // найбезпечніший для даних варіант — жодна частина системи не зникне мовчки.
  console.error(`[role] невідома DENGA_ROLE="${raw}". Доступні: ${ROLES.join(', ')}. Працюю як "all".`);
  return 'all';
})();
const RUNS_BOT = DENGA_ROLE === 'bot' || DENGA_ROLE === 'all';
const RUNS_API = DENGA_ROLE === 'api' || DENGA_ROLE === 'all';

/**
 * Опитування Telegram піднімається лише в тій ролі, що за нього відповідає.
 * Токен при цьому потрібен і процесу API — ним перевіряється підпис `initData`.
 */
const rawBot = botToken && RUNS_BOT ? new TelegramBot(botToken, { polling: true }) : null;

/**
 * Усе вихідне йде через одну чергу з паузою між повідомленнями: стеля Telegram
 * (~30/с) спільна на бота, і розсилка звітів без черги впирається в неї одразу,
 * а 429 у відповідь означає просто загублене повідомлення.
 */
const TELEGRAM_SEND_RATE_PER_SEC =
  Number(process.env.TELEGRAM_SEND_RATE_PER_SEC) || TELEGRAM_DEFAULT_RATE_PER_SEC;
const telegramQueue = createTelegramQueue({ ratePerSec: TELEGRAM_SEND_RATE_PER_SEC });
const bot = wrapBotWithQueue(rawBot, telegramQueue);

/**
 * Смуга масової розсилки. Звіти й нагадування йдуть сюди, щоб відповідь людині,
 * яка щойно написала боту, не стояла в черзі за всією базою.
 */
const broadcastBot = bot?.bulk ?? null;

/**
 * Малювання картки звіту — приблизно півсекунди суцільного рахунку, і в
 * головному потоці на цей час застосунок не відповідає нікому. Тому рендер
 * живе в окремому потоці; головний лишається на запитах.
 */
/**
 * Скільки потоків малюють картки.
 *
 * Один був безпечним значенням, поки бот жив у тому самому процесі, що й API:
 * кожен зайвий потік відбирав ядро в запитів. Після поділу процесів (Фаза 6)
 * бот має власний, і тримати його однопотоковим уже нема причин.
 *
 * `cpus - 1`, а не всі: одне ядро лишається процесам API, які працюють поруч
 * на тій самій машині. На одноядерному VPS виходить один потік — як і було.
 */
const REPORT_RENDER_WORKERS = Math.max(
  1,
  Number(process.env.REPORT_RENDER_WORKERS) || Math.max(1, os.cpus().length - 1),
);
const reportRenderWorkerUrl = new URL('./report-render-worker.js', import.meta.url);
const reportRenderPool = RUNS_BOT
  ? createReportRenderPool({
      spawnWorker: () => new Worker(reportRenderWorkerUrl),
      size: REPORT_RENDER_WORKERS,
      // Черга пулу мала стелю в 200 — на тисячі звітів решта просто
      // відхилялася. Тепер розбирач бере по кілька штук, тож глибока черга
      // тут потрібна лише як запобіжник, а не як робочий режим.
      maxQueued: Number(process.env.REPORT_RENDER_QUEUE) || 2000,
      fallbackRender: renderFinancialReportCardPng,
    })
  : null;

/**
 * Скільки часу дається на коректне завершення. Стеля не наша: pm2 чекає
 * `kill_timeout` (за замовчуванням 1600 мс) і шле SIGKILL. Тримаємося нижче,
 * інакше нас уб'ють посеред закриття бази — рівно те, чого ми уникаємо.
 * Піднімати є сенс лише разом із `kill_timeout` на сервері.
 */
const shutdownBudgetMs = (() => {
  const raw = Number(String(process.env.SHUTDOWN_BUDGET_MS ?? '').trim());
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_SHUTDOWN_BUDGET_MS;
  return Math.min(30000, Math.max(200, Math.round(raw)));
})();

const AUTH_HEADER_NAME = 'x-telegram-init-data';

/**
 * Скільки живе initData. Telegram видає рядок один раз на запуск міні-застосунку
 * і більше не оновлює його, тож надто короткий строк рвав би довгі сесії. Без
 * строку ж перехоплений рядок лишається ключем від акаунта назавжди — відкликати
 * його нічим, він не змінюється й не має лічильника.
 */
const INIT_DATA_MAX_AGE_SEC =
  Number(process.env.TELEGRAM_INIT_DATA_MAX_AGE_SEC) || DEFAULT_INIT_DATA_MAX_AGE_SEC;

const authMiddleware = (req, res, next) => {
  if (DEV_AUTH_BYPASS) {
    req.authUserId = process.env.DEV_AUTH_USER_ID || 'dev-user';
    next();
    return;
  }
  const parsed = verifyTelegramInitData(req.get(AUTH_HEADER_NAME), {
    botToken,
    maxAgeSec: INIT_DATA_MAX_AGE_SEC,
  });
  if (!parsed.ok) {
    // Протухлий рядок відрізняється від підробленого: перший лікується
    // перевідкриттям міні-застосунку, і клієнт має шанс це підказати.
    res.status(401).json({ error: 'Unauthorized', code: parsed.code });
    return;
  }
  req.authUserId = parsed.userId;
  req.authUsername = parsed.username ?? null;
  next();
};

const parseAmount = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
};
/**
 * Чи облік знає цю одиницю. `normalizeDenomination` усе невідоме мовчки
 * перетворює на гривню — і `EUR` записувався б як стільки ж гривень. Там, де
 * валюту передають ззовні, невідому треба відкидати, а не перейменовувати.
 */
const isKnownDenomination = (value) => DENOMINATIONS.includes(String(value ?? '').trim().toUpperCase());
/**
 * Fiat reporting currency. Use this only where a figure must land in UAH/PLN/USD
 * (reports, budgets, goals). For an account balance or a transaction amount use
 * `normalizeDenomination`, which keeps crypto assets intact.
 */
const normalizeCurrency = (value) => {
  const code = String(value ?? '').toUpperCase();
  if (code === 'PLN' || code === 'USD' || code === 'UAH') return code;
  return 'UAH';
};
/**
 * Маркер `Account: <ключ>`, яким рахунок колись їхав у примітці. Тепер рахунок
 * живе в колонці `accountKey`; маркер лише читається — від старого клієнта, що
 * ще відкритий на телефоні, — і одразу прибирається з тексту.
 */
const getAccountSlugFromNote = (note) => {
  if (typeof note !== 'string' || !note.trim()) return null;
  const m = note.match(/\bAccount:\s*([a-z0-9_]{1,48})\b/i);
  if (!m?.[1]) return null;
  return m[1].toLowerCase();
};
const stripAccountMarker = (note) =>
  (typeof note === 'string' ? note : '')
    .replace(/\bAccount:\s*[a-z0-9_]{1,48}\b/ig, '')
    .replace(/\s+/g, ' ')
    .trim();
const normalizeTxAccountKey = (value) => {
  const key = String(value ?? '').trim().toLowerCase();
  return key || null;
};
/**
 * Чи є такий рахунок і чи він ще відкритий. Закритий навмисно не проходить:
 * нова операція на нього не рухала б капітал (його залишок у капіталі вже не
 * рахується), тож тихо лягла б у статистику без рахунку.
 */
const accountExists = async (dbConn, userId, accountKey) =>
  Boolean(
    await dbConn.get(
      'SELECT 1 FROM account_portfolio WHERE user_id = ? AND account_key = ? AND closed_at IS NULL LIMIT 1',
      [userId, accountKey],
    ),
  );
/**
 * Корекція завжди пишеться під вбудованою категорією. Раніше вона могла
 * потрапити в однойменну користувацьку категорію — і тоді жоден підрахунок не
 * впізнавав її як корекцію, тож вона рахувалася звичайним доходом чи витратою.
 */
const resolveBalanceCorrectionCategoryId = () => BALANCE_CORRECTION_CATEGORY_ID;
const getCurrencyFromNote = (note) => {
  if (typeof note !== 'string') return null;
  const m = note.match(/\bCurrency:\s*([A-Za-z]{3})\b/i);
  return m?.[1] ? normalizeCurrency(m[1]) : null;
};
/**
 * Скільки знаків після коми тримає залишок. Девʼять — з запасом над найдрібнішою
 * одиницею, яку облік знає (сатоші, 8 знаків), і достатньо, щоб прибрати хвости
 * двійкового дробу: десять витрат по 0.1 і їхнє видалення лишали на рахунку
 * `8.3e-17` замість нуля, і такий пил накопичувався б з кожною операцією.
 * Округлення до сітки робить застосування й відкат точно оберненими.
 */
const BALANCE_DECIMALS = 9;

const applyAccountDelta = async (dbConn, userId, accountKey, delta) => {
  if (!accountKey || !Number.isFinite(delta) || delta === 0) return;
  // Stored exactly, with no clamping. Clamping here used to make un-applying a
  // transaction (edit/delete, multiplier -1) a non-inverse of applying it, which
  // permanently drifted debt balances. Debt overdraw is rejected up front
  // instead — see collectDebtOverdrafts.
  await dbConn.run(
    `UPDATE account_portfolio
     SET primary_amount = ROUND(primary_amount + ?, ${BALANCE_DECIMALS}),
         updatedAt = ?
     WHERE user_id = ? AND account_key = ?`,
    [delta, new Date().toISOString(), userId, accountKey]
  );
};

const getAccountRowsForEffects = async (dbConn, userId, accountKeys) => {
  const map = new Map();
  for (const key of new Set(accountKeys)) {
    if (!key) continue;
    const account = await dbConn.get(
      `SELECT account_key AS accountKey, section, debt_direction AS debtDirection,
              primary_amount AS primaryAmount, primary_currency AS primaryCurrency
       FROM account_portfolio
       WHERE user_id = ? AND account_key = ?
       LIMIT 1`,
      [userId, key]
    );
    if (account) map.set(key, account);
  }
  return map;
};

/**
 * Converts between the unit a transaction is written in and the unit an account
 * balance is kept in. Fiat pairs settle through the FX cache; a missing crypto
 * price yields null, which the callers treat as "refuse", never as zero.
 */
const buildAccountUnitConverter = async () => {
  const fx = await fetchFxRates().catch(() => FX_FALLBACK);
  const cryptoUsd = getCachedCryptoUsdPrices();
  return (amount, from, to) =>
    convertDenomination(amount, from, to, {
      fx,
      cryptoUsd,
      convertFiat: convertCurrencyServer,
    });
};

/**
 * Everything that must hold before a transaction touches balances: no debt is
 * driven below zero, and no amount lands on an account denominated in another
 * unit without a rate to settle it.
 *
 * `convert` можна передати готовим. Це не мікрооптимізація: усередині нього
 * живе `fetchFxRates()`, тобто мережевий виклик, а перевірка тепер виконується
 * під тим самим `BEGIN IMMEDIATE`, що й запис. Курс має бути отриманий **до**
 * входу в транзакцію, інакше лок на запис знову чекав би на HTTP.
 */
const checkTransactionPreconditions = async (dbConn, userId, entries, convert) => {
  const keys = entries.flatMap(({ tx }) => getTransactionAccountEffects(tx).map((e) => e.accountKey));
  const accountsByKey = await getAccountRowsForEffects(dbConn, userId, keys);
  const converter = convert ?? (await buildAccountUnitConverter());
  const mismatches = collectDenominationMismatches(entries, accountsByKey, converter);
  const netDeltas = computeNetDeltas(entries, accountsByKey, converter);
  return { mismatches, overdrafts: collectDebtOverdrafts(netDeltas, accountsByKey) };
};

/**
 * Відмова, яку обробник перетворює на 409.
 *
 * Кидається зсередини транзакції навмисно: так вона відкочується цілком, а
 * перевірка й запис лишаються одним неподільним кроком. Доки перевірка стояла
 * до `BEGIN`, два одночасні запити обидва проходили «борг не піде в мінус» і
 * обидва писали — борг ставав відʼємним попри перевірку.
 */
class TransactionRefused extends Error {
  constructor(payload) {
    super(payload.code);
    this.name = 'TransactionRefused';
    this.payload = payload;
  }
}

const DEBT_OVERDRAFT_ERROR = 'this would push a debt balance below zero';

/** Перевірка передумов під локом; кидає `TransactionRefused`, якщо щось не так. */
const assertTransactionPreconditions = async (
  dbConn,
  userId,
  entries,
  convert,
  { overdraftError = DEBT_OVERDRAFT_ERROR } = {},
) => {
  const { mismatches, overdrafts } = await checkTransactionPreconditions(dbConn, userId, entries, convert);
  if (mismatches.length > 0) {
    throw new TransactionRefused({
      status: 409,
      error: 'transaction currency does not match the account balance unit',
      code: 'ACCOUNT_DENOMINATION_MISMATCH',
      accounts: mismatches,
    });
  }
  if (overdrafts.length > 0) {
    throw new TransactionRefused({
      status: 409,
      error: overdraftError,
      code: 'DEBT_BALANCE_NEGATIVE',
      accounts: overdrafts,
    });
  }
};

/**
 * Віддає відмову клієнту, якщо це вона; решту помилок пускає далі до
 * загального обробника.
 */
const sendIfRefused = (res, error) => {
  // Відмова групи — того самого роду: перевірка під локом, що відкочує запис.
  if (error instanceof AccountGroupError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return true;
  }
  if (!(error instanceof TransactionRefused)) return false;
  const { status, ...body } = error.payload;
  res.status(status).json(body);
  return true;
};

const applyTransactionEffects = async (dbConn, userId, tx, multiplier = 1, providedConvert) => {
  const convert = providedConvert ?? (await buildAccountUnitConverter());
  for (const effect of getTransactionAccountEffects(tx)) {
    const account = await dbConn.get(
      `SELECT section, debt_direction AS debtDirection, primary_currency AS primaryCurrency
       FROM account_portfolio
       WHERE user_id = ? AND account_key = ?
       LIMIT 1`,
      [userId, effect.accountKey]
    );
    const inAccountUnit = resolveEffectDeltaInAccountUnit(effect, account, convert);
    if (!inAccountUnit.ok) {
      // Loud failure beats a corrupted balance: the endpoints check this up
      // front, so reaching here means an unchecked path needs the same guard.
      throw Object.assign(
        new Error(
          `refusing to apply ${effect.currency} to ${account?.primaryCurrency} account ${effect.accountKey}`,
        ),
        { code: 'ACCOUNT_DENOMINATION_MISMATCH', accountKey: effect.accountKey },
      );
    }
    await applyAccountDelta(
      dbConn,
      userId,
      effect.accountKey,
      resolveEffectDelta(tx, { ...effect, delta: inAccountUnit.delta }, multiplier, account),
    );
    // Записуємо, на скільки операція зрушила рахунок, щоб відкат і правка
    // зняли рівно це, а не перерахунок за курсом дня відкату. Рядок до цього
    // моменту вже вставлено чи оновлено в усіх шляхах запису; якщо ні —
    // оновлення просто нічого не зачепить і лишиться старий перерахунок.
    if (multiplier > 0 && tx?.id && tx?.type !== 'transfer' && account?.primaryCurrency) {
      await dbConn.run(
        'UPDATE transactions SET accountAmount = ?, accountCurrency = ? WHERE user_id = ? AND id = ?',
        [Math.abs(inAccountUnit.delta), String(account.primaryCurrency).toUpperCase(), userId, tx.id],
      );
    }
  }
  // Суми у валютах звіту — тут же, бо сюди приходить кожен запис, з рахунком
  // чи без. Ті, що не знайшли курсу дня, добере `backfillFiatAmounts`.
  if (multiplier > 0) await stampFiatAmounts(dbConn, userId, tx);
};
const getAccountsByKeys = async (dbConn, userId, keys) => {
  const unique = Array.from(
    new Set(
      (keys || [])
        .map((value) => String(value ?? '').trim().toLowerCase())
        .filter(Boolean)
    )
  );
  if (unique.length === 0) return new Map();
  const placeholders = unique.map(() => '?').join(', ');
  const rows = await dbConn.all(
    `SELECT account_key AS accountKey, primary_currency AS primaryCurrency,
            section, debt_direction AS debtDirection, closed_at AS closedAt
     FROM account_portfolio
     WHERE user_id = ? AND account_key IN (${placeholders})`,
    [userId, ...unique]
  );
  return new Map(
    (Array.isArray(rows) ? rows : []).map((row) => [
      String(row.accountKey ?? '').trim().toLowerCase(),
      {
        accountKey: String(row.accountKey ?? '').trim().toLowerCase(),
        // Denomination, not fiat currency: a crypto account is counted in its asset.
        primaryCurrency: normalizeDenomination(row.primaryCurrency),
        // Потрібні, щоб назвати переказ із боргом поверненням чи позикою.
        section: row.section,
        debtDirection: row.debtDirection,
        // Закритий рахунок нових операцій не приймає — але вже записані
        // лишаються його, тож рядок тут потрібен з усіма своїми полями.
        closedAt: row.closedAt ?? null,
      },
    ])
  );
};
const FX_CACHE_TTL_MS = 10 * 60 * 1000;
const FX_FALLBACK = {
  base: 'USD',
  rates: { USD: 1, PLN: 3.95, UAH: 39.0 },
  updatedAt: new Date(0).toISOString(),
  source: 'fallback',
};
let fxCache = null;
let fxCacheFetchedAt = 0;
const CRYPTO_CACHE_TTL_MS = 2 * 60 * 1000;
let cryptoCache = null;
let cryptoCacheFetchedAt = 0;
const CRYPTO_HISTORY_CACHE_TTL_MS = 15 * 60 * 1000;
let cryptoHistoryCache = null;
let cryptoHistoryFetchedAt = 0;

const COINGECKO_ID_TO_SYMBOL = {
  bitcoin: 'BTC',
  ethereum: 'ETH',
  solana: 'SOL',
  'the-open-network': 'TON',
  tether: 'USDT',
};
const COINGECKO_CHART_IDS = Object.keys(COINGECKO_ID_TO_SYMBOL);

const fetchOneCoinMarketChartUsd = async (coinId) => {
  const res = await fetch(
    `https://api.coingecko.com/api/v3/coins/${encodeURIComponent(coinId)}/market_chart?vs_currency=usd&days=31`,
    { headers: { accept: 'application/json' } }
  );
  if (!res.ok) throw new Error(`chart ${coinId} ${res.status}`);
  const data = await res.json();
  const selected = selectMonthStartAndLatestPrices(data?.prices);
  if (!selected) throw new Error(`no prices ${coinId}`);
  return selected;
};

const fetchCryptoUsdHistory = async () => {
  const nowMs = Date.now();
  if (cryptoHistoryCache && nowMs - cryptoHistoryFetchedAt < CRYPTO_HISTORY_CACHE_TTL_MS) {
    return { ...cryptoHistoryCache, ok: true, source: 'cache' };
  }
  try {
    const charts = await Promise.all(
      COINGECKO_CHART_IDS.map((id) => fetchOneCoinMarketChartUsd(id).then((r) => ({ id, ...r })))
    );
    const pricesMonthStart = {};
    const pricesNow = {};
    for (const row of charts) {
      const sym = COINGECKO_ID_TO_SYMBOL[row.id];
      if (sym) {
        pricesMonthStart[sym] = row.monthStart;
        pricesNow[sym] = row.now;
      }
    }
    const symbols = Object.values(COINGECKO_ID_TO_SYMBOL);
    const allOk = symbols.every(
      (s) =>
        Number.isFinite(pricesMonthStart[s]) &&
        pricesMonthStart[s] > 0 &&
        Number.isFinite(pricesNow[s]) &&
        pricesNow[s] > 0
    );
    if (!allOk) throw new Error('incomplete history');
    cryptoHistoryCache = {
      pricesMonthStart,
      pricesNow,
      updatedAt: new Date().toISOString(),
    };
    cryptoHistoryFetchedAt = nowMs;
    return { ...cryptoHistoryCache, ok: true, source: 'live' };
  } catch (e) {
    if (cryptoHistoryCache) {
      return { ...cryptoHistoryCache, ok: true, source: 'cache' };
    }
    return {
      ok: false,
      pricesMonthStart: {},
      pricesNow: {},
      updatedAt: new Date(0).toISOString(),
      source: 'unavailable',
    };
  }
};
/** Same math as src/utils/currency.ts — for server-side budget / FX logic */
const convertCurrencyServer = (amount, from, to, fxPayload) => {
  const fromC = normalizeCurrency(from);
  const toC = normalizeCurrency(to);
  if (!Number.isFinite(amount)) return 0;
  if (fromC === toC) return amount;
  const rates = fxPayload?.rates ?? FX_FALLBACK.rates;
  const fromRate = rates[fromC] ?? FX_FALLBACK.rates[fromC];
  const toRate = rates[toC] ?? FX_FALLBACK.rates[toC];
  if (!Number.isFinite(fromRate) || fromRate <= 0 || !Number.isFinite(toRate) || toRate <= 0) return amount;
  return (amount / fromRate) * toRate;
};

const FX_CACHE_KEY = 'fx_rates';

/**
 * Курс валют із трирівневим кешем: памʼять процесу → спільна таблиця → мережа.
 *
 * Середній рівень зʼявився заради кластера. Доки кеш жив лише в памʼяті, кожна
 * копія API ходила до `open.er-api.com` самостійно — на чотирьох воркерах це
 * учетверо більше звернень до чужого безкоштовного сервісу за тим самим
 * числом. Тепер той, хто оновив курс першим, ділиться ним через `app_cache`,
 * і решта бере готове.
 */
const fetchFxRates = async () => {
  const now = Date.now();
  if (fxCache && now - fxCacheFetchedAt < FX_CACHE_TTL_MS) {
    return { ...fxCache, source: 'cache' };
  }

  // Інший процес міг оновити курс лічені секунди тому.
  const shared = await readAppCache(FX_CACHE_KEY);
  const sharedAt = shared?.updatedAt ? Date.parse(shared.updatedAt) : NaN;
  if (shared?.rates && Number.isFinite(sharedAt) && now - sharedAt < FX_CACHE_TTL_MS) {
    fxCache = { ...shared, source: 'cache' };
    fxCacheFetchedAt = now;
    void recordTodayRates({ fiat: fxCache.rates });
    return fxCache;
  }

  try {
    const res = await fetch('https://open.er-api.com/v6/latest/USD');
    if (!res.ok) throw new Error(`fx status ${res.status}`);
    const data = await res.json();
    const rates = {
      USD: Number(data?.rates?.USD ?? 1),
      PLN: Number(data?.rates?.PLN ?? NaN),
      UAH: Number(data?.rates?.UAH ?? NaN),
    };
    if (!Number.isFinite(rates.PLN) || rates.PLN <= 0 || !Number.isFinite(rates.UAH) || rates.UAH <= 0) {
      throw new Error('invalid fx payload');
    }
    fxCache = {
      base: 'USD',
      rates,
      updatedAt: new Date().toISOString(),
      source: 'live',
    };
    fxCacheFetchedAt = now;
    // Ділимося з рештою процесів. Збій запису тут нічого не ламає: у себе курс
    // уже є, сусіди просто сходять по нього самі.
    await writeAppCache(FX_CACHE_KEY, fxCache);
    void recordTodayRates({ fiat: rates });
    return fxCache;
  } catch {
    if (fxCache) return { ...fxCache, source: 'cache' };
    // Свого кешу немає, але спільний міг лишитися з минулого разу — навіть
    // застарілий курс кращий за запасний список, зашитий у код.
    if (shared?.rates) return { ...shared, source: 'cache' };
    return FX_FALLBACK;
  }
};
/** Останні відомі ціни переживають перезапуск процесу. */
const readAppCache = async (key) => {
  try {
    const row = await db.get('SELECT value FROM app_cache WHERE key = ?', [key]);
    return row?.value ? JSON.parse(row.value) : null;
  } catch {
    return null;
  }
};

const writeAppCache = async (key, value) => {
  try {
    await db.run(
      `INSERT INTO app_cache (key, value, updatedAt) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updatedAt = excluded.updatedAt`,
      [key, JSON.stringify(value), new Date().toISOString()],
    );
  } catch {
    /* кеш — не критичні дані, збій запису нічого не ламає */
  }
};

// --- Курс дня для статистики (див. fx-history.js) ---

const todayUtcDay = () => new Date().toISOString().slice(0, 10);

/** Що вже записано за сьогодні цим процесом — щоб не писати на кожен запит. */
const recordedRatesDay = { fiat: '', crypto: '' };

/**
 * Сьогоднішній курс у `fx_daily`. Перший знімок дня лишається: курс дня має
 * бути одним, а не «останнім, який хтось побачив», інакше операції одного дня
 * отримували б різні суми залежно від години.
 */
const recordTodayRates = async ({ fiat = null, crypto = null } = {}) => {
  const day = todayUtcDay();
  const now = new Date().toISOString();
  // Кожен запис — у черзі транзакцій, і позначка «записано» ставиться лише
  // після її COMMIT. Голий `db.run` посеред чужого `BEGIN` зникав би з його
  // відкатом, а позначка лишалась би — і до перезапуску процес більше не
  // пробував би, а сьогоднішні операції брали б курс сусіднього дня.
  //
  // Сюди не чекають (`void` у викликачів), тож навіть виклик зсередини чиєїсь
  // транзакції просто стане в чергу за нею, а не заблокує її.
  try {
    if (fiat && recordedRatesDay.fiat !== day) {
      const usdUah = Number(fiat.UAH);
      const usdPln = Number(fiat.PLN);
      if (usdUah > 0 && usdPln > 0) {
        await withTransaction(db, (tx) =>
          tx.run(
            `INSERT INTO fx_daily (day, usd_uah, usd_pln, source, updated_at) VALUES (?, ?, ?, 'live', ?)
             ON CONFLICT(day) DO UPDATE SET
               usd_uah = COALESCE(fx_daily.usd_uah, excluded.usd_uah),
               usd_pln = COALESCE(fx_daily.usd_pln, excluded.usd_pln)`,
            [day, usdUah, usdPln, now],
          ),
        );
        recordedRatesDay.fiat = day;
      }
    }
    if (crypto && recordedRatesDay.crypto !== day) {
      await withTransaction(db, (tx) =>
        tx.run(
          `INSERT INTO fx_daily (day, crypto_json, source, updated_at) VALUES (?, ?, 'live', ?)
           ON CONFLICT(day) DO UPDATE SET crypto_json = COALESCE(fx_daily.crypto_json, excluded.crypto_json)`,
          [day, JSON.stringify(crypto), now],
        ),
      );
      recordedRatesDay.crypto = day;
    }
  } catch (error) {
    // Без знімка операція лишиться без сум дня й перерахується на льоту, а
    // добір нижче дозаповнить її пізніше. Ламати через це запис не можна.
    console.error('[fx-daily] could not record today rates:', error?.message ?? error);
  }
};

const parseCryptoJson = (raw) => {
  try {
    const parsed = JSON.parse(String(raw ?? ''));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

/**
 * На скільки днів назад можна взяти курс, якщо точного дня немає. Покриває
 * межу доби (операція датується днем людини, а курс записується днем за UTC —
 * після півночі у Варшаві це ще «вчора») і вихідні, коли курс не змінюється.
 */
const FX_DAY_LOOKBACK = 4;

/**
 * Курси дня. Ціни крипти за минулі дні часто невідомі (знімки почалися
 * пізніше), тож для них береться найближчий відомий день, а без жодного — ціни
 * з кешу.
 *
 * @param exact лише точний день — для добору, який краще спитає НБУ саме про
 *   цей день, ніж візьме сусідній.
 */
const readFxDay = async (dbConn, day, { exact = false } = {}) => {
  const row = exact
    ? await dbConn.get('SELECT day, usd_uah, usd_pln, crypto_json FROM fx_daily WHERE day = ? LIMIT 1', [day])
    : await dbConn.get(
        `SELECT day, usd_uah, usd_pln, crypto_json FROM fx_daily
         WHERE day <= ? AND usd_uah > 0 AND usd_pln > 0
           AND julianday(?) - julianday(day) <= ?
         ORDER BY day DESC LIMIT 1`,
        [day, day, FX_DAY_LOOKBACK],
      );
  if (!(Number(row?.usd_uah) > 0) || !(Number(row?.usd_pln) > 0)) return null;
  let crypto = parseCryptoJson(row.crypto_json);
  if (!crypto) {
    const nearest = await dbConn.get(
      `SELECT crypto_json FROM fx_daily WHERE crypto_json IS NOT NULL
       ORDER BY ABS(julianday(day) - julianday(?)) LIMIT 1`,
      [day],
    );
    crypto = parseCryptoJson(nearest?.crypto_json) ?? getCachedCryptoUsdPrices();
  }
  return { usdUah: Number(row.usd_uah), usdPln: Number(row.usd_pln), crypto };
};

/**
 * Суми операції в UAH/PLN/USD за курсом її дня — один раз, при записі. Рядок
 * з уже заповненими сумами не чіпається: правка, що змінює суму, валюту чи
 * дату, спершу їх очищає (див. PATCH).
 */
const stampFiatAmounts = async (dbConn, userId, tx) => {
  const day = transactionDay(tx?.date);
  if (!tx?.id || !day) return;
  const rates = await readFxDay(dbConn, day);
  const amounts = rates ? fiatAmountsAt(tx.amount, tx.currency, rates) : null;
  if (!amounts) return;
  await dbConn.run(
    `UPDATE transactions SET amountUah = ?, amountPln = ?, amountUsd = ?
     WHERE user_id = ? AND id = ? AND amountUsd IS NULL`,
    [amounts.amountUah, amounts.amountPln, amounts.amountUsd, userId, tx.id],
  );
};

/** Курс НБУ на минулий день; `null` — мережа чи НБУ не відповіли. */
const fetchNbuDayRates = async (day) => {
  try {
    const res = await fetch(nbuRatesUrl(day), { headers: { accept: 'application/json' } });
    if (!res.ok) return null;
    return nbuDayRates(await res.json());
  } catch {
    return null;
  }
};

const FIAT_BACKFILL_DAYS_PER_TICK = 40;
let fiatBackfillRunning = false;

/**
 * Дозаповнення сум дня для операцій, які їх не мають: старих, записаних до
 * цієї зміни, і тих, що записалися, коли курсу дня ще не було. Курс минулого
 * дня береться з НБУ й лишається в `fx_daily`, тож кожен день питається один
 * раз. Майбутні дати не чіпаються — курсу на них ще немає.
 */
const backfillFiatAmounts = async () => {
  if (fiatBackfillRunning) return { days: 0, stamped: 0 };
  fiatBackfillRunning = true;
  let stamped = 0;
  let daysDone = 0;
  try {
    const today = todayUtcDay();
    const days = await db.all(
      `SELECT DISTINCT substr(date, 1, 10) AS day FROM transactions
       WHERE amountUsd IS NULL AND substr(date, 1, 10) <= ?
       ORDER BY day DESC LIMIT ?`,
      [today, FIAT_BACKFILL_DAYS_PER_TICK],
    );
    for (const { day } of days ?? []) {
      if (!transactionDay(day)) continue;
      // Точний день — з НБУ; сусідній — лише якщо НБУ не відповів.
      // Мережа — до транзакції: тримати лок запису на відповіді НБУ не можна.
      const exact = await readFxDay(db, day, { exact: true });
      const nbu = exact ? null : await fetchNbuDayRates(day);
      // Курс дня й суми операцій цього дня — одним кроком у черзі транзакцій:
      // голий запис посеред чужого `BEGIN` зник би з його відкатом.
      stamped += await withTransaction(db, async (tx) => {
        if (nbu) {
          await tx.run(
            `INSERT INTO fx_daily (day, usd_uah, usd_pln, source, updated_at) VALUES (?, ?, ?, 'nbu', ?)
             ON CONFLICT(day) DO UPDATE SET
               usd_uah = COALESCE(fx_daily.usd_uah, excluded.usd_uah),
               usd_pln = COALESCE(fx_daily.usd_pln, excluded.usd_pln)`,
            [day, nbu.usdUah, nbu.usdPln, new Date().toISOString()],
          );
        }
        const rates = exact ?? (await readFxDay(tx, day));
        if (!rates) return 0;
        const rows = await tx.all(
          `SELECT id, amount, currency FROM transactions
           WHERE amountUsd IS NULL AND substr(date, 1, 10) = ?`,
          [day],
        );
        let changed = 0;
        for (const row of rows ?? []) {
          const amounts = fiatAmountsAt(row.amount, row.currency, rates);
          if (!amounts) continue;
          const result = await tx.run(
            'UPDATE transactions SET amountUah = ?, amountPln = ?, amountUsd = ? WHERE id = ? AND amountUsd IS NULL',
            [amounts.amountUah, amounts.amountPln, amounts.amountUsd, row.id],
          );
          changed += result?.changes ?? 0;
        }
        return changed;
      });
      daysDone += 1;
    }
  } finally {
    fiatBackfillRunning = false;
  }
  return { days: daysDone, stamped };
};

/**
 * Сума операції у фіатній валюті звіту: записана за курсом її дня, а якщо її
 * ще немає — перерахунок за сьогоднішнім курсом, як було досі.
 */
const transactionAmountIn = (tx, fiat, fxPayload, cryptoUsd) =>
  stampedAmount(tx, normalizeCurrency(fiat))
  ?? convertAmountServer(Number(tx?.amount) || 0, tx?.currency, fiat, fxPayload, cryptoUsd);

const CRYPTO_PRICES_CACHE_KEY = 'crypto_usd_prices';

const fetchCryptoUsdPrices = async () => {
  const now = Date.now();
  if (cryptoCache && now - cryptoCacheFetchedAt < CRYPTO_CACHE_TTL_MS) {
    return { ...cryptoCache, source: 'cache' };
  }

  // Спільний кеш перевіряється **до** мережі, а не лише при збої: інакше кожна
  // копія API ходила б до CoinGecko самостійно, а там безкоштовний ліміт на
  // адресу — і чотири воркери вичерпали б його вчетверо швидше за одного.
  const shared = await readAppCache(CRYPTO_PRICES_CACHE_KEY);
  const sharedAt = shared?.updatedAt ? Date.parse(shared.updatedAt) : NaN;
  if (shared?.prices && Number.isFinite(sharedAt) && now - sharedAt < CRYPTO_CACHE_TTL_MS) {
    cryptoCache = { ...shared, source: 'cache' };
    cryptoCacheFetchedAt = now;
    void recordTodayRates({ crypto: cryptoCache.prices });
    return cryptoCache;
  }

  try {
    const ids = ['bitcoin', 'ethereum', 'solana', 'the-open-network', 'tether'];
    const res = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${ids.join(',')}&vs_currencies=usd`,
      { headers: { accept: 'application/json' } }
    );
    if (!res.ok) throw new Error(`crypto status ${res.status}`);
    const data = await res.json();
    const prices = {
      BTC: Number(data?.bitcoin?.usd ?? NaN),
      ETH: Number(data?.ethereum?.usd ?? NaN),
      SOL: Number(data?.solana?.usd ?? NaN),
      TON: Number(data?.['the-open-network']?.usd ?? NaN),
      USDT: Number(data?.tether?.usd ?? NaN),
    };
    const allValid = Object.values(prices).every((n) => Number.isFinite(n) && n > 0);
    if (!allValid) throw new Error('invalid crypto payload');
    cryptoCache = {
      prices,
      updatedAt: new Date().toISOString(),
      source: 'live',
    };
    cryptoCacheFetchedAt = now;
    void writeAppCache(CRYPTO_PRICES_CACHE_KEY, cryptoCache);
    void recordTodayRates({ crypto: prices });
    return cryptoCache;
  } catch {
    if (cryptoCache) return { ...cryptoCache, source: 'cache' };
    // Спільний кеш уже прочитано вище; тут він міг бути застарілим, але
    // застаріла ціна все одно краща за жодної.
    if (shared?.prices) {
      cryptoCache = shared;
      cryptoCacheFetchedAt = now;
      return { ...shared, source: 'cache' };
    }
    // Порожньо, а не нулі: ціна 0 для клієнта виглядала б як справжня і
    // оцінювала б позицію в нуль. Невідома ціна має лишатися невідомою —
    // застосунок показує «—» замість вигаданої суми.
    return {
      prices: {},
      updatedAt: new Date(0).toISOString(),
      source: 'fallback',
    };
  }
};
/**
 * Last known crypto USD prices without awaiting a fetch, so the synchronous
 * report/budget helpers can value crypto-denominated amounts. Refreshed by
 * fetchCryptoUsdPrices on its own cadence.
 */
const getCachedCryptoUsdPrices = () => cryptoCache?.prices ?? null;

/**
 * Converts a transaction amount, whatever it is denominated in, into a fiat
 * reporting currency.
 *
 * A crypto amount whose price is unknown contributes 0 rather than being passed
 * through as if 1 token equalled 1 hryvnia — an omitted figure beats an invented
 * one in a report.
 */
const convertAmountServer = (amount, fromDenomination, toFiat, fxPayload, cryptoUsd) => {
  const value = Number(amount);
  if (!Number.isFinite(value)) return 0;
  const from = normalizeDenomination(fromDenomination);
  const to = normalizeCurrency(toFiat);
  if (!isCryptoDenomination(from)) return convertCurrencyServer(value, from, to, fxPayload);
  const converted = convertDenomination(value, from, to, {
    fx: fxPayload,
    cryptoUsd: cryptoUsd ?? getCachedCryptoUsdPrices(),
    convertFiat: convertCurrencyServer,
  });
  return converted === null ? 0 : converted;
};

const buildSubscriptionChargeNote = (subscription) => {
  const base = typeof subscription.note === 'string' ? subscription.note.trim() : '';
  const suffix = `Subscription: ${subscription.name}`;
  if (!base) return suffix;
  if (base.toLowerCase().includes('subscription:')) return base;
  return `${base} • ${suffix}`;
};

// --- Підписка, яку списав і сервер, і банк (див. subscription-match.js) ---

/** Що списано за підпискою і який запис представляє це в обліку. */
const insertSubscriptionCharge = (
  dbConn,
  { userId, subscriptionId, chargeDate, name, amount, currency, categoryId, source, transactionId, bankInboxId = null },
) =>
  dbConn.run(
    `INSERT INTO subscription_charges
       (id, user_id, subscription_id, charge_date, name, amount, currency, category_id, source, transaction_id, bank_inbox_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      uuidv4(),
      userId,
      subscriptionId,
      chargeDate,
      name,
      amount,
      currency,
      categoryId,
      source,
      transactionId,
      bankInboxId,
      new Date().toISOString(),
    ],
  );

/**
 * Автосписання, яке підтверджує щойно отримана операція з банку. Лише пошук —
 * саме зведення робить `settleSubscriptionCharge` під локом.
 */
const findAutopayForBankOperation = async (userId, bankOp, convert) => {
  const [from, to] = matchWindow(bankOp.day);
  const rows = await db.all(
    `SELECT id, name, amount, currency, category_id AS categoryId, charge_date AS chargeDate
     FROM subscription_charges
     WHERE user_id = ? AND source = 'autopay' AND charge_date >= ? AND charge_date <= ?`,
    [userId, from, to],
  );
  return findChargeForBankOperation(bankOp, rows ?? [], convert);
};

/**
 * Операції з банку за ці дні, які ще не оплатили жодної підписки. Перекази
 * між своїми картками сюди не потрапляють: це вже не витрати.
 */
const loadUnmatchedBankExpenses = async (dbConn, userId, from, to) => {
  const rows = await dbConn.all(
    `SELECT b.id, b.merchant, b.amount, b.currency, b.transaction_id AS transactionId, t.date
     FROM bank_inbox b
     JOIN transactions t ON t.user_id = b.user_id AND t.id = b.transaction_id
     WHERE b.user_id = ? AND b.type = 'expense' AND b.paired_with IS NULL AND t.type = 'expense'
       AND t.date >= ? AND t.date < ?
       AND NOT EXISTS (
         SELECT 1 FROM subscription_charges c WHERE c.user_id = b.user_id AND c.bank_inbox_id = b.id
       )`,
    [userId, from, shiftDay(to, 1)],
  );
  return (rows ?? []).map((row) => ({ ...row, day: String(row.date).slice(0, 10) }));
};

/**
 * Прибирає автосписання, яке підтвердила операція з банку, і відтепер вважає
 * списанням підписки саму операцію.
 *
 * Відмова (борг пішов би в мінус, немає курсу) лишає обидва записи: краще
 * зайва витрата, яку видно й можна прибрати, ніж зламаний баланс. З тієї ж
 * причини будь-яка інша помилка тут не валить уже записану операцію з банку.
 */
const settleSubscriptionCharge = async (userId, chargeId, { cardId, transactionId }, convert) => {
  try {
    return await withTransaction(db, async (tx) => {
      // Інша операція з банку могла звести це списання, поки ми шукали.
      const charge = await tx.get(
        `SELECT * FROM subscription_charges WHERE user_id = ? AND id = ? AND source = 'autopay' LIMIT 1`,
        [userId, chargeId],
      );
      if (!charge) return null;
      // Автосписання людина могла вже прибрати сама — тоді лише фіксуємо, що
      // списання тепер представляє операція з банку.
      const autopay = charge.transaction_id
        ? await tx.get('SELECT * FROM transactions WHERE user_id = ? AND id = ? LIMIT 1', [userId, charge.transaction_id])
        : null;
      if (autopay) {
        await assertTransactionPreconditions(tx, userId, [{ tx: autopay, multiplier: -1 }], convert);
        await applyTransactionEffects(tx, userId, autopay, -1, convert);
        await tx.run('DELETE FROM transactions WHERE user_id = ? AND id = ?', [userId, autopay.id]);
      }
      await tx.run(
        `UPDATE subscription_charges SET source = 'bank', transaction_id = ?, bank_inbox_id = ? WHERE id = ?`,
        [transactionId, cardId, charge.id],
      );
      return { name: String(charge.name), chargeDate: String(charge.charge_date), removed: Boolean(autopay) };
    });
  } catch (error) {
    if (error instanceof TransactionRefused) return null;
    console.error('[subscriptions] не вдалося звести автосписання з банком', error?.message || error);
    return null;
  }
};

const describeSettledSubscription = ({ name, chargeDate, removed }) => {
  const [, month, day] = chargeDate.split('-');
  return removed
    ? `🔁 Це підписка «${name}»: автосписання від ${day}.${month} прибрано, щоб не рахувати двічі`
    : `🔁 Це підписка «${name}»`;
};

/**
 * Автосписання підписок, що дозріли.
 *
 * Три речі тут навмисні й важливі.
 *
 * Вибірка `dueSubs` живе **всередині** транзакції. Доки вона стояла до
 * `BEGIN`, два одночасні виклики (годинний такт і запит із застосунку) читали
 * той самий рядок як «ще не списаний» і списували підписку двічі. Додатково
 * `UPDATE` перевіряє, що `nextChargeDate` не змінився з моменту читання: якщо
 * інший процес устиг раніше, ми нічого не робимо.
 *
 * Повідомлення й перевірка бюджету винесені в `afterCommit`. Раніше
 * `bot.sendMessage()` викликався просто в тілі транзакції — а він чекає слота
 * в черзі з лімітом 25/с, і весь цей час ексклюзивний лок на запис тримав усю
 * базу.
 *
 * Списання, яке банк уже приніс операцією (картка підключена до Denga, і банк
 * зняв гроші на день-два раніше за дату в підписці), не записується вдруге:
 * підписку вже представляє операція з банку. Зворотний випадок — банк
 * прийшов пізніше — зводить `settleSubscriptionCharge`.
 */
const runSubscriptionAutopayForUser = async (userId) => {
  const today = new Date();
  const todayIso = toIsoDate(today);
  if (!todayIso) return;

  // Дешева перевірка поза транзакцією: у переважній більшості викликів
  // списувати нема чого, і брати заради цього лок на запис не варто.
  const pending = await db.get(
    'SELECT 1 AS due FROM subscriptions WHERE user_id = ? AND active = 1 AND nextChargeDate <= ? LIMIT 1',
    [userId, todayIso]
  );
  if (!pending) return;

  // Курс — до локу: усередині живе мережевий виклик.
  const convert = await buildAccountUnitConverter();

  await withTransaction(db, async (tx, afterCommit) => {
    const dueSubs = await tx.all(
      `SELECT id, name, amount, currency, categoryId, cycle, nextChargeDate, note, account_key AS accountKey
       FROM subscriptions
       WHERE user_id = ? AND active = 1 AND nextChargeDate <= ?
       ORDER BY nextChargeDate ASC`,
      [userId, todayIso]
    );
    if (!Array.isArray(dueSubs) || dueSubs.length === 0) return;

    const earliestDue = dueSubs.map((sub) => String(sub.nextChargeDate ?? '')).find((d) => parseIsoDate(d)) ?? todayIso;
    const bankOps = await loadUnmatchedBankExpenses(tx, userId, matchWindow(earliestDue)[0], matchWindow(todayIso)[1]);

    const notifications = [];
    const budgetChecks = new Set();

    for (const sub of dueSubs) {
      const amount = Number(sub.amount);
      const cycle = sub.cycle === 'yearly' ? 'yearly' : 'monthly';
      const subCurrency = normalizeCurrency(sub.currency);
      const chargedFrom = String(sub.nextChargeDate ?? '');
      const due = parseIsoDate(chargedFrom);
      if (!due || !Number.isFinite(amount) || amount <= 0) continue;

      const charges = [];
      let nextDue = due;
      let safetyCounter = 0;
      while (toIsoDate(nextDue) <= todayIso) {
        charges.push(toIsoDate(nextDue));
        nextDue = addSubscriptionCycle(nextDue, cycle);
        safetyCounter += 1;
        if (safetyCounter > 120) break;
      }
      if (charges.length === 0) continue;

      // Оптимістична охорона: рядок беремо лише якщо його ще ніхто не зрушив.
      // `changes === 0` означає, що паралельний виклик уже списав цю підписку.
      const claimed = await tx.run(
        'UPDATE subscriptions SET nextChargeDate = ?, updatedAt = ? WHERE user_id = ? AND id = ? AND nextChargeDate = ?',
        [toIsoDate(nextDue), new Date().toISOString(), userId, sub.id, chargedFrom]
      );
      if (!claimed?.changes) continue;

      for (const chargeDay of charges) {
        const subCategoryId = typeof sub.categoryId === 'string' && sub.categoryId.trim()
          ? sub.categoryId
          : 'other_expense';
        const snapshot = {
          userId,
          subscriptionId: sub.id,
          chargeDate: chargeDay,
          name: sub.name,
          amount,
          currency: subCurrency,
          categoryId: subCategoryId,
        };

        // Банк уже приніс це списання операцією — друга витрата була б дублем.
        const paidByBank = findBankOperationForCharge(
          { name: sub.name, amount, currency: subCurrency, chargeDate: chargeDay },
          bankOps,
          convert,
        );
        if (paidByBank) {
          bankOps.splice(bankOps.indexOf(paidByBank), 1);
          await insertSubscriptionCharge(tx, {
            ...snapshot,
            source: 'bank',
            transactionId: paidByBank.transactionId,
            bankInboxId: paidByBank.id,
          });
          notifications.push(`🔁 ${sub.name} · підписка вже є в обліку з банку — автосписання не дублюю`);
          continue;
        }

        // Без рахунку списання лише записується, баланс не рухає.
        const note = buildSubscriptionChargeNote(sub);
        const charge = {
          id: uuidv4(),
          user_id: userId,
          amount,
          currency: subCurrency,
          categoryId: subCategoryId,
          type: 'expense',
          date: `${chargeDay}T12:00:00.000Z`,
          note: note || undefined,
          accountKey: normalizeTxAccountKey(sub.accountKey),
        };
        await tx.run(
          'INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date, note, accountKey) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [charge.id, charge.user_id, charge.amount, charge.currency, charge.categoryId, charge.type, charge.date, charge.note ?? null, charge.accountKey]
        );
        await insertSubscriptionCharge(tx, { ...snapshot, source: 'autopay', transactionId: charge.id });
        try {
          await applyTransactionEffects(tx, userId, charge, 1, convert);
        } catch (e) {
          // A subscription pinned to an account held in another unit must not
          // corrupt that balance — nor stop the remaining subscriptions. The
          // charge is still recorded; only the balance is left untouched.
          if (e?.code !== 'ACCOUNT_DENOMINATION_MISMATCH') throw e;
          console.error('[subscriptions] autopay skipped balance update:', e.message);
        }
        notifications.push(
          `${CATEGORY_EMOJI[subCategoryId] ?? '💳'} ${sub.name} −${Number(amount).toLocaleString('uk-UA', { maximumFractionDigits: 2 })} ${charge.currency} · підписка`
        );
        budgetChecks.add(subCategoryId);
      }
    }

    if (notifications.length === 0 && budgetChecks.size === 0) return;

    // Повідомлення про списання лягають у ту саму транзакцію, що й самі
    // списання. Тобто «гроші зняті, але людину не попередили» більше не
    // окремий стан: або є і те, і те, або нічого.
    if (notifications.length > 0) {
      const chatRow = await tx.get('SELECT chat_id AS chatId FROM users WHERE telegram_id = ? LIMIT 1', [Number(userId)]);
      const cid = Number(chatRow?.chatId);
      if (Number.isFinite(cid) && cid > 0) {
        for (const text of notifications) {
          await enqueueOutbox(tx, { chatId: cid, text });
        }
      }
    }

    // Перевірка бюджету читає історію витрат — це не має тримати лок.
    afterCommit(async () => {
      for (const categoryId of budgetChecks) {
        await checkBudgetThresholdsAfterExpense(userId, categoryId);
      }
    });
  });
};
const plannerDayKey = (userId, day) => `${userId}:${day}`;
const plannerDayFromStored = (userId, storedDay) => {
  const prefix = `${userId}:`;
  return String(storedDay).startsWith(prefix) ? String(storedDay).slice(prefix.length) : String(storedDay);
};
const scopedTemplateKey = (userId, normalizedKey) => `${userId}::${normalizedKey}`;
const DEFAULT_BOT_TIMEZONE = (() => {
  const configured = String(process.env.BOT_DEFAULT_TIMEZONE || '').trim();
  if (configured) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: configured }).format(new Date());
      return configured;
    } catch {
      // ignore invalid timezone in env
    }
  }
  return 'Europe/Warsaw';
})();
const normalizeTimeZone = (value) => {
  const raw = String(value || '').trim();
  if (!raw) return DEFAULT_BOT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: raw }).format(new Date());
    return raw;
  } catch {
    return DEFAULT_BOT_TIMEZONE;
  }
};
const formatLocalWeekday = (iso, timeZone = DEFAULT_BOT_TIMEZONE) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', { timeZone: normalizeTimeZone(timeZone), weekday: 'short' }).format(d).toLowerCase();
};
const shiftIsoDay = (day, deltaDays) => {
  const d = new Date(`${day}T12:00:00.000Z`);
  if (Number.isNaN(d.getTime())) return day;
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return d.toISOString().slice(0, 10);
};
const getMonthDaySet = (todayDay) => {
  const [y, m] = String(todayDay).split('-');
  if (!y || !m) return new Set([todayDay]);
  const firstDay = `${y}-${m}-01`;
  const set = new Set();
  let cur = firstDay;
  while (cur <= todayDay) {
    set.add(cur);
    cur = shiftIsoDay(cur, 1);
  }
  return set;
};
const getPreviousFullMonthDaySet = (todayDay) => {
  const [yRaw, mRaw] = String(todayDay).split('-');
  const y = Number(yRaw);
  const m = Number(mRaw);
  if (!Number.isFinite(y) || !Number.isFinite(m)) return getMonthDaySet(todayDay);
  const pad = (n) => String(n).padStart(2, '0');
  const currentMonthFirst = `${y}-${pad(m)}-01`;
  const previousMonthLast = shiftIsoDay(currentMonthFirst, -1);
  const [pyRaw, pmRaw] = previousMonthLast.split('-');
  const py = Number(pyRaw);
  const pm = Number(pmRaw);
  if (!Number.isFinite(py) || !Number.isFinite(pm)) return getMonthDaySet(todayDay);
  const previousMonthFirst = `${py}-${pad(pm)}-01`;
  const set = new Set();
  let cur = previousMonthFirst;
  while (cur <= previousMonthLast) {
    set.add(cur);
    cur = shiftIsoDay(cur, 1);
  }
  return set;
};
const formatDatePartsForZone = (iso, timeZone = DEFAULT_BOT_TIMEZONE) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: normalizeTimeZone(timeZone),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const map = Object.fromEntries(parts.filter((p) => p.type !== 'literal').map((p) => [p.type, p.value]));
  if (!map.year || !map.month || !map.day || !map.hour || !map.minute) return null;
  return {
    day: `${map.year}-${map.month}-${map.day}`,
    time: `${map.hour}:${map.minute}`,
  };
};
const parseTimeFromIso = (iso, timeZone = DEFAULT_BOT_TIMEZONE) => {
  const parts = formatDatePartsForZone(iso, timeZone);
  return parts?.time ?? '';
};
const dayFromIsoInZone = (iso, timeZone = DEFAULT_BOT_TIMEZONE) => {
  const parts = formatDatePartsForZone(iso, timeZone);
  return parts?.day ?? '';
};
const formatHoursAsHoursMinutes = (decimalHours, units = { h: 'год', m: 'хв' }) => {
  const total = Math.max(0, Number(decimalHours) || 0);
  let totalMinutes = Math.round(total * 60);
  let hours = Math.floor(totalMinutes / 60);
  let minutes = totalMinutes - hours * 60;
  if (minutes === 60) {
    hours += 1;
    minutes = 0;
  }
  if (hours === 0 && minutes === 0) return `0 ${units.h}`;
  if (hours === 0) return `${minutes} ${units.m}`;
  if (minutes === 0) return `${hours} ${units.h}`;
  return `${hours} ${units.h} ${minutes} ${units.m}`;
};

const buildBotShiftNote = (startIso, endIso, timeZone = DEFAULT_BOT_TIMEZONE) => {
  const start = parseTimeFromIso(startIso, timeZone);
  const end = parseTimeFromIso(endIso, timeZone);
  if (start && end) return `Зміна через бота ${start}-${end}`;
  if (start) return `Зміна через бота ${start}`;
  return 'Зміна через бота';
};
const upsertBotUser = async (dbConn, telegramId, chatId) => {
  await dbConn.run(
    `INSERT INTO users (telegram_id, chat_id)
     VALUES (?, ?)
     ON CONFLICT(telegram_id) DO UPDATE SET
       chat_id = excluded.chat_id`,
    [telegramId, chatId]
  );
  await ensureUserAutomationDefaults(dbConn, String(telegramId));
};
const ensureReportSettings = async (dbConn, userId) => {
  const now = new Date().toISOString();
  await dbConn.run(
    `INSERT INTO bot_report_settings (user_id, auto_weekly, auto_monthly, report_currency, send_time, updated_at)
     VALUES (?, 1, 1, 'UAH', '21:00', ?)
     ON CONFLICT(user_id) DO NOTHING`,
    [userId, now]
  );
};
const getReportSettings = async (dbConn, userId) => {
  await ensureReportSettings(dbConn, userId);
  const row = await dbConn.get(
    'SELECT auto_weekly, auto_monthly, report_currency, send_time FROM bot_report_settings WHERE user_id = ? LIMIT 1',
    [userId]
  );
  return {
    autoWeekly: Boolean(Number(row?.auto_weekly ?? 1)),
    autoMonthly: Boolean(Number(row?.auto_monthly ?? 1)),
    reportCurrency: normalizeCurrency(row?.report_currency),
    sendTime: /^\d{2}:\d{2}$/.test(String(row?.send_time ?? '')) ? String(row.send_time) : '21:00',
  };
};
const parseOnOff = (raw) => {
  const v = String(raw || '').trim().toLowerCase();
  if (['on', '1', 'true', 'yes', 'y', 'увімк', 'вкл'].includes(v)) return true;
  if (['off', '0', 'false', 'no', 'n', 'вимк', 'выкл'].includes(v)) return false;
  return null;
};
const parseSendTime = (raw) => {
  const m = String(raw || '').trim().match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!m) return null;
  return `${m[1]}:${m[2]}`;
};
const updateReportSettings = async (dbConn, userId, patch) => {
  await ensureReportSettings(dbConn, userId);
  const current = await getReportSettings(dbConn, userId);
  const autoWeekly = patch.autoWeekly === undefined ? current.autoWeekly : Boolean(patch.autoWeekly);
  const autoMonthly = patch.autoMonthly === undefined ? current.autoMonthly : Boolean(patch.autoMonthly);
  const reportCurrency = patch.reportCurrency === undefined ? current.reportCurrency : normalizeCurrency(patch.reportCurrency);
  const sendTime = patch.sendTime ?? current.sendTime;
  await dbConn.run(
    `UPDATE bot_report_settings
     SET auto_weekly = ?, auto_monthly = ?, report_currency = ?, send_time = ?, updated_at = ?
     WHERE user_id = ?`,
    [autoWeekly ? 1 : 0, autoMonthly ? 1 : 0, reportCurrency, sendTime, new Date().toISOString(), userId]
  );
  return { autoWeekly, autoMonthly, reportCurrency, sendTime };
};
const reminderKinds = new Set([
  'daily',
  'subscriptions',
  'inactivity',
  'shift_evening_before',
  'shift_unclosed',
  'fx_change',
]);
const isValidReminderKind = (value) => reminderKinds.has(String(value || ''));
const ensureDefaultReminders = async (dbConn, userId) => {
  const now = new Date().toISOString();
  const rows = await dbConn.all('SELECT kind FROM user_reminders WHERE user_id = ?', [userId]);
  const kinds = new Set((rows || []).map((r) => String(r.kind)));
  if (!kinds.has('daily')) {
    await dbConn.run(
      `INSERT INTO user_reminders (id, user_id, kind, title, enabled, time_hhmm, lead_days, created_at, updated_at)
       VALUES (?, ?, 'daily', 'Внести витрати', 1, '21:00', 0, ?, ?)`,
      [uuidv4(), userId, now, now]
    );
  }
  if (!kinds.has('subscriptions')) {
    await dbConn.run(
      `INSERT INTO user_reminders (id, user_id, kind, title, enabled, time_hhmm, lead_days, created_at, updated_at)
       VALUES (?, ?, 'subscriptions', 'Нагадування про підписки', 1, '10:00', 1, ?, ?)`,
      [uuidv4(), userId, now, now]
    );
  }
  if (!kinds.has('inactivity')) {
    await dbConn.run(
      `INSERT INTO user_reminders (id, user_id, kind, title, enabled, time_hhmm, lead_days, created_at, updated_at)
       VALUES (?, ?, 'inactivity', 'Нагадування про відсутність витрат', 0, '20:00', 3, ?, ?)`,
      [uuidv4(), userId, now, now]
    );
  }
  if (!kinds.has('shift_evening_before')) {
    await dbConn.run(
      `INSERT INTO user_reminders (id, user_id, kind, title, enabled, time_hhmm, lead_days, created_at, updated_at)
       VALUES (?, ?, 'shift_evening_before', 'Нагадування: зміна завтра', 0, '21:00', 1, ?, ?)`,
      [uuidv4(), userId, now, now]
    );
  }
  if (!kinds.has('shift_unclosed')) {
    await dbConn.run(
      `INSERT INTO user_reminders (id, user_id, kind, title, enabled, time_hhmm, lead_days, created_at, updated_at)
       VALUES (?, ?, 'shift_unclosed', 'Нагадування: закрити зміну', 0, '23:00', 0, ?, ?)`,
      [uuidv4(), userId, now, now]
    );
  }
  if (!kinds.has('fx_change')) {
    await dbConn.run(
      `INSERT INTO user_reminders (id, user_id, kind, title, enabled, time_hhmm, lead_days, created_at, updated_at)
       VALUES (?, ?, 'fx_change', 'Нагадування: зміна курсу валют', 0, '09:00', 5, ?, ?)`,
      [uuidv4(), userId, now, now]
    );
  }
};
const listReminders = async (dbConn, userId) => {
  await ensureDefaultReminders(dbConn, userId);
  const rows = await dbConn.all(
    `SELECT id, kind, title, enabled, time_hhmm AS timeHHMM, lead_days AS leadDays, created_at AS createdAt, updated_at AS updatedAt
     FROM user_reminders
     WHERE user_id = ?
     ORDER BY kind ASC, created_at ASC`,
    [userId]
  );
  return (rows || []).map((r) => ({
    ...r,
    enabled: Boolean(Number(r.enabled)),
    leadDays: Number(r.leadDays) || 0,
  }));
};

/**
 * Налаштування звітів і типові нагадування для користувача.
 *
 * Раніше ці рядки з'являлися самі собою: хвилинний такт для кожного користувача
 * кликав `getReportSettings` і `listReminders`, а ті дописували, чого бракує.
 * Такт більше не перебирає всіх, тож рядки треба створювати там, де користувач
 * з'являється, — інакше людина, яка жодного разу не відкривала налаштування,
 * залишиться без нагадувань назавжди.
 *
 * Спершу перевірка одним читанням: у сталому стані створювати нічого не треба, а
 * старий шлях платив за це записом на кожен виклик.
 */
const ensureUserAutomationDefaults = async (dbConn, userId) => {
  const id = String(userId ?? '');
  if (!id) return;
  const state = await dbConn.get(
    `SELECT
       (SELECT COUNT(*) FROM bot_report_settings WHERE user_id = ?) AS settingsRows,
       (SELECT COUNT(DISTINCT kind) FROM user_reminders WHERE user_id = ?) AS reminderKinds`,
    [id, id]
  );
  if (!Number(state?.settingsRows)) await ensureReportSettings(dbConn, id);
  if (Number(state?.reminderKinds ?? 0) < reminderKinds.size) await ensureDefaultReminders(dbConn, id);
};

/**
 * Разовий добір для тих, хто вже є в базі: без нього такт мовчав би для всіх,
 * кому рядки так і не створили, і для всіх, хто застав старіші версії — там
 * частини теперішніх видів нагадувань ще не існувало.
 */
const backfillUserAutomationDefaults = async (dbConn) => {
  const rows = await dbConn.all(
    `SELECT u.telegram_id AS telegramId
     FROM users u
     WHERE NOT EXISTS (
             SELECT 1 FROM bot_report_settings s WHERE s.user_id = CAST(u.telegram_id AS TEXT)
           )
        OR (
             SELECT COUNT(DISTINCT r.kind) FROM user_reminders r WHERE r.user_id = CAST(u.telegram_id AS TEXT)
           ) < ?`,
    [reminderKinds.size]
  );
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  for (const row of rows) {
    await ensureUserAutomationDefaults(dbConn, String(row.telegramId ?? ''));
  }
  console.log('[bot] automation defaults seeded', { users: rows.length });
  return rows.length;
};
const markReminderDelivery = async (dbConn, userId, reminderId, slotKey) => {
  try {
    await dbConn.run(
      `INSERT INTO reminder_deliveries (user_id, reminder_id, slot_key, created_at)
       VALUES (?, ?, ?, ?)`,
      [userId, reminderId, slotKey, new Date().toISOString()]
    );
    return true;
  } catch {
    return false;
  }
};

/** ISO string includes Z or a numeric offset — parse as a single UTC instant. */
const isoHasExplicitOffset = (s) =>
  /[zZ]$/.test(s) || /[+-]\d{2}:\d{2}$/.test(s) || /[+-]\d{4}$/.test(s);

/**
 * Calendar date + wall time in `timeZone` → UTC ms. Used when clients send naive ISO without offset.
 * Bot/web paths that call toISOString() always include Z and skip this.
 */
const wallDateTimeInZoneToUtcMs = (ymd, hh, mm, ss, timeZone) => {
  const tz = normalizeTimeZone(timeZone);
  const [y, mo, d] = String(ymd).split('-').map((v) => Number(v));
  if (!Number.isFinite(y) || !Number.isFinite(mo) || !Number.isFinite(d)) return NaN;
  const wantDay = `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const pad2 = (n) => String(Math.trunc(Number(n))).padStart(2, '0');
  const wantTime = `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}`;
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const read = (utcMs) => {
    const parts = Object.fromEntries(
      fmt.formatToParts(new Date(utcMs)).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value])
    );
    return {
      day: `${parts.year}-${parts.month}-${parts.day}`,
      time: `${parts.hour}:${parts.minute}:${parts.second}`,
    };
  };
  let t = Date.UTC(y, mo - 1, d, Number(hh), Number(mm), Number(ss), 0);
  for (let i = 0; i < 48; i++) {
    const got = read(t);
    if (got.day === wantDay && got.time === wantTime) return t;
    const [gy, gm, gd] = got.day.split('-').map(Number);
    const dayDelta = Math.round((Date.UTC(y, mo - 1, d) - Date.UTC(gy, gm - 1, gd)) / 86400000);
    const [gh, gmi, gs] = got.time.split(':').map(Number);
    const wantSec = Number(hh) * 3600 + Number(mm) * 60 + Number(ss);
    const gotSec = gh * 3600 + gmi * 60 + gs;
    const secDelta = wantSec - gotSec;
    const deltaMs = dayDelta * 86400000 + secDelta * 1000;
    if (deltaMs === 0) break;
    t += deltaMs;
  }
  const verify = read(t);
  return verify.day === wantDay && verify.time === wantTime ? t : NaN;
};

/** Interpret stored shift start time: explicit offset = instant; naive YYYY-MM-DDTHH:mm:ss = wall clock in user TZ. */
const shiftStartedAtToUtcMs = (raw, userTimeZone) => {
  const s = String(raw ?? '').trim();
  if (!s) return NaN;
  if (isoHasExplicitOffset(s)) {
    const ms = new Date(s).getTime();
    return Number.isFinite(ms) ? ms : NaN;
  }
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    const [, ymd, hh, mm, ss = '00'] = m;
    return wallDateTimeInZoneToUtcMs(ymd, Number(hh), Number(mm), Number(ss), userTimeZone);
  }
  const ms = new Date(s).getTime();
  return Number.isFinite(ms) ? ms : NaN;
};

const normalizeClientShiftStartIso = (raw, fallbackIso, userTimeZone) => {
  const s = typeof raw === 'string' && raw.trim() ? raw.trim() : '';
  if (!s) return fallbackIso;
  if (isoHasExplicitOffset(s)) {
    const ms = new Date(s).getTime();
    return Number.isFinite(ms) ? new Date(ms).toISOString() : fallbackIso;
  }
  const ms = shiftStartedAtToUtcMs(s, userTimeZone);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallbackIso;
};

const recordReminderDeliveryAfterSend = async (dbConn, userId, reminderId, slotKey) => {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await markReminderDelivery(dbConn, userId, reminderId, slotKey)) return;
    await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
  }
  console.error('[reminders] failed to record delivery after successful send', { userId, reminderId, slotKey });
};

const calendarDaysBetween = (fromDay, toDay) => {
  const a = new Date(`${String(fromDay).slice(0, 10)}T12:00:00.000Z`);
  const b = new Date(`${String(toDay).slice(0, 10)}T12:00:00.000Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  return Math.round((b.getTime() - a.getTime()) / (86400 * 1000));
};

const dispatchReminder = async (dbConn, userId, reminder, timeZone, chatId, slotKey) => {
  if (!bot) return;
  const nowIso = new Date().toISOString();
  const tz = normalizeTimeZone(timeZone);
  const today = dayFromIsoInZone(nowIso, tz) || nowIso.slice(0, 10);
  const kind = String(reminder.kind || '');
  const recordSlot = async () => recordReminderDeliveryAfterSend(dbConn, userId, reminder.id, slotKey);
  // Нагадування — це розсилка: вона поступається місцем відповідям у чаті.
  const out = broadcastBot ?? bot;

  const sendTracked = async (text) => {
    await out.sendMessage(chatId, text);
    await recordSlot();
  };

  try {
    if (kind === 'daily') {
      await sendTracked(`⏰ Нагадування: ${String(reminder.title || 'Внести витрати')}`);
      return;
    }

    if (kind === 'subscriptions') {
      const target = shiftIsoDay(today, Number(reminder.leadDays || 0));
      const due = await dbConn.all(
        `SELECT name, amount, currency, nextChargeDate
         FROM subscriptions
         WHERE user_id = ? AND active = 1 AND nextChargeDate = ?
         ORDER BY nextChargeDate ASC`,
        [userId, target]
      );
      if (!Array.isArray(due) || due.length === 0) return;
      const headerVerb = due.length === 1 ? 'списується' : 'списуються';
      const lines = [`Завтра ${headerVerb}:`];
      due.slice(0, 10).forEach((sub) => {
        const cur = normalizeCurrency(sub.currency);
        lines.push(`💳 ${sub.name} — ${Number(sub.amount || 0).toLocaleString('uk-UA', { maximumFractionDigits: 2 })} ${cur}`);
      });
      await sendTracked(lines.join('\n'));
      return;
    }

    if (kind === 'inactivity') {
      const n = Math.max(1, Math.min(90, Number(reminder.leadDays) || 3));
      const row = await dbConn.get(
        `SELECT MAX(date) AS d FROM transactions WHERE user_id = ? AND type = 'expense'`,
        [userId]
      );
      let daysSince = 9999;
      if (row?.d) {
        const lastDay = dayFromIsoInZone(String(row.d), tz) || String(row.d).slice(0, 10);
        daysSince = calendarDaysBetween(lastDay, today);
      }
      if (daysSince < n) return;
      await sendTracked(
        `📭 ${String(reminder.title || 'Витрати')}: за останні ${n} д. немає записів витрат. Додай операцію в Denga.`
      );
      return;
    }

    if (kind === 'shift_evening_before') {
      const offset = Math.max(1, Math.min(30, Number(reminder.leadDays) || 1));
      const targetDay = shiftIsoDay(today, offset);
      const plannerKey = plannerDayKey(userId, targetDay);
      const hit = await dbConn.get(
        `SELECT 1 AS ok FROM planner_days WHERE day = ? AND hasShift = 1 LIMIT 1`,
        [plannerKey]
      );
      if (!hit?.ok) return;
      await sendTracked(
        `📅 ${String(reminder.title || 'Зміна')}: ${offset === 1 ? 'завтра' : `через ${offset} д.`} (${targetDay}) запланована зміна.`
      );
      return;
    }

    if (kind === 'shift_unclosed') {
      const active = await dbConn.get(
        `SELECT started_at AS startedAt FROM bot_active_shifts WHERE user_id = ? LIMIT 1`,
        [userId]
      );
      if (!active?.startedAt) return;
      const startedMs = shiftStartedAtToUtcMs(active.startedAt, tz);
      if (!Number.isFinite(startedMs)) return;
      const hoursOpen = (Date.now() - startedMs) / (3600 * 1000);
      if (hoursOpen < 8) return;
      await sendTracked(
        `⏱ ${String(reminder.title || 'Зміна')}: зміна відкрита вже понад 8 год. Не забудь закрити її в Denga або ботом.`
      );
      return;
    }

    if (kind === 'fx_change') {
      const thresholdPct = Math.max(1, Math.min(100, Number(reminder.leadDays) || 5));
      const fx = await fetchFxRates();
      const rates = fx?.rates ?? FX_FALLBACK.rates;
      const uRow = await dbConn.get('SELECT fx_baseline_json AS fxBaseline FROM users WHERE telegram_id = ? LIMIT 1', [
        Number(userId),
      ]);
      let baseline = {};
      try {
        baseline = JSON.parse(String(uRow?.fxBaseline || '{}'));
      } catch {
        baseline = {};
      }
      if (!Number.isFinite(baseline.PLN) || !Number.isFinite(baseline.UAH)) {
        await dbConn.run(`UPDATE users SET fx_baseline_json = ? WHERE telegram_id = ?`, [
          JSON.stringify({ PLN: rates.PLN, UAH: rates.UAH }),
          Number(userId),
        ]);
        return;
      }
      const lines = [];
      for (const code of ['PLN', 'UAH']) {
        const cur = Number(rates[code]);
        const base = Number(baseline[code]);
        if (!Number.isFinite(cur) || cur <= 0 || !Number.isFinite(base) || base <= 0) continue;
        const pct = Math.abs((cur - base) / base) * 100;
        if (pct >= thresholdPct) {
          lines.push(`• ${code}/USD: ~${pct.toFixed(1)}% (було ${base.toFixed(4)} → ${cur.toFixed(4)})`);
        }
      }
      if (lines.length === 0) return;
      await out.sendMessage(
        chatId,
        `💱 ${String(reminder.title || 'Курс')}\n${lines.join('\n')}\nДжерело: ${fx?.source ?? 'n/a'}`
      );
      await recordSlot();
      await dbConn.run(`UPDATE users SET fx_baseline_json = ? WHERE telegram_id = ?`, [
        JSON.stringify({ PLN: rates.PLN, UAH: rates.UAH }),
        Number(userId),
      ]);
    }
  } catch (e) {
    console.error('[reminders] telegram send failed', { kind, userId, message: e?.message });
  }
};

/**
 * Повідомлення від шляхів API — через outbox, а не напряму.
 *
 * Два наслідки. Повідомлення переживає перезапуск: раніше алерт, що стояв у
 * черзі під час деплою, просто зникав. І API перестає залежати від живого
 * бота — після поділу на процеси `polling` лишиться рівно в одному з них, а
 * запис у таблицю доступний обом.
 *
 * @param {string | number} tgUserId
 * @param {string} text
 * @param {object} [dbConn] зʼєднання (можна передати транзакційне, щоб
 *   повідомлення записалося разом із даними, яких воно стосується)
 */
const sendTelegramIfLinked = async (tgUserId, text, dbConn = db) => {
  const u = await dbConn.get('SELECT chat_id AS chatId FROM users WHERE telegram_id = ? LIMIT 1', [Number(tgUserId)]);
  const cid = Number(u?.chatId);
  if (!Number.isFinite(cid) || cid <= 0) return;
  try {
    await enqueueOutbox(dbConn, { chatId: cid, text });
  } catch (e) {
    console.error('[telegram] не вдалося поставити повідомлення в чергу', e);
  }
};

const checkBudgetThresholdsAfterExpense = async (userId, categoryId) => {
  if (!categoryId || !userId) return;
  const budget = await db.get(
    `SELECT monthly_limit AS monthlyLimit, currency FROM category_budgets WHERE user_id = ? AND category_id = ? LIMIT 1`,
    [userId, categoryId]
  );
  if (!budget || !(Number(budget.monthlyLimit) > 0)) return;
  const userRow = await db.get('SELECT timezone FROM users WHERE telegram_id = ? LIMIT 1', [Number(userId)]);
  const tz = normalizeTimeZone(userRow?.timezone);
  const nowIso = new Date().toISOString();
  const today = dayFromIsoInZone(nowIso, tz) || nowIso.slice(0, 10);
  const ym = today.slice(0, 7);
  const fx = await fetchFxRates();
  const budgetCur = normalizeCurrency(budget.currency);
  // Раніше сюди приїжджала вся історія витрат цієї категорії, а місяць
  // відсіювався вже в JS — тобто ціна перевірки росла з кожною новою витратою,
  // і платилася вона на кожну нову витрату.
  //
  // Тепер SQL віддає лише околиці потрібного місяця (індекс
  // `idx_transactions_user_cat_date`), а точну належність до місяця й далі
  // вирішує JS: місяць тут локальний, і по одній лише даті в базі його не
  // визначити. Межі беруться з запасом, тож жоден рядок не губиться.
  const { from, to } = monthQueryBounds(ym);
  const txs = await db.all(
    `SELECT amount, currency, date, amountUah, amountPln, amountUsd FROM transactions
     WHERE user_id = ? AND type = 'expense' AND categoryId = ? AND date >= ? AND date < ?`,
    [userId, categoryId, from, to]
  );
  let sum = 0;
  for (const tx of txs) {
    const d = dayFromIsoInZone(String(tx.date), tz);
    if (!String(d).startsWith(ym)) continue;
    sum += transactionAmountIn(tx, budgetCur, fx);
  }
  const limit = Number(budget.monthlyLimit);
  if (!(limit > 0)) return;
  const ratio = sum / limit;
  const tryInsertAlert = async (level) => {
    try {
      await db.run(
        `INSERT INTO budget_alerts (user_id, category_id, year_month, level, created_at) VALUES (?, ?, ?, ?, ?)`,
        [userId, categoryId, ym, level, new Date().toISOString()]
      );
      return true;
    } catch {
      return false;
    }
  };
  if (ratio >= 1) {
    if (await tryInsertAlert('100')) {
      await sendTelegramIfLinked(
        userId,
        `📛 Бюджет «${categoryId}»: витрачено 100%+ ліміту за ${ym} (${sum.toFixed(0)} / ${limit.toFixed(0)} ${budgetCur}).`
      );
    }
  } else if (ratio >= 0.8) {
    if (await tryInsertAlert('80')) {
      await sendTelegramIfLinked(
        userId,
        `⚠️ Бюджет «${categoryId}»: ~${Math.min(99, Math.round(ratio * 100))}% ліміту за ${ym}.`
      );
    }
  }
};

const shouldSendForSlot = async (dbConn, userId, reportType, slotKey) => {
  try {
    await dbConn.run(
      `INSERT INTO bot_report_deliveries (user_id, report_type, slot_key, created_at)
       VALUES (?, ?, ?, ?)`,
      [userId, reportType, slotKey, new Date().toISOString()]
    );
    return true;
  } catch {
    return false;
  }
};
const summarizeTransactions = (txs, targetCurrency = 'UAH', fxPayload = FX_FALLBACK) => {
  let income = 0;
  let expense = 0;
  let incomeCount = 0;
  let expenseCount = 0;
  const byCategory = new Map();
  const reportCurrency = normalizeCurrency(targetCurrency);
  for (const tx of txs) {
    if (tx.type === 'transfer') continue;
    // Корекція балансу виправляє облік, а не описує рух грошей: у звіті вона
    // роздувала б доходи або витрати на розмір розбіжності.
    if (isBalanceCorrection(tx)) continue;
    const amount = transactionAmountIn(tx, reportCurrency, fxPayload);
    if (tx.type === 'income') {
      income += amount;
      incomeCount += 1;
    } else {
      expense += amount;
      expenseCount += 1;
    }
    const current = byCategory.get(tx.categoryId) ?? { income: 0, expense: 0 };
    if (tx.type === 'income') current.income += amount;
    else current.expense += amount;
    byCategory.set(tx.categoryId, current);
  }
  const topExpenses = Array.from(byCategory.entries())
    .map(([categoryId, v]) => ({ categoryId, amount: v.expense }))
    .filter((x) => x.amount > 0)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);
  const topIncome = Array.from(byCategory.entries())
    .map(([categoryId, v]) => ({ categoryId, amount: v.income }))
    .filter((x) => x.amount > 0)
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 5);
  return { income, expense, net: income - expense, incomeCount, expenseCount, topExpenses, topIncome };
};
const buildPreviousPeriodDaySet = (reportType, currentSet) => {
  const sorted = Array.from(currentSet || []).sort();
  if (!sorted.length) return new Set();
  if (reportType === 'weekly') {
    return new Set(sorted.map((day) => shiftIsoDay(day, -7)));
  }
  const firstDay = sorted[0];
  return getPreviousFullMonthDaySet(firstDay);
};
const buildReportComparison = (currentSummary, previousSummary) => ({
  incomeDelta: Number(currentSummary?.income || 0) - Number(previousSummary?.income || 0),
  expenseDelta: Number(currentSummary?.expense || 0) - Number(previousSummary?.expense || 0),
  netDelta: Number(currentSummary?.net || 0) - Number(previousSummary?.net || 0),
});
const formatComparisonChange = (delta, { positive, negative, neutral = 'без змін' }) => {
  const value = Number(delta) || 0;
  if (value === 0) return neutral;
  const amount = Math.abs(value).toLocaleString('uk-UA', { maximumFractionDigits: 2 });
  return value > 0 ? `${positive} на ${amount} UAH` : `${negative} на ${amount} UAH`;
};
const categoryNameById = (id) => {
  const base = CATEGORIES.find((c) => c.id === id)?.name;
  if (base) return base;
  const custom = parseCustomCategoryId(String(id ?? ''));
  if (custom?.name) return custom.name;
  return String(id);
};
const CATEGORY_EMOJI = {
  food: '🍕',
  transport: '🚗',
  home: '🏠',
  entertainment: '🎮',
  health: '💊',
  salary: '💼',
  other_income: '💸',
  other_expense: '📦',
};
const formatDayMonth = (iso) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))) return String(iso || '');
  const [, m, d] = String(iso).split('-');
  return `${d}.${m}`;
};
const formatWeekdayUk = (iso) => {
  const d = new Date(`${iso}T12:00:00.000Z`);
  if (Number.isNaN(d.getTime())) return '—';
  const raw = new Intl.DateTimeFormat('uk-UA', { weekday: 'long' }).format(d);
  return raw.charAt(0).toUpperCase() + raw.slice(1);
};
const percentChange = (current, previous) => {
  const prev = Number(previous) || 0;
  const cur = Number(current) || 0;
  if (prev === 0) return cur === 0 ? 0 : 100;
  return ((cur - prev) / Math.abs(prev)) * 100;
};
const currencySymbol = (code) => {
  const normalized = normalizeCurrency(code);
  if (normalized === 'PLN') return 'zł';
  if (normalized === 'USD') return '$';
  return '₴';
};
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const formatMoney = (value) => Math.abs(Number(value) || 0).toLocaleString('uk-UA', { maximumFractionDigits: 2 });
const sumExpenseByCategory = (txs, targetCurrency = 'UAH', fxPayload = FX_FALLBACK) => {
  const map = new Map();
  for (const tx of txs || []) {
    if (tx?.type !== 'expense') continue;
    const amount = Math.max(
      0,
      transactionAmountIn(tx, targetCurrency, fxPayload)
    );
    if (!(amount > 0)) continue;
    map.set(tx.categoryId, (map.get(tx.categoryId) ?? 0) + amount);
  }
  return map;
};
const parseAdvicePeriodDays = (raw) => {
  const v = String(raw || '').trim().toLowerCase();
  if (!v) return 7;
  if (['week', 'тиждень', 'неделя', '7', '7d'].includes(v)) return 7;
  if (['month', 'місяць', 'месяц', '30', '30d'].includes(v)) return 30;
  return 7;
};
const collectBudgetRisks = async (dbConn, userId, txs, today, tz, fxPayload) => {
  const rows = await dbConn.all(
    `SELECT category_id AS categoryId, monthly_limit AS monthlyLimit, currency
     FROM category_budgets
     WHERE user_id = ?`,
    [userId]
  );
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const ym = String(today || '').slice(0, 7);
  const risks = [];
  for (const row of rows) {
    const limit = Number(row?.monthlyLimit);
    if (!(limit > 0)) continue;
    const budgetCurrency = normalizeCurrency(row?.currency);
    let spent = 0;
    for (const tx of txs || []) {
      if (tx?.type !== 'expense' || tx?.categoryId !== row.categoryId) continue;
      const txDay = dayFromIsoInZone(String(tx.date), tz);
      if (!String(txDay).startsWith(ym)) continue;
      spent += transactionAmountIn(tx, budgetCurrency, fxPayload);
    }
    const ratio = spent / limit;
    if (ratio >= 0.8) {
      risks.push({
        categoryId: row.categoryId,
        spent,
        limit,
        budgetCurrency,
        ratio,
      });
    }
  }
  return risks.sort((a, b) => b.ratio - a.ratio);
};
const getGoalNudge = async (dbConn, userId, freeCash) => {
  if (!(Number(freeCash) > 0)) return null;
  // Income goals are deliberately excluded: they track money coming in, so
  // "put your spare cash here" is the wrong advice for them.
  // Прогрес цілі — це баланс її рахунку, той самий, що показує застосунок. Раніше
  // тут стояв голий SQL SUM, який складав різні валюти в одне число; тепер джерело
  // одне, тож бот і екран цілі не можуть розійтися.
  const rows = await dbConn.all(
    `SELECT
       g.id AS id,
       g.name AS name,
       g.target_amount AS targetAmount,
       g.currency AS currency,
       COALESCE(a.primary_amount, g.baseline_amount) AS saved
     FROM goals g
     LEFT JOIN account_portfolio a ON a.account_key = g.account_key AND a.user_id = g.user_id
     WHERE g.user_id = ? AND g.archived = 0 AND g.type <> 'income'
     ORDER BY g.updated_at DESC`,
    [userId]
  );
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const active = rows
    .map((r) => {
      const currency = normalizeCurrency(r.currency);
      return {
        id: String(r.id),
        name: String(r.name || 'Ціль'),
        targetAmount: Math.max(0, Number(r.targetAmount) || 0),
        saved: Math.max(0, Number(r.saved) || 0),
        currency,
      };
    })
    .filter((g) => g.targetAmount > g.saved);
  if (active.length === 0) return null;
  active.sort((a, b) => (a.targetAmount - a.saved) - (b.targetAmount - b.saved));
  const goal = active[0];
  const remaining = Math.max(0, goal.targetAmount - goal.saved);
  const suggested = Math.max(1, Math.round(Math.min(remaining, Number(freeCash) * 0.3)));
  return {
    ...goal,
    remaining,
    suggested,
  };
};
const buildRecommendationItems = async ({
  dbConn,
  userId,
  txs,
  currentTxs,
  previousTxs,
  periodDays,
  today,
  tz,
  reportCurrency,
}) => {
  const fx = await fetchFxRates();
  const summary = summarizeTransactions(currentTxs, reportCurrency, fx);
  const prevSummary = summarizeTransactions(previousTxs, reportCurrency, fx);
  const currentExpenseByCategory = sumExpenseByCategory(currentTxs, reportCurrency, fx);
  const previousExpenseByCategory = sumExpenseByCategory(previousTxs, reportCurrency, fx);
  const totalExpense = Math.max(0, Number(summary.expense) || 0);
  const candidates = [];

  const budgetRisks = await collectBudgetRisks(dbConn, userId, txs, today, tz, fx);
  if (budgetRisks.length > 0) {
    const risk = budgetRisks[0];
    const remaining = Math.max(0, risk.limit - risk.spent);
    candidates.push({
      priority: risk.ratio >= 1 ? 100 : 90,
      insight: `Бюджет по «${categoryNameById(risk.categoryId)}» заповнений на ${Math.round(risk.ratio * 100)}%`,
      action: risk.ratio >= 1
        ? `Перевищення: +${formatMoney(risk.spent - risk.limit)} ${currencySymbol(risk.budgetCurrency)}. Знизьте витрати в цій категорії на найближчі 7 днів.`
        : `До ліміту лишилось ~${formatMoney(remaining)} ${currencySymbol(risk.budgetCurrency)}. Встановіть тижневий cap по цій категорії.`,
    });
  }

  let topLeak = null;
  for (const [categoryId, amount] of currentExpenseByCategory.entries()) {
    const share = totalExpense > 0 ? amount / totalExpense : 0;
    if (!topLeak || share > topLeak.share) topLeak = { categoryId, amount, share };
  }
  if (topLeak && topLeak.share >= 0.4) {
    const weeklyCap = Math.max(1, Math.round(topLeak.amount * 0.75));
    candidates.push({
      priority: 80,
      insight: `Категорія «${categoryNameById(topLeak.categoryId)}» займає ${Math.round(topLeak.share * 100)}% витрат`,
      action: `Щоб зменшити тиск на бюджет, тримайте витрати тут до ~${formatMoney(weeklyCap)} ${currencySymbol(reportCurrency)} протягом 7 днів.`,
    });
  }

  let strongestSpike = null;
  for (const [categoryId, amount] of currentExpenseByCategory.entries()) {
    const prev = previousExpenseByCategory.get(categoryId) ?? 0;
    if (!(amount >= 200) || !(prev > 0)) continue;
    const growth = (amount - prev) / prev;
    if (growth <= 0.25) continue;
    if (!strongestSpike || growth > strongestSpike.growth) {
      strongestSpike = { categoryId, amount, prev, growth };
    }
  }
  if (strongestSpike) {
    const softCap = Math.max(1, Math.round(strongestSpike.prev * 1.1));
    candidates.push({
      priority: 70,
      insight: `Витрати «${categoryNameById(strongestSpike.categoryId)}» зросли на ${Math.round(strongestSpike.growth * 100)}% проти попереднього періоду`,
      action: `Поверніть категорію до рівня ~${formatMoney(softCap)} ${currencySymbol(reportCurrency)} на період ${periodDays} днів.`,
    });
  }

  if ((Number(summary.net) || 0) < 0) {
    const deficit = Math.abs(Number(summary.net) || 0);
    const targetCut = Math.max(1, Math.round(deficit * 0.5));
    candidates.push({
      priority: 85,
      insight: `Поточний баланс від'ємний: -${formatMoney(deficit)} ${currencySymbol(reportCurrency)}`,
      action: `Зменште витрати щонайменше на ~${formatMoney(targetCut)} ${currencySymbol(reportCurrency)} у наступні 7 днів, почніть з топ-категорії.`,
    });
  }

  if ((Number(summary.net) || 0) > 0) {
    const goalNudge = await getGoalNudge(dbConn, userId, Number(summary.net));
    if (goalNudge) {
      candidates.push({
        priority: 60,
        insight: `Є вільний залишок +${formatMoney(summary.net)} ${currencySymbol(reportCurrency)} та активна ціль «${goalNudge.name}»`,
        action: `Рекомендований внесок: ~${formatMoney(goalNudge.suggested)} ${currencySymbol(goalNudge.currency)} (лишок до цілі: ${formatMoney(goalNudge.remaining)} ${currencySymbol(goalNudge.currency)}).`,
      });
    }
  }

  const incomeDrop = percentChange(summary.income, prevSummary.income);
  if (incomeDrop < -20) {
    candidates.push({
      priority: 65,
      insight: `Дохід зменшився на ${Math.abs(Math.round(incomeDrop))}% відносно попереднього періоду`,
      action: 'Тимчасово підніміть частку обовʼязкових витрат у пріоритеті та відкладіть необовʼязкові покупки.',
    });
  }

  return candidates
    .sort((a, b) => b.priority - a.priority)
    .slice(0, 5);
};
const formatRecommendationsSection = (items, title = '💡 РЕКОМЕНДАЦІЇ') => {
  const lines = [title];
  if (!Array.isArray(items) || items.length === 0) {
    lines.push('• Даних поки замало для персональних порад. Додайте більше транзакцій за період.');
    return lines.join('\n');
  }
  items.forEach((item, idx) => {
    lines.push(`${idx + 1}. ${item.insight}`);
    lines.push(`   → ${item.action}`);
  });
  return lines.join('\n');
};
const detectPrimaryCurrency = (txs) => {
  const counters = { UAH: 0, PLN: 0, USD: 0 };
  for (const tx of txs || []) {
    // Crypto-denominated rows say nothing about which fiat to report in.
    if (isCryptoDenomination(tx?.currency)) continue;
    const cur = normalizeCurrency(tx?.currency);
    counters[cur] = (counters[cur] || 0) + 1;
  }
  return Object.entries(counters).sort((a, b) => Number(b[1]) - Number(a[1]))[0]?.[0] || 'UAH';
};
const sendUserReport = async (dbConn, userId, chatId, reportType, timeZone) => {
  if (!bot) return false;
  const tz = normalizeTimeZone(timeZone);
  const nowIso = new Date().toISOString();
  const today = dayFromIsoInZone(nowIso, tz) || nowIso.slice(0, 10);
  const rangeSet = reportType === 'weekly' ? getPreviousFullWeekDaySet(today) : getPreviousFullMonthDaySet(today);
  const previousRangeSet = buildPreviousPeriodDaySet(reportType, rangeSet);

  // Раніше сюди приїжджали останні 5000 транзакцій незалежно від періоду —
  // і потім 99% із них відсіювалися в JS. Тепер запит обмежений проміжком, що
  // накриває обидва періоди звіту; належність дня до періоду й далі вирішує
  // JS, бо періоди рахуються в поясі власника, а в базі UTC.
  //
  // Заодно зникає тиха межа: у людини з понад 5000 транзакцій `LIMIT` міг
  // відрізати частину періоду, і звіт виходив неповним, нічого про це не
  // сказавши.
  const bounds = daySetQueryBounds(rangeSet, previousRangeSet);
  const txs = bounds
    ? await dbConn.all(
        `SELECT amount, currency, categoryId, type, date, amountUah, amountPln, amountUsd FROM transactions
         WHERE user_id = ? AND date >= ? AND date < ? ORDER BY date DESC`,
        [userId, bounds.from, bounds.to],
      )
    : [];
  const allTransactions = Array.isArray(txs) ? txs : [];
  const scoped = allTransactions.filter((tx) => rangeSet.has(dayFromIsoInZone(tx.date, tz)));
  const previousScoped = allTransactions.filter((tx) => previousRangeSet.has(dayFromIsoInZone(tx.date, tz)));
  const reportSettings = await getReportSettings(dbConn, userId);
  const fx = await fetchFxRates();
  const reportCurrency = normalizeCurrency(reportSettings.reportCurrency || detectPrimaryCurrency(scoped));
  const sortedDays = Array.from(rangeSet).sort();
  const periodStartDay = sortedDays[0] || today;
  const periodEndDay = sortedDays[sortedDays.length - 1] || today;
  const periodLabel = `${formatDayMonth(periodStartDay)} — ${formatDayMonth(periodEndDay)}.${String(periodEndDay).slice(0, 4)}`;
  const summary = summarizeTransactions(scoped, reportCurrency, fx);
  const previousSummary = summarizeTransactions(previousScoped, reportCurrency, fx);
  const comparison = buildReportComparison(summary, previousSummary);
  const topExpenses = (summary.topExpenses || [])
    .filter((item) => !['other_income', 'other_expense'].includes(item.categoryId))
    .slice(0, 4)
    .map((item) => ({ ...item, name: categoryNameById(item.categoryId) }));

  let pngBuffer = null;
  try {
    pngBuffer = await reportRenderPool.render({
      reportType,
      periodLabel,
      summary,
      comparison,
      reportCurrency,
      topExpenses,
    });
  } catch (error) {
    console.warn('[bot] report PNG rendering failed; using short text fallback', {
      userId,
      reportType,
      error,
    });
  }

  const reportName = reportType === 'weekly' ? 'Тижневий фінансовий звіт' : 'Місячний фінансовий звіт';
  const fallbackText = [
    reportName,
    periodLabel,
    `Результат: ${summary.net >= 0 ? "+" : "−"}${formatMoney(summary.net)} ${currencySymbol(reportCurrency)}`,
  ].join('\n');

  return deliverReportToTelegram({
    bot: broadcastBot ?? bot,
    chatId,
    pngBuffer,
    fallbackText,
    fileName: `financial-${reportType}-${periodEndDay}.png`,
  });
};
const sendFinancialAdvice = async (dbConn, userId, chatId, periodDaysRaw, timeZone) => {
  if (!bot) return;
  const tz = normalizeTimeZone(timeZone);
  const periodDays = clamp(parseAdvicePeriodDays(periodDaysRaw), 7, 30);
  const nowIso = new Date().toISOString();
  const today = dayFromIsoInZone(nowIso, tz) || nowIso.slice(0, 10);
  const currentSet = new Set();
  for (let i = 0; i < periodDays; i += 1) currentSet.add(shiftIsoDay(today, -i));
  const previousSet = new Set(Array.from(currentSet).map((d) => shiftIsoDay(d, -periodDays)));

  // Крім двох періодів порівняння, порадам потрібен ще поточний місяць: за ним
  // рахуються ризики за бюджетами (`collectBudgetRisks`). За коротким періодом
  // (мінімум сім днів) початок місяця в набір не потрапляє, тож додаємо його
  // явно — інакше бюджети рахувалися б від неповних даних.
  const bounds = daySetQueryBounds(currentSet, previousSet, [`${String(today).slice(0, 7)}-01`, today]);
  const txs = bounds
    ? await dbConn.all(
        `SELECT amount, currency, categoryId, type, date, amountUah, amountPln, amountUsd FROM transactions
         WHERE user_id = ? AND date >= ? AND date < ? ORDER BY date DESC`,
        [userId, bounds.from, bounds.to],
      )
    : [];
  const allTxs = Array.isArray(txs) ? txs : [];
  const currentTxs = allTxs.filter((tx) => currentSet.has(dayFromIsoInZone(tx.date, tz)));
  const previousTxs = allTxs.filter((tx) => previousSet.has(dayFromIsoInZone(tx.date, tz)));
  const reportCurrency = normalizeCurrency(detectPrimaryCurrency(currentTxs));
  const fx = await fetchFxRates();
  const items = await buildRecommendationItems({
    dbConn,
    userId,
    txs: allTxs,
    currentTxs,
    previousTxs,
    periodDays,
    today,
    tz,
    reportCurrency,
  });
  const section = formatRecommendationsSection(items);
  const summary = summarizeTransactions(currentTxs, reportCurrency, fx);
  const header = [
    `📌 Поради за останні ${periodDays} днів`,
    `Баланс: ${summary.net >= 0 ? '+' : '-'}${formatMoney(summary.net)} ${currencySymbol(reportCurrency)}`,
    '',
  ].join('\n');
  await bot.sendMessage(chatId, `${header}${section}`, {
    disable_web_page_preview: true,
  });
};
const getUserTimeZone = async (dbConn, userId) => {
  const row = await dbConn.get('SELECT timezone FROM users WHERE telegram_id = ? LIMIT 1', [Number(userId)]);
  return normalizeTimeZone(row?.timezone);
};
const formatShiftTemplateLabel = (tpl) => {
  const name = String(tpl?.name ?? '').trim();
  const symbol = String(tpl?.symbol ?? '').trim();
  const base = [name, symbol].filter(Boolean).join(' • ') || 'Шаблон';
  const templateCurrency = normalizeCurrency(tpl?.currency);
  const cur = templateCurrency === 'PLN' ? 'zł' : '₴';
  return `${base} (${cur})`;
};
const upsertPlannerDay = async (dbConn, userId, day, patch) => {
  const dayKey = plannerDayKey(userId, day);
  const current = await dbConn.get(
    'SELECT hasShift, workedHours, salaryRate, salaryAmount, salary_currency, note FROM planner_days WHERE day = ? LIMIT 1',
    [dayKey]
  );
  const hasShift = patch.hasShift === undefined
    ? Number(current?.hasShift ? 1 : 0)
    : (patch.hasShift ? 1 : 0);
  const workedHours = patch.workedHours === undefined
    ? Number(current?.workedHours) || 0
    : Math.max(0, Number(patch.workedHours) || 0);
  const salaryRate = patch.salaryRate === undefined
    ? Number(current?.salaryRate) || 0
    : Math.max(0, Number(patch.salaryRate) || 0);
  const salaryAmount = patch.salaryAmount === undefined
    ? Number(current?.salaryAmount) || 0
    : Math.max(0, Number(patch.salaryAmount) || 0);
  const salaryCurrency = patch.salaryCurrency === 'PLN'
    ? 'PLN'
    : (patch.salaryCurrency === 'UAH' ? 'UAH' : (current?.salary_currency === 'PLN' ? 'PLN' : 'UAH'));
  const note = typeof patch.note === 'string'
    ? patch.note.trim()
    : String(current?.note ?? '').trim();
  const updatedAt = new Date().toISOString();
  await dbConn.run(
    `INSERT INTO planner_days (day, user_id, hasShift, workedHours, salaryRate, salaryAmount, salary_currency, note, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(day) DO UPDATE SET
      user_id = excluded.user_id,
      hasShift = excluded.hasShift,
      workedHours = excluded.workedHours,
      salaryRate = excluded.salaryRate,
      salaryAmount = excluded.salaryAmount,
      salary_currency = excluded.salary_currency,
      note = excluded.note,
      updatedAt = excluded.updatedAt`,
    [dayKey, userId, hasShift, workedHours, salaryRate, salaryAmount, salaryCurrency, note, updatedAt]
  );
  return {
    day,
    hasShift: Boolean(hasShift),
    workedHours,
    salaryRate,
    salaryAmount,
    salaryCurrency,
    note,
    updatedAt,
  };
};

/**
 * Рядки змін одного дня в тому вигляді, у якому їх читають усі: і шторка дня,
 * і звіт, і перерахунок кешу.
 */
const readShiftEntryRows = (dbConn, userId, { day = null, from = null, to = null } = {}) =>
  dbConn.all(
    `SELECT id, day, started_at, ended_at, worked_hours, salary_rate, salary_amount,
            salary_currency, note, template_id, start_time, end_time, entry_mode
     FROM planner_shift_entries
     WHERE user_id = ?${day ? ' AND day = ?' : ''}${from ? ' AND day >= ? AND day <= ?' : ''}
     ORDER BY started_at ASC, created_at ASC`,
    [userId, ...(day ? [day] : []), ...(from ? [from, to] : [])],
  );

const mapShiftEntryRow = (row) => ({
  id: String(row.id),
  day: String(row.day),
  startedAt: String(row.started_at),
  endedAt: String(row.ended_at),
  mode: String(row.entry_mode) === 'range' ? 'range' : 'hours',
  startTime: String(row.start_time ?? ''),
  endTime: String(row.end_time ?? ''),
  workedHours: Math.max(0, Number(row.worked_hours) || 0),
  salaryRate: Math.max(0, Number(row.salary_rate) || 0),
  salaryAmount: Math.max(0, Number(row.salary_amount) || 0),
  salaryCurrency: normalizeCurrency(row.salary_currency) === 'PLN' ? 'PLN' : 'UAH',
  note: String(row.note ?? ''),
  templateId: row.template_id ? String(row.template_id) : null,
});

/**
 * Привести рядок дня до суми його змін.
 *
 * `planner_days` більше не окреме джерело, а похідний кеш: за ним календар
 * малює крапку й символ, і тільки. Доки він був другим місцем, куди пишуть
 * зміни, день із записом бота ховав зміну, заведену руками, — читання брало
 * щось одне.
 *
 * Викликається після кожної правки змін цього дня.
 */
const syncPlannerDayFromEntries = async (dbConn, userId, day) => {
  const rows = await readShiftEntryRows(dbConn, userId, { day });
  const summary = summarizeDayEntries((rows ?? []).map(mapShiftEntryRow));
  if (summary.count === 0) {
    return upsertPlannerDay(dbConn, userId, day, {
      hasShift: false,
      workedHours: 0,
      salaryRate: 0,
      salaryAmount: 0,
      salaryCurrency: 'UAH',
      note: '',
    });
  }
  // Рядок дня має одну суму й одну валюту, а день може змішувати гривню зі
  // злотим. Беремо більшу — розділені суми однаково віддає `/api/planner`,
  // а це число лишається для календаря й бота.
  const currency = summary.salaryAmountPln > summary.salaryAmountUah ? 'PLN' : 'UAH';
  const latest = (rows ?? []).map(mapShiftEntryRow).at(-1);
  return upsertPlannerDay(dbConn, userId, day, {
    hasShift: true,
    workedHours: summary.workedHours,
    salaryRate: latest?.salaryRate ?? 0,
    salaryAmount: currency === 'PLN' ? summary.salaryAmountPln : summary.salaryAmountUah,
    salaryCurrency: currency,
    note: summary.latestNote,
  });
};

/**
 * Один запис зміни — і одразу перерахунок дня.
 *
 * Спільний для всіх чотирьох місць, що завершують зміну: бот, ярлик на
 * телефоні, застосунок і форма в календарі. Доки кожне писало свій INSERT,
 * нові колонки доводилося б додавати в чотири майже однакові списки — саме так
 * і виходили розбіжності на кшталт «час є, але не там».
 */
const insertShiftEntry = async (dbConn, userId, day, entry) => {
  const nowIso = new Date().toISOString();
  const id = uuidv4();
  await dbConn.run(
    `INSERT INTO planner_shift_entries
     (id, user_id, day, started_at, ended_at, worked_hours, salary_rate, salary_amount,
      salary_currency, note, template_id, start_time, end_time, entry_mode, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      userId,
      day,
      String(entry.startedAt),
      String(entry.endedAt),
      clampWorkedHours(entry.workedHours),
      Math.max(0, Number(entry.salaryRate) || 0),
      Math.max(0, Number(entry.salaryAmount) || 0),
      normalizeCurrency(entry.salaryCurrency) === 'PLN' ? 'PLN' : 'UAH',
      String(entry.note ?? '').trim(),
      entry.templateId ? String(entry.templateId) : null,
      String(entry.startTime ?? ''),
      String(entry.endTime ?? ''),
      entry.mode === 'range' ? 'range' : 'hours',
      nowIso,
      nowIso,
    ],
  );
  await syncPlannerDayFromEntries(dbConn, userId, day);
  return id;
};

/**
 * Зміна, що завершилася сама (бот, ярлик, кнопка в застосунку).
 *
 * Мітки часу тут справжні, тож режим — «проміжок», а час годинника
 * відновлюється з міток у поясі людини: інакше форма показала б порожні поля
 * там, де час насправді відомий.
 */
const insertFinishedShiftEntry = async (dbConn, userId, day, entry, userTimeZone) => {
  const startTime = parseTimeFromIso(entry.startedAt, userTimeZone);
  const endTime = parseTimeFromIso(entry.endedAt, userTimeZone);
  const hasRange = Boolean(startTime && endTime && startTime !== endTime);
  return insertShiftEntry(dbConn, userId, day, {
    ...entry,
    mode: hasRange ? 'range' : 'hours',
    startTime: hasRange ? startTime : '',
    endTime: hasRange ? endTime : '',
  });
};

const createAutomationToken = () => crypto.randomBytes(24).toString('hex');

const ensurePlannerUserSettings = async (dbConn, userId) => {
  const now = new Date().toISOString();
  await dbConn.run(
    `INSERT INTO planner_user_settings (user_id, default_shift_template_id, automation_token, updated_at)
     VALUES (?, NULL, ?, ?)
     ON CONFLICT(user_id) DO NOTHING`,
    [userId, createAutomationToken(), now]
  );
  const row = await dbConn.get(
    'SELECT automation_token FROM planner_user_settings WHERE user_id = ? LIMIT 1',
    [userId]
  );
  if (!row?.automation_token) {
    await dbConn.run(
      `UPDATE planner_user_settings SET automation_token = ?, updated_at = ? WHERE user_id = ?`,
      [createAutomationToken(), now, userId]
    );
  }
};

const resolveAutomationUserId = async (dbConn, req) => {
  const bearer = String(req.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  const token = bearer || String(req.query?.token ?? '').trim();
  if (!token) return null;
  const row = await dbConn.get(
    'SELECT user_id FROM planner_user_settings WHERE automation_token = ? LIMIT 1',
    [token]
  );
  return row?.user_id ? String(row.user_id) : null;
};

/**
 * Every automation link the settings screen offers, token included, so the one
 * copied string is all a phone shortcut needs — no separate auth header to set
 * up in a mobile UI that makes headers awkward to enter.
 */
const buildAutomationUrls = (req, token) => {
  const proto = String(req.get('x-forwarded-proto') ?? req.protocol ?? 'https').split(',')[0].trim();
  const host = String(req.get('x-forwarded-host') ?? req.get('host') ?? '').split(',')[0].trim();
  const base = host ? `${proto}://${host}` : '';
  const q = `token=${encodeURIComponent(token)}`;
  return {
    startUrl: `${base}/api/automation/shift/start?${q}`,
    endUrl: `${base}/api/automation/shift/end?${q}`,
    // One list per link: a shortcut picker reads `All Keys` straight off the
    // response, with no dictionary to dig into first. `list` comes before the
    // token because the settings screen masks everything after it — the two
    // links would otherwise be shown as the same string.
    categoriesUrl: `${base}/api/automation/options?list=categories&${q}`,
    accountsUrl: `${base}/api/automation/options?list=accounts&${q}`,
    // Optional in the shortcut: leave it out and the amount is counted in the
    // wallet's default currency, which is what most days need.
    currenciesUrl: `${base}/api/automation/options?list=currencies&${q}`,
    transactionUrl: `${base}/api/automation/transaction?${q}`,
  };
};

const getPlannerUserSettings = async (dbConn, userId) => {
  await ensurePlannerUserSettings(dbConn, userId);
  const row = await dbConn.get(
    'SELECT default_shift_template_id FROM planner_user_settings WHERE user_id = ? LIMIT 1',
    [userId]
  );
  const raw = row?.default_shift_template_id;
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return { defaultShiftTemplateId: null };
  }
  const id = String(raw).trim();
  if (id === 'none') {
    return { defaultShiftTemplateId: 'none' };
  }
  const tpl = await dbConn.get(
    'SELECT id FROM planner_shift_templates WHERE user_id = ? AND id = ? LIMIT 1',
    [userId, id]
  );
  if (!tpl?.id) {
    await dbConn.run(
      `UPDATE planner_user_settings SET default_shift_template_id = NULL, updated_at = ? WHERE user_id = ?`,
      [new Date().toISOString(), userId]
    );
    return { defaultShiftTemplateId: null };
  }
  return { defaultShiftTemplateId: id };
};

const updatePlannerUserSettings = async (dbConn, userId, patch) => {
  await ensurePlannerUserSettings(dbConn, userId);
  if (patch.defaultShiftTemplateId === undefined) {
    return getPlannerUserSettings(dbConn, userId);
  }
  let stored = null;
  const next = patch.defaultShiftTemplateId;
  if (next === null || next === '') {
    stored = null;
  } else if (next === 'none') {
    stored = 'none';
  } else {
    const tpl = await dbConn.get(
      'SELECT id FROM planner_shift_templates WHERE user_id = ? AND id = ? LIMIT 1',
      [userId, String(next)]
    );
    if (!tpl?.id) {
      return { error: 'TEMPLATE_NOT_FOUND' };
    }
    stored = String(tpl.id);
  }
  const now = new Date().toISOString();
  await dbConn.run(
    `UPDATE planner_user_settings SET default_shift_template_id = ?, updated_at = ? WHERE user_id = ?`,
    [stored, now, userId]
  );
  return getPlannerUserSettings(dbConn, userId);
};

const resolveShiftTemplateFields = async (dbConn, userId, templateId) => {
  if (!templateId || templateId === 'none') {
    return {
      templateId: null,
      salaryRate: 0,
      salaryAmount: 0,
      salaryCurrency: 'UAH',
      shiftNote: '',
    };
  }
  const tpl = await dbConn.get(
    `SELECT id, name, symbol, salary_rate, salary_amount, currency
     FROM planner_shift_templates
     WHERE user_id = ? AND id = ?
     LIMIT 1`,
    [userId, String(templateId)]
  );
  if (!tpl?.id) return null;
  return {
    templateId: String(tpl.id),
    salaryRate: Math.max(0, Number(tpl.salary_rate) || 0),
    salaryAmount: Math.max(0, Number(tpl.salary_amount) || 0),
    salaryCurrency: normalizeCurrency(tpl.currency) === 'PLN' ? 'PLN' : 'UAH',
    shiftNote: [String(tpl.name ?? '').trim(), String(tpl.symbol ?? '').trim()].filter(Boolean).join(' • '),
  };
};

const startActiveShiftForUser = async (dbConn, userId, options = {}) => {
  const userTimeZone = normalizeTimeZone(
    options.userTimeZone ?? (await getUserTimeZone(dbConn, userId))
  );
  const active = await dbConn.get(
    'SELECT started_at FROM bot_active_shifts WHERE user_id = ? LIMIT 1',
    [userId]
  );
  if (active?.started_at) {
    return { ok: false, code: 'ALREADY_ACTIVE', startedAt: active.started_at, userTimeZone };
  }
  const startedAt = options.startedAt ?? new Date().toISOString();
  const startedDay =
    options.startedDay ||
    dayFromIsoInZone(startedAt, userTimeZone) ||
    String(startedAt).slice(0, 10);
  const templateKey =
    options.templateId === undefined || options.templateId === null
      ? null
      : options.templateId === 'none'
        ? 'none'
        : String(options.templateId);
  const fields = await resolveShiftTemplateFields(dbConn, userId, templateKey);
  if (templateKey && templateKey !== 'none' && !fields) {
    return { ok: false, code: 'TEMPLATE_NOT_FOUND' };
  }
  const resolved = fields ?? {
    templateId: null,
    salaryRate: 0,
    salaryAmount: 0,
    salaryCurrency: 'UAH',
    shiftNote: '',
  };
  await dbConn.run(
    `INSERT INTO bot_active_shifts
     (user_id, started_at, started_day, template_id, salary_rate, salary_amount, salary_currency, shift_note, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
      started_at = excluded.started_at,
      started_day = excluded.started_day,
      template_id = excluded.template_id,
      salary_rate = excluded.salary_rate,
      salary_amount = excluded.salary_amount,
      salary_currency = excluded.salary_currency,
      shift_note = excluded.shift_note,
      updated_at = excluded.updated_at`,
    [
      userId,
      startedAt,
      startedDay,
      resolved.templateId,
      resolved.salaryRate,
      resolved.salaryAmount,
      resolved.salaryCurrency,
      resolved.shiftNote,
      startedAt,
    ]
  );
  await upsertPlannerDay(dbConn, userId, startedDay, {
    hasShift: true,
    salaryRate: resolved.salaryRate,
    salaryAmount: resolved.salaryAmount,
    salaryCurrency: resolved.salaryCurrency === 'PLN' ? 'PLN' : 'UAH',
    note: resolved.shiftNote,
  });
  return {
    ok: true,
    startedAt,
    startedDay,
    userTimeZone,
    ...resolved,
  };
};

/**
 * За скільки проксі стоїть застосунок. Від цього залежить, чи вірити
 * `X-Forwarded-For`, тобто чи буде `req.ip` реальною адресою клієнта.
 *
 * Типово нуль — не вірити. Довіра до заголовка, якого проксі не переписує,
 * гірша за її відсутність: тоді адресу диктує сам клієнт і обмеження частоти
 * обходиться одним рядком у запиті. Вмикати варто рівно тоді, коли nginx
 * справді шле `X-Forwarded-For` (див. `setup_domain.js`).
 */
const TRUST_PROXY_HOPS = Number(process.env.TRUST_PROXY ?? 0);
app.set('trust proxy', Number.isFinite(TRUST_PROXY_HOPS) && TRUST_PROXY_HOPS > 0 ? TRUST_PROXY_HOPS : false);

/**
 * Лічильники запитів стоять найпершими — раніше за CORS і за обмеження
 * частоти. Інакше в метрики не потрапило б найцікавіше: відмови 429 і 403,
 * тобто саме ті випадки, заради яких на метрики й дивляться.
 */
const requestMetrics = createRequestMetrics();
app.use(requestMetrics.middleware);

const allowedOrigins = parseAllowedOrigins(process.env.CORS_ORIGINS);
app.use(
  cors((req, callback) => {
    const origin = req.headers?.origin;
    if (!isOriginAllowed({ origin, requestHost: req.headers?.host, allowedOrigins, isProduction: IS_PRODUCTION })) {
      const err = new Error('CORS origin denied');
      err.publicResponse = { status: 403, code: 'CORS_DENIED', error: 'CORS origin denied' };
      callback(err);
      return;
    }
    callback(null, {
      origin: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', AUTH_HEADER_NAME],
    });
  })
);

/**
 * Тіло запиту читається до будь-якої авторизації, тож спільний ліміт — це
 * стеля того, скільки байтів довільна людина з інтернету змусить сервер
 * прийняти. П'ятнадцять мегабайтів тут були заради одного маршруту зі скану
 * чека; решті вистачає мегабайта, а чек отримує свій ліміт окремо.
 */
const RECEIPT_SCAN_PATH = '/api/receipts/scan';
const parseJsonBody = express.json({ limit: '1mb' });
const parseReceiptJsonBody = express.json({ limit: '12mb' });
app.use((req, res, next) =>
  (req.path === RECEIPT_SCAN_PATH ? parseReceiptJsonBody : parseJsonBody)(req, res, next)
);

/**
 * Груба стеля на потік до API — остання лінія, до будь-якої авторизації.
 *
 * Рахується адресою, і за nginx без `X-Forwarded-For` вона в усіх однакова:
 * тоді це спільна стеля на весь застосунок, а не на клієнта. Так і задумано —
 * від флуду вона рятує в обох випадках, а ліміти, які мають розділяти
 * користувачів, стоять нижче й рахуються не адресою. З `TRUST_PROXY=1` стає
 * персональною. Значення підняти через `API_RATE_LIMIT_PER_MIN`.
 */
/**
 * Скільки копій API працює поруч. Лічильники частоти живуть у памʼяті процесу,
 * тож при кластері кожна копія рахувала б свою квоту — і спільна стеля
 * помножилася б на кількість воркерів. Ділення повертає її на місце.
 *
 * Поділ приблизний: pm2 роздає зʼєднання по черзі, тож один клієнт бачить
 * приблизно 1/N своєї квоти на кожному воркері. Точну стелю за адресою тримає
 * nginx (`limit_req_zone`, див. `server/nginx-config.js`) — там лічильник
 * справді спільний. Ці ж лишаються другим шаром і рахуються за `user_id`.
 */
const API_INSTANCES = Math.max(1, Number(process.env.DENGA_API_INSTANCES) || 1);
const perInstanceLimit = (total) => Math.max(1, Math.ceil(total / API_INSTANCES));

const API_RATE_LIMIT_PER_MIN = perInstanceLimit(Number(process.env.API_RATE_LIMIT_PER_MIN) || 600);
const ipRateLimit = rateLimitMiddleware({ windowMs: 60_000, max: API_RATE_LIMIT_PER_MIN, keyFn: clientIpKey });
app.use('/api', ipRateLimit);
// Prevent caching of index.html so updates are visible immediately
app.use((req, res, next) => {
  if (req.path === '/' || req.path === '/index.html') {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});

/**
 * Vite складає бандли з хешем у назві (`index-CzPw3AQs.js`), тож вміст за
 * конкретним іменем не змінюється ніколи: новий білд — нове імʼя. Такі файли
 * можна кешувати назавжди, і `immutable` каже браузеру навіть не питати про
 * зміни умовним запитом.
 *
 * Досі вони їхали з типовим `max-age=0`, тобто на кожне відкриття застосунку
 * браузер робив по запиту на файл — хай і з відповіддю 304. Заголовок ставиться
 * тут, а не в nginx, щоб не було двох різних `Cache-Control` в одній відповіді
 * і щоб поведінка збігалася в розробці й у бою.
 *
 * `index.html` під це не потрапляє: він єдиний, хто знає імена поточних
 * бандлів, і кешувати його не можна — вище він явно позначений `no-store`.
 */
const HASHED_ASSET_RE = /[.-][A-Za-z0-9_-]{8,}\.(js|css|woff2?|ttf|svg|png|jpg|jpeg|webp|avif)$/;
app.use(
  express.static(path.join(__dirname, '../dist'), {
    setHeaders: (res, filePath) => {
      if (HASHED_ASSET_RE.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  })
);

const db = await initDb();
// Перенесення валюти з примітки в колонку більше не виконується при кожному
// старті: воно стало міграцією `002-legacy-transaction-currency-from-note`.
// Раніше цей крок читав усі транзакції всіх користувачів на кожен запуск
// сервера — і майже завжди не знаходив чого переносити.
await backfillUserAutomationDefaults(db);
const backupChatRaw = process.env.TELEGRAM_BACKUP_CHAT_ID;
const backupChatId =
  typeof backupChatRaw === 'string' && backupChatRaw.trim() !== '' ? Number(backupChatRaw.trim()) : NaN;
// Бекап робить рівно один процес: N копій, що пишуть знімки одного файлу в
// один каталог, лише витрачали б диск і плутали ротацію.
if (RUNS_BOT) {
  startScheduledDatabaseBackups(db, getDatabasePath(), {
    bot,
    telegramChatId: Number.isFinite(backupChatId) ? backupChatId : null,
  });
}


// --- Bot Logic ---

const CATEGORIES = BOT_TRANSACTION_CATEGORIES;
const BOT_CATEGORY_OPTIONS = CATEGORIES.filter((c) => c.id !== 'other_income' && c.id !== 'other_expense');

/**
 * Незавершені розмови з ботом.
 *
 * Кожен запис прибирається, коли людина доводить дію до кінця. Але якщо вона
 * просто закриває чат, запис лишався назавжди — і на тисячі людей це процес,
 * що поволі росте й не віддає памʼять до перезапуску.
 *
 * Година — свідомо щедрий строк: усі три сценарії й так уміють жити без
 * запису («Запит застарів. Запустіть /shift_start ще раз»), тож зайва пауза
 * тут коштує лише повторної команди.
 */
const PENDING_CONVERSATION_TTL_MS = 60 * 60 * 1000;
const pendingTransactions = createExpiringMap({ ttlMs: PENDING_CONVERSATION_TTL_MS });
const pendingShiftStarts = createExpiringMap({ ttlMs: PENDING_CONVERSATION_TTL_MS });
const pendingSmartTransactions = createExpiringMap({ ttlMs: PENDING_CONVERSATION_TTL_MS });
/** Лише позначка часу для тротлінга у три секунди — довше зберігати нема сенсу. */
const lastTransactionImageByUser = createExpiringMap({ ttlMs: 5 * 60 * 1000 });
const TRANSACTION_IMAGE_RATE_LIMIT_MS = 3000;

/**
 * Запис операції, підтвердженої в чаті бота.
 *
 * Той самий порядок, що й у `POST /api/transactions`: перевірка боргу й курсу,
 * запис і зміна балансу — одним неподільним кроком під локом. Раніше ввід
 * голого числа писав рядок і баланс двома окремими запитами без жодної
 * перевірки: збій на балансі лишав записану операцію, яка нічого не рухала, а
 * борг міг піти в мінус.
 *
 * @returns {Promise<{ ok: true } | { ok: false, code: string }>} відмова — лише
 *   з передбачуваних причин (немає курсу, борг у мінус); решта помилок летить далі
 */
const saveBotTransaction = async (transaction) => {
  // Курс — до входу в транзакцію: тримати лок запису на мережі не можна.
  const convert = await buildAccountUnitConverter();
  try {
    await withTransaction(db, async (tx, afterCommit) => {
      await assertTransactionPreconditions(tx, transaction.user_id, [{ tx: transaction, multiplier: 1 }], convert);
      await tx.run(
        'INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date, note, telegram_user_id, accountKey) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          transaction.id,
          transaction.user_id,
          transaction.amount,
          transaction.currency,
          transaction.categoryId,
          transaction.type,
          transaction.date,
          transaction.note,
          transaction.telegram_user_id,
          normalizeTxAccountKey(transaction.accountKey),
        ]
      );
      await applyTransactionEffects(tx, transaction.user_id, transaction, 1, convert);
      if (transaction.type === 'expense') {
        afterCommit(() => checkBudgetThresholdsAfterExpense(transaction.user_id, transaction.categoryId));
      }
    });
  } catch (error) {
    if (error instanceof TransactionRefused) return { ok: false, code: error.payload.code };
    throw error;
  }
  return { ok: true };
};

const SMART_DEBT_REFUSALS = {
  DEBT_NOT_FOUND: '⚠️ Не збережено: цього боргу вже немає.',
  PAYMENT_ACCOUNT_REQUIRED: '⚠️ Не збережено: повернення має прийти на банк чи готівку.',
  PAYMENT_RATE_UNAVAILABLE: '⚠️ Не збережено: немає курсу, щоб перерахувати суму.',
  ACCOUNT_DENOMINATION_MISMATCH: '⚠️ Не збережено: немає курсу, щоб перерахувати суму.',
};

/**
 * «Зберегти» на картці повернення боргу з вибраним боргом: переказ із боргу
 * на рахунок через ту саму дорогу, що й кнопка в застосунку. Сума в чаті могла
 * бути в іншій валюті, ніж борг чи рахунок, — її перераховує
 * `resolveDebtMovementAmounts`.
 */
async function saveSmartDebtRepayment(callbackQuery, chatId, messageId, pendingSmart, accountKey) {
  const userId = pendingSmart.userId;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(pendingSmart.date ?? ''))
    ? `${pendingSmart.date}T12:00:00.000Z`
    : new Date().toISOString();
  const note = pendingSmart.note ? stripAccountMarker(String(pendingSmart.note)).slice(0, 80) : null;
  const convert = await buildAccountUnitConverter();
  let outcome;
  try {
    outcome = await withTransaction(db, async (tx) => {
      const debt = await tx.get(
        `SELECT name, primary_currency AS primaryCurrency FROM account_portfolio
         WHERE user_id = ? AND account_key = ? AND section = 'debt' LIMIT 1`,
        [userId, pendingSmart.debtAccountKey]
      );
      const payment = await tx.get(
        'SELECT primary_currency AS primaryCurrency FROM account_portfolio WHERE user_id = ? AND account_key = ? LIMIT 1',
        [userId, accountKey]
      );
      if (!debt) throw new TransactionRefused({ status: 404, code: 'DEBT_NOT_FOUND', error: 'debt account not found' });
      if (!payment) {
        throw new TransactionRefused({ status: 400, code: 'PAYMENT_ACCOUNT_REQUIRED', error: 'payment account not found' });
      }
      const amounts = resolveDebtMovementAmounts({
        amount: pendingSmart.amount,
        currency: normalizeCurrency(pendingSmart.currency) || 'UAH',
        debtCurrency: debt.primaryCurrency,
        paymentCurrency: payment.primaryCurrency,
        convert,
      });
      if (!amounts) {
        throw new TransactionRefused({ status: 409, code: 'PAYMENT_RATE_UNAVAILABLE', error: 'no rate' });
      }
      const recorded = await recordDebtMovement(
        tx,
        userId,
        {
          debtAccountKey: pendingSmart.debtAccountKey,
          paymentAccountKey: accountKey,
          kind: 'repayment',
          ...amounts,
          date,
          note,
        },
        convert,
      );
      return { ...recorded, debtName: debt.name, debtCurrency: normalizeDenomination(debt.primaryCurrency) };
    });
  } catch (error) {
    if (!(error instanceof TransactionRefused)) {
      console.error('[smart-transaction] could not save debt repayment:', error);
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Не вдалося зберегти' });
      await replaceSmartTransactionMessage(chatId, messageId, '⚠️ Транзакцію не збережено. Спробуйте ще раз.');
      return;
    }
    const { code, available } = error.payload;
    const option = (pendingSmart.debtOptions ?? []).find((o) => o.key === pendingSmart.debtAccountKey);
    const text =
      code === 'DEBT_PAYMENT_EXCEEDS_BALANCE'
        ? `⚠️ Не збережено: повернення більше за борг${
            option ? ` (${formatSmartAmount(available ?? option.balance, option.currency)})` : ''
          }.`
        : SMART_DEBT_REFUSALS[code] ?? '⚠️ Транзакцію не збережено. Спробуйте ще раз.';
    await bot.answerCallbackQuery(callbackQuery.id, { text: 'Не збережено' });
    await replaceSmartTransactionMessage(chatId, messageId, text);
    return;
  }

  await bot.answerCallbackQuery(callbackQuery.id, { text: 'Збережено ✅' });
  const saved = buildSmartSavedPayload(pendingSmart, { emojiIds: smartTransactionEmojiIds });
  await replaceSmartTransactionMessage(chatId, messageId, {
    ...saved,
    text: `${saved.text}\n🤝 ${outcome.debtName}: лишилось ${formatSmartAmount(outcome.newAmount, outcome.debtCurrency)}`,
  });
}

/**
 * Build the category list (built-in + user's custom) passed to the smart parser.
 *
 * `includeOther` adds the catch-all pair. The bot's own keyboard leaves them
 * out — a chat flow can just be told the category — but a picker with no
 * "Інше" row leaves the user filing a stray purchase under something wrong.
 */
async function getSmartCategoriesForUser(userId, { includeOther = false } = {}) {
  let storedCategories = [];
  let legacyCategories = [];
  try {
    storedCategories = await db.all(
      'SELECT id, name, type FROM custom_categories WHERE user_id = ? ORDER BY updatedAt DESC',
      [userId]
    );
  } catch {
    storedCategories = [];
  }
  try {
    legacyCategories = await db.all(
      `SELECT categoryId AS id, type
       FROM transactions
       WHERE user_id = ? AND categoryId LIKE ?
       GROUP BY categoryId, type`,
      [userId, 'custom:%']
    );
  } catch {
    legacyCategories = [];
  }
  return buildSmartTransactionCategories({
    includeOther,
    storedCategories,
    legacyCategories,
  });
}

async function getSmartTransactionContext(userId) {
  let accounts = [];
  try {
    accounts = await db.all(
      'SELECT account_key AS accountKey, name FROM account_portfolio WHERE user_id = ? AND closed_at IS NULL ORDER BY sort_index ASC, account_key ASC',
      [userId]
    );
  } catch {
    accounts = [];
  }
  const [categories, reportSettings, userTimeZone] = await Promise.all([
    getSmartCategoriesForUser(userId, { includeOther: true }),
    getReportSettings(db, userId),
    getUserTimeZone(db, userId),
  ]);
  const today = formatDatePartsForZone(new Date().toISOString(), userTimeZone)?.day
    ?? new Date().toISOString().slice(0, 10);
  return {
    accounts: Array.isArray(accounts) ? accounts : [],
    categories,
    defaultCurrency: reportSettings.reportCurrency,
    today,
  };
}

/**
 * Повернення боргу, розпізнане в чаті, має зменшити конкретний борг — інакше
 * воно лягало простим доходом і роздувало статистику, а борг стояв на місці.
 *
 * Кнопки боргів зʼявляються, коли гроші прийшли на банк чи готівку: повернення
 * — це переказ із боргу на рахунок, і без рахунку його не провести. Борг,
 * названий у тексті, вибирається сам; «Без боргу» лишає старий простий дохід.
 */
async function loadSmartDebtChoice(userId, parsed, text) {
  if (parsed?.type !== 'income' || parsed?.categoryId !== 'debt_return') return {};
  const debts = await db.all(
    `SELECT account_key AS accountKey, name, primary_amount AS primaryAmount, primary_currency AS primaryCurrency
     FROM account_portfolio
     WHERE user_id = ? AND section = 'debt' AND debt_direction = 'owed_to_me' AND primary_amount > 0
       AND closed_at IS NULL
     ORDER BY primary_amount DESC
     LIMIT 6`,
    [userId]
  );
  if (!Array.isArray(debts) || debts.length === 0) return {};
  const accountKey = parsed.accountKey ? String(parsed.accountKey).trim().toLowerCase() : '';
  const account = accountKey
    ? await db.get('SELECT section FROM account_portfolio WHERE user_id = ? AND account_key = ? LIMIT 1', [
        userId,
        accountKey,
      ])
    : null;
  if (!account || !['bank', 'cash'].includes(account.section)) return { debtHint: true };
  const debtOptions = debts.map((debt) => ({
    key: String(debt.accountKey).toLowerCase(),
    name: String(debt.name ?? '').slice(0, 32),
    balance: Number(debt.primaryAmount) || 0,
    currency: normalizeDenomination(debt.primaryCurrency),
  }));
  const mentioned = pickDebtMentioned(text, debtOptions) ?? (debtOptions.length === 1 ? debtOptions[0] : null);
  return { debtOptions, debtAccountKey: mentioned?.key ?? null };
}

/** Без вибору боргу картка все одно має зʼявитися: повернення збережеться доходом. */
async function loadSmartDebtChoiceSafe(card) {
  return loadSmartDebtChoice(card.userId, card, card.sourceText).catch((error) => {
    console.warn('[smart-transaction] debt choice unavailable:', error?.message || error);
    return {};
  });
}

/**
 * Перемальовує картку на місці після вибору на ній. Той самий вибір удруге
 * Telegram відхиляє як «нічого не змінилось» — і це не біда. Інша відмова —
 * найімовірніше преміум-емодзі: тоді без них.
 */
async function renderSmartCard(chatId, messageId, card) {
  const confirmation = buildSmartConfirmationPayload(card, {
    today: card.today,
    emojiIds: smartTransactionEmojiIds,
  });
  try {
    await bot.editMessageText(confirmation.text, {
      chat_id: chatId,
      message_id: messageId,
      ...(confirmation.entities.length > 0 ? { entities: confirmation.entities } : {}),
      reply_markup: buildSmartTransactionKeyboard(smartTransactionEmojiIds, card),
    });
  } catch (error) {
    if (!isTelegramBadRequest(error)) throw error;
    if (confirmation.entities.length > 0) {
      await bot
        .editMessageText(buildSmartConfirmationPayload(card, { today: card.today }).text, {
          chat_id: chatId,
          message_id: messageId,
          reply_markup: buildSmartTransactionKeyboard({}, card),
        })
        .catch(() => undefined);
    }
  }
}

async function sendSmartTransactionConfirmation(msg, parsed, today) {
  const userId = String(msg.from.id);
  const chatId = msg.chat.id;
  if (!parsed?.isTransaction) return false;

  const sourceText = String(msg.text ?? msg.caption ?? '');
  const [accountRows, categories] = await Promise.all([
    db
      .all(
        `SELECT account_key AS accountKey, name, section, sort_index AS sortIndex, primary_currency AS currency
         FROM account_portfolio WHERE user_id = ? AND closed_at IS NULL`,
        [userId]
      )
      .catch(() => []),
    getSmartCategoriesForUser(userId, { includeOther: true }).catch(() => []),
  ]);
  const accountOptions = buildSmartAccountOptions(accountRows);
  // Рахунок, якого в тексті не назвали, бот ставить сам лише тоді, коли вибір
  // очевидний; інакше картка спитає.
  const guessed = parsed.accountKey ? null : guessSmartAccount(accountOptions, parsed.currency);
  const card = {
    userId,
    amount: parsed.amount,
    currency: parsed.currency,
    date: parsed.date,
    categoryId: parsed.categoryId,
    categoryName: parsed.categoryName,
    type: parsed.type,
    accountKey: parsed.accountKey ?? guessed?.key ?? null,
    accountName: parsed.accountName ?? guessed?.name ?? null,
    note: parsed.note,
    createdAt: Date.now(),
    today,
    sourceText,
    accountOptions,
    categoryOptions: buildSmartCategoryOptions(categories, parsed.type),
  };
  const pending = { ...card, ...(await loadSmartDebtChoiceSafe(card)) };
  const confirmation = buildSmartConfirmationPayload(pending, {
    today,
    emojiIds: smartTransactionEmojiIds,
  });
  let sent;
  try {
    sent = await bot.sendMessage(chatId, confirmation.text, {
      ...(confirmation.entities.length > 0 ? { entities: confirmation.entities } : {}),
      reply_markup: buildSmartTransactionKeyboard(smartTransactionEmojiIds, pending),
    });
  } catch (error) {
    if (!hasSmartTransactionPremiumEmoji || !isTelegramBadRequest(error)) throw error;
    console.warn('[smart-transaction] premium emoji rejected; using regular emoji:', error?.message || error);
    sent = await bot.sendMessage(chatId, buildSmartConfirmationPayload(pending, { today }).text, {
      reply_markup: buildSmartTransactionKeyboard({}, pending),
    });
  }
  pendingSmartTransactions.set(chatId, { ...pending, messageId: sent.message_id });
  return true;
}

// Attempt AI parsing of a free-text message and, on success, send a compact
// confirmation card. Returns true if a transaction was recognized.
/**
 * М'яка відмова, коли денна квота вичерпана.
 *
 * Саме м'яка: ручне додавання нікуди не зникло, і про це треба сказати. Мовчки
 * перестати відповідати було б гірше за будь-яку межу — людина вирішила б, що
 * бот зламався.
 */
const QUOTA_EXCEEDED_TEXT = {
  smart_transaction:
    '📊 На сьогодні ліміт розпізнавань вичерпано. Завтра він оновиться — а зараз додайте операцію через застосунок.',
  receipt_scan:
    '📊 На сьогодні ліміт розпізнавань скріншотів вичерпано. Завтра він оновиться.',
};

/** @returns true, якщо квоту зайнято й можна продовжувати. */
async function takeSmartQuota(msg, feature) {
  const quota = await consumeQuota(db, { userId: String(msg.from.id), feature });
  if (quota.allowed) return true;
  await bot.sendMessage(msg.chat.id, QUOTA_EXCEEDED_TEXT[feature]);
  return false;
}

async function trySmartTransaction(msg, text) {
  if (!(await takeSmartQuota(msg, 'smart_transaction'))) return false;
  const context = await getSmartTransactionContext(String(msg.from.id));
  const { result, reached } = await attemptSmartTransaction({
    text,
    ...context,
  });
  /*
   * Слот витрачає запит, що пішов назовні, — не сама спроба. Вимкнене
   * розпізнавання, приспаний ноутбук із моделлю, закритий порт: у всіх цих
   * випадках чужої квоти ми не торкнулись, тож і своєї людині рахувати нічого.
   * Інакше виходило найгірше поєднання: фіча лежить, а денний ліміт тане.
   */
  if (!reached) {
    await refundQuota(db, { userId: String(msg.from.id), feature: 'smart_transaction' });
  }
  const missText = buildSmartMissText(result);
  if (missText) {
    // У групі кожне повідомлення з цифрою — не обовʼязково до бота, і відповідь
    // на кожне була б спамом. Пояснення — лише в особистому чаті.
    if (msg.chat?.type === 'private') await bot.sendMessage(msg.chat.id, missText);
    return false;
  }
  return sendSmartTransactionConfirmation(msg, result, context.today);
}

async function trySmartTransactionImage(msg, image) {
  const chatId = msg.chat.id;
  const userId = String(msg.from.id);
  if (!isSmartTransactionEnabled()) {
    await bot.sendMessage(chatId, 'Розпізнавання транзакцій зі скріншотів ще не налаштоване.');
    return false;
  }
  const now = Date.now();
  const lastScan = lastTransactionImageByUser.get(userId) ?? 0;
  if (now - lastScan < TRANSACTION_IMAGE_RATE_LIMIT_MS) {
    await bot.sendMessage(chatId, 'Зачекайте кілька секунд перед наступним скріншотом.');
    return false;
  }
  lastTransactionImageByUser.set(userId, now);
  if (!(await takeSmartQuota(msg, 'receipt_scan'))) return false;
  try {
    await bot.sendChatAction(chatId, 'typing');
  } catch {
    // Chat actions are cosmetic; recognition should continue if Telegram rejects one.
  }
  const context = await getSmartTransactionContext(userId);
  const result = await parseTelegramTransactionImage({ bot, image, ...context });
  if (result.status === 'ok') {
    return sendSmartTransactionConfirmation(msg, result.transaction, context.today);
  }
  // Ці два випадки означають, що до провайдера ми не дійшли: зображення не
  // підійшло або сервіс не налаштований. Квоту таке не витрачає.
  if (result.status === 'too_large' || result.status === 'not_configured' || result.status === 'download_error') {
    await refundQuota(db, { userId, feature: 'receipt_scan' });
  }
  const messages = {
    too_large: 'Зображення завелике. Надішліть скрін як звичайне фото або файл до 1 МБ.',
    not_configured: 'OCR для скріншотів ще не налаштований на сервері.',
    rate_limited: 'Сервіс розпізнавання зараз перевантажений. Спробуйте трохи пізніше.',
    not_recognized: 'Не вдалося впевнено розпізнати транзакцію. Надішліть чіткіший скрін, де видно суму, продавця й дату.',
    download_error: 'Не вдалося завантажити зображення з Telegram. Спробуйте надіслати його ще раз.',
    provider_error: 'Не вдалося обробити зображення. Спробуйте ще раз пізніше.',
  };
  await bot.sendMessage(chatId, messages[result.status] || messages.provider_error);
  return false;
}

const replaceSmartTransactionMessage = async (chatId, messageId, content) => {
  if (!Number.isFinite(Number(messageId))) return;
  const payload = typeof content === 'string'
    ? { text: content, entities: [] }
    : { text: String(content?.text ?? ''), entities: content?.entities ?? [] };
  try {
    await bot.editMessageText(payload.text, {
      chat_id: chatId,
      message_id: Number(messageId),
      ...(payload.entities.length > 0 ? { entities: payload.entities } : {}),
      reply_markup: { inline_keyboard: [] },
    });
  } catch (err) {
    if (payload.entities.length > 0 && isTelegramBadRequest(err)) {
      try {
        await bot.editMessageText(payload.text, {
          chat_id: chatId,
          message_id: Number(messageId),
          reply_markup: { inline_keyboard: [] },
        });
        return;
      } catch {
        // Fall through to the warning below with the original, useful error.
      }
    }
    // Saving has already succeeded at this point; a deleted/old Telegram
    // message must not turn a committed transaction into an apparent failure.
    console.warn('[smart-transaction] could not replace confirmation message:', err?.message || err);
  }
};

/**
 * Категорії пікера в тому самому порядку, у якому їх пронумеровано в кнопках.
 *
 * Список ідентифікаторів записаний разом із карткою, а не будується наново:
 * між показом кнопок і натисканням людина могла завести нову категорію, і
 * свіжий список зсунув би номери — тап по «Продукти» списав би на «Паливо».
 * Категорії, видалені за цей час, відпадають однаково в обох викликах, тож
 * нумерація лишається спільною.
 */
const bankCardOptions = async (userId, card) => {
  let ids = [];
  try {
    const parsed = JSON.parse(String(card?.pickerIds ?? '[]'));
    ids = Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    ids = [];
  }
  const categories = await getSmartCategoriesForUser(userId, { includeOther: true });
  const byId = new Map(categories.map((c) => [String(c.id), c]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
};

/**
 * Кнопки на картці операції, яку записали без підтвердження.
 *
 * Тут дві дії, і обидві виправляють уже наявний запис: змінити категорію або
 * прибрати його зовсім. Зміна категорії заразом **запамʼятовується** для цього
 * торговця — інакше той самий магазин питав би про себе щотижня.
 *
 * Скасування картки не видаляє рядок `bank_inbox`, лише відвʼязує транзакцію:
 * рядок і далі тримає `external_id`, а без нього наступна доставка того самого
 * руху з банку створила б витрату, яку щойно прибрали.
 */
const handleBankCardCallback = async (callbackQuery, chatId, userId) => {
  const parsed = parseBankCallback(callbackQuery.data);
  const messageId = Number(callbackQuery.message?.message_id);
  const answer = (text) => bot.answerCallbackQuery(callbackQuery.id, text ? { text } : undefined);
  if (!parsed) {
    await answer();
    return;
  }

  const card = await db.get(
    `SELECT id, transaction_id AS transactionId, merchant, merchant_key AS merchantKey,
            amount, currency, type, account_name AS accountName, category_id AS categoryId,
            picker_ids AS pickerIds
     FROM bank_inbox
     WHERE id = ? AND user_id = ?
     LIMIT 1`,
    [parsed.cardId, userId],
  );
  if (!card) {
    await answer('Ця картка вже не діє');
    await replaceSmartTransactionMessage(
      chatId,
      messageId,
      '⌛ Звідси операція вже не редагується — відкрийте застосунок.',
    );
    return;
  }

  const editKeyboard = async (markup) => {
    try {
      await bot.editMessageReplyMarkup(markup, { chat_id: chatId, message_id: messageId });
    } catch (error) {
      // Та сама розкладка у відповідь на повторний тап — Telegram вважає це
      // помилкою, хоча користувач бачить рівно те, що хотів.
      if (!isTelegramBadRequest(error)) throw error;
    }
  };

  if (parsed.action === 'keep') {
    await editKeyboard(buildBankCardKeyboard(card.id));
    await answer();
    return;
  }

  if (!card.transactionId) {
    await answer('Цю операцію вже прибрано');
    return;
  }

  // Витрату могло звести з зарахуванням на іншу твою картку — тоді це вже
  // переказ, і категорія йому не потрібна. «Видалити» лишається: воно знімає
  // переказ цілком, з обох рахунків.
  if (parsed.action === 'categories' || parsed.action === 'pick') {
    const linked = await db.get('SELECT type FROM transactions WHERE user_id = ? AND id = ? LIMIT 1', [
      userId,
      card.transactionId,
    ]);
    if (linked?.type === 'transfer') {
      await answer('Це переказ між твоїми рахунками — категорії в нього немає');
      return;
    }
  }

  if (parsed.action === 'categories') {
    const options = await bankCardOptions(userId, card);
    if (options.length === 0) {
      await answer('Немає з чого обрати');
      return;
    }
    await editKeyboard(buildBankCategoryKeyboard(card.id, options));
    await answer();
    return;
  }

  const current = await db.get('SELECT * FROM transactions WHERE user_id = ? AND id = ? LIMIT 1', [
    userId,
    card.transactionId,
  ]);
  if (!current) {
    await db.run('UPDATE bank_inbox SET transaction_id = NULL WHERE id = ?', [card.id]);
    await answer('Операції вже немає');
    await replaceSmartTransactionMessage(chatId, messageId, '⌛ Цю операцію вже видалено в застосунку.');
    return;
  }

  const convert = await buildAccountUnitConverter();

  if (parsed.action === 'pick') {
    const options = await bankCardOptions(userId, card);
    const chosen = options[Number(parsed.index)];
    if (!chosen) {
      await answer('Категорію не знайдено');
      return;
    }
    const next = { ...current, categoryId: String(chosen.id) };
    try {
      await withTransaction(db, async (tx) => {
        // Категорія не завжди косметична: `debt_return` списує борг, а не
        // поповнює рахунок. Тому стара дія знімається, нова накладається — як
        // і при звичайному редагуванні операції.
        await assertTransactionPreconditions(
          tx,
          userId,
          [{ tx: current, multiplier: -1 }, { tx: next, multiplier: 1 }],
          convert,
        );
        await applyTransactionEffects(tx, userId, current, -1, convert);
        await applyTransactionEffects(tx, userId, next, 1, convert);
        await tx.run('UPDATE transactions SET categoryId = ? WHERE user_id = ? AND id = ?', [
          next.categoryId,
          userId,
          card.transactionId,
        ]);
        await tx.run('UPDATE bank_inbox SET category_id = ?, category_source = ? WHERE id = ?', [
          next.categoryId,
          'rule',
          card.id,
        ]);
        await rememberBankMerchantRule(tx, userId, card.merchantKey, next.categoryId, card.merchant);
      });
    } catch (error) {
      if (error instanceof TransactionRefused) {
        await answer('Так не вийде: баланс рахунку цього не дозволяє');
        return;
      }
      throw error;
    }
    await answer(`Тепер «${chosen.name}» — і надалі теж`);
    await replaceSmartTransactionMessage(
      chatId,
      messageId,
      buildBankCardResult({ ...card, categoryName: chosen.name }),
    );
    return;
  }

  if (parsed.action === 'drop') {
    try {
      await withTransaction(db, async (tx) => {
        await assertTransactionPreconditions(tx, userId, [{ tx: current, multiplier: -1 }], convert);
        await applyTransactionEffects(tx, userId, current, -1, convert);
        await tx.run('DELETE FROM transactions WHERE user_id = ? AND id = ?', [userId, card.transactionId]);
        await tx.run('UPDATE bank_inbox SET transaction_id = NULL WHERE id = ?', [card.id]);
      });
    } catch (error) {
      if (error instanceof TransactionRefused) {
        await answer('Не вийде прибрати: борг пішов би в мінус');
        return;
      }
      throw error;
    }
    await answer('Прибрано');
    await replaceSmartTransactionMessage(chatId, messageId, buildBankCardResult({ ...card, dropped: true }));
    return;
  }

  await answer();
};

const CUSTOM_CATEGORY_PREFIX = 'custom:';
const CUSTOM_CATEGORY_SEPARATOR = '|';

const normalizeCategoryName = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase();

const createCustomCategoryId = (name, icon = 'Tag', color = '#8E8E93') =>
  `${CUSTOM_CATEGORY_PREFIX}${encodeURIComponent(name.trim())}${CUSTOM_CATEGORY_SEPARATOR}${icon}${CUSTOM_CATEGORY_SEPARATOR}${encodeURIComponent(color)}`;

const parseCustomCategoryId = (id) => {
  if (typeof id !== 'string' || !id.startsWith(CUSTOM_CATEGORY_PREFIX)) return null;
  const raw = id.slice(CUSTOM_CATEGORY_PREFIX.length);
  const [encodedName, iconRaw, colorRaw] = raw.split(CUSTOM_CATEGORY_SEPARATOR);
  if (!encodedName) return null;
  try {
    const name = decodeURIComponent(encodedName).trim();
    if (!name) return null;
    const icon = iconRaw || 'Tag';
    const color = colorRaw ? decodeURIComponent(colorRaw) : '#8E8E93';
    return { name, icon, color };
  } catch {
    return null;
  }
};
const reportSettingsInlineKeyboard = (settings) => ({
  inline_keyboard: [
    [{ text: `Тижневий авто: ${settings.autoWeekly ? 'ON' : 'OFF'}`, callback_data: 'rep_toggle_weekly' }],
    [{ text: `Місячний авто: ${settings.autoMonthly ? 'ON' : 'OFF'}`, callback_data: 'rep_toggle_monthly' }],
    [{ text: `Час: ${settings.sendTime}`, callback_data: 'rep_time_info' }],
    [
      { text: 'Час 09:00', callback_data: 'rep_time_09:00' },
      { text: 'Час 21:00', callback_data: 'rep_time_21:00' },
    ],
    [{ text: 'Надіслати тижневий зараз', callback_data: 'rep_send_weekly' }],
    [{ text: 'Надіслати місячний зараз', callback_data: 'rep_send_monthly' }],
  ],
});
const BOT_COMMAND_LIST = [
  'Команди:',
  'Надішліть скріншот операції — я розпізнаю транзакцію',
  '/report_week — тижневий звіт',
  '/report_month — місячний звіт',
  '/advice — рекомендації по витратах',
  '/shift_start — почати зміну',
  '/shift_end — завершити зміну',
  '/emoji_ids — отримати ID преміум-емодзі',
  '«налаштування звітів» — авто-звіти й час надсилання',
].join('\n');

/**
 * Раніше тут висіла закріплена клавіатура з чотирма кнопками. Вона займала
 * пів екрана в чаті, куди й так приходять звіти, а всі її дії доступні
 * командами й звичайним текстом. `remove_keyboard` прибирає її і в тих чатах,
 * де Telegram уже встиг її запам'ятати.
 */
const sendBotCommandList = async (chatId) => {
  if (!bot) return;
  await bot.sendMessage(chatId, BOT_COMMAND_LIST, { reply_markup: { remove_keyboard: true } });
};
const sendReportSettingsPanel = async (chatId, userId, editMessageId) => {
  if (!bot) return;
  const settings = await getReportSettings(db, userId);
  const text = 'Керуйте звітами кнопками нижче:';
  if (Number.isFinite(Number(editMessageId))) {
    try {
      await bot.editMessageText(text, {
        chat_id: chatId,
        message_id: Number(editMessageId),
        reply_markup: reportSettingsInlineKeyboard(settings),
      });
      return;
    } catch {
      // fallback: send new message if edit is not possible
    }
  }
  await bot.sendMessage(chatId, text, { reply_markup: reportSettingsInlineKeyboard(settings) });
};

if (bot) {
  bot.onText(/\/start/, async (msg) => {
    await upsertBotUser(db, msg.from.id, msg.chat.id);
    await bot.sendMessage(
      msg.chat.id,
      '👋 Привіт!\n\nDenga — особистий фінансовий трекер.\nРахунки, витрати, звіти — все в одному місці.\n\nНадішли скріншот операції — я розпізнаю її та попрошу підтвердити.\nАбо відкрий застосунок 👇',
      {
        reply_markup: {
          inline_keyboard: [[
            { text: '🚀 Відкрити Denga', web_app: { url: 'https://denga.vibelearn.site' } }
          ]]
        }
      }
    );
  });
  bot.onText(/\/menu/i, async (msg) => {
    if (!msg.chat?.id) return;
    await sendBotCommandList(msg.chat.id);
  });
  bot.onText(/\/emoji_ids(?:@\w+)?/i, async (msg) => {
    if (!msg.chat?.id) return;
    const references = extractCustomEmojiReferences(msg);
    await bot.sendMessage(msg.chat.id, formatSmartTransactionEmojiSetup(references));
  });
  bot.onText(/\/report_week/i, async (msg) => {
    if (!msg.from?.id || !msg.chat?.id) return;
    const userId = String(msg.from.id);
    await upsertBotUser(db, msg.from.id, msg.chat.id);
    const tz = await getUserTimeZone(db, userId);
    await sendUserReport(db, userId, msg.chat.id, 'weekly', tz);
  });
  bot.onText(/\/report_month/i, async (msg) => {
    if (!msg.from?.id || !msg.chat?.id) return;
    const userId = String(msg.from.id);
    await upsertBotUser(db, msg.from.id, msg.chat.id);
    const tz = await getUserTimeZone(db, userId);
    await sendUserReport(db, userId, msg.chat.id, 'monthly', tz);
  });
  bot.onText(/\/advice(?:\s+(.+))?/i, async (msg, match) => {
    if (!msg.from?.id || !msg.chat?.id) return;
    const userId = String(msg.from.id);
    await upsertBotUser(db, msg.from.id, msg.chat.id);
    const tz = await getUserTimeZone(db, userId);
    await sendFinancialAdvice(db, userId, msg.chat.id, match?.[1], tz);
  });
  bot.onText(/\/report_time(?:\s+(.+))?/i, async (msg, match) => {
    if (!msg.from?.id || !msg.chat?.id) return;
    const userId = String(msg.from.id);
    await upsertBotUser(db, msg.from.id, msg.chat.id);
    const next = parseSendTime(match?.[1] ?? '');
    if (!next) {
      bot.sendMessage(msg.chat.id, 'Формат: /report_time HH:MM (наприклад, /report_time 21:00)');
      return;
    }
    const settings = await updateReportSettings(db, userId, { sendTime: next });
    bot.sendMessage(msg.chat.id, `✅ Час авто-звітів оновлено: ${settings.sendTime}`);
  });
  bot.onText(/\/report_auto_week(?:\s+(.+))?/i, async (msg, match) => {
    if (!msg.from?.id || !msg.chat?.id) return;
    const userId = String(msg.from.id);
    await upsertBotUser(db, msg.from.id, msg.chat.id);
    const on = parseOnOff(match?.[1] ?? '');
    if (on === null) {
      bot.sendMessage(msg.chat.id, 'Формат: /report_auto_week on|off');
      return;
    }
    const settings = await updateReportSettings(db, userId, { autoWeekly: on });
    bot.sendMessage(msg.chat.id, `✅ Тижневий авто-звіт: ${settings.autoWeekly ? 'ON' : 'OFF'}`);
  });
  bot.onText(/\/report_auto_month(?:\s+(.+))?/i, async (msg, match) => {
    if (!msg.from?.id || !msg.chat?.id) return;
    const userId = String(msg.from.id);
    await upsertBotUser(db, msg.from.id, msg.chat.id);
    const on = parseOnOff(match?.[1] ?? '');
    if (on === null) {
      bot.sendMessage(msg.chat.id, 'Формат: /report_auto_month on|off');
      return;
    }
    const settings = await updateReportSettings(db, userId, { autoMonthly: on });
    bot.sendMessage(msg.chat.id, `✅ Місячний авто-звіт: ${settings.autoMonthly ? 'ON' : 'OFF'}`);
  });
  const sendBotShiftStartPicker = async (chatId, userId, userTimeZone) => {
    const templates = await db.all(
      `SELECT id, name, symbol, salary_rate, salary_amount, currency
       FROM planner_shift_templates
       WHERE user_id = ?
       ORDER BY updated_at DESC
       LIMIT 20`,
      [userId]
    );
    const startedAt = new Date().toISOString();
    const startedDay = dayFromIsoInZone(startedAt, userTimeZone) || startedAt.slice(0, 10);
    pendingShiftStarts.set(chatId, {
      userId,
      startedAt,
      startedDay,
      userTimeZone,
      createdAt: Date.now(),
    });
    const templateButtons = Array.isArray(templates)
      ? templates.map((tpl) => [{ text: formatShiftTemplateLabel(tpl).slice(0, 48), callback_data: `shift_tpl_${tpl.id}` }])
      : [];
    templateButtons.unshift([{ text: 'Без шаблону', callback_data: 'shift_tpl_none' }]);
    bot.sendMessage(chatId, 'Оберіть шаблон зміни:', { reply_markup: { inline_keyboard: templateButtons } });
  };

  const botStartShiftWithDefault = async (msg) => {
    if (!msg.from?.id || !msg.chat?.id) return;
    const userId = String(msg.from.id);
    await upsertBotUser(db, msg.from.id, msg.chat.id);
    const userTimeZone = await getUserTimeZone(db, userId);
    const plannerSettings = await getPlannerUserSettings(db, userId);
    const defaultId = plannerSettings.defaultShiftTemplateId;
    if (!defaultId) {
      bot.sendMessage(
        msg.chat.id,
        'Шаблон за замовчуванням не заданий. Відкрийте планер у Denga → «Шаблон за замовчуванням», або надішліть /shift_start.'
      );
      return;
    }
    const result = await startActiveShiftForUser(db, userId, {
      templateId: defaultId,
      userTimeZone,
    });
    if (!result.ok) {
      if (result.code === 'ALREADY_ACTIVE') {
        bot.sendMessage(msg.chat.id, `⚠️ Зміна вже розпочата о ${parseTimeFromIso(result.startedAt, userTimeZone)}.`);
        return;
      }
      if (result.code === 'TEMPLATE_NOT_FOUND') {
        bot.sendMessage(msg.chat.id, '⚠️ Шаблон за замовчуванням не знайдено. Оновіть налаштування в планері.');
        return;
      }
      return;
    }
    bot.sendMessage(
      msg.chat.id,
      `🟢 Зміну розпочато (${parseTimeFromIso(result.startedAt, userTimeZone)}). Синхронізовано з календарем.`
    );
  };

  bot.onText(/\/shift_start_default/i, async (msg) => {
    await botStartShiftWithDefault(msg);
  });
  bot.onText(/\/shift_start/i, async (msg) => {
    if (!msg.from?.id || !msg.chat?.id) return;
    const userId = String(msg.from.id);
    await upsertBotUser(db, msg.from.id, msg.chat.id);
    const userTimeZone = await getUserTimeZone(db, userId);
    const active = await db.get(
      'SELECT started_at FROM bot_active_shifts WHERE user_id = ? LIMIT 1',
      [userId]
    );
    if (active?.started_at) {
      bot.sendMessage(msg.chat.id, `⚠️ Зміна вже розпочата о ${parseTimeFromIso(active.started_at, userTimeZone)}.`);
      return;
    }
    await sendBotShiftStartPicker(msg.chat.id, userId, userTimeZone);
  });
  bot.onText(/\/shift_end/i, async (msg) => {
    if (!msg.from?.id || !msg.chat?.id) return;
    const userId = String(msg.from.id);
    await upsertBotUser(db, msg.from.id, msg.chat.id);
    const userTimeZone = await getUserTimeZone(db, userId);
    const active = await db.get(
      'SELECT started_at, started_day, template_id, salary_rate, salary_amount, salary_currency, shift_note FROM bot_active_shifts WHERE user_id = ? LIMIT 1',
      [userId]
    );
    if (!active?.started_at) {
      bot.sendMessage(msg.chat.id, '⚠️ Активної зміни немає. Використайте /shift_start.');
      return;
    }
    const startedMs = shiftStartedAtToUtcMs(active.started_at, userTimeZone);
    if (!Number.isFinite(startedMs)) {
      await db.run('DELETE FROM bot_active_shifts WHERE user_id = ?', [userId]);
      bot.sendMessage(msg.chat.id, '⚠️ Стан зміни був пошкоджений. Почніть нову через /shift_start.');
      return;
    }
    const deleteActive = await db.run(
      'DELETE FROM bot_active_shifts WHERE user_id = ? AND started_at = ?',
      [userId, active.started_at]
    );
    if (!deleteActive?.changes) {
      bot.sendMessage(msg.chat.id, '⚠️ Зміну вже завершено. Оновіть календар.');
      return;
    }
    const now = new Date();
    const diffHours = Math.max(0, (now.getTime() - startedMs) / (1000 * 60 * 60));
    const roundedHours = Number(diffHours.toFixed(2));
    const day = String(active.started_day || dayFromIsoInZone(active.started_at, userTimeZone) || active.started_at.slice(0, 10));
    const shiftSalaryRate = Number(active.salary_rate) || 0;
    const shiftSalaryAmount = Number(active.salary_amount) || 0;
    const shiftSalaryCurrency = normalizeCurrency(active.salary_currency) === 'PLN' ? 'PLN' : 'UAH';
    const baseNote = String(active.shift_note ?? '').trim();
    let salaryAmount = shiftSalaryAmount;
    if (salaryAmount <= 0 && shiftSalaryRate > 0 && roundedHours > 0) {
      salaryAmount = Number((shiftSalaryRate * roundedHours).toFixed(2));
    }
    const nowIso = now.toISOString();
    const entryNote = baseNote || buildBotShiftNote(active.started_at, nowIso, userTimeZone);
    await insertFinishedShiftEntry(
      db,
      userId,
      day,
      {
        startedAt: String(active.started_at),
        endedAt: nowIso,
        workedHours: roundedHours,
        salaryRate: shiftSalaryRate,
        salaryAmount,
        salaryCurrency: shiftSalaryCurrency,
        note: entryNote,
        templateId: active.template_id ? String(active.template_id) : null,
      },
      userTimeZone,
    );
    bot.sendMessage(
      msg.chat.id,
      `🔴 Зміну завершено (${parseTimeFromIso(now.toISOString(), userTimeZone)}). Відпрацьовано: ${formatHoursAsHoursMinutes(roundedHours)}.`
    );
  });

  bot.on('message', async (msg) => {
    if (!msg.from?.id || !msg.chat?.id) return;
    await upsertBotUser(db, msg.from.id, msg.chat.id);
    const transactionImage = getTelegramTransactionImage(msg);
    if (transactionImage) {
      await trySmartTransactionImage(msg, transactionImage);
      return;
    }
    if (!msg.text || msg.text.startsWith('/')) return;
    const text = msg.text.trim();
    const normalizedText = text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s/]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      /(^| )почати зміну($| )/i.test(normalizedText) ||
      /(^| )начать смену($| )/i.test(normalizedText) ||
      /(^| )start shift($| )/i.test(normalizedText) ||
      normalizedText === 'почати зміну' ||
      normalizedText === '🟢 почати зміну'
    ) {
      const userId = String(msg.from.id);
      const plannerSettings = await getPlannerUserSettings(db, userId);
      if (plannerSettings.defaultShiftTemplateId) {
        await botStartShiftWithDefault(msg);
        return;
      }
      bot.processUpdate({
        update_id: Date.now(),
        message: {
          ...msg,
          text: '/shift_start',
        },
      });
      return;
    }
    if (
      /(^| )завершити зміну($| )/i.test(normalizedText) ||
      /(^| )закончить смену($| )/i.test(normalizedText) ||
      /(^| )end shift($| )/i.test(normalizedText) ||
      normalizedText === 'завершити зміну' ||
      normalizedText === '🔴 завершити зміну'
    ) {
      bot.processUpdate({
        update_id: Date.now() + 1,
        message: {
          ...msg,
          text: '/shift_end',
        },
      });
      return;
    }
    if (
      /(^| )записати транзакції($| )/i.test(normalizedText) ||
      /(^| )записати транзакцію($| )/i.test(normalizedText) ||
      /(^| )record transaction(s)?($| )/i.test(normalizedText)
    ) {
      bot.sendMessage(
        msg.chat.id,
        'Добре. Надішліть суму числом (наприклад, 100), і я збережу транзакцію.'
      );
      return;
    }
    if (
      /(^| )тижнев(ий|ого) звіт($| )/i.test(normalizedText) ||
      /(^| )weekly report($| )/i.test(normalizedText) ||
      normalizedText === '📊 тижневий звіт'
    ) {
      bot.processUpdate({
        update_id: Date.now() + 2,
        message: {
          ...msg,
          text: '/report_week',
        },
      });
      return;
    }
    if (
      /(^| )місячн(ий|ого) звіт($| )/i.test(normalizedText) ||
      /(^| )monthly report($| )/i.test(normalizedText) ||
      normalizedText === '📅 місячний звіт'
    ) {
      bot.processUpdate({
        update_id: Date.now() + 3,
        message: {
          ...msg,
          text: '/report_month',
        },
      });
      return;
    }
    if (
      /(^| )рекомендац(ія|ії|ии)($| )/i.test(normalizedText) ||
      /(^| )совет(ы)?($| )/i.test(normalizedText) ||
      /(^| )advice($| )/i.test(normalizedText) ||
      normalizedText === 'рекомендації'
    ) {
      bot.processUpdate({
        update_id: Date.now() + 4,
        message: {
          ...msg,
          text: '/advice',
        },
      });
      return;
    }
    if (normalizedText === 'налаштування звітів' || normalizedText === 'настройки отчетов' || normalizedText === 'report settings') {
      await sendReportSettingsPanel(msg.chat.id, String(msg.from.id));
      return;
    }
    const amount = Number(msg.text.replace(',', '.').trim());
    if (!Number.isFinite(amount) || amount <= 0) {
      // Free-text with a digit → try smart (AI) parsing. The answer is a
      // confirmation card or, in a private chat, a short note on why not.
      if (isSmartTransactionEnabled() && /\d/.test(text)) {
        await trySmartTransaction(msg, text);
      }
      return;
    }
    // Голе число рахується у валюті гаманця — тій самій, що й у розумному
    // розборі та в ярликах. Валюта фіксується тут, щоб у підтвердженні стояла
    // та, яку людина бачила в питанні.
    const { reportCurrency } = await getReportSettings(db, String(msg.from.id));
    pendingTransactions.set(msg.chat.id, {
      userId: String(msg.from.id),
      amount,
      currency: reportCurrency,
      createdAt: Date.now(),
    });
    const keyboard = {
      inline_keyboard: BOT_CATEGORY_OPTIONS.map((c) => [{ text: c.name, callback_data: `cat_${c.id}` }]),
    };
    bot.sendMessage(msg.chat.id, `Виберіть категорію для суми ${amount} ${reportCurrency}:`, { reply_markup: keyboard });
  });

  bot.on('callback_query', async (callbackQuery) => {
    const chatId = callbackQuery.message?.chat?.id;
    if (!chatId) {
      bot.answerCallbackQuery(callbackQuery.id);
      return;
    }
    if (!callbackQuery.data) {
      bot.answerCallbackQuery(callbackQuery.id);
      return;
    }
    const cbUserId = String(callbackQuery.from.id);
    if (callbackQuery.data.startsWith('rep_')) {
      await upsertBotUser(db, callbackQuery.from.id, chatId);
      if (callbackQuery.data === 'rep_toggle_weekly') {
        const settings = await getReportSettings(db, cbUserId);
        await updateReportSettings(db, cbUserId, { autoWeekly: !settings.autoWeekly });
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Оновлено weekly авто-звіт' });
        await sendReportSettingsPanel(chatId, cbUserId, callbackQuery.message?.message_id);
        return;
      }
      if (callbackQuery.data === 'rep_toggle_monthly') {
        const settings = await getReportSettings(db, cbUserId);
        await updateReportSettings(db, cbUserId, { autoMonthly: !settings.autoMonthly });
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Оновлено monthly авто-звіт' });
        await sendReportSettingsPanel(chatId, cbUserId, callbackQuery.message?.message_id);
        return;
      }
      if (callbackQuery.data === 'rep_send_weekly') {
        const tz = await getUserTimeZone(db, cbUserId);
        await sendUserReport(db, cbUserId, chatId, 'weekly', tz);
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Тижневий звіт надіслано' });
        return;
      }
      if (callbackQuery.data === 'rep_send_monthly') {
        const tz = await getUserTimeZone(db, cbUserId);
        await sendUserReport(db, cbUserId, chatId, 'monthly', tz);
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Місячний звіт надіслано' });
        return;
      }
      if (callbackQuery.data.startsWith('rep_time_')) {
        const value = callbackQuery.data.replace('rep_time_', '');
        const parsed = parseSendTime(value);
        if (!parsed) {
          await bot.answerCallbackQuery(callbackQuery.id, { text: 'Невірний формат часу' });
          return;
        }
        await updateReportSettings(db, cbUserId, { sendTime: parsed });
        await bot.answerCallbackQuery(callbackQuery.id, { text: `Час змінено на ${parsed}` });
        await sendReportSettingsPanel(chatId, cbUserId, callbackQuery.message?.message_id);
        return;
      }
      if (callbackQuery.data === 'rep_time_info') {
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Оберіть час кнопками 09:00 або 21:00' });
        return;
      }
      await bot.answerCallbackQuery(callbackQuery.id);
      return;
    }

    // Картка операції, яку записали без підтвердження (банк або ярлик).
    // Кнопки тут виправляють уже зроблений запис, а не вирішують його долю.
    if (parseBankCallback(callbackQuery.data)) {
      await handleBankCardCallback(callbackQuery, chatId, cbUserId);
      return;
    }

    const debtChoice = parseSmartDebtCallback(callbackQuery.data);
    if (debtChoice) {
      const pendingSmart = pendingSmartTransactions.get(chatId);
      const callbackMessageId = Number(callbackQuery.message?.message_id);
      const options = Array.isArray(pendingSmart?.debtOptions) ? pendingSmart.debtOptions : [];
      if (
        !pendingSmart
        || pendingSmart.userId !== cbUserId
        || Number(pendingSmart.messageId) !== callbackMessageId
        || (debtChoice.index !== null && !options[debtChoice.index])
      ) {
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Запит застарів. Надішліть ще раз.' });
        return;
      }
      // Вибір лише міняє картку; записується все тільки після «Зберегти».
      const next = {
        ...pendingSmart,
        debtAccountKey: debtChoice.index === null ? null : options[debtChoice.index].key,
      };
      pendingSmartTransactions.set(chatId, next);
      await bot.answerCallbackQuery(callbackQuery.id);
      await renderSmartCard(chatId, callbackMessageId, next);
      return;
    }

    // Рахунок і категорія на картці: питання, коли їх бракує, і зміна вгаданого.
    const fillChoice = parseSmartFillCallback(callbackQuery.data);
    if (fillChoice) {
      const pendingSmart = pendingSmartTransactions.get(chatId);
      const callbackMessageId = Number(callbackQuery.message?.message_id);
      let next =
        pendingSmart
        && pendingSmart.userId === cbUserId
        && Number(pendingSmart.messageId) === callbackMessageId
        && Date.now() - Number(pendingSmart.createdAt ?? 0) <= 10 * 60 * 1000
          ? applySmartFillChoice(pendingSmart, fillChoice)
          : null;
      if (!next) {
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Запит застарів. Надішліть ще раз.' });
        return;
      }
      // Борг залежить від рахунку й категорії: повернення списує борг лише на
      // банк чи готівку. Тож після нового вибору кнопки боргів рахуються наново.
      if (fillChoice.action === 'choose') {
        const { debtOptions, debtAccountKey, debtHint, ...rest } = next;
        next = { ...rest, ...(await loadSmartDebtChoiceSafe(rest)) };
      }
      pendingSmartTransactions.set(chatId, next);
      await bot.answerCallbackQuery(callbackQuery.id);
      await renderSmartCard(chatId, callbackMessageId, next);
      return;
    }

    if (
      callbackQuery.data === 'smart_save'
      || callbackQuery.data === 'smart_edit'
      || callbackQuery.data === 'smart_cancel'
    ) {
      const pendingSmart = pendingSmartTransactions.get(chatId);
      const callbackMessageId = Number(callbackQuery.message?.message_id);
      const matchesPendingMessage =
        pendingSmart
        && pendingSmart.userId === cbUserId
        && Number(pendingSmart.messageId) === callbackMessageId;
      if (
        !matchesPendingMessage ||
        Date.now() - Number(pendingSmart.createdAt ?? 0) > 10 * 60 * 1000
      ) {
        // Clicking an older card must not invalidate a newer pending one in
        // the same chat. Delete only the card this callback actually belongs to.
        if (matchesPendingMessage) pendingSmartTransactions.delete(chatId);
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Запит застарів. Надішліть ще раз.' });
        await replaceSmartTransactionMessage(
          chatId,
          callbackMessageId,
          '⌛ Підтвердження застаріло. Надішліть транзакцію ще раз.',
        );
        return;
      }
      // Кнопки «Зберегти» на картці з питанням немає, але стара картка чи
      // подвійний тап можуть її натиснути: недозаповнене не зберігається.
      // Відкритий власноруч список — не порожнє поле, тож `picking` тут не рахується.
      const openQuestion =
        callbackQuery.data === 'smart_save' ? nextSmartQuestion({ ...pendingSmart, picking: null }) : null;
      if (openQuestion) {
        await bot.answerCallbackQuery(callbackQuery.id, {
          text: openQuestion === 'account' ? 'Спершу оберіть рахунок' : 'Спершу оберіть категорію',
        });
        return;
      }
      pendingSmartTransactions.delete(chatId);
      if (callbackQuery.data === 'smart_cancel') {
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Скасовано' });
        await replaceSmartTransactionMessage(chatId, callbackMessageId, 'Транзакцію скасовано');
        return;
      }
      if (callbackQuery.data === 'smart_edit') {
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Надішліть виправлений текст' });
        await replaceSmartTransactionMessage(
          chatId,
          callbackMessageId,
          '✏️ Надішліть виправлену транзакцію одним повідомленням.',
        );
        return;
      }
      const accountKey = pendingSmart.accountKey
        ? String(pendingSmart.accountKey).trim().toLowerCase()
        : null;
      if (pendingSmart.debtAccountKey && accountKey) {
        await saveSmartDebtRepayment(callbackQuery, chatId, callbackMessageId, pendingSmart, accountKey);
        return;
      }
      const note = pendingSmart.note ? stripAccountMarker(String(pendingSmart.note)) : 'Added via Telegram Bot';
      const transaction = {
        accountKey,
        id: uuidv4(),
        user_id: pendingSmart.userId,
        amount: pendingSmart.amount,
        currency: normalizeCurrency(pendingSmart.currency) || 'UAH',
        categoryId: pendingSmart.categoryId,
        type: pendingSmart.type,
        date: /^\d{4}-\d{2}-\d{2}$/.test(String(pendingSmart.date ?? ''))
          ? `${pendingSmart.date}T12:00:00.000Z`
          : new Date().toISOString(),
        note,
        telegram_user_id: callbackQuery.from.id,
      };
      let saved;
      try {
        saved = await saveBotTransaction(transaction);
      } catch (err) {
        console.error('[smart-transaction] could not save confirmed transaction:', err);
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Не вдалося зберегти' });
        await replaceSmartTransactionMessage(
          chatId,
          callbackMessageId,
          '⚠️ Транзакцію не збережено. Спробуйте ще раз.',
        );
        return;
      }
      if (!saved.ok && saved.code === 'ACCOUNT_DENOMINATION_MISMATCH') {
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Немає курсу для перерахунку' });
        await replaceSmartTransactionMessage(
          chatId,
          callbackMessageId,
          '⚠️ Не збережено: немає курсу, щоб перерахувати суму на вибраний рахунок.',
        );
        return;
      }
      if (!saved.ok) {
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Недостатньо коштів' });
        await replaceSmartTransactionMessage(
          chatId,
          callbackMessageId,
          '⚠️ Не збережено: операція перевищує доступний залишок боргового рахунку.',
        );
        return;
      }
      await bot.answerCallbackQuery(callbackQuery.id, { text: 'Збережено ✅' });
      await replaceSmartTransactionMessage(
        chatId,
        callbackMessageId,
        buildSmartSavedPayload(pendingSmart, { emojiIds: smartTransactionEmojiIds }),
      );
      return;
    }

    if (callbackQuery.data.startsWith('shift_tpl_')) {
      const pendingShift = pendingShiftStarts.get(chatId);
      if (!pendingShift) {
        bot.answerCallbackQuery(callbackQuery.id, { text: 'Запит застарів. Запустіть /shift_start ще раз.' });
        return;
      }
      if (pendingShift.userId !== String(callbackQuery.from.id)) {
        bot.answerCallbackQuery(callbackQuery.id, { text: 'Ця дія не для цього користувача.' });
        return;
      }
      if (Date.now() - Number(pendingShift.createdAt ?? 0) > 10 * 60 * 1000) {
        pendingShiftStarts.delete(chatId);
        bot.answerCallbackQuery(callbackQuery.id, { text: 'Запит застарів. Запустіть /shift_start ще раз.' });
        return;
      }
      const picked = callbackQuery.data.replace('shift_tpl_', '');
      const userTimeZone = normalizeTimeZone(pendingShift.userTimeZone);
      const result = await startActiveShiftForUser(db, pendingShift.userId, {
        templateId: picked === 'none' ? 'none' : picked,
        startedAt: pendingShift.startedAt,
        startedDay: pendingShift.startedDay,
        userTimeZone,
      });
      if (!result.ok) {
        if (result.code === 'TEMPLATE_NOT_FOUND') {
          bot.answerCallbackQuery(callbackQuery.id, { text: 'Шаблон не знайдено.' });
          return;
        }
        if (result.code === 'ALREADY_ACTIVE') {
          bot.answerCallbackQuery(callbackQuery.id, { text: 'Зміна вже відкрита.' });
          pendingShiftStarts.delete(chatId);
          return;
        }
        bot.answerCallbackQuery(callbackQuery.id, { text: 'Не вдалося почати зміну.' });
        return;
      }
      pendingShiftStarts.delete(chatId);
      bot.answerCallbackQuery(callbackQuery.id);
      bot.sendMessage(
        chatId,
        `🟢 Зміну розпочато (${parseTimeFromIso(pendingShift.startedAt, userTimeZone)}). Синхронізовано з календарем.`
      );
      return;
    }

    const pending = pendingTransactions.get(chatId);
    if (!pending) {
      bot.answerCallbackQuery(callbackQuery.id, { text: 'Запит застарів. Надішліть суму ще раз.' });
      return;
    }
    if (pending.userId !== String(callbackQuery.from.id)) {
      bot.answerCallbackQuery(callbackQuery.id, { text: 'Ця дія не для цього користувача.' });
      return;
    }
    if (Date.now() - Number(pending.createdAt ?? 0) > 10 * 60 * 1000) {
      pendingTransactions.delete(chatId);
      bot.answerCallbackQuery(callbackQuery.id, { text: 'Запит застарів. Надішліть суму ще раз.' });
      return;
    }

    if (callbackQuery.data.startsWith('cat_')) {
      const categoryId = callbackQuery.data.replace('cat_', '');
      const category = CATEGORIES.find((c) => c.id === categoryId);
      if (!category) {
        bot.answerCallbackQuery(callbackQuery.id, { text: 'Категорію не знайдено.' });
        return;
      }
      const accounts = await db.all(
        'SELECT account_key AS accountKey, name FROM account_portfolio WHERE user_id = ? AND closed_at IS NULL ORDER BY sort_index ASC, account_key ASC',
        [pending.userId]
      );
      pending.categoryId = categoryId;
      // Тип — з самої категорії. Доки тут був перелік «доходних» id, нова
      // доходна категорія («Повернення боргу») записувалась витратою й
      // списувала гроші, які насправді прийшли.
      pending.type = category.type === 'income' ? 'income' : 'expense';
      const accountButtons = Array.isArray(accounts)
        ? accounts.slice(0, 20).map((a) => [{
            text: String(a.name ?? a.accountKey ?? '').trim().slice(0, 28) || String(a.accountKey),
            callback_data: `acc_${String(a.accountKey)}`,
          }])
        : [];
      accountButtons.unshift([{ text: 'Без рахунку', callback_data: 'acc_none' }]);
      bot.answerCallbackQuery(callbackQuery.id);
      bot.sendMessage(chatId, `Категорія: ${category.name}. Оберіть рахунок:`, {
        reply_markup: { inline_keyboard: accountButtons },
      });
      return;
    }

    if (callbackQuery.data.startsWith('acc_')) {
      if (!pending.categoryId || !pending.type) {
        pendingTransactions.delete(chatId);
        bot.answerCallbackQuery(callbackQuery.id, { text: 'Спочатку оберіть категорію.' });
        return;
      }
      // Запит знімається до першого `await`. Обробник однопотоковий, тож
      // друге натискання, що прийде, поки перше пише в базу, вже не знайде
      // запиту — замість другої такої самої операції.
      pendingTransactions.delete(chatId);
      const picked = callbackQuery.data.replace('acc_', '');
      const accountKey = picked === 'none' ? null : String(picked).trim().toLowerCase();
      const note = 'Added via Telegram Bot';
      const transaction = {
        accountKey,
        id: uuidv4(),
        user_id: pending.userId,
        amount: pending.amount,
        currency: pending.currency,
        categoryId: pending.categoryId,
        type: pending.type,
        date: new Date().toISOString(),
        note,
        telegram_user_id: callbackQuery.from.id,
      };

      let saved;
      try {
        saved = await saveBotTransaction(transaction);
      } catch (error) {
        console.error('[bot] could not save transaction:', error);
        await bot.answerCallbackQuery(callbackQuery.id, { text: 'Не вдалося зберегти' });
        await bot.sendMessage(chatId, '⚠️ Транзакцію не збережено. Надішліть суму ще раз.');
        return;
      }
      if (!saved.ok) {
        // Інший рахунок може підійти, а кнопки під повідомленням ще живі —
        // повертаємо запит, якщо людина тим часом не почала новий.
        if (!pendingTransactions.get(chatId)) pendingTransactions.set(chatId, pending);
        const noRate = saved.code === 'ACCOUNT_DENOMINATION_MISMATCH';
        await bot.answerCallbackQuery(callbackQuery.id, {
          text: noRate ? 'Немає курсу для перерахунку' : 'Недостатньо коштів',
        });
        await bot.sendMessage(
          chatId,
          noRate
            ? '⚠️ Не збережено: немає курсу, щоб перерахувати суму на цей рахунок. Оберіть інший.'
            : '⚠️ Не збережено: операція перевищує залишок боргового рахунку. Оберіть інший.',
        );
        return;
      }
      bot.answerCallbackQuery(callbackQuery.id);
      const category = CATEGORIES.find((c) => c.id === pending.categoryId);
      const shownAmount = Number(pending.amount).toLocaleString('uk-UA', { maximumFractionDigits: 2 });
      bot.sendMessage(
        chatId,
        `✅ Транзакцію ${shownAmount} ${pending.currency} (${category ? category.name : pending.categoryId}) додано!`,
      );
    }
  });
} else if (!RUNS_BOT) {
  // Не помилка й не попередження: ця роль ботом і не займається. Доки тут
  // стояло «TELEGRAM_BOT_TOKEN is missing», кожна копія API писала це в лог
  // помилок — і при розборі інциденту виглядало так, ніби токен загублено.
  console.log(`[${DENGA_ROLE}] бот тут не піднімається — цим займається denga-bot`);
} else {
  console.warn('Telegram bot is disabled: TELEGRAM_BOT_TOKEN is missing');
}

/**
 * Котра зараз година в кожному часовому поясі, що трапляється в базі.
 *
 * Поясів одиниці незалежно від кількості людей, тож цей запит і залишається
 * єдиним, чия ціна не залежить від розміру бази.
 */
const readZoneClocks = async (nowIso) => {
  const rows = await db.all('SELECT DISTINCT timezone FROM users');
  return buildZoneClocks(
    (rows || []).map((row) => row.timezone),
    (rawZone) => {
      const tz = normalizeTimeZone(rawZone);
      const parts = formatDatePartsForZone(nowIso, tz);
      if (!parts) return null;
      return { ...parts, weekday: formatLocalWeekday(nowIso, tz) };
    }
  );
};

const dispatchDueReports = async (clocks, dueTimes) => {
  const { sql, params } = dueReportsQuery(dueTimes);
  const rows = await db.all(sql, params);
  for (const row of rows || []) {
    const userId = String(row.telegramId ?? '');
    const chatId = Number(row.chatId);
    if (!userId || !Number.isFinite(chatId)) continue;
    const clock = clockForZone(clocks, row.timezone);
    const settings = {
      autoWeekly: Boolean(Number(row.autoWeekly)),
      autoMonthly: Boolean(Number(row.autoMonthly)),
      sendTime: String(row.sendTime ?? ''),
    };
    for (const reportType of dueReportTypes(clock, settings)) {
      const slot = `${clock.day}:${settings.sendTime}`;
      if (!(await shouldSendForSlot(db, userId, reportType, slot))) continue;
      try {
        // Такт лише ставить у чергу. Малює й шле розбирач — інакше сам такт
        // тривав би хвилинами й пропускав наступні.
        await enqueueReport(db, {
          userId,
          chatId,
          reportType,
          slotKey: slot,
          timezone: normalizeTimeZone(row.timezone),
          dueAt: reportDueAt(Date.now(), userId),
        });
      } catch (e) {
        console.error('[bot] report enqueue failed', { userId, reportType, message: e?.message });
      }
    }
  }
};

const dispatchDueReminders = async (clocks, dueTimes) => {
  const { sql, params } = dueRemindersQuery(dueTimes);
  const rows = await db.all(sql, params);
  for (const row of rows || []) {
    const userId = String(row.telegramId ?? '');
    const chatId = Number(row.chatId);
    if (!userId || !Number.isFinite(chatId)) continue;
    const clock = clockForZone(clocks, row.timezone);
    const reminder = {
      id: row.id,
      kind: row.kind,
      title: row.title,
      enabled: true,
      timeHHMM: String(row.timeHHMM ?? ''),
      leadDays: Number(row.leadDays) || 0,
    };
    // Вибірка бере хвилину будь-якого пояса, тож збіг ще треба звірити з поясом власника.
    if (!isReminderDue(clock, reminder)) continue;
    const slot = `${clock.day}:${reminder.timeHHMM}`;
    await dispatchReminder(db, userId, reminder, normalizeTimeZone(row.timezone), chatId, slot);
  }
};

/**
 * Чи не доїхав ще попередній такт.
 *
 * Такт стоїть на `setInterval`, і поки він розсилав звіти довше за хвилину,
 * наступний стартував поверх нього тими самими адресатами. Дедуплікація в базі
 * рятує від другого листа, але не від другої порції роботи — а саме її бракує
 * рівно тоді, коли розсилка й так не встигає.
 */
let autoReportsTickRunning = false;

/**
 * Хвилинний такт: лише вирішує, кому що належить, і ставить у чергу.
 *
 * Раніше він тут-таки й розсилав, тобто тривав стільки, скільки малюються всі
 * картки, — а охоронець від перекриття на цей час **пропускав наступні
 * хвилини**. Людина з часом відправки 21:03 не отримувала звіт узагалі: не
 * пізніше, а ніколи. Тепер такт коштує кілька мілісекунд і перекритися вже не
 * встигає; охоронець лишається запобіжником, а не робочим механізмом.
 */
async function runAutoReportsTick() {
  if (!bot) return;
  if (autoReportsTickRunning) {
    console.warn('[bot] auto reports tick still running, skipping this minute');
    return;
  }
  autoReportsTickRunning = true;
  try {
    const nowIso = new Date().toISOString();
    const clocks = await readZoneClocks(nowIso);
    const dueTimes = collectDueTimes(clocks);
    if (dueTimes.length === 0) return;
    await dispatchDueReports(clocks, dueTimes);
    await dispatchDueReminders(clocks, dueTimes);
  } finally {
    autoReportsTickRunning = false;
  }
}

if (bot) {
  setTimeout(() => {
    if (typeof runAutoReportsTick !== 'function') return;
    runAutoReportsTick().catch((e) => {
      console.error('[bot] auto reports initial tick failed', e);
    });
  }, 5000);
  setInterval(() => {
    if (typeof runAutoReportsTick !== 'function') return;
    runAutoReportsTick().catch((e) => {
      console.error('[bot] auto reports tick failed', e);
    });
  }, 60 * 1000);
}

/** Та сама причина, що й у такті розсилки: перекриття дає подвійну роботу, не подвійне списання. */
let subscriptionsAutopayTickRunning = false;

async function runSubscriptionsAutopayTick() {
  if (subscriptionsAutopayTickRunning) {
    console.warn('[subscriptions] autopay tick still running, skipping this hour');
    return;
  }
  subscriptionsAutopayTickRunning = true;
  try {
    await dispatchSubscriptionsAutopay();
  } finally {
    subscriptionsAutopayTickRunning = false;
  }
}

async function dispatchSubscriptionsAutopay() {
  const users = await db.all('SELECT DISTINCT user_id AS userId FROM subscriptions WHERE active = 1');
  if (!Array.isArray(users) || users.length === 0) return;
  for (const u of users) {
    const userId = String(u.userId ?? '');
    if (!userId) continue;
    try {
      await runSubscriptionAutopayForUser(userId);
    } catch (e) {
      console.error('[subscriptions] autopay tick failed for user', userId, e);
    }
  }
}

// Планувальник — рівно в одному процесі. Оптимістична охорона в
// `runSubscriptionAutopayForUser` не дала б подвійного списання й за кількох
// тактів, але робити ту саму роботу N разів однаково нема сенсу.
if (RUNS_BOT) {
  setTimeout(() => {
    runSubscriptionsAutopayTick().catch((e) => {
      console.error('[subscriptions] autopay initial tick failed', e);
    });
  }, 8000);
  setInterval(() => {
    runSubscriptionsAutopayTick().catch((e) => {
      console.error('[subscriptions] autopay tick failed', e);
    });
  }, 60 * 60 * 1000);
}

/**
 * Розбирач черги звітів.
 *
 * Живе окремо від такту навмисно: такт має лишатися дешевим і встигати щохвилини,
 * а малювання картки — це приблизно півсекунди суцільного рахунку. Пачками по
 * кілька штук, щоб між ними процес встигав робити й решту роботи.
 *
 * Дедуплікація вже є на двох рівнях: первинний ключ черги не дає поставити той
 * самий слот двічі, а `bot_report_deliveries` не дає надіслати його вдруге
 * навіть після перезапуску посеред розсилки.
 */
const REPORT_DRAIN_TICK_MS = Number(process.env.REPORT_DRAIN_TICK_MS) || 3000;
let reportDrainRunning = false;

async function runReportDrainTick() {
  if (!bot || reportDrainRunning) return;
  reportDrainRunning = true;
  try {
    const due = await claimDueReports(db, { limit: REPORT_DRAIN_BATCH });
    for (const row of due ?? []) {
      const key = { userId: row.userId, reportType: row.reportType, slotKey: row.slotKey };
      try {
        await sendUserReport(db, row.userId, Number(row.chatId), row.reportType, normalizeTimeZone(row.timezone));
        await removeReport(db, key);
      } catch (error) {
        const outcome = await failReport(db, { ...key, attempts: row.attempts, error: error?.message });
        // Один непрочитаний чат не має зривати розсилку решті.
        console.error('[bot] звіт не надіслано', {
          ...key,
          outcome,
          message: error?.message,
        });
      }
    }
  } finally {
    reportDrainRunning = false;
  }
}

if (bot) {
  setInterval(() => {
    runReportDrainTick().catch((e) => console.error('[bot] report drain tick failed', e));
  }, REPORT_DRAIN_TICK_MS);
}

/**
 * Прибирання лічильників квот. Без нього таблиця росла б на рядок за день на
 * кожну людину — не катастрофа, але й тримати торішні лічильники нема сенсу.
 * Раз на добу й лише в бот-процесі: копіям API робити ту саму роботу нема чого.
 */
if (RUNS_BOT) {
  const pruneTick = () =>
    pruneQuotas(db)
      .then((removed) => {
        if (removed > 0) console.log('[quota] прибрано старих лічильників:', removed);
      })
      .catch((e) => console.error('[quota] prune failed', e));
  setTimeout(pruneTick, 30_000);
  setInterval(pruneTick, 24 * 60 * 60 * 1000);

  // Суми операцій за курсом їхнього дня (див. fx-history.js). Перший прохід
  // невдовзі після старту доганяє все записане до цієї зміни.
  const fiatBackfillTick = () =>
    backfillFiatAmounts()
      .then(({ stamped }) => {
        if (stamped > 0) console.log('[fx-daily] операціям додано суми за курсом дня:', stamped);
      })
      .catch((e) => console.error('[fx-daily] backfill failed', e));
  setTimeout(fiatBackfillTick, 45_000);
  setInterval(fiatBackfillTick, 10 * 60 * 1000);

  // Незведені половини переказів між своїми картками (див. retryOwnTransferPairs).
  const ownTransferTick = () =>
    retryOwnTransferPairs()
      .then((paired) => {
        if (paired > 0) console.log('[own-transfer] зведено переказів при повторній спробі:', paired);
      })
      .catch((e) => console.error('[own-transfer] retry failed', e));
  setTimeout(ownTransferTick, 60_000);
  setInterval(ownTransferTick, 10 * 60 * 1000);
}

/**
 * Розбір черги вихідних повідомлень.
 *
 * Та сама причина, що й у решти тактів: `setInterval` не чекає завершення
 * попереднього виклику, і без прапорця повільний такт накладався б сам на себе,
 * подвоюючи роботу саме тоді, коли її й так забагато.
 *
 * Такт живе тут тимчасово. Після поділу процесів (Фаза 6) він переїде в
 * бот-процес — API-процеси тільки пишуть у чергу й читати її не мають.
 */
const OUTBOX_TICK_MS = Number(process.env.OUTBOX_TICK_MS) || 5000;
let outboxTickRunning = false;

async function runOutboxTick() {
  if (!bot || outboxTickRunning) return;
  outboxTickRunning = true;
  try {
    const stats = await drainOutbox(db, bot, { limit: OUTBOX_BATCH });
    if (stats.dropped > 0) {
      console.warn('[outbox] недоставлених повідомлень за такт:', stats.dropped);
    }
  } finally {
    outboxTickRunning = false;
  }
}

if (bot) {
  setInterval(() => {
    runOutboxTick().catch((e) => console.error('[outbox] tick failed', e));
  }, OUTBOX_TICK_MS);
}

// --- Shortcuts / automation (personal token, no Telegram initData) ---

/**
 * Єдині маршрути, що працюють без `initData`, — значить, єдині, куди можна
 * стукати без нічого. Тут два лічильники, і кожен закриває те, чого не бачить
 * інший.
 *
 * По адресі — бо ключ лише за токеном обходиться тривіально: кожен новий
 * вигаданий токен відкривав би нове порожнє відро, і потік підробок не
 * рахувався б узагалі. Саме адреса ловить того, хто добирає.
 *
 * По токену — бо ключ лише за адресою за nginx спільний для всіх, і один ярлик
 * з'їдав би ліміт решти.
 *
 * Сам токен — 24 випадкові байти, вгадати його неможливо; обидва ліміти тут
 * проти потоку запитів, а не проти перебору.
 */
const AUTOMATION_RATE_LIMIT_PER_MIN = perInstanceLimit(Number(process.env.AUTOMATION_RATE_LIMIT_PER_MIN) || 60);
app.use(
  '/api/automation',
  rateLimitMiddleware({
    windowMs: 60_000,
    max: AUTOMATION_RATE_LIMIT_PER_MIN * 2,
    keyFn: (req) => `automation-ip:${clientIpKey(req)}`,
  }),
  rateLimitMiddleware({ windowMs: 60_000, max: AUTOMATION_RATE_LIMIT_PER_MIN, keyFn: automationKey })
);

app.get('/api/automation/shift/start', async (req, res) => {
  const userId = await resolveAutomationUserId(db, req);
  if (!userId) {
    res.status(401).json({ error: 'Invalid or missing token' });
    return;
  }
  const plannerSettings = await getPlannerUserSettings(db, userId);
  if (!plannerSettings.defaultShiftTemplateId) {
    res.status(400).json({
      error: 'Default shift template is not set in Denga planner',
      code: 'DEFAULT_TEMPLATE_MISSING',
    });
    return;
  }
  const userTimeZone = await getUserTimeZone(db, userId);
  const result = await startActiveShiftForUser(db, userId, {
    templateId: plannerSettings.defaultShiftTemplateId,
    userTimeZone,
  });
  if (!result.ok) {
    if (result.code === 'ALREADY_ACTIVE') {
      res.status(409).json({ error: 'Shift already active', code: result.code });
      return;
    }
    res.status(400).json({ error: 'Could not start shift', code: result.code ?? 'UNKNOWN' });
    return;
  }
  res.json({
    ok: true,
    action: 'start',
    startedAt: result.startedAt,
    shiftNote: result.shiftNote,
  });
});

app.get('/api/automation/shift/end', async (req, res) => {
  const userId = await resolveAutomationUserId(db, req);
  if (!userId) {
    res.status(401).json({ error: 'Invalid or missing token' });
    return;
  }
  const active = await db.get(
    'SELECT started_at, started_day, template_id, salary_rate, salary_amount, salary_currency, shift_note FROM bot_active_shifts WHERE user_id = ? LIMIT 1',
    [userId]
  );
  if (!active?.started_at) {
    res.status(400).json({ error: 'No active shift', code: 'NO_ACTIVE_SHIFT' });
    return;
  }
  const userTimeZone = await getUserTimeZone(db, userId);
  const startedMs = shiftStartedAtToUtcMs(active.started_at, userTimeZone);
  if (!Number.isFinite(startedMs)) {
    await db.run('DELETE FROM bot_active_shifts WHERE user_id = ?', [userId]);
    res.status(400).json({ error: 'Corrupted shift state', code: 'INVALID_SHIFT' });
    return;
  }
  const deleteActive = await db.run(
    'DELETE FROM bot_active_shifts WHERE user_id = ? AND started_at = ?',
    [userId, active.started_at]
  );
  if (!deleteActive?.changes) {
    res.status(409).json({ error: 'Shift already ended', code: 'ALREADY_ENDED' });
    return;
  }
  const now = new Date();
  const diffHours = Math.max(0, (now.getTime() - startedMs) / (1000 * 60 * 60));
  const roundedHours = Number(diffHours.toFixed(2));
  const day = String(active.started_day || dayFromIsoInZone(active.started_at, userTimeZone) || active.started_at.slice(0, 10));
  const shiftSalaryRate = Number(active.salary_rate) || 0;
  const shiftSalaryAmount = Number(active.salary_amount) || 0;
  const shiftSalaryCurrency = normalizeCurrency(active.salary_currency) === 'PLN' ? 'PLN' : 'UAH';
  const baseNote = String(active.shift_note ?? '').trim();
  let salaryAmount = shiftSalaryAmount;
  if (salaryAmount <= 0 && shiftSalaryRate > 0 && roundedHours > 0) {
    salaryAmount = Number((shiftSalaryRate * roundedHours).toFixed(2));
  }
  const nowIso = now.toISOString();
  const entryNote = baseNote || buildBotShiftNote(active.started_at, nowIso, userTimeZone);
  await insertFinishedShiftEntry(
    db,
    userId,
    day,
    {
      startedAt: String(active.started_at),
      endedAt: nowIso,
      workedHours: roundedHours,
      salaryRate: shiftSalaryRate,
      salaryAmount,
      salaryCurrency: shiftSalaryCurrency,
      note: entryNote,
      templateId: active.template_id ? String(active.template_id) : null,
    },
    userTimeZone,
  );
  res.json({
    ok: true,
    action: 'end',
    workedHours: roundedHours,
    endedAt: nowIso,
  });
});

const getAutomationAccounts = async (userId) =>
  (await db.all(
    `SELECT account_key AS accountKey, name, section, sort_index AS sortIndex,
            primary_currency AS primaryCurrency
     FROM account_portfolio
     WHERE user_id = ? AND closed_at IS NULL
     ORDER BY sort_index ASC, account_key ASC`,
    [userId]
  )) ?? [];

const getAutomationCategories = (userId) =>
  getSmartCategoriesForUser(userId, { includeOther: true });

/**
 * The lists the quick-add pickers are built from, fetched on every run so a
 * category or account added in the app shows up without anyone editing the
 * shortcut on the phone.
 */
app.get('/api/automation/options', async (req, res) => {
  const userId = await resolveAutomationUserId(db, req);
  if (!userId) {
    res.status(401).json({ error: 'Invalid or missing token', message: '⚠️ Невірний токен' });
    return;
  }
  const type = req.query?.type === 'income' ? 'income' : req.query?.type === 'all' ? 'all' : 'expense';
  const list =
    req.query?.list === 'accounts' ||
    req.query?.list === 'categories' ||
    req.query?.list === 'currencies'
      ? req.query.list
      : undefined;
  const [categories, accounts] = await Promise.all([
    getAutomationCategories(userId),
    getAutomationAccounts(userId),
  ]);
  // The whole point of fetching this on every run is that it is current. iOS
  // Shortcuts caches a plain GET, and a stale list is invisible: the picker
  // still looks right, it just quietly lacks the account added this morning.
  res.set('Cache-Control', 'no-store, max-age=0');
  res.json(buildOptionsPayload({ categories, accounts, type, list }));
});

/**
 * One quick-add transaction. Takes either picked fields (`amount` + `categoryId`
 * + optional `account`), free `text` for a dictated entry, which goes through
 * the same parser as the bot, or a bank push forwarded verbatim as
 * `notification` (see `bank-notification.js`).
 *
 * Every response carries `message`, including the failures: the automation
 * prints that one field in its notification, so an error with nothing to print
 * would look exactly like a success.
 */
app.post('/api/automation/transaction', async (req, res) => {
  const userId = await resolveAutomationUserId(db, req);
  if (!userId) {
    res.status(401).json({ error: 'Invalid or missing token', message: '⚠️ Невірний токен' });
    return;
  }
  const { body, unknownFields, isObject } = normalizeAutomationBody(req.body);

  /**
   * Попередження, що їдуть у `message` кожної відповіді, успішної чи ні. Саме
   * це поле ярлик показує в сповіщенні, і саме з нього людина дізнається, що
   * назву й значення в рядку JSON переставлено місцями або що покупку
   * записано без рахунку. Без них у неї лишалося б «сума має бути більшою за
   * 0» — і жодного натяку, що не так.
   */
  const warnings = [unknownFieldsWarning(unknownFields)].filter(Boolean);
  const reply = (status, payload) => {
    const message = [payload.message, ...warnings].filter(Boolean).join('\n');
    res.status(status).json(unknownFields.length > 0 ? { ...payload, message, unknownFields } : { ...payload, message });
  };

  // Тіло у вигляді форми чи порожнє: Express його не розбирає, і далі кожне
  // поле виглядало б відсутнім. Краще сказати, де в ярлику перемикач.
  if (!isObject) {
    reply(400, {
      error: 'request body must be a JSON object',
      code: 'INVALID_BODY',
      message: '⚠️ Тіло запиту порожнє або не JSON: у дії «Отримати вміст URL» оберіть «Тіло запиту» → JSON.',
    });
    return;
  }

  const [categories, accounts, reportSettings] = await Promise.all([
    getAutomationCategories(userId),
    getAutomationAccounts(userId),
    getReportSettings(db, userId),
  ]);

  let payload = body;
  const forwardsNotification = Object.prototype.hasOwnProperty.call(body, 'notification');
  // Заголовок, якщо ярлик передав його окремо, стає першим рядком тексту — так
  // само, як коли Команди пересилають сповіщення цілим.
  const notification = [notificationText(body.title), notificationText(body.notification)]
    .filter((part) => part.trim())
    .join('\n');
  const text = !forwardsNotification && typeof body.text === 'string' ? body.text.trim() : '';
  let merchant = typeof body.merchant === 'string' ? body.merchant.trim() : '';
  let provider = 'wallet';
  let bankCategory = null;
  let transferHint = null;

  // Пуш банку, пересланий ярликом як є. Не покупка — тихо пропускаємо:
  // ярлик спрацьовує на кожне сповіщення застосунку, і зарахування чи код
  // входу не мають ні ставати витратою, ні йти до моделі, яка «зрозуміла» б
  // їх як-небудь. Відповідь 200, бо це не помилка ярлика.
  if (forwardsNotification) {
    // Порожньо буває при запуску ярлика вручну: без справжнього пуша змінні
    // «Сповіщення» нема чого передати. Без цієї гілки людина бачила б «сума
    // має бути більшою за 0» — і шукала б помилку в ярлику, якої там немає.
    if (!notification.trim()) {
      reply(422, {
        error: 'notification is empty',
        code: 'EMPTY_NOTIFICATION',
        message: 'ℹ️ Сповіщення порожнє — так буває при запуску вручну. На справжній покупці ярлик передасть його сам.',
      });
      return;
    }
    const purchase = parseBankNotification(notification);
    if (!purchase) {
      // Лише форма, без змісту: у тексті пуша сума й торговець, і в журналі їм
      // не місце. Одного рядка на кілька символів досить, щоб упізнати, що
      // ярлик пересилає заголовок замість тексту.
      console.info('[automation] notification skipped', {
        lines: notification.split('\n').length,
        length: notification.length,
        shape: typeof body.notification,
      });
      reply(200, { ok: true, skipped: true, message: 'ℹ️ Не покупка — пропущено' });
      return;
    }
    ({ merchant, provider, bankCategory } = purchase);
    transferHint = purchase.transferHint;

    // Напрямок: з тексту банку, а коли банк пише його лише в заголовку —
    // з поля `type`, яке знає автоматизація з фільтром на заголовку.
    // `transfer` — списання, про яке ярлик знає, що це переказ (ПУМБ пише
    // «Переказ» тільки в заголовку, і з тексту цього не видно).
    const requestedType = String(body.type ?? '').trim().toLowerCase();
    if (requestedType === 'transfer') transferHint = true;
    const direction =
      requestedType === 'income' ? 'income' : requestedType === 'expense' || requestedType === 'transfer' ? 'expense' : purchase.type;
    if (direction === 'income') {
      // Зарахування окремим доходом не записується: воно потрібне, щоб звести
      // переказ між своїми картками з його другою половиною.
      const account = resolveAutomationAccount(body.account ?? body.accountKey, accounts);
      if (!account) {
        reply(200, {
          ok: true,
          skipped: true,
          message: 'ℹ️ Зарахування не записується. Щоб розпізнавати перекази між своїми картками, додай у ярлик поле account.',
        });
        return;
      }
      const paired = await recordIncomingForPairing({
        userId,
        provider,
        amount: purchase.amount,
        currency: purchase.currency,
        merchant,
        accountKey: String(account.accountKey).toLowerCase(),
        transferHint: Boolean(transferHint),
      });
      if (paired) {
        reply(201, { ok: true, paired: true, message: paired.message });
        return;
      }
      reply(200, {
        ok: true,
        skipped: true,
        pending: true,
        message: 'ℹ️ Зарахування окремо не записується; якщо це переказ між твоїми картками, його зведе з другою половиною.',
      });
      return;
    }

    // Рахунок ярлик може назвати сам; суму й валюту — лише з тексту банку.
    payload = { account: body.account ?? body.accountKey, amount: purchase.amount, currency: purchase.currency };
  }

  /**
   * Звідки взялася категорія, коли її ніхто не обирав. Порожньо — обирали
   * руками, і тоді картка виправлення в чат не летить.
   */
  let guessedSource = '';
  // Ярлик, що спрацював на дотик картки чи на пуш банку: суму й назву
  // торговця передано, а обрати категорію не було кому — людина в цей момент
  // забирає покупку з каси. Вгадуємо тут, а виправити дасть картка в Telegram.
  if (merchant && !text && !payload?.categoryId) {
    const guess = resolveBankCategory({
      merchant,
      bankCategory,
      type: 'expense',
      rules: await getBankMerchantRules(userId),
      categories,
    });
    guessedSource = guess.source;
    payload = { ...payload, categoryId: guess.categoryId, note: payload?.note || merchant };
  }

  if (text) {
    const parsed = await parseSmartTransaction({
      text,
      categories,
      accounts,
      defaultCurrency: reportSettings.reportCurrency,
    });
    if (!parsed?.isTransaction) {
      reply(422, {
        error: 'could not parse the text',
        code: 'NOT_RECOGNIZED',
        message: '🤷 Не зрозумів. Спробуйте: «кава 55 карткою»',
      });
      return;
    }
    payload = {
      amount: parsed.amount,
      currency: parsed.currency,
      categoryId: parsed.categoryId,
      account: parsed.accountKey ?? undefined,
      note: parsed.note,
      date: parsed.date,
    };
  }

  // The wallet's own currency, not the card's, is what an unstated amount is
  // counted in — see `quickAddCurrency`.
  const validationContext = { categories, accounts, defaultCurrency: reportSettings.reportCurrency };
  let validated = validateAutomationTransaction(payload, validationContext);

  // Фоновий запис — пуш банку чи дотик картки — не губить покупку через
  // рахунок. Ярлик працює, коли телефон у кишені, тож відмова тут означала б
  // витрату, якої немає в обліку і про яку ніхто не дізнається. Помилка в
  // назві рахунку — привід записати без нього й сказати про це, а не відкинути.
  if (!validated.ok && validated.code === 'INVALID_ACCOUNT' && guessedSource) {
    warnings.push(`⚠️ ${validated.error} — записано без рахунку`);
    payload = { ...payload, account: undefined, accountKey: undefined };
    validated = validateAutomationTransaction(payload, validationContext);
  }
  if (!validated.ok) {
    reply(validated.status, {
      error: validated.error,
      code: validated.code,
      message: `⚠️ ${validated.error}`,
    });
    return;
  }

  // Вгадана категорія йде спільним шляхом із вебхуком банку: там уже є і
  // запис, і картка виправлення, і памʼять про торговця. Дублювати це тут
  // означало б два місця, де категорія вчиться по-різному.
  if (guessedSource) {
    const record = (accountKey, accountName) =>
      recordAutomaticTransaction({
        userId,
        provider,
        // Ярлик власного id операції не має: ні Wallet, ні пуш банку його не
        // передають. Захист від повтору тут і не потрібен — дві однакові кави
        // поспіль це дві покупки, а зайвий запис видно й легко прибрати, тоді
        // як загубленої витрати не видно ніколи.
        externalId: `${provider}:${uuidv4()}`,
        type: validated.type,
        amount: validated.amount,
        currency: validated.currency,
        merchant,
        accountKey,
        accountName,
        categoryId: validated.categoryId,
        categorySource: guessedSource,
        bankCategory,
        transferHint,
        // Без явної дати — «зараз», а день з нього рахується в поясі людини.
        // Дата за замовчуванням із валідації — сьогоднішня за UTC, і покупка о
        // пів на першу ночі у Варшаві лягала б на вчора.
        timeMs: String(payload?.date ?? '').trim()
          ? Date.parse(`${validated.date}T12:00:00.000Z`) || Date.now()
          : Date.now(),
      });

    let outcome;
    try {
      outcome = await record(validated.account, validated.accountName);
    } catch (error) {
      // Рахунок не прийняв суму: немає курсу (ціну USDT ще не отримано) або
      // борг пішов би в мінус. Покупка від цього не зникає — вона лягає без
      // рахунку, а баланс людина поправить сама, побачивши попередження.
      if (!(error instanceof TransactionRefused) || !validated.account) throw error;
      const name = validated.accountName ?? validated.account;
      warnings.push(
        error.payload?.code === 'DEBT_BALANCE_NEGATIVE'
          ? `⚠️ «${name}» пішов би в мінус — записано без рахунку`
          : `⚠️ Немає курсу, щоб списати з «${name}», — записано без рахунку`,
      );
      outcome = await record(null, null);
    }
    if (!outcome.ok) {
      reply(409, {
        error: 'this run was already recorded',
        code: outcome.code,
        message: '⚠️ Цю операцію вже записано',
      });
      return;
    }
    reply(201, {
      ok: true,
      message: outcome.message,
      transaction: outcome.transaction,
      ...(outcome.paired ? { paired: true } : {}),
    });
    return;
  }

  const transaction = {
    id: uuidv4(),
    user_id: userId,
    amount: validated.amount,
    currency: validated.currency,
    categoryId: validated.categoryId,
    type: validated.type,
    date: `${validated.date}T12:00:00.000Z`,
    note: validated.note,
    accountKey: normalizeTxAccountKey(validated.account),
  };

  // One converter for the whole request, so the check, the write and the
  // notification all speak of the same rate.
  const convertToAccountUnit = await buildAccountUnitConverter();
  const { mismatches, overdrafts } = await checkTransactionPreconditions(
    db,
    userId,
    [{ tx: transaction, multiplier: 1 }],
    convertToAccountUnit
  );
  if (mismatches.length > 0) {
    // Any two units convert, so what is missing here is the rate itself — a
    // token price CoinGecko has not handed us yet. Saying so beats blaming the
    // account, which is holding nothing against us.
    reply(409, {
      error: 'no rate to express this amount in the account balance unit',
      code: 'ACCOUNT_DENOMINATION_MISMATCH',
      accounts: mismatches,
      message: `⚠️ Немає курсу, щоб перерахувати суму на ${validated.accountName ?? 'рахунок'}`,
    });
    return;
  }
  if (overdrafts.length > 0) {
    reply(409, {
      error: 'this would push a debt balance below zero',
      code: 'DEBT_BALANCE_NEGATIVE',
      accounts: overdrafts,
      message: `⚠️ ${validated.accountName ?? 'Рахунок'} пішов би в мінус`,
    });
    return;
  }

  await db.run(
    `INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date, note, accountKey)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      transaction.id,
      transaction.user_id,
      transaction.amount,
      transaction.currency,
      transaction.categoryId,
      transaction.type,
      transaction.date,
      transaction.note,
      transaction.accountKey,
    ]
  );
  await applyTransactionEffects(db, userId, transaction, 1, convertToAccountUnit);
  if (transaction.type === 'expense') {
    await checkBudgetThresholdsAfterExpense(userId, transaction.categoryId);
  }

  // A zloty expense off a hryvnia card debits the card at today's rate, so the
  // notification states both figures: the one that was typed, and the one the
  // balance moved by.
  const convertedAmount =
    validated.accountCurrency && validated.accountCurrency !== validated.currency
      ? convertToAccountUnit(validated.amount, validated.currency, validated.accountCurrency)
      : null;

  reply(201, {
    ok: true,
    message: buildResultMessage({ ...validated, convertedAmount }),
    transaction,
  });
});

// --- Операції, записані без участі людини (вебхук банку, ярлик на телефоні) ---

/**
 * Скільки тримаємо картку в `bank_inbox`.
 *
 * Строк тут не про UI, а про захист від повтору доставки: рядок лишається
 * єдиним слідом того, що цю операцію вже провели. Місяця вистачає з запасом —
 * банк здається після трьох спроб протягом одинадцяти хвилин.
 */
const BANK_INBOX_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const createBankWebhookToken = () => crypto.randomBytes(24).toString('hex');

const getBankMerchantRules = async (userId) => {
  const rows = await db.all(
    'SELECT merchant_key AS key, category_id AS categoryId FROM bank_merchant_rules WHERE user_id = ?',
    [userId],
  );
  const rules = {};
  for (const row of rows ?? []) {
    if (row?.key) rules[String(row.key)] = String(row.categoryId ?? '');
  }
  return rules;
};

const rememberBankMerchantRule = async (dbConn, userId, key, categoryId, label = null) => {
  if (!key || !categoryId) return;
  const cleanLabel = String(label ?? '').trim().slice(0, 120) || null;
  await dbConn.run(
    `INSERT INTO bank_merchant_rules (user_id, merchant_key, category_id, updated_at, merchant_label)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, merchant_key) DO UPDATE SET
       category_id = excluded.category_id,
       updated_at = excluded.updated_at,
       merchant_label = COALESCE(excluded.merchant_label, bank_merchant_rules.merchant_label)`,
    [userId, key, categoryId, new Date().toISOString(), cleanLabel],
  );
};

/**
 * Чого людина навчила бота, виправляючи категорію на картці: «цей магазин —
 * ця категорія». Досі побачити це чи прибрати не було де: випадковий тап по
 * «Транспорт» для Żabka лишався з людиною назавжди, і виправити його можна
 * було лише наступною покупкою там же.
 */
const listMerchantRules = async (userId) => {
  const [rows, categories] = await Promise.all([
    db.all(
      `SELECT r.merchant_key AS merchantKey, r.category_id AS categoryId, r.updated_at AS updatedAt,
              COALESCE(NULLIF(r.merchant_label, ''), (
                SELECT b.merchant FROM bank_inbox b
                WHERE b.user_id = r.user_id AND b.merchant_key = r.merchant_key AND b.merchant <> ''
                ORDER BY b.created_at DESC LIMIT 1
              )) AS label
       FROM bank_merchant_rules r
       WHERE r.user_id = ?
       ORDER BY r.updated_at DESC`,
      [userId],
    ),
    getAutomationCategories(userId),
  ]);
  const byId = new Map(categories.map((c) => [String(c.id), c]));
  return (rows ?? []).map((row) => ({
    merchantKey: String(row.merchantKey),
    label: row.label ? String(row.label) : null,
    categoryId: String(row.categoryId),
    categoryName: byId.get(String(row.categoryId))?.name ?? null,
    updatedAt: String(row.updatedAt),
  }));
};

/** Куди слати картку. Немає рядка в `users` — людина ще не писала боту. */
const getBotChatId = async (userId) => {
  const row = await db.get('SELECT chat_id AS chatId FROM users WHERE telegram_id = ? LIMIT 1', [userId]);
  const chatId = Number(row?.chatId);
  return Number.isFinite(chatId) && chatId !== 0 ? chatId : null;
};

const getAccountRow = (userId, accountKey) =>
  db.get(
    `SELECT account_key AS accountKey, name, primary_currency AS primaryCurrency
     FROM account_portfolio
     WHERE user_id = ? AND account_key = ?
     LIMIT 1`,
    [userId, String(accountKey ?? '').trim().toLowerCase()],
  );

/**
 * Записати операцію, яку ніхто не підтверджував, і запропонувати виправлення.
 *
 * Порядок саме такий — спершу запис, потім картка, — і це головне рішення
 * усієї фічі. Зворотний порядок (спитати, потім записати) виглядає обережнішим,
 * але означає, що облік повний рівно настільки, наскільки регулярно людина
 * відкриває Telegram. Вебхук спрацьовує, коли телефон у кишені; до вечора
 * половина карток загубиться в стрічці, і замість повного обліку вийде той
 * самий ручний ввід, лише з зайвим кроком.
 *
 * Тому операція лягає в базу одразу, а картка дає виправити категорію або
 * прибрати запис. Ціна помилки несиметрична: зайвий запис видно у списку й
 * легко прибрати, а витрати, якої там немає, не видно ніколи.
 *
 * @param externalId унікальний у межах провайдера id операції. Саме він
 *   захищає від подвійного запису при повторній доставці.
 * @param categoryId категорія, яку назвав викликач (ярлик з пікером). Коли
 *   вона є, картка не надсилається: вибір уже зроблено руками.
 */
const recordAutomaticTransaction = async ({
  userId,
  provider,
  externalId,
  type = 'expense',
  amount,
  currency,
  merchant = '',
  mcc = null,
  accountKey = null,
  accountName = null,
  timeMs = Date.now(),
  categoryId: explicitCategoryId = null,
  categorySource = 'explicit',
  bankCategory = null,
  transferHint = null,
}) => {
  const cardId = createBankCardId();
  const nowIso = new Date().toISOString();
  const looksLikeTransfer = transferHint ?? isTransferLike({ merchant, bankCategory, mcc });

  // Заявка на зовнішній id ставиться до будь-якої роботи. Банк повторює
  // доставку, доки не побачить 200, а ще той самий рядок виписки прилітає
  // вдруге, коли блокування суми перетворюється на списання: обидва випадки
  // мають зупинитися тут, на унікальному індексі, а не стати другою витратою.
  //
  // Власною транзакцією, а не голим `db.run`: зʼєднання одне на процес, і запис
  // повз чергу, що трапився посеред чужого `BEGIN`, зникав би з його
  // `ROLLBACK`. Тоді операція записалась би без рядка картки — без кнопок у
  // чаті й без шансу звести її з другою половиною переказу.
  const claim = await withTransaction(db, (tx) =>
    tx.run(
      `INSERT OR IGNORE INTO bank_inbox (id, user_id, provider, external_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [cardId, userId, provider, String(externalId), nowIso],
    ),
  );
  if (!claim?.changes) return { ok: false, code: 'DUPLICATE' };

  try {
    const [categories, rules, account, userTimeZone] = await Promise.all([
      getAutomationCategories(userId),
      getBankMerchantRules(userId),
      accountKey ? getAccountRow(userId, accountKey) : Promise.resolve(null),
      getUserTimeZone(db, userId),
    ]);

    // День рахується в поясі людини, а не в UTC: покупка о 01:30 у Варшаві —
    // це сьогодні, і в місячному звіті вона має бути там, де її зробили.
    const iso = new Date(timeMs).toISOString();
    const day = dayFromIsoInZone(iso, userTimeZone) ?? iso.slice(0, 10);

    // Курс береться до входу в транзакцію: усередині `buildAccountUnitConverter`
    // живе мережевий виклик, і тримати на ньому лок запису не можна.
    const convert = await buildAccountUnitConverter();

    // Списання підписки, яке ця операція підтверджує. Категорія тоді — та, що
    // обрана в підписці: це рішення людини, а не здогад за назвою магазину.
    const subscriptionCharge =
      type === 'expense' && !looksLikeTransfer
        ? await findAutopayForBankOperation(userId, { merchant, amount, currency, day }, convert)
        : null;
    const subscriptionCategory = subscriptionCharge
      ? categories.find((c) => String(c?.id) === String(subscriptionCharge.categoryId) && c?.type === type)
      : null;

    const explicit = explicitCategoryId
      ? categories.find((c) => String(c?.id) === String(explicitCategoryId))
      : null;
    const resolved = subscriptionCategory
      ? {
          categoryId: String(subscriptionCategory.id),
          categoryName: String(subscriptionCategory.name ?? subscriptionCategory.id),
          source: 'subscription',
        }
      : explicit
        ? {
            categoryId: String(explicit.id),
            categoryName: String(explicit.name ?? explicit.id),
            source: categorySource,
          }
        : resolveBankCategory({ merchant, mcc, bankCategory, type, rules, categories });

    const label = String(merchant ?? '').trim().slice(0, AUTOMATION_NOTE_MAX) || resolved.categoryName;
    const resolvedAccountKey = account ? String(account.accountKey) : null;
    const transaction = {
      id: uuidv4(),
      user_id: userId,
      amount,
      currency,
      categoryId: resolved.categoryId,
      type,
      date: `${day}T12:00:00.000Z`,
      note: label,
      accountKey: resolvedAccountKey,
    };

    const pickerIds = categories.filter((c) => c?.type === type).slice(0, BANK_CARD_CATEGORY_LIMIT).map((c) => String(c.id));

    await withTransaction(db, async (tx) => {
      await assertTransactionPreconditions(tx, userId, [{ tx: transaction, multiplier: 1 }], convert);
      await tx.run(
        `INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date, note, accountKey)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          transaction.id,
          transaction.user_id,
          transaction.amount,
          transaction.currency,
          transaction.categoryId,
          transaction.type,
          transaction.date,
          transaction.note,
          transaction.accountKey,
        ],
      );
      await applyTransactionEffects(tx, userId, transaction, 1, convert);
      await tx.run(
        `UPDATE bank_inbox SET
           transaction_id = ?, merchant = ?, merchant_key = ?, amount = ?, currency = ?,
           type = ?, account_key = ?, account_name = ?, category_id = ?, category_source = ?, picker_ids = ?,
           transfer_hint = ?
         WHERE id = ?`,
        [
          transaction.id,
          String(merchant ?? '').slice(0, 120),
          merchantKey(merchant),
          amount,
          currency,
          type,
          resolvedAccountKey,
          account ? String(account.name ?? resolvedAccountKey) : accountName,
          resolved.categoryId,
          resolved.source,
          JSON.stringify(pickerIds),
          looksLikeTransfer ? 1 : 0,
          cardId,
        ],
      );
      // Прибирання старих карток їде разом із записом нової: окремий таймер
      // тримав би процес живим, а рядків тут кілька на день.
      await tx.run('DELETE FROM bank_inbox WHERE created_at < ?', [
        new Date(Date.now() - BANK_INBOX_TTL_MS).toISOString(),
      ]);
    });

    // Переказ між своїми картками: якщо друга половина вже прийшла, обидві
    // зводяться в один переказ — і людина отримує одне повідомлення про
    // переказ, а не картку витрати, якої насправді не було.
    const paired = resolvedAccountKey ? await tryPairOwnTransfer(userId, cardId) : null;
    if (paired) {
      await notifyOwnTransfer(userId, paired);
      return { ok: true, cardId, transaction, paired, message: paired.message };
    }

    // Підписку вже списало автосписання — тепер, коли є справжня операція з
    // банку, воно прибирається, і підписка рахується один раз.
    const settled = subscriptionCharge
      ? await settleSubscriptionCharge(userId, subscriptionCharge.id, { cardId, transactionId: transaction.id }, convert)
      : null;
    const subscriptionLine = settled ? describeSettledSubscription(settled) : '';

    if (type === 'expense') {
      await checkBudgetThresholdsAfterExpense(userId, resolved.categoryId);
    }

    const finalAccountName = account ? String(account.name ?? resolvedAccountKey) : accountName;
    const result = {
      ok: true,
      cardId,
      transaction,
      categoryId: resolved.categoryId,
      categoryName: resolved.categoryName,
      source: resolved.source,
      ...(settled ? { subscription: settled } : {}),
      message: [
        buildResultMessage({
          type,
          amount,
          currency,
          categoryName: resolved.categoryName,
          accountName: finalAccountName,
        }),
        subscriptionLine,
      ]
        .filter(Boolean)
        .join('\n'),
    };

    // Картка потрібна лише тоді, коли категорія — здогад. Ярлик, у якому
    // людина сама тицьнула категорію, не має за це ще й звітувати в чат.
    if (resolved.source !== 'explicit') {
      const chatId = await getBotChatId(userId);
      if (chatId) {
        await enqueueOutbox(db, {
          chatId,
          lane: 'interactive',
          text: buildBankCardText({
            merchant,
            amount,
            currency,
            categoryName: resolved.categoryName,
            accountName: finalAccountName,
            type,
            source: resolved.source,
            extra: subscriptionLine,
          }),
          options: { reply_markup: buildBankCardKeyboard(cardId) },
        });
      }
    }

    return result;
  } catch (error) {
    // Заявку треба відпустити: інакше операція, що не записалася через курс
    // або мінусовий борг, більше ніколи не повториться — унікальний індекс
    // мовчки відкидатиме кожну наступну доставку як дубль.
    await withTransaction(db, (tx) => tx.run('DELETE FROM bank_inbox WHERE id = ?', [cardId])).catch(() => {});
    throw error;
  }
};

// --- Перекази між своїми картками (див. own-transfer.js) ---

const accountNamesByKey = async (dbConn, userId, keys) => {
  const names = new Map();
  for (const key of new Set(keys.filter(Boolean))) {
    const row = await dbConn.get('SELECT name FROM account_portfolio WHERE user_id = ? AND account_key = ? LIMIT 1', [
      userId,
      key,
    ]);
    names.set(key, String(row?.name ?? key));
  }
  return names;
};

/**
 * Зарахування з пуша банку. Окремим доходом воно не записується — лише
 * чекає, чи не виявиться другою половиною переказу між своїми картками.
 * Якщо пара вже тут, зводить одразу.
 *
 * @returns {Promise<object|null>} підсумок зведення або `null`, коли пари ще немає.
 */
const recordIncomingForPairing = async ({ userId, provider, amount, currency, merchant, accountKey, transferHint = false }) => {
  const id = createBankCardId();
  // У черзі транзакцій: голий запис посеред чужого `BEGIN` зник би з його
  // відкатом, і друга половина переказу вже не знайшла б пари.
  await withTransaction(db, (tx) =>
    tx.run(
      `INSERT INTO bank_inbox (id, user_id, provider, external_id, created_at, merchant, merchant_key,
         amount, currency, type, account_key, transfer_hint)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'income', ?, ?)`,
      [
        id,
        userId,
        provider,
        `${provider}:in:${uuidv4()}`,
        new Date().toISOString(),
        String(merchant ?? '').slice(0, 120),
        merchantKey(merchant),
        amount,
        currency,
        accountKey,
        transferHint ? 1 : 0,
      ],
    ),
  );
  const paired = await tryPairOwnTransfer(userId, id);
  if (paired) await notifyOwnTransfer(userId, paired);
  return paired;
};

/**
 * Шукає другу половину переказу для запису `inboxId` і, якщо знаходить,
 * зводить обидві. Відмова (борг пішов би в мінус, немає курсу) лишає все як
 * було: краще зайва витрата, яку видно й можна прибрати, ніж зламаний баланс.
 */
const tryPairOwnTransfer = async (userId, inboxId) => {
  const row = await db.get('SELECT * FROM bank_inbox WHERE id = ? AND user_id = ? LIMIT 1', [inboxId, userId]);
  if (!row || row.paired_with || !row.account_key) return null;
  const createdMs = Date.parse(row.created_at);
  if (!Number.isFinite(createdMs)) return null;

  const candidates = await db.all(
    `SELECT * FROM bank_inbox
     WHERE user_id = ? AND id <> ? AND paired_with IS NULL AND account_key IS NOT NULL
       AND type <> ? AND created_at >= ? AND created_at <= ?`,
    [
      userId,
      inboxId,
      row.type,
      new Date(createdMs - PAIR_WINDOW_MS).toISOString(),
      new Date(createdMs + PAIR_WINDOW_MS).toISOString(),
    ],
  );
  if (!candidates?.length) return null;

  const convert = await buildAccountUnitConverter();
  const toRecord = (r) => ({
    id: r.id,
    type: r.type,
    amountUsd: convert(Number(r.amount) || 0, r.currency, 'USD'),
    accountKey: r.account_key,
    createdAtMs: Date.parse(r.created_at),
    // Позначка з моменту запису — плюс перерахунок з назви: правила
    // розпізнавання з часом доповнюються, а рядок, записаний раніше, мав би
    // інакше лишитися зі старою, хибною відповіддю.
    transferHint: Boolean(r.transfer_hint) || isTransferLike({ merchant: r.merchant }),
    pairedWith: r.paired_with,
  });
  const match = findTransferPair(toRecord(row), candidates.map(toRecord));
  if (!match) return null;
  const other = candidates.find((c) => c.id === match.id);
  const [outRow, inRow] = row.type === 'expense' ? [row, other] : [other, row];

  try {
    return await settleOwnTransfer(userId, outRow, inRow, convert);
  } catch (error) {
    if (error instanceof TransactionRefused) return null;
    throw error;
  }
};

/**
 * Зведення двох половин переказу.
 *
 * Той самий рахунок з обох боків (дві картки ведуться в Denga одним
 * рахунком) — переказ нічого не рухає: витрата прибирається. Різні рахунки —
 * витрата перетворюється на переказ, тим самим рядком, щоб історія й картка
 * в чаті лишились при ньому. Суми беруться в одиницях рахунків: з боку
 * списання — те, що вже списалося, з боку зарахування — те, що прийшло.
 */
const settleOwnTransfer = async (userId, outRow, inRow, convert) =>
  withTransaction(db, async (tx) => {
    // Інший процес міг звести ці рядки, поки ми шукали пару.
    const fresh = await tx.all('SELECT id, paired_with FROM bank_inbox WHERE id IN (?, ?)', [outRow.id, inRow.id]);
    if (fresh.length !== 2 || fresh.some((r) => r.paired_with)) return null;

    const outTx = outRow.transaction_id
      ? await tx.get('SELECT * FROM transactions WHERE user_id = ? AND id = ? LIMIT 1', [userId, outRow.transaction_id])
      : null;
    if (!outTx || outTx.type !== 'expense') return null;
    const inTx = inRow.transaction_id
      ? await tx.get('SELECT * FROM transactions WHERE user_id = ? AND id = ? LIMIT 1', [userId, inRow.transaction_id])
      : null;

    const fromKey = String(outRow.account_key);
    const toKey = String(inRow.account_key);
    const accounts = await getAccountRowsForEffects(tx, userId, [fromKey, toKey]);
    const fromAccount = accounts.get(fromKey);
    const toAccount = accounts.get(toKey);
    if (!fromAccount || !toAccount) return null;
    const names = await accountNamesByKey(tx, userId, [fromKey, toKey]);

    const markPaired = async (transactionId) => {
      await tx.run('UPDATE bank_inbox SET paired_with = ?, transaction_id = ? WHERE id = ?', [
        inRow.id,
        transactionId,
        outRow.id,
      ]);
      await tx.run('UPDATE bank_inbox SET paired_with = ?, transaction_id = ? WHERE id = ?', [
        outRow.id,
        transactionId,
        inRow.id,
      ]);
    };
    const removeIncome = async () => {
      if (!inTx) return;
      await applyTransactionEffects(tx, userId, inTx, -1, convert);
      await tx.run('DELETE FROM transactions WHERE user_id = ? AND id = ?', [userId, inTx.id]);
    };

    if (fromKey === toKey) {
      await assertTransactionPreconditions(
        tx,
        userId,
        [{ tx: outTx, multiplier: -1 }, ...(inTx ? [{ tx: inTx, multiplier: -1 }] : [])],
        convert,
      );
      await applyTransactionEffects(tx, userId, outTx, -1, convert);
      await tx.run('DELETE FROM transactions WHERE user_id = ? AND id = ?', [userId, outTx.id]);
      await removeIncome();
      await markPaired(null);
      const name = names.get(fromKey);
      return {
        kind: 'same-account',
        accountName: name,
        message: `🔁 Переказ між твоїми картками на рахунку «${name}» — він нічого не змінює, тож витрату прибрано`,
      };
    }

    const fromUnit = String(fromAccount.primaryCurrency).toUpperCase();
    const toUnit = String(toAccount.primaryCurrency).toUpperCase();
    const inAccountUnit = (amount, currency, unit, booked) => {
      if (booked && String(booked.currency).toUpperCase() === unit && booked.amount > 0) return booked.amount;
      if (String(currency).toUpperCase() === unit) return Number(amount);
      return convert(Number(amount), currency, unit);
    };
    const fromAmount = inAccountUnit(outTx.amount, outTx.currency, fromUnit, {
      amount: Number(outTx.accountAmount),
      currency: outTx.accountCurrency,
    });
    const toAmount = inAccountUnit(
      inRow.amount,
      inRow.currency,
      toUnit,
      inTx ? { amount: Number(inTx.accountAmount), currency: inTx.accountCurrency } : null,
    );
    if (!(fromAmount > 0) || !(toAmount > 0)) return null;

    const transfer = {
      ...outTx,
      type: 'transfer',
      categoryId: 'transfer',
      amount: fromAmount,
      currency: fromUnit,
      fromAccountKey: fromKey,
      toAccountKey: toKey,
      transferToAmount: toAmount,
      transferToCurrency: toUnit,
      accountKey: null,
      accountAmount: null,
      accountCurrency: null,
      amountUah: null,
      amountPln: null,
      amountUsd: null,
    };
    await assertTransactionPreconditions(
      tx,
      userId,
      [
        { tx: outTx, multiplier: -1 },
        ...(inTx ? [{ tx: inTx, multiplier: -1 }] : []),
        { tx: transfer, multiplier: 1 },
      ],
      convert,
    );
    await applyTransactionEffects(tx, userId, outTx, -1, convert);
    await removeIncome();
    await tx.run(
      `UPDATE transactions SET type = 'transfer', categoryId = 'transfer', amount = ?, currency = ?,
         fromAccountKey = ?, toAccountKey = ?, transferToAmount = ?, transferToCurrency = ?,
         accountKey = NULL, accountAmount = NULL, accountCurrency = NULL,
         amountUah = NULL, amountPln = NULL, amountUsd = NULL
       WHERE user_id = ? AND id = ?`,
      [fromAmount, fromUnit, fromKey, toKey, toAmount, toUnit, userId, outTx.id],
    );
    await applyTransactionEffects(tx, userId, transfer, 1, convert);
    await markPaired(outTx.id);
    return {
      kind: 'transfer',
      transactionId: outTx.id,
      message:
        `🔁 Переказ між твоїми рахунками: ${formatSmartAmount(fromAmount, fromUnit)} з «${names.get(fromKey)}»` +
        ` → ${formatSmartAmount(toAmount, toUnit)} на «${names.get(toKey)}»`,
    };
  });

/** Одне повідомлення в чат замість картки витрати, якої насправді не було. */
const notifyOwnTransfer = async (userId, paired) => {
  const chatId = await getBotChatId(userId);
  if (!chatId) return;
  await enqueueOutbox(db, { chatId, lane: 'interactive', text: paired.message });
};

/** Як далеко назад повторна спроба шукає незведені половини переказів. */
const OWN_TRANSFER_RETRY_MS = 48 * 60 * 60 * 1000;
let ownTransferRetryRunning = false;

/**
 * Повторна спроба звести недавні половини переказів.
 *
 * Зведення пробується, щойно приходить друга половина. Але буває, що в ту
 * мить не вийшло: не було курсу, процес перезапускався, або правило
 * розпізнавання навчилося впізнавати переказ уже після того, як обидві
 * половини лягли в базу. Пара визначається часом між самими половинами, а не
 * часом спроби, тож пізніший прохід зведе їх так само.
 */
const retryOwnTransferPairs = async () => {
  if (ownTransferRetryRunning) return 0;
  ownTransferRetryRunning = true;
  let paired = 0;
  try {
    const rows = await db.all(
      `SELECT id, user_id AS userId FROM bank_inbox
       WHERE type = 'income' AND paired_with IS NULL AND account_key IS NOT NULL AND created_at >= ?
       ORDER BY created_at`,
      [new Date(Date.now() - OWN_TRANSFER_RETRY_MS).toISOString()],
    );
    for (const row of rows ?? []) {
      const userId = String(row.userId);
      const result = await tryPairOwnTransfer(userId, row.id);
      if (!result) continue;
      paired += 1;
      await notifyOwnTransfer(userId, result);
    }
  } finally {
    ownTransferRetryRunning = false;
  }
  return paired;
};

// --- Вебхук банку ---

/**
 * Адреса, яку прописуємо в банку. Секрет у шляху, а не в query: деякі проксі
 * ріжуть рядок запиту при переадресації, і тоді вебхук мовчки приходив би без
 * токена.
 */
const buildBankWebhookUrl = (req, provider, webhookToken) => {
  const proto = String(req.get('x-forwarded-proto') ?? req.protocol ?? 'https').split(',')[0].trim();
  const host = String(req.get('x-forwarded-host') ?? req.get('host') ?? '').split(',')[0].trim();
  return host ? `${proto}://${host}/api/bank/${provider}/hook/${webhookToken}` : '';
};

const BANK_WEBHOOK_RATE_LIMIT_PER_MIN = perInstanceLimit(Number(process.env.BANK_WEBHOOK_RATE_LIMIT_PER_MIN) || 120);
app.use(
  '/api/bank/monobank/hook',
  rateLimitMiddleware({
    windowMs: 60_000,
    max: BANK_WEBHOOK_RATE_LIMIT_PER_MIN,
    keyFn: (req) => `bank-hook:${clientIpKey(req)}`,
  }),
);

/**
 * Прийом виписки monobank.
 *
 * Банк дає на відповідь пʼять секунд, а запис операції може чекати на курс
 * валют — тобто на чужу мережу. Тому відповідаємо одразу, а роботу робимо
 * після: невідповідь коштувала б трьох повторів і вимкненого вебхука, тоді як
 * повтор через власну помилку однаково впіймається на `external_id`.
 *
 * Той самий маршрут відповідає на перевірку адреси: перш ніж увімкнути
 * вебхук, monobank стукає сюди й чекає 200. Токен усе одно перевіряється —
 * друкарська помилка має провалити встановлення голосно, а не тихо створити
 * адресу, куди прилітатиме чуже.
 */
app.all('/api/bank/monobank/hook/:token', async (req, res) => {
  const token = String(req.params?.token ?? '').trim();
  const link = token
    ? await db.get(
        `SELECT user_id AS userId FROM bank_links
         WHERE provider = 'monobank' AND webhook_token = ?
         LIMIT 1`,
        [token],
      )
    : null;
  if (!link?.userId) {
    res.status(404).json({ error: 'Unknown webhook' });
    return;
  }
  const event = req.method === 'POST' ? normalizeStatementEvent(req.body) : null;
  res.status(200).json({ ok: true });
  if (!event) return;

  const userId = String(link.userId);
  try {
    const account = await db.get(
      `SELECT account_key AS accountKey, currency FROM bank_links
       WHERE user_id = ? AND provider = 'monobank' AND bank_account_id = ?
       LIMIT 1`,
      [userId, event.accountId],
    );
    // Вебхук один на всі рахунки клієнта, тож сюди приходять і ті картки, яких
    // людина не привʼязувала. Це не помилка — просто не наша операція.
    if (!account?.accountKey) return;

    const entry = statementToEntry({ item: event.item, accountCurrency: normalizeDenomination(account.currency) });
    if (!entry) return;

    await recordAutomaticTransaction({
      userId,
      provider: 'monobank',
      externalId: entry.externalId,
      type: entry.type,
      amount: entry.amount,
      currency: entry.currency,
      merchant: entry.merchant,
      mcc: entry.mcc,
      accountKey: account.accountKey,
      timeMs: entry.timeMs,
    });
  } catch (error) {
    console.error('[bank] не вдалося записати операцію monobank', error?.message || error);
  }
});

// --- API Logic ---
app.use('/api', authMiddleware);

/**
 * Персональний ліміт після авторизації. Рахується id користувача, а не адресою:
 * тут особу вже перевірено підписом, тож ключ точний і не залежить від того,
 * що донесе проксі.
 */
const USER_RATE_LIMIT_PER_MIN = perInstanceLimit(Number(process.env.USER_RATE_LIMIT_PER_MIN) || 300);
const userRateLimit = rateLimitMiddleware({
  windowMs: 60_000,
  max: USER_RATE_LIMIT_PER_MIN,
  keyFn: (req) => (req.authUserId ? `u:${req.authUserId}` : null),
});
app.use('/api', userRateLimit);

/**
 * Куди їдуть скарги на помилки. Без цього числа фіча вимкнена: слати нема
 * кому, і чесніше відповісти клієнту відмовою, ніж мовчки з'їсти лист, який
 * людина писала.
 */
const FEEDBACK_CHAT_ID = Number(process.env.FEEDBACK_CHAT_ID) || 0;

/**
 * Власний ліміт поверх загального. Триста запитів на хвилину — це про роботу
 * застосунку, а тут людина пише текст руками: більше кількох листів за десять
 * хвилин означає або зрив, або флуд, і в обох випадках приймати їх нема сенсу.
 */
const FEEDBACK_RATE_LIMIT = perInstanceLimit(Number(process.env.FEEDBACK_RATE_LIMIT_PER_10MIN) || 3);
const feedbackRateLimit = rateLimitMiddleware({
  windowMs: 10 * 60_000,
  max: FEEDBACK_RATE_LIMIT,
  keyFn: (req) => (req.authUserId ? `fb:${req.authUserId}` : null),
});

app.post('/api/feedback', feedbackRateLimit, async (req, res) => {
  const userId = String(req.authUserId ?? '');
  if (!userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  if (!FEEDBACK_CHAT_ID) {
    res.status(503).json({ error: 'Feedback is not configured', code: 'not_configured' });
    return;
  }
  const text = normalizeFeedbackText(req.body?.text);
  if (!text) {
    res.status(400).json({ error: `text must be 1..${FEEDBACK_MAX_LENGTH} characters` });
    return;
  }
  const image = normalizeFeedbackImage(req.body?.image);
  if (!image.ok) {
    res.status(400).json({ error: `image is ${image.reason}`, code: image.reason });
    return;
  }

  // Через outbox, а не напряму: цей процес — API, бота під рукою в нього
  // немає. Заразом лист переживе перезапуск і не загубиться на деплої.
  const nowMs = Date.now();
  await enqueueOutbox(db, {
    chatId: FEEDBACK_CHAT_ID,
    // Скарга чекає на відповідь живої людини, тож іде поперед розсилок.
    lane: 'interactive',
    nowMs,
    text: buildFeedbackReport({
      text,
      userId,
      username: req.authUsername,
      screen: req.body?.screen,
      appVersion: req.body?.appVersion,
      platform: req.body?.platform,
      tgVersion: req.body?.tgVersion,
      error: req.body?.error,
      hasImage: Boolean(image.image),
    }),
  });

  if (image.image) {
    // Окремим повідомленням, а не підписом: підпис у Telegram обмежений 1024
    // символами, а лист буває вчетверо довшим — частина скарги просто зникла б.
    //
    // Секунда вперед — щоб знімок не обігнав текст: черга бере рядки за часом,
    // і при однаковій мітці порядок двох сусідів нічим не закріплений.
    await enqueueOutbox(db, {
      chatId: FEEDBACK_CHAT_ID,
      kind: 'photo',
      lane: 'interactive',
      nowMs: nowMs + 1000,
      fileBase64: image.image,
      fileOptions: { filename: 'feedback.jpg', contentType: 'image/jpeg' },
      options: { caption: buildFeedbackPhotoCaption({ userId, username: req.authUsername }) },
    });
  }

  res.status(202).json({ ok: true });
});

app.get('/api/reports/settings', async (req, res) => {
  const userId = String(req.authUserId ?? '');
  if (!userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const settings = await getReportSettings(db, userId);
  res.json(settings);
});

app.put('/api/reports/settings', async (req, res) => {
  const userId = String(req.authUserId ?? '');
  if (!userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const patch = {};
  if (req.body?.sendTime !== undefined) {
    const parsed = parseSendTime(req.body.sendTime);
    if (!parsed) {
      res.status(400).json({ error: 'sendTime must be HH:MM' });
      return;
    }
    patch.sendTime = parsed;
  }
  if (req.body?.autoWeekly !== undefined) patch.autoWeekly = Boolean(req.body.autoWeekly);
  if (req.body?.autoMonthly !== undefined) patch.autoMonthly = Boolean(req.body.autoMonthly);
  if (req.body?.reportCurrency !== undefined) patch.reportCurrency = normalizeCurrency(req.body.reportCurrency);
  const settings = await updateReportSettings(db, userId, patch);
  res.json(settings);
});

app.get('/api/reminders', async (req, res) => {
  const userId = String(req.authUserId ?? '');
  if (!userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const reminders = await listReminders(db, userId);
  res.json(reminders);
});

app.patch('/api/reminders/:id', async (req, res) => {
  const userId = String(req.authUserId ?? '');
  const id = String(req.params.id ?? '').trim();
  if (!userId || !id) {
    res.status(400).json({ error: 'invalid request' });
    return;
  }
  const current = await db.get('SELECT id, kind FROM user_reminders WHERE user_id = ? AND id = ? LIMIT 1', [userId, id]);
  if (!current) {
    res.status(404).json({ error: 'Reminder not found' });
    return;
  }
  const kind = String(current.kind);
  if (req.body?.kind !== undefined && String(req.body.kind) !== kind) {
    res.status(400).json({ error: 'kind cannot be changed' });
    return;
  }
  if (!isValidReminderKind(kind)) {
    res.status(400).json({ error: 'invalid reminder kind' });
    return;
  }
  const nextTime = req.body?.timeHHMM === undefined ? undefined : parseSendTime(req.body.timeHHMM);
  if (req.body?.timeHHMM !== undefined && !nextTime) {
    res.status(400).json({ error: 'timeHHMM must be HH:MM' });
    return;
  }
  const leadDaysRaw = req.body?.leadDays;
  let leadDays;
  if (leadDaysRaw !== undefined) {
    const n = Number(leadDaysRaw);
    const raw = Number.isFinite(n) ? Math.trunc(n) : 0;
    if (kind === 'fx_change') leadDays = Math.min(100, Math.max(1, raw));
    else if (kind === 'inactivity') leadDays = Math.min(90, Math.max(1, raw));
    else if (kind === 'shift_evening_before') leadDays = Math.min(30, Math.max(1, raw));
    else if (kind === 'shift_unclosed') leadDays = 0;
    else if (kind === 'subscriptions') leadDays = Math.min(31, Math.max(0, raw));
    else leadDays = 0;
  }
  await db.run(
    `UPDATE user_reminders
     SET title = COALESCE(?, title),
         enabled = COALESCE(?, enabled),
         time_hhmm = COALESCE(?, time_hhmm),
         lead_days = COALESCE(?, lead_days),
         updated_at = ?
     WHERE user_id = ? AND id = ?`,
    [
      req.body?.title === undefined ? null : String(req.body.title).trim(),
      req.body?.enabled === undefined ? null : (req.body.enabled ? 1 : 0),
      nextTime ?? null,
      leadDays === undefined ? null : leadDays,
      new Date().toISOString(),
      userId,
      id,
    ]
  );
  const reminders = await listReminders(db, userId);
  res.json(reminders.find((r) => r.id === id) ?? null);
});

app.get('/api/budgets', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  if (!userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const rows = await db.all(
    `SELECT category_id AS categoryId, monthly_limit AS monthlyLimit, currency FROM category_budgets WHERE user_id = ? ORDER BY category_id ASC`,
    [userId]
  );
  res.json(rows || []);
});

app.put('/api/budgets/:categoryId', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  const categoryId = String(req.params.categoryId ?? '').trim();
  if (!userId || !categoryId) {
    res.status(400).json({ error: 'invalid categoryId' });
    return;
  }
  const limit = Number(req.body?.monthlyLimit);
  if (!Number.isFinite(limit) || limit < 0) {
    res.status(400).json({ error: 'monthlyLimit must be a number >= 0' });
    return;
  }
  const currency = normalizeCurrency(req.body?.currency);
  const now = new Date().toISOString();
  if (limit === 0) {
    await db.run('DELETE FROM category_budgets WHERE user_id = ? AND category_id = ?', [userId, categoryId]);
    res.json({ categoryId, monthlyLimit: 0, currency });
    return;
  }
  await db.run(
    `INSERT INTO category_budgets (user_id, category_id, monthly_limit, currency, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id, category_id) DO UPDATE SET
       monthly_limit = excluded.monthly_limit,
       currency = excluded.currency,
       updated_at = excluded.updated_at`,
    [userId, categoryId, limit, currency, now]
  );
  res.json({ categoryId, monthlyLimit: limit, currency });
});

app.delete('/api/budgets/:categoryId', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  const categoryId = String(req.params.categoryId ?? '').trim();
  if (!userId || !categoryId) {
    res.status(400).json({ error: 'invalid categoryId' });
    return;
  }
  await db.run('DELETE FROM category_budgets WHERE user_id = ? AND category_id = ?', [userId, categoryId]);
  res.status(204).end();
});

app.get('/api/expense-templates', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  if (!userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const rows = await db.all(
    `SELECT id, name, type, amount, currency, category_id AS categoryId,
            note, account_key AS accountKey
     FROM expense_templates
     WHERE user_id = ?
     ORDER BY created_at DESC`,
    [userId]
  );
  res.json((rows || []).map(mapTemplateRow));
});

app.post('/api/expense-templates', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  if (!userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const validated = validateTemplatePayload(req.body);
  if (!validated.ok) {
    res.status(validated.status).json({ error: validated.error, code: validated.code });
    return;
  }

  const existing = await db.get(
    'SELECT COUNT(*) AS count FROM expense_templates WHERE user_id = ?',
    [userId]
  );
  if (Number(existing?.count ?? 0) >= TEMPLATES_PER_USER_MAX) {
    res.status(409).json({
      error: `at most ${TEMPLATES_PER_USER_MAX} templates`,
      code: 'TEMPLATE_LIMIT_REACHED',
    });
    return;
  }

  const now = new Date().toISOString();
  // The client may supply an id so a template imported from local storage keeps
  // its identity instead of being duplicated on a second import.
  const id = typeof req.body?.id === 'string' && req.body.id.trim()
    ? req.body.id.trim().slice(0, 64)
    : uuidv4();

  await db.run(
    `INSERT INTO expense_templates
      (id, user_id, name, type, amount, currency, category_id, note, account_key, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name,
       type = excluded.type,
       amount = excluded.amount,
       currency = excluded.currency,
       category_id = excluded.category_id,
       note = excluded.note,
       account_key = excluded.account_key,
       updated_at = excluded.updated_at
     WHERE expense_templates.user_id = excluded.user_id`,
    [
      id,
      userId,
      validated.name,
      validated.type,
      validated.amount,
      validated.currency,
      validated.categoryId,
      validated.note,
      validated.account,
      now,
      now,
    ]
  );

  const row = await db.get(
    `SELECT id, name, type, amount, currency, category_id AS categoryId,
            note, account_key AS accountKey
     FROM expense_templates
     WHERE user_id = ? AND id = ?`,
    [userId, id]
  );
  if (!row) {
    res.status(409).json({ error: 'template id already taken', code: 'TEMPLATE_ID_CONFLICT' });
    return;
  }
  res.status(201).json(mapTemplateRow(row));
});

app.delete('/api/expense-templates/:id', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  const id = String(req.params.id ?? '').trim();
  if (!userId || !id) {
    res.status(400).json({ error: 'invalid id' });
    return;
  }
  const result = await db.run('DELETE FROM expense_templates WHERE user_id = ? AND id = ?', [userId, id]);
  if (!result?.changes) {
    res.status(404).json({ error: 'Template not found' });
    return;
  }
  res.status(204).end();
});

const GOAL_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
const mapGoalRow = (row, saved, contributionsCount, accountKey = null) => ({
  /** Рахунок цілі в гаманці: його баланс і є прогресом. */
  accountKey: accountKey ?? (row.account_key ? String(row.account_key) : null),
  id: row.id,
  name: row.name,
  type: row.type === 'income' ? 'income' : 'savings',
  targetAmount: Number(row.target_amount) || 0,
  baselineAmount: Number(row.baseline_amount) || 0,
  saved: Number(saved) || 0,
  contributionsCount: Number(contributionsCount) || 0,
  currency: normalizeCurrency(row.currency),
  deadline: row.deadline || null,
  icon: typeof row.icon === 'string' && row.icon.trim() ? row.icon.trim() : 'target',
  color: typeof row.color === 'string' && GOAL_COLOR_RE.test(row.color) ? row.color : '#7C5CFF',
  archived: Boolean(row.archived),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

/**
 * Earliest deadline a new goal may carry. The server clock is UTC while the
 * date picker offers the user's local day, so a client an hour ahead of UTC
 * would otherwise have "today" rejected — hence the day of slack.
 */
const earliestAllowedDeadline = () => new Date(Date.now() - 86400000).toISOString().slice(0, 10);

/**
 * Конвертер під підпис `goal-progress.js`: там математика прогресу цілі, тут —
 * прив'язка до серверних курсів.
 */
const goalConverter = (fx) => (amount, from, to) =>
  convertCurrencyServer(amount, normalizeCurrency(from), normalizeCurrency(to), fx);

const contributionInGoalCurrency = (row, goalCurrency, fx) =>
  contributionInGoalCurrencyPure(row, goalCurrency, goalConverter(fx));

const sumGoalContributions = (contribRows, goalCurrency, fx, baseline = 0) =>
  sumGoalContributionsPure(contribRows, goalCurrency, goalConverter(fx), baseline);

/**
 * Прогрес цілі — це баланс її рахунку, а не окремий лічильник. Тож дохід у ціль
 * піднімає і прогрес, і капітал, а витрата з цілі знімає і те, і те.
 *
 * Ціль, яка рахунку ще не має (створена до цієї зміни), отримує його тут же, зі
 * стартовим балансом, що дорівнює старому `saved` — щоб число на екрані не
 * стрибнуло після оновлення.
 */
const resolveGoalProgress = async (userId, goalRow, contribList, fx) => {
  const goalCurrency = normalizeCurrency(goalRow.currency);
  const accountKey = await backfillGoalAccount(
    db,
    userId,
    goalRow,
    sumGoalContributions(contribList, goalCurrency, fx, goalRow.baseline_amount)
  );
  return { accountKey, saved: await getGoalAccountBalance(db, userId, accountKey) };
};

app.get('/api/goals', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  if (!userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const rows = await db.all(
    `SELECT g.id, g.user_id, g.name, g.type, g.target_amount, g.baseline_amount, g.currency, g.deadline, g.icon, g.color, g.archived, g.created_at, g.updated_at, g.account_key
     FROM goals g
     WHERE g.user_id = ?
     ORDER BY g.archived ASC, g.updated_at DESC`,
    [userId]
  );
  const contribRows = await db.all(
    `SELECT gc.goal_id AS goalId, gc.amount, gc.currency, gc.converted_amount AS convertedAmount
     FROM goal_contributions gc
     JOIN goals g ON g.id = gc.goal_id
     WHERE g.user_id = ?`,
    [userId]
  );
  const byGoal = new Map();
  for (const c of contribRows || []) {
    if (!byGoal.has(c.goalId)) byGoal.set(c.goalId, []);
    byGoal.get(c.goalId).push(c);
  }

  // Баланси всіх цілей одним запитом. Раніше на кожну ціль ішов окремий
  // `SELECT`, а для цілі без рахунку — ще й запис, тобто читання списку
  // могло писати в базу.
  const balanceRows = await db.all(
    'SELECT account_key AS accountKey, primary_amount AS amount FROM account_portfolio WHERE user_id = ? AND section = ?',
    [userId, GOAL_SECTION],
  );
  const balanceByKey = new Map((balanceRows || []).map((r) => [String(r.accountKey), Number(r.amount) || 0]));

  // Курси потрібні лише щоб завести рахунок давній цілі, яка його ще не має.
  // Таких лишилися одиниці, тож ходити по них на кожне читання списку не варто.
  let fx = null;
  const goalFx = async () => (fx ??= await fetchFxRates().catch(() => FX_FALLBACK));

  const out = [];
  for (const r of rows || []) {
    const list = byGoal.get(r.id) || [];
    const existingKey = String(r.account_key ?? '').trim();
    if (existingKey) {
      out.push(mapGoalRow(r, balanceByKey.get(existingKey) ?? 0, list.length, existingKey));
      continue;
    }
    // Легасі-ціль без рахунку: заводимо його один раз, далі вона піде швидким шляхом.
    const { accountKey, saved } = await resolveGoalProgress(userId, r, list, await goalFx());
    out.push(mapGoalRow(r, saved, list.length, accountKey));
  }
  res.json(out);
});

app.post('/api/goals', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  if (!userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
  const type = req.body?.type === 'income' ? 'income' : 'savings';
  const targetAmount = Number(req.body?.targetAmount);
  const baselineAmount = req.body?.baselineAmount === undefined ? 0 : Number(req.body.baselineAmount);
  const currency = normalizeCurrency(req.body?.currency);
  const deadlineRaw = req.body?.deadline;
  const deadline =
    deadlineRaw === null || deadlineRaw === undefined || deadlineRaw === ''
      ? null
      : typeof deadlineRaw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(deadlineRaw)
        ? deadlineRaw
        : undefined;
  if (deadline === undefined && deadlineRaw !== null && deadlineRaw !== undefined && deadlineRaw !== '') {
    res.status(400).json({ error: 'deadline must be YYYY-MM-DD or empty' });
    return;
  }
  if (type === 'income' && !deadline) {
    res.status(400).json({ error: 'deadline is required for income goals', code: 'DEADLINE_REQUIRED' });
    return;
  }
  if (deadline && deadline < earliestAllowedDeadline()) {
    res.status(400).json({ error: 'deadline cannot be in the past', code: 'DEADLINE_IN_PAST' });
    return;
  }
  const icon = typeof req.body?.icon === 'string' && req.body.icon.trim() ? req.body.icon.trim().slice(0, 48) : 'target';
  const colorRaw = typeof req.body?.color === 'string' ? req.body.color.trim() : '';
  const color = GOAL_COLOR_RE.test(colorRaw) ? colorRaw : '#7C5CFF';

  if (!name) {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  if (!Number.isFinite(targetAmount) || targetAmount <= 0) {
    res.status(400).json({ error: 'targetAmount must be > 0' });
    return;
  }
  if (!Number.isFinite(baselineAmount) || baselineAmount < 0) {
    res.status(400).json({ error: 'baselineAmount must be >= 0' });
    return;
  }

  const id = uuidv4();
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO goals (id, user_id, name, type, target_amount, baseline_amount, currency, deadline, icon, color, archived, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    [id, userId, name, type, targetAmount, baselineAmount, currency, deadline, icon, color, now, now]
  );
  // Ціль одразу отримує свій рахунок у гаманці. Стартова сума — це його
  // початковий залишок, так само як у рахунку, доданого вручну: транзакції за
  // нею немає, бо ці гроші вже були до появи цілі.
  const accountKey = await ensureGoalAccount(db, userId, {
    id,
    name,
    currency,
    openingBalance: baselineAmount,
  });
  await db.run('UPDATE goals SET account_key = ? WHERE id = ? AND user_id = ?', [accountKey, id, userId]);
  const row = await db.get(
    `SELECT g.id, g.user_id, g.name, g.type, g.target_amount, g.baseline_amount, g.currency, g.deadline, g.icon, g.color, g.archived, g.created_at, g.updated_at, g.account_key
     FROM goals g WHERE g.id = ? AND g.user_id = ?`,
    [id, userId]
  );
  res.status(201).json(mapGoalRow(row, baselineAmount, 0, accountKey));
});

app.patch('/api/goals/:id', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  const id = String(req.params.id ?? '').trim();
  if (!userId || !id) {
    res.status(400).json({ error: 'invalid id' });
    return;
  }
  const current = await db.get('SELECT * FROM goals WHERE user_id = ? AND id = ? LIMIT 1', [userId, id]);
  if (!current) {
    res.status(404).json({ error: 'Goal not found' });
    return;
  }

  const name =
    typeof req.body?.name === 'string'
      ? req.body.name.trim().replace(/\s+/g, ' ')
      : current.name;
  const type = req.body?.type === undefined ? (current.type === 'income' ? 'income' : 'savings') : (req.body.type === 'income' ? 'income' : 'savings');
  const targetAmount =
    req.body?.targetAmount === undefined ? Number(current.target_amount) : Number(req.body.targetAmount);
  const baselineAmount =
    req.body?.baselineAmount === undefined ? Number(current.baseline_amount) || 0 : Number(req.body.baselineAmount);
  const currency = req.body?.currency === undefined ? normalizeCurrency(current.currency) : normalizeCurrency(req.body.currency);
  let deadline = current.deadline;
  if (req.body?.deadline !== undefined) {
    const d = req.body.deadline;
    if (d === null || d === '') deadline = null;
    else if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) deadline = d;
    else {
      res.status(400).json({ error: 'deadline must be YYYY-MM-DD or null' });
      return;
    }
  }
  if (type === 'income' && !deadline) {
    res.status(400).json({ error: 'deadline is required for income goals', code: 'DEADLINE_REQUIRED' });
    return;
  }
  // An already-expired goal keeps its past deadline, so the bound here is the
  // start of the run, not today: a deadline before it makes the run negative
  // and blows up the per-day pace.
  const startedOn = String(current.created_at ?? '').slice(0, 10);
  if (deadline && startedOn && deadline < startedOn) {
    res.status(400).json({ error: 'deadline cannot precede the goal start', code: 'DEADLINE_BEFORE_START' });
    return;
  }
  const icon =
    typeof req.body?.icon === 'string' && req.body.icon.trim()
      ? req.body.icon.trim().slice(0, 48)
      : current.icon;
  const colorRaw = req.body?.color === undefined ? current.color : String(req.body.color ?? '').trim();
  const color = GOAL_COLOR_RE.test(colorRaw) ? colorRaw : current.color;
  const archived = req.body?.archived === undefined ? Boolean(current.archived) : Boolean(req.body.archived);

  if (!name) {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  if (!Number.isFinite(targetAmount) || targetAmount <= 0) {
    res.status(400).json({ error: 'targetAmount must be > 0' });
    return;
  }
  if (!Number.isFinite(baselineAmount) || baselineAmount < 0) {
    res.status(400).json({ error: 'baselineAmount must be >= 0' });
    return;
  }

  // Курс — до транзакції: усередині неї мережі бути не має.
  const fx = await fetchFxRates().catch(() => FX_FALLBACK);
  const previousCurrency = normalizeCurrency(current.currency);
  const previousBaseline = Number(current.baseline_amount) || 0;
  const existingAccountKey = String(current.account_key ?? '').trim();

  // Ціль, її внески й баланс рахунку змінюються разом: валюта, переведена в
  // цілі, але не на рахунку, — саме та розбіжність, яку тут прибрано.
  const { row, contribCount, accountKey, saved } = await withTransaction(db, async (tx) => {
    const now = new Date().toISOString();
    const rebased = rebaseGoalAccount({
      balance: existingAccountKey ? await getGoalAccountBalance(tx, userId, existingAccountKey) : 0,
      previousCurrency,
      nextCurrency: currency,
      previousBaseline,
      requestedBaseline: baselineAmount,
      convert: goalConverter(fx),
    });

    await tx.run(
      `UPDATE goals SET name = ?, type = ?, target_amount = ?, baseline_amount = ?, currency = ?, deadline = ?, icon = ?, color = ?, archived = ?, updated_at = ?
       WHERE id = ? AND user_id = ?`,
      [name, type, targetAmount, rebased.baseline, currency, deadline, icon, color, archived ? 1 : 0, now, id, userId]
    );

    // A frozen `converted_amount` is only meaningful against the currency it was
    // frozen for. Switching the goal's currency re-bases every contribution, so
    // the stored values are recomputed here — otherwise 8000 frozen as UAH would
    // be read straight back as 8000 USD.
    if (previousCurrency !== currency) {
      const stale = await tx.all(
        `SELECT id, amount, currency FROM goal_contributions WHERE goal_id = ? AND user_id = ?`,
        [id, userId]
      );
      for (const contribution of stale || []) {
        const from = contribution.currency ? normalizeCurrency(contribution.currency) : previousCurrency;
        const { converted, rate } = freezeContributionConversion(
          Number(contribution.amount) || 0,
          from,
          currency,
          goalConverter(fx)
        );
        await tx.run('UPDATE goal_contributions SET converted_amount = ?, fx_rate = ? WHERE id = ? AND user_id = ?', [
          converted,
          rate,
          contribution.id,
          userId,
        ]);
      }
    }

    const contribRows = await tx.all(
      `SELECT amount, currency, converted_amount AS convertedAmount
       FROM goal_contributions WHERE goal_id = ? AND user_id = ?`,
      [id, userId]
    );
    const goalRow = await tx.get(
      `SELECT g.id, g.user_id, g.name, g.type, g.target_amount, g.baseline_amount, g.currency, g.deadline, g.icon, g.color, g.archived, g.created_at, g.updated_at, g.account_key
       FROM goals g WHERE g.id = ? AND g.user_id = ?`,
      [id, userId]
    );
    // Давня ціль без рахунку отримує його вже в новій валюті й з уже
    // переведеною сумою — переводити його ще раз нижче не треба.
    const key = await backfillGoalAccount(
      tx,
      userId,
      goalRow,
      sumGoalContributions(contribRows, currency, fx, rebased.baseline)
    );
    // Назва й валюта рахунку йдуть за ціллю.
    await syncGoalAccount(tx, userId, key, { name, currency });
    if (existingAccountKey && previousCurrency !== currency) {
      // Валюта змінилась — баланс переведено за курсом. Раніше мінявся лише
      // підпис: 40 000 ₴ ставали 40 000 $.
      await tx.run(
        `UPDATE account_portfolio SET primary_amount = ?, updatedAt = ? WHERE account_key = ? AND user_id = ?`,
        [rebased.balance, now, key, userId]
      );
    } else if (existingAccountKey && rebased.baseline !== previousBaseline) {
      // Стартова сума — початковий залишок рахунку. Якщо її змінили, різницю
      // треба перенести на баланс: інакше правка стартової суми нічого б не робила.
      await tx.run(
        `UPDATE account_portfolio SET primary_amount = primary_amount + ?, updatedAt = ?
         WHERE account_key = ? AND user_id = ?`,
        [rebased.baseline - previousBaseline, now, key, userId]
      );
    }
    return {
      row: goalRow,
      contribCount: (contribRows || []).length,
      accountKey: key,
      saved: await getGoalAccountBalance(tx, userId, key),
    };
  });
  res.json(mapGoalRow(row, saved, contribCount, accountKey));
});

app.delete('/api/goals/:id', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  const id = String(req.params.id ?? '').trim();
  if (!userId || !id) {
    res.status(400).json({ error: 'invalid id' });
    return;
  }
  const cur = await db.get('SELECT id, account_key FROM goals WHERE user_id = ? AND id = ?', [userId, id]);
  if (!cur) {
    res.status(404).json({ error: 'Goal not found' });
    return;
  }
  // Курс — до транзакції: усередині неї мережі бути не має.
  const convert = await buildAccountUnitConverter();
  const goalAccount = String(cur.account_key ?? '').trim().toLowerCase();

  try {
    await withTransaction(db, async (tx) => {
      const linked = await tx.all(
        `SELECT transaction_id AS transactionId FROM goal_contributions
         WHERE goal_id = ? AND user_id = ? AND transaction_id IS NOT NULL
         ORDER BY date DESC, created_at DESC`,
        [id, userId]
      );
      const contributions = [];
      const seen = new Set();
      for (const row of linked || []) {
        const tid = row?.transactionId ? String(row.transactionId).trim() : '';
        if (!tid || seen.has(tid)) continue;
        seen.add(tid);
        const txRow = await tx.get('SELECT * FROM transactions WHERE user_id = ? AND id = ? LIMIT 1', [userId, tid]);
        if (txRow) contributions.push(txRow);
      }

      // Повертається рівно те, що ще лежить у цілі (див. `planGoalRefund`).
      // Раніше відкочувались усі внески, і гроші, вже витрачені з цілі,
      // зʼявлялися на картці вдруге. Внесок оцінюється тим самим курсом, яким
      // його нижче й знімуть.
      const accountsByKey = goalAccount ? await getAccountRowsForEffects(tx, userId, [goalAccount]) : new Map();
      const goalAccountRow = accountsByKey.get(goalAccount);
      const plan = planGoalRefund(
        contributions.map((txRow) => ({
          id: txRow.id,
          goalDelta: computeNetDeltas([{ tx: txRow, multiplier: 1 }], accountsByKey, convert).get(goalAccount) ?? 0,
        })),
        goalAccountRow ? Number(goalAccountRow.primaryAmount) || 0 : Infinity,
      );
      const byId = new Map(contributions.map((txRow) => [txRow.id, txRow]));
      const refunded = plan.refundIds.map((tid) => byId.get(tid));
      let partialRow = plan.partial ? byId.get(plan.partial.id) : null;
      let shrunk = partialRow ? shrinkContribution(partialRow, 1 - plan.partial.share) : null;
      if (shrunk && !(shrunk.amount > 0)) {
        // Від внеску лишилися б копійки округлення — повертаємо його цілком.
        refunded.push(partialRow);
        partialRow = null;
        shrunk = null;
      }

      await assertTransactionPreconditions(
        tx,
        userId,
        [
          ...refunded.map((txRow) => ({ tx: txRow, multiplier: -1 })),
          ...(partialRow ? [{ tx: partialRow, multiplier: -1 }, { tx: shrunk, multiplier: 1 }] : []),
        ],
        convert,
        { overdraftError: 'returning the goal money would push a debt balance below zero' },
      );
      for (const txRow of refunded) {
        await applyTransactionEffects(tx, userId, txRow, -1, convert);
        await tx.run('DELETE FROM transactions WHERE user_id = ? AND id = ?', [userId, txRow.id]);
      }
      if (partialRow) {
        // У транзакції лишається та частка внеску, що пішла з цілі раніше.
        await applyTransactionEffects(tx, userId, partialRow, -1, convert);
        await applyTransactionEffects(tx, userId, shrunk, 1, convert);
        // Суми дня скидаються разом із сумою; їх добере фоновий такт.
        await tx.run('UPDATE transactions SET amount = ?, transferToAmount = ?, amountUah = NULL, amountPln = NULL, amountUsd = NULL WHERE user_id = ? AND id = ?', [
          shrunk.amount,
          shrunk.transferToAmount ?? null,
          userId,
          partialRow.id,
        ]);
      }
      // Внески, що не повернулись, лишаються в історії як були: ці гроші
      // вийшли з цілі раніше, і переписувати те, що з ними сталося, нема чим.
      await tx.run('DELETE FROM goal_contributions WHERE goal_id = ? AND user_id = ?', [id, userId]);
      // Рахунок цілі йде разом із ціллю: усе, що на ньому лишалося з внесків,
      // уже повернуто вище.
      await deleteGoalAccount(tx, userId, cur.account_key);
      await tx.run('DELETE FROM goals WHERE id = ? AND user_id = ?', [id, userId]);
    });
  } catch (error) {
    if (sendIfRefused(res, error)) return;
    throw error;
  }
  res.status(204).end();
});

app.get('/api/goals/contribution-sources', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  if (!userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const rows = await db.all(
    `SELECT gc.source AS source, MAX(gc.created_at) AS lastUsed
     FROM goal_contributions gc
     JOIN goals g ON g.id = gc.goal_id
     WHERE g.user_id = ? AND gc.source IS NOT NULL AND TRIM(gc.source) <> ''
     GROUP BY gc.source
     ORDER BY lastUsed DESC
     LIMIT 12`,
    [userId]
  );
  res.json((rows || []).map((r) => r.source));
});

app.get('/api/goals/:id', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  const id = String(req.params.id ?? '').trim();
  if (!userId || !id) {
    res.status(400).json({ error: 'invalid id' });
    return;
  }
  const row = await db.get(
    `SELECT g.id, g.user_id, g.name, g.type, g.target_amount, g.baseline_amount, g.currency, g.deadline, g.icon, g.color, g.archived, g.created_at, g.updated_at, g.account_key
     FROM goals g
     WHERE g.user_id = ? AND g.id = ?`,
    [userId, id]
  );
  if (!row) {
    res.status(404).json({ error: 'Goal not found' });
    return;
  }
  const contribRows = await db.all(
    `SELECT amount, currency, converted_amount AS convertedAmount
     FROM goal_contributions WHERE goal_id = ? AND user_id = ?`,
    [id, userId]
  );
  const fx = await fetchFxRates().catch(() => FX_FALLBACK);
  const { accountKey, saved } = await resolveGoalProgress(userId, row, contribRows, fx);
  res.json(mapGoalRow(row, saved, (contribRows || []).length, accountKey));
});

app.get('/api/goals/:id/contributions', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  const goalId = String(req.params.id ?? '').trim();
  if (!userId || !goalId) {
    res.status(400).json({ error: 'invalid id' });
    return;
  }
  const goal = await db.get('SELECT id, currency FROM goals WHERE user_id = ? AND id = ?', [userId, goalId]);
  if (!goal) {
    res.status(404).json({ error: 'Goal not found' });
    return;
  }
  const goalCurrency = normalizeCurrency(goal.currency);
  const fx = await fetchFxRates().catch(() => FX_FALLBACK);
  const rows = await db.all(
    `SELECT id, goal_id AS goalId, amount, currency, converted_amount AS convertedAmount, source, date, note,
            created_at AS createdAt, transaction_id AS transactionId
     FROM goal_contributions
     WHERE goal_id = ? AND user_id = ?
     ORDER BY date DESC, created_at DESC`,
    [goalId, userId]
  );
  res.json(
    (rows || []).map((r) => {
      const cur = r.currency ? normalizeCurrency(r.currency) : goalCurrency;
      const amount = Number(r.amount) || 0;
      return {
        id: r.id,
        goalId: r.goalId,
        amount,
        currency: cur,
        convertedAmount: contributionInGoalCurrency(r, goalCurrency, fx),
        source: r.source ?? null,
        date: r.date,
        note: r.note ?? '',
        createdAt: r.createdAt,
        transactionId: r.transactionId ? String(r.transactionId) : null,
      };
    })
  );
});

app.post('/api/goals/:id/contributions', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  const goalId = String(req.params.id ?? '').trim();
  if (!userId || !goalId) {
    res.status(400).json({ error: 'invalid id' });
    return;
  }
  const goalRow = await db.get(
    'SELECT id, name, type, currency, archived FROM goals WHERE user_id = ? AND id = ?',
    [userId, goalId]
  );
  if (!goalRow) {
    res.status(404).json({ error: 'Goal not found' });
    return;
  }
  // Archiving a goal means the run is over. Nothing should keep landing in it —
  // least of all a contribution that would silently move an account balance.
  if (goalRow.archived) {
    res.status(409).json({ error: 'goal is archived', code: 'GOAL_ARCHIVED' });
    return;
  }
  const amount = Number(req.body?.amount);
  const date = typeof req.body?.date === 'string' ? req.body.date : '';
  const note = typeof req.body?.note === 'string' ? req.body.note.trim().slice(0, 500) : '';
  const source = typeof req.body?.source === 'string' ? req.body.source.trim().slice(0, 60) : '';
  const accountKeyRaw = req.body?.accountKey;
  const accountKey =
    typeof accountKeyRaw === 'string' && accountKeyRaw.trim()
      ? String(accountKeyRaw).trim().toLowerCase().slice(0, 48)
      : null;

  if (!Number.isFinite(amount) || amount <= 0) {
    res.status(400).json({ error: 'amount must be > 0' });
    return;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    return;
  }
  // An income goal counts money coming in, so nothing is withdrawn to feed it:
  // no expense, no account touched. Only a savings goal moves money aside.
  if (goalRow.type === 'income' && accountKey) {
    res.status(400).json({
      error: 'income goals are not funded from an account',
      code: 'ACCOUNT_NOT_FOR_INCOME',
    });
    return;
  }

  const goalCurrency = normalizeCurrency(goalRow.currency);
  // The currency the money actually came in as - may differ from the goal's
  // own currency (e.g. earned in UAH toward a USD goal).
  const enteredCurrency = req.body?.currency !== undefined ? normalizeCurrency(req.body.currency) : goalCurrency;
  const goalName = String(goalRow.name || '').trim().slice(0, 80);
  const cid = uuidv4();
  const now = new Date().toISOString();
  const fx = await fetchFxRates().catch(() => FX_FALLBACK);

  // Both the converted amount and the rate behind it are frozen here, at write
  // time. Converting live on every read let the exchange rate rewrite a
  // contribution that had already been made.
  const freezeConversion = (from) =>
    freezeContributionConversion(amount, from, goalCurrency, goalConverter(fx));

  // The goal's own account is where the money lands. Older goals may not have
  // one yet, so it is created on the spot with the progress they already showed.
  const existingContribs = await db.all(
    `SELECT amount, currency, converted_amount AS convertedAmount
     FROM goal_contributions WHERE goal_id = ? AND user_id = ?`,
    [goalId, userId]
  );
  const goalAccount = await backfillGoalAccount(
    db,
    userId,
    goalRow,
    sumGoalContributions(existingContribs, goalCurrency, fx, goalRow.baseline_amount)
  );

  const userNote = note.slice(0, 80);
  const goalPrefix = `Ціль: ${goalName}`.slice(0, 80);
  const baseNote = userNote ? `${goalPrefix}. ${userNote}` : goalPrefix;
  const txId = uuidv4();
  const txDate = `${date}T12:00:00.000Z`;

  if (accountKey) {
    const acct = await db.get(
      `SELECT account_key AS k, primary_currency AS pc
       FROM account_portfolio
       WHERE user_id = ? AND LOWER(account_key) = ?
       LIMIT 1`,
      [userId, accountKey]
    );
    if (!acct?.k) {
      res.status(400).json({ error: 'account not found', code: 'ACCOUNT_NOT_FOUND' });
      return;
    }
    const acctKey = String(acct.k).trim().toLowerCase();
    const acctDenom = normalizeDenomination(acct.pc);
    // A crypto-denominated account has no live conversion path here, so it
    // stays a hard block rather than a currency-mismatch auto-convert.
    if (isCryptoDenomination(acctDenom)) {
      res.status(400).json({
        error: 'crypto accounts cannot pay into a goal',
        code: 'ACCOUNT_CURRENCY_UNSUPPORTED',
      });
      return;
    }
    if (acctKey === goalAccount) {
      res.status(400).json({ error: 'a goal cannot fund itself', code: 'TRANSFER_SAME_ACCOUNT' });
      return;
    }
    const acctCur = normalizeCurrency(acctDenom);
    const acctConversion = freezeConversion(acctCur);
    // Рахунки переказу — у `fromAccountKey`/`toAccountKey`; маркер у примітці
    // йому ніколи не був потрібен.
    let txNote = stripAccountMarker(baseNote);
    if (txNote.length > 120) txNote = txNote.slice(0, 120);
    // Putting money aside is not spending it - the money moved from one of your
    // accounts into the goal's own account. A two-sided transfer says exactly
    // that: the source is debited, the goal is credited, and total capital does
    // not move. Recorded as an expense (as it once was) the money vanished from
    // net worth, ate the "other" budget and inflated expense stats.
    const goalTransfer = {
      id: txId,
      amount,
      currency: acctCur,
      type: 'transfer',
      fromAccountKey: acctKey,
      toAccountKey: goalAccount,
      transferToAmount: acctConversion.converted,
      transferToCurrency: goalCurrency,
      note: txNote,
    };

    try {
      await withTransaction(db, async (tx) => {
        await tx.run(
          `INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date, note, fromAccountKey, toAccountKey, transferToAmount, transferToCurrency)
           VALUES (?, ?, ?, ?, 'transfer', 'transfer', ?, ?, ?, ?, ?, ?)`,
          [
            txId,
            userId,
            amount,
            acctCur,
            txDate,
            txNote,
            acctKey,
            goalAccount,
            acctConversion.converted,
            goalCurrency,
          ]
        );
        await applyTransactionEffects(tx, userId, goalTransfer);
        await tx.run(
          `INSERT INTO goal_contributions (id, goal_id, user_id, amount, currency, converted_amount, fx_rate, source, date, note, created_at, transaction_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            cid,
            goalId,
            userId,
            amount,
            acctCur,
            acctConversion.converted,
            acctConversion.rate,
            source || null,
            date,
            note || null,
            now,
            txId,
          ]
        );
        await tx.run('UPDATE goals SET updated_at = ? WHERE id = ? AND user_id = ?', [now, goalId, userId]);
      });
    } catch (e) {
      console.error('[goals] contribution with account failed', e);
      res.status(500).json({ error: 'failed to save contribution', code: 'CONTRIBUTION_SAVE_FAILED' });
      return;
    }

    res.status(201).json({
      id: cid,
      goalId,
      amount,
      currency: acctCur,
      convertedAmount: acctConversion.converted,
      source: source || null,
      date,
      note,
      createdAt: now,
      transactionId: txId,
    });
    return;
  }

  // No source account: this is money entering the tracked world rather than
  // moving inside it - earnings for an income goal, or cash you were keeping
  // outside the app. Recorded as income into the goal's account, so it shows up
  // both in the goal and in total capital.
  const manualConversion = freezeConversion(enteredCurrency);
  let incomeNote = stripAccountMarker(baseNote);
  if (incomeNote.length > 120) incomeNote = incomeNote.slice(0, 120);
  const goalIncome = {
    // З id відкат знатиме, скільки саме лягло на рахунок цілі у її валюті
    // (див. `accountAmount`), навіть якщо внесок був в іншій.
    id: txId,
    accountKey: goalAccount,
    amount,
    currency: enteredCurrency,
    type: 'income',
    categoryId: 'other_income',
    fromAccountKey: goalAccount,
    note: incomeNote,
  };

  try {
    await withTransaction(db, async (tx) => {
      await tx.run(
        `INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date, note, fromAccountKey, accountKey)
         VALUES (?, ?, ?, ?, 'other_income', 'income', ?, ?, ?, ?)`,
        [txId, userId, amount, enteredCurrency, txDate, incomeNote, goalAccount, goalAccount]
      );
      await applyTransactionEffects(tx, userId, goalIncome);
      await tx.run(
        `INSERT INTO goal_contributions (id, goal_id, user_id, amount, currency, converted_amount, fx_rate, source, date, note, created_at, transaction_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          cid,
          goalId,
          userId,
          amount,
          enteredCurrency,
          manualConversion.converted,
          manualConversion.rate,
          source || null,
          date,
          note || null,
          now,
          txId,
        ]
      );
      await tx.run('UPDATE goals SET updated_at = ? WHERE id = ? AND user_id = ?', [now, goalId, userId]);
    });
  } catch (e) {
    console.error('[goals] contribution failed', e);
    res.status(500).json({ error: 'failed to save contribution', code: 'CONTRIBUTION_SAVE_FAILED' });
    return;
  }

  res.status(201).json({
    id: cid,
    goalId,
    amount,
    currency: enteredCurrency,
    convertedAmount: manualConversion.converted,
    source: source || null,
    date,
    note,
    createdAt: now,
    transactionId: txId,
  });
});

app.delete('/api/goals/:id/contributions/:contribId', async (req, res) => {
  const userId = String(req.authUserId ?? '').trim();
  const goalId = String(req.params.id ?? '').trim();
  const contribId = String(req.params.contribId ?? '').trim();
  if (!userId || !goalId || !contribId) {
    res.status(400).json({ error: 'invalid id' });
    return;
  }
  const row = await db.get(
    'SELECT id, transaction_id AS transactionId FROM goal_contributions WHERE id = ? AND goal_id = ? AND user_id = ?',
    [contribId, goalId, userId]
  );
  if (!row) {
    res.status(404).json({ error: 'Contribution not found' });
    return;
  }
  const linkedTxId = row.transactionId ? String(row.transactionId).trim() : '';
  if (linkedTxId) {
    const txRow = await db.get('SELECT * FROM transactions WHERE user_id = ? AND id = ? LIMIT 1', [userId, linkedTxId]);
    if (txRow) {
      await applyTransactionEffects(db, userId, txRow, -1);
      await db.run('DELETE FROM transactions WHERE user_id = ? AND id = ?', [userId, linkedTxId]);
    }
  }
  await db.run('DELETE FROM goal_contributions WHERE id = ? AND goal_id = ? AND user_id = ?', [contribId, goalId, userId]);
  const now = new Date().toISOString();
  await db.run('UPDATE goals SET updated_at = ? WHERE id = ? AND user_id = ?', [now, goalId, userId]);
  res.status(204).end();
});

app.put('/api/reminders/timezone', async (req, res) => {
  const userId = String(req.authUserId ?? '');
  if (!userId) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }
  const tz = normalizeTimeZone(req.body?.timezone);
  await db.run(
    `INSERT INTO users (telegram_id, chat_id, timezone)
     VALUES (?, 0, ?)
     ON CONFLICT(telegram_id) DO UPDATE SET
      timezone = excluded.timezone`,
    [Number(userId), tz]
  );
  await ensureUserAutomationDefaults(db, userId);
  res.json({ timezone: tz });
});

app.get('/api/fx-rates', async (_req, res) => {
  const payload = await fetchFxRates();
  res.json(payload);
});

app.get('/api/crypto-prices', async (_req, res) => {
  const payload = await fetchCryptoUsdPrices();
  res.json(payload);
});

app.get('/api/crypto-prices-history', async (_req, res) => {
  const payload = await fetchCryptoUsdHistory();
  res.json(payload);
});

const ACCOUNT_ICON_KEYS_ALLOWED = new Set([
  'CreditCard',
  'Landmark',
  'Wallet',
  'Banknote',
  'PiggyBank',
  'Coins',
  'CircleDollarSign',
  'HandCoins',
]);

const normalizeAccountBadge = (raw) => {
  const s = String(raw ?? '')
    .trim()
    .replace(/[^\p{L}\p{N}]/gu, '');
  const out = s.slice(0, 3);
  return out ? out.toUpperCase() : '';
};

const normalizeAccountIconKey = (raw) => {
  const k = raw == null ? '' : typeof raw === 'string' ? raw.trim() : '';
  if (!k || k === 'auto') return null;
  return ACCOUNT_ICON_KEYS_ALLOWED.has(k) ? k : null;
};

/** Одна проєкція рахунків на всіх, щоб `/api/accounts` і знімок не розʼїхалися. */
const ACCOUNTS_SELECT = `
  SELECT
    account_key AS accountKey,
    section,
    sort_index AS sortIndex,
    name,
    primary_amount AS primaryAmount,
    primary_currency AS primaryCurrency,
    sub_text AS subText,
    icon_tone AS iconTone,
    badge,
    icon_key AS iconKey,
    debt_direction AS debtDirection,
    debt_initial_amount AS debtInitialAmount,
    debt_created_at AS debtCreatedAt,
    closed_at AS closedAt,
    group_id AS groupId,
    updatedAt
  FROM account_portfolio
  WHERE user_id = ?
  ORDER BY sort_index ASC, account_key ASC`;

/** Той самий порядок, що й у `/api/transactions`: за днем, усередині дня — за додаванням. */
const TRANSACTIONS_ORDER = 'ORDER BY substr(date, 1, 10) DESC, rowid DESC';

const readAccounts = (dbConn, userId) => dbConn.all(ACCOUNTS_SELECT, [userId]);

app.get('/api/accounts', async (req, res) => {
  res.json(await readAccounts(db, req.authUserId));
});

/** Свої групи рахунків: див. `account-groups.js`. */
app.get('/api/account-groups', async (req, res) => {
  res.json(await listAccountGroups(db, req.authUserId));
});

const handleAccountGroupWrite = (status, write) => async (req, res) => {
  try {
    const result = await withTransaction(db, (tx) => write(tx, req.authUserId, req));
    res.status(status).json(result);
  } catch (error) {
    if (sendIfRefused(res, error)) return;
    throw error;
  }
};

const readGroupInput = (req) => ({ name: req.body?.name, color: req.body?.color });

app.post('/api/account-groups', handleAccountGroupWrite(201, (tx, userId, req) =>
  createAccountGroup(tx, userId, readGroupInput(req))));
app.put('/api/account-groups/:id', handleAccountGroupWrite(200, (tx, userId, req) =>
  updateAccountGroup(tx, userId, req.params.id, readGroupInput(req))));
app.delete('/api/account-groups/:id', handleAccountGroupWrite(200, (tx, userId, req) =>
  deleteAccountGroup(tx, userId, req.params.id)));

/**
 * Порядок, який людина виставила стрілками: список ключів одного розділу
 * гаманця в новому порядку. Порядок — лише показ, баланси він не чіпає.
 */
app.post('/api/account-groups/reorder', handleAccountGroupWrite(200, async (tx, userId, req) => {
  await reorderAccountGroups(tx, userId, req.body?.ids);
  return { ok: true };
}));
app.get('/api/account-sections/order', async (req, res) => {
  res.json(await readSectionOrder(db, req.authUserId));
});
app.post('/api/account-sections/reorder', handleAccountGroupWrite(200, async (tx, userId, req) => {
  await saveSectionOrder(tx, userId, req.body?.ids);
  return { ok: true };
}));
app.post('/api/accounts/reorder', handleAccountGroupWrite(200, async (tx, userId, req) => {
  await reorderRows(tx, {
    table: 'account_portfolio',
    idColumn: 'account_key',
    sortColumn: 'sort_index',
    userId,
    ids: parseOrderList(req.body?.keys),
  });
  return { ok: true };
}));

/**
 * Спільний знімок: транзакції й рахунки одним запитом, з ETag.
 *
 * Раніше застосунок опитував два маршрути кожні пʼять секунд і щоразу
 * отримував усе заново — при 300 відкритих екранах близько 12 МБ/с відповідей,
 * у яких майже ніколи нічого не змінюється.
 *
 * Тепер «чи змінилося» — це одне читання `user_data_version` за первинним
 * ключем. Лічильники ведуть тригери, тож пропустити зміну неможливо. Коли не
 * змінилося, відповідь — порожній 304.
 */
app.get('/api/sync', async (req, res) => {
  const userId = req.authUserId;
  const version = await readUserDataVersion(db, userId);
  const etag = syncEtag(version);

  res.set('ETag', etag);
  // Приватні гроші: проміжним кешам зберігати їх не можна. Ревалідацію ми й
  // так робимо самі, надсилаючи `If-None-Match` явно.
  res.set('Cache-Control', 'no-store');

  if (matchesEtag(req.get('If-None-Match'), etag)) {
    res.status(304).end();
    return;
  }

  const [transactions, accounts, accountGroups, accountSectionOrder] = await Promise.all([
    db.all(
      `SELECT * FROM transactions WHERE user_id = ? ${TRANSACTIONS_ORDER} LIMIT ?`,
      [userId, SYNC_TRANSACTION_LIMIT + 1],
    ),
    readAccounts(db, userId),
    listAccountGroups(db, userId),
    readSectionOrder(db, userId),
  ]);

  // Просимо на один більше, ніж віддамо: так дізнаємось, чи є старіші, не
  // рахуючи COUNT(*) по всій історії.
  const hasMore = transactions.length > SYNC_TRANSACTION_LIMIT;

  res.json({
    serverTime: new Date().toISOString(),
    version,
    transactions: hasMore ? transactions.slice(0, SYNC_TRANSACTION_LIMIT) : transactions,
    hasMoreTransactions: hasMore,
    accounts,
    accountGroups,
    accountSectionOrder,
  });
});

/**
 * Рух боргу: повернення (`repayment`) або добір (`increase`) — переказ між
 * боргом і банківським чи готівковим рахунком, разом із подією в
 * `debt_events`. Викликається вже під `withTransaction`: перевірка й запис —
 * один крок. Відмову кидає як `TransactionRefused`.
 *
 * Це єдина дорога, якою картка боргу, форма операції, бот і створення боргу
 * записують рух грошей боргу, тож правило в них одне.
 */
const recordDebtMovement = async (
  dbConn,
  userId,
  { debtAccountKey, paymentAccountKey, kind, amount, paymentAmount, date, note },
  convert,
) => {
  const debtKey = String(debtAccountKey ?? '').trim().toLowerCase();
  const paymentKey = String(paymentAccountKey ?? '').trim().toLowerCase();
  const debtAccount = debtKey
    ? await dbConn.get(
        `SELECT account_key AS accountKey, section, primary_amount AS primaryAmount,
                primary_currency AS primaryCurrency, debt_direction AS debtDirection, name
         FROM account_portfolio
         WHERE user_id = ? AND account_key = ? AND section = 'debt' AND closed_at IS NULL
         LIMIT 1`,
        [userId, debtKey]
      )
    : null;
  const paymentAccount = paymentKey
    ? await dbConn.get(
        `SELECT account_key AS accountKey, section, primary_currency AS primaryCurrency
         FROM account_portfolio
         WHERE user_id = ? AND account_key = ? AND closed_at IS NULL
         LIMIT 1`,
        [userId, paymentKey]
      )
    : null;
  const validated = validateDebtMovement({ debtAccount, paymentAccount, kind, amount, paymentAmount, convert });
  if (!validated.ok) {
    const { ok: _ok, status, ...payload } = validated;
    throw new TransactionRefused({ status, ...payload });
  }

  const now = new Date().toISOString();
  const eventId = uuidv4();
  const transaction = {
    id: uuidv4(),
    user_id: userId,
    date: date ?? now,
    note: note || null,
    debtEventId: eventId,
    ...buildDebtMovementTransfer(validated),
  };
  await assertTransactionPreconditions(dbConn, userId, [{ tx: transaction, multiplier: 1 }], convert);

  await dbConn.run(
    `INSERT INTO debt_events
      (id, user_id, debt_account_key, event_type, amount, currency,
       payment_account_key, transaction_id, date, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      eventId,
      userId,
      validated.debtAccountKey,
      validated.kind,
      validated.amount,
      validated.currency,
      validated.paymentAccountKey,
      transaction.id,
      transaction.date,
      transaction.note,
      now,
    ]
  );
  await dbConn.run(
    `INSERT INTO transactions
      (id, user_id, type, amount, currency, transferToAmount, transferToCurrency,
       categoryId, date, note, fromAccountKey, toAccountKey, debtEventId)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      transaction.id,
      userId,
      transaction.type,
      transaction.amount,
      transaction.currency,
      transaction.transferToAmount,
      transaction.transferToCurrency,
      transaction.categoryId,
      transaction.date,
      transaction.note,
      transaction.fromAccountKey,
      transaction.toAccountKey,
      transaction.debtEventId,
    ]
  );
  await applyTransactionEffects(dbConn, userId, transaction, 1, convert);
  const updated = await dbConn.get(
    'SELECT primary_amount AS primaryAmount FROM account_portfolio WHERE user_id = ? AND account_key = ?',
    [userId, validated.debtAccountKey]
  );
  return { newAmount: Number(updated?.primaryAmount) || 0, transaction };
};

app.post('/api/accounts', async (req, res) => {
  const userId = req.authUserId;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
  const primaryAmount = Number(req.body?.primaryAmount);
  // The unit the balance is counted in: a fiat currency or a crypto asset.
  const primaryCurrency = normalizeDenomination(req.body?.primaryCurrency);
  const subText = typeof req.body?.subText === 'string' ? req.body.subText.trim() : '';
  const iconTone = typeof req.body?.iconTone === 'string' ? req.body.iconTone.trim() : '';
  const badge = normalizeAccountBadge(typeof req.body?.badge === 'string' ? req.body.badge : '');
  const iconKey = normalizeAccountIconKey(req.body?.iconKey);
  const section = typeof req.body?.section === 'string' ? req.body.section.trim() : '';
  const debtDirectionRaw = typeof req.body?.debtDirection === 'string' ? req.body.debtDirection.trim() : '';
  const debtDirection = section === 'debt' ? (debtDirectionRaw === 'owed_by_me' ? 'owed_by_me' : 'owed_to_me') : null;
  const sortIndex = req.body?.sortIndex === undefined ? undefined : Number(req.body.sortIndex);
  // Рахунок, з якого пішли (чи на який прийшли) гроші боргу. Без нього борг
  // заводиться, як і раніше, просто числом — без руху на картці.
  const fundingAccountKey =
    section === 'debt' && typeof req.body?.fundingAccountKey === 'string'
      ? req.body.fundingAccountKey.trim().toLowerCase()
      : '';

  if (!name) {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  if (!Number.isFinite(primaryAmount)) {
    res.status(400).json({ error: 'primaryAmount must be a number' });
    return;
  }
  // `goal` тут навмисно немає: рахунок цілі створює й видаляє сама ціль, руками
  // його не завести — інакше в гаманці з'явився б рахунок без цілі за ним.
  if (!USER_CREATABLE_SECTIONS.includes(section)) {
    res.status(400).json({ error: `section must be one of ${USER_CREATABLE_SECTIONS.join(', ')}` });
    return;
  }
  // Борг — це скільки винні, без знака: напрямок задає `debtDirection`.
  // Відʼємного боргу перевірка «не нижче нуля» не пропустила б потім жодною
  // операцією.
  if (section === 'debt' && primaryAmount < 0) {
    res.status(400).json({ error: 'a debt cannot be negative', code: 'DEBT_AMOUNT_NEGATIVE' });
    return;
  }
  if (!Number.isFinite(sortIndex)) {
    res.status(400).json({ error: 'sortIndex must be a number' });
    return;
  }
  if (!['bank', 'cash', 'crypto', 'stocks', 'debt', 'neutral'].includes(iconTone)) {
    res.status(400).json({ error: 'iconTone must be bank, cash, crypto, stocks, debt, or neutral' });
    return;
  }

  const funded = Boolean(fundingAccountKey) && primaryAmount > 0;
  // Курс — до транзакції: усередині неї мережі бути не має.
  const convert = funded ? await buildAccountUnitConverter() : null;

  // Рахунок, подія боргу й переказ з картки — один крок. Доки рахунок писався
  // повз чергу транзакцій, чужий відкат міг забрати його з собою.
  let row;
  try {
    row = await withTransaction(db, async (tx) => {
      // Ключ із випадковим хвостом: звільнений видаленим рахунком ключ не
      // дістається новому разом з усіма посиланнями на старий (див. account-key.js).
      let accountKey = createAccountKey(userId, name);
      while (await tx.get('SELECT 1 FROM account_portfolio WHERE account_key = ? LIMIT 1', [accountKey])) {
        accountKey = createAccountKey(userId, name);
      }

      const groupId = await resolveGroupIdForAccount(tx, userId, { groupId: req.body?.groupId ?? null, section });

      // Борг із рахунком грошей стартує з нуля, а суму приносить сам переказ:
      // картка й борг рухаються разом, і в історії видно, звідки гроші.
      const openingAmount = funded ? 0 : primaryAmount;
      const now = new Date().toISOString();
      await tx.run(
        `INSERT INTO account_portfolio
         (account_key, user_id, section, sort_index, name, primary_amount, primary_currency, sub_text, icon_tone, badge, debt_phrase, icon_key, debt_direction, debt_initial_amount, debt_created_at, group_id, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          accountKey,
          userId,
          section,
          sortIndex,
          name,
          openingAmount,
          primaryCurrency,
          subText ? subText : null,
          iconTone,
          badge ? badge : null,
          section === 'debt' ? legacyDebtPhraseForDirection(debtDirection) : null,
          iconKey,
          debtDirection,
          section === 'debt' ? primaryAmount : null,
          section === 'debt' ? now : null,
          groupId,
          now,
        ]
      );
      if (section === 'debt') {
        await tx.run(
          `INSERT INTO debt_events
            (id, user_id, debt_account_key, event_type, amount, currency, date, note, created_at)
           VALUES (?, ?, ?, 'created', ?, ?, ?, ?, ?)`,
          [uuidv4(), userId, accountKey, openingAmount, primaryCurrency, now, 'Opening balance', now]
        );
      }
      if (funded) {
        await recordDebtMovement(
          tx,
          userId,
          {
            debtAccountKey: accountKey,
            paymentAccountKey: fundingAccountKey,
            kind: 'increase',
            amount: primaryAmount,
            paymentAmount: req.body?.fundingAmount,
          },
          convert,
        );
      }

      return tx.get(
        `SELECT
           account_key AS accountKey,
           section,
           sort_index AS sortIndex,
           name,
           primary_amount AS primaryAmount,
           primary_currency AS primaryCurrency,
           sub_text AS subText,
           icon_tone AS iconTone,
           badge,
           icon_key AS iconKey,
           debt_direction AS debtDirection,
           debt_initial_amount AS debtInitialAmount,
           debt_created_at AS debtCreatedAt,
           group_id AS groupId,
           updatedAt
         FROM account_portfolio
         WHERE user_id = ? AND account_key = ?
         LIMIT 1`,
        [userId, accountKey]
      );
    });
  } catch (error) {
    if (sendIfRefused(res, error)) return;
    throw error;
  }

  res.status(201).json(row);
});

app.put('/api/accounts/:key', async (req, res) => {
  const userId = req.authUserId;
  const accountKey = String(req.params.key ?? '').trim();
  if (!accountKey) {
    res.status(400).json({ error: 'invalid key' });
    return;
  }

  const name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
  // Баланс необовʼязковий: форма надсилає його лише тоді, коли його змінили,
  // разом із числом, від якого редагували (див. account-edit.js).
  const primaryAmount = req.body?.primaryAmount === undefined ? undefined : Number(req.body.primaryAmount);
  const expectedRaw = req.body?.expectedPrimaryAmount;
  const expectedPrimaryAmount = expectedRaw === undefined || expectedRaw === null ? undefined : Number(expectedRaw);
  // The unit the balance is counted in: a fiat currency or a crypto asset.
  const primaryCurrency = normalizeDenomination(req.body?.primaryCurrency);
  const subText = typeof req.body?.subText === 'string' ? req.body.subText.trim() : '';
  const iconTone = typeof req.body?.iconTone === 'string' ? req.body.iconTone.trim() : '';
  const badge = normalizeAccountBadge(typeof req.body?.badge === 'string' ? req.body.badge : '');
  const iconKey = normalizeAccountIconKey(req.body?.iconKey);
  const section = typeof req.body?.section === 'string' ? req.body.section.trim() : '';
  const debtDirectionRaw = typeof req.body?.debtDirection === 'string' ? req.body.debtDirection.trim() : '';
  const debtDirection = section === 'debt' ? (debtDirectionRaw === 'owed_by_me' ? 'owed_by_me' : 'owed_to_me') : null;
  const sortIndex = req.body?.sortIndex === undefined ? undefined : Number(req.body.sortIndex);

  if (!name) {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  if (primaryAmount !== undefined && !Number.isFinite(primaryAmount)) {
    res.status(400).json({ error: 'primaryAmount must be a number' });
    return;
  }
  if (expectedPrimaryAmount !== undefined && !Number.isFinite(expectedPrimaryAmount)) {
    res.status(400).json({ error: 'expectedPrimaryAmount must be a number' });
    return;
  }
  // `goal` тут навмисно немає: рахунок цілі створює й видаляє сама ціль, руками
  // його не завести — інакше в гаманці з'явився б рахунок без цілі за ним.
  if (!USER_CREATABLE_SECTIONS.includes(section)) {
    res.status(400).json({ error: `section must be one of ${USER_CREATABLE_SECTIONS.join(', ')}` });
    return;
  }
  if (!Number.isFinite(sortIndex)) {
    res.status(400).json({ error: 'sortIndex must be a number' });
    return;
  }
  if (!['bank', 'cash', 'crypto', 'stocks', 'debt', 'neutral'].includes(iconTone)) {
    res.status(400).json({ error: 'iconTone must be bank, cash, crypto, stocks, debt, or neutral' });
    return;
  }

  const accountRowQuery = `
    SELECT
      account_key AS accountKey,
      section,
      sort_index AS sortIndex,
      name,
      primary_amount AS primaryAmount,
      primary_currency AS primaryCurrency,
      sub_text AS subText,
      icon_tone AS iconTone,
      badge,
      icon_key AS iconKey,
      debt_direction AS debtDirection,
      debt_initial_amount AS debtInitialAmount,
      debt_created_at AS debtCreatedAt,
      group_id AS groupId,
      updatedAt
    FROM account_portfolio
    WHERE user_id = ? AND account_key = ?
    LIMIT 1`;

  // Читання балансу, порівняння з тим, від якого редагували, і запис — під
  // одним локом. Інакше операція, що лягла між ними, знову губилася б.
  let row;
  try {
    row = await withTransaction(db, async (tx) => {
      const now = new Date().toISOString();
      const existing = await tx.get(
        `SELECT account_key AS accountKey, section, primary_amount AS primaryAmount, primary_currency AS primaryCurrency,
                debt_direction AS debtDirection, group_id AS groupId
         FROM account_portfolio
         WHERE user_id = ? AND account_key = ?
         LIMIT 1`,
        [userId, accountKey]
      );
      if (!existing) {
        throw new TransactionRefused({ status: 404, error: 'Account not found', code: 'ACCOUNT_NOT_FOUND' });
      }
      // Назву, валюту й баланс рахунку цілі веде сама ціль. Правка руками
      // розсинхронізувала б його з ціллю, чий прогрес — це саме цей баланс.
      if (existing.section === GOAL_SECTION) {
        throw new TransactionRefused({
          status: 409,
          error: 'a goal account is edited through its goal',
          code: 'GOAL_ACCOUNT_READONLY',
        });
      }

      const plan = planAccountBalanceEdit({
        stored: existing.primaryAmount,
        requested: primaryAmount,
        expected: expectedPrimaryAmount,
        unitChanged: normalizeDenomination(existing.primaryCurrency) !== primaryCurrency,
      });
      if (!plan.ok) {
        throw new TransactionRefused({
          status: 409,
          error: 'the balance changed while the account was being edited',
          code: plan.code,
          currentAmount: plan.currentAmount,
        });
      }
      if (section === 'debt' && plan.nextAmount < 0) {
        throw new TransactionRefused({ status: 400, error: 'a debt cannot be negative', code: 'DEBT_AMOUNT_NEGATIVE' });
      }
      // Операції цього рахунку вже зрушили баланс за знаком «актив» чи
      // «зобовʼязання». Перемкнути знак — і відкат кожної з них піде в інший бік:
      // повернення 300 по боргу «мені винні» після перемикання на «я винен» і
      // видалення зсувало борг з 700 на 400 замість 1000.
      if (
        isLiabilityAccount(existing) !== isLiabilityAccount({ section, debtDirection }) &&
        (await tx.get(
          `SELECT 1 FROM transactions
           WHERE user_id = ?
             AND (lower(accountKey) = ? OR lower(fromAccountKey) = ? OR lower(toAccountKey) = ?)
           LIMIT 1`,
          [userId, accountKey.toLowerCase(), accountKey.toLowerCase(), accountKey.toLowerCase()]
        ))
      ) {
        throw new TransactionRefused({
          status: 409,
          error: 'the debt direction cannot change once operations reference this account',
          code: 'DEBT_DIRECTION_LOCKED',
        });
      }

      await tx.run(
        `UPDATE account_portfolio
         SET section = ?,
             sort_index = ?,
             name = ?,
             primary_amount = ?,
             primary_currency = ?,
             sub_text = ?,
             icon_tone = ?,
             badge = ?,
             debt_phrase = ?,
             icon_key = ?,
             debt_direction = ?,
             group_id = ?,
             updatedAt = ?
         WHERE user_id = ? AND account_key = ?`,
        [
          section,
          sortIndex,
          name,
          plan.nextAmount,
          primaryCurrency,
          subText ? subText : null,
          iconTone,
          badge ? badge : null,
          section === 'debt' ? legacyDebtPhraseForDirection(debtDirection) : null,
          iconKey,
          debtDirection,
          await resolveGroupIdForAccount(tx, userId, {
            groupId: req.body?.groupId,
            section,
            currentGroupId: existing.groupId,
          }),
          now,
          userId,
          accountKey,
        ]
      );

      // A direct amount edit on a debt row is a manual correction, not a real cash-flow event.
      if (section === 'debt' && existing.section !== 'debt') {
        await tx.run(
          `UPDATE account_portfolio SET debt_initial_amount = ?, debt_created_at = ?
           WHERE user_id = ? AND account_key = ?`,
          [plan.nextAmount, now, userId, accountKey]
        );
        await tx.run(
          `INSERT INTO debt_events
            (id, user_id, debt_account_key, event_type, amount, currency, date, note, created_at)
           VALUES (?, ?, ?, 'created', ?, ?, ?, ?, ?)`,
          [uuidv4(), userId, accountKey, plan.nextAmount, primaryCurrency, now, 'Opening balance', now]
        );
      } else if (section === 'debt' && plan.recordDelta) {
        await tx.run(
          `INSERT INTO debt_events
            (id, user_id, debt_account_key, event_type, amount, currency, date, note, created_at)
           VALUES (?, ?, ?, 'adjustment', ?, ?, ?, ?, ?)`,
          [uuidv4(), userId, accountKey, plan.delta, primaryCurrency, now, 'Manual balance correction', now]
        );
      } else if (section !== 'debt' && plan.recordDelta) {
        await tx.run(
          `INSERT INTO transactions (id, user_id, amount, currency, categoryId, type, date, note, telegram_user_id, accountKey)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            uuidv4(),
            userId,
            Math.abs(plan.delta),
            primaryCurrency,
            resolveBalanceCorrectionCategoryId(),
            plan.delta > 0 ? 'income' : 'expense',
            now,
            'Корекція балансу',
            null,
            normalizeTxAccountKey(accountKey),
          ]
        );
      }

      return tx.get(accountRowQuery, [userId, accountKey]);
    });
  } catch (error) {
    if (sendIfRefused(res, error)) return;
    throw error;
  }

  res.json(row);
});

/**
 * Рух боргу з його картки, форми операції чи будь-якого іншого клієнта.
 *
 * Тіло: `kind` (`repayment` — за замовчуванням, як у старого маршруту;
 * `increase` — позичив ще / взяв ще), `amount` у валюті боргу,
 * `paymentAccountKey` — банк чи готівка, `paymentAmount` — скільки пройшло
 * через рахунок, коли його валюта інша (без нього — за курсом дня), `date`
 * (`YYYY-MM-DD`, без нього — зараз) і `note`.
 *
 * Старий шлях `/payment` лишається: застосунок, відкритий на телефоні до
 * оновлення, ходить саме туди.
 */
const handleDebtMovement = async (req, res) => {
  const userId = req.authUserId;
  const accountKey = String(req.params.key ?? '').trim().toLowerCase();
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  const kind = req.body?.kind === undefined ? 'repayment' : String(req.body.kind);
  const parsedDate = req.body?.date === undefined || req.body?.date === null || req.body?.date === ''
    ? null
    : parseIsoDate(req.body.date);

  if (!accountKey) { res.status(400).json({ error: 'invalid key', code: 'INVALID_DEBT_KEY' }); return; }
  if (note.length > 80) { res.status(400).json({ error: 'note must be <= 80 chars', code: 'INVALID_NOTE' }); return; }
  if (!DEBT_MOVEMENT_KINDS.includes(kind)) {
    res.status(400).json({ error: 'kind must be repayment or increase', code: 'INVALID_DEBT_MOVEMENT' });
    return;
  }
  if (req.body?.date !== undefined && req.body?.date !== null && req.body?.date !== '' && !parsedDate) {
    res.status(400).json({ error: 'date must be YYYY-MM-DD', code: 'INVALID_DATE' });
    return;
  }

  // Курс — до транзакції: усередині неї мережі бути не має.
  const convert = await buildAccountUnitConverter();

  let outcome;
  try {
    outcome = await withTransaction(db, (tx) =>
      recordDebtMovement(
        tx,
        userId,
        {
          debtAccountKey: accountKey,
          paymentAccountKey: req.body?.paymentAccountKey,
          kind,
          amount: req.body?.amount,
          paymentAmount: req.body?.paymentAmount,
          date: parsedDate ? parsedDate.toISOString() : undefined,
          note,
        },
        convert,
      ),
    );
  } catch (error) {
    if (sendIfRefused(res, error)) return;
    throw error;
  }

  res.json(outcome);
};

app.post('/api/accounts/:key/debt-movement', handleDebtMovement);
app.post('/api/accounts/:key/payment', handleDebtMovement);

/**
 * Історія боргу для його картки: усе, що рухало баланс, і підсумки
 * (див. `buildDebtHistory`). Читається з бази цілком, а не з того, що
 * клієнт уже має: синхронізація віддає лише останні операції, і в старого
 * боргу історія обривалася б.
 */
app.get('/api/accounts/:key/debt-history', async (req, res) => {
  const userId = req.authUserId;
  const accountKey = String(req.params.key ?? '').trim().toLowerCase();
  const account = accountKey
    ? await db.get(
        `SELECT account_key AS accountKey, section, primary_amount AS primaryAmount,
                primary_currency AS primaryCurrency, debt_direction AS debtDirection
         FROM account_portfolio
         WHERE user_id = ? AND account_key = ? AND section = 'debt'
         LIMIT 1`,
        [userId, accountKey]
      )
    : null;
  if (!account) {
    res.status(404).json({ error: 'debt account not found', code: 'DEBT_NOT_FOUND' });
    return;
  }

  const [events, transactions, convert] = await Promise.all([
    db.all(
      `SELECT id, event_type AS eventType, amount, date
       FROM debt_events
       WHERE user_id = ? AND debt_account_key = ?`,
      [userId, account.accountKey]
    ),
    db.all(
      `SELECT * FROM transactions
       WHERE user_id = ?
         AND (lower(accountKey) = ? OR lower(fromAccountKey) = ? OR lower(toAccountKey) = ?)
       ${TRANSACTIONS_ORDER}`,
      [userId, accountKey, accountKey, accountKey]
    ),
    buildAccountUnitConverter(),
  ]);

  res.json({
    accountKey: account.accountKey,
    ...buildDebtHistory({ account, events, transactions, convert }),
  });
});

/**
 * Скільки записаних операцій посилається на рахунок — хоч якою дорогою їх
 * записали: витратою з колонки `accountKey`, боком переказу, рухом боргу.
 */
const countAccountOperations = async (dbConn, userId, accountKey) => {
  const key = String(accountKey ?? '').trim().toLowerCase();
  if (!key) return 0;
  const row = await dbConn.get(
    `SELECT COUNT(*) AS n FROM transactions
     WHERE user_id = ?
       AND (lower(accountKey) = ? OR lower(fromAccountKey) = ? OR lower(toAccountKey) = ?)`,
    [userId, key, key, key]
  );
  return Number(row?.n) || 0;
};

/**
 * Відвʼязує все, що вказувало на рахунок наперед, а не в історії.
 *
 * Привʼязана картка банку інакше й далі писала б у нього операції, а підписка
 * й шаблон підставляли б рахунок, якого для нових записів уже немає. Повертає
 * знайдені привʼязки, щоб вебхук банку звільнити вже після `COMMIT`.
 */
const releaseAccountLinks = async (tx, userId, accountKey) => {
  const links = await tx.all(
    `SELECT provider, token FROM bank_links WHERE user_id = ? AND account_key = ?`,
    [userId, accountKey]
  );
  await tx.run('DELETE FROM bank_links WHERE user_id = ? AND account_key = ?', [userId, accountKey]);
  await tx.run('UPDATE subscriptions SET account_key = NULL WHERE user_id = ? AND account_key = ?', [userId, accountKey]);
  await tx.run('UPDATE expense_templates SET account_key = NULL WHERE user_id = ? AND account_key = ?', [userId, accountKey]);
  return links ?? [];
};

/**
 * Видалення рахунку — лише для того, по якому ще нічого не записано.
 *
 * Рахунок із операціями видалити не можна: його рядок зник би, а операції
 * лишилися б в історії з ключем, за яким нічого немає. Для такого є закриття:
 * рахунок іде з гаманця й з капіталу, але разом зі своєю історією
 * (див. `planAccountRemoval`).
 */
app.delete('/api/accounts/:key', async (req, res) => {
  const userId = req.authUserId;
  const accountKey = String(req.params.key ?? '').trim();
  if (!accountKey) {
    res.status(400).json({ error: 'invalid key' });
    return;
  }

  const existing = await db.get('SELECT account_key, section FROM account_portfolio WHERE user_id = ? AND account_key = ? LIMIT 1', [userId, accountKey]);
  if (!existing) {
    res.status(404).json({ error: 'Account not found' });
    return;
  }

  let releasedBankLinks;
  try {
    releasedBankLinks = await withTransaction(db, async (tx) => {
      // Підрахунок під тим самим локом, що й видалення: операція, записана
      // між перевіркою й записом, інакше лишилася б сиротою попри перевірку.
      const plan = planAccountRemoval({
        section: existing.section,
        operationCount: await countAccountOperations(tx, userId, accountKey),
      });
      if (!plan.ok) {
        const { ok: _ok, ...payload } = plan;
        throw new TransactionRefused(payload);
      }
      await tx.run(
        `UPDATE transactions SET debtEventId = NULL
         WHERE user_id = ? AND debtEventId IN (
           SELECT id FROM debt_events WHERE user_id = ? AND debt_account_key = ?
         )`,
        [userId, userId, accountKey]
      );
      await tx.run('DELETE FROM debt_events WHERE user_id = ? AND debt_account_key = ?', [userId, accountKey]);
      const links = await releaseAccountLinks(tx, userId, accountKey);
      await tx.run('DELETE FROM account_portfolio WHERE user_id = ? AND account_key = ?', [userId, accountKey]);
      return links;
    });
  } catch (error) {
    if (sendIfRefused(res, error)) return;
    throw error;
  }
  const monobankToken = releasedBankLinks.find((link) => link.provider === 'monobank' && link.token)?.token;
  await releaseMonobankWebhookIfUnused(userId, monobankToken);
  res.status(204).end();
});

/**
 * Закриття рахунку й повернення його назад.
 *
 * Закритий рахунок лишається в базі з усіма своїми операціями, але зникає з
 * гаманця, з капіталу й з усіх списків, де рахунок вибирають, і нових операцій
 * більше не приймає. Це й є відповідь на «цією карткою я вже не користуюсь»,
 * яка не ламає історії — на відміну від видалення.
 */
const handleAccountClosing = (closed) => async (req, res) => {
  const userId = req.authUserId;
  const accountKey = String(req.params.key ?? '').trim();
  if (!accountKey) {
    res.status(400).json({ error: 'invalid key' });
    return;
  }

  let result;
  try {
    result = await withTransaction(db, async (tx) => {
      const existing = await tx.get(
        `SELECT account_key AS accountKey, section, closed_at AS closedAt
         FROM account_portfolio WHERE user_id = ? AND account_key = ? LIMIT 1`,
        [userId, accountKey]
      );
      if (!existing) {
        throw new TransactionRefused({ status: 404, error: 'Account not found', code: 'ACCOUNT_NOT_FOUND' });
      }
      const plan = planAccountClosing({ section: existing.section, closedAt: existing.closedAt, closed });
      if (!plan.ok) {
        const { ok: _ok, ...payload } = plan;
        throw new TransactionRefused(payload);
      }
      // Повторне натискання нічого не міняє — і нічого не відвʼязує вдруге.
      if (plan.changed) {
        const now = new Date().toISOString();
        await tx.run(
          'UPDATE account_portfolio SET closed_at = ?, updatedAt = ? WHERE user_id = ? AND account_key = ?',
          [closed ? now : null, now, userId, accountKey]
        );
      }
      // Привʼязки відпускає саме закриття. Відкриття їх не повертає: картку
      // банку й підписку людина привʼяже свідомо, а не отримає назад мовчки.
      const links = closed && plan.changed ? await releaseAccountLinks(tx, userId, accountKey) : [];
      const row = await tx.get(
        `SELECT
           account_key AS accountKey,
           section,
           sort_index AS sortIndex,
           name,
           primary_amount AS primaryAmount,
           primary_currency AS primaryCurrency,
           sub_text AS subText,
           icon_tone AS iconTone,
           badge,
           icon_key AS iconKey,
           debt_direction AS debtDirection,
           debt_initial_amount AS debtInitialAmount,
           debt_created_at AS debtCreatedAt,
           closed_at AS closedAt,
           updatedAt
         FROM account_portfolio
         WHERE user_id = ? AND account_key = ?
         LIMIT 1`,
        [userId, accountKey]
      );
      return { row, links };
    });
  } catch (error) {
    if (sendIfRefused(res, error)) return;
    throw error;
  }
  const monobankToken = result.links.find((link) => link.provider === 'monobank' && link.token)?.token;
  await releaseMonobankWebhookIfUnused(userId, monobankToken);
  res.json(result.row);
};

app.post('/api/accounts/:key/close', handleAccountClosing(true));
app.post('/api/accounts/:key/reopen', handleAccountClosing(false));

/**
 * Читання не запускає списань.
 *
 * Раніше тут стояв `runSubscriptionAutopayForUser()`, і застосунок опитує цей
 * маршрут кожні 5 секунд із кожного відкритого екрана — тобто запис-шлях із
 * ексклюзивним локом висів на найгарячішому читанні застосунку. Списання
 * лишилося там, де йому й місце: у годинному такті.
 */
app.get('/api/transactions', async (req, res) => {
  const userId = req.authUserId;

  // Без параметрів маршрут поводиться як раніше й віддає всю історію: на нього
  // спирається наявний клієнт, і зламати його разом із появою `/api/sync` було
  // б зайвим ризиком. Сторінку просить той, хто передав `limit` або `offset`.
  const wantsPage = req.query.limit !== undefined || req.query.offset !== undefined;
  if (!wantsPage) {
    res.json(await db.all(`SELECT * FROM transactions WHERE user_id = ? ${TRANSACTIONS_ORDER}`, [userId]));
    return;
  }

  const { limit, offset } = parseHistoryPage(req.query);
  const rows = await db.all(
    `SELECT * FROM transactions WHERE user_id = ? ${TRANSACTIONS_ORDER} LIMIT ? OFFSET ?`,
    [userId, limit + 1, offset],
  );
  const hasMore = rows.length > limit;
  res.json({
    transactions: hasMore ? rows.slice(0, limit) : rows,
    hasMore,
    offset,
    limit,
  });
});

app.post('/api/transactions', async (req, res) => {
  const userId = req.authUserId;
  const amount = parseAmount(req.body?.amount);
  const currencyGiven = req.body?.currency !== undefined && String(req.body.currency ?? '').trim() !== '';
  if (currencyGiven && !isKnownDenomination(req.body.currency)) {
    res.status(400).json({ error: `currency must be one of ${DENOMINATIONS.join(', ')}`, code: 'INVALID_CURRENCY' });
    return;
  }
  // Denomination, so an amount can be counted in the asset its account holds.
  let currency = normalizeDenomination(req.body?.currency);
  const categoryId = typeof req.body?.categoryId === 'string' ? req.body.categoryId.trim() : '';
  const type =
    req.body?.type === 'income' || req.body?.type === 'expense' || req.body?.type === 'transfer'
      ? req.body.type
      : '';
  const rawNote = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  const note = stripAccountMarker(rawNote);
  const explicitAccountKey = normalizeTxAccountKey(req.body?.accountKey);
  // Рахунок доходу чи витрати — у власному полі. Маркер у примітці ще
  // приходить від старого клієнта, відкритого на телефоні до оновлення.
  const accountKey = type === 'transfer' ? null : explicitAccountKey ?? getAccountSlugFromNote(rawNote);
  const parsedTxDate = req.body?.date === undefined ? new Date() : parseIsoDate(req.body.date);
  if (!Number.isFinite(amount) || amount <= 0) {
    res.status(400).json({ error: 'amount must be > 0', code: 'INVALID_AMOUNT' });
    return;
  }
  if (!type) {
    res.status(400).json({ error: 'type must be income, expense, or transfer', code: 'INVALID_TYPE' });
    return;
  }
  if (type !== 'transfer' && !categoryId) {
    res.status(400).json({ error: 'categoryId is required', code: 'INVALID_CATEGORY' });
    return;
  }
  if (note.length > 120) {
    res.status(400).json({ error: 'note must be <= 120 chars', code: 'INVALID_NOTE' });
    return;
  }
  if (!parsedTxDate) {
    res.status(400).json({ error: 'date must be YYYY-MM-DD', code: 'INVALID_DATE' });
    return;
  }
  // Рахунок, названий полем, має бути цієї людини. Маркер старого клієнта не
  // перевіряється, як і раніше: невідомий рахунок просто нічого не рухає.
  if (type !== 'transfer' && explicitAccountKey && !(await accountExists(db, userId, explicitAccountKey))) {
    res.status(400).json({ error: 'account not found', code: 'ACCOUNT_NOT_FOUND' });
    return;
  }

  let transferFields = {
    fromAccountKey: null,
    toAccountKey: null,
    transferToAmount: null,
    transferToCurrency: null,
  };
  let transferCategoryId = 'transfer';
  if (type === 'transfer') {
    const accountsByKey = await getAccountsByKeys(db, userId, [req.body?.fromAccountKey, req.body?.toAccountKey]);
    const validated = validateTransferPayload({
      amount,
      // Без валюти переказ іде у валюті рахунку, з якого списується, — а не в
      // гривні за замовчуванням, через яку переказ із злотого рахунку
      // відкидався б як «валюта не та».
      currency: currencyGiven ? currency : '',
      fromAccountKey: req.body?.fromAccountKey,
      toAccountKey: req.body?.toAccountKey,
      transferToAmount: req.body?.transferToAmount,
      transferToCurrency: req.body?.transferToCurrency,
      accountsByKey,
    });
    if (!validated.ok) {
      res.status(validated.status).json({ error: validated.error, code: validated.code });
      return;
    }
    currency = validated.currency;
    transferFields = {
      fromAccountKey: validated.fromAccountKey,
      toAccountKey: validated.toAccountKey,
      transferToAmount: validated.transferToAmount,
      transferToCurrency: validated.transferToCurrency,
    };
    transferCategoryId = debtTransferCategoryId({ type, amount, currency, ...transferFields }, accountsByKey);
  }

  const transaction = {
    id: uuidv4(),
    user_id: userId,
    amount,
    currency,
    categoryId: type === 'transfer' ? transferCategoryId : categoryId,
    type,
    date: parsedTxDate.toISOString(),
    note: note || undefined,
    accountKey,
    ...transferFields,
  };

  // Курс береться до транзакції: усередині неї мережі бути не має.
  const convert = await buildAccountUnitConverter();

  try {
    await withTransaction(db, async (tx, afterCommit) => {
      await assertTransactionPreconditions(tx, userId, [{ tx: transaction, multiplier: 1 }], convert);
      await tx.run(
        `INSERT INTO transactions
          (id, user_id, amount, currency, transferToAmount, transferToCurrency, categoryId, type, date, note, fromAccountKey, toAccountKey, accountKey)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          transaction.id,
          transaction.user_id,
          transaction.amount,
          transaction.currency,
          transaction.transferToAmount,
          transaction.transferToCurrency,
          transaction.categoryId,
          transaction.type,
          transaction.date,
          transaction.note ?? null,
          transaction.fromAccountKey,
          transaction.toAccountKey,
          transaction.accountKey,
        ]
      );
      await applyTransactionEffects(tx, userId, transaction, 1, convert);
      // Алерт бюджету читає історію й шле повідомлення — обидва не мають
      // права затримувати лок на запис.
      if (type === 'expense') {
        afterCommit(() => checkBudgetThresholdsAfterExpense(userId, categoryId));
      }
    });
  } catch (error) {
    if (sendIfRefused(res, error)) return;
    throw error;
  }

  res.status(201).json(transaction);
});

app.patch('/api/transactions/:id', async (req, res) => {
  const userId = req.authUserId;
  const { id } = req.params;
  const current = await db.get('SELECT * FROM transactions WHERE user_id = ? AND id = ? LIMIT 1', [userId, id]);
  if (!current) {
    res.status(404).json({ error: 'Transaction not found' });
    return;
  }

  const amount = req.body?.amount === undefined ? Number(current.amount) : Number(req.body.amount);
  if (current.debtEventId) {
    res.status(409).json({ error: 'Debt repayments cannot be edited directly', code: 'DEBT_EVENT_MANAGED' });
    return;
  }
  if (req.body?.currency !== undefined && !isKnownDenomination(req.body.currency)) {
    res.status(400).json({ error: `currency must be one of ${DENOMINATIONS.join(', ')}`, code: 'INVALID_CURRENCY' });
    return;
  }
  const currency = req.body?.currency === undefined
    ? normalizeDenomination(current.currency)
    : normalizeDenomination(req.body.currency);
  const type =
    req.body?.type === 'income' || req.body?.type === 'expense' || req.body?.type === 'transfer'
      ? req.body.type
      : current.type;
  // Переказ, що став витратою чи доходом, без нової категорії лишився б під
  // службовою «transfer» (чи «позикою», яка теж буває лише в переказів) — і в
  // статистиці виглядав би категорією, якої немає.
  const requestedCategoryId = typeof req.body?.categoryId === 'string' ? req.body.categoryId.trim() : '';
  const categoryId = requestedCategoryId
    || (type !== 'transfer' && ['transfer', 'debt_lend'].includes(current.categoryId) ? '' : current.categoryId);
  const parsedTxDate = req.body?.date === undefined ? new Date(current.date) : parseIsoDate(req.body.date);
  const rawNote = req.body?.note === undefined
    ? (current.note ?? '')
    : (typeof req.body.note === 'string' ? req.body.note.trim() : '');
  const note = stripAccountMarker(rawNote);
  // Рахунок: явне поле → маркер у новій примітці від старого клієнта (там
  // примітка без маркера й означала «без рахунку») → той, що вже був.
  const currentAccountKey =
    normalizeTxAccountKey(current.accountKey) ?? getAccountSlugFromNote(current.note);
  const nextAccountKey =
    req.body?.accountKey !== undefined
      ? normalizeTxAccountKey(req.body.accountKey)
      : req.body?.note !== undefined
        ? getAccountSlugFromNote(rawNote)
        : currentAccountKey;
  if (
    type !== 'transfer' &&
    nextAccountKey &&
    nextAccountKey !== currentAccountKey &&
    !(await accountExists(db, userId, nextAccountKey))
  ) {
    res.status(400).json({ error: 'account not found', code: 'ACCOUNT_NOT_FOUND' });
    return;
  }
  const fromAccountKey = req.body?.fromAccountKey === undefined ? current.fromAccountKey : req.body.fromAccountKey;
  const toAccountKey = req.body?.toAccountKey === undefined ? current.toAccountKey : req.body.toAccountKey;
  const transferToAmount = req.body?.transferToAmount === undefined ? current.transferToAmount : req.body.transferToAmount;
  const transferToCurrency = req.body?.transferToCurrency === undefined ? current.transferToCurrency : req.body.transferToCurrency;

  if (!Number.isFinite(amount) || amount <= 0) {
    res.status(400).json({ error: 'amount must be > 0' });
    return;
  }
  if (type !== 'transfer' && !categoryId) {
    res.status(400).json({ error: 'categoryId is required' });
    return;
  }
  if (type !== 'income' && type !== 'expense' && type !== 'transfer') {
    res.status(400).json({ error: 'type must be income, expense, or transfer' });
    return;
  }
  if (!parsedTxDate || Number.isNaN(parsedTxDate.getTime())) {
    res.status(400).json({ error: 'date must be YYYY-MM-DD' });
    return;
  }
  if (note.length > 120) {
    res.status(400).json({ error: 'note must be <= 120 chars' });
    return;
  }

  let nextTransferFields = {
    fromAccountKey: null,
    toAccountKey: null,
    transferToAmount: null,
    transferToCurrency: null,
  };
  let nextTransferCategoryId = 'transfer';
  if (type === 'transfer') {
    const accountsByKey = await getAccountsByKeys(db, userId, [fromAccountKey, toAccountKey]);
    const validated = validateTransferPayload({
      amount,
      currency,
      fromAccountKey,
      toAccountKey,
      transferToAmount,
      transferToCurrency,
      accountsByKey,
    });
    if (!validated.ok) {
      res.status(validated.status).json({ error: validated.error, code: validated.code });
      return;
    }
    nextTransferFields = {
      fromAccountKey: validated.fromAccountKey,
      toAccountKey: validated.toAccountKey,
      transferToAmount: validated.transferToAmount,
      transferToCurrency: validated.transferToCurrency,
    };
    nextTransferCategoryId = debtTransferCategoryId(
      { type, amount, currency, ...nextTransferFields },
      accountsByKey,
    );
  }

  const draft = {
    ...current,
    amount,
    currency,
    categoryId: type === 'transfer' ? nextTransferCategoryId : categoryId,
    type,
    date: parsedTxDate.toISOString(),
    note: note || undefined,
    accountKey: type === 'transfer' ? null : nextAccountKey,
    ...nextTransferFields,
  };
  // Записана сума лишається, поки правка не чіпає рахунку, суми, валюти й
  // типу; інакше нова операція рахується наново за курсом дня.
  const nextTransaction = keepsBooking(current, draft) ? draft : withoutBooking(draft);

  const convert = await buildAccountUnitConverter();

  // Скасування старої й застосування нової транзакції — один неподільний крок.
  // Доки вони йшли двома окремими записами, падіння між ними лишало баланс,
  // з якого стару транзакцію вже зняли, а нову ще не додали.
  try {
    await withTransaction(db, async (tx) => {
      await assertTransactionPreconditions(
        tx,
        userId,
        [
          { tx: current, multiplier: -1 },
          { tx: nextTransaction, multiplier: 1 },
        ],
        convert,
      );
      await tx.run(
        `UPDATE transactions
         SET amount = ?,
             currency = ?,
             transferToAmount = ?,
             transferToCurrency = ?,
             categoryId = ?,
             type = ?,
             date = ?,
             note = ?,
             fromAccountKey = ?,
             toAccountKey = ?,
             accountKey = ?,
             accountAmount = ?,
             accountCurrency = ?,
             legacyDebtSign = ?,
             amountUah = NULL,
             amountPln = NULL,
             amountUsd = NULL
         WHERE user_id = ? AND id = ?`,
        [
          nextTransaction.amount,
          nextTransaction.currency,
          nextTransaction.transferToAmount,
          nextTransaction.transferToCurrency,
          nextTransaction.categoryId,
          nextTransaction.type,
          nextTransaction.date,
          nextTransaction.note ?? null,
          nextTransaction.fromAccountKey,
          nextTransaction.toAccountKey,
          nextTransaction.accountKey ?? null,
          nextTransaction.accountAmount ?? null,
          nextTransaction.accountCurrency ?? null,
          nextTransaction.legacyDebtSign ?? null,
          userId,
          id,
        ]
      );
      await applyTransactionEffects(tx, userId, current, -1, convert);
      await applyTransactionEffects(tx, userId, nextTransaction, 1, convert);
    });
  } catch (error) {
    if (sendIfRefused(res, error)) return;
    throw error;
  }

  res.json(nextTransaction);
});

app.delete('/api/transactions/:id', async (req, res) => {
  const userId = req.authUserId;
  const { id } = req.params;
  const current = await db.get('SELECT * FROM transactions WHERE user_id = ? AND id = ? LIMIT 1', [userId, id]);
  if (!current) {
    res.status(404).json({ error: 'Transaction not found' });
    return;
  }
  const convert = await buildAccountUnitConverter();

  // Видалення чіпає чотири таблиці: внески в цілі, самі цілі, транзакцію й
  // подію боргу. Або все, або нічого — інакше видалений внесок міг лишити
  // ціль із прогресом, за яким уже немає транзакції.
  try {
    await withTransaction(db, async (tx) => {
      await assertTransactionPreconditions(tx, userId, [{ tx: current, multiplier: -1 }], convert, {
        overdraftError:
          'removing this would push a debt balance below zero; delete the later debt entries first',
      });

      const linkedGoals = await tx.all(
        'SELECT goal_id AS goalId FROM goal_contributions WHERE user_id = ? AND transaction_id = ?',
        [userId, id]
      );
      const now = new Date().toISOString();
      if (Array.isArray(linkedGoals) && linkedGoals.length > 0) {
        await tx.run('DELETE FROM goal_contributions WHERE user_id = ? AND transaction_id = ?', [userId, id]);
        const seen = new Set();
        for (const row of linkedGoals) {
          const gid = row?.goalId ? String(row.goalId) : '';
          if (!gid || seen.has(gid)) continue;
          seen.add(gid);
          await tx.run('UPDATE goals SET updated_at = ? WHERE id = ? AND user_id = ?', [now, gid, userId]);
        }
      }
      await applyTransactionEffects(tx, userId, current, -1, convert);
      await tx.run('DELETE FROM transactions WHERE user_id = ? AND id = ?', [userId, id]);
      if (current.debtEventId) {
        await tx.run('DELETE FROM debt_events WHERE user_id = ? AND id = ?', [userId, current.debtEventId]);
      }
    });
  } catch (error) {
    if (sendIfRefused(res, error)) return;
    throw error;
  }

  res.status(204).send();
});

// --- Receipt OCR scan ---
// Тіло вже розібране спільним парсером із власним лімітом для цього шляху.
app.post(
  RECEIPT_SCAN_PATH,
  createReceiptScanHandler({
    db,
    // Чек класифікується так само, як банківська покупка: власні категорії
    // людини й правила, яких вона навчила, виправляючи картки банку.
    loadCategoryContext: async (userId) => {
      const [categories, rules] = await Promise.all([
        getAutomationCategories(userId),
        getBankMerchantRules(userId),
      ]);
      return { categories, rules };
    },
  }),
);

// --- Порядок категорій і правки вбудованих ---
// Вбудовані категорії задані в коді (src/constants/categories.ts), тому свого
// рядка в БД не мають. Тут зберігається лише те, що користувач змінив поверх
// них, плюс спільний порядок для вбудованих та власних категорій.
const CATEGORY_PREF_COLOR_RE = /^#([0-9A-Fa-f]{6})$/;

const readCategoryType = (value) => (value === 'income' || value === 'expense' ? value : null);

/**
 * Куди покласти витрату в цього торговця — тим самим класифікатором, що й
 * покупку з банку чи чек. Потрібно там, де назву вибирають у застосунку
 * (довідник підписок): інакше ChatGPT з довідника йшов в «Інше», хоча та сама
 * оплата з банку лягала у власні «Підписки» людини.
 */
app.get('/api/categories/guess', async (req, res) => {
  const userId = req.authUserId;
  const merchant = String(req.query.merchant ?? '').trim().slice(0, 120);
  if (!merchant) {
    res.status(400).json({ error: 'merchant query is required' });
    return;
  }
  const type = readCategoryType(String(req.query.type ?? '')) ?? 'expense';
  const [categories, rules] = await Promise.all([
    getAutomationCategories(userId),
    getBankMerchantRules(userId),
  ]);
  const guess = resolveBankCategory({ merchant, type, rules, categories });
  res.json({ categoryId: guess.categoryId, source: guess.source });
});

app.get('/api/category-prefs', async (req, res) => {
  const userId = req.authUserId;
  const type = readCategoryType(String(req.query.type ?? ''));
  if (!type) {
    res.status(400).json({ error: 'type query must be income or expense' });
    return;
  }

  const rows = await db.all(
    `SELECT category_id AS id, sort_order AS sortOrder, name, icon, color
     FROM category_prefs
     WHERE user_id = ? AND type = ?
     ORDER BY sort_order ASC`,
    [userId, type]
  );
  res.json(rows);
});

app.put('/api/category-prefs', async (req, res) => {
  const userId = req.authUserId;
  const type = readCategoryType(req.body?.type);
  if (!type) {
    res.status(400).json({ error: 'type must be income or expense' });
    return;
  }
  const items = Array.isArray(req.body?.items) ? req.body.items : null;
  if (!items) {
    res.status(400).json({ error: 'items must be an array' });
    return;
  }
  if (items.length > 200) {
    res.status(400).json({ error: 'too many items' });
    return;
  }

  const now = new Date().toISOString();
  const rows = [];
  const seen = new Set();
  for (const item of items) {
    const id = typeof item?.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const rawName = typeof item?.name === 'string' ? item.name.trim().replace(/\s+/g, ' ') : '';
    const icon = typeof item?.icon === 'string' && item.icon ? item.icon.slice(0, 40) : null;
    const color = typeof item?.color === 'string' && CATEGORY_PREF_COLOR_RE.test(item.color)
      ? item.color
      : null;
    rows.push([userId, id, type, rows.length, rawName ? rawName.slice(0, 40) : null, icon, color, now]);
  }

  await withTransaction(db, async (tx) => {
    await tx.run('DELETE FROM category_prefs WHERE user_id = ? AND type = ?', [userId, type]);
    for (const row of rows) {
      await tx.run(
        `INSERT INTO category_prefs (user_id, category_id, type, sort_order, name, icon, color, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        row
      );
    }
  });

  res.json(
    rows.map(([, id, , sortOrder, name, icon, color]) => ({ id, sortOrder, name, icon, color }))
  );
});

app.get('/api/custom-categories', async (req, res) => {
  const userId = req.authUserId;
  const type = String(req.query.type ?? '');
  if (type !== 'income' && type !== 'expense') {
    res.status(400).json({ error: 'type query must be income or expense' });
    return;
  }

  const stored = await db.all(
    'SELECT id, type, name, icon, color, updatedAt FROM custom_categories WHERE user_id = ? AND type = ? ORDER BY updatedAt DESC',
    [userId, type]
  );

  const legacyRows = await db.all(
    'SELECT categoryId, MAX(date) AS lastUsedAt FROM transactions WHERE user_id = ? AND type = ? AND categoryId LIKE ? GROUP BY categoryId',
    [userId, type, 'custom:%']
  );

  const byId = new Map(stored.map((row) => [row.id, row]));
  for (const row of legacyRows) {
    if (byId.has(row.categoryId)) continue;
    const parsed = parseCustomCategoryId(row.categoryId);
    if (!parsed) continue;
    byId.set(row.categoryId, {
      id: row.categoryId,
      type,
      name: parsed.name,
      icon: parsed.icon,
      color: parsed.color,
      updatedAt: row.lastUsedAt,
    });
  }

  res.json(
    Array.from(byId.values()).sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
  );
});

app.post('/api/custom-categories', async (req, res) => {
  const userId = req.authUserId;
  const type = req.body?.type;
  if (type !== 'income' && type !== 'expense') {
    res.status(400).json({ error: 'type must be income or expense' });
    return;
  }

  const rawName = typeof req.body?.name === 'string' ? req.body.name : '';
  const name = rawName.trim().replace(/\s+/g, ' ');
  if (!name) {
    res.status(400).json({ error: 'name is required' });
    return;
  }

  const normalizedName = normalizeCategoryName(name);
  const icon = typeof req.body?.icon === 'string' && req.body.icon ? req.body.icon : 'Tag';
  const color = typeof req.body?.color === 'string' && /^#([0-9A-Fa-f]{6})$/.test(req.body.color)
    ? req.body.color
    : '#8E8E93';

  const existing = await db.get(
    'SELECT id, type, name, icon, color, updatedAt FROM custom_categories WHERE user_id = ? AND type = ? AND normalized_name = ? LIMIT 1',
    [userId, type, normalizedName]
  );
  if (existing) {
    res.status(200).json(existing);
    return;
  }

  const id = createCustomCategoryId(name, icon, color);
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO custom_categories (id, user_id, type, name, normalized_name, icon, color, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, userId, type, name, normalizedName, icon, color, now, now]
  );

  res.status(201).json({ id, type, name, icon, color, updatedAt: now });
});

app.patch('/api/custom-categories/:id', async (req, res) => {
  const userId = req.authUserId;
  const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!id) {
    res.status(400).json({ error: 'invalid id' });
    return;
  }

  const current = await db.get(
    'SELECT id, type, name, normalized_name, icon, color, updatedAt FROM custom_categories WHERE user_id = ? AND id = ? LIMIT 1',
    [userId, id]
  );
  if (!current) {
    res.status(404).json({ error: 'Custom category not found' });
    return;
  }

  const rawName = typeof req.body?.name === 'string' ? req.body.name : current.name;
  const name = rawName.trim().replace(/\s+/g, ' ');
  if (!name) {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  const normalizedName = normalizeCategoryName(name);
  const icon = typeof req.body?.icon === 'string' && req.body.icon ? req.body.icon : current.icon;
  const color = typeof req.body?.color === 'string' && /^#([0-9A-Fa-f]{6})$/.test(req.body.color)
    ? req.body.color
    : current.color;

  const duplicate = await db.get(
    'SELECT id FROM custom_categories WHERE user_id = ? AND type = ? AND normalized_name = ? AND id != ? LIMIT 1',
    [userId, current.type, normalizedName, id]
  );
  if (duplicate) {
    res.status(409).json({ error: 'Category with this name already exists' });
    return;
  }

  const nextId = createCustomCategoryId(name, icon, color);
  const now = new Date().toISOString();
  // Будь-яка правка — назва, значок чи колір — змінює сам id категорії, тож
  // усе, що на неї посилається, має переїхати разом із ним: транзакції,
  // бюджет, підписки, шаблони, правила банку (див. category-references.js).
  // Половина цієї роботи лишила б посилання на id, якого вже немає.
  await withTransaction(db, async (tx) => {
    await tx.run(
      `UPDATE custom_categories
       SET id = ?, name = ?, normalized_name = ?, icon = ?, color = ?, updatedAt = ?
       WHERE user_id = ? AND id = ?`,
      [nextId, name, normalizedName, icon, color, now, userId, id]
    );
    await moveCategoryReferences(tx, userId, id, nextId);
  });

  res.json({
    id: nextId,
    type: current.type,
    name,
    icon,
    color,
    updatedAt: now,
  });
});

app.delete('/api/custom-categories/:id', async (req, res) => {
  const userId = req.authUserId;
  const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!id) {
    res.status(400).json({ error: 'invalid id' });
    return;
  }

  const current = await db.get(
    'SELECT id, type FROM custom_categories WHERE user_id = ? AND id = ? LIMIT 1',
    [userId, id]
  );
  const txTypeGuess = await db.get(
    'SELECT type FROM transactions WHERE user_id = ? AND categoryId = ? LIMIT 1',
    [userId, id]
  );
  const parsedLegacy = parseCustomCategoryId(id);

  if (!current && !txTypeGuess && !parsedLegacy) {
    res.status(404).json({ error: 'Custom category not found' });
    return;
  }

  const effectiveType = current?.type ?? (txTypeGuess?.type === 'income' ? 'income' : 'expense');
  const fallback = effectiveType === 'income' ? 'other_income' : 'other_expense';
  await withTransaction(db, async (tx) => {
    // Операції, підписки й шаблони — в «Інше»; бюджет і правила банку для цієї
    // категорії — геть. Підписка, що лишалась на видаленій категорії, списувала
    // в неї далі, і категорія знову зʼявлялась у списку як «давня».
    await releaseCategoryReferences(tx, userId, id, fallback);
    if (current) {
      await tx.run('DELETE FROM custom_categories WHERE user_id = ? AND id = ?', [userId, id]);
    }
  });

  res.status(204).end();
});

/** Рахунки, з яких може списуватися підписка: гроші, а не борг чи ціль. */
const SUBSCRIPTION_ACCOUNT_SECTIONS = ['bank', 'cash'];

/**
 * Рахунок підписки з тіла запиту.
 *
 * @param {unknown} raw `undefined` — поле не передали; `null`/'' — без рахунку
 * @param {string | null} [unchanged] рахунок, що вже стоїть на підписці: його
 *   не перевіряємо вдруге, інакше правка назви падала б через те, що рахунок
 *   тим часом переїхав в іншу секцію
 * @returns {Promise<{ ok: true, value: string | null | undefined } | { ok: false }>}
 */
const readSubscriptionAccount = async (userId, raw, unchanged = null) => {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false };
  const key = raw.trim().toLowerCase();
  if (!key) return { ok: true, value: null };
  if (unchanged && key === unchanged) return { ok: true, value: key };
  const account = await db.get(
    'SELECT section FROM account_portfolio WHERE user_id = ? AND account_key = ? LIMIT 1',
    [userId, key]
  );
  if (!account || !SUBSCRIPTION_ACCOUNT_SECTIONS.includes(account.section)) return { ok: false };
  return { ok: true, value: key };
};

const SUBSCRIPTION_ACCOUNT_ERROR = {
  error: 'accountKey must be one of your bank or cash accounts',
  code: 'SUBSCRIPTION_ACCOUNT_INVALID',
};

app.get('/api/subscriptions', async (req, res) => {
  const userId = req.authUserId;
  await runSubscriptionAutopayForUser(userId);
  const rows = await db.all(
    `SELECT id, name, amount, currency, categoryId, cycle, nextChargeDate, note, active, icon, color,
            account_key AS accountKey, createdAt, updatedAt
     FROM subscriptions
     WHERE user_id = ?
     ORDER BY active DESC, nextChargeDate ASC, createdAt DESC`
    ,
    [userId]
  );
  res.json(
    rows.map((row) => ({
      ...row,
      amount: Number(row.amount) || 0,
      currency: normalizeCurrency(row.currency),
      categoryId: typeof row.categoryId === 'string' && row.categoryId.trim() ? row.categoryId : 'other_expense',
      active: Boolean(row.active),
      accountKey: row.accountKey ?? null,
    }))
  );
});

app.post('/api/subscriptions', async (req, res) => {
  const userId = req.authUserId;
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
  const amount = Number(req.body?.amount);
  const currency = normalizeCurrency(req.body?.currency);
  const categoryId = typeof req.body?.categoryId === 'string' && req.body.categoryId.trim()
    ? req.body.categoryId.trim()
    : 'other_expense';
  const cycle = req.body?.cycle === 'yearly' ? 'yearly' : 'monthly';
  const requestedChargeDate = typeof req.body?.nextChargeDate === 'string' ? req.body.nextChargeDate : '';
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
  const icon = typeof req.body?.icon === 'string' && req.body.icon.trim() ? req.body.icon.trim() : null;
  const color = typeof req.body?.color === 'string' && req.body.color.trim() ? req.body.color.trim() : null;

  if (!name) {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  if (!amount || amount <= 0) {
    res.status(400).json({ error: 'amount must be > 0' });
    return;
  }
  if (!parseIsoDate(requestedChargeDate)) {
    res.status(400).json({ error: 'nextChargeDate must be in YYYY-MM-DD format' });
    return;
  }
  const account = await readSubscriptionAccount(userId, req.body?.accountKey);
  if (!account.ok) {
    res.status(400).json(SUBSCRIPTION_ACCOUNT_ERROR);
    return;
  }
  // Дата з минулого — не прохання списати всі пропущені місяці разом, а
  // «підписка йде відтоді»: наступне списання — найближча дата циклу.
  const nextChargeDate = rollForwardChargeDate(requestedChargeDate, cycle, toIsoDate(new Date()));
  const accountKey = account.value ?? null;

  const id = uuidv4();
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO subscriptions (id, user_id, name, amount, currency, categoryId, cycle, nextChargeDate, note, active, icon, color, account_key, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
    [id, userId, name, amount, currency, categoryId, cycle, nextChargeDate, note, icon, color, accountKey, now, now]
  );

  res.status(201).json({
    id,
    name,
    amount,
    currency,
    categoryId,
    cycle,
    nextChargeDate,
    note,
    active: true,
    icon,
    color,
    accountKey,
    createdAt: now,
    updatedAt: now,
  });
});

app.patch('/api/subscriptions/:id', async (req, res) => {
  const userId = req.authUserId;
  const { id } = req.params;
  const current = await db.get('SELECT * FROM subscriptions WHERE user_id = ? AND id = ? LIMIT 1', [userId, id]);
  if (!current) {
    res.status(404).json({ error: 'Subscription not found' });
    return;
  }

  const name = typeof req.body?.name === 'string'
    ? req.body.name.trim().replace(/\s+/g, ' ')
    : current.name;
  const amount = req.body?.amount === undefined ? Number(current.amount) : Number(req.body.amount);
  const currency = req.body?.currency === undefined
    ? normalizeCurrency(current.currency)
    : normalizeCurrency(req.body.currency);
  const categoryId = req.body?.categoryId === undefined
    ? (typeof current.categoryId === 'string' && current.categoryId.trim() ? current.categoryId : 'other_expense')
    : (typeof req.body.categoryId === 'string' && req.body.categoryId.trim() ? req.body.categoryId.trim() : 'other_expense');
  const cycle = req.body?.cycle === undefined
    ? current.cycle
    : (req.body.cycle === 'yearly' ? 'yearly' : 'monthly');
  const requestedChargeDate = req.body?.nextChargeDate === undefined
    ? current.nextChargeDate
    : String(req.body.nextChargeDate);
  const note = typeof req.body?.note === 'string' ? req.body.note.trim() : (current.note ?? '');
  const active = req.body?.active === undefined ? Boolean(current.active) : Boolean(req.body.active);
  const icon = req.body?.icon === undefined
    ? current.icon ?? null
    : (typeof req.body.icon === 'string' && req.body.icon.trim() ? req.body.icon.trim() : null);
  const color = req.body?.color === undefined
    ? current.color ?? null
    : (typeof req.body.color === 'string' && req.body.color.trim() ? req.body.color.trim() : null);

  if (!name) {
    res.status(400).json({ error: 'name is required' });
    return;
  }
  if (!amount || amount <= 0) {
    res.status(400).json({ error: 'amount must be > 0' });
    return;
  }
  if (!parseIsoDate(requestedChargeDate)) {
    res.status(400).json({ error: 'nextChargeDate must be in YYYY-MM-DD format' });
    return;
  }
  const currentAccountKey = current.account_key ? String(current.account_key) : null;
  const account = await readSubscriptionAccount(userId, req.body?.accountKey, currentAccountKey);
  if (!account.ok) {
    res.status(400).json(SUBSCRIPTION_ACCOUNT_ERROR);
    return;
  }
  const accountKey = account.value === undefined ? currentAccountKey : account.value;

  // Підписку, що ожила після паузи, або дату, яку людина щойно поставила в
  // минуле, пересуваємо на найближчий цикл. Інакше автосписання догнало б усі
  // місяці паузи одним махом. Дату, яку не чіпали, лишаємо: якщо вона минула,
  // це списання, яке такт ще не встиг провести, і пропускати його не можна.
  const reactivated = active && !current.active;
  const dateChanged = requestedChargeDate !== current.nextChargeDate;
  const nextChargeDate = active && (reactivated || dateChanged)
    ? rollForwardChargeDate(requestedChargeDate, cycle, toIsoDate(new Date()))
    : requestedChargeDate;

  const now = new Date().toISOString();
  await db.run(
    `UPDATE subscriptions
     SET name = ?, amount = ?, currency = ?, categoryId = ?, cycle = ?, nextChargeDate = ?, note = ?, active = ?, icon = ?, color = ?, account_key = ?, updatedAt = ?
     WHERE user_id = ? AND id = ?`,
    [name, amount, currency, categoryId, cycle, nextChargeDate, note, active ? 1 : 0, icon, color, accountKey, now, userId, id]
  );
  res.json({
    ...current,
    name,
    amount,
    currency,
    categoryId,
    cycle,
    nextChargeDate,
    note,
    active,
    icon,
    color,
    accountKey,
    updatedAt: now,
  });
});

app.delete('/api/subscriptions/:id', async (req, res) => {
  const userId = req.authUserId;
  const { id } = req.params;
  const result = await db.run('DELETE FROM subscriptions WHERE user_id = ? AND id = ?', [userId, id]);
  if (!result || result.changes === 0) {
    res.status(404).json({ error: 'Subscription not found' });
    return;
  }
  res.json({ id, deleted: true });
});

app.get('/api/planner', async (req, res) => {
  const userId = req.authUserId;
  const yearQ = String(req.query.year ?? '');
  const month = String(req.query.month ?? '');
  const from = String(req.query.from ?? '');
  const to = String(req.query.to ?? '');

  let likePattern;
  let rangeFrom;
  let rangeTo;
  if (/^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to) {
    rangeFrom = from;
    rangeTo = to;
  } else if (yearQ && /^\d{4}$/.test(yearQ)) {
    likePattern = `${yearQ}-%`;
  } else if (/^\d{4}-\d{2}$/.test(month)) {
    likePattern = `${month}-%`;
  } else {
    res
      .status(400)
      .json({ error: 'Query month=YYYY-MM, year=YYYY, or from/to=YYYY-MM-DD' });
    return;
  }

  const days = rangeFrom
    ? await db.all(
        'SELECT day, hasShift, workedHours, salaryRate, salaryAmount, salary_currency, note, updatedAt FROM planner_days WHERE day >= ? AND day <= ? ORDER BY day ASC',
        [plannerDayKey(userId, rangeFrom), plannerDayKey(userId, rangeTo)]
      )
    : await db.all(
        'SELECT day, hasShift, workedHours, salaryRate, salaryAmount, salary_currency, note, updatedAt FROM planner_days WHERE day LIKE ? ORDER BY day ASC',
        [plannerDayKey(userId, likePattern)]
      );
  const entries = rangeFrom
    ? await readShiftEntryRows(db, userId, { from: rangeFrom, to: rangeTo })
    : await db.all(
        `SELECT id, day, started_at, ended_at, worked_hours, salary_rate, salary_amount,
                salary_currency, note, template_id, start_time, end_time, entry_mode
         FROM planner_shift_entries
         WHERE user_id = ? AND day LIKE ?
         ORDER BY started_at ASC, created_at ASC`,
        [userId, likePattern],
      );

  /**
   * Години й гроші рахуються **лише** зі змін.
   *
   * Раніше тут був вибір «або зміни, або рядок дня», і він мовчки з'їдав дані:
   * варто було на дні з ручною зміною запустити зміну ботом, і ручна зникала з
   * усіх підсумків. Тепер ручна зміна — теж запис (міграція 004 перенесла й
   * старі), а рядок дня лишився кешем для крапки в календарі: з нього беруться
   * тільки позначка й символ.
   */
  const entriesByDay = new Map();
  for (const row of entries ?? []) {
    const entry = mapShiftEntryRow(row);
    const list = entriesByDay.get(entry.day) ?? [];
    list.push(entry);
    entriesByDay.set(entry.day, list);
  }

  const mergedByDay = new Map();
  for (const row of days) {
    const dayIso = plannerDayFromStored(userId, row.day);
    const summary = summarizeDayEntries(entriesByDay.get(dayIso) ?? []);
    mergedByDay.set(dayIso, {
      day: dayIso,
      hasShift: Boolean(row.hasShift) || summary.count > 0,
      workedHours: summary.workedHours,
      salaryRate: Number(row.salaryRate) || 0,
      // Одне число — одна валюта. Гривні й злоті повертаються окремими полями
      // нижче; складати їх в одну суму означало б видати 425 ₴ + 900 zł за
      // «1325 zł».
      salaryAmount: summary.salaryAmountPln > summary.salaryAmountUah
        ? summary.salaryAmountPln
        : summary.salaryAmountUah,
      salaryCurrency: summary.salaryAmountPln > summary.salaryAmountUah ? 'PLN' : 'UAH',
      salaryAmountUah: summary.salaryAmountUah,
      salaryAmountPln: summary.salaryAmountPln,
      shiftsCount: summary.count,
      note: String(row.note ?? '').trim() || summary.latestNote,
      updatedAt: row.updatedAt,
    });
  }
  // День, зміни якого є, а рядка-кешу ще немає: так буває рівно доти, доки
  // перерахунок не дійшов до нього — наприклад, після відновлення з дампа.
  for (const [dayIso, list] of entriesByDay.entries()) {
    if (mergedByDay.has(dayIso)) continue;
    const summary = summarizeDayEntries(list);
    mergedByDay.set(dayIso, {
      day: dayIso,
      hasShift: true,
      workedHours: summary.workedHours,
      salaryRate: 0,
      salaryAmount: summary.salaryAmountPln > summary.salaryAmountUah
        ? summary.salaryAmountPln
        : summary.salaryAmountUah,
      salaryCurrency: summary.salaryAmountPln > summary.salaryAmountUah ? 'PLN' : 'UAH',
      salaryAmountUah: summary.salaryAmountUah,
      salaryAmountPln: summary.salaryAmountPln,
      shiftsCount: summary.count,
      note: summary.latestNote,
      updatedAt: summary.latestEndedAt || new Date().toISOString(),
    });
  }

  res.json(
    Array.from(mergedByDay.values()).sort((a, b) => String(a.day).localeCompare(String(b.day)))
  );
});


app.get('/api/planner/shift-entries', async (req, res) => {
  const userId = req.authUserId;
  const from = String(req.query.from ?? '');
  const to = String(req.query.to ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    res.status(400).json({ error: 'Query from/to must be YYYY-MM-DD and from <= to' });
    return;
  }
  const rows = await readShiftEntryRows(db, userId, { from, to });
  res.json((rows ?? []).map(mapShiftEntryRow));
});

app.get('/api/planner/:day/shifts', async (req, res) => {
  const userId = req.authUserId;
  const { day } = req.params;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    res.status(400).json({ error: 'day param must be in YYYY-MM-DD format' });
    return;
  }
  const rows = await readShiftEntryRows(db, userId, { day });
  res.json((rows ?? []).map(mapShiftEntryRow));
});

/**
 * Шаблон у тій самій формі, у якій `normalizeShiftInput` очікує джерело
 * значень за замовчуванням — разом із часом. Саме часу тут раніше й бракувало:
 * шаблон «Нічна 22:00–06:00» застосовувався до дня як «зараз», бо маршрут брав
 * із нього лише години й гроші.
 */
const readShiftTemplate = async (userId, templateId) => {
  if (!templateId) return null;
  const row = await db.get(
    `SELECT id, name, symbol, is_full_day, start_time, end_time, worked_hours, salary_rate, salary_amount, currency
     FROM planner_shift_templates
     WHERE user_id = ? AND id = ?
     LIMIT 1`,
    [userId, templateId],
  );
  if (!row?.id) return null;
  return {
    id: String(row.id),
    isFullDay: Boolean(row.is_full_day),
    startTime: String(row.start_time ?? ''),
    endTime: String(row.end_time ?? ''),
    workedHours: Number(row.worked_hours) || 0,
    salaryRate: Number(row.salary_rate) || 0,
    salaryAmount: Number(row.salary_amount) || 0,
    salaryCurrency: normalizeCurrency(row.currency) === 'PLN' ? 'PLN' : 'UAH',
    note: [String(row.name ?? '').trim(), String(row.symbol ?? '').trim()].filter(Boolean).join(' • '),
  };
};

/** Час на годиннику людини → мить у UTC. Пояс її власний, не серверний. */
const shiftClockToUtcMs = (userTimeZone) => (day, hours, minutes, seconds = 0) =>
  wallDateTimeInZoneToUtcMs(day, hours, minutes, seconds, userTimeZone);

/**
 * Одна зміна на день.
 *
 * Створюється або з форми (початок і кінець, або пряма тривалість), або з
 * шаблону — але в обох випадках одним шляхом, тож правила однакові. Другу
 * зміну на той самий день додавати можна: саме цього бракувало, коли календар
 * писав у рядок дня, де вона була рівно одна.
 */
app.post('/api/planner/:day/shifts', async (req, res) => {
  const userId = req.authUserId;
  const { day } = req.params;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    res.status(400).json({ error: 'day param must be in YYYY-MM-DD format' });
    return;
  }
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const templateId = typeof body.templateId === 'string' ? body.templateId.trim() : '';
  const template = await readShiftTemplate(userId, templateId);
  if (templateId && !template) {
    res.status(404).json({ error: 'Template not found' });
    return;
  }

  const normalized = normalizeShiftInput({ body, template });
  if (!normalized.ok) {
    res.status(400).json({ error: normalized.error, code: normalized.code });
    return;
  }

  const userTimeZone = await getUserTimeZone(db, userId);
  const instants = shiftInstants({
    day,
    mode: normalized.value.mode,
    startTime: normalized.value.startTime,
    endTime: normalized.value.endTime,
    toUtcMs: shiftClockToUtcMs(userTimeZone),
  });

  const id = await insertShiftEntry(db, userId, day, {
    ...normalized.value,
    ...instants,
    templateId: template?.id ?? null,
  });

  res.status(201).json({ id, day, templateId: template?.id ?? null, ...instants, ...normalized.value });
});

/**
 * Правка однієї зміни.
 *
 * Поля, яких немає в тілі, лишаються як були — форма може надіслати лише те, що
 * змінила. Мітки часу перераховуються разом із часом на годиннику: інакше
 * зміна, пересунута з ранку на ніч, лишилася б у стрічці там, де була.
 */
app.put('/api/planner/shifts/:id', async (req, res) => {
  const userId = req.authUserId;
  const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!id) {
    res.status(400).json({ error: 'invalid id' });
    return;
  }
  const row = await db.get(
    `SELECT id, day, started_at, ended_at, worked_hours, salary_rate, salary_amount,
            salary_currency, note, template_id, start_time, end_time, entry_mode
     FROM planner_shift_entries
     WHERE user_id = ? AND id = ?
     LIMIT 1`,
    [userId, id],
  );
  if (!row?.id) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  const current = mapShiftEntryRow(row);
  const body = (req.body && typeof req.body === 'object') ? req.body : {};

  const normalized = normalizeShiftInput({ body, current });
  if (!normalized.ok) {
    res.status(400).json({ error: normalized.error, code: normalized.code });
    return;
  }

  const userTimeZone = await getUserTimeZone(db, userId);
  const instants = shiftInstants({
    day: current.day,
    mode: normalized.value.mode,
    startTime: normalized.value.startTime,
    endTime: normalized.value.endTime,
    toUtcMs: shiftClockToUtcMs(userTimeZone),
    // Зміна без проміжку часу лишає свої попередні мітки: вони вже визначають
    // її місце в стрічці, і зсувати його правкою суми не за що.
    fallbackIso: current.startedAt,
  });

  const updatedAt = new Date().toISOString();
  await db.run(
    `UPDATE planner_shift_entries
     SET started_at = ?, ended_at = ?, worked_hours = ?, salary_rate = ?, salary_amount = ?,
         salary_currency = ?, note = ?, start_time = ?, end_time = ?, entry_mode = ?, updated_at = ?
     WHERE user_id = ? AND id = ?`,
    [
      instants.startedAt,
      instants.endedAt,
      normalized.value.workedHours,
      normalized.value.salaryRate,
      normalized.value.salaryAmount,
      normalized.value.salaryCurrency,
      normalized.value.note,
      normalized.value.startTime,
      normalized.value.endTime,
      normalized.value.mode,
      updatedAt,
      userId,
      id,
    ],
  );
  await syncPlannerDayFromEntries(db, userId, current.day);

  res.json({ id, day: current.day, templateId: current.templateId, ...instants, ...normalized.value, updatedAt });
});

app.delete('/api/planner/shifts/:id', async (req, res) => {
  const userId = req.authUserId;
  const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!id) {
    res.status(400).json({ error: 'invalid id' });
    return;
  }
  const current = await db.get(
    'SELECT day FROM planner_shift_entries WHERE user_id = ? AND id = ? LIMIT 1',
    [userId, id],
  );
  if (!current?.day) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  await db.run('DELETE FROM planner_shift_entries WHERE user_id = ? AND id = ?', [userId, id]);
  await syncPlannerDayFromEntries(db, userId, String(current.day));
  res.status(204).end();
});


app.get('/api/planner/settings', async (req, res) => {
  const userId = req.authUserId;
  const settings = await getPlannerUserSettings(db, userId);
  res.json(settings);
});

app.put('/api/planner/settings', async (req, res) => {
  const userId = req.authUserId;
  if (req.body?.defaultShiftTemplateId !== undefined && req.body.defaultShiftTemplateId !== null) {
    const v = req.body.defaultShiftTemplateId;
    if (v !== 'none' && typeof v !== 'string') {
      res.status(400).json({ error: 'defaultShiftTemplateId must be template id, "none", or null' });
      return;
    }
  }
  const updated = await updatePlannerUserSettings(db, userId, {
    defaultShiftTemplateId: req.body?.defaultShiftTemplateId,
  });
  if (updated?.error === 'TEMPLATE_NOT_FOUND') {
    res.status(404).json({ error: 'Template not found' });
    return;
  }
  res.json(updated);
});

// --- Підключення банківської картки (екран «Автоматизація») ---

/**
 * Відповідь banku на хвилину.
 *
 * `/personal/client-info` monobank віддає не частіше ніж раз на 60 секунд на
 * токен, а підключення — це рівно два запити підряд: спершу показати список
 * карток, потім звʼязати обрану. Другий викликав би 429 просто тому, що
 * людина швидко тицьнула. Тут API-процесів кілька, тож пам'ять спільною не
 * буває — промах кешу не помилка, і нижче є запасний шлях.
 */
const monobankClientInfoCache = createExpiringMap({ ttlMs: 120_000 });

const listBankLinks = (userId) =>
  db.all(
    `SELECT b.provider, b.bank_account_id AS bankAccountId, b.account_key AS accountKey,
            b.currency, b.label, b.updated_at AS updatedAt, a.name AS accountName
     FROM bank_links b
     LEFT JOIN account_portfolio a ON a.user_id = b.user_id AND a.account_key = b.account_key
     WHERE b.user_id = ?
     ORDER BY b.updated_at DESC`,
    [userId],
  );

const MONOBANK_ERROR_MESSAGE = {
  BAD_TOKEN: 'monobank не прийняв токен. Перевірте, що скопіювали його цілком з api.monobank.ua',
  RATE_LIMITED: 'monobank дозволяє один запит на хвилину. Спробуйте ще раз за хвилину.',
  TIMEOUT: 'monobank не відповів вчасно. Спробуйте ще раз.',
  NETWORK: 'Не вдалося достукатися до monobank.',
  BANK_ERROR: 'monobank відповів помилкою. Спробуйте пізніше.',
};

const sendMonobankError = (res, error) => {
  if (!(error instanceof MonobankError)) return false;
  res.status(error.code === 'BAD_TOKEN' ? 400 : 502).json({
    error: error.message,
    code: error.code,
    message: MONOBANK_ERROR_MESSAGE[error.code] ?? MONOBANK_ERROR_MESSAGE.BANK_ERROR,
  });
  return true;
};

const readBankToken = (value) => {
  const token = String(value ?? '').trim();
  return /^[A-Za-z0-9_-]{20,200}$/.test(token) ? token : '';
};

app.get('/api/bank/links', async (req, res) => {
  res.json({ links: await listBankLinks(req.authUserId) });
});

// --- Вивчені категорії магазинів (див. listMerchantRules) ---

app.get('/api/bank/merchant-rules', async (req, res) => {
  res.json({ rules: await listMerchantRules(req.authUserId) });
});

app.put('/api/bank/merchant-rules/:key', async (req, res) => {
  const userId = req.authUserId;
  const key = String(req.params.key ?? '').trim();
  const categoryId = String(req.body?.categoryId ?? '').trim();
  // Категорія має бути цієї людини: правило з чужою чи видаленою категорією
  // лише відправляло б покупки в нікуди (див. `resolveBankCategory`).
  const categories = await getAutomationCategories(userId);
  if (!categories.some((c) => String(c.id) === categoryId)) {
    res.status(400).json({ error: 'unknown category', code: 'INVALID_CATEGORY' });
    return;
  }
  // У черзі транзакцій: голий запис посеред чужого `BEGIN` зник би з його
  // відкатом, а людина вже побачила б «збережено».
  const found = await withTransaction(db, async (tx) => {
    const existing = await tx.get(
      'SELECT 1 FROM bank_merchant_rules WHERE user_id = ? AND merchant_key = ? LIMIT 1',
      [userId, key],
    );
    if (!existing) return false;
    await rememberBankMerchantRule(tx, userId, key, categoryId);
    return true;
  });
  if (!found) {
    res.status(404).json({ error: 'rule not found', code: 'RULE_NOT_FOUND' });
    return;
  }
  res.json({ rules: await listMerchantRules(userId) });
});

app.delete('/api/bank/merchant-rules/:key', async (req, res) => {
  const userId = req.authUserId;
  const key = String(req.params.key ?? '').trim();
  await withTransaction(db, (tx) =>
    tx.run('DELETE FROM bank_merchant_rules WHERE user_id = ? AND merchant_key = ?', [userId, key]),
  );
  // Без правила магазин знову розпізнається списком мереж чи MCC, а наступна
  // картка в чаті дасть навчити його заново.
  res.json({ rules: await listMerchantRules(userId) });
});

/**
 * Список карток за токеном. Нічого не зберігає: людина ще не обрала, що саме
 * звʼязувати, і токен на цьому кроці може виявитися чужим або зіпсованим.
 */
app.post('/api/bank/monobank/accounts', async (req, res) => {
  const token = readBankToken(req.body?.token);
  if (!token) {
    res.status(400).json({ error: 'token is required', code: 'BAD_TOKEN', message: MONOBANK_ERROR_MESSAGE.BAD_TOKEN });
    return;
  }
  let info;
  try {
    info = await fetchMonobankClientInfo(token);
  } catch (error) {
    if (sendMonobankError(res, error)) return;
    throw error;
  }
  monobankClientInfoCache.set(token, info);
  // Гаманець рахує баланси лише в тих валютах, які знає. Рахунок в іншій
  // валюті показуємо, але звʼязати не дамо — інакше кожна його операція
  // впиралася б у перевірку валюти рахунку й нікуди не потрапляла.
  res.json({
    accounts: describeMonobankAccounts(info).map((account) => ({
      ...account,
      supported: Boolean(account.currency) && DENOMINATIONS.includes(account.currency),
    })),
  });
});

/**
 * Звʼязати картку monobank із рахунком гаманця й увімкнути вебхук.
 *
 * Рядок пишеться **до** звернення в банк навмисно: перш ніж увімкнути вебхук,
 * monobank сам стукає на вказану адресу й чекає 200, а маршрут відповідає лише
 * тоді, коли вже знає цей `webhook_token`. Якщо банк відмовив — рядок
 * прибирається, і в базі не лишається привʼязки, якої насправді немає.
 */
app.post('/api/bank/monobank/link', async (req, res) => {
  const userId = req.authUserId;
  const token = readBankToken(req.body?.token);
  const bankAccountId = String(req.body?.bankAccountId ?? '').trim();
  const accountKey = String(req.body?.accountKey ?? '').trim().toLowerCase();
  if (!token || !bankAccountId || !accountKey) {
    res.status(400).json({ error: 'token, bankAccountId and accountKey are required' });
    return;
  }

  const walletAccount = await getAccountRow(userId, accountKey);
  if (!walletAccount) {
    res.status(404).json({ error: 'Account not found', code: 'UNKNOWN_ACCOUNT' });
    return;
  }

  const cached = monobankClientInfoCache.get(token);
  const described = cached ? describeMonobankAccounts(cached) : [];
  const bankAccount = described.find((row) => row.id === bankAccountId);
  // Кеш промахнувся (інший процес, довга пауза) — беремо валюту з того ж
  // списку, який щойно показали людині. Повторний запит у банк тут коштував
  // би 429 на рівному місці, а збрехати цим полем можна лише собі: нижче воно
  // однаково звіряється з валютою рахунку гаманця.
  const currency = normalizeDenomination(bankAccount?.currency ?? req.body?.currency);
  const label = String(bankAccount?.label ?? req.body?.label ?? 'monobank').trim().slice(0, 60);

  const walletCurrency = normalizeDenomination(walletAccount.primaryCurrency);
  if (currency !== walletCurrency) {
    res.status(409).json({
      error: 'bank account currency does not match the wallet account',
      code: 'CURRENCY_MISMATCH',
      message: `Картка веде облік у ${currency}, а рахунок «${walletAccount.name}» — у ${walletCurrency}.`,
    });
    return;
  }

  const existing = await db.get(
    `SELECT webhook_token AS webhookToken FROM bank_links
     WHERE user_id = ? AND provider = 'monobank' AND webhook_token != ''
     LIMIT 1`,
    [userId],
  );
  // Вебхук у monobank один на клієнта, не на картку: усі привʼязки однієї
  // людини мають ділити одну адресу, інакше друга картка перезаписала б першу.
  const webhookToken = existing?.webhookToken ? String(existing.webhookToken) : createBankWebhookToken();
  const webhookUrl = buildBankWebhookUrl(req, 'monobank', webhookToken);
  if (!webhookUrl) {
    res.status(500).json({ error: 'cannot build webhook url', code: 'NO_PUBLIC_HOST' });
    return;
  }

  const now = new Date().toISOString();
  const previous = await db.get(
    `SELECT 1 FROM bank_links WHERE user_id = ? AND provider = 'monobank' AND bank_account_id = ? LIMIT 1`,
    [userId, bankAccountId],
  );
  await db.run(
    `INSERT INTO bank_links (user_id, provider, bank_account_id, account_key, currency, label, token, webhook_token, created_at, updated_at)
     VALUES (?, 'monobank', ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id, provider, bank_account_id) DO UPDATE SET
       account_key = excluded.account_key,
       currency = excluded.currency,
       label = excluded.label,
       token = excluded.token,
       webhook_token = excluded.webhook_token,
       updated_at = excluded.updated_at`,
    [userId, bankAccountId, accountKey, currency, label, token, webhookToken, now, now],
  );

  try {
    await setMonobankWebhook(token, webhookUrl);
  } catch (error) {
    if (!previous) {
      await db.run(
        `DELETE FROM bank_links WHERE user_id = ? AND provider = 'monobank' AND bank_account_id = ?`,
        [userId, bankAccountId],
      );
    }
    if (sendMonobankError(res, error)) return;
    throw error;
  }

  res.status(201).json({ links: await listBankLinks(userId) });
});

app.delete('/api/bank/monobank/links/:bankAccountId', async (req, res) => {
  const userId = req.authUserId;
  const bankAccountId = String(req.params?.bankAccountId ?? '').trim();
  const row = await db.get(
    `SELECT token FROM bank_links WHERE user_id = ? AND provider = 'monobank' AND bank_account_id = ? LIMIT 1`,
    [userId, bankAccountId],
  );
  if (!row) {
    res.status(404).json({ error: 'Link not found' });
    return;
  }
  await db.run(
    `DELETE FROM bank_links WHERE user_id = ? AND provider = 'monobank' AND bank_account_id = ?`,
    [userId, bankAccountId],
  );
  await releaseMonobankWebhookIfUnused(userId, row.token);

  res.json({ links: await listBankLinks(userId) });
});

/**
 * Зняти вебхук monobank, коли привʼязаних карток не лишилося.
 *
 * Поки лишилася хоч одна, вебхук потрібен: він один на всіх. Знімаємо його
 * тільки разом з останньою — і коли людина відключає картку сама, і коли
 * видаляє рахунок, до якого картка була привʼязана.
 */
async function releaseMonobankWebhookIfUnused(userId, token) {
  if (!token) return;
  const remaining = await db.get(
    `SELECT 1 FROM bank_links WHERE user_id = ? AND provider = 'monobank' LIMIT 1`,
    [userId],
  );
  if (remaining) return;
  try {
    await setMonobankWebhook(String(token), '');
  } catch (error) {
    // Привʼязки вже немає, і операції з цієї картки тепер нікуди не ляжуть
    // (маршрут не знайде рядка). Невимкнений у банку вебхук — незручність
    // у їхньому кабінеті, а не привід не дати людині відключитися.
    console.warn('[bank] не вдалося зняти вебхук monobank:', error?.message || error);
  }
}

app.get('/api/planner/automation', async (req, res) => {
  const userId = req.authUserId;
  await ensurePlannerUserSettings(db, userId);
  const row = await db.get(
    'SELECT automation_token FROM planner_user_settings WHERE user_id = ? LIMIT 1',
    [userId]
  );
  const token = String(row?.automation_token ?? '');
  res.json({
    token,
    ...buildAutomationUrls(req, token),
  });
});

app.post('/api/planner/automation/rotate-token', async (req, res) => {
  const userId = req.authUserId;
  await ensurePlannerUserSettings(db, userId);
  const token = createAutomationToken();
  await db.run(
    `UPDATE planner_user_settings SET automation_token = ?, updated_at = ? WHERE user_id = ?`,
    [token, new Date().toISOString(), userId]
  );
  res.json({
    token,
    ...buildAutomationUrls(req, token),
  });
});

/*
 * `PUT /api/planner/:day` більше немає.
 *
 * Це був другий шлях запису зміни — той, яким користувався календар, доки
 * писав у рядок дня. Саме через нього зміна, заведена руками, і зміна з бота
 * опинялися в різних таблицях, а читання показувало щось одне. Тепер зміну
 * створює лише `POST /api/planner/:day/shifts`, а рядок дня перераховується
 * з неї (`syncPlannerDayFromEntries`).
 */

const normalizeShiftTemplateKey = (name, symbol, currency) =>
  `${String(name).trim().toLowerCase()}::${String(symbol).trim().toLowerCase()}::${currency === 'PLN' ? 'PLN' : 'UAH'}`;

app.get('/api/planner/shift-templates', async (req, res) => {
  const userId = req.authUserId;
  const rows = await db.all(
    `SELECT id, name, symbol, is_full_day, start_time, end_time, worked_hours, salary_rate, salary_amount, currency, updated_at
     FROM planner_shift_templates
     WHERE user_id = ?
     ORDER BY updated_at DESC`
    ,
    [userId]
  );
  res.json(
    rows.map((row) => ({
      id: row.id,
      name: row.name ?? '',
      symbol: row.symbol ?? '',
      isFullDay: Boolean(row.is_full_day),
      startTime: row.start_time ?? '09:00',
      endTime: row.end_time ?? '17:00',
      workedHours: Number(row.worked_hours) || 0,
      salaryRate: Number(row.salary_rate) || 0,
      salaryAmount: Number(row.salary_amount) || 0,
      salaryCurrency: normalizeCurrency(row.currency) === 'PLN' ? 'PLN' : 'UAH',
      updatedAt: row.updated_at,
    }))
  );
});

app.post('/api/planner/shift-templates', async (req, res) => {
  const userId = req.authUserId;
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  const symbol = typeof req.body.symbol === 'string' ? req.body.symbol.trim() : '';
  if (!name && !symbol) {
    res.status(400).json({ error: 'name or symbol required' });
    return;
  }
  const isFullDay = Boolean(req.body.isFullDay);
  const startTime = typeof req.body.startTime === 'string' && /^\d{2}:\d{2}$/.test(req.body.startTime) ? req.body.startTime : '09:00';
  const endTime = typeof req.body.endTime === 'string' && /^\d{2}:\d{2}$/.test(req.body.endTime) ? req.body.endTime : '17:00';
  let workedHours = Number(req.body.workedHours);
  if (!Number.isFinite(workedHours) || workedHours < 0) workedHours = isFullDay ? 8 : 0;
  const salaryRate = Number.isFinite(Number(req.body.salaryRate)) ? Math.max(0, Number(req.body.salaryRate)) : 0;
  const salaryAmount = Number.isFinite(Number(req.body.salaryAmount)) ? Math.max(0, Number(req.body.salaryAmount)) : 0;
  const salaryCurrency = req.body.salaryCurrency === 'PLN' ? 'PLN' : 'UAH';

  const normalized_key = normalizeShiftTemplateKey(name, symbol, salaryCurrency);
  const normalizedKeyScoped = scopedTemplateKey(userId, normalized_key);
  const now = new Date().toISOString();
  const existing = await db.get('SELECT id FROM planner_shift_templates WHERE user_id = ? AND normalized_key = ?', [userId, normalizedKeyScoped]);

  // Створення не перезаписує наявне.
  //
  // Раніше цей маршрут був upsert-ом за ключем: «новий» шаблон із зайнятою
  // назвою мовчки затирав старий. У списку кількість не мінялася, тож людина
  // бачила той самий рядок і не здогадувалася, що в нього щойно поїхали ставка
  // й час. Правити шаблон тепер є чим — це `PUT` за id.
  if (existing?.id) {
    res.status(409).json({
      error: 'a template with the same name, symbol and currency already exists',
      code: 'TEMPLATE_EXISTS',
      id: String(existing.id),
    });
    return;
  }

  const id = uuidv4();
  await db.run(
    `INSERT INTO planner_shift_templates
      (id, user_id, normalized_key, name, symbol, is_full_day, start_time, end_time, worked_hours, salary_rate, salary_amount, currency, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, userId, normalizedKeyScoped, name, symbol, isFullDay ? 1 : 0, startTime, endTime, workedHours, salaryRate, salaryAmount, salaryCurrency, now, now]
  );

  res.json({
    id,
    name,
    symbol,
    isFullDay,
    startTime,
    endTime,
    workedHours,
    salaryRate,
    salaryAmount,
    salaryCurrency,
    updatedAt: now,
  });
});

/**
 * Правка шаблону.
 *
 * Досі правити шаблон було нічим, і це не недогляд у клієнті: `POST` шукає
 * шаблон за ключем «назва + символ + валюта» й оновлює знайдений. Отже
 * перейменувати шаблон було неможливо в принципі — інша назва означала інший
 * ключ, тобто **новий** шаблон, а старий лишався поруч. Люди накопичували
 * «Денна», «Денна 2», «денна» й видаляли їх вручну.
 *
 * Тут шаблон знаходиться за id, тож назва — звичайне поле. Ключ перераховується
 * й перевіряється: два шаблони з однаковою назвою, символом і валютою
 * нерозрізненні у списку, і мовчки злити їх гірше, ніж сказати про це.
 *
 * Поля тривалості й грошей проходять ту саму перевірку, що й у зміни
 * (`normalizeShiftInput`): шаблон із 830 годинами створив би рівно ту саму
 * помилку, тільки багато разів.
 */
app.put('/api/planner/shift-templates/:id', async (req, res) => {
  const userId = req.authUserId;
  const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!id) {
    res.status(400).json({ error: 'invalid id' });
    return;
  }
  const current = await db.get(
    `SELECT id, name, symbol, is_full_day, start_time, end_time, worked_hours,
            salary_rate, salary_amount, currency
     FROM planner_shift_templates
     WHERE user_id = ? AND id = ?
     LIMIT 1`,
    [userId, id],
  );
  if (!current?.id) {
    res.status(404).json({ error: 'not found' });
    return;
  }

  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const name = typeof body.name === 'string' ? body.name.trim() : String(current.name ?? '');
  const symbol = typeof body.symbol === 'string' ? body.symbol.trim() : String(current.symbol ?? '');
  if (!name && !symbol) {
    res.status(400).json({ error: 'name or symbol required', code: 'EMPTY_TEMPLATE' });
    return;
  }

  const normalized = normalizeShiftInput({
    body,
    // Шаблон зберігає ставку ставкою: суму з неї рахує вже конкретна зміна,
    // коли стане відомо, скільки годин вона насправді триває.
    deriveAmount: false,
    current: {
      mode: current.is_full_day ? 'hours' : 'range',
      startTime: String(current.start_time ?? ''),
      endTime: String(current.end_time ?? ''),
      workedHours: Number(current.worked_hours) || 0,
      salaryRate: Number(current.salary_rate) || 0,
      salaryAmount: Number(current.salary_amount) || 0,
      salaryCurrency: normalizeCurrency(current.currency) === 'PLN' ? 'PLN' : 'UAH',
      note: '',
    },
  });
  if (!normalized.ok) {
    res.status(400).json({ error: normalized.error, code: normalized.code });
    return;
  }

  const nextKey = scopedTemplateKey(
    userId,
    normalizeShiftTemplateKey(name, symbol, normalized.value.salaryCurrency),
  );
  const clash = await db.get(
    'SELECT id FROM planner_shift_templates WHERE user_id = ? AND normalized_key = ? AND id != ? LIMIT 1',
    [userId, nextKey, id],
  );
  if (clash?.id) {
    res.status(409).json({
      error: 'a template with the same name, symbol and currency already exists',
      code: 'TEMPLATE_EXISTS',
    });
    return;
  }

  // Шаблон «на весь день» — це той, у якого немає часу, а є тривалість. Та сама
  // різниця, що й у зміни, лише названа старою колонкою.
  const isFullDay = normalized.value.mode === 'hours';
  const now = new Date().toISOString();
  await db.run(
    `UPDATE planner_shift_templates SET
       normalized_key = ?, name = ?, symbol = ?, is_full_day = ?, start_time = ?, end_time = ?,
       worked_hours = ?, salary_rate = ?, salary_amount = ?, currency = ?, updated_at = ?
     WHERE user_id = ? AND id = ?`,
    [
      nextKey,
      name,
      symbol,
      isFullDay ? 1 : 0,
      isFullDay ? '' : normalized.value.startTime,
      isFullDay ? '' : normalized.value.endTime,
      normalized.value.workedHours,
      normalized.value.salaryRate,
      normalized.value.salaryAmount,
      normalized.value.salaryCurrency,
      now,
      userId,
      id,
    ],
  );

  res.json({
    id,
    name,
    symbol,
    isFullDay,
    startTime: isFullDay ? '' : normalized.value.startTime,
    endTime: isFullDay ? '' : normalized.value.endTime,
    workedHours: normalized.value.workedHours,
    salaryRate: normalized.value.salaryRate,
    salaryAmount: normalized.value.salaryAmount,
    salaryCurrency: normalized.value.salaryCurrency,
    updatedAt: now,
  });
});


app.delete('/api/planner/shift-templates/:id', async (req, res) => {
  const userId = req.authUserId;
  const id = typeof req.params.id === 'string' ? req.params.id.trim() : '';
  if (!id) {
    res.status(400).json({ error: 'invalid id' });
    return;
  }
  const result = await db.run('DELETE FROM planner_shift_templates WHERE user_id = ? AND id = ?', [userId, id]);
  if (!result.changes) {
    res.status(404).json({ error: 'not found' });
    return;
  }
  await db.run(
    `UPDATE planner_user_settings SET default_shift_template_id = NULL, updated_at = ?
     WHERE user_id = ? AND default_shift_template_id = ?`,
    [new Date().toISOString(), userId, id]
  );
  res.status(204).end();
});

app.get('/api/planner/active-shift', async (req, res) => {
  const userId = req.authUserId;
  const active = await db.get(
    'SELECT started_at, started_day, template_id, salary_rate, salary_amount, salary_currency, shift_note FROM bot_active_shifts WHERE user_id = ? LIMIT 1',
    [userId]
  );
  if (!active) {
    res.json(null);
    return;
  }
  res.json({
    startedAt: active.started_at,
    startedDay: active.started_day,
    templateId: active.template_id,
    salaryRate: active.salary_rate,
    salaryAmount: active.salary_amount,
    salaryCurrency: active.salary_currency,
    shiftNote: active.shift_note
  });
});

app.post('/api/planner/active-shift/start', async (req, res) => {
  const userId = req.authUserId;
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const { templateId, startedAt, startedDay } = body;
  const now = new Date().toISOString();
  const userTimeZone = await getUserTimeZone(db, userId);
  const startIso = normalizeClientShiftStartIso(typeof startedAt === 'string' ? startedAt : '', now, userTimeZone);
  const startDayLocal =
    (typeof startedDay === 'string' && startedDay.trim()) ||
    dayFromIsoInZone(startIso, userTimeZone) ||
    startIso.slice(0, 10);
  const result = await startActiveShiftForUser(db, userId, {
    templateId: typeof templateId === 'string' && templateId.trim() ? templateId.trim() : null,
    startedAt: startIso,
    startedDay: startDayLocal,
    userTimeZone,
  });
  if (!result.ok) {
    if (result.code === 'ALREADY_ACTIVE') {
      res.status(400).json({ error: 'Shift already active' });
      return;
    }
    if (result.code === 'TEMPLATE_NOT_FOUND') {
      res.status(404).json({ error: 'Template not found' });
      return;
    }
    res.status(400).json({ error: 'Could not start shift' });
    return;
  }
  res.json({ success: true });
});

app.post('/api/planner/active-shift/end', async (req, res) => {
  const userId = req.authUserId;
  const active = await db.get(
    'SELECT started_at, started_day, template_id, salary_rate, salary_amount, salary_currency, shift_note FROM bot_active_shifts WHERE user_id = ? LIMIT 1',
    [userId]
  );
  if (!active) {
    res.status(400).json({ error: 'No active shift' });
    return;
  }
  const userTimeZone = await getUserTimeZone(db, userId);
  const startedMs = shiftStartedAtToUtcMs(active.started_at, userTimeZone);
  if (!Number.isFinite(startedMs)) {
    res.status(400).json({ error: 'Invalid shift start timestamp' });
    return;
  }
  const deleteActive = await db.run(
    'DELETE FROM bot_active_shifts WHERE user_id = ? AND started_at = ?',
    [userId, active.started_at]
  );
  if (!deleteActive?.changes) {
    res.status(409).json({ error: 'Shift already ended' });
    return;
  }

  const now = new Date();
  const diffHours = Math.max(0, (now.getTime() - startedMs) / (1000 * 60 * 60));
  const roundedHours = Number(diffHours.toFixed(2));
  const day = String(active.started_day || dayFromIsoInZone(active.started_at, userTimeZone) || active.started_at.slice(0, 10));
  const shiftSalaryRate = Number(active.salary_rate) || 0;
  const shiftSalaryAmount = Number(active.salary_amount) || 0;
  const shiftSalaryCurrency = normalizeCurrency(active.salary_currency) === 'PLN' ? 'PLN' : 'UAH';
  const baseNote = String(active.shift_note ?? '').trim();
  let salaryAmount = shiftSalaryAmount;
  if (salaryAmount <= 0 && shiftSalaryRate > 0 && roundedHours > 0) {
    salaryAmount = Number((shiftSalaryRate * roundedHours).toFixed(2));
  }
  const entryNote = baseNote || buildBotShiftNote(active.started_at, now.toISOString(), userTimeZone);
  const nowIso = now.toISOString();
  await insertFinishedShiftEntry(
    db,
    userId,
    day,
    {
      startedAt: String(active.started_at),
      endedAt: nowIso,
      workedHours: roundedHours,
      salaryRate: shiftSalaryRate,
      salaryAmount,
      salaryCurrency: shiftSalaryCurrency,
      note: entryNote,
      templateId: active.template_id ? String(active.template_id) : null,
    },
    userTimeZone,
  );

  const dayTotals = await db.get(
    `SELECT COALESCE(SUM(worked_hours), 0) AS total_hours
     FROM planner_shift_entries
     WHERE user_id = ? AND day = ?`,
    [userId, day]
  );
  res.json({ success: true, roundedHours, totalHours: Number(dayTotals?.total_hours) || roundedHours, day });
});

app.delete('/api/me', authMiddleware, async (req, res) => {
  const userId = req.authUserId;
  // Перелік таблиць живе в `user-tables.js`: там його звіряє зі схемою тест,
  // який падає, щойно зʼявиться таблиця з `user_id`, якої в списку немає.
  await withTransaction(db, (tx) => deleteUserData(tx, userId));
  res.status(204).end();
});

/**
 * Останній обробник помилок.
 *
 * Назовні йде тільки те, що хтось свідомо вирішив показати: `err.publicResponse`
 * для своїх відмов і кілька відомих помилок розбору тіла. Усе інше — рівно
 * `INTERNAL_ERROR`. Раніше сюди їхав `err.message`, а це текст, який пише не
 * застосунок, а SQLite і файлова система: імена таблиць, шляхи, іноді уривок
 * запиту. Для клієнта в цьому немає жодної користі — виправити він однаково
 * нічого не може, — а для чужого це безкоштовна карта нутрощів.
 *
 * Справжня помилка при цьому не зникає: вона йде в лог сервера цілком.
 */
app.use((err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }

  // Навмисно не `err.expose`: цим іменем користується http-errors, і будь-яка
  // 4xx з body-parser потрапляла б сюди з порожніми значеннями за замовчуванням.
  if (err?.publicResponse) {
    const { status = 400, code = 'BAD_REQUEST', error = 'Bad request' } = err.publicResponse;
    res.status(status).json({ error, code });
    return;
  }

  // Тіло не пройшло розбір: у цих випадках причина в самому запиті, і сказати
  // її корисно — інакше «занадто великий файл» виглядає як падіння сервера.
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ error: 'Request body too large', code: 'PAYLOAD_TOO_LARGE' });
    return;
  }
  if (err?.type === 'entity.parse.failed' || err?.type === 'entity.verify.failed') {
    res.status(400).json({ error: 'Malformed JSON body', code: 'INVALID_JSON' });
    return;
  }

  console.error('[api] unhandled error', req?.method, req?.path, err);
  res.status(500).json({ error: 'Internal server error', code: 'INTERNAL_ERROR' });
});

// Serve index.html for any other requests (SPA fallback)
app.use((req, res) => {
  res.sendFile(path.join(__dirname, '../dist/index.html'));
});

/**
 * Числа, специфічні для ролі. Збираються на момент запиту, а не накопичуються:
 * усе, що тут є, уже живе в памʼяті процесу або дістається одним запитом.
 */
const collectMetrics = async () => {
  const out = {};

  if (RUNS_API) {
    // Лічильники запитів має сенс показувати лише там, де є запити: у
    // бот-процесі вони завжди нульові й лише засмічували б відповідь.
    out.requests = requestMetrics.snapshot();
    out.rateLimiter = {
      ipBuckets: ipRateLimit.limiter.size(),
      userBuckets: userRateLimit.limiter.size(),
    };
  }

  if (RUNS_BOT) {
    out.telegramQueue = {
      total: telegramQueue.size(),
      interactive: telegramQueue.sizeOf('interactive'),
      bulk: telegramQueue.sizeOf('bulk'),
    };
    out.reportRender = reportRenderPool ? reportRenderPool.stats() : null;
    // Розмови, що не дійшли до кінця. Ці мапи колись росли до перезапуску —
    // тепер у них є строк життя, і саме тут видно, чи він працює.
    out.pending = {
      transactions: pendingTransactions.size(),
      shiftStarts: pendingShiftStarts.size(),
      smartTransactions: pendingSmartTransactions.size(),
    };
    try {
      out.reportQueue = await reportQueueStats(db);
    } catch {
      out.reportQueue = null;
    }
  }

  // Квоти цікаві обом ролям: скан чека витрачається в API, розпізнавання в боті.
  try {
    out.quotas = await quotaStats(db);
  } catch {
    out.quotas = null;
  }

  try {
    out.outboxDepth = await outboxDepth(db);
  } catch {
    out.outboxDepth = null;
  }
  return out;
};

const health = createHealthHandlers({ db, role: DENGA_ROLE, collect: collectMetrics });
healthHandlers = health;

/**
 * Бот-процес HTTP не піднімає, тож його стан інакше не побачити — а саме там
 * найцікавіше: черга Telegram, пул рендеру, глибина outbox. Маленький сервер
 * лише для цього, **тільки на 127.0.0.1**: назовні його видно бути не має.
 */
const BOT_HEALTH_PORT = Number(process.env.BOT_HEALTH_PORT) || 3011;
const botHealthServer = RUNS_BOT && !RUNS_API
  ? (() => {
      const healthApp = express();
      healthApp.get('/healthz', health.healthz);
      healthApp.get('/metrics', health.metrics);
      const server = healthApp.listen(BOT_HEALTH_PORT, '127.0.0.1', () =>
        console.log(`[bot] стан на http://127.0.0.1:${BOT_HEALTH_PORT}/healthz`),
      );
      // Порт може виявитися зайнятим: на сервері живуть і інші застосунки.
      // Це не привід валити бота — сторінка стану корисна, але не критична, а
      // без цього обробника помилка `listen` лишається неперехопленою й гасить
      // весь процес разом із опитуванням Telegram.
      server.on('error', (error) => {
        console.error(
          `[bot] сторінка стану не піднялася на ${BOT_HEALTH_PORT}: ${error.message}. ` +
            'Задайте вільний BOT_HEALTH_PORT. Бот працює далі.',
        );
      });
      return server;
    })()
  : null;

const httpServer = RUNS_API
  ? app.listen(port, '0.0.0.0', () => {
      console.log(`[${DENGA_ROLE}] server running at http://0.0.0.0:${port}`);
      // Прогріваємо ціни одразу: інакше перший після деплою відкритий гаманець
      // застає порожній кеш і показує крипту без гривневого еквівалента.
      void fetchCryptoUsdPrices();
    })
  : null;

if (!RUNS_API) console.log(`[${DENGA_ROLE}] процес без HTTP: лише бот і планувальники`);

// pm2 restart = SIGTERM, а далі SIGKILL через kill_timeout. Без цього база
// закривалася разом із процесом і -wal ріс від деплою до деплою.
installGracefulShutdown({ server: httpServer ?? botHealthServer, db, bot, budgetMs: shutdownBudgetMs });

/**
 * Для тестів: маршрути стають досяжними без піднімання бота й планувальників —
 * досить `DENGA_ROLE=api` і бази в памʼяті.
 */
export { app, db, httpServer, DENGA_ROLE };
