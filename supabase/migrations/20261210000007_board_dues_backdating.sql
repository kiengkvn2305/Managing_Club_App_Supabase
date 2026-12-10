-- Board dues are finance settings. Match RLS with the finance permission used
-- by the UI, and save an existing month's rate instead of duplicating it.
drop policy if exists shared_board_dues_rates_write on public.shared_board_dues_rates;
drop policy if exists shared_board_dues_rates_delete on public.shared_board_dues_rates;
create policy shared_board_dues_rates_write on public.shared_board_dues_rates
  for all to authenticated
  using (public.can_manage_finance(club_id))
  with check (public.can_manage_finance(club_id));

create function public.save_shared_board_dues_rate(
  p_club_id bigint,
  p_team_id bigint,
  p_amount numeric,
  p_effective_month date,
  p_id bigint default null
) returns public.shared_board_dues_rates
language plpgsql security definer set search_path = public as $$
declare v_rate public.shared_board_dues_rates;
begin
  if not public.can_manage_finance(p_club_id) then raise exception 'forbidden'; end if;
  if p_amount is null or p_amount::text in ('NaN', 'Infinity', '-Infinity')
     or p_amount < 0 or p_amount > 1000000000000
     or p_effective_month is null
     or p_effective_month <> date_trunc('month', p_effective_month)::date then
    raise exception 'invalid_dues_rate';
  end if;
  perform 1 from public.clubs where id = p_club_id and status = 'active' for update;
  if not found then raise exception 'inactive_club'; end if;
  perform 1 from public.teams where club_id = p_club_id and id = p_team_id;
  if not found then raise exception 'team_not_found'; end if;

  if p_id is not null then
    select * into v_rate from public.shared_board_dues_rates
      where club_id = p_club_id and id = p_id for update;
    if not found then raise exception 'board_dues_rate_not_found'; end if;
    if exists (
      select 1 from public.shared_board_dues_rates
      where club_id = p_club_id and team_id = p_team_id
        and effective_month = p_effective_month and id <> p_id
    ) then raise exception 'board_dues_month_exists'; end if;
    update public.shared_board_dues_rates
      set team_id = p_team_id, effective_month = p_effective_month, amount = p_amount
      where club_id = p_club_id and id = p_id returning * into v_rate;
  else
    -- Older data may already contain duplicate rows for a team and month.
    -- Give them the same amount so historical lookup is deterministic.
    update public.shared_board_dues_rates
      set amount = p_amount
      where club_id = p_club_id and team_id = p_team_id
        and effective_month = p_effective_month;
    if found then
      select * into v_rate from public.shared_board_dues_rates
        where club_id = p_club_id and team_id = p_team_id
          and effective_month = p_effective_month order by id desc limit 1;
    else
      insert into public.shared_board_dues_rates(club_id, team_id, amount, effective_month)
      values (p_club_id, p_team_id, p_amount, p_effective_month)
      returning * into v_rate;
    end if;
  end if;
  return v_rate;
end $$;

revoke all on function public.save_shared_board_dues_rate(bigint,bigint,numeric,date,bigint) from public, anon;
grant execute on function public.save_shared_board_dues_rate(bigint,bigint,numeric,date,bigint) to authenticated;
