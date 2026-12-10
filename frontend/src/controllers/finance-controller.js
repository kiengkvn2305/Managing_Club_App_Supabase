import { formatMonth } from '../utils.js';
import { downloadFinanceTemplate, parseFinanceImport } from '../spreadsheets.js';

export function createFinanceController(ctx) {
  async function handleAction(a, el) {
    if (a === 'toggle-finance-year') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Khóa hoặc mở lại sổ thu chi')) return true;
      const defaultYear = Number(ctx.state.financeLockYear || ctx.state.financeYear || ctx.vietnamToday().slice(0, 4));
      const closedList = (ctx.state.finance.closedYears || []).map((x) => Number(x.year)).sort((x, y) => y - x);
      const statusHint = closedList.length
        ? `<p style="margin-bottom:0.75rem;font-size:0.9rem;">Các năm đang khóa sổ: <strong>${closedList.join(', ')}</strong> (chọn lại năm đã khóa để mở khóa).</p>`
        : '<p class="muted" style="margin-bottom:0.75rem;font-size:0.9rem;">Hiện chưa có năm nào bị khóa sổ.</p>';

      const modal = ctx.dialog(
        'Khóa sổ / Mở khóa sổ theo năm',
        'Khi khóa sổ một năm, mọi khoản thu chi thuộc năm đó (kể cả nhập Excel và điều chỉnh quỹ) sẽ được bảo vệ. Bạn có thể mở khóa lại bất cứ lúc nào.',
        statusHint +
          ctx
            .field('year', 'Năm cần khóa hoặc mở khóa sổ', defaultYear, 'number', true)
            .replace('min="0" max="999"', 'min="1901" max="9998"'),
        (form) =>
          ctx.submit(
            form,
            'finance-year-close',
            async (data) => {
              const year = Number(data.year);
              if (!Number.isInteger(year) || year < 1901 || year > 9998) {
                throw new Error('Năm phải từ 1901 đến 9998.');
              }
              ctx.state.financeLockYear = String(year);
              const isClosed = (ctx.state.finance.closedYears || []).some((item) => Number(item.year) === year);
              const nextClosed = !isClosed;
              await ctx.api.post(ctx.base(`/finance/years/${year}/close`), { closed: nextClosed });
              await ctx.loadView();
              ctx.toast(`Đã ${nextClosed ? 'khóa' : 'mở khóa'} sổ năm ${year}.`);
            },
            'Xác nhận'
          ),
        'Xác nhận'
      );

      const yearInput = modal.querySelector('[name="year"]');
      const submitBtn = modal.querySelector('[type="submit"]');
      const syncBtnLabel = () => {
        const y = Number(yearInput?.value);
        if (!submitBtn || !Number.isInteger(y)) return;
        const closed = (ctx.state.finance.closedYears || []).some((item) => Number(item.year) === y);
        submitBtn.textContent = closed ? `Mở khóa sổ năm ${y}` : `Khóa sổ năm ${y}`;
      };
      yearInput?.addEventListener('input', syncBtnLabel);
      syncBtnLabel();
      return modal;
    }
    if (a === 'reverse-finance') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Đảo bút toán thu chi')) return true;
      const txId = el.dataset.id;
      const desc = el.dataset.desc || `#${txId}`;
      return ctx.dialog(
        'Đảo bút toán giao dịch?',
        `Giao dịch "${ctx.e(desc)}" sẽ được chuyển sang trạng thái Đã đảo và hệ thống tự sinh bút toán đối ứng để bảo toàn lịch sử kiểm toán.`,
        ctx.field('reason', 'Lý do đảo bút toán', '', 'textarea', true),
        (form) =>
          ctx.submit(
            form,
            'finance-reversal',
            async (data) => {
              if (!data.reason?.trim()) {
                throw new Error('Vui lòng nhập lý do đảo bút toán.');
              }
              const key =
                form.dataset.idempotencyKey ||
                (form.dataset.idempotencyKey = crypto.randomUUID());
              await ctx.api.post(ctx.base(`/finance/transactions/${txId}/reversal`), {
                reason: data.reason.trim(),
                idempotency_key: key,
              });
              await ctx.loadView();
              ctx.toast('Đã đảo bút toán giao dịch thành công.');
            },
            'Xác nhận đảo bút toán'
          )
      );
    }
    if (a === 'new-finance') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Ghi khoản thu chi')) return true;
      const today = new Date();
      const date = ctx.vietnamToday(today);
      return ctx.dialog(
        'Ghi khoản thu chi',
        'Nhập số tiền bằng đồng Việt Nam. Có thể chọn hoặc chụp ảnh xác nhận (JPG, PNG, WEBP tối đa 5 MB).',
        ctx.select(
          'type',
          'Loại khoản',
          [
            ['income', 'Thu'],
            ['expense', 'Chi'],
          ],
          'income'
        ) +
          ctx
            .field('amount', 'Số tiền (đồng)', '', 'number', true)
            .replace('min="0" max="999"', 'min="1" max="1000000000000"') +
          ctx.field('occurred_on', 'Ngày', date, 'date', true) +
          ctx.field('description', 'Nội dung', '', 'text', true) +
          ctx.field('category', 'Danh mục', '') +
          ctx.field('paid_by', 'Người thu / chi', '') +
          ctx.field('notes', 'Ghi chú / chứng từ', '', 'textarea') +
          '<div class="field"><label for="f-receipt">Ảnh xác nhận (không bắt buộc)</label><input id="f-receipt" name="receipt" type="file" accept="image/jpeg,image/png,image/webp"><small data-error="receipt"></small></div>',
        (form) =>
          ctx.submit(form, 'finance', async (data) => {
            const cleanAmount = String(data.amount || '').replace(/[,. \s]/g, '');
            if (
              !/^[1-9]\d*$/.test(cleanAmount) ||
              Number(cleanAmount) > 1000000000000
            ) {
              throw new Error(
                'Số tiền phải là số nguyên từ 1 đến 1.000.000.000.000 đồng.'
              );
            }
            const upload = new FormData(form);
            upload.set('amount', cleanAmount);
            upload.set(
              'idempotency_key',
              form.dataset.idempotencyKey || (form.dataset.idempotencyKey = crypto.randomUUID())
            );
            if (!form.elements.receipt?.files?.length) upload.delete('receipt');
            await ctx.api.post(ctx.base('/finance'), upload);
            ctx.state.financePage = 1;
            await ctx.loadView();
            ctx.toast('Đã ghi khoản thu chi.');
          })
      );
    }

    if (a === 'import-finance') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Nhập Excel sổ thu chi')) return true;
      const info =
        `<div class="lineup-editor">` +
        `<p>Hỗ trợ file <strong>.xlsx</strong> (tối đa 500 dòng, 5 MB) theo mẫu kết hợp Sổ thu chi hoặc bảng kê 7 cột (<em>THÁNG, Ngày, Nội dung chi, Danh mục, Số tiền (VNĐ), Người chi, Ghi chú / Chứng từ</em>). Dòng ví dụ <strong>VD</strong> và dòng tổng cuối bảng được tự động bỏ qua.</p>` +
        `<div style="margin-bottom:0.75rem;"><button type="button" class="button secondary" data-download-finance-template>Tải mẫu Excel Sổ thu chi</button></div>` +
        ctx.select(
          'default_type',
          'Loại mặc định (dùng khi file không có cột Loại)',
          [
            ['expense', 'Khoản Chi'],
            ['income', 'Khoản Thu'],
          ],
          'expense'
        ) +
        `<div class="field"><label for="finance-import-file">File Sổ thu chi (.xlsx)</label><input id="finance-import-file" type="file" name="finance_file" accept=".xlsx" required></div>` +
        `</div>`;

      const modal = ctx.dialog(
        'Nhập Sổ thu chi từ Excel',
        'Toàn bộ các dòng hợp lệ sẽ được kiểm tra dữ liệu và ghi đồng loạt vào Sổ thu chi.',
        info,
        (form) =>
          ctx.submit(
            form,
            'import-finance',
            async (data) => {
              const file = form.elements.finance_file?.files?.[0];
              const rows = await parseFinanceImport(file, {
                defaultType: data.default_type || 'expense',
              });
              const res = await ctx.api.post(ctx.base('/finance/import'), { rows });
              const d = res.data || {};
              ctx.state.financePage = 1;
              await ctx.loadView();
              const parts = [];
              if (Number(d.income_total) > 0) parts.push(`Thu: ${ctx.number(d.income_total)} đ`);
              if (Number(d.expense_total) > 0) parts.push(`Chi: ${ctx.number(d.expense_total)} đ`);
              ctx.toast(
                `Đã nhập ${d.imported || rows.length} giao dịch vào Sổ thu chi${parts.length ? ` (${parts.join(' · ')})` : ''}.`
              );
            },
            'Xác nhận nhập'
          ),
        'Xác nhận nhập'
      );

      modal
        .querySelector('[data-download-finance-template]')
        ?.addEventListener('click', () =>
          downloadFinanceTemplate().catch((err) => ctx.toast(err.message, true))
        );
      return modal;
    }

    if (a === 'export-finance') {
      if (!ctx.requirePermission(ctx.currentClub()?.can_view_finance, 'Xuất sổ thu chi')) return true;
      const rows = [];
      const adjustments = [];
      let pageNumber = 1;
      let lastPage = 1;
      let summary = {};
      let firstAdjustments;

      do {
        const query = new URLSearchParams({
          page: pageNumber,
          per_page: 100,
          ...(ctx.state.financeFrom ? { from: ctx.state.financeFrom } : {}),
          ...(ctx.state.financeTo ? { to: ctx.state.financeTo } : {}),
        });
        const result = await ctx.api.get(ctx.base(`/finance?${query}`));
        rows.push(...result.data);
        lastPage = result.meta.last_page;
        summary = result.summary;
        if (pageNumber === 1) firstAdjustments = result.adjustments;
        pageNumber++;
      } while (pageNumber <= lastPage);

      if (firstAdjustments) {
        adjustments.push(...firstAdjustments.data);
        for (let page = 2; page <= firstAdjustments.meta.last_page; page++) {
          const query = new URLSearchParams({
            adjustment_page: page,
            per_page: 1,
            ...(ctx.state.financeFrom ? { from: ctx.state.financeFrom } : {}),
            ...(ctx.state.financeTo ? { to: ctx.state.financeTo } : {}),
          });
          const result = await ctx.api.get(ctx.base(`/finance?${query}`));
          adjustments.push(...result.adjustments.data);
        }
      }

      await ctx.exportFinance(rows, summary, adjustments);
      ctx.toast('Đã xuất sổ thu chi.');
      return true;
    }

    if (
      ['new-planned-expense', 'edit-planned-expense', 'stop-planned-expense'].includes(
        a
      )
    ) {
      if (!ctx.requirePermission(ctx.currentClub()?.can_manage_finance, 'Quản lý khoản chi dự kiến')) return true;
      const item =
        a === 'new-planned-expense'
          ? null
          : ctx.state.plannedExpenses.find(
              (p) =>
                String(p.id) === el.dataset.id && p.month === el.dataset.month
            );
      if (a !== 'new-planned-expense' && !item) return true;

      const month = item?.month || ctx.state.financeFrom.slice(0, 7);

      if (a === 'stop-planned-expense') {
        return ctx.dialog(
          'Dừng khoản chi dự kiến?',
          `Khoản ${ctx.e(item.description)} sẽ dừng từ ${ctx.e(formatMonth(month))}; các tháng trước vẫn giữ nguyên.`,
          '',
          (form) =>
            ctx.submit(form, 'planned-stop', async () => {
              await ctx.api.delete(
                ctx.base(
                  `/finance/planned/${item.id}?${new URLSearchParams({ month })}`
                )
              );
              await ctx.loadView();
              ctx.toast('Đã dừng khoản dự kiến.');
            })
        );
      }

      const fields =
        ctx.field(
          'description',
          'Khoản dự kiến chi',
          item?.description || '',
          'text',
          true
        ) +
        ctx
          .field(
            'amount',
            'Số tiền dự kiến (đồng; có thể để trống)',
            item?.amount ?? '',
            'number'
          )
          .replace('min="0" max="999"', 'min="0" max="1000000000000"') +
        ctx.field(
          'month',
          item ? 'Áp dụng thay đổi từ tháng' : 'Bắt đầu từ tháng',
          month,
          'month',
          true
        ) +
        ctx.field('notes', 'Ghi chú', item?.notes || '', 'textarea');

      return ctx.dialog(
        item ? 'Sửa khoản chi dự kiến' : 'Thêm khoản chi dự kiến',
        'Khoản dự kiến lặp lại hằng tháng và không tự ghi chi vào sổ.',
        fields,
        (form) =>
          ctx.submit(form, 'planned-expense', async (data) => {
            const payload = {
              description: data.description,
              amount: data.amount === '' ? null : data.amount,
              month: data.month,
              notes: data.notes || null,
            };
            if (item) {
              await ctx.api.patch(
                ctx.base(`/finance/planned/${item.id}`),
                payload
              );
            } else {
              await ctx.api.post(ctx.base('/finance/planned'), payload);
            }
            await ctx.loadView();
            ctx.toast('Đã lưu khoản chi dự kiến.');
          })
      );
    }

    if (a === 'finance-prev' || a === 'finance-next') {
      ctx.state.financePage += a === 'finance-next' ? 1 : -1;
      await ctx.loadView();
      return true;
    }

    if (a === 'finance-adjust-prev' || a === 'finance-adjust-next') {
      ctx.state.financeAdjustmentPage += a === 'finance-adjust-next' ? 1 : -1;
      await ctx.loadView();
      return true;
    }

    return false;
  }

  return {
    handleAction,
  };
}
