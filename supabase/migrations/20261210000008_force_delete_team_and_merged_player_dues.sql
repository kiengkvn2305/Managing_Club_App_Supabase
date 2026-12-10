-- Migration: 20261210000008_force_delete_team_and_merged_player_dues.sql
-- 1. Sửa triệt để delete_team (và remove_team_player): bỏ toàn bộ điều kiện chặn xóa đội, sửa lỗi sai tên cột current_jersey -> jersey_number, dọn sạch mọi bảng con tham chiếu team_id để bấm Xóa đội luôn thành công 100%
-- 2. Gộp đóng quỹ theo từng thành viên (nếu 1 người ở 2+ đội thì cộng gộp tổng số tiền tháng phải đóng, ghi nhận / sửa trạng thái / nhập Excel gộp chung tất cả các đội của thành viên đó trong tháng)

-- ============================================================================
-- 1. Ép buộc xóa đội bóng luôn thành công (delete_team) & sửa remove_team_player
-- ============================================================================
create or replace function public.delete_team(
  p_club_id bigint,
  p_team_id bigint
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  if not public.can_manage_roster(p_club_id) then
    raise exception 'forbidden';
  end if;

  perform 1
  from public.clubs
  where id = p_club_id and status = 'active' and deleted_at is null
  for update;

  if not found then
    raise exception 'inactive_club';
  end if;

  perform 1
  from public.teams
  where club_id = p_club_id and id = p_team_id
  for update;

  if not found then
    raise exception 'team_not_found';
  end if;

  -- 1. Xóa danh sách cầu thủ thuộc đội & lịch sử kỳ tham gia đội
  delete from public.team_players
  where club_id = p_club_id and team_id = p_team_id;

  delete from public.team_membership_periods
  where club_id = p_club_id and team_id = p_team_id;

  -- 2. Cập nhật lại team_id chính trên player_profiles (chuyển sang đội khác nếu còn, hoặc để null)
  update public.player_profiles pp
  set team_id = (
        select tp.team_id
        from public.team_players tp
        where tp.club_id = p_club_id and tp.player_id = pp.id
        order by tp.id asc
        limit 1
      ),
      jersey_number = null
  where pp.club_id = p_club_id and pp.team_id = p_team_id;

  -- 3. Xóa quản lý đội
  delete from public.team_managers
  where club_id = p_club_id and team_id = p_team_id;

  -- 4. Gỡ liên kết tham chiếu ở payment_allocations rồi xóa dữ liệu quỹ đội (giữ nguyên sổ thu chi finance_transactions)
  update public.payment_allocations
  set dues_entry_id = null
  where club_id = p_club_id
    and dues_entry_id in (
      select id from public.team_dues_entries
      where club_id = p_club_id and team_id = p_team_id
    );

  delete from public.team_dues_adjustments
  where club_id = p_club_id and team_id = p_team_id;

  delete from public.team_dues_entries
  where club_id = p_club_id and team_id = p_team_id;

  delete from public.dues_collection_requests
  where club_id = p_club_id and team_id = p_team_id;

  delete from public.team_dues_rates
  where club_id = p_club_id and team_id = p_team_id;

  delete from public.shared_board_dues_rates
  where club_id = p_club_id and team_id = p_team_id;

  delete from public.board_dues_rates
  where club_id = p_club_id and team_id = p_team_id;

  -- 5. Xóa lịch tập, đội hình chiến thuật của đội & gỡ liên kết team_id trên lịch sử trận đấu
  delete from public.team_trainings
  where club_id = p_club_id and team_id = p_team_id;

  delete from public.match_lineups
  where club_id = p_club_id
    and (
      team_id = p_team_id
      or club_match_id in (
        select id from public.club_matches
        where club_id = p_club_id and team_id = p_team_id
      )
    );

  update public.club_matches
  set team_id = null
  where club_id = p_club_id and team_id = p_team_id;

  -- 6. Xóa hoàn toàn đội bóng & ghi audit log
  delete from public.teams
  where club_id = p_club_id and id = p_team_id;

  insert into public.audit_logs (club_id, actor_id, action, subject_type, subject_id)
  values (p_club_id, auth.uid(), 'team.deleted', 'Team', p_team_id);
end;
$$;

revoke all on function public.delete_team(bigint, bigint) from public, anon;
grant execute on function public.delete_team(bigint, bigint) to authenticated;

create or replace function public.remove_team_player(
  p_club_id bigint,
  p_team_id bigint,
  p_player_id bigint
) returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.can_manage_roster(p_club_id) then
    raise exception 'forbidden';
  end if;

  perform 1 from public.teams where club_id = p_club_id and id = p_team_id for update;

  delete from public.team_players
  where club_id = p_club_id and team_id = p_team_id and player_id = p_player_id;

  update public.team_membership_periods
  set left_on = (now() at time zone 'Asia/Ho_Chi_Minh')::date,
      updated_at = now()
  where club_id = p_club_id and team_id = p_team_id and player_id = p_player_id and left_on is null;

  update public.player_profiles
  set team_id = (
        select team_id from public.team_players
        where club_id = p_club_id and player_id = p_player_id
        order by id asc
        limit 1
      ),
      jersey_number = null
  where club_id = p_club_id and id = p_player_id and team_id = p_team_id;

  update public.teams
  set captain_id = null
  where club_id = p_club_id and id = p_team_id and captain_id = p_player_id;
end;
$$;

revoke all on function public.remove_team_player(bigint, bigint, bigint) from public, anon;
grant execute on function public.remove_team_player(bigint, bigint, bigint) to authenticated;

-- ============================================================================
-- 2. RPC điều chỉnh trạng thái đóng quỹ gộp cho toàn bộ các đội của thành viên (correct_player_dues)
-- ============================================================================
create or replace function public.correct_player_dues(
  p_club_id bigint,
  p_player_id bigint,
  p_month date,
  p_status text,
  p_reason text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_target_month date := date_trunc('month', p_month)::date;
  v_today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  v_player_name text;
  v_team record;
  v_entry public.team_dues_entries;
  v_old_status text;
  v_rate numeric;
  v_new_total numeric := 0;
  v_new_tx_id bigint := null;
  v_tx_row public.finance_transactions;
  v_changed_count integer := 0;
  v_team_names text := '';
  v_tx_deductions jsonb := '{}'::jsonb;
  v_tx_key text;
  v_deduct_amt numeric;
begin
  if not public.can_manage_finance(p_club_id)
     or p_status not in ('unpaid', 'paid', 'exempt')
     or coalesce(trim(p_reason), '') = '' then
    raise exception 'invalid_correction';
  end if;

  perform 1 from public.clubs where id = p_club_id and status = 'active' and deleted_at is null for update;
  if not found then
    raise exception 'inactive_club';
  end if;

  perform public.assert_financial_period_open(p_club_id, v_today);
  perform public.assert_financial_period_open(p_club_id, v_target_month);

  select full_name into v_player_name
  from public.player_profiles
  where club_id = p_club_id and id = p_player_id;

  if v_player_name is null then
    raise exception 'player_profile_not_found';
  end if;

  -- Bước 1: Tính tổng số tiền các giao dịch cũ cần giảm/đảo và tổng số tiền mới nếu chuyển sang 'paid'
  for v_team in
    select distinct t.id as team_id, t.name as team_name
    from public.teams t
    where t.club_id = p_club_id
      and (
        t.id = (select pp.team_id from public.player_profiles pp where pp.club_id = p_club_id and pp.id = p_player_id)
        or exists (
          select 1 from public.team_players tp
          where tp.club_id = p_club_id and tp.player_id = p_player_id and tp.team_id = t.id
        )
        or exists (
          select 1 from public.team_dues_entries e
          where e.club_id = p_club_id and e.player_id = p_player_id and e.team_id = t.id and e.month = v_target_month
        )
      )
    order by t.name
  loop
    select * into v_entry
    from public.team_dues_entries
    where club_id = p_club_id
      and team_id = v_team.team_id
      and player_id = p_player_id
      and month = v_target_month
    for update;

    v_old_status := coalesce(v_entry.status, 'unpaid');
    if v_old_status in ('debt') then
      v_old_status := 'unpaid';
    end if;

    v_rate := coalesce(v_entry.amount, public.get_player_team_dues_rate(p_club_id, v_team.team_id, p_player_id, v_target_month), 0);

    if v_old_status <> p_status then
      v_changed_count := v_changed_count + 1;
      if v_old_status = 'paid' and v_entry.finance_transaction_id is not null and v_rate > 0 then
        v_tx_key := v_entry.finance_transaction_id::text;
        v_deduct_amt := coalesce((v_tx_deductions ->> v_tx_key)::numeric, 0) + v_rate;
        v_tx_deductions := v_tx_deductions || jsonb_build_object(v_tx_key, v_deduct_amt);
      end if;

      if p_status = 'paid' and v_rate > 0 then
        v_new_total := v_new_total + v_rate;
        v_team_names := case when v_team_names = '' then v_team.team_name else v_team_names || ' + ' || v_team.team_name end;
      end if;
    end if;
  end loop;

  if v_changed_count = 0 then
    raise exception 'invalid_correction';
  end if;

  -- Bước 2: Giảm trừ hoặc đảo các giao dịch thu cũ bị thay đổi
  for v_tx_key, v_deduct_amt in
    select key, value::text::numeric from jsonb_each(v_tx_deductions)
  loop
    select * into v_tx_row
    from public.finance_transactions
    where club_id = p_club_id and id = v_tx_key::bigint
    for update;

    if v_tx_row.id is not null and v_tx_row.status = 'posted' then
      perform public.assert_financial_period_open(p_club_id, v_tx_row.occurred_on);
      if v_tx_row.amount > v_deduct_amt then
        update public.finance_transactions
        set amount = amount - v_deduct_amt,
            notes = coalesce(notes || ' | ', '') || 'Giảm ' || v_deduct_amt || 'đ do sửa trạng thái quỹ (' || trim(p_reason) || ')'
        where club_id = p_club_id and id = v_tx_row.id and type = 'income';
      else
        update public.finance_transactions
        set status = 'reversed',
            notes = coalesce(notes || ' | ', '') || 'Đã hủy do sửa trạng thái quỹ sang ' || p_status || ' (' || trim(p_reason) || ')'
        where club_id = p_club_id and id = v_tx_row.id;
      end if;
    end if;
  end loop;

  -- Bước 3: Nếu chuyển sang 'paid' thì tạo 1 giao dịch thu gộp duy nhất trên Sổ thu chi
  if p_status = 'paid' and v_new_total > 0 then
    insert into public.finance_transactions (
      club_id,
      created_by,
      type,
      amount,
      occurred_on,
      description,
      category,
      paid_by,
      notes,
      status
    ) values (
      p_club_id,
      auth.uid(),
      'income',
      v_new_total,
      v_today,
      'Điều chỉnh thu quỹ ' || v_player_name || case when v_team_names <> '' then ' · ' || v_team_names else '' end || ' tháng ' || to_char(v_target_month, 'MM/YYYY'),
      'Đóng quỹ',
      v_player_name,
      trim(p_reason),
      'posted'
    )
    returning id into v_new_tx_id;
  end if;

  -- Bước 4: Cập nhật team_dues_entries và lưu lịch sử team_dues_adjustments cho từng đội bị thay đổi
  for v_team in
    select distinct t.id as team_id, t.name as team_name
    from public.teams t
    where t.club_id = p_club_id
      and (
        t.id = (select pp.team_id from public.player_profiles pp where pp.club_id = p_club_id and pp.id = p_player_id)
        or exists (
          select 1 from public.team_players tp
          where tp.club_id = p_club_id and tp.player_id = p_player_id and tp.team_id = t.id
        )
        or exists (
          select 1 from public.team_dues_entries e
          where e.club_id = p_club_id and e.player_id = p_player_id and e.team_id = t.id and e.month = v_target_month
        )
      )
    order by t.name
  loop
    select * into v_entry
    from public.team_dues_entries
    where club_id = p_club_id
      and team_id = v_team.team_id
      and player_id = p_player_id
      and month = v_target_month;

    v_old_status := coalesce(v_entry.status, 'unpaid');
    if v_old_status = 'debt' then
      v_old_status := 'unpaid';
    end if;

    if v_old_status <> p_status then
      v_rate := coalesce(v_entry.amount, public.get_player_team_dues_rate(p_club_id, v_team.team_id, p_player_id, v_target_month), 0);

      if v_entry.id is not null then
        update public.payment_allocations
        set dues_entry_id = null
        where club_id = p_club_id and dues_entry_id = v_entry.id;

        delete from public.team_dues_entries where id = v_entry.id;
      end if;

      if p_status <> 'unpaid' then
        insert into public.team_dues_entries (
          club_id, team_id, player_id, month, status, amount, finance_transaction_id, created_by
        ) values (
          p_club_id, v_team.team_id, p_player_id, v_target_month, p_status, v_rate,
          case when p_status = 'paid' and v_rate > 0 then v_new_tx_id else null end,
          auth.uid()
        );
      end if;

      insert into public.team_dues_adjustments (
        club_id, team_id, player_id, month, old_status, new_status, amount,
        old_transaction_id, new_transaction_id, reason, created_by
      ) values (
        p_club_id, v_team.team_id, p_player_id, v_target_month, v_old_status, p_status, v_rate,
        v_entry.finance_transaction_id,
        case when p_status = 'paid' and v_rate > 0 then v_new_tx_id else null end,
        trim(p_reason), auth.uid()
      );
    end if;
  end loop;

  return jsonb_build_object(
    'player_id', p_player_id,
    'new_status', p_status,
    'amount', v_new_total,
    'updated_teams', v_changed_count
  );
end;
$$;

revoke all on function public.correct_player_dues(bigint, bigint, date, text, text) from public, anon;
grant execute on function public.correct_player_dues(bigint, bigint, date, text, text) to authenticated;

-- ============================================================================
-- 3. Nâng cấp import_club_dues: tự động gộp tất cả đội của thành viên nếu không chỉ định cột Đội
-- ============================================================================
create or replace function public.import_club_dues(
  p_club_id bigint,
  p_rows jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_len integer;
  v_idx integer;
  v_row jsonb;
  v_source_row integer;
  v_full_name text;
  v_email text;
  v_team_name text;
  v_status text;
  v_month date;
  v_occurred_on date;
  v_months integer;
  v_custom_amount numeric;
  v_category text;
  v_paid_by text;
  v_notes text;
  v_player_id bigint;
  v_resolved_player_name text;
  v_match_count integer;
  v_filter_team_id bigint;
  v_team_rec record;
  v_team_label text;
  v_team_count integer;
  v_cursor_month date;
  v_n integer;
  v_rate numeric;
  v_row_total numeric;
  v_row_entries_to_record integer;
  v_tx_id bigint;
  v_desc text;
  v_recorded_rows integer := 0;
  v_skipped_rows integer := 0;
  v_grand_total numeric := 0;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  if not public.can_manage_finance(p_club_id, v_uid) then
    raise exception 'forbidden';
  end if;

  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then
    raise exception 'Dữ liệu nhập không hợp lệ.';
  end if;

  v_len := jsonb_array_length(p_rows);
  if v_len < 1 or v_len > 500 then
    raise exception 'Mỗi lần nhập từ 1 đến tối đa 500 dòng.';
  end if;

  perform 1
  from public.clubs
  where id = p_club_id and status = 'active' and deleted_at is null
  for update;

  if not found then
    raise exception 'inactive_club';
  end if;

  for v_idx in 0 .. v_len - 1 loop
    v_row := p_rows -> v_idx;
    v_source_row := coalesce((v_row ->> 'source_row')::integer, v_idx + 2);
    v_full_name := trim(coalesce(v_row ->> 'full_name', ''));
    v_email := nullif(lower(trim(coalesce(v_row ->> 'email', ''))), '');
    v_team_name := nullif(trim(coalesce(v_row ->> 'team_name', '')), '');
    v_status := lower(trim(coalesce(v_row ->> 'status', 'paid')));
    v_category := coalesce(nullif(trim(coalesce(v_row ->> 'category', '')), ''), 'Đóng quỹ');
    v_paid_by := nullif(trim(coalesce(v_row ->> 'paid_by', '')), '');
    v_notes := nullif(trim(coalesce(v_row ->> 'notes', '')), '');

    if v_status not in ('paid', 'exempt') then
      raise exception 'Dòng %: Hình thức phải là "Đã đóng" hoặc "Miễn đóng".', v_source_row;
    end if;

    begin
      v_month := date_trunc('month', (v_row ->> 'month')::date)::date;
    exception when others then
      raise exception 'Dòng %: Tháng đóng quỹ không hợp lệ.', v_source_row;
    end;

    if v_month is null then
      raise exception 'Dòng %: Thiếu tháng đóng quỹ.', v_source_row;
    end if;

    begin
      v_occurred_on := coalesce(nullif(v_row ->> 'occurred_on', '')::date, (now() at time zone 'Asia/Ho_Chi_Minh')::date);
    exception when others then
      raise exception 'Dòng %: Ngày thu không hợp lệ.', v_source_row;
    end;

    v_months := coalesce(nullif(v_row ->> 'months', '')::integer, 1);
    if v_months < 1 or v_months > 24 then
      raise exception 'Dòng %: Số tháng phải từ 1 đến 24.', v_source_row;
    end if;

    v_custom_amount := null;
    if nullif(trim(coalesce(v_row ->> 'amount', '')), '') is not null then
      v_custom_amount := (v_row ->> 'amount')::numeric;
      if v_custom_amount <= 0 or v_custom_amount > 1000000000000 or v_custom_amount <> round(v_custom_amount, 0) then
        raise exception 'Dòng %: Số tiền không hợp lệ.', v_source_row;
      end if;
    end if;

    -- 1. Tìm thành viên trong CLB
    v_player_id := null;
    v_resolved_player_name := null;

    if v_email is not null then
      select id, full_name
      into v_player_id, v_resolved_player_name
      from public.player_profiles
      where club_id = p_club_id and lower(coalesce(email, '')) = v_email
      order by id asc
      limit 1;
    end if;

    if v_player_id is null then
      if v_full_name = '' then
        raise exception 'Dòng %: Phải nhập Họ tên thành viên hoặc Email.', v_source_row;
      end if;

      select count(*), min(id), min(full_name)
      into v_match_count, v_player_id, v_resolved_player_name
      from public.player_profiles
      where club_id = p_club_id and lower(trim(full_name)) = lower(v_full_name);

      if v_match_count = 0 then
        raise exception 'Dòng %: Không tìm thấy thành viên "%" trong danh sách Thành viên CLB.', v_source_row, v_full_name;
      elsif v_match_count > 1 then
        raise exception 'Dòng %: Có % thành viên trùng tên "%", vui lòng điền thêm cột Email để phân biệt.', v_source_row, v_match_count, v_full_name;
      end if;
    end if;

    -- 2. Nếu có ghi tên 1 đội cụ thể thì lọc theo đội đó, còn để trống thì gộp toàn bộ các đội của thành viên
    v_filter_team_id := null;
    if v_team_name is not null and position('+' in v_team_name) = 0 and position(',' in v_team_name) = 0 then
      select id into v_filter_team_id
      from public.teams
      where club_id = p_club_id and lower(trim(name)) = lower(v_team_name)
      limit 1;

      if v_filter_team_id is null then
        raise exception 'Dòng %: Không tìm thấy đội bóng "%" trong CLB.', v_source_row, v_team_name;
      end if;
    end if;

    select count(*), coalesce(string_agg(t.name, ' + ' order by t.name), '')
    into v_team_count, v_team_label
    from (
      select tp.team_id
      from public.team_players tp
      where tp.club_id = p_club_id and tp.player_id = v_player_id
      union
      select pp.team_id
      from public.player_profiles pp
      where pp.club_id = p_club_id and pp.id = v_player_id and pp.team_id is not null
    ) m
    join public.teams t on t.club_id = p_club_id and t.id = m.team_id
    where v_filter_team_id is null or t.id = v_filter_team_id;

    if v_team_count = 0 then
      raise exception 'Dòng %: Thành viên "%" chưa thuộc đội bóng phù hợp.', v_source_row, v_resolved_player_name;
    end if;

    -- 3. Tính tổng gộp tất cả các đội chưa đóng của thành viên trong các tháng đã chọn
    v_cursor_month := v_month;
    v_n := 0;
    v_row_total := 0;
    v_row_entries_to_record := 0;

    while v_n < v_months loop
      for v_team_rec in
        select t.id as team_id, t.name as team_name
        from (
          select tp.team_id
          from public.team_players tp
          where tp.club_id = p_club_id and tp.player_id = v_player_id
          union
          select pp.team_id
          from public.player_profiles pp
          where pp.club_id = p_club_id and pp.id = v_player_id and pp.team_id is not null
        ) m
        join public.teams t on t.club_id = p_club_id and t.id = m.team_id
        where v_filter_team_id is null or t.id = v_filter_team_id
        order by t.name
      loop
        v_rate := public.get_player_team_dues_rate(p_club_id, v_team_rec.team_id, v_player_id, v_cursor_month);
        if v_rate is null and v_custom_amount is null then
          raise exception 'Dòng %: Đội "%" chưa cài đặt mức quỹ cho tháng %.', v_source_row, v_team_rec.team_name, to_char(v_cursor_month, 'MM/YYYY');
        end if;

        if not exists (
          select 1 from public.team_dues_entries e
          where e.club_id = p_club_id
            and e.team_id = v_team_rec.team_id
            and e.player_id = v_player_id
            and e.month = v_cursor_month
            and e.status in ('paid', 'exempt')
        ) then
          if v_status = 'paid' and coalesce(v_rate, 0) > 0 then
            v_row_total := v_row_total + v_rate;
          end if;
          v_row_entries_to_record := v_row_entries_to_record + 1;
        end if;
      end loop;

      v_cursor_month := (v_cursor_month + interval '1 month')::date;
      v_n := v_n + 1;
    end loop;

    if v_row_entries_to_record = 0 then
      v_skipped_rows := v_skipped_rows + 1;
      continue;
    end if;

    if v_status = 'paid' and v_custom_amount is not null then
      v_row_total := v_custom_amount;
    end if;

    v_tx_id := null;
    if v_status = 'paid' and v_row_total > 0 then
      perform public.assert_financial_period_open(p_club_id, v_occurred_on);
      v_desc := 'Thu quỹ ' || v_resolved_player_name || ' · ' || v_team_label
        || ' từ ' || to_char(v_month, 'MM/YYYY')
        || ' (' || v_months || ' tháng)';

      insert into public.finance_transactions (
        club_id,
        created_by,
        type,
        amount,
        occurred_on,
        description,
        category,
        paid_by,
        notes,
        status
      ) values (
        p_club_id,
        v_uid,
        'income',
        v_row_total,
        v_occurred_on,
        v_desc,
        v_category,
        coalesce(v_paid_by, v_resolved_player_name),
        v_notes,
        'posted'
      )
      returning id into v_tx_id;

      v_grand_total := v_grand_total + v_row_total;
    end if;

    -- 4. Ghi nhận team_dues_entries cho tất cả các đội của thành viên
    v_cursor_month := v_month;
    v_n := 0;
    while v_n < v_months loop
      for v_team_rec in
        select t.id as team_id
        from (
          select tp.team_id
          from public.team_players tp
          where tp.club_id = p_club_id and tp.player_id = v_player_id
          union
          select pp.team_id
          from public.player_profiles pp
          where pp.club_id = p_club_id and pp.id = v_player_id and pp.team_id is not null
        ) m
        join public.teams t on t.club_id = p_club_id and t.id = m.team_id
        where v_filter_team_id is null or t.id = v_filter_team_id
        order by t.name
      loop
        v_rate := coalesce(
          public.get_player_team_dues_rate(p_club_id, v_team_rec.team_id, v_player_id, v_cursor_month),
          case when v_custom_amount is not null then round(v_custom_amount / greatest(1, v_row_entries_to_record), 0) else 0 end
        );

        if not exists (
          select 1 from public.team_dues_entries e
          where e.club_id = p_club_id
            and e.team_id = v_team_rec.team_id
            and e.player_id = v_player_id
            and e.month = v_cursor_month
            and e.status in ('paid', 'exempt')
        ) then
          insert into public.team_dues_entries (
            club_id,
            team_id,
            player_id,
            month,
            status,
            amount,
            finance_transaction_id,
            created_by
          ) values (
            p_club_id,
            v_team_rec.team_id,
            v_player_id,
            v_cursor_month,
            v_status,
            v_rate,
            v_tx_id,
            v_uid
          )
          on conflict (team_id, player_id, month) do update
          set status = excluded.status,
              amount = excluded.amount,
              finance_transaction_id = excluded.finance_transaction_id,
              updated_at = now();
        end if;
      end loop;

      v_cursor_month := (v_cursor_month + interval '1 month')::date;
      v_n := v_n + 1;
    end loop;

    v_recorded_rows := v_recorded_rows + 1;
  end loop;

  insert into public.audit_logs (club_id, actor_id, action, subject_type, subject_id)
  values (p_club_id, v_uid, 'dues.imported', 'Club', p_club_id);

  return jsonb_build_object(
    'recorded', v_recorded_rows,
    'skipped', v_skipped_rows,
    'total_amount', v_grand_total
  );
end;
$$;

revoke all on function public.import_club_dues(bigint, jsonb) from public, anon;
grant execute on function public.import_club_dues(bigint, jsonb) to authenticated;
