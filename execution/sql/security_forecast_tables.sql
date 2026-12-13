-- =====================================================================
-- 판매량 예측 프로그램의 표 12개를 로그인 없이 못 읽게 잠근다 (2026-12-13 실행함)
--
-- 왜: 이 표들은 CRM 코드가 쓰지 않는데 같은 Supabase에 있고, 정책이 전부
--     `using (true)` · 대상 `public`이라 **로그인 없이 읽고 쓸 수 있었다.**
--     forecast_users에는 관리자 비밀번호가 평문으로 들어 있었다.
--
-- 판단 근거 (2026-12-13 실측):
--   - 마지막 쓰기 2026-08-05 (weekly_shipment_audit). 그 뒤 4개월 넘게 아무것도 안 들어왔다.
--   - forecast_users의 last_login이 비어 있다 — 이 표로 로그인한 적이 없다.
--   - Vercel의 '판매량 예측 시스템'(company-homepage-v2, 2026-02 배포)은 이 표들을 쓰지 않는다
--     (CRM의 sales·clients를 anon으로 읽는데, 그건 2026-08부터 RLS로 이미 막혀 있다).
--   - 트리거 3개(inv_audit·prod_audit·wsa_audit)는 전부 이 표들 안에만 걸려 있다.
--     CRM 표에 걸린 것은 없다 — 잠가도 CRM은 영향이 없다.
--   - v_* 뷰 4개는 security_invoker = true라 아래 표의 RLS를 그대로 따른다.
--
-- 잠근 뒤: 승인된 CRM 사용자(viewer/sales/admin)는 읽을 수 있고, 고치는 것은 admin만.
-- 표·자료는 하나도 지우지 않는다. 되돌리려면 맨 아래 '되돌리기'를 실행한다.
-- =====================================================================

do $$
declare
  t text;
  p record;
  tbls text[] := array['forecast_users','production_orders','contract_prices','inventory_counts',
                       'forecast_item_config','weekly_shipment_adjustments','weekly_shipment_audit',
                       'weekly_baseline_cache'];
  views text[] := array['v_weekly_stock_plan','v_weekly_shipment_plan','v_weekly_group_plan','v_item_stock'];
begin
  foreach t in array tbls loop
    continue when to_regclass('public.' || t) is null;
    execute format('alter table public.%I enable row level security', t);
    for p in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
      execute format('drop policy if exists %I on public.%I', p.policyname, t);
    end loop;
    execute format('revoke all on public.%I from anon', t);
    execute format('create policy "승인된 사용자 읽기" on public.%I for select to authenticated using ((select public.can_read()))', t);
    execute format('create policy "관리자 쓰기" on public.%I for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()))', t);
  end loop;

  foreach t in array views loop
    continue when to_regclass('public.' || t) is null;
    execute format('alter view public.%I set (security_invoker = true)', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- 확인: 표마다 정책 2개, 대상 authenticated
select tablename, policyname, cmd, roles from pg_policies
 where schemaname = 'public'
   and tablename in ('forecast_users','production_orders','contract_prices','inventory_counts',
                     'forecast_item_config','weekly_shipment_adjustments','weekly_shipment_audit',
                     'weekly_baseline_cache')
 order by 1, 2;


-- =====================================================================
-- 되돌리기 — 판매량 예측 프로그램을 다시 쓰는데 로그인 없이 동작해야 할 때만.
-- 아래 주석을 풀어 실행하면 잠그기 전과 같은 상태(누구나 읽기·쓰기)가 된다.
-- 그 전에 forecast_users의 비밀번호를 평문으로 두지 않는 방법부터 고칠 것.
-- =====================================================================
-- do $$
-- declare t text; p record;
--   tbls text[] := array['forecast_users','production_orders','contract_prices','inventory_counts',
--                        'forecast_item_config','weekly_shipment_adjustments','weekly_shipment_audit',
--                        'weekly_baseline_cache'];
--   views text[] := array['v_weekly_stock_plan','v_weekly_shipment_plan','v_weekly_group_plan','v_item_stock'];
-- begin
--   foreach t in array tbls loop
--     for p in select policyname from pg_policies where schemaname = 'public' and tablename = t loop
--       execute format('drop policy if exists %I on public.%I', p.policyname, t);
--     end loop;
--     execute format('grant select, insert, update, delete on public.%I to anon', t);
--     execute format('create policy "open" on public.%I for all to public using (true) with check (true)', t);
--   end loop;
--   foreach t in array views loop
--     execute format('grant select on public.%I to anon', t);
--   end loop;
-- end $$;
