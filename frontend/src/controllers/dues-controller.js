import { formatMonth } from '../utils.js';
import { downloadDuesTemplate, parseDuesImport } from '../spreadsheets.js';

export function createDuesController(ctx) {
  async function handleAction(a, el) {
    if (a === 'record-dues') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Ghi quỹ')) return true;
      const person = ctx.state.dues.find(
        (x) => String(x.player_id) === el.dataset.id
      );
      const team = person?.teams.find(
        (x) => String(x.team_id) === el.dataset.team
      );
      if (!person || !team) return true;

      return ctx.dialog(
        'Ghi quỹ tháng',
        `${ctx.e(person.name)} · Đội ${ctx.e(team.name)} · Tháng ${ctx.e(formatMonth(ctx.state.duesMonth))} · ${ctx.e(ctx.number(team.amount))} đ. Chỉ ghi nhận riêng cho đội này, không ảnh hưởng các đội khác.`,
        ctx.select('status', 'Hình thức', [
          ['paid', 'Đã đóng'],
          ['exempt', 'Miễn đóng'],
        ]) +
          ctx
            .field(
              'months',
              'Số tháng liên tiếp (bao gồm tháng đã chọn)',
              1,
              'number',
              true
            )
            .replace('min="0" max="999"', 'min="1" max="24"'),
        (form) =>
          ctx.submit(form, 'dues', async (data) => {
            await ctx.api.post(ctx.base('/dues'), {
              player_id: person.player_id,
              team_id: team.team_id,
              month: ctx.state.duesMonth,
              months: data.months,
              status: data.status,
              idempotency_key:
                form.dataset.idempotencyKey || (form.dataset.idempotencyKey = crypto.randomUUID()),
            });
            await ctx.loadView();
            ctx.toast(`Đã ghi quỹ cho đội ${team.name}.`);
          })
      );
    }

    if (a === 'correct-dues') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Sửa trạng thái quỹ')) return true;
      const person = ctx.state.dues.find(
        (x) => String(x.player_id) === el.dataset.id
      );
      const team = person?.teams.find(
        (x) => String(x.team_id) === el.dataset.team
      );
      if (!person || !team) return true;

      const old = ['paid', 'exempt'].includes(team.status)
        ? team.status
        : 'unpaid';

      return ctx.dialog(
        'Sửa trạng thái đóng quỹ',
        `${ctx.e(person.name)} · ${ctx.e(team.name)} · Tháng ${ctx.e(formatMonth(ctx.state.duesMonth))} · ${ctx.e(ctx.number(team.amount))} đ. Sổ thu chi sẽ được điều chỉnh tương ứng; thay đổi này có lưu lý do.`,
        ctx.select(
          'status',
          'Trạng thái đúng',
          [
            ['unpaid', 'Chưa đóng'],
            ['paid', 'Đã đóng'],
            ['exempt', 'Miễn đóng'],
          ],
          old
        ) + ctx.field('reason', 'Lý do điều chỉnh', '', 'text', true),
        (form) =>
          ctx.submit(form, 'dues-correction', async (data) => {
            await ctx.api.patch(ctx.base('/dues'), {
              player_id: person.player_id,
              team_id: team.team_id,
              month: ctx.state.duesMonth,
              expected_status: old,
              status: data.status,
              reason: data.reason,
            });
            await ctx.loadView();
            ctx.toast('Đã điều chỉnh trạng thái quỹ.');
          })
      );
    }

    if (a === 'record-team-dues') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Ghi quỹ thành viên')) return true;
      const person = ctx.state.members.find(
        (x) => String(x.id) === el.dataset.id
      );
      if (!person) return true;

      const date = ctx.vietnamCalendarDate();
      const month = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;

      const activeTeamId = el.dataset.team || ctx.state.teamRosterId || null;
      const activeTeam = ctx.state.teams.find((t) => String(t.id) === String(activeTeamId));

      return ctx.dialog(
        'Ghi quỹ thành viên',
        `${ctx.e(person.full_name)}${activeTeam ? ` · Đội ${ctx.e(activeTeam.name)}` : ''}. Chỉ ghi nhận riêng cho đội đã chọn.`,
        ctx.field('month', 'Tháng bắt đầu', month, 'month', true) +
          ctx.select('status', 'Hình thức', [
            ['paid', 'Đã đóng'],
            ['exempt', 'Miễn đóng'],
          ]) +
          ctx
            .field('months', 'Số tháng liên tiếp', 1, 'number', true)
            .replace('min="0" max="999"', 'min="1" max="24"'),
        (form) =>
          ctx.submit(form, 'dues', async (data) => {
            await ctx.api.post(ctx.base('/dues'), {
              player_id: person.id,
              team_id: activeTeamId ? Number(activeTeamId) : null,
              month: data.month,
              months: data.months,
              status: data.status,
              idempotency_key:
                form.dataset.idempotencyKey || (form.dataset.idempotencyKey = crypto.randomUUID()),
            });
            await ctx.loadView();
            ctx.toast('Đã ghi quỹ.');
          })
      );
    }

    if (a === 'edit-dues-rate') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Chỉnh sửa quỹ đội')) return true;
      const team = ctx.state.teams.find((t) => String(t.id) === el.dataset.id);
      if (!team) return true;

      const today = ctx.vietnamCalendarDate();
      const firstMonth = new Date(
        today.getFullYear(),
        today.getMonth() + (today.getDate() >= 3 ? 1 : 0),
        1
      );
      const month = `${firstMonth.getFullYear()}-${String(firstMonth.getMonth() + 1).padStart(2, '0')}`;

      return ctx.dialog(
        'Chỉnh sửa quỹ đội',
        `Đội ${ctx.e(team.name)}. Mức quỹ áp dụng sớm nhất tháng này nếu chỉnh trước ngày 3, hoặc tháng sau từ ngày 3.`,
        ctx
          .field('dues_amount', 'Mức quỹ mỗi tháng (đồng)', '', 'number', true)
          .replace('min="0" max="999"', 'min="0" max="1000000000000"') +
          ctx.field('dues_month', 'Tháng áp dụng đề xuất', month, 'month', true),
        (form) =>
          ctx.submit(form, 'dues-rate', async (data) => {
            await ctx.api.patch(ctx.base(`/teams/${team.id}/dues-rate`), data);
            await ctx.loadView();
            ctx.toast('Đã cập nhật quỹ đội.');
          })
      );
    }

    if (a === 'import-dues') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Nhập Excel đóng quỹ')) return true;
      const info =
        `<div class="lineup-editor">` +
        `<p>Hỗ trợ file <strong>.xlsx</strong> (tối đa 500 dòng, 5 MB). Ghi đóng hoặc miễn quỹ riêng theo từng đội và <strong>tự động tạo bút toán Thu trong Sổ thu chi</strong> kèm đầy đủ Ngày, Danh mục, Người thu / nộp và Ghi chú / Chứng từ. Dòng ví dụ <strong>VD</strong> được tự động bỏ qua.</p>` +
        `<div style="margin-bottom:0.75rem;"><button type="button" class="button secondary" data-download-dues-template>Tải mẫu Excel Đóng quỹ</button></div>` +
        `<div class="field"><label for="dues-import-file">File Đóng quỹ (.xlsx)</label><input id="dues-import-file" type="file" name="dues_file" accept=".xlsx" required></div>` +
        `</div>`;

      const modal = ctx.dialog(
        'Nhập Đóng quỹ từ Excel',
        'Các khoản đã đóng từ trước sẽ tự động được bỏ qua để không thu trùng hai lần.',
        info,
        (form) =>
          ctx.submit(
            form,
            'import-dues',
            async () => {
              const file = form.elements.dues_file?.files?.[0];
              const rows = await parseDuesImport(file, {
                defaultMonth: ctx.state.duesMonth,
                today: ctx.vietnamToday(),
              });
              const res = await ctx.api.post(ctx.base('/dues/import'), { rows });
              const d = res.data || {};
              await ctx.loadView();
              ctx.toast(
                `Đã ghi nhận ${d.recorded ?? rows.length} dòng đóng quỹ${d.skipped ? ` (bỏ qua ${d.skipped} dòng đã hoàn tất)` : ''}${Number(d.total_amount) > 0 ? ` · Ghi Sổ thu chi: ${ctx.number(d.total_amount)} đ` : ''}.`
              );
            },
            'Xác nhận nhập'
          ),
        'Xác nhận nhập'
      );

      modal
        .querySelector('[data-download-dues-template]')
        ?.addEventListener('click', () =>
          downloadDuesTemplate(ctx.state.teams, ctx.state.duesMonth).catch((err) =>
            ctx.toast(err.message, true)
          )
        );
      return modal;
    }

    if (a === 'maintenance-fee-settings') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Cài đặt phí duy trì')) return true;
      const club = ctx.currentClub();
      const currentFee = club.maintenance_fee ?? 50000;

      return ctx.dialog(
        'Cài đặt phí duy trì',
        'Mức phí hàng tháng áp dụng cho các thành viên ở trạng thái Tạm ngưng sinh hoạt. Mặc định là 50.000 đ/tháng.',
        ctx.field('maintenance_fee', 'Mức phí duy trì mỗi tháng (đồng)', currentFee, 'number', true)
          .replace('min="0" max="999"', 'min="0" max="1000000000"'),
        (form) =>
          ctx.submit(form, 'maintenance-fee', async (data) => {
            await ctx.api.patch(ctx.base(''), { maintenance_fee: Number(data.maintenance_fee) });
            club.maintenance_fee = Number(data.maintenance_fee);
            await ctx.loadView();
            ctx.toast('Đã cập nhật mức phí duy trì.');
          })
      );
    }

    return false;
  }

  return {
    handleAction,
  };
}
