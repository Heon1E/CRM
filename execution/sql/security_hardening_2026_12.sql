-- =====================================================================
-- 보안 보강 (2026-12) — Supabase SQL Editor에서 한 번 실행한다. 다시 돌려도 안전하다.
--
-- 이 파일은 **CRM이 쓰는 것만** 건드린다. 같은 프로젝트에 있는 다른 프로그램의 표
-- (forecast_users · contract_prices · production_orders · inventory_counts 등 12개)는
-- 여기서 손대지 않는다 — 그 프로그램이 로그인 없이(anon 키로) 읽고 있을 수 있어서,
-- 잠그면 그 프로그램이 멈춘다. 그쪽은 `security_forecast_tables.sql` 참고.
-- =====================================================================

-- 1) 품목 사진 저장소(product-images)
--    공개 버킷이라 **사진 주소로 보는 것은 그대로 된다**(견적서에 들어가는 사진).
--    막는 것: 로그인 안 한 사람이 파일 목록을 훑거나, 올리거나, 지우는 것.
--    실측(2026-12-13): 로그인 없이 파일 목록이 보였다. 올리기는 시험하지 않았다(파일이 생기므로).

update storage.buckets
   set file_size_limit = 5 * 1024 * 1024,                       -- 5MB. 앱은 900px JPEG로 줄여 올린다
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
 where id = 'product-images';

-- 이 버킷에 걸린 옛 정책을 이름을 몰라도 전부 지운다 (auth_and_roles.sql과 같은 방식)
do $$
declare p record;
begin
  for p in
    select policyname from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and (coalesce(qual, '') || coalesce(with_check, '')) ilike '%product-images%'
  loop
    execute format('drop policy if exists %I on storage.objects', p.policyname);
  end loop;
end $$;

create policy "product-images 목록: 승인된 사용자"
  on storage.objects for select to authenticated
  using (bucket_id = 'product-images' and (select public.can_read()));

create policy "product-images 올리기: 쓰기 권한"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'product-images' and (select public.can_write()));

create policy "product-images 고치기: 쓰기 권한"
  on storage.objects for update to authenticated
  using (bucket_id = 'product-images' and (select public.can_write()))
  with check (bucket_id = 'product-images' and (select public.can_write()));

create policy "product-images 지우기: 쓰기 권한"
  on storage.objects for delete to authenticated
  using (bucket_id = 'product-images' and (select public.can_write()));


-- 2) 로그인 안 한 사람이 부를 수 있는 DB 함수
--    check_duplicate_customers는 CRM 코드 어디에서도 부르지 않는다(저장소 SQL에도 정의가 없다).
--    로그인 없이 전화·이메일을 넣어 '그런 고객이 있는지' 떠볼 수 있는 통로라 anon에서 닫는다.
--    (can_read·my_role 같은 판정 함수는 RLS 정책이 부르므로 그대로 둔다.)
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
              where n.nspname = 'public' and p.proname = 'check_duplicate_customers') then
    execute (
      select string_agg(format('revoke execute on function public.%I(%s) from anon, public',
                               p.proname, pg_get_function_identity_arguments(p.oid)), '; ')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'check_duplicate_customers'
    );
  end if;
end $$;


-- 3) 확인 — 아래 결과가 기대와 같으면 끝이다
select policyname, cmd, roles from pg_policies
 where schemaname = 'storage' and tablename = 'objects'
   and (coalesce(qual, '') || coalesce(with_check, '')) ilike '%product-images%'
 order by cmd;   -- 4줄 (SELECT / INSERT / UPDATE / DELETE), roles = {authenticated}
