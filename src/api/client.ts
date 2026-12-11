import type { TelegramWindow } from '../types/telegram';

const API_URL = import.meta.env.VITE_API_URL ?? '';
const DEV_AUTH_BYPASS = import.meta.env.DEV;

const getTelegramInitData = (): string => {
  const tgWindow = window as Window & TelegramWindow;
  return tgWindow.Telegram?.WebApp?.initData ?? '';
};

const buildHeaders = (headers?: HeadersInit): Headers => {
  const out = new Headers(headers ?? {});
  const initData = getTelegramInitData();
  if (initData) out.set('x-telegram-init-data', initData);
  if (!initData && DEV_AUTH_BYPASS) out.set('x-telegram-init-data', 'dev-bypass');
  return out;
};

export const apiUrl = (path: string): string => `${API_URL}${path}`;

export const apiFetch = (path: string, init?: RequestInit): Promise<Response> =>
  fetch(apiUrl(path), {
    ...init,
    headers: buildHeaders(init?.headers),
  });

export type ReportSettings = {
  autoWeekly: boolean;
  autoMonthly: boolean;
  reportCurrency: 'UAH' | 'PLN' | 'USD';
  sendTime: string;
};

export type PlannerSettings = {
  /** null = ask each time; "none" = start without template; otherwise template id */
  defaultShiftTemplateId: string | null;
};

export type PlannerAutomation = {
  token: string;
  startUrl: string;
  endUrl: string;
  /** Категорії для списку вибору в ярлику на телефоні. */
  categoriesUrl: string;
  /** Рахунки для списку вибору в ярлику на телефоні. */
  accountsUrl: string;
  /** Валюти для необовʼязкового вибору в ярлику: без нього рахує валюта за замовчуванням. */
  currenciesUrl: string;
  /** Збереження однієї витрати з ярлика. */
  transactionUrl: string;
};

export type ReminderKind =
  | 'daily'
  | 'subscriptions'
  | 'inactivity'
  | 'shift_evening_before'
  | 'shift_unclosed'
  | 'fx_change';

export type Reminder = {
  id: string;
  kind: ReminderKind;
  title: string;
  enabled: boolean;
  timeHHMM: string;
  leadDays: number;
};

export type CategoryBudget = {
  categoryId: string;
  monthlyLimit: number;
  currency: 'UAH' | 'PLN' | 'USD';
};

/** Скільки символів приймає сервер; клієнт мусить знати те саме число. */
export const FEEDBACK_MAX_LENGTH = 2000;

export type FeedbackReport = {
  text: string;
  /** Маршрут, з якого писали. */
  screen?: string;
  /** Текст помилки, коли лист іде з екрана падіння. */
  error?: string;
  /** Знімок екрана, вже стиснутий, у base64 без префікса `data:`. */
  image?: string;
};

/**
 * Причина відмови, а не сам текст: підписи живуть у словнику, і англійського
 * повідомлення від сервера людині показувати нема за що.
 */
export type FeedbackResult =
  | { ok: true }
  | { ok: false; reason: 'rate_limited' | 'not_configured' | 'image_rejected' | 'failed' };

/**
 * Технічний контекст збирається тут, а не на кожному місці виклику: автор
 * листа його не напише, а без нього «не працює» не полагодити.
 */
export const sendFeedback = async (report: FeedbackReport): Promise<FeedbackResult> => {
  const tg = (window as Window & TelegramWindow).Telegram?.WebApp;
  const res = await apiFetch('/api/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: report.text,
      screen: report.screen,
      error: report.error,
      image: report.image,
      appVersion: import.meta.env.VITE_APP_VERSION,
      platform: tg?.platform,
      tgVersion: tg?.version,
    }),
  }).catch(() => null);

  if (!res) return { ok: false, reason: 'failed' };
  if (res.ok) return { ok: true };
  if (res.status === 429) return { ok: false, reason: 'rate_limited' };
  if (res.status === 503) return { ok: false, reason: 'not_configured' };
  // Стиснення на клієнті тримає знімок далеко під стелею сервера, тож сюди
  // потрапляє хіба що зіпсований файл — але мовчки губити його не можна.
  if (res.status === 400 && report.image) return { ok: false, reason: 'image_rejected' };
  return { ok: false, reason: 'failed' };
};

export const getReportSettings = async (): Promise<ReportSettings> => {
  const res = await apiFetch('/api/reports/settings');
  if (!res.ok) throw new Error('failed to load report settings');
  return res.json();
};

export const getPlannerSettings = async (): Promise<PlannerSettings> => {
  const res = await apiFetch('/api/planner/settings');
  if (!res.ok) throw new Error('failed to load planner settings');
  return res.json();
};

export const getPlannerAutomation = async (): Promise<PlannerAutomation> => {
  const res = await apiFetch('/api/planner/automation');
  if (!res.ok) throw new Error('failed to load planner automation');
  return res.json();
};

export const rotatePlannerAutomationToken = async (): Promise<PlannerAutomation> => {
  const res = await apiFetch('/api/planner/automation/rotate-token', { method: 'POST' });
  if (!res.ok) throw new Error('failed to rotate automation token');
  return res.json();
};

/** Прив'язана картка банку: її рухи самі лягають в облік. */
export type BankLink = {
  provider: string;
  bankAccountId: string;
  accountKey: string;
  accountName: string | null;
  currency: string;
  label: string;
  updatedAt: string;
};

export type MonobankAccountOption = {
  id: string;
  kind: 'account' | 'jar';
  label: string;
  currency: string | null;
  balance: number | null;
  /** Гаманець рахує баланси не в кожній валюті — решту показуємо, але не даємо звʼязати. */
  supported: boolean;
};

/**
 * Помилки банку — єдині в застосунку, які треба показати словами: «не той
 * токен» і «банк не відповів» вимагають різних дій від людини. Сервер шле
 * готовий текст у `message`, тож тут його лише дістаємо.
 */
const bankError = async (res: Response, fallback: string): Promise<Error> => {
  try {
    const body = await res.json();
    return new Error(String(body?.message || body?.error || fallback));
  } catch {
    return new Error(fallback);
  }
};

export const getBankLinks = async (): Promise<BankLink[]> => {
  const res = await apiFetch('/api/bank/links');
  if (!res.ok) throw new Error('failed to load bank links');
  return (await res.json()).links ?? [];
};

export const fetchMonobankAccounts = async (token: string): Promise<MonobankAccountOption[]> => {
  const res = await apiFetch('/api/bank/monobank/accounts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  if (!res.ok) throw await bankError(res, 'failed to load monobank accounts');
  return (await res.json()).accounts ?? [];
};

export const linkMonobankAccount = async (payload: {
  token: string;
  bankAccountId: string;
  accountKey: string;
  currency: string | null;
  label: string;
}): Promise<BankLink[]> => {
  const res = await apiFetch('/api/bank/monobank/link', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await bankError(res, 'failed to link monobank account');
  return (await res.json()).links ?? [];
};

export const unlinkMonobankAccount = async (bankAccountId: string): Promise<BankLink[]> => {
  const res = await apiFetch(`/api/bank/monobank/links/${encodeURIComponent(bankAccountId)}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw await bankError(res, 'failed to unlink monobank account');
  return (await res.json()).links ?? [];
};

/** Чого людина навчила бота: «цей магазин — ця категорія». */
export type MerchantRule = {
  merchantKey: string;
  /** Назва так, як її передав банк; `null`, коли прикладу вже не лишилось. */
  label: string | null;
  categoryId: string;
  categoryName: string | null;
  updatedAt: string;
};

export const getMerchantRules = async (): Promise<MerchantRule[]> => {
  const res = await apiFetch('/api/bank/merchant-rules');
  if (!res.ok) throw new Error('failed to load merchant rules');
  return (await res.json()).rules ?? [];
};

export const updateMerchantRule = async (merchantKey: string, categoryId: string): Promise<MerchantRule[]> => {
  const res = await apiFetch(`/api/bank/merchant-rules/${encodeURIComponent(merchantKey)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ categoryId }),
  });
  if (!res.ok) throw new Error('failed to update merchant rule');
  return (await res.json()).rules ?? [];
};

export const deleteMerchantRule = async (merchantKey: string): Promise<MerchantRule[]> => {
  const res = await apiFetch(`/api/bank/merchant-rules/${encodeURIComponent(merchantKey)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('failed to delete merchant rule');
  return (await res.json()).rules ?? [];
};

export const updatePlannerSettings = async (
  patch: Partial<PlannerSettings>
): Promise<PlannerSettings> => {
  const res = await apiFetch('/api/planner/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    let detail = '';
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) detail = `: ${body.error}`;
    } catch {
      /* ignore */
    }
    throw new Error(`failed to update planner settings${detail}`);
  }
  return res.json();
};

export const updateReportSettings = async (patch: Partial<ReportSettings>): Promise<ReportSettings> => {
  const res = await apiFetch('/api/reports/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error('failed to update report settings');
  return res.json();
};

export const getReminders = async (): Promise<Reminder[]> => {
  const res = await apiFetch('/api/reminders');
  if (!res.ok) throw new Error('failed to load reminders');
  return res.json();
};

export const updateReminder = async (id: string, patch: Partial<Reminder>): Promise<Reminder> => {
  const res = await apiFetch(`/api/reminders/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error('failed to update reminder');
  return res.json();
};

export const getBudgets = async (): Promise<CategoryBudget[]> => {
  const res = await apiFetch('/api/budgets');
  if (!res.ok) throw new Error('failed to load budgets');
  return res.json();
};

export const setBudget = async (
  categoryId: string,
  monthlyLimit: number,
  currency: CategoryBudget['currency']
): Promise<CategoryBudget> => {
  const res = await apiFetch(`/api/budgets/${encodeURIComponent(categoryId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ monthlyLimit, currency }),
  });
  if (!res.ok) throw new Error('failed to save budget');
  return res.json();
};

export const deleteBudget = async (categoryId: string): Promise<void> => {
  const res = await apiFetch(`/api/budgets/${encodeURIComponent(categoryId)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('failed to delete budget');
};

export type ExpenseTemplatePayload = {
  id?: string;
  name: string;
  type: 'income' | 'expense';
  amount?: number;
  currency: string;
  categoryId: string;
  note?: string;
  account?: string;
};

export type ExpenseTemplateDto = {
  id: string;
  name: string;
  type: 'income' | 'expense';
  amount?: number;
  currency: string;
  categoryId: string;
  note?: string;
  account?: string;
};

export const getExpenseTemplates = async (): Promise<ExpenseTemplateDto[]> => {
  const res = await apiFetch('/api/expense-templates');
  if (!res.ok) throw new Error('failed to load templates');
  return res.json();
};

export const createExpenseTemplate = async (
  body: ExpenseTemplatePayload
): Promise<ExpenseTemplateDto> => {
  const res = await apiFetch('/api/expense-templates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = new Error('failed to create template') as Error & { code?: string };
    try {
      const j = (await res.json()) as { code?: string };
      if (typeof j?.code === 'string') err.code = j.code;
    } catch {
      /* ignore */
    }
    throw err;
  }
  return res.json();
};

export const deleteExpenseTemplate = async (id: string): Promise<void> => {
  const res = await apiFetch(`/api/expense-templates/${encodeURIComponent(id)}`, { method: 'DELETE' });
  // A template already gone on the server is the state the caller wanted.
  if (!res.ok && res.status !== 404) throw new Error('failed to delete template');
};

export type GoalCurrency = 'UAH' | 'PLN' | 'USD';
export type GoalType = 'savings' | 'income';

export type Goal = {
  id: string;
  name: string;
  type: GoalType;
  /** Рахунок цілі в гаманці: його баланс і є прогресом. */
  accountKey: string | null;
  targetAmount: number;
  /** Стартовий прогрес: гроші, вже зароблені/відкладені до створення цілі. Не транзакція. */
  baselineAmount: number;
  saved: number;
  contributionsCount: number;
  currency: GoalCurrency;
  deadline: string | null;
  icon: string;
  color: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
};

export type GoalContribution = {
  id: string;
  goalId: string;
  /** Сума в тій валюті, в якій її внесено — може відрізнятись від валюти цілі. */
  amount: number;
  currency: GoalCurrency;
  /** Сума, конвертована у валюту цілі за поточним курсом. */
  convertedAmount: number;
  /** Довільний тег джерела доходу (наприклад "AI automation"). */
  source?: string | null;
  date: string;
  note: string;
  createdAt: string;
  /** Якщо внесок списався з рахунку — id транзакції-витрати */
  transactionId?: string | null;
};

export const getGoals = async (): Promise<Goal[]> => {
  const res = await apiFetch('/api/goals');
  if (!res.ok) throw new Error('failed to load goals');
  return res.json();
};

export const getGoal = async (id: string): Promise<Goal> => {
  const res = await apiFetch(`/api/goals/${encodeURIComponent(id)}`);
  if (!res.ok) throw new Error('failed to load goal');
  return res.json();
};

export const createGoal = async (body: {
  name: string;
  type?: GoalType;
  targetAmount: number;
  baselineAmount?: number;
  currency: GoalCurrency;
  deadline?: string | null;
  icon?: string;
  color?: string;
}): Promise<Goal> => {
  const res = await apiFetch('/api/goals', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = new Error('failed to create goal') as Error & { code?: string };
    try {
      const j = (await res.json()) as { code?: string };
      if (typeof j?.code === 'string') err.code = j.code;
    } catch {
      /* ignore */
    }
    throw err;
  }
  return res.json();
};

export const updateGoal = async (
  id: string,
  patch: Partial<{
    name: string;
    type: GoalType;
    targetAmount: number;
    baselineAmount: number;
    currency: GoalCurrency;
    deadline: string | null;
    icon: string;
    color: string;
    archived: boolean;
  }>
): Promise<Goal> => {
  const res = await apiFetch(`/api/goals/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const err = new Error('failed to update goal') as Error & { code?: string };
    try {
      const j = (await res.json()) as { code?: string };
      if (typeof j?.code === 'string') err.code = j.code;
    } catch {
      /* ignore */
    }
    throw err;
  }
  return res.json();
};

export const deleteGoal = async (id: string): Promise<void> => {
  const res = await apiFetch(`/api/goals/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('failed to delete goal');
};

export const getContributions = async (goalId: string): Promise<GoalContribution[]> => {
  const res = await apiFetch(`/api/goals/${encodeURIComponent(goalId)}/contributions`);
  if (!res.ok) throw new Error('failed to load contributions');
  return res.json();
};

export const getContributionSources = async (): Promise<string[]> => {
  const res = await apiFetch('/api/goals/contribution-sources');
  if (!res.ok) return [];
  return res.json();
};

export const addContribution = async (
  goalId: string,
  body: {
    amount: number;
    date: string;
    note?: string;
    accountKey?: string | null;
    currency?: GoalCurrency;
    source?: string;
  }
): Promise<GoalContribution> => {
  const res = await apiFetch(`/api/goals/${encodeURIComponent(goalId)}/contributions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = new Error('failed to add contribution') as Error & { code?: string };
    try {
      const j = (await res.json()) as { code?: string };
      if (typeof j?.code === 'string') err.code = j.code;
    } catch {
      /* ignore */
    }
    throw err;
  }
  return res.json();
};

export const deleteContribution = async (goalId: string, contribId: string): Promise<void> => {
  const res = await apiFetch(
    `/api/goals/${encodeURIComponent(goalId)}/contributions/${encodeURIComponent(contribId)}`,
    { method: 'DELETE' }
  );
  if (!res.ok) throw new Error('failed to delete contribution');
};

export type CategoryType = 'income' | 'expense';

export type CustomCategoryDto = {
  id: string;
  type: CategoryType;
  name: string;
  icon: string;
  color: string;
  updatedAt?: string;
};

/**
 * What the user changed on top of a category: where it sits in the list, and —
 * for built-in ones, which have no row of their own — its name, icon and color.
 */
export type CategoryPref = {
  id: string;
  sortOrder: number;
  name: string | null;
  icon: string | null;
  color: string | null;
};

export const getCustomCategories = async (type: CategoryType): Promise<CustomCategoryDto[]> => {
  const res = await apiFetch(`/api/custom-categories?type=${type}`);
  if (!res.ok) throw new Error('failed to load custom categories');
  return res.json();
};

export const createCustomCategory = async (body: {
  type: CategoryType;
  name: string;
  icon: string;
  color: string;
}): Promise<CustomCategoryDto> => {
  const res = await apiFetch('/api/custom-categories', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('failed to create custom category');
  return res.json();
};

export const updateCustomCategory = async (
  id: string,
  body: { name: string; icon: string; color: string }
): Promise<CustomCategoryDto> => {
  const res = await apiFetch(`/api/custom-categories/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error('failed to update custom category');
  return res.json();
};

export const deleteCustomCategory = async (id: string): Promise<void> => {
  const res = await apiFetch(`/api/custom-categories/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('failed to delete custom category');
};

export type CategoryGuessSource = 'rule' | 'brand' | 'bank' | 'mcc' | 'content' | 'fallback';

/**
 * Категорія для витрати в цього торговця — той самий класифікатор, що
 * розкладає банківські покупки й чеки. `fallback` означає «нічого не відомо».
 */
export const guessCategory = async (
  merchant: string,
  type: CategoryType = 'expense',
): Promise<{ categoryId: string; source: CategoryGuessSource }> => {
  const params = new URLSearchParams({ merchant, type });
  const res = await apiFetch(`/api/categories/guess?${params.toString()}`);
  if (!res.ok) throw new Error('failed to guess category');
  return res.json();
};

export const getCategoryPrefs = async (type: CategoryType): Promise<CategoryPref[]> => {
  const res = await apiFetch(`/api/category-prefs?type=${type}`);
  if (!res.ok) throw new Error('failed to load category prefs');
  return res.json();
};

export const saveCategoryPrefs = async (
  type: CategoryType,
  items: Array<{ id: string; name?: string | null; icon?: string | null; color?: string | null }>
): Promise<CategoryPref[]> => {
  const res = await apiFetch('/api/category-prefs', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type, items }),
  });
  if (!res.ok) throw new Error('failed to save category prefs');
  return res.json();
};
