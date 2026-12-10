import { formatDate } from './utils.js';
import { state as s, currentClub } from './state.js';
import { escapeHtml as e, number, compareVietnameseNames, matchesSearch } from './utils.js';
import { empty, button } from './components/ui.js';

export const DUES_PER_PAGE = 15;

export const DUES_STATUS_LABELS = {
  paid: 'Đã đóng',
  exempt: 'Miễn đóng',
  debt: 'Chưa đóng',
  unpaid: 'Chưa đóng',
  pending: 'Chưa đến kỳ',
  none: 'Không thu',
};

export function summarizeMemberDues(person) {
  const teams = Array.isArray(person?.teams) ? person.teams : [];
  const totalAmount = teams.reduce((sum, t) => sum + Number(t.amount || 0), 0);
  const unpaidTeams = teams.filter((t) => !['paid', 'exempt'].includes(t.status));
  const unpaidAmount = unpaidTeams.reduce((sum, t) => sum + Number(t.amount || 0), 0);
  const paidAmount = teams
    .filter((t) => t.status === 'paid')
    .reduce((sum, t) => sum + Number(t.amount || 0), 0);

  let status = 'debt';
  if (teams.length > 0 && teams.every((t) => t.status === 'exempt')) {
    status = 'exempt';
  } else if (teams.length > 0 && unpaidTeams.length === 0) {
    status = 'paid';
  } else if (teams.length > 0 && teams.every((t) => t.status === 'none')) {
    status = 'none';
  }

  const teamNames = teams.map((t) => t.name).filter(Boolean).join(' + ');
  const breakdown =
    teams.length > 1
      ? teams.map((t) => `${t.name}: ${number(t.amount || 0)} đ`).join(' + ')
      : '';
  const debtMonths = teams.reduce((max, t) => Math.max(max, Number(t.debt_months || 0)), 0);
  const debtTotal = teams.reduce(
    (sum, t) => sum + Number(t.debt_total ?? t.cumulative_debt ?? 0),
    0
  );
  const isMaintenance = person?.status === 'inactive' || teams.some((t) => t.is_maintenance);
  const partialPaid = status === 'debt' && paidAmount > 0 && unpaidAmount > 0;

  return {
    person,
    teams,
    teamNames,
    breakdown,
    totalAmount,
    unpaidAmount,
    paidAmount,
    status,
    partialPaid,
    debtMonths,
    debtTotal,
    isMaintenance,
  };
}

export function getFilteredDuesRows(duesList = s.dues) {
  const search = (s.duesSearch || '').trim();
  return (duesList || [])
    .filter((person) => Array.isArray(person?.teams) && person.teams.length > 0)
    .map(summarizeMemberDues)
    .filter((row) => {
      const { person } = row;
      const matchSearch =
        !search ||
        [
          person.name,
          person.notes,
          person.email,
          person.date_of_birth,
          formatDate(person.date_of_birth),
          row.teamNames,
        ].some((x) => matchesSearch(x, search));
      const matchStatus =
        !s.duesStatus ||
        (s.duesStatus === 'debt' || s.duesStatus === 'unpaid'
          ? ['debt', 'unpaid'].includes(row.status)
          : row.status === s.duesStatus);
      return matchSearch && matchStatus;
    })
    .sort(
      (a, b) =>
        (s.duesDirection === 'desc' ? -1 : 1) *
        compareVietnameseNames(a.person.name, b.person.name)
    );
}

export function duesPage() {
  if (!currentClub()?.can_view_finance) {
    return `
      <div class="page-top">
        <div>
          <div class="eyebrow">KHÔNG GIAN CÂU LẠC BỘ</div>
          <h1>Đóng quỹ</h1>
          <p>Thông tin được bảo vệ theo quyền truy cập.</p>
        </div>
      </div>
      <section class="panel">
        ${empty('Quyền truy cập được bảo vệ', 'Bạn không có quyền xem thông tin quỹ.')}
      </section>
    `;
  }

  const allRows = getFilteredDuesRows();
  const total = allRows.length;
  const lastPage = Math.max(1, Math.ceil(total / DUES_PER_PAGE));
  const currentPage = Math.min(Math.max(1, Number(s.duesPage) || 1), lastPage);
  s.duesPage = currentPage;
  const rows = allRows.slice((currentPage - 1) * DUES_PER_PAGE, currentPage * DUES_PER_PAGE);
  const club = currentClub();
  const maintenanceFee = club?.maintenance_fee ?? 50000;

  return `
    <div class="page-top">
      <div>
        <div class="eyebrow">KHÔNG GIAN CÂU LẠC BỘ</div>
        <h1>Đóng quỹ</h1>
        <p>Theo dõi, gộp tổng mức quỹ các đội theo từng thành viên trong tháng. Phí duy trì (thành viên tạm ngưng): ${number(maintenanceFee)} đ/tháng.</p>
      </div>
      <div class="page-actions">
        ${button('export-dues', 'Xuất Excel', 'arrow', 'secondary')}
        ${club?.can_manage_finance ? button('import-dues', 'Nhập Excel', 'plus', 'secondary') : ''}
        ${club?.can_manage_finance ? button('maintenance-fee-settings', 'Cài đặt phí duy trì', 'shield', 'secondary') : ''}
      </div>
    </div>
    <section class="panel">
      <form class="filters" data-form="dues-filter">
        <label>Tháng
          <input type="month" name="month" required value="${e(s.duesMonth)}">
        </label>
        <label>Tìm thành viên
          <input type="search" name="q" value="${e(s.duesSearch)}" placeholder="Tên, đội hoặc ghi chú">
        </label>
        <label>Sắp xếp
          <select name="direction">
            <option value="asc">Tên A–Z</option>
            <option value="desc" ${s.duesDirection === 'desc' ? 'selected' : ''}>Tên Z–A</option>
          </select>
        </label>
        <label>Trạng thái
          <select name="status">
            <option value="">Tất cả</option>
            ${Object.entries(DUES_STATUS_LABELS)
              .filter(([v]) => v !== 'unpaid')
              .map(([v, label]) => `<option value="${v}" ${s.duesStatus === v ? 'selected' : ''}>${label}</option>`)
              .join('')}
          </select>
        </label>
        <button class="button secondary">Xem</button>
      </form>

      ${
        rows.length
          ? `<div class="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Thành viên</th>
                    <th>Ngày sinh</th>
                    <th>Email</th>
                    <th>Đội tham gia</th>
                    <th class="text-right">Số tiền tháng phải đóng</th>
                    <th class="text-center">Trạng thái</th>
                    <th class="text-right">Nợ lũy kế đến nay</th>
                    <th>Thao tác</th>
                  </tr>
                </thead>
                <tbody>
                  ${rows
                    .map(
                      (row) => `
                    <tr>
                      <td>
                        <strong>${e(row.person.name)}</strong>
                        ${
                          row.isMaintenance
                            ? `<span class="badge inactive" style="margin-left:4px;font-size:10px;vertical-align:middle;">Tạm ngưng</span>`
                            : ''
                        }
                      </td>
                      <td class="tabular-nums">${e(formatDate(row.person.date_of_birth) || '—')}</td>
                      <td>${e(row.person.email || '—')}</td>
                      <td>
                        ${e(row.teamNames || '—')}
                        ${
                          row.isMaintenance
                            ? `<div class="field-help" style="font-size:11px;color:var(--text-muted);">(Phí duy trì)</div>`
                            : ''
                        }
                      </td>
                      <td class="text-right tabular-nums">
                        <strong class="font-bold">${number(row.totalAmount)} đ</strong>
                        ${
                          row.breakdown
                            ? `<div class="field-help" style="font-size:11px;color:var(--text-muted);">${e(row.breakdown)}</div>`
                            : ''
                        }
                      </td>
                      <td class="text-center">
                        <span class="dues-status ${['debt', 'unpaid'].includes(row.status) ? 'owing' : ['paid', 'exempt'].includes(row.status) ? 'settled' : ''}">
                          ${e(DUES_STATUS_LABELS[row.status] || row.status)}
                        </span>
                        ${
                          row.partialPaid
                            ? `<div class="field-help" style="font-size:11px;color:var(--text-muted);">Còn thiếu ${number(row.unpaidAmount)} đ</div>`
                            : ''
                        }
                      </td>
                      <td class="text-right tabular-nums">
                        ${
                          row.debtMonths || row.debtTotal > 0
                            ? `<span class="dues-status owing">${row.debtMonths ? `${number(row.debtMonths)} tháng · ` : ''}${number(row.debtTotal)} đ</span>`
                            : '—'
                        }
                      </td>
                      <td>
                        ${
                          club?.can_manage_finance && (row.totalAmount > 0 || row.teams.length > 0)
                            ? `<div class="team-actions"><button class="text-button" data-action="correct-dues" data-id="${row.person.player_id}">Sửa trạng thái</button>${row.status === 'debt' && row.unpaidAmount > 0 ? `<button class="text-button" data-action="record-dues" data-id="${row.person.player_id}">Ghi đóng / miễn</button>` : ''}</div>`
                            : '—'
                        }
                      </td>
                    </tr>`
                    )
                    .join('')}
                </tbody>
              </table>
            </div>
            <div class="table-footer"><span>${number(total)} thành viên</span><div><button class="icon-button" data-action="dues-prev" aria-label="Trang trước" ${currentPage <= 1 ? 'disabled' : ''}>←</button> ${currentPage} / ${lastPage} <button class="icon-button" data-action="dues-next" aria-label="Trang sau" ${currentPage >= lastPage ? 'disabled' : ''}>→</button></div></div>`
          : empty('Không có khoản quỹ phù hợp', 'Thay đổi bộ lọc hoặc thiết lập mức quỹ trong phần đội bóng.')
      }
    </section>
  `;
}
