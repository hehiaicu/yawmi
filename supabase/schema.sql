-- supabase/schema.sql
-- تطبيق «يومي» — الـschema الكامل لكل المراحل (يتشغل مرة واحدة في Supabase → SQL Editor).
-- آمن لو اتشغل تاني: كل حاجة بـ if not exists / or replace.
--
-- قواعد عامة لكل جدول متزامن:
--   id                 uuid يولّده الجهاز (عشان الإضافة أوفلاين تشتغل)
--   user_id            صاحب الصف = auth.uid() — RLS بيمنع أي حد غيره
--   updated_at         وقت السيرفر، بيتحط بالـtrigger بس. ده مؤشر السحب (delta).
--   client_updated_at  وقت التعديل على الجهاز. ده اللي بيحكم التعارض (آخر تعديل يكسب).
--   deleted            حذف tombstone. مفيش DELETE أصلاً: الصلاحية مسحوبة ومفيش policy ليه.
--   device_id          الجهاز اللي عمل آخر تعديل.
-- مفيش foreign keys بين الجداول المتزامنة نفسها (غير user_id): الجهاز ممكن يدفع مهمة قبل
-- تصنيفها وهو راجع من أوفلاين، والـFK ساعتها هيرفض الصف ويوقف المزامنة. العلاقات موثقة تحت.

set client_min_messages = warning;
create extension if not exists pgcrypto;

-- ========== الدالة اللي بتحمي كل جدول متزامن ==========
create or replace function public.sync_guard() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' then
    if new.user_id is distinct from old.user_id then
      raise exception 'user_id لا يتغير';
    end if;
    if new.id is distinct from old.id then
      raise exception 'id لا يتغير';
    end if;
    -- آخر تعديل يكسب: نسخة أقدم من اللي على السيرفر بتتجاهل بهدوء (الجهاز هيسحب الأحدث)
    if new.client_updated_at < old.client_updated_at then
      return null;
    end if;
    new.created_at := old.created_at;
  end if;
  new.updated_at := clock_timestamp();
  return new;
end $$;

-- ========== دالة بتركّب الأعمدة المشتركة + RLS + الـtrigger على أي جدول ==========
create or replace function public.make_sync_table(t text) returns void
language plpgsql as $$
begin
  execute format('alter table public.%I enable row level security', t);
  execute format('alter table public.%I force row level security', t);

  execute format('drop policy if exists %I on public.%I', t || '_select', t);
  execute format('drop policy if exists %I on public.%I', t || '_insert', t);
  execute format('drop policy if exists %I on public.%I', t || '_update', t);
  execute format('create policy %I on public.%I for select to authenticated using (user_id = (select auth.uid()))', t || '_select', t);
  execute format('create policy %I on public.%I for insert to authenticated with check (user_id = (select auth.uid()))', t || '_insert', t);
  execute format('create policy %I on public.%I for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t || '_update', t);

  -- مفيش حذف حقيقي من الواجهة خالص، ومفيش أي وصول للزوار
  execute format('revoke all on public.%I from anon', t);
  execute format('revoke delete, truncate on public.%I from authenticated', t);
  execute format('grant select, insert, update on public.%I to authenticated', t);
  -- مُرسل الإشعارات (Edge Function) بيقرا بصلاحية service_role: قراءة بس
  execute format('grant select on public.%I to service_role', t);

  execute format('drop trigger if exists %I on public.%I', t || '_guard', t);
  execute format('create trigger %I before insert or update on public.%I for each row execute function public.sync_guard()', t || '_guard', t);

  execute format('create index if not exists %I on public.%I (user_id, updated_at)', t || '_delta', t);
end $$;

-- ========== ١) categories — تصنيفات المهام والمالية ==========
create table if not exists public.categories (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind              text not null check (kind in ('task','income','expense')),
  name              text not null check (char_length(name) between 1 and 60),
  color             text check (color is null or color ~ '^#[0-9a-fA-F]{6}$'),
  sort_order        integer not null default 0,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null,
  deleted           boolean not null default false,
  device_id         text not null
);
select public.make_sync_table('categories');

-- ========== ٢) tasks — المهام والمهام الفرعية ==========
-- parent_id   → tasks.id   (مهمة فرعية؛ مستوى واحد بس)
-- category_id → categories.id (kind = 'task')
-- series_id   → أول مهمة في سلسلة التكرار؛ كل نسخة جاية ليها نفس series_id
-- goal_day_id → goal_days.id لو المهمة متولدة من خطة هدف (مرحلة ٢)
create table if not exists public.tasks (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title             text not null check (char_length(title) between 1 and 300),
  notes             text not null default '' check (char_length(notes) <= 4000),
  category_id       uuid,
  parent_id         uuid,
  priority          smallint not null default 0 check (priority between 0 and 3),
  due_date          date,
  recur             jsonb check (
                      recur is null or (
                        jsonb_typeof(recur) = 'object'
                        and recur->>'freq' in ('daily','weekly','monthly')
                        and (recur->>'interval')::int between 1 and 365
                      )),
  series_id         uuid,
  goal_day_id       uuid,
  completed_at      timestamptz,
  postponed_count   integer not null default 0 check (postponed_count >= 0),
  -- وقت وتذكير: أوقات «HH:MM» بالتوقيت المحلي على يوم المهمة، وتكرار اختياري كل N دقيقة
  remind_times      jsonb,
  remind_every_min  integer,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null,
  deleted           boolean not null default false,
  device_id         text not null,
  check (parent_id is null or parent_id <> id),
  check (recur is null or due_date is not null)
);
select public.make_sync_table('tasks');
create index if not exists tasks_parent on public.tasks (user_id, parent_id);

-- تذكير المهمة (v2.4.0) — للمشاريع اللي الجدول فيها موجود خلاص: نفس العمودين يتضافوا بهدوء
alter table public.tasks add column if not exists remind_times jsonb;
alter table public.tasks add column if not exists remind_every_min integer;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'tasks_remind_times_chk') then
    alter table public.tasks add constraint tasks_remind_times_chk
      check (remind_times is null or (jsonb_typeof(remind_times) = 'array'
        and jsonb_array_length(remind_times) between 1 and 8));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'tasks_remind_every_chk') then
    alter table public.tasks add constraint tasks_remind_every_chk
      check (remind_every_min is null or remind_every_min between 5 and 240);
  end if;
end $$;

-- ========== ٣) goals — الأهداف (مرحلة ٢) ==========
-- المنجز والنسبة بيتحسبوا من goal_days (مجموع done_qty) مش بيتخزنوا، عشان مايبقاش فيه رقمين يختلفوا.
create table if not exists public.goals (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title             text not null check (char_length(title) between 1 and 200),
  unit              text not null default '' check (char_length(unit) <= 40),
  target_qty        integer not null check (target_qty > 0),
  start_date        date not null,
  end_date          date not null,
  archived          boolean not null default false,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null,
  deleted           boolean not null default false,
  device_id         text not null,
  check (end_date >= start_date)
);
select public.make_sync_table('goals');

-- ========== ٤) goal_days — خطة الهدف يوم بيوم (مرحلة ٢) ==========
-- goal_id → goals.id. الـid بيتولد ثابت من (goal_id + day) على كل الأجهزة،
-- فاليوم الواحد عمره ما يتكرر حتى لو الجهازين عملوا الخطة أوفلاين.
create table if not exists public.goal_days (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  goal_id           uuid not null,
  day               date not null,
  planned_qty       integer not null default 0 check (planned_qty >= 0),
  done_qty          integer not null default 0 check (done_qty >= 0),
  is_manual         boolean not null default false,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null,
  deleted           boolean not null default false,
  device_id         text not null
);
select public.make_sync_table('goal_days');
create index if not exists goal_days_goal on public.goal_days (user_id, goal_id, day);

-- ========== ٥) transactions — العمليات المالية (مرحلة ٣) ==========
-- المبلغ بالقروش عدد صحيح موجب، والنوع بيحدد دخل ولا مصروف. category_id → categories.id.
-- الرصيد بيتحسب من العمليات، مفيش عمود رصيد.
create table if not exists public.transactions (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind              text not null check (kind in ('income','expense')),
  amount_piasters   bigint not null check (amount_piasters > 0 and amount_piasters <= 100000000000),
  category_id       uuid,
  occurred_on       date not null,
  note              text not null default '' check (char_length(note) <= 500),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null,
  deleted           boolean not null default false,
  device_id         text not null
);
select public.make_sync_table('transactions');

-- ========== ٦) reminders — التذكيرات (مرحلة ٤) ==========
-- remind_at = الموعد الجاي بتوقيت UTC. التكرار بيحرّك remind_at بعد الإكمال.
create table if not exists public.reminders (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title             text not null check (char_length(title) between 1 and 200),
  remind_at         timestamptz not null,
  recur             jsonb check (
                      recur is null or (
                        jsonb_typeof(recur) = 'object'
                        and recur->>'freq' in ('daily','weekly','monthly')
                        and (recur->>'interval')::int between 1 and 365
                      )),
  completed_at      timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null,
  deleted           boolean not null default false,
  device_id         text not null
);
select public.make_sync_table('reminders');
create index if not exists reminders_due on public.reminders (remind_at) where not deleted and completed_at is null;

-- ========== ٧) worship_logs — متابعة عبادتي (مرحلة ٤) ==========
-- صف واحد لكل (يوم + نوع). الـid ثابت من (day + kind) فمفيش تكرار بين الجهازين.
-- value: للصلاة والأذكار والصيام 1 = اتعمل، 0 = لأ. للقرآن وورد الكتاب = عدد الصفحات، وأسماء الله = عدد الأسماء.
-- mode: حالة الصلاة — alone = فرد، jamaa = جماعة، missed = فاتت (الافتراضي alone للصفوف القديمة).
create table if not exists public.worship_logs (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  day               date not null,
  kind              text not null check (kind in ('fajr','dhuhr','asr','maghrib','isha','quran','adhkar_morning','adhkar_evening','fast','book','names')),
  value             integer not null default 0 check (value between 0 and 1000),
  mode              text not null default 'alone' check (mode in ('alone','jamaa','missed')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null,
  deleted           boolean not null default false,
  device_id         text not null
);
select public.make_sync_table('worship_logs');

-- ========== ٨) settings — إعدادات بتتزامن (المدينة/الإحداثيات للصلاة، إلخ) ==========
-- الـid ثابت من اسم المفتاح، فكل مفتاح صف واحد بس.
create table if not exists public.settings (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  key               text not null check (char_length(key) between 1 and 60),
  value             jsonb not null default 'null'::jsonb,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null,
  deleted           boolean not null default false,
  device_id         text not null
);
select public.make_sync_table('settings');

-- ========== ٩) push_subscriptions — اشتراكات Web Push لكل جهاز (مرحلة ٤) ==========
create table if not exists public.push_subscriptions (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  endpoint          text not null,
  p256dh            text not null,
  auth              text not null,
  user_agent        text not null default '',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null,
  deleted           boolean not null default false,
  device_id         text not null
);
select public.make_sync_table('push_subscriptions');

-- ========== ١٠) reminder_sends — سجل الإرسال (السيرفر بس يكتب فيه، مرحلة ٤) ==========
-- الـEdge Function بتكتب صف لكل (تذكير + موعد) قبل ما تبعت، والـunique بيمنع إن نفس
-- التذكير يتبعت مرتين لو الدالة اشتغلت مرتين. الواجهة تقرا بس.
create table if not exists public.reminder_sends (
  reminder_id uuid not null,
  fire_at     timestamptz not null,
  user_id     uuid not null references auth.users(id) on delete cascade,
  sent_at     timestamptz not null default now(),
  status      text not null default 'pending' check (status in ('pending','sent','failed')),
  error       text,
  primary key (reminder_id, fire_at)
);
alter table public.reminder_sends enable row level security;
drop policy if exists reminder_sends_select on public.reminder_sends;
create policy reminder_sends_select on public.reminder_sends for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.reminder_sends from anon;
revoke insert, update, delete, truncate on public.reminder_sends from authenticated;
grant select on public.reminder_sends to authenticated;

-- ========== ١١) recurring_expenses — المصاريف الشهرية المتكررة (مرحلة ٥) ==========
-- القالب: مبلغ + تصنيف + يوم الشهر (١–٣١) + ملاحظة. بيتحسب في إجمالي الشهر من أول يوم الشهر
-- (متوقع/ملتزم)، والحركة الفعلية بتتسجل في جدول transactions في يوم استحقاقها.
--  - id الحركة المتولدة ثابت من (القالب + الشهر) على كل الأجهزة، فالصف بيتكرر مستحيل:
--    نفس الـid = نفس الـprimary key، والـupsert بيدمج بدل ما يضيف.
--  - تعديل المبلغ بيسري على الشهور اللي لسه ماتسجلتش؛ الحركات المسجلة بتفضل بمبلغها.
--  - skipped_months: شهور ملغية للقالب ده بس ('YYYY-MM')، من غير ما يتوقف.
-- category_id → categories.id (kind = 'expense')
create table if not exists public.recurring_expenses (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  amount_piasters   bigint not null check (amount_piasters > 0 and amount_piasters <= 100000000000),
  category_id       uuid,
  day_of_month      smallint not null check (day_of_month between 1 and 31),
  note              text not null default '' check (char_length(note) <= 500),
  active            boolean not null default true,
  skipped_months    text[] not null default '{}',
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null,
  deleted           boolean not null default false,
  device_id         text not null
);
select public.make_sync_table('recurring_expenses');

-- ========== ١٢) wasted_logs — الوقت الضايع (مرحلة ٦) ==========
-- صف لكل جلسة: المؤقّت (started_at/ended_at) أو إدخال يدوي (الاتنين null).
-- minutes = المدة بالدقايق (حد أقصى ٢٤ ساعة)، occurred_on = يوم البداية (لو الجلسة عدّت نص الليل).
-- tag: فيسبوك / يوتيوب / تيك توك / تصفح / تاني.
create table if not exists public.wasted_logs (
  id                uuid primary key,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  minutes           integer not null check (minutes > 0 and minutes <= 1440),
  tag               text not null check (tag in ('facebook','youtube','tiktok','browse','other')),
  occurred_on       date not null,
  started_at        timestamptz,
  ended_at          timestamptz,
  note              text not null default '' check (char_length(note) <= 200),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  client_updated_at timestamptz not null,
  deleted           boolean not null default false,
  device_id         text not null
);
select public.make_sync_table('wasted_logs');
create index if not exists wasted_logs_day on public.wasted_logs (user_id, occurred_on);

-- دوال الإعداد مش لازم تتنادى من الواجهة (PostgREST بيعرض دوال public كـRPC)
revoke execute on function public.make_sync_table(text) from public, anon, authenticated;
revoke execute on function public.sync_guard() from public, anon, authenticated;

-- ========== ١٣) push_queue — إشعارات تجريبية مجدولة (الواجهة بتضيف صف، المُرسل بيبعته) ==========
-- الهدف: «إشعار تجريبي» يتبعت من السيرفر بعد دقيقة، عشان تقدر تقفل التطبيق وتتأكد إنه بيوصل وهو مقفول.
-- الواجهة بتضيف صف بس (RLS: صفوفها هي). الإرسال وتحديث sent_at من الـEdge Function بالـservice_role.
create table if not exists public.push_queue (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title             text not null check (char_length(title) between 1 and 200),
  body              text not null default '' check (char_length(body) <= 500),
  url               text not null default './#home' check (char_length(url) <= 300),
  fire_at           timestamptz not null,
  sent_at           timestamptz,
  created_at        timestamptz not null default now()
);
alter table public.push_queue enable row level security;
alter table public.push_queue force row level security;
drop policy if exists push_queue_select on public.push_queue;
drop policy if exists push_queue_insert on public.push_queue;
create policy push_queue_select on public.push_queue for select to authenticated using (user_id = (select auth.uid()));
create policy push_queue_insert on public.push_queue for insert to authenticated with check (user_id = (select auth.uid()));
revoke all on public.push_queue from anon;
revoke update, delete, truncate on public.push_queue from authenticated;
grant select, insert on public.push_queue to authenticated;
create index if not exists push_queue_due on public.push_queue (fire_at) where sent_at is null;

-- ========== ١٤) push_config — مفاتيح الإرسال (السيرفر بس، مفيش أي وصول من الواجهة) ==========
--  vapid: { public, private, subject } — المفتاح الخاص بيفضل هنا، عمره ما بيوصل للواجهة ولا للريبو.
--  cron:  { key } — المُرسل بيقبل الطلب بس لو الهيدر x-yawmi-cron مطابق، فمفيش حد برّه يقدر يشغّله.
-- RLS مفعّل ومفيش أي policy: مفيش وصول غير بالـservice_role (وبالتالي الـEdge Function والـcron).
create table if not exists public.push_config (
  id                text primary key,
  value             jsonb not null,
  created_at        timestamptz not null default now()
);
alter table public.push_config enable row level security;
alter table public.push_config force row level security;
revoke all on public.push_config from anon, authenticated;
-- الـservice_role (الـEdge Function) هو الوحيد اللي بيقرا ويكتب هنا
grant select, insert, update, delete on public.push_config to service_role;
grant select, insert, update, delete on public.push_queue to service_role;
