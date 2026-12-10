import { formatDate, formatMonth, formatVietnamDateTime, escapeHtml as e, number } from './utils.js';
import { state as s, currentClub } from './state.js';
import { button, empty, icon } from './components/ui.js';
import { plannedExpensesPanel } from './planned-expenses.js';
import { financeChart } from './finance-chart.js';

const money = (value) => `${number(value || 0)} đ`;

const pagination = (meta, prefix) => `
  <div class="table-footer">
    <span>${number(meta.total || 0)} mục</span>
    <div>
      <button class="icon-button" data-action="${prefix}-prev" aria-label="Trang trước" ${meta.current_page <= 1 ? 'disabled' : ''}>←</button>
      ${meta.current_page || 1} / ${meta.last_page || 1}
      <button class="icon-button" data-action="${prefix}-next" aria-label="Trang sau" ${meta.current_page >= meta.last_page ? 'disabled' : ''}>→</button>
    </div>
  </div>
`;

export function financePage() {
  if (!currentClub()?.can_view_finance) {
    return `
      <div class="page-top">
        <div>
          <div class="eyebrow">KHÔNG GIAN CÂU LẠC BỘ</div>
          <h1>Sổ thu chi CLB</h1>
          <p>Thông tin được bảo vệ theo quyền truy cập.</p>
        </div>
      </div>
      <section class="panel">
        ${empty('Quyền truy cập được bảo vệ', 'Bạn không có quyền xem sổ thu chi.')}
      </section>
    `;
  }

  const ledger = s.finance;
  const summary = ledger.summary || {};
  const meta = ledger.meta || {};
  const adjustments = ledger.adjustments || { data: [], meta: {} };
  const lockYear = Number(s.financeLockYear || s.financeYear);
  const closure = (ledger.closedYears || []).find((item) => Number(item.year) === lockYear);
  const change =
    summary.change == null
      ? '—'
      : `${summary.change > 0 ? '+' : ''}${money(summary.change)}`;
  const status = { unpaid: 'Chưa đóng', paid: 'Đã đóng', exempt: 'Miễn đóng' };

  return `
    <div class="page-top">
      <div>
        <div class="eyebrow">KHÔNG GIAN CÂU LẠC BỘ</div>
        <h1>Sổ thu chi CLB</h1>
        <p>Theo dõi dòng tiền và số dư của câu lạc bộ.</p>
      </div>
      <div class="page-actions">
        ${button('export-finance', 'Xuất Excel', 'arrow', 'secondary')}
        ${currentClub()?.can_manage_finance ? button('import-finance', 'Nhập Excel', 'plus', 'secondary') : ''}
        ${currentClub()?.can_manage_finance ? button('new-finance', 'Ghi thu chi') : ''}
      </div>
    </div>

    <section class="panel">
      <form class="filters" data-form="finance-filter">
        <label>Xem theo
          <select name="period" data-finance-period>
            <option value="month" ${s.financePeriod === 'month' ? 'selected' : ''}>Tháng</option>
            <option value="year" ${s.financePeriod === 'year' ? 'selected' : ''}>Năm</option>
            <option value="range" ${s.financePeriod === 'range' ? 'selected' : ''}>Nhiều năm</option>
          </select>
        </label>
        <label data-finance-month ${s.financePeriod !== 'month' ? 'hidden' : ''}>Tháng
          <input type="month" name="month" value="${e(s.financeMonth)}" required>
        </label>
        <label data-finance-year ${s.financePeriod === 'month' ? 'hidden' : ''}>Năm
          <input type="number" name="year" min="1901" max="9998" value="${e(s.financeYear)}" required>
        </label>
        <label data-finance-range ${s.financePeriod !== 'range' ? 'hidden' : ''}>Số năm (tối đa 10)
          <input type="number" name="years" min="2" max="10" step="1" value="${e(s.financeYears)}" required>
        </label>
        <button class="button secondary">Xem</button>
      </form>
    </section>

    <section class="panel finance-close-panel">
      <div class="panel-head"><div><h2>Chốt sổ theo năm</h2><p>Khóa các khoản thu chi của cả năm, kể cả nhập Excel và điều chỉnh quỹ. Người quản lý thu chi có thể mở lại.</p></div></div>
      <div class="panel-body finance-close-controls">
        <label>Năm cần chốt hoặc mở lại <input type="number" data-finance-lock-year min="1901" max="9998" step="1" value="${e(lockYear)}"></label>
        <span class="badge ${closure ? 'injured' : 'active'}">Năm ${e(lockYear)}: ${closure ? 'Đã chốt' : 'Đang mở'}</span>
        <small data-finance-closed-at ${closure ? '' : 'hidden'}>${closure ? `Chốt lúc ${e(formatVietnamDateTime(closure.closed_at))}` : ''}</small>
        ${currentClub()?.can_manage_finance ? `<button type="button" class="button ${closure ? 'secondary' : ''}" data-action="toggle-finance-year">${closure ? 'Mở lại sổ' : 'Chốt sổ ngay'}</button>` : ''}
      </div>
    </section>

    <div class="stats-grid">
      ${[
        ['Tổng thu trong kỳ', money(summary.income), 'arrow', 'stat-income'],
        ['Tổng chi trong kỳ', money(summary.expense), 'layers', 'stat-expense'],
        ['Còn lại đến cuối kỳ', money(summary.remaining), 'shield', 'stat-balance'],
        s.financePeriod === 'range'
          ? ['Thu trừ chi trong kỳ', money(summary.balance), 'trophy', summary.balance < 0 ? 'stat-expense' : 'stat-income']
          : [`Chênh lệch so với ${s.financePeriod === 'month' ? 'tháng trước' : 'năm trước'}`, change, 'trophy', summary.change < 0 ? 'stat-expense' : 'stat-income'],
      ]
        .map(
          ([label, value, glyph, tone]) => `
        <section class="stat ${tone}">
          <div><span>${e(label)}</span><i>${icon(glyph)}</i></div>
          <strong class="tabular-nums">${e(value)}</strong>
        </section>`
        )
        .join('')}
    </div>

    ${plannedExpensesPanel()}

    <section class="panel">
      <div class="panel-head">
        <div>
          <h2>Biến động thu chi</h2>
          <p>${s.financePeriod === 'range' ? 'Theo từng quý trong các năm đã chọn' : s.financePeriod === 'year' ? 'Theo từng tháng trong năm' : 'Theo từng ngày trong tháng'} · Đường thu và chi, đơn vị đồng.</p>
        </div>
      </div>
      <div class="panel-body">
        ${financeChart(ledger.chart || [], { period: s.financePeriod, month: s.financeMonth, year: s.financeYear, years: s.financeYears })}
      </div>
    </section>

    <section class="panel">
      <div class="panel-head">
        <h2>Khoản thu chi</h2>
      </div>
      ${
        ledger.data?.length
          ? `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Ngày</th>
                <th>Nội dung</th>
                <th>Danh mục</th>
                <th>Người thu / chi</th>
                <th>Ghi chú</th>
                <th class="text-center">Loại</th>
                <th class="text-right">Số tiền</th>
                <th class="text-center">Ảnh xác nhận</th>
                <th class="text-center">Đối soát</th>
              </tr>
            </thead>
            <tbody>
              ${ledger.data
                .map(
                  (item) => `
                <tr class="${item.status === 'reversed' ? 'muted-row' : ''}">
                  <td class="tabular-nums">${e(formatDate(item.occurred_on))}</td>
                  <td>
                    <strong>${e(item.description)}</strong>
                    ${item.status === 'reversed' ? ' <span class="badge muted">Đã đảo</span>' : ''}
                  </td>
                  <td>${e(item.category || '—')}</td>
                  <td>${e(item.paid_by || '—')}</td>
                  <td class="truncate" style="max-width:180px;" title="${e(item.notes || '')}">${e(item.notes || '—')}</td>
                  <td class="text-center"><span class="badge ${item.type === 'income' ? 'active' : 'injured'}">${item.type === 'income' ? 'Thu' : 'Chi'}</span></td>
                  <td class="text-right tabular-nums font-bold">${e(money(item.amount))}</td>
                  <td class="text-center">${item.receipt_url ? `<a class="text-link" href="${e(item.receipt_url)}" target="_blank" rel="noopener noreferrer">Xem ảnh</a>` : '—'}</td>
                  <td class="text-center">
                    ${
                      item.status === 'reversed'
                        ? '<span class="muted">Đã hủy</span>'
                        : item.reversal_of_id
                          ? '<span class="badge">Bút toán đảo</span>'
                          : currentClub()?.can_manage_finance
                            ? `<button type="button" class="text-button danger" data-action="reverse-finance" data-id="${item.id}" data-desc="${e(item.description)}">Đảo bút toán</button>`
                            : '—'
                    }
                  </td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
        ${pagination(meta, 'finance')}
      `
          : empty('Chưa có khoản thu chi', 'Không có khoản nào trong kỳ đã chọn.')
      }
    </section>

    <section class="panel">
      <div class="panel-head">
        <div>
          <h2>Điều chỉnh trạng thái quỹ</h2>
          <p>Các lần điều chỉnh được ghi theo ngày sửa; khoản thu gốc đã được cập nhật, nên không cộng thêm lần nữa.</p>
        </div>
      </div>
      ${
        adjustments.data?.length
          ? `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Ngày điều chỉnh</th>
                <th>Thành viên</th>
                <th>Đội</th>
                <th class="text-center">Tháng quỹ</th>
                <th class="text-center">Thay đổi</th>
                <th class="text-right">Số tiền</th>
                <th>Lý do</th>
              </tr>
            </thead>
            <tbody>
              ${adjustments.data
                .map(
                  (a) => `
                <tr>
                  <td class="tabular-nums">${e(formatVietnamDateTime(a.created_at))}</td>
                  <td><strong>${e(a.player_name || '—')}</strong></td>
                  <td>${e(a.team_name || '—')}</td>
                  <td class="text-center tabular-nums">${e(formatMonth(a.month))}</td>
                  <td class="text-center">${e(status[a.old_status] || a.old_status)} → ${e(status[a.new_status] || a.new_status)}</td>
                  <td class="text-right tabular-nums font-bold">${e(money(a.amount))}</td>
                  <td>${e(a.reason)}</td>
                </tr>`
                )
                .join('')}
            </tbody>
          </table>
        </div>
        ${pagination(adjustments.meta, 'finance-adjust')}
      `
          : empty('Chưa có điều chỉnh', 'Các lần sửa trạng thái quỹ trong kỳ sẽ hiển thị tại đây.')
      }
    </section>
  `;
}
