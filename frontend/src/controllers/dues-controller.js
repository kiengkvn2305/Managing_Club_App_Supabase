import { formatMonth } from '../utils.js';
import { downloadDuesTemplate, parseDuesImport, exportDues } from '../spreadsheets.js';
import { monthYearControl } from '../components/ui.js';
import { summarizeMemberDues, getFilteredDuesRows, DUES_PER_PAGE } from '../dues-page.js';

export function createDuesController(ctx) {
  async function handleAction(a, el) {
    if (a === 'record-dues') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Ghi quỹ')) return true;
      const person = ctx.state.dues.find(
        (x) => String(x.player_id) === el.dataset.id
      );
      if (!person) return true;
      const summary = summarizeMemberDues(person);
      const dueAmount = summary.unpaidAmount > 0 ? summary.unpaidAmount : summary.totalAmount;

      return ctx.dialog(
        'Ghi quỹ tháng',
        `${ctx.e(person.name)} · ${ctx.e(summary.teamNames || 'Thành viên CLB')} · Tháng ${ctx.e(formatMonth(ctx.state.duesMonth))} · Tổng cần thu: ${ctx.e(ctx.number(dueAmount))} đ${summary.breakdown ? ` (${ctx.e(summary.breakdown)})` : ''}. Ghi nhận gộp cho toàn bộ đội tham gia trong tháng.`,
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
              team_id: null,
              month: ctx.state.duesMonth,
              months: data.months,
              status: data.status,
              idempotency_key:
                form.dataset.idempotencyKey || (form.dataset.idempotencyKey = crypto.randomUUID()),
            });
            await ctx.loadView({ preserveScroll: true });
            ctx.toast(`Đã ghi quỹ cho ${person.name}.`);
          })
      );
    }

    if (a === 'correct-dues') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Sửa trạng thái quỹ')) return true;
      const person = ctx.state.dues.find(
        (x) => String(x.player_id) === el.dataset.id
      );
      if (!person) return true;
      const summary = summarizeMemberDues(person);
      const old = ['paid', 'exempt'].includes(summary.status)
        ? summary.status
        : 'unpaid';

      return ctx.dialog(
        'Sửa trạng thái đóng quỹ',
        `${ctx.e(person.name)} · ${ctx.e(summary.teamNames || 'Thành viên CLB')} · Tháng ${ctx.e(formatMonth(ctx.state.duesMonth))} · Tổng quỹ tháng: ${ctx.e(ctx.number(summary.totalAmount))} đ${summary.breakdown ? ` (${ctx.e(summary.breakdown)})` : ''}. Sổ thu chi sẽ được điều chỉnh tương ứng; thay đổi này có lưu lý do.`,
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
              month: ctx.state.duesMonth,
              status: data.status,
              reason: data.reason,
            });
            await ctx.loadView({ preserveScroll: true });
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

      return ctx.dialog(
        'Ghi quỹ thành viên',
        `${ctx.e(person.full_name)}. Ghi nhận gộp cho các đội thành viên tham gia.`,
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
              team_id: null,
              month: data.month,
              months: data.months,
              status: data.status,
              idempotency_key:
                form.dataset.idempotencyKey || (form.dataset.idempotencyKey = crypto.randomUUID()),
            });
            await ctx.loadView({ preserveScroll: true });
            ctx.toast('Đã ghi quỹ.');
          })
      );
    }

    if (a === 'edit-dues-rate') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Chỉnh sửa quỹ đội')) return true;
      const team = ctx.state.teams.find((t) => String(t.id) === el.dataset.id);
      if (!team) return true;

      const month = ctx.vietnamToday().slice(0, 7);

      return ctx.dialog(
        'Chỉnh sửa quỹ đội',
        `Đội ${ctx.e(team.name)}. Có thể chọn tháng đã qua; khoản đã đóng và giao dịch thu chi đã ghi vẫn giữ nguyên.`,
        ctx
          .field('dues_amount', 'Mức quỹ mỗi tháng (đồng)', '', 'number', true)
          .replace('min="0" max="999"', 'min="0" max="1000000000000"') +
          monthYearControl('dues_month', 'Tháng bắt đầu áp dụng', month),
        (form) =>
          ctx.submit(form, 'dues-rate', async (data) => {
            await ctx.api.patch(ctx.base(`/teams/${team.id}/dues-rate`), {
              dues_amount: data.dues_amount,
              dues_month: `${data.dues_month_year}-${data.dues_month_month}`,
            });
            await ctx.loadView();
            ctx.toast('Đã cập nhật quỹ đội.');
          })
      );
    }

    if (a === 'export-dues') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_view_finance, 'Xuất Excel đóng quỹ')) return true;
      const rows = getFilteredDuesRows(ctx.state.dues);
      await exportDues(rows, ctx.state.duesMonth);
      ctx.toast('Đã xuất file Excel đóng quỹ.');
      return true;
    }

    if (a === 'import-dues') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Nhập Excel đóng quỹ')) return true;
      const info =
        `<div class="lineup-editor">` +
        `<p>Hỗ trợ file <strong>.xlsx</strong> (tối đa 500 dòng, 5 MB). Tự động gộp các đội của thành viên trong tháng và <strong>tạo bút toán Thu trong Sổ thu chi</strong> kèm đầy đủ Ngày, Danh mục, Người thu / nộp và Ghi chú / Chứng từ. Dòng ví dụ <strong>VD</strong> được tự động bỏ qua.</p>` +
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

    if (a === 'dues-prev' || a === 'dues-next') {
      const total = getFilteredDuesRows(ctx.state.dues).length;
      const lastPage = Math.max(1, Math.ceil(total / DUES_PER_PAGE));
      const cur = Math.min(Math.max(1, Number(ctx.state.duesPage) || 1), lastPage);
      ctx.state.duesPage = Math.min(lastPage, Math.max(1, cur + (a === 'dues-next' ? 1 : -1)));
      ctx.render({ preserveScroll: true });
      return true;
    }

    return false;
  }

  return {
    handleAction,
  };
}
