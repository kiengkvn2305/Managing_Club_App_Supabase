-- Migration: 20261209000001_security_and_scalability_hardening.sql
-- 1. Xóa hàm nạp chồng cũ accept_club_invitation(uuid) để không thể vượt qua kiểm tra ở bản text
-- 2. Chống mạo danh email khi auto-confirm: gắn cờ email_auto_confirmed, chỉ liên kết player_profiles qua user_id hoặc lời mời đích danh email
-- 3. Khôi phục phân quyền ghi theo cột cho public.clubs và public.player_profiles (chặn ghi trực tiếp user_id, slug, created_at) + bảo vệ xóa/lưu trữ CLB chỉ cho Chủ nhiệm/System Admin
-- 4. Khóa dung lượng (5 MB) và whitelist định dạng ảnh raster trên bucket fcms-private (chặn SVG/HTML/file lạ ở tầng Storage DB)
-- 5. Giới hạn phân trang an toàn (tối đa 500 dòng/lần) & bổ sung index cho admin_list_all_clubs / admin_list_all_users để chống tràn RAM khi hàng triệu người dùng

-- ============================================================================
-- 1. Xóa overload cũ accept_club_invitation(uuid)
-- ============================================================================
drop function if exists public.accept_club_invitation(uuid);

-- ============================================================================
-- 2. Chống mạo danh email & tự động đồng bộ hồ sơ thành viên an toàn
-- ============================================================================
create or replace function public.auto_confirm_new_user()
returns trigger language plpgsql security definer set search_path = auth, public as $$
begin
  if new.email_confirmed_at is null then
    new.email_confirmed_at := now();
    new.raw_app_meta_data := coalesce(new.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('email_auto_confirmed', true);
  end if;
  return new;
end;
$$;

revoke all on function public.auto_confirm_new_user() from public, anon, authenticated;

create or replace function public.claim_player_profile(p_club_id bigint)
returns public.player_profiles
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  row_value public.player_profiles;
  email_value text;
  v_auto_confirmed boolean := coalesce((auth.jwt()->'app_metadata'->>'email_auto_confirmed')::boolean, false);
  v_invited_by_email boolean := false;
begin
  if v_uid is null or not public.is_active_member(p_club_id, v_uid) then
    raise exception 'email_not_verified_or_forbidden';
  end if;

  if exists (
    select 1 from public.player_profiles
    where club_id = p_club_id and user_id = v_uid
  ) then
    select * into row_value
    from public.player_profiles
    where club_id = p_club_id and user_id = v_uid
    order by id asc
    limit 1;
    return row_value;
  end if;

  select lower(email) into email_value from public.profiles where id = v_uid;
  if email_value is null or email_value = '' then
    raise exception 'email_not_verified_or_forbidden';
  end if;

  select exists (
    select 1 from public.club_invitations ci
    where ci.club_id = p_club_id
      and ci.accepted_by = v_uid
      and ci.email is not null
      and lower(ci.email) = email_value
  ) into v_invited_by_email;

  -- Nếu tài khoản chưa xác thực hộp thư thật (auto-confirm), chỉ cho liên kết hồ sơ cũ khi BCN mời đích danh email đó
  if (auth.jwt()->>'email_confirmed_at') is null or (v_auto_confirmed and not v_invited_by_email) then
    raise exception 'email_not_verified_or_forbidden';
  end if;

  select * into row_value
  from public.player_profiles
  where club_id = p_club_id
    and user_id is null
    and email is not null
    and lower(email) = email_value
  order by id asc
  limit 1
  for update;

  if row_value.id is null then
    raise exception 'player_profile_not_found';
  end if;

  update public.player_profiles
  set user_id = v_uid
  where club_id = p_club_id and id = row_value.id
  returning * into row_value;

  return row_value;
end;
$$;

revoke all on function public.claim_player_profile(bigint) from public, anon;
grant execute on function public.claim_player_profile(bigint) to authenticated;

-- Cập nhật accept_club_invitation: tạo/liên kết player_profile an toàn (mã dùng chung không được chiếm hồ sơ email có sẵn)
create or replace function public.accept_club_invitation(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_clean text := trim(coalesce(p_token, ''));
  v_hash text;
  v_inv public.club_invitations;
  v_club public.clubs;
  v_user_profile public.profiles;
  v_member public.club_members;
  v_linked_id bigint;
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;

  select * into v_user_profile from public.profiles where id = v_uid;
  if v_user_profile.id is null then
    raise exception 'profile_not_found';
  end if;

  if v_clean ~* 'token=' then
    v_clean := regexp_replace(v_clean, '^.*[?&#]token=([^&#]+).*$', '\1');
  end if;
  v_clean := trim(v_clean);
  if length(v_clean) < 4 or length(v_clean) > 256 then
    raise exception 'invalid_or_expired_invitation';
  end if;

  v_hash := encode(extensions.digest(v_clean, 'sha256'), 'hex');

  select * into v_inv
  from public.club_invitations
  where (
    invite_code = upper(v_clean)
    or token_hash = v_hash
    or invite_code = v_clean
    or token_hash = encode(extensions.digest(upper(v_clean), 'sha256'), 'hex')
  )
  and status = 'pending'
  and expires_at > now()
  order by id desc
  limit 1
  for update;

  if v_inv.id is null then
    raise exception 'invalid_or_expired_invitation';
  end if;

  if exists (
    select 1 from public.club_members
    where club_id = v_inv.club_id and user_id = v_uid and role = 'owner' and status = 'active'
  ) then
    raise exception 'already_owner_cannot_demote';
  end if;

  select * into v_club from public.clubs where id = v_inv.club_id for update;
  if v_club.id is null or v_club.status <> 'active' or v_club.deleted_at is not null then
    raise exception 'inactive_club';
  end if;

  if v_inv.email is not null and trim(v_inv.email) <> '' then
    if lower(v_inv.email) <> lower(v_user_profile.email) and not public.is_system_admin(v_uid) then
      raise exception 'email_mismatch';
    end if;
  end if;

  insert into public.club_members (
    club_id,
    user_id,
    role,
    status,
    title,
    permissions
  ) values (
    v_inv.club_id,
    v_uid,
    v_inv.role,
    'active',
    coalesce(v_inv.title, 'Thành viên'),
    coalesce(v_inv.permissions, '{}'::jsonb)
  )
  on conflict (club_id, user_id) do update set
    role = excluded.role,
    status = 'active',
    title = excluded.title,
    permissions = excluded.permissions,
    updated_at = now()
  returning * into v_member;

  -- Đảm bảo thành viên có đúng 1 player_profile gắn user_id; chỉ khớp theo email khi lời mời đích danh email đó
  select id into v_linked_id
  from public.player_profiles
  where club_id = v_inv.club_id and user_id = v_uid
  limit 1;

  if v_linked_id is null and v_inv.email is not null and trim(v_inv.email) <> '' then
    update public.player_profiles
    set user_id = v_uid
    where id = (
      select p.id
      from public.player_profiles p
      where p.club_id = v_inv.club_id
        and p.user_id is null
        and p.email is not null
        and lower(p.email) = lower(v_inv.email)
      order by p.id asc
      limit 1
    )
    returning id into v_linked_id;
  end if;

  if v_linked_id is null then
    insert into public.player_profiles (
      club_id,
      user_id,
      full_name,
      email,
      status
    ) values (
      v_inv.club_id,
      v_uid,
      coalesce(nullif(trim(v_user_profile.name), ''), coalesce(v_inv.title, 'Thành viên CLB')),
      case
        when exists (
          select 1 from public.player_profiles p
          where p.club_id = v_inv.club_id
            and p.email is not null
            and lower(p.email) = lower(v_user_profile.email)
        ) then null
        else v_user_profile.email
      end,
      'active'
    );
  end if;

  update public.club_invitations
  set status = 'accepted',
      accepted_at = now(),
      accepted_by = v_uid,
      updated_at = now()
  where id = v_inv.id;

  insert into public.audit_logs (club_id, actor_id, action, subject_type, subject_id)
  values (v_inv.club_id, v_uid, 'invitation.accepted', 'ClubInvitation', v_inv.id);

  return jsonb_build_object(
    'id', v_inv.club_id,
    'club_name', v_club.name,
    'role', v_member.role,
    'title', v_member.title,
    'permissions', v_member.permissions
  );
end;
$$;

revoke all on function public.accept_club_invitation(text) from public, anon;
grant execute on function public.accept_club_invitation(text) to authenticated;

-- RPC đồng bộ an toàn player_profiles còn thiếu cho club_members đang hoạt động (thay vì client tự INSERT user_id)
create or replace function public.sync_missing_club_player_profiles(p_club_id bigint)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_created integer := 0;
  v_rec record;
begin
  if v_uid is null or (not public.is_active_member(p_club_id, v_uid) and not public.is_system_admin(v_uid)) then
    raise exception 'forbidden';
  end if;

  for v_rec in
    select
      m.user_id,
      coalesce(nullif(trim(pr.name), ''), coalesce(nullif(trim(m.title), ''), 'Thành viên CLB')) as full_name,
      pr.email
    from public.club_members m
    left join public.profiles pr on pr.id = m.user_id
    where m.club_id = p_club_id
      and m.status = 'active'
      and not exists (
        select 1 from public.player_profiles pp
        where pp.club_id = p_club_id and pp.user_id = m.user_id
      )
  loop
    insert into public.player_profiles (
      club_id,
      user_id,
      full_name,
      email,
      status
    ) values (
      p_club_id,
      v_rec.user_id,
      v_rec.full_name,
      case
        when v_rec.email is null or exists (
          select 1 from public.player_profiles pp
          where pp.club_id = p_club_id
            and pp.email is not null
            and lower(pp.email) = lower(v_rec.email)
        ) then null
        else lower(v_rec.email)
      end,
      'active'
    );
    v_created := v_created + 1;
  end loop;

  return v_created;
end;
$$;

revoke all on function public.sync_missing_club_player_profiles(bigint) from public, anon;
grant execute on function public.sync_missing_club_player_profiles(bigint) to authenticated;

-- Cập nhật get_my_club_membership: chỉ khớp chức danh BCN qua p.user_id = v_user_id (không khớp mù theo email chưa xác thực)
create or replace function public.get_my_club_membership(p_club_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_is_sysadmin boolean := false;
  v_member record;
  v_board_title text := null;
  v_role text := 'member';
  v_title text := '';
  v_perms jsonb := '{}'::jsonb;
  v_is_owner boolean := false;
  v_is_co_owner boolean := false;
  v_can_view_fin boolean := false;
  v_can_manage_fin boolean := false;
  v_can_manage_ros boolean := false;
  v_can_manage_clb boolean := false;
  v_can_view_inv boolean := false;
  v_can_manage_inv boolean := false;
  v_can_view_act boolean := false;
  v_can_manage_act boolean := false;
  v_can_manage_att boolean := false;
begin
  if v_user_id is null then
    raise exception 'Unauthorized: Chưa đăng nhập';
  end if;

  select coalesce(is_system_admin, false) into v_is_sysadmin
  from public.profiles
  where id = v_user_id;

  if v_is_sysadmin then
    return jsonb_build_object(
      'club_id', p_club_id,
      'user_id', v_user_id,
      'role', 'owner',
      'title', 'Hệ Thống Admin',
      'permissions', jsonb_build_object(
        'can_view_finance', true,
        'can_manage_finance', true,
        'can_manage_roster', true,
        'can_manage_club', true,
        'can_manage_inventory', true,
        'can_view_inventory', true,
        'can_manage_activities', true,
        'can_view_activities', true,
        'can_manage_attendance', true,
        'can_view_attendance', true
      ),
      'is_owner', true,
      'is_co_owner', true,
      'is_system_admin', true,
      'can_view_finance', true,
      'can_manage_finance', true,
      'can_manage_roster', true,
      'can_manage_club', true,
      'can_manage_inventory', true,
      'can_view_inventory', true,
      'can_manage_activities', true,
      'can_view_activities', true,
      'can_manage_attendance', true,
      'can_view_attendance', true
    );
  end if;

  select role, title, coalesce(permissions, '{}'::jsonb) as permissions
  into v_member
  from public.club_members
  where club_id = p_club_id and user_id = v_user_id and status = 'active'
  limit 1;

  if v_member is null then
    raise exception 'Forbidden: Không phải thành viên hoạt động của CLB';
  end if;

  v_role := v_member.role;
  v_title := coalesce(v_member.title, '');
  v_perms := v_member.permissions;
  v_is_owner := (v_role = 'owner');
  v_is_co_owner := (v_role = 'co_owner' or lower(v_title) ~* 'phó chủ nhiệm');

  select bm.title into v_board_title
  from public.club_board_members bm
  join public.player_profiles p on p.id = bm.player_id and p.club_id = bm.club_id
  where bm.club_id = p_club_id
    and bm.archived_at is null
    and p.user_id = v_user_id
  limit 1;

  if v_is_owner or v_is_co_owner then
    return jsonb_build_object(
      'club_id', p_club_id,
      'user_id', v_user_id,
      'role', v_role,
      'title', v_title,
      'board_title', v_board_title,
      'permissions', v_perms,
      'is_owner', v_is_owner,
      'is_co_owner', v_is_co_owner,
      'is_system_admin', false,
      'can_view_finance', true,
      'can_manage_finance', true,
      'can_manage_roster', true,
      'can_manage_club', true,
      'can_manage_inventory', true,
      'can_view_inventory', true,
      'can_manage_activities', true,
      'can_view_activities', true,
      'can_manage_attendance', true,
      'can_view_attendance', true
    );
  end if;

  v_can_manage_fin := coalesce((v_perms->>'can_manage_finance')::boolean, (
    v_role in ('general_manager', 'treasurer')
    or lower(v_title) ~* '(thủ quỹ|kế toán)'
  ));
  v_can_view_fin := v_can_manage_fin or coalesce((v_perms->>'can_view_finance')::boolean, (
    v_role in ('general_manager', 'treasurer')
    or lower(v_title) ~* '(thủ quỹ|kế toán)'
  ));

  v_can_manage_ros := coalesce((v_perms->>'can_manage_roster')::boolean, (
    v_role in ('general_manager', 'hr_manager', 'sporting_manager')
  ));

  v_can_manage_clb := coalesce((v_perms->>'can_manage_club')::boolean, (
    v_role = 'general_manager'
  ));

  v_can_manage_inv := coalesce((v_perms->>'can_manage_inventory')::boolean, (
    v_role in ('general_manager', 'equipment_manager')
  ));
  v_can_view_inv := v_can_manage_inv or coalesce((v_perms->>'can_view_inventory')::boolean, (
    v_role in ('general_manager', 'equipment_manager', 'sporting_manager')
  ));

  v_can_manage_act := coalesce((v_perms->>'can_manage_activities')::boolean, (
    v_role = 'general_manager'
    or lower(v_title) ~* '(truyền thông|đối ngoại|media)'
  ));
  v_can_view_act := v_can_manage_act;

  v_can_manage_att := coalesce((v_perms->>'can_manage_attendance')::boolean, false);

  return jsonb_build_object(
    'club_id', p_club_id,
    'user_id', v_user_id,
    'role', v_role,
    'title', v_title,
    'board_title', v_board_title,
    'permissions', v_perms,
    'is_owner', false,
    'is_co_owner', false,
    'is_system_admin', false,
    'can_view_finance', v_can_view_fin,
    'can_manage_finance', v_can_manage_fin,
    'can_manage_roster', v_can_manage_ros,
    'can_manage_club', v_can_manage_clb,
    'can_manage_inventory', v_can_manage_inv,
    'can_view_inventory', v_can_view_inv,
    'can_manage_activities', v_can_manage_act,
    'can_view_activities', v_can_view_act,
    'can_manage_attendance', v_can_manage_att,
    'can_view_attendance', true
  );
end;
$$;

revoke all on function public.get_my_club_membership(bigint) from public, anon;
grant execute on function public.get_my_club_membership(bigint) to authenticated;

-- Cập nhật get_my_club_notifications: nhắc quỹ cá nhân chỉ khớp đúng p.user_id = v_uid
create or replace function public.get_my_club_notifications(p_club_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_today date := (now() at time zone 'Asia/Ho_Chi_Minh')::date;
  v_month_start date := date_trunc('month', (now() at time zone 'Asia/Ho_Chi_Minh')::date)::date;
  v_read_keys jsonb := '[]'::jsonb;
  v_items jsonb := '[]'::jsonb;
  v_can_fin boolean;
  v_can_inv boolean;
  v_can_roster boolean;
  v_can_act boolean;
  v_rec record;
  v_count integer;
  v_max_id bigint;
  v_unread integer := 0;
begin
  if v_uid is null then
    return jsonb_build_object('items', '[]'::jsonb, 'unread_count', 0);
  end if;

  if not public.is_active_member(p_club_id, v_uid) and not public.is_system_admin(v_uid) then
    return jsonb_build_object('items', '[]'::jsonb, 'unread_count', 0);
  end if;

  select coalesce(notification_read_keys, '[]'::jsonb)
  into v_read_keys
  from public.club_members
  where club_id = p_club_id and user_id = v_uid and status = 'active';

  v_read_keys := coalesce(v_read_keys, '[]'::jsonb);

  v_can_fin := public.can_view_finance(p_club_id, v_uid);
  v_can_inv := public.can_view_inventory(p_club_id, v_uid);
  v_can_roster := public.can_manage_roster(p_club_id, v_uid);
  v_can_act := public.can_view_activities(p_club_id, v_uid);

  for v_rec in
    select id, team_name, training_date, training_time, location
    from public.team_trainings
    where club_id = p_club_id
      and training_status = 'scheduled'
      and training_date between v_today and (v_today + 3)
    order by training_date asc, training_time asc
    limit 5
  loop
    v_items := v_items || jsonb_build_array(
      jsonb_build_object(
        'key', 'training:' || v_rec.id || ':' || to_char(v_rec.training_date, 'YYYY-MM-DD'),
        'tone', case when v_rec.training_date = v_today then 'warning' else 'info' end,
        'title', case when v_rec.training_date = v_today then 'Lịch tập hôm nay · ' else 'Lịch tập sắp tới · ' end || v_rec.team_name,
        'body', to_char(v_rec.training_date, 'DD/MM/YYYY') || ' lúc ' || v_rec.training_time || ' tại ' || v_rec.location,
        'href', '#attendance',
        'date', to_char(v_rec.training_date, 'YYYY-MM-DD')
      )
    );
  end loop;

  for v_rec in
    select id, full_name, date_of_birth
    from public.player_profiles
    where club_id = p_club_id
      and status = 'active'
      and date_of_birth is not null
      and to_char(date_of_birth, 'MM-DD') in (
        to_char(v_today, 'MM-DD'),
        to_char(v_today + 1, 'MM-DD'),
        to_char(v_today + 2, 'MM-DD'),
        to_char(v_today + 3, 'MM-DD')
      )
    order by to_char(date_of_birth, 'MM-DD') asc, full_name asc
    limit 5
  loop
    v_items := v_items || jsonb_build_array(
      jsonb_build_object(
        'key', 'birthday:' || v_rec.id || ':' || extract(year from v_today)::int,
        'tone', 'gold',
        'title', case
          when to_char(v_rec.date_of_birth, 'MM-DD') = to_char(v_today, 'MM-DD')
            then 'Chúc mừng sinh nhật hôm nay · ' || v_rec.full_name
          else 'Sinh nhật sắp tới · ' || v_rec.full_name
        end,
        'body', 'Ngày sinh: ' || to_char(v_rec.date_of_birth, 'DD/MM/YYYY'),
        'href', case when v_can_act then '#activities' else '#members' end,
        'date', to_char(v_today, 'YYYY-MM-DD')
      )
    );
  end loop;

  if v_can_act then
    for v_rec in
      select id, title, event_date
      from public.club_celebrations
      where club_id = p_club_id
        and approval_status = 'approved'
        and event_date between v_today and (v_today + 7)
      order by event_date asc
      limit 3
    loop
      v_items := v_items || jsonb_build_array(
        jsonb_build_object(
          'key', 'celebration:' || v_rec.id || ':' || to_char(v_rec.event_date, 'YYYY-MM-DD'),
          'tone', 'gold',
          'title', 'Sự kiện CLB · ' || v_rec.title,
          'body', 'Diễn ra ngày ' || to_char(v_rec.event_date, 'DD/MM/YYYY'),
          'href', '#activities',
          'date', to_char(v_rec.event_date, 'YYYY-MM-DD')
        )
      );
    end loop;
  end if;

  if exists (
    select 1
    from public.player_profiles p
    join public.team_players tp on tp.club_id = p.club_id and tp.player_id = p.id
    where p.club_id = p_club_id
      and p.status in ('active', 'injured')
      and p.user_id = v_uid
      and coalesce(public.get_player_team_dues_rate(p_club_id, tp.team_id, p.id, v_month_start), 0) > 0
      and not exists (
        select 1
        from public.team_dues_entries e
        where e.club_id = p_club_id
          and e.team_id = tp.team_id
          and e.player_id = p.id
          and e.month = v_month_start
          and e.status in ('paid', 'exempt')
      )
  ) then
    v_items := v_items || jsonb_build_array(
      jsonb_build_object(
        'key', 'my_dues:' || to_char(v_month_start, 'YYYY-MM'),
        'tone', 'warning',
        'title', 'Nhắc đóng quỹ tháng ' || to_char(v_month_start, 'MM/YYYY'),
        'body', 'Hồ sơ thành viên của bạn chưa ghi nhận hoàn tất quỹ tháng này.',
        'href', case when v_can_fin then '#dues' else '#profile' end,
        'date', to_char(v_today, 'YYYY-MM-DD')
      )
    );
  end if;

  if v_can_fin then
    select count(*), max(id)
    into v_count, v_max_id
    from public.transaction_approvals
    where club_id = p_club_id and status = 'pending';

    if coalesce(v_count, 0) > 0 then
      v_items := v_items || jsonb_build_array(
        jsonb_build_object(
          'key', 'fin_approval:' || v_max_id || ':' || v_count,
          'tone', 'warning',
          'title', 'Có ' || v_count || ' khoản thu/chi chờ phê duyệt',
          'body', 'Kiểm tra và phê duyệt trên Sổ thu chi CLB.',
          'href', '#finance',
          'date', to_char(v_today, 'YYYY-MM-DD')
        )
      );
    end if;
  end if;

  if v_can_inv then
    select count(*)
    into v_count
    from public.inventory_items
    where club_id = p_club_id
      and archived = false
      and quantity <= low_stock_threshold;

    if coalesce(v_count, 0) > 0 then
      v_items := v_items || jsonb_build_array(
        jsonb_build_object(
          'key', 'low_stock:' || v_count || ':' || to_char(v_today, 'YYYY-MM'),
          'tone', 'warning',
          'title', 'Cảnh báo kho sắp hết (' || v_count || ' vật tư)',
          'body', 'Một số trang bị chạm hoặc dưới mức tồn tối thiểu.',
          'href', '#inventory',
          'date', to_char(v_today, 'YYYY-MM-DD')
        )
      );
    end if;

    select count(*), max(id)
    into v_count, v_max_id
    from public.inventory_movements
    where club_id = p_club_id
      and type in ('damaged', 'lost')
      and created_at >= (now() - interval '7 days');

    if coalesce(v_count, 0) > 0 then
      v_items := v_items || jsonb_build_array(
        jsonb_build_object(
          'key', 'inv_incident:' || v_max_id,
          'tone', 'danger',
          'title', 'Phát sinh ' || v_count || ' sự cố hỏng/mất thiết bị (7 ngày qua)',
          'body', 'Xem chi tiết trong Báo cáo hỏng/mất tại Kho trang bị.',
          'href', '#inventory',
          'date', to_char(v_today, 'YYYY-MM-DD')
        )
      );
    end if;
  end if;

  if v_can_roster then
    select count(*), max(id)
    into v_count, v_max_id
    from public.recruitment_applications
    where club_id = p_club_id
      and status = 'new';

    if coalesce(v_count, 0) > 0 then
      v_items := v_items || jsonb_build_array(
        jsonb_build_object(
          'key', 'recruitment:' || v_max_id || ':' || v_count,
          'tone', 'info',
          'title', 'Có ' || v_count || ' hồ sơ ứng viên mới đăng ký',
          'body', 'Xem và xét duyệt hồ sơ trong mục Tuyển dụng CLB.',
          'href', '#recruitment',
          'date', to_char(v_today, 'YYYY-MM-DD')
        )
      );
    end if;
  end if;

  select
    coalesce(
      jsonb_agg(
        elem || jsonb_build_object('read', (v_read_keys ? (elem->>'key')))
      ),
      '[]'::jsonb
    ),
    coalesce(
      count(*) filter (where not (v_read_keys ? (elem->>'key'))),
      0
    )
  into v_items, v_unread
  from jsonb_array_elements(v_items) as elem;

  return jsonb_build_object(
    'items', v_items,
    'unread_count', v_unread
  );
end;
$$;

revoke all on function public.get_my_club_notifications(bigint) from public, anon;
grant execute on function public.get_my_club_notifications(bigint) to authenticated;

-- ============================================================================
-- 3. Khóa quyền ghi theo cột cho public.clubs và public.player_profiles
-- ============================================================================
revoke insert, update, delete on public.clubs from authenticated;
grant update (
  name,
  description,
  city,
  home_ground,
  format,
  formats,
  status,
  is_discoverable,
  avatar_path,
  background_path,
  deleted_at,
  maintenance_fee,
  activity_start_date,
  updated_at
) on public.clubs to authenticated;

-- Chỉ Chủ nhiệm (owner) hoặc System Admin mới được lưu trữ / xóa mềm CLB (status / deleted_at)
create or replace function public.enforce_club_lifecycle_owner()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if auth.uid() is not null and (
    new.deleted_at is distinct from old.deleted_at
    or new.status is distinct from old.status
  ) then
    if not public.is_system_admin(auth.uid())
       and coalesce(public.club_role(old.id, auth.uid())::text, '') <> 'owner' then
      raise exception 'only_owner_or_admin_can_archive_club';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_club_lifecycle_owner() from public, anon, authenticated;

drop trigger if exists trg_enforce_club_lifecycle_owner on public.clubs;
create trigger trg_enforce_club_lifecycle_owner
  before update on public.clubs
  for each row execute function public.enforce_club_lifecycle_owner();

-- Chặn quản lý nhân sự ghi đè trực tiếp cột user_id hoặc club_id trên player_profiles
revoke insert, update on public.player_profiles from authenticated;
grant insert (
  club_id,
  full_name,
  email,
  phone,
  date_of_birth,
  jersey_number,
  position,
  preferred_foot,
  status,
  notes,
  team_id,
  avatar_path,
  academic_year
) on public.player_profiles to authenticated;

grant update (
  full_name,
  email,
  phone,
  date_of_birth,
  jersey_number,
  position,
  preferred_foot,
  status,
  notes,
  team_id,
  avatar_path,
  academic_year
) on public.player_profiles to authenticated;

-- ============================================================================
-- 4. Khóa dung lượng (5 MB) & định dạng ảnh raster trên bucket fcms-private
-- ============================================================================
update storage.buckets
set public = false,
    file_size_limit = 5242880,
    allowed_mime_types = array[
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/gif',
      'image/avif'
    ]
where id = 'fcms-private';

-- ============================================================================
-- 5. Chống tràn RAM Admin Portal (giới hạn phân trang <= 500 dòng) & Index tăng tốc
-- ============================================================================
create index if not exists profiles_created_at_idx
  on public.profiles (created_at desc);

create index if not exists clubs_active_created_at_idx
  on public.clubs (created_at desc)
  where deleted_at is null;

create index if not exists player_profiles_club_user_idx
  on public.player_profiles (club_id, user_id)
  where user_id is not null;

create index if not exists club_members_user_status_idx
  on public.club_members (user_id, status);

drop function if exists public.admin_list_all_clubs();
create or replace function public.admin_list_all_clubs(
  p_limit integer default 200,
  p_offset integer default 0,
  p_search text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_clubs jsonb;
  v_limit integer := greatest(1, least(coalesce(p_limit, 200), 500));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_q text := nullif(lower(trim(coalesce(p_search, ''))), '');
begin
  if not public.is_system_admin(auth.uid()) then
    raise exception 'forbidden_admin_only';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', sub.id,
        'name', sub.name,
        'description', coalesce(sub.description, ''),
        'city', coalesce(sub.city, ''),
        'home_ground', coalesce(sub.home_ground, ''),
        'format', sub.format,
        'formats', coalesce(sub.formats, jsonb_build_array(sub.format)),
        'status', sub.status,
        'activity_start_date', coalesce(sub.activity_start_date, sub.created_at::date),
        'created_at', sub.created_at,
        'avatar_version', sub.avatar_path,
        'background_version', sub.background_path,
        'owner_name', coalesce(sub.owner_name, 'Chưa có'),
        'owner_email', coalesce(sub.owner_email, '—'),
        'member_count', (
          select count(*)
          from public.club_members m
          where m.club_id = sub.id and m.status = 'active'
        ),
        'player_count', (
          select count(*)
          from public.player_profiles p
          where p.club_id = sub.id
        )
      )
      order by sub.created_at desc
    ),
    '[]'::jsonb
  ) into v_clubs
  from (
    select
      c.id,
      c.name,
      c.description,
      c.city,
      c.home_ground,
      c.format,
      c.formats,
      c.status,
      c.activity_start_date,
      c.created_at,
      c.avatar_path,
      c.background_path,
      owner_p.name as owner_name,
      owner_p.email as owner_email
    from public.clubs c
    left join lateral (
      select cm.user_id
      from public.club_members cm
      where cm.club_id = c.id and cm.role = 'owner' and cm.status = 'active'
      order by cm.id asc
      limit 1
    ) owner_m on true
    left join public.profiles owner_p on owner_p.id = owner_m.user_id
    where c.deleted_at is null
      and (
        v_q is null
        or lower(c.name) like '%' || v_q || '%'
        or lower(coalesce(c.city, '')) like '%' || v_q || '%'
        or lower(coalesce(owner_p.name, '')) like '%' || v_q || '%'
        or lower(coalesce(owner_p.email, '')) like '%' || v_q || '%'
      )
    order by c.created_at desc
    limit v_limit
    offset v_offset
  ) sub;

  return v_clubs;
end;
$$;

revoke all on function public.admin_list_all_clubs(integer, integer, text) from public, anon;
grant execute on function public.admin_list_all_clubs(integer, integer, text) to authenticated;

drop function if exists public.admin_list_all_users();
create or replace function public.admin_list_all_users(
  p_limit integer default 200,
  p_offset integer default 0,
  p_search text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_users jsonb;
  v_limit integer := greatest(1, least(coalesce(p_limit, 200), 500));
  v_offset integer := greatest(0, coalesce(p_offset, 0));
  v_q text := nullif(lower(trim(coalesce(p_search, ''))), '');
begin
  if not public.is_system_admin(auth.uid()) then
    raise exception 'forbidden_admin_only';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'id', sub.id,
        'name', coalesce(sub.name, 'Người dùng'),
        'email', sub.email,
        'avatar_path', sub.avatar_path,
        'is_system_admin', coalesce(sub.is_system_admin, false),
        'is_active', coalesce(sub.is_active, true),
        'created_at', sub.created_at,
        'updated_at', sub.updated_at,
        'club_count', (
          select count(*)
          from public.club_members m
          where m.user_id = sub.id and m.status = 'active'
        )
      )
      order by sub.created_at desc
    ),
    '[]'::jsonb
  ) into v_users
  from (
    select
      p.id,
      p.name,
      p.email,
      p.avatar_path,
      p.is_system_admin,
      p.is_active,
      p.created_at,
      p.updated_at
    from public.profiles p
    where (
      v_q is null
      or lower(coalesce(p.name, '')) like '%' || v_q || '%'
      or lower(coalesce(p.email, '')) like '%' || v_q || '%'
    )
    order by p.created_at desc
    limit v_limit
    offset v_offset
  ) sub;

  return v_users;
end;
$$;

revoke all on function public.admin_list_all_users(integer, integer, text) from public, anon;
grant execute on function public.admin_list_all_users(integer, integer, text) to authenticated;
