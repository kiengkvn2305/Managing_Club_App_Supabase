import { formatDate, formatMonth, validDate, formatVietnamDateTime, vietnamToday } from './utils.js';
const BASE_HEADERS = ['full_name', 'email', 'phone', 'date_of_birth', 'position', 'preferred_foot', 'status', 'notes'];
const HEADERS = [...BASE_HEADERS];
async function workbook() {
  let module;
  try { module = await import('exceljs'); }
  catch { throw new Error('Không tải được thư viện Excel. Hãy giữ lại file đang nhập, tải lại trang để nhận phiên bản mới rồi thử lại.'); }
  const Excel = module.default || module;
  return new Excel.Workbook();
}
function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
async function download(book, name) {
  save(new Blob([await book.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), name);
}
export async function downloadMemberTemplate() {
  const book = await workbook();
  const sheet = book.addWorksheet('Thanh vien');
  sheet.addRow(HEADERS);
  sheet.getRow(1).font = { bold: true };
  sheet.columns.forEach((column) => { column.width = 24; column.numFmt = '@'; });
  const help = book.addWorksheet('Huong dan');
  for (const row of [
    ['Cột', 'Quy tắc'], ['full_name', 'Bắt buộc, tối đa 120 ký tự'],
    ['email', 'Không bắt buộc, không trùng trong CLB hoặc file'],
    ['phone', 'Không bắt buộc; đặt định dạng Text để giữ số 0 đầu'],
    ['date_of_birth', 'Không bắt buộc; ghi dd/mm/yyyy, ví dụ 31/01/2002'],
    ['position', 'Không bắt buộc; GK, FIXO, ALA, PIVOT, CB, LB, RB, CDM, CM, CAM, LM, RM, LW, RW, ST hoặc CF'],
    ['preferred_foot', 'Không bắt buộc; right, left hoặc both'],
    ['status', 'Không bắt buộc; active, inactive, injured hoặc graduated; để trống là active'],
    ['notes', 'Không bắt buộc; tối đa 5000 ký tự'],
    ['Lưu ý', 'Một dòng một người; không đổi tên cột, không dùng công thức. Mỗi lần tối đa 500 dòng.'],
    ['Lưu ý', 'Sau khi nhập, chọn thành viên vào đội và thiết lập số áo theo từng đội.'],
  ]) help.addRow(row);
  help.getColumn(1).width = 22; help.getColumn(2).width = 85;
  await download(book, 'mau-thanh-vien.xlsx');
}
export async function parseMembers(file) {
  if (!file || !/\.xlsx$/i.test(file.name) || file.size > 5 * 1024 * 1024) throw new Error('Chọn file .xlsx tối đa 5 MB.');
  const book = await workbook();
  try { await book.xlsx.load(await file.arrayBuffer()); }
  catch { throw new Error('Không đọc được file Excel. Hãy dùng file .xlsx hợp lệ theo mẫu.'); }
  const sheet = book.worksheets[0];
  if (!sheet) throw new Error('File không có trang dữ liệu.');
  if (sheet.rowCount > 501 || sheet.columnCount > HEADERS.length) throw new Error('File tối đa 500 dòng và không thêm cột ngoài mẫu.');
  const firstRowHeaders = [];
  for (let c = 1; c <= Math.max(BASE_HEADERS.length, sheet.columnCount); c++) {
    const val = String(sheet.getRow(1).getCell(c).value || '').trim();
    if (val) firstRowHeaders.push(val);
  }
  let activeHeaders = null;
  if (firstRowHeaders.join('|') === HEADERS.join('|')) {
    activeHeaders = HEADERS;
  } else if (firstRowHeaders.join('|') === BASE_HEADERS.join('|')) {
    activeHeaders = BASE_HEADERS;
  } else {
    throw new Error('Tên hoặc thứ tự cột không đúng; hãy tải mẫu và giữ nguyên hàng đầu.');
  }
  const rows = [];
  rows.sourceRows = [];
  for (let index = 2; index <= sheet.rowCount; index++) {
    const row = sheet.getRow(index), result = {};
    for (let col = 0; col < activeHeaders.length; col++) {
      const header = activeHeaders[col];
      const value = row.getCell(col + 1).value;
      if (value && typeof value === 'object' && !(value instanceof Date)) throw new Error(`Dòng ${index}, cột ${header}: không dùng công thức hoặc liên kết.`);
      if (value instanceof Date) {
        if (header !== 'date_of_birth' || Number.isNaN(value.getTime())) throw new Error(`Dòng ${index}: định dạng ngày không hợp lệ.`);
        result[header] = value.toISOString().slice(0, 10);
      } else {
        if (header === 'phone' && typeof value === 'number') throw new Error(`Dòng ${index}: đặt số điện thoại dạng Text để giữ số 0 đầu.`);
        result[header] = value == null || String(value).trim() === '' ? null : String(value).trim();
        if (header === 'date_of_birth' && result[header]) {
          const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(result[header]);
          if (match) result[header] = `${match[3]}-${match[2]}-${match[1]}`;
          if (!validDate(result[header])) throw new Error(`Dòng ${index}: ngày sinh không hợp lệ; dùng dd/mm/yyyy.`);
        }
      }
    }
    if (Object.values(result).every((x) => x === null)) continue;
    result.status ||= 'active'; rows.push(result); rows.sourceRows.push(index);
  }
  if (!rows.length) throw new Error('File chưa có dòng thành viên.');
  return rows;
}
export function sanitizeCell(value) {
  if (value == null) return '';
  const text = String(value);
  return /^[=+@\-\t\r]/.test(text) ? `'${text}` : text;
}
export async function buildFinanceWorkbook(items, summary = {}, adjustments = []) {
  const book = await workbook(), sheet = book.addWorksheet('Thu chi');
  sheet.addRow(['Ngày', 'Loại', 'Nội dung', 'Số tiền (đồng)', 'Có ảnh xác nhận', 'Danh mục', 'Người thu / chi', 'Ghi chú / chứng từ']);
  sheet.getRow(1).font = { bold: true };
  for (const item of items) sheet.addRow([formatDate(item.occurred_on), item.type === 'income' ? 'Thu' : 'Chi', sanitizeCell(item.description), Number(item.amount), item.has_receipt ? 'Có' : 'Không', sanitizeCell(item.category), sanitizeCell(item.paid_by), sanitizeCell(item.notes)]);
  sheet.addRow([]); sheet.addRow(['Tổng thu trong kỳ', Number(summary.income || 0)]); sheet.addRow(['Tổng chi trong kỳ', Number(summary.expense || 0)]); sheet.addRow(['Thu trừ chi trong kỳ', Number(summary.balance || 0)]); sheet.addRow(['Còn lại đến cuối kỳ', Number(summary.remaining || 0)]);
  sheet.columns.forEach((c) => { c.width = 24; }); sheet.getColumn(3).width = 50;
  const changes = book.addWorksheet('Dieu chinh quy');
  changes.addRow(['Ngày điều chỉnh', 'Thành viên', 'Đội', 'Tháng quỹ', 'Trạng thái cũ', 'Trạng thái mới', 'Số tiền', 'Lý do']);
  changes.getRow(1).font = { bold: true };
  const labels = { unpaid: 'Chưa đóng', paid: 'Đã đóng', exempt: 'Miễn đóng' };
  for (const a of adjustments) changes.addRow([formatVietnamDateTime(a.created_at), sanitizeCell(a.player_name), sanitizeCell(a.team_name), formatMonth(a.month), labels[a.old_status] || a.old_status, labels[a.new_status] || a.new_status, Number(a.amount), sanitizeCell(a.reason)]);
  changes.columns.forEach((c) => { c.width = 24; }); changes.getColumn(8).width = 45;
  return book;
}
export async function exportFinance(items, summary, adjustments = []) {
  const book = await buildFinanceWorkbook(items, summary, adjustments);
  await download(book, 'so-thu-chi.xlsx');
}
export async function buildMembersWorkbook(items, teamId = '', club = null) {
  const book = await workbook(), sheet = book.addWorksheet('Thanh vien');
  sheet.addRow(['Họ và tên', 'Ngày sinh', 'Điện thoại', 'Email', ...(teamId ? ['Vị trí', 'Số áo'] : ['Đội tham gia']), 'Chân thuận', 'Trạng thái', 'Ghi chú', 'Ngày bắt đầu hoạt động CLB']);
  sheet.getRow(1).font = { bold: true };
  const clubStartDate = club?.activity_start_date ? formatDate(club.activity_start_date) : (club?.created_at ? formatDate(club.created_at.slice(0, 10)) : '');
  for (const item of items) {
    const team = (item.teams || []).find((t) => String(t.id) === String(teamId));
    sheet.addRow([
      sanitizeCell(item.full_name),
      formatDate(item.date_of_birth),
      sanitizeCell(item.phone),
      sanitizeCell(item.email),
      ...(teamId ? [sanitizeCell(team?.position), sanitizeCell(team?.jersey_number)] : [sanitizeCell((item.teams || []).map((t) => t.name).join(', '))]),
      sanitizeCell(item.preferred_foot),
      sanitizeCell(item.status),
      sanitizeCell(item.notes),
      sanitizeCell(clubStartDate)
    ]);
  }
  sheet.columns.forEach((column) => { column.width = 24; });
  sheet.getColumn(teamId ? 9 : 8).width = 45;
  sheet.autoFilter = { from: 'A1', to: teamId ? 'J1' : 'I1' };
  return book;
}
export async function exportMembers(items, teamId = '', club = null) {
  const book = await buildMembersWorkbook(items, teamId, club);
  await download(book, teamId ? 'thanh-vien-doi-bong.xlsx' : 'thanh-vien-clb.xlsx');
}

function normKey(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function readCell(cell) {
  const v = cell?.value;
  if (v == null) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if (Array.isArray(v.richText)) {
      const joined = v.richText.map((part) => part.text || '').join('').trim();
      return joined === '' ? null : joined;
    }
    return { __formula: true };
  }
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  return s === '' ? null : s;
}

function isSampleOrSummaryRow(monthVal, dateVal, primaryText, notesText) {
  const m = normKey(monthVal && !monthVal.__formula ? monthVal : '');
  const p = normKey(primaryText && !primaryText.__formula ? primaryText : '');
  const n = normKey(notesText && !notesText.__formula ? notesText : '');
  if (['vd', 'vi du', 'mau'].includes(m)) return true;
  if (n.startsWith('dong vi du')) return true;
  if (
    (dateVal == null || dateVal === '') &&
    (m.startsWith('tong') ||
      m.startsWith('thu tru chi') ||
      m.startsWith('con lai') ||
      p.startsWith('tong') ||
      p === '')
  ) {
    return true;
  }
  return false;
}

function parseExcelDateValue(value, rowIndex, label = 'Ngày') {
  if (value == null || value === '') return null;
  if (value.__formula) throw new Error(`Dòng ${rowIndex}, cột ${label}: không dùng công thức hoặc liên kết.`);
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error(`Dòng ${rowIndex}: ${label} không hợp lệ.`);
    return value.toISOString().slice(0, 10);
  }
  const str = String(value).trim();
  const dmy = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/.exec(str);
  const iso = dmy
    ? `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`
    : str;
  if (!validDate(iso)) {
    throw new Error(`Dòng ${rowIndex}: ${label} không hợp lệ; dùng định dạng dd/mm/yyyy.`);
  }
  return iso;
}

function parseVndAmount(value, rowIndex, allowEmpty = false) {
  if (value == null || value === '') {
    if (allowEmpty) return null;
    throw new Error(`Dòng ${rowIndex}: Số tiền không được để trống.`);
  }
  if (value.__formula) throw new Error(`Dòng ${rowIndex}, cột Số tiền: không dùng công thức hoặc liên kết.`);
  let num;
  if (typeof value === 'number') {
    num = value;
  } else {
    const cleaned = String(value)
      .replace(/(vnđ|vnd|đồng|dong|đ)/gi, '')
      .replace(/[.,\s]/g, '')
      .trim();
    if (!/^[1-9]\d*$/.test(cleaned)) {
      throw new Error(`Dòng ${rowIndex}: Số tiền "${value}" không hợp lệ (nhập số nguyên dương VNĐ).`);
    }
    num = Number(cleaned);
  }
  if (!Number.isFinite(num) || num <= 0 || num > 1000000000000 || Math.round(num) !== num) {
    throw new Error(`Dòng ${rowIndex}: Số tiền phải là số nguyên từ 1 đến 1.000.000.000.000 đ.`);
  }
  return num;
}

function parseExcelMonthValue(value, fallbackDateIso, defaultMonth, rowIndex) {
  if (value && value.__formula) {
    throw new Error(`Dòng ${rowIndex}, cột THÁNG: không dùng công thức hoặc liên kết.`);
  }
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.toISOString().slice(0, 7)}-01`;
  }
  const raw = value == null ? '' : String(value).trim();
  if (raw) {
    const my = /^(?:t|thang|tháng)?\s*(\d{1,2})[\/\-](\d{4})$/i.exec(raw);
    if (my) {
      const mm = Number(my[1]);
      const yy = Number(my[2]);
      if (mm >= 1 && mm <= 12 && yy >= 2000 && yy <= 2100) {
        return `${yy}-${String(mm).padStart(2, '0')}-01`;
      }
    }
    const ym = /^(\d{4})[\/\-](\d{1,2})$/.exec(raw);
    if (ym) {
      const yy = Number(ym[1]);
      const mm = Number(ym[2]);
      if (mm >= 1 && mm <= 12 && yy >= 2000 && yy <= 2100) {
        return `${yy}-${String(mm).padStart(2, '0')}-01`;
      }
    }
    const mOnly = /^(?:t|thang|tháng)?\s*(\d{1,2})$/i.exec(raw);
    if (mOnly) {
      const mm = Number(mOnly[1]);
      const yearHint =
        (fallbackDateIso && fallbackDateIso.slice(0, 4)) ||
        (defaultMonth && String(defaultMonth).slice(0, 4)) ||
        vietnamToday().slice(0, 4);
      if (mm >= 1 && mm <= 12) {
        return `${yearHint}-${String(mm).padStart(2, '0')}-01`;
      }
    }
    throw new Error(`Dòng ${rowIndex}: Cột THÁNG "${raw}" không hợp lệ (dùng mm/yyyy, ví dụ 09/2026).`);
  }
  if (defaultMonth && /^\d{4}-\d{2}$/.test(String(defaultMonth).slice(0, 7))) {
    return `${String(defaultMonth).slice(0, 7)}-01`;
  }
  if (fallbackDateIso) {
    return `${fallbackDateIso.slice(0, 7)}-01`;
  }
  throw new Error(`Dòng ${rowIndex}: Thiếu tháng đóng quỹ.`);
}

function styleTemplateSheet(sheet, lastColLetter, widths) {
  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF16324F' },
  };
  headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
  const sampleRow = sheet.getRow(2);
  sampleRow.font = { italic: true, color: { argb: 'FF7A869A' } };
  widths.forEach((w, idx) => {
    sheet.getColumn(idx + 1).width = w;
  });
  sheet.autoFilter = { from: 'A1', to: `${lastColLetter}1` };
}

export async function buildFinanceTemplateWorkbook() {
  const book = await workbook();
  const sheet = book.addWorksheet('So thu chi');
  sheet.addRow([
    'THÁNG',
    'Ngày',
    'Loại',
    'Nội dung',
    'Danh mục',
    'Số tiền (VNĐ)',
    'Người thu / chi',
    'Ghi chú / Chứng từ',
  ]);
  sheet.addRow([
    'VD',
    '05/09/2026',
    'Chi',
    'Thuê sân tập buổi 1',
    'Sân tập',
    '600.000',
    'Nguyễn Văn B',
    'Dòng ví dụ – không tính vào tổng',
  ]);
  styleTemplateSheet(sheet, 'H', [12, 16, 12, 38, 20, 18, 24, 38]);

  const help = book.addWorksheet('Huong dan');
  for (const row of [
    ['Cột', 'Quy tắc nhập Sổ thu chi'],
    ['THÁNG', 'Không bắt buộc (ví dụ: 09/2026 hoặc 9). Dòng ghi "VD" sẽ tự động được bỏ qua.'],
    ['Ngày', 'Bắt buộc; định dạng dd/mm/yyyy (ví dụ: 05/09/2026).'],
    ['Loại', 'Ghi "Thu" hoặc "Chi". Hỗ trợ cả file bảng kê 7 cột (Nội dung chi / Người chi) không có cột Loại.'],
    ['Nội dung', 'Bắt buộc; mô tả khoản thu hoặc khoản chi.'],
    ['Danh mục', 'Không bắt buộc (ví dụ: Sân tập, Nước uống, Áo đấu, Đóng quỹ...).'],
    ['Số tiền (VNĐ)', 'Bắt buộc; số nguyên dương VNĐ (chấp nhận cả 600000 hoặc 600.000).'],
    ['Người thu / chi', 'Không bắt buộc; họ tên người thực hiện thu hoặc chi.'],
    ['Ghi chú / Chứng từ', 'Không bắt buộc; mã hóa đơn, chứng từ hoặc ghi chú bổ sung.'],
    ['Giới hạn', 'File .xlsx tối đa 5 MB và tối đa 500 dòng dữ liệu mỗi lần nhập.'],
  ]) {
    help.addRow(row);
  }
  help.getRow(1).font = { bold: true };
  help.getColumn(1).width = 22;
  help.getColumn(2).width = 90;
  return book;
}

export async function downloadFinanceTemplate() {
  const book = await buildFinanceTemplateWorkbook();
  await download(book, 'mau-so-thu-chi.xlsx');
}

export async function parseFinanceImport(file, { defaultType = 'expense' } = {}) {
  if (!file || !/\.xlsx$/i.test(file.name) || file.size > 5 * 1024 * 1024) {
    throw new Error('Chọn file .xlsx tối đa 5 MB.');
  }
  const book = await workbook();
  try {
    await book.xlsx.load(await file.arrayBuffer());
  } catch {
    throw new Error('Không đọc được file Excel. Hãy dùng file .xlsx hợp lệ.');
  }
  const sheet = book.worksheets[0];
  if (!sheet) throw new Error('File không có trang dữ liệu.');

  const colMap = {};
  let inferredType = defaultType === 'income' ? 'income' : 'expense';
  const maxCol = Math.min(20, sheet.columnCount || 0);
  for (let c = 1; c <= maxCol; c++) {
    const h = normKey(readCell(sheet.getRow(1).getCell(c)));
    if (!h) continue;
    if (h === 'thang') colMap.month = c;
    else if (h === 'ngay' || h === 'ngay giao dich' || h === 'ngay thu chi') colMap.date = c;
    else if (h === 'loai' || h === 'loai khoan') colMap.type = c;
    else if (h === 'noi dung' || h === 'noi dung chi' || h === 'noi dung thu') {
      colMap.description = c;
      if (h === 'noi dung chi') inferredType = 'expense';
      if (h === 'noi dung thu') inferredType = 'income';
    } else if (h === 'danh muc') colMap.category = c;
    else if (h.startsWith('so tien')) colMap.amount = c;
    else if (h === 'nguoi chi' || h === 'nguoi thu' || h === 'nguoi thu chi' || h === 'nguoi nop') {
      colMap.paid_by = c;
      if (h === 'nguoi chi' && !colMap.type) inferredType = 'expense';
      if ((h === 'nguoi thu' || h === 'nguoi nop') && !colMap.type) inferredType = 'income';
    } else if (h.startsWith('ghi chu') || h.startsWith('chung tu')) colMap.notes = c;
  }

  if (!colMap.date || !colMap.description || !colMap.amount) {
    throw new Error(
      'File thiếu cột bắt buộc (cần có cột Ngày, Nội dung / Nội dung chi, và Số tiền). Hãy tải mẫu Excel để đối chiếu.'
    );
  }

  const rows = [];
  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const rawMonth = colMap.month ? readCell(row.getCell(colMap.month)) : null;
    const rawDate = readCell(row.getCell(colMap.date));
    const rawType = colMap.type ? readCell(row.getCell(colMap.type)) : null;
    const rawDesc = readCell(row.getCell(colMap.description));
    const rawCat = colMap.category ? readCell(row.getCell(colMap.category)) : null;
    const rawAmt = readCell(row.getCell(colMap.amount));
    const rawPaidBy = colMap.paid_by ? readCell(row.getCell(colMap.paid_by)) : null;
    const rawNotes = colMap.notes ? readCell(row.getCell(colMap.notes)) : null;

    if ([rawMonth, rawDate, rawType, rawDesc, rawCat, rawAmt, rawPaidBy, rawNotes].every((x) => x == null)) {
      continue;
    }
    if (isSampleOrSummaryRow(rawMonth, rawDate, rawDesc, rawNotes)) {
      continue;
    }

    for (const [label, val] of [
      ['Loại', rawType],
      ['Nội dung', rawDesc],
      ['Danh mục', rawCat],
      ['Người thu / chi', rawPaidBy],
      ['Ghi chú', rawNotes],
    ]) {
      if (val && val.__formula) {
        throw new Error(`Dòng ${r}, cột ${label}: không dùng công thức hoặc liên kết.`);
      }
    }

    const occurred_on = parseExcelDateValue(rawDate, r, 'Ngày');
    if (!occurred_on) {
      throw new Error(`Dòng ${r}: Ngày không được để trống.`);
    }

    const description = rawDesc == null ? '' : String(rawDesc).trim();
    if (!description) {
      throw new Error(`Dòng ${r}: Nội dung không được để trống.`);
    }

    let type = inferredType;
    if (rawType != null && String(rawType).trim() !== '') {
      const tk = normKey(rawType);
      if (['thu', 'income', 'khoan thu'].includes(tk)) type = 'income';
      else if (['chi', 'expense', 'khoan chi'].includes(tk)) type = 'expense';
      else throw new Error(`Dòng ${r}: Cột Loại "${rawType}" không hợp lệ (chỉ ghi "Thu" hoặc "Chi").`);
    }

    const amount = parseVndAmount(rawAmt, r, false);
    rows.push({
      source_row: r,
      occurred_on,
      type,
      description,
      category: rawCat == null ? null : String(rawCat).trim() || null,
      amount,
      paid_by: rawPaidBy == null ? null : String(rawPaidBy).trim() || null,
      notes: rawNotes == null ? null : String(rawNotes).trim() || null,
    });

    if (rows.length > 500) {
      throw new Error('File vượt quá 500 dòng giao dịch mỗi lần nhập.');
    }
  }

  if (!rows.length) {
    throw new Error('File chưa có dòng giao dịch hợp lệ (ngoài dòng ví dụ VD).');
  }
  return rows;
}

export async function buildDuesTemplateWorkbook(teams = [], defaultMonth = '') {
  const book = await workbook();
  const sheet = book.addWorksheet('Dong quy');
  const sampleTeam = teams?.[0]?.name || 'Futsal Đội Lớn';
  const sampleDate = defaultMonth && /^\d{4}-\d{2}$/.test(defaultMonth)
    ? `05/${defaultMonth.slice(5, 7)}/${defaultMonth.slice(0, 4)}`
    : '05/09/2026';

  sheet.addRow([
    'THÁNG',
    'Ngày',
    'Thành viên',
    'Email',
    'Đội',
    'Hình thức',
    'Số tháng',
    'Số tiền (VNĐ)',
    'Danh mục',
    'Người thu / nộp',
    'Ghi chú / Chứng từ',
  ]);
  sheet.addRow([
    'VD',
    sampleDate,
    'Nguyễn Văn A',
    'vana@example.com',
    sampleTeam,
    'Đã đóng',
    1,
    '150.000',
    'Đóng quỹ',
    'Nguyễn Văn A',
    'Dòng ví dụ – không tính vào tổng',
  ]);
  styleTemplateSheet(sheet, 'K', [12, 15, 26, 24, 22, 15, 12, 18, 18, 24, 34]);

  const help = book.addWorksheet('Huong dan');
  const teamNames = (teams || []).map((t) => t.name).filter(Boolean).join(', ');
  for (const row of [
    ['Cột', 'Quy tắc nhập Đóng quỹ (kết hợp tự động ghi vào Sổ thu chi)'],
    ['THÁNG', 'Tháng đóng quỹ dạng mm/yyyy (ví dụ: 09/2026). Để trống sẽ lấy tháng đang chọn trên trang Đóng quỹ. Dòng "VD" tự động bỏ qua.'],
    ['Ngày', 'Ngày thực thu dd/mm/yyyy (ví dụ: 05/09/2026) để ghi vào Sổ thu chi. Để trống sẽ lấy ngày hôm nay.'],
    ['Thành viên', 'Họ và tên thành viên trong danh sách Thành viên CLB (hoặc khớp chính xác qua cột Email).'],
    ['Email', 'Không bắt buộc; nên điền nếu CLB có 2 thành viên trùng họ tên.'],
    ['Đội', `Không bắt buộc; để trống hệ thống tự động gộp tất cả các đội mà thành viên tham gia${teamNames ? ` (${teamNames})` : ''}.`],
    ['Hình thức', 'Ghi "Đã đóng" (mặc định nếu để trống) hoặc "Miễn đóng".'],
    ['Số tháng', 'Số tháng liên tiếp tính từ cột THÁNG (1–24, mặc định là 1).'],
    ['Số tiền (VNĐ)', 'Không bắt buộc; để trống hệ thống tự lấy đúng mức quỹ đội / phí duy trì đã cài đặt, hoặc điền số tiền thực thu.'],
    ['Danh mục', 'Danh mục ghi vào Sổ thu chi (mặc định là "Đóng quỹ").'],
    ['Người thu / nộp', 'Ghi vào cột Người thu / chi trên Sổ thu chi (mặc định lấy tên Thành viên).'],
    ['Ghi chú / Chứng từ', 'Mã giao dịch chuyển khoản / chứng từ ghi vào Sổ thu chi.'],
  ]) {
    help.addRow(row);
  }
  help.getRow(1).font = { bold: true };
  help.getColumn(1).width = 22;
  help.getColumn(2).width = 95;
  return book;
}

export async function downloadDuesTemplate(teams = [], defaultMonth = '') {
  const book = await buildDuesTemplateWorkbook(teams, defaultMonth);
  await download(book, 'mau-dong-quy.xlsx');
}

export async function parseDuesImport(file, { defaultMonth = '', today = '' } = {}) {
  if (!file || !/\.xlsx$/i.test(file.name) || file.size > 5 * 1024 * 1024) {
    throw new Error('Chọn file .xlsx tối đa 5 MB.');
  }
  const book = await workbook();
  try {
    await book.xlsx.load(await file.arrayBuffer());
  } catch {
    throw new Error('Không đọc được file Excel. Hãy dùng file .xlsx hợp lệ.');
  }
  const sheet = book.worksheets[0];
  if (!sheet) throw new Error('File không có trang dữ liệu.');

  const colMap = {};
  const maxCol = Math.min(20, sheet.columnCount || 0);
  for (let c = 1; c <= maxCol; c++) {
    const h = normKey(readCell(sheet.getRow(1).getCell(c)));
    if (!h) continue;
    if (h === 'thang' || h === 'thang quy') colMap.month = c;
    else if (h === 'ngay' || h === 'ngay thu' || h === 'ngay dong') colMap.date = c;
    else if (h === 'thanh vien' || h === 'ho va ten' || h === 'ho ten') colMap.full_name = c;
    else if (h === 'email') colMap.email = c;
    else if (h === 'doi' || h === 'doi bong') colMap.team_name = c;
    else if (h === 'hinh thuc' || h === 'trang thai') colMap.status = c;
    else if (h === 'so thang') colMap.months = c;
    else if (h.startsWith('so tien') || h === 'quy doi') colMap.amount = c;
    else if (h === 'danh muc') colMap.category = c;
    else if (h.startsWith('nguoi thu') || h.startsWith('nguoi nop') || h === 'nguoi chi') colMap.paid_by = c;
    else if (h.startsWith('ghi chu') || h.startsWith('chung tu')) colMap.notes = c;
  }

  if (!colMap.full_name && !colMap.email) {
    throw new Error(
      'File thiếu cột "Thành viên" (hoặc "Email"). Hãy tải mẫu Excel Đóng quỹ để nhập đúng cột.'
    );
  }

  const fallbackToday = today || vietnamToday();
  const rows = [];

  for (let r = 2; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    const rawMonth = colMap.month ? readCell(row.getCell(colMap.month)) : null;
    const rawDate = colMap.date ? readCell(row.getCell(colMap.date)) : null;
    const rawName = colMap.full_name ? readCell(row.getCell(colMap.full_name)) : null;
    const rawEmail = colMap.email ? readCell(row.getCell(colMap.email)) : null;
    const rawTeam = colMap.team_name ? readCell(row.getCell(colMap.team_name)) : null;
    const rawStatus = colMap.status ? readCell(row.getCell(colMap.status)) : null;
    const rawMonths = colMap.months ? readCell(row.getCell(colMap.months)) : null;
    const rawAmount = colMap.amount ? readCell(row.getCell(colMap.amount)) : null;
    const rawCategory = colMap.category ? readCell(row.getCell(colMap.category)) : null;
    const rawPaidBy = colMap.paid_by ? readCell(row.getCell(colMap.paid_by)) : null;
    const rawNotes = colMap.notes ? readCell(row.getCell(colMap.notes)) : null;

    if (
      [rawMonth, rawDate, rawName, rawEmail, rawTeam, rawStatus, rawMonths, rawAmount, rawCategory, rawPaidBy, rawNotes].every(
        (x) => x == null
      )
    ) {
      continue;
    }
    if (isSampleOrSummaryRow(rawMonth, rawDate, rawName || rawEmail, rawNotes)) {
      continue;
    }

    for (const [label, val] of [
      ['Thành viên', rawName],
      ['Email', rawEmail],
      ['Đội', rawTeam],
      ['Hình thức', rawStatus],
      ['Số tháng', rawMonths],
      ['Danh mục', rawCategory],
      ['Người thu / nộp', rawPaidBy],
      ['Ghi chú', rawNotes],
    ]) {
      if (val && val.__formula) {
        throw new Error(`Dòng ${r}, cột ${label}: không dùng công thức hoặc liên kết.`);
      }
    }

    const full_name = rawName == null ? '' : String(rawName).trim();
    const email = rawEmail == null ? '' : String(rawEmail).trim().toLowerCase();
    if (!full_name && !email) {
      throw new Error(`Dòng ${r}: Phải có tên Thành viên hoặc Email.`);
    }

    const occurred_on = parseExcelDateValue(rawDate, r, 'Ngày') || fallbackToday;
    const month = parseExcelMonthValue(rawMonth, occurred_on, defaultMonth, r);

    let status = 'paid';
    if (rawStatus != null && String(rawStatus).trim() !== '') {
      const sk = normKey(rawStatus);
      if (['da dong', 'paid', 'thu', 'dong quy'].includes(sk)) status = 'paid';
      else if (['mien dong', 'mien', 'exempt'].includes(sk)) status = 'exempt';
      else throw new Error(`Dòng ${r}: Cột Hình thức "${rawStatus}" không hợp lệ (chỉ ghi "Đã đóng" hoặc "Miễn đóng").`);
    }

    let months = 1;
    if (rawMonths != null && String(rawMonths).trim() !== '') {
      const mNum = Number(String(rawMonths).trim());
      if (!Number.isInteger(mNum) || mNum < 1 || mNum > 24) {
        throw new Error(`Dòng ${r}: Số tháng phải là số nguyên từ 1 đến 24.`);
      }
      months = mNum;
    }

    const amount = parseVndAmount(rawAmount, r, true);

    rows.push({
      source_row: r,
      month,
      occurred_on,
      full_name: full_name || null,
      email: email || null,
      team_name: rawTeam == null ? null : String(rawTeam).trim() || null,
      status,
      months,
      amount,
      category: rawCategory == null ? 'Đóng quỹ' : String(rawCategory).trim() || 'Đóng quỹ',
      paid_by: rawPaidBy == null ? null : String(rawPaidBy).trim() || null,
      notes: rawNotes == null ? null : String(rawNotes).trim() || null,
    });

    if (rows.length > 500) {
      throw new Error('File vượt quá 500 dòng đóng quỹ mỗi lần nhập.');
    }
  }

  if (!rows.length) {
    throw new Error('File chưa có dòng đóng quỹ hợp lệ (ngoài dòng ví dụ VD).');
  }
  return rows;
}

export async function buildDuesExportWorkbook(rows = [], month = '') {
  const book = await workbook();
  const sheet = book.addWorksheet('Dong quy');
  const monthLabel = formatMonth(month) || month || '';
  const statusMap = {
    paid: 'Đã đóng',
    exempt: 'Miễn đóng',
    debt: 'Chưa đóng',
    unpaid: 'Chưa đóng',
    pending: 'Chưa đến kỳ',
    none: 'Không thu',
  };

  sheet.addRow([
    'Tháng',
    'Thành viên',
    'Ngày sinh',
    'Email',
    'Đội tham gia',
    'Chi tiết mức quỹ',
    'Số tiền tháng phải đóng (VNĐ)',
    'Trạng thái',
    'Ghi chú',
  ]);
  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF16324F' } };

  let totalDue = 0;
  let totalPaid = 0;
  let totalRemaining = 0;

  for (const r of rows) {
    const person = r.person || r;
    const totalAmount = Number(r.totalAmount ?? person.total ?? 0);
    const paidAmount = Number(r.paidAmount ?? (r.status === 'paid' ? totalAmount : 0));
    const unpaidAmount = Number(r.unpaidAmount ?? (r.status === 'debt' ? totalAmount : 0));
    totalDue += totalAmount;
    totalPaid += paidAmount;
    totalRemaining += unpaidAmount;

    sheet.addRow([
      sanitizeCell(monthLabel),
      sanitizeCell(person.name || person.full_name || ''),
      formatDate(person.date_of_birth),
      sanitizeCell(person.email || ''),
      sanitizeCell(r.teamNames || (person.teams || []).map((t) => t.name).join(' + ')),
      sanitizeCell(r.breakdown || (r.isMaintenance ? 'Phí duy trì' : '')),
      totalAmount,
      statusMap[r.status] || r.status || 'Chưa đóng',
      sanitizeCell(person.notes || ''),
    ]);
  }

  sheet.addRow([]);
  sheet.addRow(['Tổng số thành viên', rows.length]);
  sheet.addRow(['Tổng tiền quỹ trong tháng', totalDue]);
  sheet.addRow(['Tổng đã thu', totalPaid]);
  sheet.addRow(['Tổng còn phải thu', totalRemaining]);

  [14, 28, 15, 26, 30, 36, 26, 16, 30].forEach((w, idx) => {
    sheet.getColumn(idx + 1).width = w;
  });
  sheet.autoFilter = { from: 'A1', to: 'I1' };
  return book;
}

export async function exportDues(rows = [], month = '') {
  const book = await buildDuesExportWorkbook(rows, month);
  const safeMonth = String(month || '').replace(/[^0-9-]/g, '') || 'clb';
  await download(book, `dong-quy-${safeMonth}.xlsx`);
}
