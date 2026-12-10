-- Close and reopen a club's ledger by calendar year. Ledger writes and the
-- closing RPC serialize on the club row, including imports and dues entries.
create table public.finance_year_closures (
  club_id bigint not null references public.clubs(id) on delete cascade,
  year integer not null check (year between 1901 and 9998),
  closed_at timestamptz not null default now(),
  closed_by uuid references public.profiles(id),
  primary key (club_id, year)
);

alter table public.finance_year_closures enable row level security;
create policy finance_year_closures_read on public.finance_year_closures
  for select to authenticated using (public.can_view_finance(club_id));
grant select on public.finance_year_closures to authenticated;

create or replace function public.assert_financial_period_open(p_club_id bigint, p_on date)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  if exists (
    select 1 from public.finance_year_closures
    where club_id = p_club_id and year = extract(year from p_on)::integer
  ) then
    raise exception 'financial_period_closed';
  end if;
end $$;
revoke all on function public.assert_financial_period_open(bigint, date) from public, anon, authenticated;

create function public.set_finance_year_closed(p_club_id bigint, p_year integer, p_closed boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_closed_at timestamptz;
        v_changed boolean := false;
begin
  if not public.can_manage_finance(p_club_id)
     or p_year is null or p_year not between 1901 and 9998
     or p_closed is null then
    raise exception 'forbidden_or_invalid';
  end if;
  perform 1 from public.clubs where id = p_club_id and status = 'active' for update;
  if not found then raise exception 'inactive_club'; end if;

  if p_closed then
    insert into public.finance_year_closures(club_id, year, closed_by)
    values (p_club_id, p_year, auth.uid())
    on conflict (club_id, year) do nothing returning closed_at into v_closed_at;
    v_changed := v_closed_at is not null;
    if not v_changed then
      select closed_at into v_closed_at from public.finance_year_closures
        where club_id = p_club_id and year = p_year;
    else
      insert into public.audit_logs(club_id, actor_id, action, subject_type, subject_id)
      values (p_club_id, auth.uid(), 'finance.year_closed', 'FinanceYear', p_year);
    end if;
  else
    delete from public.finance_year_closures
      where club_id = p_club_id and year = p_year returning closed_at into v_closed_at;
    if v_closed_at is not null then
      insert into public.audit_logs(club_id, actor_id, action, subject_type, subject_id)
      values (p_club_id, auth.uid(), 'finance.year_reopened', 'FinanceYear', p_year);
    end if;
  end if;
  return jsonb_build_object('year', p_year, 'closed', p_closed, 'closed_at',
    case when p_closed then v_closed_at else null end);
end $$;
revoke all on function public.set_finance_year_closed(bigint, integer, boolean) from public, anon;
grant execute on function public.set_finance_year_closed(bigint, integer, boolean) to authenticated;
