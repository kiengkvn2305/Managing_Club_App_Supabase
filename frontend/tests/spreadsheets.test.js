import test from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import {
  parseMembers,
  buildMembersWorkbook,
  buildFinanceWorkbook,
  buildFinanceTemplateWorkbook,
  parseFinanceImport,
  buildDuesTemplateWorkbook,
  parseDuesImport,
} from '../src/spreadsheets.js';

const headers = ['full_name', 'email', 'phone', 'date_of_birth', 'position', 'preferred_foot', 'status', 'notes'];
async function fileWith(row) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Thanh vien');
  sheet.addRow(headers); sheet.addRow(row);
  const buffer = await book.xlsx.writeBuffer();
  return { name: 'members.xlsx', size: buffer.byteLength, arrayBuffer: async () => buffer };
}
test('imports a real Excel file and keeps phone as text', async () => {
  const file = await fileWith(['Nguyễn An', 'an@example.test', '0912345678', '2000-02-29', 'GK', 'right', 'active', '']);
  const rows = await parseMembers(file);
  assert.equal(rows[0].full_name, 'Nguyễn An');
  assert.equal(rows[0].phone, '0912345678');
  assert.equal(rows[0].date_of_birth, '2000-02-29');
});
test('rejects formulas and numeric phone values', async () => {
  await assert.rejects(() => fileWith([{ formula: '1+1', result: 2 }]).then(parseMembers), /không dùng công thức/);
  await assert.rejects(() => fileWith(['An', '', 912345678]).then(parseMembers), /Text/);
});
test('team export omits club memberships while retaining team position and jersey', async () => {
  const items = [{ full_name: 'An', phone: '0912345678', teams: [{ id: 1, name: 'A', position: 'GK', jersey_number: 0 }, { id: 2, name: 'B' }] }];
  const team = (await buildMembersWorkbook(items, '1')).worksheets[0];
  const headers = team.getRow(1).values.slice(1);
  assert.equal(headers.includes('Đội tham gia'), false);
  assert.equal(team.getRow(2).getCell(5).value, 'GK');
  assert.equal(team.getRow(2).getCell(6).value, '0');
  const club = (await buildMembersWorkbook(items)).worksheets[0];
  assert.equal(club.getRow(2).getCell(5).value, 'A, B');
});

test('export protects against formula injection for values starting with formula operators', async () => {
  const items = [{ full_name: '=SUM(1,2)', notes: '+danger', phone: '-0912345678', teams: [] }];
  const book = await buildMembersWorkbook(items);
  const sheet = book.worksheets[0];
  assert.equal(sheet.getRow(2).getCell(1).value, "'=SUM(1,2)");
  assert.equal(sheet.getRow(2).getCell(3).value, "'-0912345678");
  assert.equal(sheet.getRow(2).getCell(8).value, "'+danger");
});

test('large 500-row Excel import parses cleanly and enforces 500-row & 5MB limits', async () => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Thanh vien');
  sheet.addRow(headers);
  for (let i = 1; i <= 500; i++) {
    sheet.addRow([
      `Cầu thủ ${i}`,
      `player${i}@fcms.test`,
      `090${String(i).padStart(7, '0')}`,
      '15/05/2001',
      'CM',
      i % 2 === 0 ? 'right' : 'left',
      i % 10 === 0 ? 'graduated' : 'active',
      `Ghi chú ${i}`,
    ]);
  }
  const buffer = await book.xlsx.writeBuffer();
  const parsed = await parseMembers({
    name: 'large-500.xlsx',
    size: buffer.byteLength,
    arrayBuffer: async () => buffer,
  });
  assert.equal(parsed.length, 500);
  assert.equal(parsed.sourceRows[0], 2);
  assert.equal(parsed.sourceRows[499], 501);
  assert.equal(parsed[9].status, 'graduated');
  assert.equal(parsed[0].date_of_birth, '2001-05-15');

  // > 500 rows must be rejected
  sheet.addRow(['Cầu thủ 501', 'p501@fcms.test', '0900000501', '01/01/2000', 'GK', 'right', 'active', '']);
  const overBuffer = await book.xlsx.writeBuffer();
  await assert.rejects(
    parseMembers({ name: 'over-500.xlsx', size: overBuffer.byteLength, arrayBuffer: async () => overBuffer }),
    /tối đa 500 dòng/
  );

  // > 5 MB file must be rejected
  await assert.rejects(
    parseMembers({ name: 'huge.xlsx', size: 5 * 1024 * 1024 + 1, arrayBuffer: async () => buffer }),
    /tối đa 5 MB/
  );
});

test('large 500-row Excel exports (members and finance) build valid workbooks', async () => {
  const members = Array.from({ length: 500 }, (_, idx) => ({
    full_name: `Thành viên ${idx + 1}`,
    date_of_birth: '2002-08-19',
    phone: `091${String(idx + 1).padStart(7, '0')}`,
    email: `m${idx + 1}@fcms.test`,
    preferred_foot: 'right',
    status: 'active',
    notes: '',
    teams: [{ id: 1, name: 'Đội 1', position: 'CM', jersey_number: idx }],
  }));
  const mBook = await buildMembersWorkbook(members, '', { activity_start_date: '2025-09-01' });
  assert.equal(mBook.worksheets[0].rowCount, 501);
  const mBuf = await mBook.xlsx.writeBuffer();
  assert.ok(mBuf.byteLength > 10000);

  const txRows = Array.from({ length: 500 }, (_, idx) => ({
    occurred_on: '2026-11-20',
    type: idx % 2 === 0 ? 'income' : 'expense',
    description: `Khoản thu chi ${idx + 1}`,
    amount: 100000 + idx,
    has_receipt: idx % 3 === 0,
    category: 'Quỹ đội',
    paid_by: 'Thủ quỹ',
    notes: '',
  }));
  const fBook = await buildFinanceWorkbook(txRows, { income: 25000000, expense: 12000000, balance: 13000000, remaining: 13000000 }, []);
  assert.equal(fBook.worksheets[0].rowCount, 506);
  assert.equal(fBook.worksheets[1].name, 'Dieu chinh quy');
});

test('parseFinanceImport supports exact 7-column expense screenshot sheet (skipping VD & Tổng rows) and 8-column combined Thu/Chi template', async () => {
  // 1. Exact 7-column layout from user screenshot
  const expenseBook = new ExcelJS.Workbook();
  const s1 = expenseBook.addWorksheet('Bang ke chi');
  s1.addRow(['THÁNG', 'Ngày', 'Nội dung chi', 'Danh mục', 'Số tiền (VNĐ)', 'Người chi', 'Ghi chú / Chứng từ']);
  s1.addRow(['VD', '05/09/2026', 'Thuê sân tập buổi 1', 'Sân tập', '600.000', 'Nguyễn Văn B', 'Dòng ví dụ – không tính vào tổng']);
  s1.addRow(['09/2026', '12/09/2026', 'Thuê sân tập buổi 2', 'Sân tập', '650.000', 'Nguyễn Văn B', 'HĐ #02']);
  s1.addRow(['09/2026', '19/09/2026', 'Mua nước suối cả đội', 'Nước uống', 120000, 'Lê Minh', '']);
  s1.addRow(['Tổng cộng', '', '', '', { formula: 'SUM(E3:E4)', result: 770000 }, '', '']);
  const buf1 = await expenseBook.xlsx.writeBuffer();

  const parsed7 = await parseFinanceImport({
    name: 'bang-ke-chi.xlsx',
    size: buf1.byteLength,
    arrayBuffer: async () => buf1,
  });
  assert.equal(parsed7.length, 2);
  assert.deepEqual(parsed7[0], {
    source_row: 3,
    occurred_on: '2026-09-12',
    type: 'expense',
    description: 'Thuê sân tập buổi 2',
    category: 'Sân tập',
    amount: 650000,
    paid_by: 'Nguyễn Văn B',
    notes: 'HĐ #02',
  });
  assert.equal(parsed7[1].type, 'expense');
  assert.equal(parsed7[1].amount, 120000);

  // 2. 8-column combined Sổ thu chi template with both Thu and Chi
  const tplBook = await buildFinanceTemplateWorkbook();
  const s2 = tplBook.worksheets[0];
  s2.addRow(['10/2026', '03/10/2026', 'Thu', 'Tài trợ giải giao hữu', 'Tài trợ', '2.000.000', 'Trần Khoa', 'CK VCB']);
  s2.addRow(['10/2026', '04/10/2026', 'Chi', 'Trọng tài giao hữu', 'Giải đấu', '400.000', 'Thủ quỹ', '']);
  const buf2 = await tplBook.xlsx.writeBuffer();

  const parsed8 = await parseFinanceImport({
    name: 'mau-so-thu-chi.xlsx',
    size: buf2.byteLength,
    arrayBuffer: async () => buf2,
  });
  assert.equal(parsed8.length, 2);
  assert.equal(parsed8[0].type, 'income');
  assert.equal(parsed8[0].amount, 2000000);
  assert.equal(parsed8[1].type, 'expense');
  assert.equal(parsed8[1].amount, 400000);
});

test('parseDuesImport skips VD row, parses team dues and ledger metadata (Ngày, Danh mục, Người thu/nộp, Ghi chú)', async () => {
  const book = await buildDuesTemplateWorkbook([{ id: 1, name: 'Futsal Đội Lớn' }], '2026-11');
  const sheet = book.worksheets[0];
  sheet.addRow([
    '11/2026',
    '06/11/2026',
    'Nguyễn Chí Bảo',
    'bao@club.vn',
    'Futsal Đội Lớn',
    'Đã đóng',
    1,
    '150.000',
    'Đóng quỹ T11',
    'Nguyễn Chí Bảo',
    'CK MB Bank #9981',
  ]);
  sheet.addRow([
    '',
    '',
    'Trần Hoàng Nam',
    '',
    'Futsal Đội Lớn',
    'Miễn đóng',
    2,
    '',
    '',
    '',
    'Học bổng CLB',
  ]);
  const buf = await book.xlsx.writeBuffer();

  const rows = await parseDuesImport(
    { name: 'mau-dong-quy.xlsx', size: buf.byteLength, arrayBuffer: async () => buf },
    { defaultMonth: '2026-11', today: '2026-11-10' }
  );

  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    source_row: 3,
    month: '2026-11-01',
    occurred_on: '2026-11-06',
    full_name: 'Nguyễn Chí Bảo',
    email: 'bao@club.vn',
    team_name: 'Futsal Đội Lớn',
    status: 'paid',
    months: 1,
    amount: 150000,
    category: 'Đóng quỹ T11',
    paid_by: 'Nguyễn Chí Bảo',
    notes: 'CK MB Bank #9981',
  });
  assert.deepEqual(rows[1], {
    source_row: 4,
    month: '2026-11-01',
    occurred_on: '2026-11-10',
    full_name: 'Trần Hoàng Nam',
    email: null,
    team_name: 'Futsal Đội Lớn',
    status: 'exempt',
    months: 2,
    amount: null,
    category: 'Đóng quỹ',
    paid_by: null,
    notes: 'Học bổng CLB',
  });
});
