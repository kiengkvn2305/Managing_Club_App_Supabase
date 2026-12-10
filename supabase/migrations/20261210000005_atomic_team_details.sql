-- Save all team details in one transaction so an invalid manager or dues rate
-- cannot leave the team name changed while the UI reports a failed save.
create function public.save_team_details(
  p_club_id bigint,
  p_team_id bigint,
  p_name text default null,
  p_format text default null,
  p_membership_ids bigint[] default null,
  p_dues_amount numeric default null,
  p_dues_month date default null,
  p_captain_id bigint default null,
  p_update_captain boolean default false
) returns public.teams
language plpgsql security definer set search_path = public as $$
declare
  v_team public.teams;
  v_min_month date;
begin
  if not public.can_manage_roster(p_club_id) then raise exception 'forbidden'; end if;
  if p_name is not null and (trim(p_name) = '' or length(trim(p_name)) > 120) then
    raise exception 'invalid_team_name';
  end if;
  if p_format is not null and p_format not in ('5', '7', '11') then
    raise exception 'invalid_team_format';
  end if;
  if p_dues_amount is not null then
    if not public.can_manage_finance(p_club_id) then raise exception 'forbidden'; end if;
    if p_dues_amount::text in ('NaN', 'Infinity', '-Infinity')
       or p_dues_amount < 0 or p_dues_amount > 1000000000000
       or p_dues_month is null or p_dues_month <> date_trunc('month', p_dues_month)::date then
      raise exception 'invalid_dues_rate';
    end if;
    v_min_month := date_trunc('month', (now() at time zone 'Asia/Ho_Chi_Minh')::date)::date;
    if extract(day from (now() at time zone 'Asia/Ho_Chi_Minh')) >= 3 then
      v_min_month := (v_min_month + interval '1 month')::date;
    end if;
    if p_dues_month < v_min_month then raise exception 'invalid_dues_effective_month'; end if;
  end if;

  perform 1 from public.clubs where id = p_club_id and status = 'active' for update;
  if not found then raise exception 'inactive_club'; end if;
  select * into v_team from public.teams where club_id = p_club_id and id = p_team_id for update;
  if not found then raise exception 'team_not_found'; end if;

  update public.teams set
    name = coalesce(trim(p_name), name),
    format = coalesce(p_format, format),
    captain_id = case when p_update_captain then p_captain_id else captain_id end
  where club_id = p_club_id and id = p_team_id returning * into v_team;

  if p_membership_ids is not null then
    perform public.sync_team_managers(p_club_id, p_team_id, p_membership_ids);
  end if;
  if p_dues_amount is not null then
    insert into public.team_dues_rates(club_id, team_id, effective_month, amount)
    values (p_club_id, p_team_id, p_dues_month, p_dues_amount)
    on conflict (team_id, effective_month) do update set amount = excluded.amount;
  end if;
  return v_team;
end $$;

revoke all on function public.save_team_details(bigint,bigint,text,text,bigint[],numeric,date,bigint,boolean) from public, anon;
grant execute on function public.save_team_details(bigint,bigint,text,text,bigint[],numeric,date,bigint,boolean) to authenticated;
