-- supabase/push-setup.sql
-- تشغيل مرة واحدة بعد supabase/schema.sql — بيفعّل مُرسل إشعارات «يومي» (Web Push).
-- آمن لو اتشغل تاني.
--
-- اللي بيعمله:
--   ١) بيفعّل pg_cron و pg_net.
--   ٢) بيعمل مفتاح للكرون جوه قاعدة البيانات (gen_random_bytes) — مفيش سر بيتكتب هنا ولا بيتطبع.
--   ٣) بيسجّل مهمة كل دقيقة بتنادي الـEdge Function yawmi-push ومعاها المفتاح في الهيدر.
--
-- ملاحظات:
--  - المفاتيح (VAPID) بتتولد جوه الدالة نفسها أول تشغيل وبتتحفظ في push_config.
--  - لو الدالة لسه ماتنشرتش، المهمة هتفضل تفشل بهدوء (النتيجة في cron.job_run_details) — انشرها الأول.
--  - لإيقاف الإرسال:  select cron.unschedule('yawmi-push');

create extension if not exists pg_cron;
create extension if not exists pg_net;

insert into public.push_config (id, value)
values ('cron', jsonb_build_object('key', encode(gen_random_bytes(24), 'hex')))
on conflict (id) do nothing;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'yawmi-push') then
    perform cron.unschedule('yawmi-push');
  end if;
end $$;

select cron.schedule('yawmi-push', '* * * * *', $job$
  select net.http_post(
    url := 'https://qwviwocjerxqdyovhgnz.supabase.co/functions/v1/yawmi-push',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-yawmi-cron', coalesce((select value->>'key' from public.push_config where id = 'cron'), '')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  );
$job$);

-- بعد التشغيل: اتأكد إن المهمة موجودة
select jobid, jobname, schedule, active from cron.job where jobname = 'yawmi-push';
