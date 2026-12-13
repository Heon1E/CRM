-- 노션 '영업 일지' <-> CRM 영업활동 양방향 연동 (2026-12-13)
--
-- 몇 번을 다시 돌려도 안전하다 (이미 있는 것은 건드리지 않는다).
-- 자료는 하나도 바꾸지 않는다 — 칸과 표를 더할 뿐이다.
--
-- 활동마다 '짝이 된 노션 페이지'와 **마지막으로 맞췄을 때의 지문 둘**을 둔다.
--   notion_crm_hash    : 그때 CRM 쪽 내용의 지문
--   notion_hash        : 그때 노션 쪽 내용의 지문
-- 지금 지문이 그때와 다르면 그쪽에서 고친 것이다. 둘을 따로 두는 이유는
-- 처음 짝을 지을 때 양쪽 내용이 서로 달라도 '아무도 안 고친 상태'로 시작하기
-- 위해서다(사용자 결정: 겹친 225건은 내용을 그대로 두고 짝만 잇는다).

alter table public.activities add column if not exists notion_page_id   text;
alter table public.activities add column if not exists notion_crm_hash  text;
alter table public.activities add column if not exists notion_hash      text;
alter table public.activities add column if not exists notion_edited_at timestamptz;

-- 노션 페이지 하나에 활동 하나
create unique index if not exists idx_activities_notion_page
    on public.activities (notion_page_id) where notion_page_id is not null;

-- 연동 상태 한 줄 — 처음 맞추기를 승인했는지, 마지막 결과, 동시에 두 번 돌지 않게 하는 잠금
create table if not exists public.notion_sync_state (
    id             int primary key default 1 check (id = 1),
    initialized    boolean not null default false,
    running_until  timestamptz,
    last_run_at    timestamptz,
    last_result    jsonb,
    updated_at     timestamptz not null default now()
);
insert into public.notion_sync_state (id) values (1) on conflict (id) do nothing;

alter table public.notion_sync_state enable row level security;
revoke all on public.notion_sync_state from anon;
drop policy if exists "승인된 사용자 읽기" on public.notion_sync_state;
create policy "승인된 사용자 읽기" on public.notion_sync_state
    for select to authenticated using ((select public.can_read()));
-- 쓰기 정책은 두지 않는다 — 서버(서비스 롤 키)만 쓴다.
