// js/schema.js
// أعمدة كل جدول متزامن — لازم تطابق supabase/schema.sql بالحرف.
// updated_at و created_at بيتحطوا من السيرفر، فمش بيتبعتوا في الدفع.

const COMMON = ['id', 'user_id', 'client_updated_at', 'deleted', 'device_id'];

export const COLUMNS = {
  categories: [...COMMON, 'kind', 'name', 'color', 'sort_order'],
  tasks: [...COMMON, 'title', 'notes', 'category_id', 'parent_id', 'priority', 'due_date', 'recur',
    'series_id', 'goal_day_id', 'completed_at', 'postponed_count', 'remind_times', 'remind_every_min'],
  goals: [...COMMON, 'title', 'unit', 'target_qty', 'start_date', 'end_date', 'archived'],
  goal_days: [...COMMON, 'goal_id', 'day', 'planned_qty', 'done_qty', 'is_manual'],
  transactions: [...COMMON, 'kind', 'amount_piasters', 'category_id', 'occurred_on', 'note'],
  recurring_expenses: [...COMMON, 'amount_piasters', 'category_id', 'day_of_month', 'note', 'active',
    'skipped_months'],
  wasted_logs: [...COMMON, 'minutes', 'tag', 'occurred_on', 'started_at', 'ended_at', 'note'],
  reminders: [...COMMON, 'title', 'remind_at', 'recur', 'completed_at'],
  worship_logs: [...COMMON, 'day', 'kind', 'value', 'mode'],
  settings: [...COMMON, 'key', 'value'],
  push_subscriptions: [...COMMON, 'endpoint', 'p256dh', 'auth', 'user_agent'],
};

// القيم الافتراضية لو عمود ناقص في صف قديم أو مستورد
export const DEFAULTS = {
  categories: { color: null, sort_order: 0 },
  tasks: { notes: '', category_id: null, parent_id: null, priority: 0, due_date: null, recur: null,
    series_id: null, goal_day_id: null, completed_at: null, postponed_count: 0,
    remind_times: null, remind_every_min: null },
  goals: { unit: '', archived: false },
  goal_days: { planned_qty: 0, done_qty: 0, is_manual: false },
  transactions: { category_id: null, note: '' },
  recurring_expenses: { category_id: null, note: '', active: true, skipped_months: [] },
  wasted_logs: { note: '', started_at: null, ended_at: null },
  reminders: { recur: null, completed_at: null },
  worship_logs: { value: 0, mode: 'alone' },
  settings: { value: null },
  push_subscriptions: { user_agent: '' },
};

export const TABLES = Object.keys(COLUMNS);

// ترتيب الدفع: التصنيفات والأهداف قبل اللي بيشاور عليهم (مش شرط عشان مفيش FK، بس أوضح)
export const PUSH_ORDER = ['categories', 'goals', 'goal_days', 'tasks', 'recurring_expenses', 'transactions',
  'wasted_logs', 'reminders', 'worship_logs', 'settings', 'push_subscriptions'];

// الصف بالشكل اللي السيرفر مستنيه: نفس الأعمدة بالظبط، والناقص بقيمته الافتراضية
export function toServerRow(table, row, userId) {
  const out = {};
  const def = DEFAULTS[table] || {};
  for (const c of COLUMNS[table]) {
    let v = row[c];
    if (v === undefined) v = c in def ? def[c] : null;
    out[c] = v;
  }
  out.user_id = userId;
  out.deleted = !!row.deleted;
  return out;
}

// تواريخ الأيام من Postgres بترجع 'YYYY-MM-DD' — بنسيبها نص زي ما هي
export function fromServerRow(table, r) {
  const row = { ...(DEFAULTS[table] || {}), ...r };
  row.deleted = !!row.deleted;
  return row;
}
