// 확장 프로그램의 계산 로직이 파이썬(원본 엑셀 2025-06-08)과 같은 값을 내는지 node 로 검사한다.
//   node tests/js/test_extension.mjs
import assert from 'node:assert/strict';
import { normalizeSales, normalizeAds, parsePercent, parseRatio, parseDate } from '../../extension/lib/parse.js';
import * as S from '../../extension/lib/store.js';
import { computeLedger } from '../../extension/lib/ledger.js';

// chrome.storage 흉내
const mem = {};
globalThis.chrome = { storage: { local: { get: async (k) => { const ks = Array.isArray(k) ? k : [k]; const o = {}; for (const x of ks) if (x in mem) o[x] = mem[x]; return o; }, set: async (o) => Object.assign(mem, o), remove: async (k) => { for (const x of (Array.isArray(k) ? k : [k])) delete mem[x]; }, getBytesInUse: async (k) => (k in mem ? JSON.stringify(mem[k]).length : 0) }, sync: { get: async () => ({}), set: async () => {} } } };

const D = '2025-06-08';
const approx = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

// 파서
approx(parsePercent('7.8%'), 0.078); approx(parsePercent(7.8), 0.078); approx(parsePercent(0.15, true), 0.0015);
assert.equal(parseRatio('400%'), 4); assert.equal(parseRatio(400, true), 4); assert.equal(parseDate('조회기간 2025.06.08 ~'), D);

const salesRecords = [
  { '옵션 ID': '12,340,330,543', '옵션명': '버킷햇 블랙', '상품명': '버킷햇', '등록상품ID': '7088112678', '카테고리': '패션', '판매방식': '로켓그로스', '매출': '90,000원', '주문': '9', '판매량': '9', '방문자': '14', '조회': '14', '장바구니': '1', '구매 전환율': '64.29%' },
  { '옵션 ID': '12340330547', '옵션명': '버킷햇 아이보리', '상품명': '버킷햇', '등록상품ID': '7088112678', '카테고리': '패션', '판매방식': '로켓그로스', '매출': '45,000', '주문': '3', '판매량': '3', '방문자': '8', '조회': '8', '장바구니': '2', '구매 전환율': '37.5%' },
  { '옵션 ID': '12340251321', '옵션명': '조거 1개', '상품명': '조거', '등록상품ID': '1', '카테고리': '패션', '판매방식': '로켓그로스', '매출': '148,500', '주문': '15', '판매량': '15', '방문자': '20', '조회': '20', '장바구니': '1', '구매 전환율': '75%' },
  { '옵션 ID': '12340251323', '옵션명': '조거 2개', '상품명': '조거', '등록상품ID': '1', '카테고리': '패션', '판매방식': '로켓그로스', '매출': '111,300', '주문': '7', '판매량': '7', '방문자': '12', '조회': '12', '장바구니': '2', '구매 전환율': '58%' },
  { '옵션 ID': '12340664987', '옵션명': '파우치 핑크', '상품명': '파우치', '등록상품ID': '1', '카테고리': '여행', '판매방식': '로켓그로스', '매출': '13,000', '주문': '1', '판매량': '1', '방문자': '6', '조회': '6', '장바구니': '1.5', '구매 전환율': '16%' },
  { '옵션 ID': '12340664978', '옵션명': '파우치 그린', '상품명': '파우치', '등록상품ID': '1', '카테고리': '여행', '판매방식': '로켓그로스', '매출': '13,000', '주문': '1', '판매량': '1', '방문자': '6', '조회': '6', '장바구니': '1.5', '구매 전환율': '16%' },
  { '옵션 ID': '합계', '옵션명': '', '매출': '420,800' },
  { '옵션 ID': '99999999999', '옵션명': '매핑 안 됨', '매출': '1,000', '판매량': '1' },
];
const sales = normalizeSales(salesRecords, D);
assert.equal(sales.length, 7); assert.equal(sales[0].option_id, '12340330543'); assert.equal(sales[0].revenue, 90000); approx(sales[0].conversion, 0.6429, 1e-4);
assert.deepEqual(normalizeSales([{ a: 1 }], D), []);

const adsRecords = [
  { '캠페인 이름': '1_버킷햇_240%', '목표 광고수익률': '400%', '일 예산': '70,000', '광고비': '67,241', '광고전환 매출': '180,000', '구매전환율': '7.8%', '클릭률': '0.15%', '노출수': '51,328', '클릭수': '153', '총 판매수량': '12' },
  { '캠페인 이름': '2_조거팬츠_238%', '목표 광고수익률': '350%', '일 예산': '80,000', '광고비': '70,328', '광고전환 매출': '259,800', '구매전환율': '15.3%', '클릭률': '0.20%', '노출수': '24,384', '클릭수': '150', '총 판매수량': '23' },
  { '캠페인 이름': '3_여행용파우치_247%', '목표 광고수익률': '400%', '일 예산': '40,000', '광고비': '13,274', '광고전환 매출': '26,000', '구매전환율': '6.7%', '클릭률': '0.10%', '노출수': '13,454', '클릭수': '30', '총 판매수량': '2' },
  { '캠페인 이름': '합계', '광고비': '150,843' },
];
const ads = normalizeAds(adsRecords, D);
assert.equal(ads.length, 3); assert.equal(ads[0].spend, 67241); assert.equal(ads[0].target_roas, 4); approx(ads[0].ctr, 0.0015, 1e-6);

// 저장소 + 매핑 + 장부
const d = await S.load();
const map = [['12340330543', '1_버킷햇_240%', 6000], ['12340330547', '1_버킷햇_240%', 6000], ['12340251321', '2_조거팬츠_238%', 5500], ['12340251323', '2_조거팬츠_238%', 8500], ['12340664987', '3_여행용파우치_247%', 7400], ['12340664978', '3_여행용파우치_247%', 7400]];
for (const [id, camp, m] of map) { S.upsertOption(d, { option_id: id, product_name: id, campaign: camp }); S.setMargin(d, id, m); }
S.upsertSales(d, sales); S.upsertAds(d, ads); S.upsertSales(d, sales); // 중복 저장 → 덮어쓰기
await S.save(d);
assert.equal(Object.keys(d.sales[D]).length, 7);
assert.deepEqual(S.campaigns(d), ['1_버킷햇_240%', '2_조거팬츠_238%', '3_여행용파우치_247%']);
assert.deepEqual(S.unmappedOptionIds(d), ['99999999999']);

let led = computeLedger(d, D, D);
const by = Object.fromEntries(led.campaigns.map((c) => [c.campaign, c.days[D]]));
approx(by['1_버킷햇_240%'].spend_vat, 73965.1); approx(by['1_버킷햇_240%'].roas, 2.6769, 1e-3); approx(by['1_버킷햇_240%'].cpc, 439.48);
assert.equal(by['1_버킷햇_240%'].actual_qty, 12); assert.equal(by['1_버킷햇_240%'].margin_total, 72000);
approx(by['1_버킷햇_240%'].profit, -1965.1); approx(by['2_조거팬츠_238%'].profit, 64639.2); approx(by['3_여행용파우치_247%'].profit, 198.6);
approx(led.total_profit[D], 62872.7); assert.deepEqual(led.unmapped_options, ['99999999999']);
approx(led.campaigns[0].months['2025-06'].profit, -1965.1); approx(led.campaigns[0].months['2025-06'].roas, 2.6769, 1e-3);
led = computeLedger(d); assert.equal(led.dates[0], '2025-06-01'); assert.equal(led.dates[led.dates.length - 1], '2025-06-30');

// 마진 이력: 6/10 부터 4000 → 6/8, 6/9 는 6000 유지
for (const date of ['2025-06-09', '2025-06-10']) S.upsertSales(d, [{ ...sales[0], date, quantity: 10 }]);
S.setMargin(d, '12340330543', 4000, '2025-06-10', '쿠폰'); S.setMargin(d, '12340330547', 4000, '2025-06-10');
led = computeLedger(d, D, '2025-06-10');
const c1 = led.campaigns.find((c) => c.campaign === '1_버킷햇_240%');
assert.equal(c1.days[D].margin_total, 72000); assert.equal(c1.days['2025-06-09'].margin_total, 60000); assert.equal(c1.days['2025-06-10'].margin_total, 40000);
const lk = S.marginLookup(d); assert.equal(lk('12340330543', '2025-01-01'), 6000); assert.equal(lk('12340330543', '2025-06-10'), 4000);
S.deleteMargin(d, '12340330543', '2025-06-10'); assert.equal(S.marginLookup(d)('12340330543', '2025-06-10'), 6000);

// 광고 ACTION 메모는 새 값이 비면 유지
S.upsertAds(d, [{ ...ads[0], action: '메모' }]); S.upsertAds(d, [{ ...ads[0], action: '' }]); assert.equal(d.ads[D]['1_버킷햇_240%'].action, '메모');
console.log('extension logic: all checks passed');

// xlsx 리더 + 리포트 가져오기
{
  const { readFileSync } = await import('node:fs');
  const { importSalesFile } = await import('../../extension/lib/importer.js');
  const { fileToRecords, parseCsv } = await import('../../extension/lib/xlsx.js');
  const buf = readFileSync(new URL('./fixtures/sales_2025-06-08.xlsx', import.meta.url));
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const recs = await fileToRecords(ab, 'sales_2025-06-08.xlsx');
  assert.equal(recs.length, 7); assert.equal(recs[0]['옵션ID'], 12340330543); assert.equal(recs[0]['매출'], 90000);
  const before = await S.load(); delete before.sales['2025-06-08']; await S.save(before);
  const r = await importSalesFile(ab, '상품별 판매 리포트_20250608.xlsx', null);
  assert.equal(r.date, '2025-06-08'); assert.equal(r.saved, 7);
  const r2 = await importSalesFile(ab, 'report.xlsx', '2025-07-01'); assert.equal(r2.date, '2025-07-01');
  const r3 = await importSalesFile(ab, '판매분석_20250902_130501.xlsx', '2025-09-01'); assert.equal(r3.date, '2025-09-01'); // 다운로드 시각보다 고른 날짜 우선
  const r4 = await importSalesFile(ab, '상품별 판매 리포트_20250901~20250901.xlsx', '2025-09-05'); assert.equal(r4.date, '2025-09-01'); // 기간 표기는 최우선
  const csv = '﻿옵션ID,옵션명,매출,판매량\n"1,234",테스트,"10,000",3\n';
  const crecs = await fileToRecords(new TextEncoder().encode(csv).buffer, 'a.csv'); assert.equal(crecs.length, 1); assert.equal(crecs[0]['옵션명'], '테스트');
  assert.deepEqual(parseCsv('a,"b,c"\n1,2'), [['a', 'b,c'], ['1', '2']]);
  await assert.rejects(importSalesFile(new TextEncoder().encode('아무거나').buffer, 'x.csv'), /찾지 못했습니다/);
  console.log('xlsx import: all checks passed');
}

// 붙여넣기 / 파일 종류 자동 판단
{
  const { pasteToRecords, importAnyFile } = await import('../../extension/lib/importer.js');
  const { readFileSync } = await import('node:fs');
  const txt = '캠페인 이름\t상태\t광고비\t광고전환 매출\t노출수\t클릭수\n1_버킷햇_240%\t운영중\t67,241\t180,000\t51,328\t153\n합계\t\t67,241\t180,000\t51,328\t153\n';
  const recs = pasteToRecords(txt, ['캠페인']); assert.equal(recs.length, 2); assert.equal(recs[0]['광고비'], '67,241');
  const rows = normalizeAds(recs, '2025-06-08'); assert.equal(rows.length, 1); assert.equal(rows[0].spend, 67241);
  const spaced = '캠페인 이름   광고비   노출수\n1_버킷햇_240%   67,241   51,328\n'; assert.equal(pasteToRecords(spaced, ['캠페인'])[0]['노출수'], '51,328');
  assert.deepEqual(pasteToRecords('아무 글자', ['캠페인']), []);
  const buf = readFileSync(new URL('./fixtures/sales_2025-06-08.xlsx', import.meta.url));
  const r = await importAnyFile(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), 'x.xlsx', '2025-06-20'); assert.equal(r.kind, 'sales'); assert.equal(r.saved, 7);
  const adsCsv = new TextEncoder().encode('캠페인 이름,광고비,광고전환 매출\n1_버킷햇_240%,"67,241","180,000"\n').buffer;
  const r2 = await importAnyFile(adsCsv, 'ads.csv', '2025-06-21'); assert.equal(r2.kind, 'ads'); assert.equal(r2.saved, 1);
  console.log('paste/any-file import: all checks passed');
}

// 광고센터 목록 형태: '?' 아이콘 섞인 머리글, '305.19% 목표 350%' 칸, '⚠ 10,000원', 행별 날짜
{
  const { parseNumber, firstMatch, normHeader } = await import('../../extension/lib/parse.js');
  assert.equal(parseNumber('⚠ 10,000원'), 10000); assert.equal(parseNumber('2,859원'), 2859); assert.equal(parseNumber('305.19% 목표 350%'), 3.0519);
  const hs = ['캠페인 이름 ↕', 'ON/OFF', '주간 예산 점수 ? (오늘 제외)', '예산 ?', '광고비 효율성 ? 광고수익률', '오늘 누적광고비', '집행 광고비', '주요 결과 ? 광고 전환 매출 ?', '클릭률', '클릭수'].map(normHeader);
  assert.equal(firstMatch(hs, ['광고예산', '일 예산', '예산'], ['점수', '주간']), 3);
  assert.equal(firstMatch(hs, ['집행 광고비', '광고비'], ['오늘', '누적', '효율', '수익률']), 6);
  assert.equal(firstMatch(hs, ['광고전환 매출', '광고 전환 매출'], []), 7);
  assert.equal(firstMatch(hs, ['클릭수', '클릭'], ['률']), 9);
  const rec = { '캠페인 이름 ↕': 'AI 스마트광고 0. 소량 재고', 'ON/OFF': 'ON', '주간 예산 점수 ? (오늘 제외)': '100점', '예산 ?': '⚠ 10,000원', '광고비 효율성 ? 광고수익률': '305.19% 목표 350%', '오늘 누적광고비': '202원', '집행 광고비': '30,964원', '주요 결과 ? 광고 전환 매출 ?': '94,500원', '전환율': '7.8%', '노출수': '51,328', '클릭수': '153', '클릭률': '0.30%', '광고 전환 판매 수': '12' };
  const [r] = normalizeAds([rec], '2026-09-01');
  assert.equal(r.campaign, '0. 소량 재고'); assert.equal(r.target_roas, 3.5); assert.equal(r.budget, 10000); assert.equal(r.spend, 30964); assert.equal(r.ad_revenue, 94500);
  assert.equal(r.conversion, 0.078); assert.equal(r.impressions, 51328); assert.equal(r.clicks, 153); assert.equal(r.ctr, 0.003); assert.equal(r.ad_orders, 12);
  const [r2] = normalizeAds([{ '날짜': '2026-08-30', '캠페인': 'X', '광고비': '1,000' }], '2026-09-01'); assert.equal(r2.date, '2026-08-30');
  const [r3] = normalizeAds([{ '캠페인 이름': '37. 끈나시', '집행 광고비': '28,824원', '종료일': '2026.05.14 종료' }], '2026-09-02'); assert.equal(r3.date, '2026-09-02'); assert.equal(r3.spend, 28824); // 종료일은 날짜 열이 아님
  const [s2] = normalizeSales([{ '일자': '2026.08.30', '옵션ID': '123', '매출': '10', '판매량': '1' }], '2026-09-01'); assert.equal(s2.date, '2026-08-30');
  console.log('ad-center parsing: all checks passed');
}

// 예전 엑셀 장부 가져오기(4번 시트) + 미리보기/적용/되돌리기/삭제 + 자연매출 지표
{
  const { readFileSync } = await import('node:fs');
  const L = await import('../../extension/lib/legacy.js');
  await S.replaceAll({});
  const buf = readFileSync(new URL('./fixtures/legacy_small.xlsx', import.meta.url));
  const parsed = await L.parseLegacyWorkbook(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), 'small.xlsx');
  assert.deepEqual([parsed.from, parsed.to, parsed.campaigns.length, parsed.cells, parsed.mapping.length, parsed.marginFrom], ['2025-06-08', '2025-06-08', 2, 2, 3, '2025-06-09']);
  assert.equal(parsed.sales.length, 3); assert.equal(parsed.sales[0].revenue, 90000); assert.equal(parsed.salesFrom, '2025-06-08');
  const b = parsed.legacy['2025-06-08']['1_버킷햇_240%'];
  approx(b.spend_vat, 73965.1); approx(b.spend, 67241, 0.01); approx(b.ad_revenue, 180000, 5); assert.equal(b.actual_qty, 12); assert.equal(b.margin_total, 72000); approx(b.profit, -1965.1);
  let d = await S.load(); assert.deepEqual(L.previewAgainst(d, parsed), { overlapDays: 0, dailyDays: 0, newOptions: 3, changedOptions: 0, salesRows: 3, salesOverwrite: 0 });
  const r = await L.applyLegacy(parsed, { withMapping: true }); d = await S.load();
  assert.equal(r.salesSaved, 3); assert.equal(Object.keys(d.sales['2025-06-08']).length, 3);
  assert.equal(d.options.length, 3); assert.equal(d.margins.length, 3); assert.equal(d.margins[0].effective_from, ''); // 이력 없으면 처음부터
  let led = computeLedger(d, '2025-06-08', '2025-06-08');
  const c1 = led.campaigns.find((c) => c.campaign === '1_버킷햇_240%').days['2025-06-08'];
  assert.equal(c1.legacy, true); approx(c1.profit, -1965.1); assert.equal(c1.actual_qty, 12); assert.equal(c1.organic_qty, 0); approx(c1.roas, 2.6769, 1e-3);
  assert.equal(c1.revenue, 135000); // 3번 시트 매출 (버킷햇 블랙 90,000 + 아이보리 45,000)
  const un = led.campaigns.find((c) => c.campaign === '(캠페인 없음)').days['2025-06-08']; assert.equal(un.revenue, 5000); assert.equal(un.actual_qty, 1); // 매핑 없는 옵션은 자연 판매
  approx(led.total_profit['2025-06-08'], -1965.1 + 64639.2);
  // 엑셀 마지막 날짜(6/8)까지는 엑셀 확정값만 쓴다: 같은 날 ①로 저장한 옵션별 판매는 무시
  S.upsertSales(d, [{ date: '2025-06-08', option_id: '12340330543', option_name: 'x', product_name: '', product_id: '', category: '', sales_type: '', revenue: 100000, orders: 10, quantity: 10, visitors: 0, views: 0, carts: 0, conversion: null }]);
  S.upsertSales(d, [{ date: '2025-06-09', option_id: '12340330543', option_name: 'x', product_name: '', product_id: '', category: '', sales_type: '', revenue: 50000, orders: 5, quantity: 5, visitors: 0, views: 0, carts: 0, conversion: null }]);
  await S.save(d); led = computeLedger(d, '2025-06-08', '2025-06-09');
  const c2 = led.campaigns.find((c) => c.campaign === '1_버킷햇_240%');
  assert.equal(c2.days['2025-06-08'].actual_qty, 12); assert.equal(c2.days['2025-06-08'].margin_total, 72000); assert.equal(c2.days['2025-06-08'].legacy, true); // 엑셀 값 유지
  assert.equal(c2.days['2025-06-08'].revenue, 145000); // 매출은 판매 리포트에서: 블랙 100,000(덮어씀) + 아이보리 45,000 (광고 매출이 더 크면 자연 매출 0)
  assert.equal(c2.days['2025-06-08'].organic_revenue, 0);
  assert.equal(c2.days['2025-06-09'].actual_qty, 5); assert.equal(c2.days['2025-06-09'].margin_total, 30000); assert.equal(c2.days['2025-06-09'].revenue, 50000); // 다음 날부터 확장 데이터
  assert.equal(led.legacyCutoff, '2025-06-08');
  // 되돌리기 → 가져오기 전 상태
  await L.undoImport(r.id); d = await S.load();
  assert.equal(Object.keys(d.legacy).length, 0); assert.equal(d.options.length, 0); assert.equal(d.sales['2025-06-08'], undefined); assert.equal(Object.keys(d.sales).length, 1); assert.equal(d.margins.length, 0); assert.equal(d.imports.length, 0); // 가져온 판매 행은 제거, 테스트가 넣은 6/9 행만 남음
  // 다시 적용 → 장부 값만 삭제
  const r2 = await L.applyLegacy(parsed); const n = await L.removeImportData(r2.id); d = await S.load();
  assert.equal(n, 2); assert.equal(Object.keys(d.legacy).length, 0); assert.equal(d.options.length, 3); assert.equal((await L.listImports()).length, 0);
  // 마진 이력이 이미 있으면 엑셀 다음 날부터 적용
  S.setMargin(d, '12340330543', 5000, ''); await S.save(d); await L.applyLegacy(parsed); d = await S.load();
  assert.deepEqual(S.marginHistory(d, '12340330543').map((m) => [m.effective_from, m.margin]), [['', 5000], ['2025-06-09', 6000]]);
  console.log('legacy sheet4 import: all checks passed');
}

// 종합소득세 추정 (기본: 연봉 1.2억, 배우자 + 2022년생 자녀 1명 → 기본공제 450만, 자녀세액공제는 2030년부터)
{
  const T = await import('../../extension/lib/tax.js');
  assert.equal(T.earnedIncomeDeduction(120000000), 15150000);
  assert.equal(T.basicDeduction(T.DEFAULT_TAX_SETTINGS), 4500000);
  assert.equal(T.childTaxCredit(2026, T.DEFAULT_TAX_SETTINGS), 0); assert.equal(T.childTaxCredit(2030, T.DEFAULT_TAX_SETTINGS), 250000);
  assert.equal(T.childTaxCredit(2030, { childrenBirthYears: [2022, 2020] }), 550000); assert.equal(T.childTaxCredit(2024, { childrenBirthYears: [2010] }), 150000);
  const only = T.computeYearTax(2026, 0);
  assert.equal(only.salaryOnly.base, 104850000 - 4500000); approx(only.salaryOnly.gross, 100350000 * 0.35 - 15440000); approx(only.salaryOnly.earnedCredit, 500000);
  assert.equal(only.bizTax, 0);
  const r = T.computeYearTax(2026, 50000000);
  assert.equal(r.withBiz.base, 154850000 - 4500000); assert.equal(r.deductions, 4500000); assert.equal(r.withBiz.childCredit, 0);
  approx(r.bizTax, r.withBiz.all - only.salaryOnly.all); assert.ok(r.effectiveRate > 0.2 && r.effectiveRate < 0.3);
  approx(r.marginalEffective, 0.38 * 0.5 * 1.1, 1e-9); assert.ok(T.computeYearTax(2026, 50000000, { reliefRate: 100 }).reliefApplied <= 0.65 + 1e-9);
  const r0 = T.computeYearTax(2026, 50000000, { reliefRate: 0 }); assert.ok(r0.bizTax > r.bizTax);
  const single = T.computeYearTax(2026, 50000000, { spouse: false, childrenBirthYears: [] }); assert.ok(single.withBiz.all > r.withBiz.all); assert.equal(single.deductions, 1500000);
  const legacyCfg = T.computeYearTax(2026, 50000000, { deductions: 6000000 }); assert.equal(legacyCfg.deductions, 6000000); // 예전 설정(합계) 호환
  const loss = T.computeYearTax(2026, -3000000); assert.equal(loss.bizTax, 0); assert.equal(loss.netAfterTax, -3000000);
  const mb = T.monthlyBreakdown(2026, { 1: 10000000, 2: 10000000, 3: 30000000 });
  approx(mb[0].tax + mb[1].tax + mb[2].tax, r.bizTax, 1); assert.equal(mb[3].empty, true);
  assert.equal(T.bracketsFor(2022), T.BRACKETS_OLD);
  console.log('tax estimate: all checks passed');
}

// 광고 외 지출: 월에 나눠 반영 / 그 날에 반영, 순이익 차감
{
  await S.replaceAll({});
  const d = await S.load();
  S.upsertOption(d, { option_id: '1', product_name: 'a', campaign: 'C' }); S.setMargin(d, '1', 1000);
  for (let day = 1; day <= 30; day++) S.upsertSales(d, [{ date: `2025-06-${String(day).padStart(2, '0')}`, option_id: '1', option_name: 'a', product_name: '', product_id: '', category: '', sales_type: '', revenue: 10000, orders: 1, quantity: 10, visitors: 0, views: 0, carts: 0, conversion: null }]);
  S.addExpense(d, { date: '2025-06-05', category: '트래픽', amount: 300000, mode: 'month' });   // 30일로 나눠 하루 10,000
  S.addExpense(d, { date: '2025-06-10', category: '마케팅', amount: 50000, mode: 'day' });
  await S.save(d);
  const led = computeLedger(d, '2025-06-01', '2025-06-30');
  assert.equal(led.grand.profit, 300000); assert.equal(led.grand.expense, 350000); assert.equal(led.grand.profit_net, -50000);
  approx(led.daily['2025-06-01'].expense, 10000); approx(led.daily['2025-06-10'].expense, 60000); approx(led.daily['2025-06-10'].profit_net, 10000 - 60000);
  approx(led.month_expense['2025-06'], 350000); approx(led.month_profit_net['2025-06'], -50000);
  const week = computeLedger(d, '2025-06-01', '2025-06-07'); approx(week.grand.expense, 70000); // 월 분배분 7일치
  assert.deepEqual(Object.keys(S.expensesByDay(d, '2025-07-01', '2025-07-31')), []);
  console.log('expenses: all checks passed');
}

// 반품·취소·순 판매
{
  const rows = normalizeSales([{ '옵션ID': '1', '옵션명': 'a', '매출': '10,000', '판매량': '10', '반품 수량': '2', '취소 수량': '1' }, { '옵션ID': '2', '옵션명': 'b', '매출': '5,000', '판매량': '5' }], '2025-06-08');
  assert.equal(rows[0].returns, 2); assert.equal(rows[0].cancels, 1); assert.equal(rows[1].returns, 0); assert.equal(rows[0].quantity, 10);
  const none = normalizeSales([{ '옵션ID': '3', '판매량': '4', '매출': '1' }], '2025-06-08'); assert.equal(none[0].returns, null);
  await S.replaceAll({}); const d = await S.load();
  S.upsertOption(d, { option_id: '1', product_name: 'a', campaign: 'C' }); S.upsertOption(d, { option_id: '2', product_name: 'b', campaign: 'C' }); S.setMargin(d, '1', 1000); S.setMargin(d, '2', 1000);
  S.upsertSales(d, rows); S.upsertAds(d, [{ date: '2025-06-08', campaign: 'C', target_roas: 3, budget: 0, spend: 1000, ad_revenue: 5000, conversion: 0, ctr: 0, impressions: 10, clicks: 2, ad_orders: 4, action: '' }]); await S.save(d);
  const c = computeLedger(d, '2025-06-08', '2025-06-08').campaigns[0].days['2025-06-08'];
  // 실제 판매 수 15(취소 반영 후) + 반품·취소 3 = 총 판매 수 18, 자연 = 18 − 광고 4 = 14
  assert.equal(c.actual_qty, 15); assert.equal(c.returns, 2); assert.equal(c.cancels, 1); assert.equal(c.returns_cancels, 3);
  assert.equal(c.gross_qty, 18); assert.equal(c.organic_qty, 14);
  assert.equal(c.ad_orders + c.organic_qty - c.returns_cancels, c.actual_qty);   // 광고 전환 + 자연 − 반품·취소 = 실제
  // 열이 없을 때: 광고 전환 판매 5, 실제 판매 4 → 반품·취소 1, 자연 0 (사용자 스크린샷의 9/1 사례)
  S.upsertSales(d, [{ date: '2025-06-09', option_id: '1', option_name: 'a', product_name: '', product_id: '', category: '', sales_type: '', revenue: 1, orders: 4, quantity: 4, visitors: 0, views: 0, carts: 0, conversion: null }]);
  S.upsertAds(d, [{ date: '2025-06-09', campaign: 'C', target_roas: 3.5, budget: 0, spend: 1000, ad_revenue: 5000, conversion: 0, ctr: 0, impressions: 10, clicks: 2, ad_orders: 5, action: '' }]); await S.save(d);
  const c9 = computeLedger(d, '2025-06-09', '2025-06-09').campaigns[0].days['2025-06-09'];
  assert.equal(c9.ad_orders, 5); assert.equal(c9.actual_qty, 4); assert.equal(c9.organic_qty, 0); assert.equal(c9.returns_cancels, 1); assert.equal(c9.gross_qty, 5);
  const m = computeLedger(d, '2025-06-08', '2025-06-09').campaigns[0].months['2025-06']; assert.equal(m.returns_cancels, 4); assert.equal(m.gross_qty, 23); // 일별 합
  // 연결된 옵션이 없어 판매가 하나도 안 잡힌 캠페인: 광고 전환이 있어도 반품으로 보지 않는다 (양털 슬리퍼 사례)
  S.upsertAds(d, [{ date: '2025-06-09', campaign: 'NOLINK', target_roas: 4, budget: 0, spend: 500, ad_revenue: 3000, conversion: 0, ctr: 0, impressions: 10, clicks: 2, ad_orders: 5, action: '' }]); await S.save(d);
  const nl = computeLedger(d, '2025-06-09', '2025-06-09').campaigns.find((x) => x.campaign === 'NOLINK').days['2025-06-09'];
  assert.equal(nl.ad_orders, 5); assert.equal(nl.actual_qty, 0); assert.equal(nl.returns_cancels, 0); assert.equal(nl.no_sales_link, true);
  assert.equal(computeLedger(d, '2025-06-09', '2025-06-09').campaigns.find((x) => x.campaign === 'C').days['2025-06-09'].returns_cancels, 1);   // 판매가 잡힌 캠페인은 그대로

  // 실제 리포트 열 이름: 취소가 음수(-1)로 오고 '총 판매수' 열이 따로 있다
  const real = normalizeSales([{ '옵션 ID': '1', '옵션명': 'a', '매출(원)': '71600', '주문': '4', '판매량': '4', '방문자': '10', '조회': '12', '장바구니': '1', '구매전환율': '0.98%', '아이템위너 비율(%)': '100', '총 매출(원)': '89500', '총 판매수': '5', '총 취소 금액(원)': '-17900', '총 취소된 상품수': '-1', '즉시 취소된 상품수': '0' }], '2025-06-10');
  assert.equal(real[0].quantity, 4); assert.equal(real[0].gross_qty, 5); assert.equal(real[0].cancels, 1); assert.equal(real[0].revenue, 71600); assert.equal(real[0].visitors, 10);
  S.upsertSales(d, real); S.upsertAds(d, [{ date: '2025-06-10', campaign: 'C', target_roas: 3, budget: 0, spend: 1000, ad_revenue: 5000, conversion: 0, ctr: 0, impressions: 10, clicks: 2, ad_orders: 3, action: '' }]); await S.save(d);
  const c10 = computeLedger(d, '2025-06-10', '2025-06-10').campaigns[0].days['2025-06-10'];
  assert.equal(c10.gross_qty, 5); assert.equal(c10.returns_cancels, 1); assert.equal(c10.organic_qty, 2); assert.equal(c10.actual_qty, 4);
  assert.equal(c10.ad_orders + c10.organic_qty - c10.returns_cancels, c10.actual_qty);
  console.log('returns/cancels: all checks passed');
}

// 트래픽 슬롯
{
  await S.replaceAll({}); const d = await S.load();
  S.upsertOption(d, { option_id: '1', product_name: 'a', campaign: 'C' }); S.setMargin(d, '1', 1000);
  for (let day = 1; day <= 10; day++) S.upsertSales(d, [{ date: `2025-06-${String(day).padStart(2, '0')}`, option_id: '1', option_name: 'a', product_name: '', product_id: '', category: '', sales_type: '', revenue: 1000, orders: 1, quantity: 1, visitors: 0, views: 0, carts: 0, conversion: null }]);
  S.addTraffic(d, { campaign: 'C', start: '2025-06-03', end: '2025-06-05', slots: 2, memo: '테스트' });
  S.addTraffic(d, { campaign: 'C', start: '2025-06-05', end: '', slots: 1 });   // 진행 중 (겹치는 5일은 3슬롯)
  await S.save(d);
  assert.equal(S.trafficSlots(d, 'C', '2025-06-02'), 0); assert.equal(S.trafficSlots(d, 'C', '2025-06-03'), 2); assert.equal(S.trafficSlots(d, 'C', '2025-06-05'), 3); assert.equal(S.trafficSlots(d, 'C', '2025-07-01'), 1);
  assert.deepEqual(S.trafficStatus(d, 'C', '2025-06-10'), { slots: 1, since: '2025-06-05', memo: '' }); assert.equal(S.trafficStatus(d, 'X', '2025-06-10'), null);
  const led = computeLedger(d, '2025-06-01', '2025-06-30'); const c = led.campaigns[0];
  assert.equal(c.days['2025-06-02'].traffic_slots, 0); assert.equal(c.days['2025-06-04'].traffic_slots, 2); assert.equal(c.days['2025-06-05'].traffic_slots, 3);
  assert.equal(c.days['2025-06-20'].traffic_slots, 1); // 판매 데이터 없는 날도 트래픽은 표시
  assert.equal(c.months['2025-06'].traffic_slots, 3);
  S.deleteTraffic(d, d.traffic[0].id); assert.equal(S.trafficSlots(d, 'C', '2025-06-04'), 0);
  console.log('traffic slots: all checks passed');
}

// 트래픽 효과 계산
{
  const T = await import('../../extension/lib/traffic.js');
  await S.replaceAll({}); const d = await S.load();
  S.upsertOption(d, { option_id: '1', product_name: 'a', campaign: 'C' }); S.setMargin(d, '1', 1000);
  for (let day = 1; day <= 20; day++) { const date = `2025-06-${String(day).padStart(2, '0')}`; const q = day > 10 ? 8 : 4;   // 6/11 부터 트래픽, 판매 2배
    S.upsertSales(d, [{ date, option_id: '1', option_name: 'a', product_name: '', product_id: '', category: '', sales_type: '', revenue: q * 1000, orders: q, quantity: q, visitors: 0, views: 0, carts: 0, conversion: null }]);
    S.upsertAds(d, [{ date, campaign: 'C', target_roas: 3, budget: 0, spend: 100, ad_revenue: 1000, conversion: 0, ctr: 0, impressions: 10, clicks: 2, ad_orders: 1, action: '' }]); }
  S.addTraffic(d, { campaign: 'C', start: '2025-06-11', end: '', slots: 2 }); await S.save(d);
  const led = computeLedger(d, '2025-06-01', '2025-06-20');
  const [e] = T.campaignEffects(led, d.traffic);
  assert.equal(e.on.days, 10); assert.equal(e.off.days, 10); assert.equal(e.on.organic_qty, 7); assert.equal(e.off.organic_qty, 3); approx(e.delta.organic_qty, 4 / 3, 1e-9);
  assert.equal(e.bySlot['2'].days, 10);
  const ba = T.beforeAfter(computeLedger(d), 'C', d.traffic[0]);
  assert.equal(ba.n, 10); assert.equal(ba.beforeFrom, '2025-06-01'); assert.equal(ba.afterTo, '2025-06-20'); assert.equal(ba.before.days, 10); assert.equal(ba.after.days, 10); // 데이터가 있는 마지막 날(6/20)까지만
  const ba2 = T.beforeAfter(computeLedger(d), 'C', d.traffic[0], 14, '2025-06-20'); assert.equal(ba2.n, 10); assert.equal(ba2.beforeFrom, '2025-06-01'); assert.equal(ba2.afterTo, '2025-06-20'); assert.equal(ba.before.organic_qty, 3); assert.equal(ba.after.organic_qty, 7); assert.equal(ba.before.revenue, 4000); assert.equal(ba.after.revenue, 8000);
  assert.equal(T.campaignEffects(led, []).length, 0);
  console.log('traffic effect: all checks passed');
}

// 데이터 점검 (저장은 됐는데 화면에 안 보이는 이유)
{
  const C = await import('../../extension/lib/check.js');
  await S.replaceAll({}); const d = await S.load();
  S.upsertOption(d, { option_id: '1', product_name: 'a', campaign: 'C' }); S.setMargin(d, '1', 1000);
  const sale = (date, id, q) => S.upsertSales(d, [{ date, option_id: id, option_name: 'a', product_name: '', product_id: '', category: '', sales_type: '', revenue: q * 3000, orders: q, quantity: q, visitors: 0, views: 0, carts: 0, conversion: null }]);
  const ad = (date, spend) => S.upsertAds(d, [{ date, campaign: 'C', target_roas: 3, budget: 1000, spend, ad_revenue: spend * 3, conversion: 0, ctr: 0, impressions: 10, clicks: 2, ad_orders: 1, action: '' }]);
  sale('2025-06-10', '1', 3); ad('2025-06-10', 1000);
  const r1 = C.dataCheck(d, '2025-06-01', '2025-06-30', '2025-06-10', 14);
  const day = r1.rows.find((x) => x.date === '2025-06-10');
  assert.equal(day.salesRows, 1); assert.equal(day.adsRows, 1); assert.equal(day.qty, 3); assert.equal(day.inRange, true); assert.equal(day.excelOnly, false);
  approx(day.spend_vat, 1100, 1e-6); assert.equal(day.noMargin, 0); assert.equal(day.noCampaign, 0);
  assert.equal(r1.issues.length, 0);
  assert.equal(r1.rows.length, 14); assert.equal(r1.rows[0].date, '2025-05-28');

  // 기간 밖에 저장된 데이터
  const r2 = C.dataCheck(d, '2025-06-01', '2025-06-09', '2025-06-10', 14);
  assert.equal(r2.issues.filter((i) => i.type === 'outOfRange')[0].date, '2025-06-10');
  assert.equal(C.lastDataDate(d), '2025-06-10');
  assert.equal(C.endRef(d, '2025-06-05'), '2025-06-10');   // 데이터가 어제보다 뒤면 그 날까지
  assert.equal(C.endRef(d, '2025-06-20'), '2025-06-20');

  // 마진·캠페인 없는 옵션
  sale('2025-06-10', '9', 2);
  const r3 = C.dataCheck(d, '2025-06-01', '2025-06-30', '2025-06-10', 14);
  assert.equal(r3.rows.find((x) => x.date === '2025-06-10').noMargin, 2);
  assert.equal(r3.rows.find((x) => x.date === '2025-06-10').noCampaign, 2);
  assert.equal(r3.issues.filter((i) => i.type === 'noMargin')[0].qty, 2);

  // 광고비 0 으로 저장된 날
  ad('2025-06-10', 0);
  assert.equal(C.dataCheck(d, '2025-06-01', '2025-06-30', '2025-06-10', 14).issues.filter((i) => i.type === 'zeroSpend')[0].date, '2025-06-10');
  ad('2025-06-10', 1000);

  // 엑셀 확정 구간이면 새 데이터가 무시된다
  d.legacy = { '2025-06-12': { C: { spend_vat: 100, actual_qty: 1, margin_total: 100 } } }; await S.save(d);
  const r4 = C.dataCheck(d, '2025-06-01', '2025-06-30', '2025-06-12', 14);
  assert.equal(r4.cutoff, '2025-06-12');
  const ex = r4.issues.filter((i) => i.type === 'excelOnly')[0];
  assert.equal(ex.cutoff, '2025-06-12'); assert.equal(ex.days, 1); assert.equal(ex.from, '2025-06-10');
  assert.equal(r4.rows.find((x) => x.date === '2025-06-10').excelOnly, true);
  console.log('data check: all checks passed');
}

// 광고 저장: 성과 숫자가 모두 0 인 새 값이 이미 있는 숫자를 덮어쓰지 않는다 (덜 채워진 화면을 읽은 경우)
{
  await S.replaceAll({}); const d = await S.load();
  const row = (spend, imp, target = 3, budget = 50000) => ({ date: '2025-06-08', campaign: 'C', target_roas: target, budget, spend, ad_revenue: spend * 3, conversion: 0, ctr: 0, impressions: imp, clicks: imp / 10, ad_orders: spend ? 2 : 0, action: '' });
  S.upsertAds(d, [row(16490, 32058)]);
  S.upsertAds(d, [row(0, 0, 4.95, 60000)]);                 // 성과 0, 설정값만 바뀐 읽기
  const c = d.ads['2025-06-08'].C;
  assert.equal(c.spend, 16490); assert.equal(c.impressions, 32058);   // 숫자는 유지
  assert.equal(c.target_roas, 4.95); assert.equal(c.budget, 60000);   // 설정값은 새 값
  S.upsertAds(d, [row(17778, 27973)]);                      // 진짜 새 숫자는 덮어쓴다
  assert.equal(d.ads['2025-06-08'].C.spend, 17778);
  S.upsertAds(d, [{ ...row(0, 0), campaign: 'N' }]);        // 처음부터 0 인 캠페인은 그대로 저장
  assert.equal(d.ads['2025-06-08'].N.spend, 0);
  console.log('ads no-downgrade: all checks passed');
}

// 광고 보고서 (키워드·옵션별) 해석과 집계
{
  const AR = await import('../../extension/lib/adreport.js');
  const { importAnyFile } = await import('../../extension/lib/importer.js');
  const H = ['날짜', '캠페인명', '광고그룹', '광고집행 옵션ID', '광고집행 상품명', '광고 노출 지면', '키워드', '노출수', '클릭수', '광고비', '클릭률', '총 주문수(1일)', '총 판매수량(1일)', '총 전환매출액(1일)', '총 광고수익률(1일)', '총 주문수(14일)', '총 판매수량(14일)', '총 전환매출액(14일)', '총 광고수익률(14일)'];
  assert.equal(AR.isAdReport(H), true);
  assert.equal(AR.isAdReport(['옵션 ID', '옵션명', '매출(원)', '판매량']), false);   // 판매 리포트
  assert.equal(AR.isAdReport(['캠페인 이름', '집행 광고비', '노출수', '클릭수']), false); // 캠페인 목록 (키워드/옵션 열 없음)
  const rec = (date, kw, opt, imp, clk, spend, o1, r1, o14, r14) => Object.fromEntries(H.map((h, i) => [h, [date, '22. 마우스패드', '그룹', opt, 'DUGN 마우스패드 ' + opt, '검색', kw, imp, clk, spend, '', o1, o1, r1, '', o14, o14, r14, ''][i]]));
  const records = [
    rec('2026-09-01', '마우스패드', '94602333981', '1,000', '20', '10,000', 1, 20000, 2, 40000),
    rec('2026-09-01', '손목마우스패드', '94602333981', '500', '10', '8,000', 0, 0, 1, 15000),
    rec('2026-09-01', '구름마우스패드', '95600446021', '300', '6', '6,000', 0, 0, 0, 0),
    rec('2026-09-02', '마우스패드', '94602333981', '900', '18', '9,000', 1, 20000, 1, 20000),
    { ...rec('2026-09-02', '', '', 0, 0, 0, 0, 0, 0, 0), '캠페인명': '합계' },
  ];
  const rows = AR.normalizeAdReport(records);
  assert.equal(rows.length, 4); assert.equal(rows[0].date, '2026-09-01'); assert.equal(rows[0].keyword, '마우스패드'); assert.equal(rows[0].option_id, '94602333981');
  assert.equal(rows[0].impressions, 1000); assert.equal(rows[0].spend, 10000); assert.equal(rows[0].orders14, 2); assert.equal(rows[0].revenue14, 40000); approx(rows[0].roas14, 4, 1e-9); approx(rows[0].ctr, 0.02, 1e-9);
  await S.replaceAll({}); const d = await S.load();
  assert.equal(S.upsertAdRows(d, rows), 4); await S.save(d);
  const sel = AR.selectRows(d, { from: '2026-09-01', to: '2026-09-02', campaign: '22. 마우스패드' }); assert.equal(sel.length, 4);
  const kws = AR.byKeyword(sel).sort((a, b) => b.spend - a.spend);
  assert.equal(kws[0].key, '마우스패드'); assert.equal(kws[0].spend, 19000); assert.equal(kws[0].orders, 3); assert.equal(kws[0].impressions, 1900); approx(kws[0].roas, 60000 / 19000, 1e-9); approx(kws[0].cpc, 19000 / 38, 1e-9);
  const opts = AR.byOption(sel); assert.equal(opts.length, 2); assert.equal(opts.find((o) => o.key === '94602333981').orders, 4);
  const days = AR.byDate(sel); assert.deepEqual(days.map((x) => x.key), ['2026-09-01', '2026-09-02']); assert.equal(days[0].spend, 24000);
  const t = AR.total(sel); assert.equal(t.spend, 33000); assert.equal(t.revenue, 75000);
  const cand = AR.excludeCandidates(sel, { minSpend: 5000, maxRoas: 1 }); assert.deepEqual(cand.map((k) => k.key), ['구름마우스패드']);
  // 키워드 '-' = 검색어 없이 노출된 광고 → NO_KEYWORD 로 묶이고 제외 후보에서 빠진다
  const dash = AR.normalizeAdReport([rec('2026-09-01', '-', '94602333981', '5000', '50', '30000', 0, 0, 0, 0)]);
  assert.equal(dash[0].keyword, ''); assert.equal(AR.byKeyword(dash)[0].key, AR.NO_KEYWORD);
  assert.equal(AR.excludeCandidates(dash, { minSpend: 1000, maxRoas: 1 }).length, 0);
  // 같은 날짜·캠페인은 새 파일로 통째로 교체, 다른 캠페인 행은 유지
  S.upsertAdRows(d, [{ ...rows[0], campaign: '30. 보냉가방', keyword: '보냉가방' }]);
  S.upsertAdRows(d, [{ ...rows[0], spend: 1 }]);   // 22. 마우스패드 9/1 을 1행으로 교체
  assert.equal(d.adrows['2026-09-01'].filter((r) => r.campaign === '22. 마우스패드').length, 1);
  assert.equal(d.adrows['2026-09-01'].filter((r) => r.campaign === '30. 보냉가방').length, 1);
  // 제외 키워드 담기
  assert.equal(S.addExclude(d, '22. 마우스패드', '구름마우스패드'), true); assert.equal(S.addExclude(d, '22. 마우스패드', '구름마우스패드'), false);
  S.markExcludesSynced(d, '22. 마우스패드', ['구름마우스패드']); assert.equal(d.excludes['22. 마우스패드'][0].synced, true);
  S.removeExclude(d, '22. 마우스패드', '구름마우스패드'); assert.equal(d.excludes['22. 마우스패드'].length, 0);
  // importAnyFile 이 광고 보고서를 알아본다 (CSV)
  const csv = H.join(',') + '\n' + ['2026-09-03', '22. 마우스패드', '그룹', '94602333981', '마우스패드 올리브', '검색', '마우스패드', 100, 5, 3000, '5%', 0, 0, 0, '0%', 1, 1, 20000, '667%'].join(',');
  await S.replaceAll({});
  const r = await importAnyFile(new TextEncoder().encode(csv).buffer, 'report.csv', null);
  assert.equal(r.kind, 'adreport'); assert.equal(r.saved, 1); assert.equal(r.date, '2026-09-03');
  const d2 = await S.load(); assert.equal(d2.adrows['2026-09-03'][0].keyword, '마우스패드'); approx(d2.adrows['2026-09-03'][0].roas14, 6.67, 0.01);
  console.log('ad report: all checks passed');
}

// 노출 영역(검색/비검색) 집계, CPM·전환당비용·객단가, 마진
{
  const AR = await import('../../extension/lib/adreport.js');
  const mk = (date, area, kw, opt, imp, clk, spend, o, rev) => ({ date, campaign: 'C', group: '', option_id: opt, product_name: '', placement: area, keyword: kw, impressions: imp, clicks: clk, spend, ctr: 0, orders1: o, qty1: o, revenue1: rev, roas1: 0, orders14: o, qty14: o, revenue14: rev, roas14: 0 });
  const rows = [mk('2026-09-12', '검색 영역', '크로스백', '1', 4, 1, 206, 0, 0), mk('2026-09-12', '비검색 영역', '', '1', 30000, 100, 11000, 0, 0), mk('2026-09-13', '비검색 영역', '', '1', 46227, 188, 40002, 2, 53800), mk('2026-09-13', '', '', '2', 10, 1, 100, 0, 0)];
  assert.equal(AR.areaOf(rows[0]), '검색'); assert.equal(AR.areaOf(rows[1]), '비검색'); assert.equal(AR.areaOf(rows[3]), '비검색');   // 지면 없고 키워드 없음 → 비검색
  assert.equal(AR.areaOf({ placement: '', keyword: '가방' }), '검색');
  const areas = AR.byArea(rows); assert.deepEqual(areas.map((a) => a.key), ['검색', '비검색']);
  const ns = areas[1]; assert.equal(ns.impressions, 76237); assert.equal(ns.spend, 51102); assert.equal(ns.orders, 2); assert.equal(ns.revenue, 53800);
  approx(ns.cpm, 51102 / 76237 * 1000, 1e-6); approx(ns.cpa, 25551, 1e-6); approx(ns.aov, 26900, 1e-6); approx(ns.roas, 53800 / 51102, 1e-9);
  const t = AR.total(rows); assert.equal(t.spend, 51308); approx(t.cpa, 25654, 1e-6);
  const days = AR.byDateArea(rows, AR.dateList('2026-09-11', '2026-09-13'));
  assert.equal(days.length, 3); assert.equal(days[0].합계.spend, 0); assert.equal(days[1].검색.spend, 206); assert.equal(days[2].비검색.revenue, 53800); approx(days[2].합계.roas, 53800 / 40102, 1e-9);
  const marginFn = (id) => (id === '1' ? 10000 : 0);
  assert.equal(AR.marginOf(rows, marginFn), 2 * 10000 - 51308);            // 판매 2개 × 1만 − 광고비
  assert.equal(AR.marginOf(rows.filter((r) => AR.areaOf(r) === '검색'), marginFn), -206);
  assert.deepEqual(AR.dateList('2026-08-30', '2026-09-01'), ['2026-08-30', '2026-08-31', '2026-09-01']);
  console.log('area stats: all checks passed');
}

// ---- 캠페인 이름 정리: 배지('AI 스마트광고', '오늘의 Pick')와 마우스 올리면 나오는 '수정 삭제' 버튼 글자 제거 ----
{
  const { cleanCampaignName } = await import('../../extension/lib/parse.js');
  assert.equal(cleanCampaignName('AI 스마트광고 0. 소량 재고 및 광고 안 도는 것들'), '0. 소량 재고 및 광고 안 도는 것들');
  assert.equal(cleanCampaignName('AI스마트광고0. 소량 재고'), '0. 소량 재고');
  assert.equal(cleanCampaignName('오늘의 Pick31. 피크닉매트_260402 수정 삭제'), '31. 피크닉매트_260402');
  assert.equal(cleanCampaignName('31. 피크닉매트_260402 수정 삭제'), '31. 피크닉매트_260402');
  assert.equal(cleanCampaignName('52. 똑딱이 담요_300%_260915'), '52. 똑딱이 담요_300%_260915');
  assert.equal(cleanCampaignName('37. 끈나시 캡브라'), '37. 끈나시 캡브라');   // 이름 끝 글자가 버튼 단어로 끝나지 않으면 그대로
  const d = { ...S.EMPTY ? S.EMPTY() : {}, options: [{ option_id: '1', campaign: '31. 피크닉매트_260402 수정 삭제' }], margins: [], sales: {}, legacy: {}, imports: [], expenses: [], traffic: [], excludes: { '오늘의 Pick31. 피크닉매트_260402': [{ keyword: 'a' }] }, adrows: {},
    ads: { '2026-09-16': { '31. 피크닉매트_260402 수정 삭제': { campaign: '31. 피크닉매트_260402 수정 삭제', spend: 100, ad_revenue: 500 }, '31. 피크닉매트_260402': { campaign: '31. 피크닉매트_260402', spend: 0, ad_revenue: 0 }, '37. 끈나시 캡브라': { campaign: '37. 끈나시 캡브라', spend: 5 } } },
    campaignOptions: { 'AI 스마트광고 0. 소량': { at: '2026-09-01', options: [] }, '0. 소량': { at: '2026-09-10', options: [{ option_id: '9', name: 'x' }] } } };
  assert.equal(S.cleanCampaignNames(d), true);
  assert.deepEqual(Object.keys(d.ads['2026-09-16']).sort(), ['31. 피크닉매트_260402', '37. 끈나시 캡브라']);
  assert.equal(d.ads['2026-09-16']['31. 피크닉매트_260402'].spend, 100);      // 숫자 있는 쪽이 남는다
  assert.equal(d.ads['2026-09-16']['31. 피크닉매트_260402'].campaign, '31. 피크닉매트_260402');
  assert.equal(d.options[0].campaign, '31. 피크닉매트_260402');
  assert.deepEqual(Object.keys(d.campaignOptions), ['0. 소량']); assert.equal(d.campaignOptions['0. 소량'].at, '2026-09-10');
  assert.deepEqual(Object.keys(d.excludes), ['31. 피크닉매트_260402']);
  assert.equal(S.cleanCampaignNames(d), false);
  console.log('campaign name clean: all checks passed');
}

// ---- 캠페인 상태(운영·중단·삭제), 옵션을 최근 캠페인으로 옮기기, 장부의 '(광고 없는 판매)' 줄 ----
{
  const { ORGANIC, UNMAPPED } = await import('../../extension/lib/ledger.js');
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: spend * 3, impressions: 100, clicks: 10, ad_orders: 1, target_roas: 3, budget: 10000, conversion: 0.1, ctr: 0.1 });
  const d = { ...S.EMPTY ? S.EMPTY() : {}, margins: [{ option_id: 'A', effective_from: '', margin: 1000 }, { option_id: 'B', effective_from: '', margin: 500 }, { option_id: 'D', effective_from: '', margin: 700 }], legacy: {}, imports: [], expenses: [], traffic: [], excludes: {}, relinks: [],
    options: [{ option_id: 'A', product_name: 'a', campaign: '3. 담요', sort_order: 1 }, { option_id: 'B', product_name: 'b', campaign: '5. 커튼', sort_order: 2 }, { option_id: 'C', product_name: 'c', campaign: '', sort_order: 3 }, { option_id: 'D', product_name: 'd', campaign: '3. 담요', sort_order: 4 }],
    ads: {
      '2026-09-01': { '3. 담요': ad('3. 담요', 1000), '5. 커튼': ad('5. 커튼', 800) },
      '2026-09-10': { '3. 담요': ad('3. 담요', 1000), '5. 커튼': ad('5. 커튼', 0), '52. 담요': ad('52. 담요', 0) },
      '2026-09-11': { '5. 커튼': ad('5. 커튼', 0), '52. 담요': ad('52. 담요', 2000) },
    },
    sales: {
      '2026-09-09': { A: { option_id: 'A', quantity: 2, revenue: 20000 } },                       // 광고 목록 없는 날 → 연결대로
      '2026-09-10': { A: { option_id: 'A', quantity: 3, revenue: 30000 }, B: { option_id: 'B', quantity: 1, revenue: 5000 } },
      '2026-09-11': { A: { option_id: 'A', quantity: 4, revenue: 40000 }, B: { option_id: 'B', quantity: 2, revenue: 9000 }, C: { option_id: 'C', quantity: 1, revenue: 1000 }, D: { option_id: 'D', quantity: 2, revenue: 8000 } },
    },
    adrows: { '2026-09-11': [{ date: '2026-09-11', campaign: '52. 담요', option_id: 'A', spend: 2000, impressions: 50, clicks: 5, orders14: 1, revenue14: 6000, keyword: 'x' }] },
    campaignOptions: {} };
  const st = S.campaignStatus(d);
  assert.deepEqual(st, { '3. 담요': 'deleted', '5. 커튼': 'paused', '52. 담요': 'running' });
  assert.equal(S.isRunning({}, '무엇이든'), true);
  // 장부: 9/10 A 는 3번(그날 광고비 있음), 9/11 A 는 보고서대로 52번, B 는 5번이 광고비 0 이어도 목록에 남아 있음(광고 끔) → 5번 그대로,
  // D 는 9/11 에 3번이 목록에 없지만(꺼 둔 캠페인은 목록에 안 잡힐 수 있음) 3번 그대로, C 는 '(캠페인 없음)'
  const led0 = computeLedger(d, '2026-09-09', '2026-09-11'); const row = (n) => led0.campaigns.find((c) => c.campaign === n);
  assert.equal(row('3. 담요').days['2026-09-09'].actual_qty, 2);
  assert.equal(row('3. 담요').days['2026-09-10'].actual_qty, 3);
  assert.equal(row('52. 담요').days['2026-09-11'].actual_qty, 4);
  assert.equal(row('5. 커튼').days['2026-09-10'].actual_qty, 1); assert.equal(row('5. 커튼').days['2026-09-11'].actual_qty, 2);
  assert.equal(row('5. 커튼').days['2026-09-11'].margin_total, 1000);   // 광고를 꺼도 그 캠페인 줄의 마진 = 2 × 500
  assert.equal(row('3. 담요').days['2026-09-11'].actual_qty, 2); assert.equal(row('3. 담요').days['2026-09-11'].margin_total, 1400);   // 3번이 목록에서 사라져도(꺼 두면 안 잡힘) 판매는 그 캠페인 줄
  assert.ok(!row(ORGANIC));
  assert.equal(row(UNMAPPED).days['2026-09-11'].actual_qty, 1);
  assert.equal(led0.campaigns.map((c) => c.campaign).slice(-1)[0], UNMAPPED);
  // 옮기기: A 는 삭제된 3번 → 운영 중인 52번(보고서 근거). B 는 근거 없음 → 그대로
  const moved = S.relinkOptions(d);
  assert.deepEqual(moved.map((m) => [m.option_id, m.from, m.to]), [['A', '3. 담요', '52. 담요']]);
  assert.equal(d.options[0].campaign, '52. 담요'); assert.equal(d.options[1].campaign, '5. 커튼'); assert.equal(d.relinks.length, 1);
  assert.deepEqual(S.relinkOptions(d), []);
  // 옮긴 뒤에도 예전 캠페인(3번)이 광고비를 쓴 날의 판매는 3번 줄에 남는다
  const led1 = computeLedger(d, '2026-09-09', '2026-09-11'); const row1 = (n) => led1.campaigns.find((c) => c.campaign === n);
  assert.equal(row1('3. 담요').days['2026-09-10'].actual_qty, 3); assert.equal(row1('52. 담요').days['2026-09-11'].actual_qty, 4);
  assert.deepEqual(led1.noad_options.map((n) => [n.option_id, n.qty, n.margin]), [['C', 1, 0]]);
  // 두 운영 캠페인이 같은 옵션을 광고하면 지금 연결 유지
  d.ads['2026-09-11']['3. 담요'] = ad('3. 담요', 500); d.options[0].campaign = '3. 담요';
  d.adrows['2026-09-11'].push({ date: '2026-09-11', campaign: '3. 담요', option_id: 'A', spend: 500, keyword: 'y' }); S.bumpAdrows(d.adrows);
  assert.deepEqual(S.relinkOptions(d), []); assert.equal(d.options[0].campaign, '3. 담요');
  // 광고 목록을 한 번도 안 읽었으면 아무것도 안 옮김
  assert.deepEqual(S.relinkOptions({ ...d, ads: {} }), []);
  console.log('campaign status/relink/organic: all checks passed');
}

// ---- 규칙으로 못 떼는 이름도, 배지·버튼 글자만 더 붙은 것이면 번호로 시작하는 캠페인 이름으로 합친다 (다른 글자가 남으면 다른 캠페인) ----
{
  const row = (c, spend) => ({ campaign: c, spend });
  const d = { options: [], margins: [], sales: {}, legacy: {}, imports: [], expenses: [], traffic: [], excludes: {}, adrows: {}, campaignOptions: {},
    ads: { '2026-09-16': { '오늘의 Pick31. 피크닉매트_260402': { campaign: '오늘의 Pick31. 피크닉매트_260402', spend: 92460, impressions: 74242 }, '31. 피크닉매트_260402': row('31. 피크닉매트_260402', 0), '31. 피크닉매트_260402 수정 삭제': row('31. 피크닉매트_260402 수정 삭제', 0), '베스트31. 피크닉매트_260402': row('베스트31. 피크닉매트_260402', 0), '5. 자석 커튼끈_239%': row('5. 자석 커튼끈_239%', 10),
      '1. 타이머_236%': row('1. 타이머_236%', 5), '1. 타이머_236%_구': row('1. 타이머_236%_구', 7), '15. 자석 커튼끈_239%': row('15. 자석 커튼끈_239%', 3) } } };
  assert.equal(S.cleanCampaignNames(d), true);
  assert.deepEqual(Object.keys(d.ads['2026-09-16']).sort(), ['1. 타이머_236%', '1. 타이머_236%_구', '15. 자석 커튼끈_239%', '31. 피크닉매트_260402', '5. 자석 커튼끈_239%']);
  assert.equal(d.ads['2026-09-16']['31. 피크닉매트_260402'].spend, 92460);
  assert.equal(d.ads['2026-09-16']['1. 타이머_236%_구'].spend, 7);        // '_구' 가 남으므로 다른 캠페인
  assert.equal(d.nameMerges.length, 3);
  assert.equal(S.cleanCampaignNames(d), false);
  console.log('campaign name merge by containment: all checks passed');
}

// ---- 기록하지 않을 판매(재판매·리퍼): 옵션ID 무시 + 단어 무시 → 장부·목록에서 빠짐 ----
{
  const d = { options: [{ option_id: 'A', product_name: 'a', campaign: '', sort_order: 1 }], margins: [], legacy: {}, imports: [], expenses: [], traffic: [], excludes: {}, adrows: {}, campaignOptions: {}, ads: {}, ignore: { ids: ['X1'], words: ['재판매'] },
    sales: { '2026-09-16': { A: { option_id: 'A', option_name: 'a', quantity: 2, revenue: 2000 }, X1: { option_id: 'X1', option_name: 'x', quantity: 5, revenue: 500 }, X2: { option_id: 'X2', option_name: '담요 (재판매)', product_name: '담요', quantity: 3, revenue: 300 }, Y: { option_id: 'Y', option_name: 'y', product_name: 'yy', quantity: 1, revenue: 100 } } } };
  const led = computeLedger(d, '2026-09-16', '2026-09-16');
  assert.equal(led.ignored_qty, 8); assert.equal(led.grand.actual_qty, 3);                       // A 2개 + Y 1개만
  assert.deepEqual(S.unlistedSoldOptions(d, '2026-09-01').map((x) => x.option_id), ['Y']);
  assert.deepEqual(S.ignoredSoldOptions(d, '2026-09-01').map((x) => [x.option_id, x.byId]), [['X1', true], ['X2', false]]);
  S.ignoreOption(d, 'X1', false); assert.deepEqual(d.ignore.ids, []); S.ignoreOption(d, 'Y'); assert.deepEqual(d.ignore.ids, ['Y']);
  S.setIgnoreWords(d, [' 리퍼 ', '', '재판매', '리퍼']); assert.deepEqual(d.ignore.words, ['리퍼', '재판매']);
  console.log('ignore rules: all checks passed');
}

// ---- 광고 보고서·광고센터에 나온 옵션 자동 등록 (운영 중 캠페인만) ----
{
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: 0, impressions: 1, clicks: 0, ad_orders: 0 });
  const d = { options: [{ option_id: 'A', product_name: 'a', campaign: '52. 담요', sort_order: 1 }], margins: [], sales: {}, legacy: {}, imports: [], expenses: [], traffic: [], excludes: {},
    ads: { '2026-09-19': { '52. 담요': ad('52. 담요', 100), '3. 옛것': ad('3. 옛것', 0) }, '2026-09-10': { '3. 옛것': ad('3. 옛것', 50) } },
    adrows: { '2026-09-19': [{ date: '2026-09-19', campaign: '52. 담요', option_id: 'B', product_name: '담요 B', spend: 10 }, { date: '2026-09-19', campaign: '52. 담요', option_id: 'A', spend: 5 }, { date: '2026-09-19', campaign: '3. 옛것', option_id: 'Z', product_name: 'z', spend: 0 }] },
    campaignOptions: { '52. 담요': { at: '2026-09-19', options: [{ option_id: 'C', name: '담요 C' }, { option_id: 'B', name: '담요 B2' }] } } };
  const added = S.autoAddOptions(d);
  assert.deepEqual(added.map((x) => [x.option_id, x.campaign, x.name]).sort(), [['B', '52. 담요', '담요 B2'], ['C', '52. 담요', '담요 C']]);   // 광고센터 목록에서만 넣음 (광고 보고서에만 찍힌 옵션은 안 넣음), Z 는 중단된 3번 → 안 넣음
  assert.equal(d.options.length, 3); assert.equal(d.options.find((o) => o.option_id === 'C').source, 'adreport');
  assert.deepEqual(S.autoAddOptions(d), []);
  // 직접 지운 옵션은 광고센터 캠페인 목록에 남아 있어도 다시 넣지 않는다. 직접 다시 추가하면 풀린다
  S.deleteOption(d, 'C'); assert.ok(!d.options.some((o) => o.option_id === 'C'));
  assert.deepEqual(S.autoAddOptions(d), []); assert.ok(!d.options.some((o) => o.option_id === 'C')); assert.ok(S.isDeletedOption(d, 'C'));
  d.pendingCampaignOptions = { '52. 담요': { at: '2026-09-20', options: [{ option_id: 'C', name: '담요 C' }, { option_id: 'A', name: 'a' }, { option_id: 'B', name: '담요 B2' }] } };
  assert.equal(S.pendingImpact(d, '52. 담요').adds, 0);
  assert.deepEqual(S.applyPendingCampaignOptions(d, '52. 담요').added, []); assert.ok(!d.options.some((o) => o.option_id === 'C'));
  S.upsertOption(d, { option_id: 'C', product_name: '담요 C', campaign: '52. 담요', source: 'manual' }); assert.ok(!S.isDeletedOption(d, 'C')); assert.ok(d.options.some((o) => o.option_id === 'C'));
  console.log('auto add options: all checks passed');
}

// ---- 제로 ROAS 계산 + 최근 N일 효율 점검 ----
{
  const ad = (campaign, spend, rev, target) => ({ campaign, spend, ad_revenue: rev, impressions: 100, clicks: 10, ad_orders: 1, target_roas: target });
  const d = { options: [{ option_id: 'A', product_name: 'a', campaign: '1. 좋음', sort_order: 1 }, { option_id: 'B', product_name: 'b', campaign: '2. 나쁨', sort_order: 2 }, { option_id: 'C', product_name: 'c', campaign: '3. 모름', sort_order: 3 }],
    margins: [{ option_id: 'A', effective_from: '', margin: 5000 }, { option_id: 'B', effective_from: '', margin: 5000 }], legacy: {}, imports: [], expenses: [], traffic: [], excludes: {}, adrows: {}, campaignOptions: {}, zeroRoas: {},
    sales: { '2026-09-18': { A: { option_id: 'A', quantity: 2, revenue: 40000 }, B: { option_id: 'B', quantity: 2, revenue: 40000 }, C: { option_id: 'C', quantity: 1, revenue: 10000 } } },
    ads: { '2026-09-17': { '1. 좋음': ad('1. 좋음', 1000, 10000, 3), '2. 나쁨': ad('2. 나쁨', 1000, 3000, 3), '3. 모름': ad('3. 모름', 1000, 5000, 3), '4. 쉼': ad('4. 쉼', 0, 0, 3) },
           '2026-09-18': { '1. 좋음': ad('1. 좋음', 1000, 10000, 3), '2. 나쁨': ad('2. 나쁨', 1000, 3000, 3), '3. 모름': ad('3. 모름', 1000, 5000, 3), '4. 쉼': ad('4. 쉼', 0, 0, 3) },
           '2026-09-19': { '1. 좋음': ad('1. 좋음', 1000, 10000, 3), '2. 나쁨': ad('2. 나쁨', 1000, 3000, 3), '3. 모름': ad('3. 모름', 1000, 5000, 3), '4. 쉼': ad('4. 쉼', 0, 0, 3) } } };
  const z = S.computeZeroRoas(d, '1. 좋음', '2026-09-01');            // 판매가 20,000 · 마진 5,000 → 제로 = 20,000×1.1/5,000 = 4.4
  assert.equal(Math.round(z.zero * 100), 440); assert.equal(z.price, 20000);
  assert.equal(S.computeZeroRoas(d, '3. 모름', '2026-09-01').zero, null);   // 마진 없음
  const r = S.roasCheck(d, 3); assert.deepEqual(r.dates, ['2026-09-17', '2026-09-18', '2026-09-19']);
  const by = Object.fromEntries(r.rows.map((x) => [x.campaign, x]));
  // 기본 제로 ROAS 250% 사용 (직접 입력 없음). 계산값 440% 는 참고로만
  assert.equal(by['1. 좋음'].status, 'blue'); assert.equal(Math.round(by['1. 좋음'].roas * 100), 1000); assert.equal(by['1. 좋음'].zero, 2.5); assert.equal(by['1. 좋음'].zeroSource, 'default');
  assert.ok(by['1. 좋음'].note.includes('계산한 제로는 440%'));
  assert.equal(by['2. 나쁨'].status, 'green');                                   // 300% : 250~375 사이
  assert.equal(by['3. 모름'].status, 'blue'); assert.equal(by['4. 쉼'].status, 'idle');   // 500 ≥ 375
  assert.equal(Math.round(by['1. 좋음'].profit), Math.round(30000 / 2.5 - 3000 * 1.1));
  S.setZeroRoasDefault(d, 4.4); assert.equal(S.roasCheck(d, 3).rows.find((x) => x.campaign === '2. 나쁨').status, 'red');   // 기본값 440 → 300 은 조정 필요
  S.setZeroRoasDefault(d, null); assert.equal(S.zeroRoasDefault(d), 2.5);
  S.setZeroRoas(d, '3. 모름', 2.0); const r2 = S.roasCheck(d, 3); const m = r2.rows.find((x) => x.campaign === '3. 모름');
  assert.equal(m.status, 'blue'); assert.equal(m.zeroSource, 'manual');          // 5.0 ≥ 2.0×1.5
  S.setZeroRoas(d, '3. 모름', null); assert.deepEqual(d.zeroRoas, {});
  console.log('zero roas / roas check: all checks passed');
}

// ---- 시즌/비시즌 모드 + 직전 기간 비교(목표 ROAS 변경 효과) ----
{
  assert.deepEqual([S.roasBand(null, '2026-09-20').min, S.roasBand({ mode: 'off' }, '2026-09-20').min, S.roasBand({ mode: 'season', end: '2026-12-01' }, '2026-09-20').min, S.roasBand({ mode: 'season', end: '2026-10-10' }, '2026-09-20').min, S.roasBand({ mode: 'season', end: '2026-09-25' }, '2026-09-20').min], [1, 1.2, 0.85, 1, 1.2]);
  const ad = (campaign, spend, rev, imp, target) => ({ campaign, spend, ad_revenue: rev, impressions: imp, clicks: 10, ad_orders: 1, target_roas: target, budget: 1000 });
  const ads = {};
  for (const [i, dt] of ['2026-09-14', '2026-09-15', '2026-09-16'].entries()) ads[dt] = { X: ad('X', 1000, 4000, 1000, 3.0) };      // 직전: ROAS 400%, 노출 1000/일
  for (const [i, dt] of ['2026-09-17', '2026-09-18', '2026-09-19'].entries()) ads[dt] = { X: ad('X', 700, 3500, 600, 4.0) };       // 최근: 목표 3→4 로 올림, ROAS 500%, 노출 −40%
  const d = { options: [{ option_id: 'A', product_name: 'a', campaign: 'X', sort_order: 1 }], margins: [{ option_id: 'A', effective_from: '', margin: 5000 }], legacy: {}, imports: [], expenses: [], traffic: [], excludes: {}, adrows: {}, campaignOptions: {}, zeroRoas: {}, campMode: {}, ads,
    sales: { '2026-09-18': { A: { option_id: 'A', quantity: 2, revenue: 40000 } } } };
  const r = S.roasCheck(d, 3); const x = r.rows[0];
  assert.deepEqual(r.prevDates, ['2026-09-14', '2026-09-15', '2026-09-16']);
  assert.equal(Math.round(x.trend.impressions * 100), -40); assert.equal(x.targetChanged, true); assert.equal(Math.round(x.trend.roasPrev * 100), 400);
  S.setZeroRoasDefault(d, 4.4);   // 이 검사는 제로 440% 기준
  const x2 = S.roasCheck(d, 3).rows[0];
  // 제로 4.4: 최근 이익 = 10500/4.4 − 2100×1.1 = 2386−2310 = 76 / 직전 = 12000/4.4 − 3300 = −573 → 이익 +649 → '잘 됐습니다'
  assert.ok(x2.trend.profit > 0); assert.ok(x2.note.includes('300% → 400%')); assert.ok(x2.note.includes('잘 됐습니다'), x2.note);
  assert.equal(x2.status, 'green');                                             // 500% : 제로 440% 의 1.0~1.5 사이
  S.setCampMode(d, 'X', 'season', '2026-12-31'); assert.equal(S.roasCheck(d, 3).rows[0].status, 'green');   // 시즌 초반: 허용 374~528 → 500 적정
  S.setCampMode(d, 'X', 'season', '2026-10-01'); assert.equal(S.roasCheck(d, 3).rows[0].status, 'red');     // 시즌 막바지(D-12): 하한 528 → 500 조정 필요
  S.setCampMode(d, 'X', 'off'); assert.equal(S.roasCheck(d, 3).rows[0].status, 'red');                       // 비시즌: 하한 528
  S.setCampMode(d, 'X', 'normal'); assert.deepEqual(d.campMode, {});
  console.log('season/trend: all checks passed');
}

// ---- 엑셀 확정 구간: 판매 리포트가 있는 날은 캠페인 줄에 광고 매출을 총 매출로 다시 더하지 않는다 (이중 집계 방지) ----
{
  const L = { spend: 1000, spend_vat: 1100, ad_revenue: 50000, actual_qty: 3, margin_total: 9000 };
  const base = { options: [{ option_id: 'A', product_name: 'a', campaign: '1. 캠', sort_order: 1 }], margins: [], ads: {}, imports: [], expenses: [], traffic: [], excludes: {}, adrows: {}, campaignOptions: {},
    legacy: { '2026-05-10': { '1. 캠': L } } };
  // 옵션이 연결되지 않은 판매(Z) 만 있는 날: 총 매출은 판매 리포트 60,000 하나여야 함 (예전엔 60,000 + 50,000 = 110,000)
  const d1 = { ...base, sales: { '2026-05-10': { Z: { option_id: 'Z', quantity: 2, revenue: 60000 } } } };
  assert.equal(computeLedger(d1, '2026-05-10', '2026-05-10').grand.revenue, 60000);
  // 판매 리포트가 아예 없는 날: 총 매출 = 광고 매출 (예전과 같음)
  const d2 = { ...base, sales: {} };
  assert.equal(computeLedger(d2, '2026-05-10', '2026-05-10').grand.revenue, 50000);
  // 연결된 옵션(A)의 판매가 있는 날: 그 매출만
  const d3 = { ...base, sales: { '2026-05-10': { A: { option_id: 'A', quantity: 1, revenue: 30000 } } } };
  assert.equal(computeLedger(d3, '2026-05-10', '2026-05-10').grand.revenue, 30000);
  console.log('legacy revenue no double count: all checks passed');
}

// ---- 제로 ROAS 이력: 시작일부터만 새 값 적용, 예전 형식(숫자) 이행 ----
{
  const d = { zeroRoas: {}, zeroRoasDefault: 2.5 };
  S.setZeroRoas(d, 'X', 2.5); S.setZeroRoas(d, 'X', 3.0, '2026-09-15');
  assert.equal(S.zeroRoasAt(d, 'X', '2026-09-14'), 2.5); assert.equal(S.zeroRoasAt(d, 'X', '2026-09-15'), 3.0); assert.equal(S.zeroRoasAt(d, 'Y', '2026-09-15'), null);
  S.setZeroRoas(d, 'X', 2.8, '2026-09-15'); assert.deepEqual(S.zeroRoasHistory(d, 'X'), [{ from: '', value: 2.5 }, { from: '2026-09-15', value: 2.8 }]);
  S.deleteZeroRoas(d, 'X', ''); assert.equal(S.zeroRoasAt(d, 'X', '2026-09-01'), null); assert.equal(S.zeroRoasAt(d, 'X', '2026-09-20'), 2.8);
  S.deleteZeroRoas(d, 'X', '2026-09-15'); assert.deepEqual(d.zeroRoas, {});
  const old = { zeroRoas: { Z: 3.2 } }; assert.deepEqual(S.zeroRoasHistory(old, 'Z'), [{ from: '', value: 3.2 }]); assert.equal(S.zeroRoasAt(old, 'Z', '2020-01-01'), 3.2);
  // 점검: 날짜별 제로가 다르면 광고 이익도 그날 값으로
  const ad = (campaign, spend, rev) => ({ campaign, spend, ad_revenue: rev, impressions: 1, clicks: 1, ad_orders: 1, target_roas: 3 });
  const dd = { options: [], margins: [], sales: {}, legacy: {}, imports: [], expenses: [], traffic: [], excludes: {}, adrows: {}, campaignOptions: {}, zeroRoas: { X: [{ from: '', value: 2.0 }, { from: '2026-09-19', value: 4.0 }] },
    ads: { '2026-09-18': { X: ad('X', 1000, 4000) }, '2026-09-19': { X: ad('X', 1000, 4000) } } };
  const r = S.roasCheck(dd, 2).rows[0];
  assert.equal(r.zero, 4.0); assert.equal(r.zeroFrom, '2026-09-19');
  // 오늘부터 적용한 값도 바로 '입력됨'으로 보이고 상태 판단에 쓰인다 (날짜별 이익은 그날 값)
  const t = new Date(); const todayIso = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  const d3 = { ...dd, zeroRoas: { X: [{ from: todayIso, value: 2.66 }] } }; const r3 = S.roasCheck(d3, 2).rows[0];
  assert.equal(r3.zeroSource, 'manual'); assert.equal(r3.zero, 2.66); assert.equal(r3.zeroFrom, todayIso);
  assert.equal(Math.round(r.profit), Math.round(4000 / 2.0 - 1100 + 4000 / 4.0 - 1100));   // 18일은 제로 200%, 19일은 400%
  console.log('zero roas history: all checks passed');
}

// ---- 광고 보고서 합으로 광고 관리 값 채우기 (없는 날만, 화면에서 읽은 값은 안 건드림) ----
{
  const rows = [{ date: '2026-09-03', campaign: 'X', option_id: 'A', keyword: 'k1', spend: 1000, impressions: 500, clicks: 10, orders14: 2, qty14: 3, revenue14: 30000 }, { date: '2026-09-03', campaign: 'X', option_id: 'A', keyword: 'k2', spend: 500, impressions: 200, clicks: 5, orders14: 1, qty14: 1, revenue14: 10000 }, { date: '2026-09-03', campaign: 'Y', option_id: 'B', keyword: 'k3', spend: 200, impressions: 50, clicks: 2, orders14: 0, qty14: 0, revenue14: 0 }];
  const d = { adrows: { '2026-09-03': rows }, ads: { '2026-09-03': { Y: { campaign: 'Y', spend: 999, ad_revenue: 5, impressions: 1, clicks: 1, ad_orders: 0, target_roas: 3, budget: 10000 } } } };
  assert.equal(S.fillAdsFromReport(d), 1);                                    // X 만 채움 (Y 는 화면에서 읽은 값이 있음)
  const x = d.ads['2026-09-03'].X; assert.equal(x.spend, 1500); assert.equal(x.ad_revenue, 40000); assert.equal(x.ad_orders, 4); assert.equal(x.impressions, 700); assert.equal(x.source, 'report');
  assert.equal(d.ads['2026-09-03'].Y.spend, 999);
  assert.equal(S.fillAdsFromReport(d), 1);                                    // 보고서로 채운 값은 다시 채워도 됨(덮어씀)
  d.ads['2026-09-03'].X = { campaign: 'X', spend: 0, ad_revenue: 0, impressions: 0, clicks: 0, ad_orders: 0, target_roas: 2.5, budget: 50000 };
  assert.equal(S.fillAdsFromReport(d, ['2026-09-03']), 1); assert.equal(d.ads['2026-09-03'].X.target_roas, 2.5); assert.equal(d.ads['2026-09-03'].X.spend, 1500);   // 0 뿐인 값은 채우되 목표·예산은 보존
  console.log('fill ads from report: all checks passed');
}

// ---- 예약 시각(13:00) 전에는 '어제'를 받지 않는다 → 그저께까지 ----
{
  assert.equal(await S.safeEndIso(new Date('2026-09-23T09:30:00')), '2026-09-21');
  assert.equal(await S.safeEndIso(new Date('2026-09-23T13:00:00')), '2026-09-22');
  assert.equal(await S.safeEndIso(new Date('2026-09-23T18:00:00')), '2026-09-22');
  console.log('safe end: all checks passed');
}

// ---- 짧은 옵션명: 옵션명에서 상품명 앞부분을 뗀다 ----
{
  const d = { options: [{ option_id: 'C', product_name: 'DUGN 브러시, 그레이' }], sales: { '2026-09-20': { A: { option_id: 'A', option_name: 'DUGN 프리미엄 반려동물 브러시, 베이지', product_name: 'DUGN 프리미엄 반려동물 브러시' }, B: { option_id: 'B', option_name: '단품', product_name: '무언가' } } } };
  const n = S.shortOptionNames(d);
  assert.equal(n.A, '베이지'); assert.equal(n.B, '단품'); assert.equal(n.C, '그레이');   // 상품명은 쉼표 앞부분으로 보고 뗀다
  console.log('short option names: all checks passed');
}

// ---- 여름/겨울 시즌: 시즌 안 위치(초반·중반·후반)와 시즌 밖 ----
{
  const w = S.seasonWindow('summer', '2026-05-20'); assert.equal(w.inSeason, true); assert.ok(w.progress < 0.4);
  assert.equal(S.roasBand({ mode: 'summer' }, '2026-05-20').min, 0.85);      // 초반: 공격적
  assert.equal(S.roasBand({ mode: 'summer' }, '2026-07-01').min, 1.0);       // 중반
  assert.equal(S.roasBand({ mode: 'summer' }, '2026-08-20').min, 1.2);       // 후반: 보수적
  assert.equal(S.roasBand({ mode: 'summer' }, '2026-09-24').min, 1.2); assert.ok(S.roasBand({ mode: 'summer' }, '2026-09-24').label.includes('비시즌'));
  const ww = S.seasonWindow('winter', '2027-01-15'); assert.equal(ww.start, '2026-11-01'); assert.equal(ww.end, '2027-02-28'); assert.equal(ww.inSeason, true);
  assert.equal(S.roasBand({ mode: 'winter' }, '2026-11-10').min, 0.85); assert.equal(S.roasBand({ mode: 'winter' }, '2027-02-20').min, 1.2);
  const d = {}; S.setCampMode(d, 'X', 'summer', '2026-12-31'); assert.deepEqual(d.campMode.X, { mode: 'summer', end: '' });
  console.log('summer/winter season: all checks passed');
}

// ---- 광고 외 지출: 입력일부터 N일 1/N 배분 ----
{
  const d = { expenses: [] };
  S.addExpense(d, { date: '2026-09-15', category: '트래픽', amount: 300000, days: 30 });                  // 기본 span
  S.addExpense(d, { date: '2026-09-20', category: '기타', amount: 1000, mode: 'day' });
  const by = S.expensesByDay(d, '2026-09-01', '2026-10-31');
  assert.equal(Math.round(by['2026-09-15']), 10000); assert.equal(Math.round(by['2026-10-14']), 10000); assert.equal(by['2026-10-15'], undefined); assert.equal(by['2026-09-14'], undefined);
  assert.equal(Math.round(by['2026-09-20']), 11000);
  assert.equal(Math.round(Object.values(by).reduce((a, b) => a + b, 0)), 301000);
  S.addExpense(d, { date: '2026-09-01', category: '3PL', amount: 500, days: 5 }); assert.equal(S.expensesByDay(d, '2026-09-01', '2026-09-05')['2026-09-03'], 100);
  console.log('expense span: all checks passed');
}

// 데이터가 0줄인 광고 보고서(제목 줄만): 오류가 아니라 '빈 보고서'로 알아본다 (다음날 오전엔 쿠팡이 아직 집계 전)
{
  const { importAnyFile, importAdReportFile } = await import('../../extension/lib/importer.js');
  const { fileHeaders } = await import('../../extension/lib/xlsx.js');
  const { readFileSync } = await import('node:fs');
  const buf = readFileSync(new URL('./fixtures/empty_keyword_report.xlsx', import.meta.url));
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const hdr = await fileHeaders(ab, 'A01492559_pa_daily_keyword_20260926_20260926 (9).xlsx', ['캠페인']);
  assert.ok(hdr && hdr.includes('캠페인명') && hdr.includes('키워드'));
  const r = await importAnyFile(ab, 'A01492559_pa_daily_keyword_20260926_20260926 (9).xlsx', null);
  assert.equal(r.kind, 'adreport'); assert.equal(r.empty, true); assert.equal(r.saved, 0); assert.equal(r.date, '2026-09-26');
  const r2 = await importAdReportFile(ab, 'x.xlsx', '2026-09-25'); assert.equal(r2.empty, true); assert.equal(r2.date, '2026-09-25');
  // 새 열 이름(광고전환매출발생 상품명/옵션ID)이 있어도 광고집행 옵션ID·상품명을 쓴다
  const { normalizeAdReport } = await import('../../extension/lib/adreport.js');
  const H = ['날짜', '캠페인명', '광고집행 상품명', '광고집행 옵션ID', '광고전환매출발생 상품명', '광고전환매출발생 옵션ID', '키워드', '노출수', '클릭수', '광고비'];
  const rec = Object.fromEntries(H.map((h, i) => [h, ['2026-09-25', '1_담요', '집행상품', '111', '전환상품', '222', '담요', 10, 1, 100][i]]));
  const rows = normalizeAdReport([rec]); assert.equal(rows[0].option_id, '111'); assert.equal(rows[0].product_name, '집행상품');
  console.log('empty ad report: all checks passed');
}

// 보고서로 채운 날은 목표효율·광고예산이 없다 → 가장 가까운 날(이전 우선)의 값을 물려받는다
{
  const rows = [{ date: '2026-09-25', campaign: 'X', spend: 1000, revenue14: 5000, impressions: 100, clicks: 10, qty14: 1 }];
  const d = { adrows: { '2026-09-25': rows }, ads: {
    '2026-09-23': { X: { campaign: 'X', spend: 10, ad_revenue: 1, impressions: 1, clicks: 1, ad_orders: 0, target_roas: 4.45, budget: 100000 } },
    '2026-09-26': { X: { campaign: 'X', spend: 10, ad_revenue: 1, impressions: 1, clicks: 1, ad_orders: 0, target_roas: 5, budget: 200000 } } } };
  assert.equal(S.fillAdsFromReport(d, ['2026-09-25']), 1);
  assert.equal(d.ads['2026-09-25'].X.target_roas, 4.45); assert.equal(d.ads['2026-09-25'].X.budget, 100000); assert.equal(d.ads['2026-09-25'].X.spend, 1000);
  delete d.ads['2026-09-23']; d.ads['2026-09-25'].X.target_roas = 0; d.ads['2026-09-25'].X.budget = 0;
  assert.equal(S.carryReportAdSettings(d), 1); assert.equal(d.ads['2026-09-25'].X.target_roas, 5);   // 이전이 없으면 이후 값
  delete d.ads['2026-09-26']; d.ads['2026-09-25'].X.target_roas = 0; d.ads['2026-09-25'].X.budget = 0;
  assert.equal(S.carryReportAdSettings(d), 0);   // 물려받을 날이 없으면 그대로
  console.log('carry ad settings: all checks passed');
}

// 엑셀 마진계산기 채우기: 1~4번 시트에 줄을 이어 붙이고 새 캠페인 블록을 복제한다 (구조만 같은 작은 통합문서로)
{
  const { fillWorkbook, inspectWorkbook, shiftRefs, serialOf, isoOfSerial } = await import('../../extension/lib/excelfill.js');
  const { unzip } = await import('../../extension/lib/xlsx.js');
  const { readFileSync } = await import('node:fs');
  assert.equal(shiftRefs("SUMIFS('2. 일별 광고 실적 입력'!$D:$D,'4. 광고 장부확인'!C$3,'4. 광고 장부확인'!$A601)", 0, 13), "SUMIFS('2. 일별 광고 실적 입력'!$D:$D,'4. 광고 장부확인'!C$3,'4. 광고 장부확인'!$A614)");
  assert.equal(shiftRefs('FN611-FN609', 5, 13), 'FS624-FS622'); assert.equal(isoOfSerial(serialOf('2026-09-01')), '2026-09-01'); assert.equal(serialOf('2026-09-01'), 46266);
  const buf = readFileSync(new URL('./fixtures/margin_small.xlsx', import.meta.url)); const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const info = await inspectWorkbook(ab); assert.equal(info.adsLast, '2026-09-01'); assert.equal(info.salesLast, '2026-09-01');
  const d = { options: [
    { option_id: '93606119506', product_name: '옵션 하나, 파랑', campaign: '1. 타이머_236%', sort_order: 1 },
    { option_id: '93656717722', product_name: '옵션 둘', campaign: '52. 새 발매트_250%', sort_order: 2 },   // 2번 캠페인이 끝나고 52번으로 옮긴 옵션
    { option_id: '99999999999', product_name: '새 옵션 <A&B>', campaign: '52. 새 발매트_250%', sort_order: 3 } ], margins: [], sales: {}, ads: {} };
  for (const date of ['2026-09-02', '2026-09-03']) {
    d.ads[date] = { '1. 타이머_236%': { campaign: '1. 타이머_236%', date, target_roas: 4.45, budget: 100000, spend: 12345, ad_revenue: 54500, conversion: 0.0439, ctr: 0.0036, impressions: 32058, clicks: 114, ad_orders: 5 },
      '52. 새 발매트_250%': { campaign: '52. 새 발매트_250%', date, target_roas: 2.5, budget: 50000, spend: 5000, ad_revenue: 20000, conversion: 0.05, ctr: 0.01, impressions: 1000, clicks: 10, ad_orders: 2, action: 'ROAS 올림' } };
    d.sales[date] = { '93606119506': { date, option_id: '93606119506', option_name: '옵션 하나, 파랑', product_name: '상품 하나', product_id: '15767114108', category: '주방용품', sales_type: '로켓그로스', revenue: 9900, orders: 1, quantity: 1, visitors: 6, views: 9, carts: 1, conversion: 0.1111 },
      '99999999999': { date, option_id: '99999999999', option_name: '새 옵션 <A&B>', product_name: '새 옵션', product_id: '16000000000', category: '가구', sales_type: '로켓그로스', revenue: 20000, orders: 2, quantity: 2, visitors: 10, views: 12, carts: 3, conversion: 0.2 } };
  }
  const marginOf = (oid) => ({ '93606119506': 4571, '93656717722': 4000, '99999999999': 3000 })[oid] || 0;
  const { bytes, report } = await fillWorkbook(ab, d, { to: '2026-09-03', marginOf, campaignStatus: { '1. 타이머_236%': 'running', '2. 발매트_213%': 'deleted', '52. 새 발매트_250%': 'running' } });
  assert.equal(report.from, '2026-09-02'); assert.equal(report.ads, 4); assert.equal(report.sales, 4); assert.equal(report.options, 1);
  assert.deepEqual(report.campaigns, ['52. 새 발매트_250%']);
  assert.deepEqual(report.relinked, [{ option_id: '93656717722', from: '2. 발매트_213%', to: '52. 새 발매트_250%' }]);
  assert.deepEqual(report.marginChanged, [{ option_id: '93656717722', from: 4192, to: 4000 }]);
  const files = await unzip(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); const dec = new TextDecoder();
  const s1 = dec.decode(files['xl/worksheets/sheet2.xml']), s2 = dec.decode(files['xl/worksheets/sheet3.xml']), s3 = dec.decode(files['xl/worksheets/sheet4.xml']), s4 = dec.decode(files['xl/worksheets/sheet5.xml']);
  assert.ok(s1.includes('<c r="C7"') && s1.includes('<v>99999999999</v>') && s1.includes('새 옵션 &lt;A&amp;B&gt;'));   // 1번: 옵션 추가
  assert.ok(/<c r="D6"[^>]*t="inlineStr"><is><t>52\. 새 발매트_250%<\/t><\/is>/.test(s1) && /<c r="E6"[^>]*><v>4000<\/v>/.test(s1));   // 캠페인·마진 갱신
  assert.ok(s2.includes('<row r="8"') && s2.includes('<row r="11"') && !s2.includes('<row r="12"'));   // 2번: 4줄 (8~11)
  assert.ok(/<c r="M8"[^>]*><f>F8\*1\.1<\/f><\/c>/.test(s2) && /<c r="P11"[^>]*><f>IFERROR\(F11\/K11,0\)<\/f>/.test(s2) && /<c r="C8"[^>]*><v>46267<\/v>/.test(s2));
  assert.ok(/<c r="Q7"[^>]*><f>IFERROR\(VLOOKUP\(C7,/.test(s3));   // 3번: 수식 이어짐
  assert.ok(s3.includes('<row r="10"') && !s3.includes('<row r="11"'));
  assert.ok(/<c r="A31"[^>]*t="inlineStr"><is><t>52\. 새 발매트_250%<\/t><\/is>/.test(s4));   // 4번: 새 블록 (기존 블록 5~17, 18~30 → 31~43)
  assert.ok(s4.includes("'4. 광고 장부확인'!$A31)") && /<c r="C43"[^>]*><f>C42-C34<\/f>/.test(s4) && /<c r="C40"[^>]*><f>C41-C39<\/f>/.test(s4) && /<c r="AF40"[^>]*><f>AF41-AF39<\/f>/.test(s4));
  assert.ok(dec.decode(files['xl/workbook.xml']).includes('fullCalcOnLoad="1"') && !files['xl/calcChain.xml']);
  const again = await fillWorkbook(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), d, { to: '2026-09-03', marginOf }); assert.equal(again.report.ads + again.report.sales + again.report.options + again.report.campaigns.length, 0);   // 이어서 채우면 새 것 없음
  console.log('excel fill: all checks passed');
}

// 백업에 들어 있는 설정(__settings)은 데이터 저장소에 섞이지 않는다
{
  await S.replaceAll({ options: [], margins: [], sales: { '2026-10-01': {} }, ads: {}, __settings: { autoEnabled: true }, __backupAt: 'x' });
  const { ccdata } = await chrome.storage.local.get('ccdata'); assert.ok(ccdata && !('__settings' in ccdata) && !('__backupAt' in ccdata));
  console.log('restore strips settings: all checks passed');
}

// 자동 백업 gzip: 압축 → 복원 읽기가 같은 내용
{
  const { gzip, readBackup, isGzip } = await import('../../extension/lib/gz.js');
  const obj = { sales: { '2026-10-05': { A: { revenue: 1 } } }, ads: {}, adrows: { '2026-10-05': Array.from({ length: 2000 }, (_, i) => ({ campaign: '1. 타이머', keyword: '키워드' + (i % 50), spend: i })) }, __settings: { autoEnabled: true } };
  const raw = new TextEncoder().encode(JSON.stringify(obj)); const z = await gzip(raw);
  assert.ok(isGzip(z) && z.length * 5 < raw.length);
  assert.deepEqual(await readBackup(z.buffer), obj); assert.deepEqual(await readBackup(raw.buffer), obj);
  console.log('backup gzip: all checks passed');
}

// 광고를 꺼 둔 캠페인 + 그로스 품절로 윙 옵션이 팔리는 경우: 윙 옵션을 같은 상품의 캠페인 장부에 넣는다 (쿠팡 광고에는 안 넣음)
{
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: 0, impressions: 1, clicks: 0, ad_orders: 0 });
  const d = { legacy: {}, imports: [], expenses: [], traffic: [], excludes: {}, relinks: [], adrows: {}, campaignOptions: {}, ignore: { ids: [], words: [] }, options: [{ option_id: 'G1', product_name: '압축 공병 50ml', campaign: '12. 압축공병_250%', sort_order: 1 }, { option_id: 'U1', product_name: '양우산', campaign: '30. 양우산_240%', sort_order: 2 }],
    margins: [{ option_id: 'G1', effective_from: '', margin: 3000 }, { option_id: 'U1', effective_from: '', margin: 5000 }],
    ads: { '2026-10-03': { '12. 압축공병_250%': ad('12. 압축공병_250%', 0), '30. 양우산_240%': ad('30. 양우산_240%', 0) }, '2026-10-05': { '12. 압축공병_250%': ad('12. 압축공병_250%', 0), '30. 양우산_240%': ad('30. 양우산_240%', 0) } },
    sales: { '2026-10-03': { G1: { option_id: 'G1', option_name: '압축 공병 50ml', product_name: '압축 공병', product_id: '777', sales_type: '로켓그로스', quantity: 1, revenue: 9000 } },
      '2026-10-05': { W1: { option_id: 'W1', option_name: '압축 공병 50ml', product_name: '압축 공병', product_id: '777', sales_type: '판매자배송', quantity: 100, revenue: 900000 },
        U1: { option_id: 'U1', option_name: '양우산', product_name: '양우산', product_id: '888', sales_type: '로켓그로스', quantity: 3, revenue: 60000 } } } };
  // 광고를 끈 양우산 캠페인: 광고비 0 이어도 판매는 그 캠페인 줄
  let led = computeLedger(d, '2026-10-03', '2026-10-05'); const row = (l, n) => l.campaigns.find((c) => c.campaign === n);
  assert.equal(row(led, '30. 양우산_240%').days['2026-10-05'].actual_qty, 3); assert.equal(row(led, '30. 양우산_240%').days['2026-10-05'].margin_total, 15000);
  // 윙 옵션 W1 은 목록에 없음 → 같은 등록상품의 그로스 옵션 G1 의 캠페인을 추천
  const un = S.unlistedSoldOptions(d, '2026-10-01'); assert.equal(un.length, 1); assert.equal(un[0].option_id, 'W1'); assert.equal(un[0].sales_type, '판매자배송');
  assert.deepEqual(un[0].suggest, { campaign: '12. 압축공병_250%', option_id: 'G1', via: '같은 등록상품' });
  S.upsertOption(d, { option_id: 'W1', product_name: '압축 공병 50ml', campaign: '12. 압축공병_250%', source: 'wing-link' }); d.options.find((o) => o.option_id === 'W1').ref = 'G1';
  S.setMargin(d, 'W1', 1500, '', '윙');
  led = computeLedger(d, '2026-10-03', '2026-10-05');
  assert.equal(row(led, '12. 압축공병_250%').days['2026-10-05'].actual_qty, 100); assert.equal(row(led, '12. 압축공병_250%').days['2026-10-05'].margin_total, 150000);
  assert.equal(S.unlistedSoldOptions(d, '2026-10-01').length, 0);
  // 그로스 옵션이 새 캠페인으로 옮겨 가면 윙 옵션도 따라간다
  d.ads['2026-10-06'] = { '12. 압축공병_250%': ad('12. 압축공병_250%', 0), '60. 압축공병_새_260%': ad('60. 압축공병_새_260%', 3000), '30. 양우산_240%': ad('30. 양우산_240%', 0) };
  d.adrows = { '2026-10-06': [{ date: '2026-10-06', campaign: '60. 압축공병_새_260%', option_id: 'G1', spend: 3000, keyword: 'k' }] };
  const moved = S.relinkOptions(d);
  assert.deepEqual(moved.map((m) => [m.option_id, m.to]), [['G1', '60. 압축공병_새_260%'], ['W1', '60. 압축공병_새_260%']]);
  console.log('paused campaign + wing link: all checks passed');
}

// 오래돼서 새로 만든 캠페인을 꺼도, 남은 판매는 가장 최근에 속했던 캠페인 줄에 (옛 캠페인은 삭제)
{
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: 0, impressions: 1, clicks: 0, ad_orders: 0 });
  const d = { legacy: {}, imports: [], expenses: [], traffic: [], excludes: {}, relinks: [], campaignOptions: {}, ignore: { ids: [], words: [] },
    options: [{ option_id: 'T1', product_name: '타이머', campaign: '1. 타이머_236%', sort_order: 1 }], margins: [{ option_id: 'T1', effective_from: '', margin: 4571 }],
    ads: { '2026-09-01': { '1. 타이머_236%': ad('1. 타이머_236%', 5000) }, '2026-09-20': { '55. 타이머_새_250%': ad('55. 타이머_새_250%', 8000) }, '2026-10-05': { '55. 타이머_새_250%': ad('55. 타이머_새_250%', 0) } },
    adrows: { '2026-09-20': [{ date: '2026-09-20', campaign: '55. 타이머_새_250%', option_id: 'T1', spend: 8000, keyword: 'k' }] },
    sales: { '2026-10-05': { T1: { option_id: 'T1', quantity: 2, revenue: 19800 } } } };
  // 옮기기 전(연결이 아직 옛 1번): 1번은 목록에서 사라졌지만 새 55번이 꺼진 채 목록에 있음 → 55번 줄
  let led = computeLedger(d, '2026-10-05', '2026-10-05'); assert.equal(led.campaigns.find((c) => c.campaign === '55. 타이머_새_250%').days['2026-10-05'].actual_qty, 2);
  assert.ok(!led.campaigns.find((c) => c.campaign === '(광고 없는 판매)'));
  console.log('newest campaign keeps sales after ads off: all checks passed');
}

// 양우산: 10/4 에 광고를 꺼서 10/5·10/6 광고 목록에 안 잡힘 → 판매는 그래도 양우산 캠페인 줄. 같은 등록상품의 윙 옵션은 저장소를 읽을 때 자동 연결, 반품 등급 옵션은 기본 무시
{
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: 0, impressions: 1, clicks: 0, ad_orders: 0, target_roas: 7, budget: 50000 });
  const sale = (option_id, qty, extra = {}) => ({ option_id, option_name: '초경량 양우산, 블랙', product_name: '초경량 양우산', product_id: '555', sales_type: '로켓그로스', quantity: qty, revenue: qty * 20000, ...extra });
  await S.replaceAll({ options: [{ option_id: 'U1', product_name: '초경량 양우산, 블랙', campaign: '40. 초경량 양우산_20260605', sort_order: 1 }], margins: [{ option_id: 'U1', effective_from: '', margin: 7004 }],
    ads: { '2026-10-04': { '40. 초경량 양우산_20260605': ad('40. 초경량 양우산_20260605', 0), '7. 키친타올_228%': ad('7. 키친타올_228%', 1000) }, '2026-10-05': { '7. 키친타올_228%': ad('7. 키친타올_228%', 1000) }, '2026-10-06': { '7. 키친타올_228%': ad('7. 키친타올_228%', 1000) } },
    sales: { '2026-10-04': { U1: sale('U1', 1) }, '2026-10-05': { U1: sale('U1', 2), W9: sale('W9', 5, { sales_type: '판매자배송' }), R1: sale('R1', 1, { option_name: '초경량 양우산, 블랙 (반품-최상)' }) }, '2026-10-06': { U1: sale('U1', 3) } } });
  const d = await S.load();
  assert.ok(!d.options.find((o) => o.option_id === 'W9'));   // 같은 상품이어도 자동으로는 넣지 않는다 (캠페인마다 직접 추가)
  const cands = S.ledgerOptionCandidates(d, '40. 초경량 양우산_20260605'); assert.equal(cands[0].option_id, 'W9'); assert.ok(cands[0].same);
  const add = S.addLedgerOption(d, { option_id: 'W9', campaign: '40. 초경량 양우산_20260605', margin: 3000 }); assert.deepEqual(add, { qty: 5, first: '2026-10-05' });
  const w = d.options.find((o) => o.option_id === 'W9'); assert.ok(w.manual && w.ref === 'U1');
  assert.ok(!d.options.find((o) => o.option_id === 'R1')); assert.ok(d.ignore.words.includes('반품'));   // 반품 등급 옵션은 무시
  const led = computeLedger(d, '2026-10-04', '2026-10-06'); const u = led.campaigns.find((c) => c.campaign === '40. 초경량 양우산_20260605');
  assert.equal(u.days['2026-10-05'].actual_qty, 7); assert.equal(u.days['2026-10-05'].margin_total, 2 * 7004 + 5 * 3000); assert.equal(u.days['2026-10-06'].actual_qty, 3); assert.equal(u.days['2026-10-06'].margin_total, 3 * 7004);
  assert.equal(led.ignored_qty, 1);
  // '광고 없이 팔린 옵션' 의 추천: 같은 등록상품의 옵션이 있는 캠페인, 반품 등급은 resaleChecker 가 걸러 낸다
  const sug = S.campaignSuggester(d); const r = sug({ option_id: 'W8', option_name: '초경량 양우산, 화이트', product: '초경량 양우산', product_id: '555' });
  assert.equal(r.campaign, '40. 초경량 양우산_20260605'); assert.equal(r.via, '같은 등록상품');
  assert.ok(S.resaleChecker(d)('R1', 'U1', '초경량 양우산, 블랙 (반품-최상)'));
  // 원인 보기: 연결된 옵션 U1 의 판매가 어느 줄로 갔는지, 같은 상품으로 팔린 옵션도 함께
  const dg = S.campaignSalesDiag(d, '40. 초경량 양우산_20260605', '2026-10-04', '2026-10-06', led.attribution);
  const u1 = dg.find((x) => x.option_id === 'U1'); assert.equal(u1.sold, 6); assert.equal(u1.went['40. 초경량 양우산_20260605'], 6);
  assert.ok(dg.find((x) => x.option_id === 'R1')?.sameProduct);
  // 무시 낱말 '리퍼' 가 '슬리퍼' 안에 들어 있어도 무시하지 않는다 (양털 슬리퍼 판매가 전부 빠지던 문제), 미개봉 ≠ 개봉
  const rules = S.ignoreRules({ ignore: { ids: [], words: ['반품', '리퍼', '중고'] } });
  assert.equal(S.isIgnoredRow(rules, { option_id: 'X', option_name: '양털 슬리퍼, 베이지, 240', product_name: '양털 슬리퍼' }), false);
  assert.equal(S.isIgnoredRow(rules, { option_id: 'X', option_name: '양말 (리퍼)', product_name: '양말' }), true);
  assert.equal(S.isIgnoredRow(rules, { option_id: 'X', option_name: '초경량 양우산, 블랙 (반품-최상)' }), true);
  assert.equal(S.resaleChecker({ ...d, ignore: { ids: [], words: [] } })('S1', null, '양털 슬리퍼, 베이지, 240'), '');
  // 내 브랜드(DUGN, DUGNSTUDIO 포함)가 아닌 상품은 추천·한꺼번에 넣기에서 뺀다
  const mine = S.brandChecker({ brands: ['DUGN'] });
  assert.ok(mine('DUGN 여성 끈나시 브라캡 나시 세트, 화이트')); assert.ok(mine('DUGNSTUDIO 문풍지')); assert.ok(mine('[DUGN] 양말'));
  assert.ok(!mine('예쁜 다기능 보냉가방 방수 보온 보냉백, LG 블루그')); assert.ok(mine('')); assert.ok(S.brandChecker({ brands: [] })('아무 상품'));
  assert.deepEqual(S.detectBrands({ sales: { x: { a: { product_name: 'DUGN 조끼' } } } }), ['DUGN']); assert.deepEqual(S.detectBrands({ sales: { x: { a: { product_name: '남의 상품' } } } }), []);
  const d2 = { ...d, brands: ['DUGN'], options: [], sales: { '2026-10-05': { Z1: { option_id: 'Z1', option_name: '예쁜 보냉가방, 블루', product_name: '예쁜 보냉가방', quantity: 3 }, Z2: { option_id: 'Z2', option_name: 'DUGN 패딩 조끼, 블랙', product_name: 'DUGN 패딩 조끼', quantity: 2 } } } };
  const ul = S.unlistedSoldOptions(d2, '2026-10-01'); assert.deepEqual(ul.map((x) => x.option_id), ['Z2']); assert.equal(ul.notMine, 1);
  console.log('paused campaign missing from list + auto wing link: all checks passed');
}

// 문풍지: AI·모음 캠페인('0. …')에서 며칠 팔리다가 전용 캠페인을 만들면, 만들기 전 판매도 전용 캠페인 줄로 (광고비는 모음 캠페인에 그대로)
{
  const { computeLedger: CL } = await import('../../extension/lib/ledger.js');
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: 0, impressions: 1, clicks: 0, ad_orders: 0 });
  const C0 = '0. 소량 재고 및 광고 안 도는 것들', CM = '61. 문풍지_250%', CT1 = '1. 타이머_236%', CT2 = '55. 타이머_새_250%';
  const sale = (id, q, pid) => ({ option_id: id, quantity: q, revenue: q * 5000, product_id: pid });
  const d = { legacy: {}, imports: [], expenses: [], traffic: [], excludes: {}, relinks: [], campaignOptions: {}, ignore: { ids: [], words: [] },
    options: [{ option_id: 'M1', product_name: '문풍지', campaign: C0, source: 'adreport', sort_order: 1 }, { option_id: 'T1', product_name: '타이머', campaign: CT1, sort_order: 2 }],
    margins: [{ option_id: 'M1', effective_from: '', margin: 2000 }, { option_id: 'T1', effective_from: '', margin: 4571 }],
    ads: { '2026-10-01': { [C0]: ad(C0, 3000), [CT1]: ad(CT1, 1000) }, '2026-10-02': { [C0]: ad(C0, 3000), [CT1]: ad(CT1, 1000) }, '2026-10-04': { [C0]: ad(C0, 3000), [CM]: ad(CM, 5000), [CT2]: ad(CT2, 2000) }, '2026-10-05': { [C0]: ad(C0, 3000), [CM]: ad(CM, 5000), [CT2]: ad(CT2, 2000) } },
    adrows: { '2026-10-01': [{ campaign: C0, option_id: 'M1', spend: 1000 }, { campaign: C0, option_id: 'X1', spend: 1000 }, { campaign: C0, option_id: 'Y1', spend: 1000 }],
      '2026-10-04': [{ campaign: C0, option_id: 'M1', spend: 500 }, { campaign: CM, option_id: 'M1', spend: 5000 }, { campaign: CT2, option_id: 'T1', spend: 2000 }] },
    sales: { '2026-10-01': { M1: sale('M1', 2, 'm'), X1: sale('X1', 1, 'x'), Y1: sale('Y1', 1, 'y'), T1: sale('T1', 1, 't') }, '2026-10-02': { M1: sale('M1', 3, 'm'), T1: sale('T1', 1, 't') }, '2026-10-05': { M1: sale('M1', 4, 'm'), T1: sale('T1', 2, 't') } } };
  assert.ok(S.catchAllCampaigns(d).has(C0)); assert.ok(!S.catchAllCampaigns(d).has(CM)); assert.ok(!S.catchAllCampaigns(d).has(CT1));
  const moved = S.relinkOptions(d);   // 모음 캠페인이 아직 돌아도 전용 캠페인으로 옮긴다
  assert.deepEqual(moved.map((m) => [m.option_id, m.to]).sort(), [['M1', CM], ['T1', CT2]]);
  const led = CL(d, '2026-10-01', '2026-10-05'); const row = (n) => led.campaigns.find((c) => c.campaign === n);
  assert.equal(row(CM).days['2026-10-01'].actual_qty, 2); assert.equal(row(CM).days['2026-10-02'].actual_qty, 3); assert.equal(row(CM).days['2026-10-05'].actual_qty, 4);   // 만들기 전 판매도 61번
  assert.equal(row(CM).days['2026-10-01'].margin_total, 4000);
  assert.equal(row(C0).days['2026-10-01'].spend, 3000); assert.equal(row(C0).days['2026-10-01'].actual_qty || 0, 0);   // 모음 캠페인은 광고비만
  // 전용 캠페인끼리(옛 타이머 1번 → 새 55번)는 예전처럼: 새 캠페인을 만들기 전 판매는 옛 캠페인 줄에 남는다
  assert.equal(row(CT1).days['2026-10-01'].actual_qty, 1); assert.equal(row(CT2).days['2026-10-05'].actual_qty, 2);
  d.campaignKinds = { [C0]: 'dedicated' }; assert.ok(!S.catchAllCampaigns(d).has(C0));   // 직접 정할 수 있음
  console.log('catch-all campaign → dedicated campaign gets earlier sales: all checks passed');
}

// 60번: 그로스 옵션(96069955685)만 광고에 넣었고, 윙 옵션(96069955684)은 AI 광고(0번)로 돌아가 0번 옵션으로 잡혀 있음 → 윙도 60번 장부에
{
  const { computeLedger: CL } = await import('../../extension/lib/ledger.js');
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: 0, impressions: 1, clicks: 0, ad_orders: 0 });
  const C0 = '0. 소량 재고 및 광고 안 도는 것들', C60 = '60. 압축 공병_250%', G = '96069955685', W = '96069955684';
  const s = (id, q, type) => ({ option_id: id, option_name: '압축 공병, 50ml', product_name: '압축 공병', product_id: '15999', sales_type: type, quantity: q, revenue: q * 6000 });
  const d = { legacy: {}, imports: [], expenses: [], traffic: [], excludes: {}, relinks: [], campaignOptions: {}, ignore: { ids: [], words: [] },
    options: [{ option_id: G, product_name: '압축 공병, 50ml', campaign: C60, sort_order: 1 }, { option_id: W, product_name: '압축 공병, 50ml', campaign: C0, source: 'adreport', sort_order: 2 }, { option_id: 'X', product_name: '다른 상품', campaign: C0, source: 'adreport', sort_order: 3 }],
    margins: [{ option_id: G, effective_from: '', margin: 2500 }, { option_id: W, effective_from: '', margin: 1200 }],
    ads: { '2026-10-03': { [C0]: ad(C0, 4000), [C60]: ad(C60, 3000) }, '2026-10-06': { [C0]: ad(C0, 4000), [C60]: ad(C60, 0) } },
    adrows: { '2026-10-03': [{ campaign: C0, option_id: W, spend: 900 }, { campaign: C0, option_id: 'X', spend: 900 }, { campaign: C60, option_id: G, spend: 3000 }], '2026-10-06': [{ campaign: C0, option_id: W, spend: 900 }] },
    sales: { '2026-10-03': { [G]: s(G, 2, '로켓그로스'), [W]: s(W, 30, '판매자배송') }, '2026-10-06': { [W]: s(W, 25, '판매자배송') } } };
  assert.deepEqual(S.relinkOptions(d), []);   // 자동으로는 옮기지 않는다
  assert.equal(S.ledgerOptionCandidates(d, C60)[0].option_id, W);   // 60번 '장부에 옵션 추가' 후보 맨 위에 같은 상품의 윙 옵션
  S.addLedgerOption(d, { option_id: W, campaign: C60, margin: 1200 });
  const w = d.options.find((o) => o.option_id === W); assert.equal(w.source, 'wing-link'); assert.equal(w.ref, G); assert.ok(w.manual);
  assert.equal(d.options.find((o) => o.option_id === 'X').campaign, C0);   // 다른 상품은 그대로 0번
  assert.deepEqual(S.relinkOptions(d), []);   // 0번이 계속 광고해도 0번으로 되돌아가지 않음
  const led = CL(d, '2026-10-03', '2026-10-06'); const row = (n) => led.campaigns.find((c) => c.campaign === n);
  assert.equal(row(C60).days['2026-10-03'].actual_qty, 32); assert.equal(row(C60).days['2026-10-03'].margin_total, 2 * 2500 + 30 * 1200);
  assert.equal(row(C60).days['2026-10-06'].actual_qty, 25);
  assert.equal(row(C0).days['2026-10-03'].spend, 4000); assert.equal(row(C0).days['2026-10-03'].actual_qty || 0, 0);
  console.log('wing option advertised by AI campaign goes to the product campaign ledger: all checks passed');
}

// 반품·재판매 옵션은 자동으로 넣지 않는다 (새 제품 옵션만). 이미 자동으로 들어간 것은 뺀다
{
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: 0, impressions: 1, clicks: 0, ad_orders: 0 });
  const C0 = '0. 소량 재고 및 광고 안 도는 것들', C60 = '60. 압축 공병_250%', G = '96069955685', W = '96069955684';
  const s = (id, q, unit, name = '압축 공병, 50ml', type = '로켓그로스') => ({ option_id: id, option_name: name, product_name: '압축 공병', product_id: '15999', sales_type: type, quantity: q, revenue: q * unit });
  await S.replaceAll({ ignore: { ids: [], words: [] }, ignoreDefaultsApplied: true,
    options: [{ option_id: G, product_name: '압축 공병, 50ml', campaign: C60, sort_order: 1 }, { option_id: W, product_name: '압축 공병, 50ml', campaign: C0, source: 'adreport', sort_order: 2 },
      { option_id: 'R1', product_name: '압축 공병, 50ml', campaign: C0, source: 'adreport', sort_order: 3 },   // 예전에 자동으로 들어간 반품 옵션 (싸게 팔림)
      { option_id: 'R2', product_name: '압축 공병, 50ml, 최상', campaign: C60, source: 'wing-link', sort_order: 4 }, { option_id: 'X1', product_name: 'x', campaign: C0, source: 'adreport', sort_order: 5 }, { option_id: 'X2', product_name: 'y', campaign: C0, source: 'adreport', sort_order: 6 }],
    margins: [{ option_id: G, effective_from: '', margin: 2500 }],
    ads: { '2026-10-05': { [C0]: ad(C0, 4000), [C60]: ad(C60, 3000) } },
    sales: { '2026-10-05': { [G]: s(G, 2, 6000), [W]: s(W, 30, 6000, '압축 공병, 50ml', '판매자배송'), R1: s('R1', 3, 4200), R2: s('R2', 1, 6000, '압축 공병, 50ml, 최상'), R3: s('R3', 2, 3900), X1: { option_id: 'X1', product_id: 'x', quantity: 1, revenue: 1 }, X2: { option_id: 'X2', product_id: 'y', quantity: 1, revenue: 1 } } } });
  const d = await S.load();
  const ids = d.options.map((o) => o.option_id);
  assert.ok(!ids.includes(W) && ids.includes(G));   // 자동으로 들어간 마진 없는 옵션은 지움 (진짜 캠페인 옵션이면 광고센터 목록을 읽을 때 다시 들어옴), 마진 있는 G 는 그대로
  assert.ok(!ids.includes('R2') && !ids.includes('R3'));   // 이름에 등급 표시가 있는 것은 빠지고, 목록에 없던 것은 자동으로 안 들어감
  assert.ok(!ids.includes('R1'));   // 자동으로 들어간 마진 없는 옵션이라 지움
  const c = S.ledgerOptionCandidates(d, C60); assert.ok(c.find((x) => x.option_id === 'R3').resale); assert.ok(!c.find((x) => x.option_id === W).resale);
  const un = S.unlistedSoldOptions(d, '2026-10-01'); const r3 = un.find((u) => u.option_id === 'R3'); assert.ok(r3 && r3.resale);   // 목록에 없는 옵션 화면에는 '반품·재판매로 보임'
  console.log('resale options are never auto-added: all checks passed');
}

// 60번 캠페인이 실제로 광고한 그로스 옵션은, 같은 이름의 윙 옵션이 더 비싸게 팔려도 목록에서 빠지지 않는다 (v0.51.2 에서 잘못 빠진 것은 되살림)
{
  const C60 = '60. 압축 공병_250%', G = '96069955685', W = '96069955684';
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: 0, impressions: 1, clicks: 0, ad_orders: 0 });
  const s2 = (id, q, unit, type) => ({ option_id: id, option_name: '압축 공병, 50ml', product_name: '압축 공병', product_id: '15999', sales_type: type, quantity: q, revenue: q * unit });
  await S.replaceAll({ ignore: { ids: [], words: [] }, ignoreDefaultsApplied: true, autoLinkReverted: true, autoNoMargin1: true,
    options: [{ option_id: 'Z', product_name: 'z', campaign: C60, source: 'manual', sort_order: 1 }],
    removedResale: [{ option_id: G, campaign: C60, name: '압축 공병, 50ml', why: '같은 옵션보다 25% 쌈', when: '2026-10-07' }],
    margins: [], ads: { '2026-10-05': { [C60]: ad(C60, 3000) } },
    sales: { '2026-10-05': { [G]: s2(G, 2, 6000, '로켓그로스'), [W]: s2(W, 30, 8000, '판매자배송') } } });
  await chrome.storage.local.set({ ccadrows: { '2026-10-05': [{ date: '2026-10-05', campaign: C60, option_id: G, spend: 3000, keyword: 'k' }] } });
  S.__resetCache?.();
  const d = await S.load();
  assert.equal(d.options.find((o) => o.option_id === G)?.campaign, C60);   // 되살아남
  assert.ok(!d.options.find((o) => o.option_id === W));   // 윙은 자동으로 안 넣음 (직접 추가)
  const d2 = await S.load(); assert.ok(d2.options.find((o) => o.option_id === G));   // 다시 읽어도 그대로
  console.log('campaign own growth option is never removed by price: all checks passed');
}

// 옵션 목록 정리: 쿠팡 광고 캠페인에 들어 있는 옵션 + 직접 추가한 옵션만 남긴다 (마진 이력은 남김, 근거 없는 캠페인은 그대로)
{
  const d = { options: [
      { option_id: 'G', campaign: '60. 공병', source: 'excel' },            // 60번이 광고함 → 남김
      { option_id: 'W', campaign: '60. 공병', source: 'wing-link', manual: true },   // 직접 추가 → 남김
      { option_id: 'X', campaign: '60. 공병', source: 'excel' },            // 60번이 광고 안 함 → 뺌
      { option_id: 'N', campaign: '', source: 'manual' },                   // 캠페인 없음 → 뺌
      { option_id: 'Q', campaign: '70. 근거없음', source: 'excel' } ],      // 근거가 없는 캠페인 → 그대로
    margins: [{ option_id: 'X', effective_from: '', margin: 100 }],
    adrows: { '2026-10-05': [{ campaign: '70. 근거없음', option_id: 'Q' }] }, campaignOptions: { '60. 공병': { at: '2026-10-07', options: [{ option_id: 'G' }] } } };   // 광고 보고서만 있는 캠페인(70)은 정리하지 않음
  const r = S.pruneToCampaignOptions(d);
  assert.deepEqual(d.options.map((o) => o.option_id), ['G', 'W', 'Q']); assert.deepEqual(r.removed.map((x) => x.option_id), ['X', 'N']); assert.deepEqual(r.unverified, ['70. 근거없음']);
  assert.equal(d.margins.length, 1);   // 마진 이력 남김
  const when = d.prunedOptions[0].when; assert.equal(S.undoPrune(d, when), 2); assert.equal(d.options.length, 5);
  console.log('prune options to campaign members: all checks passed');
}

// 60. 문풍지: 광고센터에서 읽어 온 캠페인 상품 목록(73~77)대로 옵션 목록을 맞춘다 — 0번에 가 있던 73·74 는 60번으로, 목록에 없는 옵션은 뺌
{
  const C0 = '0. 소량 재고 및 광고 안 도는 것들', C60 = '60. 문풍지_251%_261006';
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: 0, impressions: 1, clicks: 0, ad_orders: 0 });
  const ids = ['96101960073', '96101960074', '96101960075', '96101960076', '96101960077'];
  await S.replaceAll({ ignore: { ids: [], words: [] }, ignoreDefaultsApplied: true, autoLinkReverted: true, resaleRestore1: true, pruneV1: true, margins: [], sales: {},
    options: [{ option_id: ids[0], product_name: '문풍지', campaign: C0, source: 'adreport' }, { option_id: ids[1], product_name: '문풍지', campaign: C0, source: 'adreport' },
      { option_id: ids[2], product_name: '문풍지', campaign: C60, source: 'adreport' }, { option_id: 'OLD9', product_name: '예전 엑셀 옵션', campaign: C60, source: 'excel' }],
    ads: { '2026-10-06': { [C0]: ad(C0, 4000), [C60]: ad(C60, 3000) } },
    campaignOptions: { [C60]: { at: '2026-10-07', options: ids.map((x) => ({ option_id: x, name: '' })) } } });
  await chrome.storage.local.set({ ccadrows: { '2026-10-06': [{ campaign: C0, option_id: ids[0], spend: 100 }, { campaign: C0, option_id: ids[1], spend: 100 }, { campaign: C0, option_id: 'Z1', spend: 100 }, { campaign: C0, option_id: 'Z2', spend: 100 }] } });
  const d = await S.load(); const r = S.pruneToCampaignOptions(d);
  const in60 = d.options.filter((o) => o.campaign === C60).map((o) => o.option_id).sort();
  assert.deepEqual(in60, ids); assert.deepEqual(r.removed.map((x) => x.option_id), ['OLD9']);
  console.log('campaign option list from ad center defines campaign options: all checks passed');
}

// 광고센터에서 읽은 목록은 '확인 대기' → 이대로 맞추기로 반영. 지난 버전이 광고 보고서만 보고 뺀 옵션은 되살림
{
  const C0 = '0. 소량 재고 및 광고 안 도는 것들', C60 = '60. 문풍지_251%_261006';
  const d = { options: [{ option_id: '73', campaign: C0, source: 'adreport' }, { option_id: '75', campaign: C60, source: 'adreport' }, { option_id: 'OLD', campaign: C60, source: 'excel' }, { option_id: 'W', campaign: C60, source: 'wing-link', manual: true }],
    margins: [], sales: { '2026-10-06': { '77': { option_id: '77', option_name: '문풍지 화이트', product_name: '문풍지', quantity: 5, revenue: 1 } } }, adrows: {}, campaignOptions: {},
    prunedOptions: [{ option_id: '76', campaign: C60, name: '문풍지 그레이', why: '쿠팡 광고 캠페인에 없음', when: '2026-10-07' }, { option_id: 'N1', campaign: '', name: 'x', why: '캠페인 없음', when: '2026-10-07' }],
    pendingCampaignOptions: { [C60]: { at: '2026-10-08', via: 'data', options: ['73', '74', '75', '76', '77'].map((x) => ({ option_id: x, name: '' })) } } };
  assert.deepEqual(S.restoreReportPrune(d).map((x) => x.option_id), ['76']);   // 보고서 기준으로 뺀 것만 되살림
  assert.equal(d.options.find((o) => o.option_id === '76').campaign, C60);
  const r = S.applyPendingCampaignOptions(d, C60);
  assert.deepEqual(r.moved.map((x) => x.option_id), ['73']); assert.deepEqual(r.added.sort(), ['74', '77']); assert.deepEqual(r.removed.map((x) => x.option_id), ['OLD']);
  assert.deepEqual(d.options.filter((o) => o.campaign === C60).map((o) => o.option_id).sort(), ['73', '74', '75', '76', '77', 'W']);
  assert.equal(d.options.find((o) => o.option_id === '77').product_name, '문풍지 화이트');
  assert.ok(!d.pendingCampaignOptions[C60]); assert.equal(d.campaignOptions[C60].options.length, 5);
  console.log('ad-center list pending → apply, restore report-based prune: all checks passed');
}

// 60. 문풍지: 한 상품의 옵션 3개(화이트·블랙·그레이)는 모음 캠페인이 아니다. 직접 넣은 옵션은 AI 광고(0번)가 광고한 날에도 60번 줄. 옵션 이름은 '12M, 1개, 화이트'
{
  const { computeLedger: CL } = await import('../../extension/lib/ledger.js');
  const C0 = '0. 소량 재고 및 광고 안 도는 것들', C60 = '60. 문풍지_251%_261006', P = 'DUGN 자국안남는 프리미엄 창문 현관 방풍 단열 바람막이 틈새막이 두께조절 문풍지 12M';
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: 0, impressions: 1, clicks: 0, ad_orders: 0 });
  const s = (id, color, q) => ({ option_id: id, option_name: `${P}, 1개, ${color}`, product_name: P, product_id: '15900', quantity: q, revenue: q * 9000 });
  const d = { legacy: {}, imports: [], expenses: [], traffic: [], excludes: {}, relinks: [], campaignOptions: {}, ignore: { ids: [], words: [] },
    options: [{ option_id: '96101960075', product_name: `${P}, 1개, 화이트`, campaign: C60, source: 'adreport' }, { option_id: '96101960076', product_name: '-', campaign: C60, source: 'manual', manual: true }, { option_id: '96101960077', product_name: '-', campaign: C60, source: 'wing-link', manual: true }],
    margins: [{ option_id: '96101960076', effective_from: '', margin: 3000 }],
    ads: { '2026-10-03': { [C0]: ad(C0, 4000) }, '2026-10-07': { [C0]: ad(C0, 4000), [C60]: ad(C60, 2000) } },
    adrows: { '2026-10-03': [{ campaign: C0, option_id: '96101960076', spend: 500 }, { campaign: C0, option_id: 'Q1' }, { campaign: C0, option_id: 'Q2' }] },
    sales: { '2026-10-03': { '96101960076': s('96101960076', '블랙', 4) }, '2026-10-07': { '96101960075': s('96101960075', '화이트', 2), '96101960076': s('96101960076', '블랙', 1), '96101960077': s('96101960077', '그레이', 3) } } };
  const ca = S.catchAllCampaigns(d); assert.ok(!ca.has(C60)); assert.ok(ca.has(C0));
  const led = CL(d, '2026-10-01', '2026-10-07'); const row = (n) => led.campaigns.find((c) => c.campaign === n);
  assert.equal(row(C60).days['2026-10-03'].actual_qty, 4); assert.equal(row(C60).days['2026-10-03'].margin_total, 12000);   // 0번이 광고한 날의 판매도 60번 (직접 넣은 옵션)
  assert.equal(row(C60).days['2026-10-07'].actual_qty, 6);
  assert.equal(S.optionLabel(`${P}, 1개, 화이트`, P), '1개, 화이트'); assert.equal(S.optionLabel(`${P}, 1개, 그레이`), '1개, 그레이'); assert.equal(S.optionLabel('-'), '');
  console.log('one-product campaign is not catch-all, hand-picked options stay, option labels: all checks passed');
}

// 광고 보고서에만 찍힌 옵션(쿠팡이 같은 상품의 다른 옵션ID 로 광고를 내보낸 것)은 캠페인 옵션으로 넣지 않는다. 옵션 이름은 판매 리포트 이름으로 통일
{
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: 0, impressions: 1, clicks: 0, ad_orders: 0 });
  const C59 = '59. 타이머_242%_261005';
  const d = { options: [{ option_id: '94602334086', product_name: 'DUGNSTUDIO 디지털 주방 쿠킹 …', campaign: C59, sort_order: 1 }], margins: [], legacy: {}, imports: [], expenses: [], traffic: [], excludes: {}, campaignOptions: {},
    ads: { '2026-10-06': { [C59]: ad(C59, 5000) } },
    adrows: { '2026-10-06': [{ campaign: C59, option_id: '94602334086', spend: 4000 }, { campaign: C59, option_id: '94844384426', spend: 100 }] },
    sales: { '2026-10-06': { '94602334086': { option_id: '94602334086', option_name: 'DUGNSTUDIO 타이머, 1개, 화이트', product_name: 'DUGNSTUDIO 타이머', quantity: 3, revenue: 1 } } } };
  assert.deepEqual(S.autoAddOptions(d), []);
  assert.equal(S.normalizeOptionNames(d), 1); assert.equal(d.options[0].product_name, 'DUGNSTUDIO 타이머, 1개, 화이트');
  console.log('no auto-add from ad report rows, option names normalized: all checks passed');
}

// 광고센터 목록: 추가만 하는 경우(새 캠페인)는 '안전' → 바로 반영, 빠지는 옵션이 있으면 확인 대기
{
  const C0 = '0. AI', C61 = '61. 새 캠페인';
  const d = { options: [{ option_id: 'A', campaign: C0, source: 'adreport' }, { option_id: 'K', campaign: '59. 타이머', source: 'excel' }, { option_id: 'X', campaign: '59. 타이머', source: 'excel' }], margins: [], sales: {}, adrows: {}, ads: {}, campaignOptions: {},
    pendingCampaignOptions: { [C61]: { at: '2026-10-08', options: [{ option_id: 'A' }, { option_id: 'N' }] }, '59. 타이머': { at: '2026-10-08', options: [{ option_id: 'K' }] } } };
  assert.deepEqual(S.pendingImpact(d, C61), { adds: 1, moves: 1, removals: 0, safe: true });   // 0번(AI)에서 옮겨 오고 하나 추가 → 바로 반영
  assert.deepEqual(S.pendingImpact(d, '59. 타이머'), { adds: 0, moves: 0, removals: 1, safe: false });   // X 가 빠짐 → 확인 필요
  console.log('pending impact (auto-apply only when nothing is removed): all checks passed');
}

// 노란 줄 정리: 자동으로 들어간 마진 없는 옵션만 지운다 (엑셀·직접 넣은 것·광고센터 목록에 있는 것·마진 있는 것은 그대로)
{
  const C56 = '56. 자석 커튼 홀더_250%_261005';
  const d = { options: [{ option_id: '95759091932', campaign: C56, source: 'excel' }, { option_id: '93877161249', campaign: C56, source: 'adreport' }, { option_id: '95960002749', campaign: C56, source: 'restored' },
      { option_id: 'M', campaign: C56, source: 'wing-link', manual: true }, { option_id: 'L', campaign: C56, source: 'adcenter' }, { option_id: 'P', campaign: C56, source: 'adreport' }],
    margins: [{ option_id: 'P', effective_from: '', margin: 100 }], campaignOptions: { [C56]: { at: '2026-10-07', options: [{ option_id: 'L' }] } } };
  assert.deepEqual(S.removeAutoNoMargin(d).map((x) => x.option_id), ['93877161249', '95960002749']);
  assert.deepEqual(d.options.map((o) => o.option_id), ['95759091932', 'M', 'L', 'P']);
  console.log('remove auto-added no-margin options: all checks passed');
}

// 실시간 ROAS: 캠페인에 연결된 옵션의 등록상품ID 로 오늘 판매를 모아 광고비와 비교. 남의 브랜드 판매는 빼고, 직전 기록과의 차이도
{
  const RT = await import('../../extension/lib/realtime.js');
  const C = '61. 양털 슬리퍼', C2 = '63. 패딩 조끼';
  const d = { brands: ['DUGN'], options: [{ option_id: 'G1', campaign: C }, { option_id: 'V1', campaign: C2 }], margins: [{ option_id: 'G1', effective_from: '', margin: 5000 }, { option_id: 'W1', effective_from: '', margin: 4000 }],
    sales: { '2026-10-30': { G1: { option_id: 'G1', product_id: '777', option_name: 'DUGN 슬리퍼, 240', product_name: 'DUGN 슬리퍼', quantity: 1 } } }, ads: {}, adrows: {} };
  const sales = [{ option_id: 'W1', product_id: '777', option_name: 'DUGN 슬리퍼, 250', product_name: 'DUGN 슬리퍼', quantity: 3, revenue: 60000 },   // 같은 등록상품의 다른 옵션(윙)
    { option_id: 'G1', product_id: '777', option_name: 'DUGN 슬리퍼, 240', product_name: 'DUGN 슬리퍼', quantity: 2, revenue: 40000 },
    { option_id: 'X9', product_id: '888', option_name: '남의 보냉가방', product_name: '남의 보냉가방', quantity: 5, revenue: 99000 }];
  const ads = [{ campaign: C, spend: 20000, ad_revenue: 40000, ad_orders: 2 }, { campaign: C2, spend: 5000, ad_revenue: 0 }];
  const at = new Date(2026, 10, 2, 14, 2);
  const snap = RT.computeSnapshot(d, sales, ads, at);
  assert.equal(snap.camps[C].revenue, 100000); assert.equal(snap.camps[C].qty, 5); assert.equal(snap.camps[C].roas, 5); assert.equal(snap.camps[C].ad_roas, 2);
  assert.equal(snap.camps[C].margin, 3 * 4000 + 2 * 5000); assert.equal(snap.camps[C].profit, 22000 - 22000);
  assert.equal(snap.camps[C2].revenue, 0); assert.equal(snap.camps[C2].products, 0);
  assert.equal(snap.total.revenue, 100000); assert.equal(snap.total.spend, 25000); assert.equal(snap.total.roas, 4);   // 남의 상품 99,000 은 뺌
  const prev = { ...snap, at: at.getTime() - 3600000, hour: 13, total: { ...snap.total, spend: 15000, revenue: 60000, profit: 0 } };
  const dl = RT.deltaOf(snap, prev); assert.equal(dl.spend, 10000); assert.equal(dl.revenue, 40000); assert.equal(dl.roas, 4); assert.equal(dl.minutes, 60);
  assert.ok(/14시 실시간/.test(RT.summaryText(snap, prev)));
  const st = RT.addSnapshot(RT.addSnapshot({}, prev), snap); assert.equal(st[snap.date].length, 2);
  // 광고센터 표의 '오늘 누적광고비' 칸 (화면 기간이 최근 7일이어도 오늘 쓴 돈)
  const recs = [{ '캠페인 이름': C, '오늘 누적광고비': '12,000', '집행 광고비': '210,000', '광고 전환 매출': '500,000', '노출수': '1,000', '클릭수': '20' }];
  const ta = RT.todayAdsRows(recs, normalizeAds, '2026-11-03', false); assert.equal(ta.how, '오늘 누적광고비'); assert.deepEqual(ta.rows.map((x) => [x.campaign, x.spend, x.revenueKnown]), [[C, 12000, false]]);
  assert.equal(RT.todayAdsRows([{ '캠페인 이름': C, '집행 광고비': '5,000' }], normalizeAds, '2026-11-03', false).rows, null);
  assert.equal(normalizeAds(recs, '2026-11-02')[0].spend, 210000);   // 매일 수집(장부)은 '오늘 누적광고비' 가 아니라 집행 광고비
  // 누적 광고비는 줄 수 없다: 16시에 캠페인 하나가 덜 읽혀도(빠짐·작게 읽힘) 이전 값으로 채운다
  {
    const s15 = RT.computeSnapshot(d, sales, [{ campaign: C, spend: 20000 }, { campaign: C2, spend: 5000 }], new Date(2026, 10, 2, 15, 2));
    const s16raw = RT.computeSnapshot(d, sales, [{ campaign: C, spend: 8000 }], new Date(2026, 10, 2, 16, 2));   // C 작게, C2 빠짐
    assert.equal(s16raw.total.spend, 8000);
    const s16 = RT.carryForward(s16raw, [s15]);
    assert.equal(s16.camps[C].spend, 20000); assert.equal(s16.camps[C2].spend, 5000); assert.equal(s16.total.spend, 25000); assert.equal(s16.carried, 2);
    assert.equal(s16.total.profit, s16.total.margin - 25000 * RT.VAT);
    const s17 = RT.computeSnapshot(d, sales, [{ campaign: C, spend: 26000 }, { campaign: C2, spend: 6000 }], new Date(2026, 10, 2, 17, 2));
    assert.equal(RT.carryForward(s17, [s15, s16]).carried, undefined);   // 정상 시각은 그대로
    const fixed = RT.fixDay([s17, s16raw, s15]); assert.deepEqual(fixed.map((x) => x.total.spend), [25000, 25000, 32000]);
    assert.ok(fixed.every((x, i) => !i || x.total.spend >= fixed[i - 1].total.spend));
  }
  console.log('realtime roas snapshot: all checks passed');
}

// 자동 백업: 조각으로 나눠 쓴 gzip JSON 이 한꺼번에 만든 것과 같은 내용이어야 한다
{
  const G = await import('../../extension/lib/gz.js');
  const adrows = { '2026-11-01': [{ campaign: 'A', spend: 1 }], '2026-11-02': [{ campaign: 'B', spend: 2, x: undefined }] }; Object.defineProperty(adrows, '__v', { value: 3, enumerable: false });
  const obj = { sales: { '2026-11-01': { 1: { option_id: '1', quantity: 2 } } }, ads: {}, adrows, options: [{ option_id: '1' }], skip: undefined, __backupAt: 'now', name: '한글 "따옴표"' };
  const { bytes, rawLen } = await G.gzipJsonStream(obj, ['sales', 'ads', 'adrows']);
  assert.ok(G.isGzip(bytes)); const back = await G.readBackup(bytes.buffer);
  assert.deepEqual(back, JSON.parse(JSON.stringify(obj))); assert.equal(rawLen, new TextEncoder().encode(JSON.stringify(obj)).length);
  console.log('streamed gzip backup: all checks passed');
}

// 캠페인 합치기: 실수로 67번으로 만들어 며칠 돌린 캠페인을 69번으로. 같은 날 둘 다 있으면 더하고, 뒤에 67 이름으로 들어와도 69 로
{
  const A = '67. 크리스마스 벨벳 리본_312%_261107', B = '69. 크리스마스 벨벳 리본_312%_261107';
  const ad = (c, spend, o = {}) => ({ campaign: c, spend, ad_revenue: spend * 3, impressions: 100, clicks: 10, ad_orders: 2, target_roas: 3.12, budget: 30000, ...o });
  const d = { options: [{ option_id: 'R1', campaign: A }, { option_id: 'R2', campaign: B }], margins: [], sales: {}, legacy: {},
    ads: { '2026-11-07': { [A]: ad(A, 1000) }, '2026-11-08': { [A]: ad(A, 2000) , [B]: ad(B, 500, { budget: 50000 }) }, '2026-11-09': { [B]: ad(B, 3000) } },
    adrows: { '2026-11-07': [{ date: '2026-11-07', campaign: A, option_id: 'R1', spend: 1000 }] }, campaignOptions: { [A]: { at: '2026-11-07', options: [{ option_id: 'R1' }] }, [B]: { at: '2026-11-09', options: [{ option_id: 'R2' }] } },
    excludes: { [A]: [{ keyword: '리본끈' }] }, traffic: [{ id: 't1', campaign: A, start: '2026-11-07', slots: 1 }], relinks: [] };
  const u = S.campaignUsage(d, A); assert.equal(u.adsDays, 2); assert.equal(u.adrows, 1); assert.equal(u.options, 1); assert.equal(u.spend, 3000);
  S.mergeCampaign(d, A, B);
  assert.ok(!Object.values(d.ads).some((day) => day[A])); assert.equal(d.ads['2026-11-07'][B].spend, 1000); assert.equal(d.ads['2026-11-07'][B].campaign, B);
  assert.equal(d.ads['2026-11-08'][B].spend, 2500); assert.equal(d.ads['2026-11-08'][B].budget, 50000); assert.equal(d.ads['2026-11-08'][B].clicks, 20);
  assert.equal(d.adrows['2026-11-07'][0].campaign, B); assert.deepEqual(d.options.map((o) => o.campaign), [B, B]);
  assert.ok(!d.campaignOptions[A]); assert.deepEqual(d.campaignOptions[B].options.map((x) => x.option_id).sort(), ['R1', 'R2']);
  assert.equal(d.excludes[B][0].keyword, '리본끈'); assert.equal(d.traffic[0].campaign, B); assert.ok(!S.campaigns(d).includes(A));
  S.upsertAds(d, [ad(A, 700, { date: '2026-11-06' })]); assert.equal(d.ads['2026-11-06'][B].spend, 700);   // 뒤에 옛 이름으로 들어와도
  S.upsertAdRows(d, [{ date: '2026-11-06', campaign: A, option_id: 'R1', keyword: 'x', spend: 5 }]); assert.equal(d.adrows['2026-11-06'][0].campaign, B);
  const led = computeLedger(d, '2026-11-06', '2026-11-09'); assert.ok(!led.campaigns.find((c) => c.campaign === A));
  assert.throws(() => S.mergeCampaign(d, B, B));
  console.log('merge campaigns: all checks passed');
}

// 실시간 ROAS: 받은 뒤에 마진을 넣어도(리본) 저장된 원본으로 다시 계산되어 순이익에 반영된다
{
  const RT = await import('../../extension/lib/realtime.js');
  const C = '69. 크리스마스 벨벳 리본'; const d = { brands: ['DUGN'], options: [{ option_id: 'RB1', campaign: C }], margins: [], sales: {}, ads: {}, adrows: {} };
  const sales = [{ option_id: 'RB1', product_id: '9', option_name: 'DUGN 벨벳 리본, 레드', product_name: 'DUGN 벨벳 리본', quantity: 4, revenue: 40000 }];
  const snap = RT.computeSnapshot(d, sales, [{ campaign: C, spend: 10000, revenueKnown: false }], new Date(2026, 10, 10, 15, 2));
  assert.equal(snap.total.margin, 0); assert.equal(snap.total.noMarginQty, 4);
  d.margins.push({ option_id: 'RB1', effective_from: '', margin: 3000 });   // 나중에 마진 입력
  const [re] = RT.recomputeDay(d, [snap]); assert.equal(re.total.margin, 12000); assert.equal(re.camps[C].profit, 12000 - 11000); assert.equal(re.total.noMarginQty, 0);
  const st = RT.addSnapshot({ '2026-11-01': [{ ...snap, date: '2026-11-01' }], '2026-11-02': [{ ...snap, date: '2026-11-02' }], '2026-11-03': [{ ...snap, date: '2026-11-03' }] }, snap);
  assert.ok(!st['2026-11-01'][0].raw && st['2026-11-10'][0].raw);   // 원본은 최근 3일만
  console.log('realtime recompute with new margins: all checks passed');
}

// 실시간 ROAS: 마진을 넣지 않은 같은 상품 옵션(다른 색상)은 같은 등록상품 옵션의 마진으로 추정
{
  const RT = await import('../../extension/lib/realtime.js');
  const C = '69. 리본'; const d = { brands: [], options: [{ option_id: 'RB1', campaign: C }], margins: [{ option_id: 'RB1', effective_from: '', margin: 3000 }], sales: { '2026-11-01': { RB1: { option_id: 'RB1', product_id: '9', quantity: 1 } } }, ads: {}, adrows: {} };
  const sales = [{ option_id: 'RB2', product_id: '9', option_name: '리본, 골드', product_name: '리본', quantity: 5, revenue: 50000 }];
  const snap = RT.computeSnapshot(d, sales, [{ campaign: C, spend: 10000 }], new Date(2026, 10, 10, 20, 2));
  assert.equal(snap.camps[C].margin, 15000); assert.equal(snap.camps[C].estQty, 5); assert.equal(snap.camps[C].noMarginQty, 0); assert.equal(snap.total.estQty, 5);
  console.log('realtime margin estimate from same product: all checks passed');
}

// 가벼운 읽기(팝업용): 광고 보고서 줄은 읽지 않고, 그 값으로는 저장할 수 없다
{
  await S.replaceAll({ options: [], sales: { '2026-11-01': {} }, ads: { '2026-11-02': {} }, adrows: { '2026-11-01': [{ campaign: 'A' }] } });
  const L = await S.loadLight(); assert.ok(!L.adrows || !Object.keys(L.adrows).length); assert.deepEqual(S.dates(L), ['2026-11-01', '2026-11-02']);
  await assert.rejects(() => S.save(L));
  console.log('light load for popup: all checks passed');
}

// 광고 보고서 행 월별 저장: 한 덩어리(ccadrows) → ccadrows@YYYY-MM 로 옮기고, 너무 큰 예전 덩어리는 읽지 않으며, 바뀐 달만 다시 쓴다
{
  const memKeys = () => Object.keys(globalThis.chrome.storage.local.__mem || {});
  const st = globalThis.chrome.storage.local;
  await S.replaceAll({ options: [], sales: {}, ads: {}, adrows: { '2026-10-30': [{ campaign: 'A', spend: 1 }], '2026-11-02': [{ campaign: 'B', spend: 2 }] } });
  const g = async (k) => (await st.get(k))[k];
  assert.deepEqual(await g('ccadrowsMonths'), ['2026-10', '2026-11']); assert.ok((await g('ccadrows@2026-10'))['2026-10-30']); assert.equal(await g('ccadrows'), undefined);
  // 예전 형식 → 옮김 (새로 읽게 캐시를 비우려고 모듈을 새로 불러온다)
  await st.remove(['ccadrowsMonths', 'ccadrows@2026-10', 'ccadrows@2026-11']); await st.set({ ccadrows: { '2026-09-01': [{ campaign: 'C', spend: 3 }] } });
  const S2 = await import('../../extension/lib/store.js?fresh=1'); const d2 = await S2.load();
  assert.equal(d2.adrows['2026-09-01'][0].campaign, 'C'); assert.deepEqual(await g('ccadrowsMonths'), ['2026-09']); assert.equal(await g('ccadrows'), undefined);
  // 바뀐 달만 다시 쓴다
  let writes = []; const set0 = st.set; st.set = async (o) => { writes.push(...Object.keys(o)); return set0(o); };
  S2.upsertAdRows(d2, [{ date: '2026-11-05', campaign: 'D', keyword: 'k', option_id: '1', spend: 4 }]); await S2.save(d2);
  assert.ok(writes.includes('ccadrows@2026-11') && !writes.includes('ccadrows@2026-09')); st.set = set0;
  // 너무 큰 예전 덩어리는 읽지 않는다
  await st.remove(['ccadrowsMonths', 'ccadrows@2026-09', 'ccadrows@2026-11']); await st.set({ ccadrows: { big: [] } });
  const gb = st.getBytesInUse; st.getBytesInUse = async () => S2.OLD_ADROWS_LIMIT + 1;
  const S3 = await import('../../extension/lib/store.js?fresh=2'); const d3 = await S3.load();
  assert.deepEqual(Object.keys(d3.adrows), []); assert.ok(S3.adrowsTooBig > 0); st.getBytesInUse = gb;
  await S3.dropOldAdrows(); assert.equal(await g('ccadrows'), undefined);
  console.log('month-split ad report storage: all checks passed');
}

// 똑딱이 담요: 52번 캠페인의 옵션 5개를 11/19 부터 새 70번 캠페인으로 옮김 → 장부는 18일까지 52번, 19일부터 70번. 실시간 ROAS 는 매출을 두 캠페인에 두 번 넣지 않는다
{
  const C52 = '52. 똑딱이 담요_300%_260915', C70 = '70. 똑딱이 담요_300%_261119';
  const ad = (c) => ({ campaign: c, spend: 10000, ad_revenue: 30000, impressions: 100, clicks: 10, ad_orders: 2 });
  const sale = (oid, q) => ({ option_id: oid, option_name: 'DUGN 담요, 블루', product_name: 'DUGN 담요', product_id: '777', quantity: q, revenue: q * 20000 });
  const row = (date, c, oid) => ({ date, campaign: c, option_id: oid, keyword: 'k', spend: 5000, impressions: 50, clicks: 5, orders14: 1, qty14: 1, revenue14: 20000 });
  const d = { options: [{ option_id: 'X', campaign: C70 }, { option_id: 'Y', campaign: C52 }], margins: [{ option_id: 'X', effective_from: '', margin: 6868 }, { option_id: 'Y', effective_from: '', margin: 6868 }], legacy: {},
    ads: { '2026-11-16': { [C52]: ad(C52) }, '2026-11-17': { [C52]: ad(C52) }, '2026-11-18': { [C52]: ad(C52) }, '2026-11-19': { [C52]: ad(C52), [C70]: ad(C70) }, '2026-11-20': { [C52]: ad(C52), [C70]: ad(C70) } },
    adrows: { '2026-11-17': [row('2026-11-17', C52, 'X'), row('2026-11-17', C52, 'Y')], '2026-11-18': [row('2026-11-18', C52, 'X')], '2026-11-19': [row('2026-11-19', C70, 'X'), row('2026-11-19', C52, 'Y')], '2026-11-20': [row('2026-11-20', C70, 'X')] },
    sales: Object.fromEntries(['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20'].map((dt) => [dt, { X: sale('X', 3), Y: sale('Y', 1) }])) };
  const led = computeLedger(d, '2026-11-16', '2026-11-20'); const q = (c, dt) => led.campaigns.find((x) => x.campaign === c)?.days[dt]?.actual_qty || 0;
  for (const dt of ['2026-11-16', '2026-11-17', '2026-11-18']) { assert.equal(q(C52, dt), 4, dt); assert.equal(q(C70, dt), 0, dt); }   // 옮기기 전: X(3)+Y(1) 모두 52번
  for (const dt of ['2026-11-19', '2026-11-20']) { assert.equal(q(C52, dt), 1, dt); assert.equal(q(C70, dt), 3, dt); }               // 옮긴 뒤: X 는 70번, Y 는 52번
  const RT = await import('../../extension/lib/realtime.js');
  const snap = RT.computeSnapshot({ ...d, brands: [] }, [sale('X', 3), sale('Y', 1), sale('Z', 2)], [ad(C52), ad(C70)], new Date(2026, 10, 20, 15, 2));
  assert.equal(snap.camps[C52].qty, 1); assert.equal(snap.camps[C70].qty, 5);   // X(3)→70, Y(1)→52, 연결 안 된 같은 상품 Z(2)는 한 곳(70)에만 — 두 캠페인에 두 번 잡히지 않음
  assert.equal(snap.total.qty, 6);
  console.log('options moved to a new campaign mid-way: all checks passed');
}

// 로켓그로스 재고: 표 읽기(창고별 여러 줄은 합침) → 하루 판매(로켓그로스만, 7일·30일 중 큰 값) → 남은 일수·품절 예상일·발주 추천
{
  const INV = await import('../../extension/lib/inventory.js');
  const recs = [
    { '등록상품ID': '777', '옵션ID': '96000000001', '상품명': 'DUGN 담요', '옵션명': '블루', '판매가능재고': '30', '입고예정수량': '0', '출고불가재고': '5' },
    { '등록상품ID': '777', '옵션ID': '96000000001', '상품명': 'DUGN 담요', '옵션명': '블루', '판매가능재고': '10', '입고예정수량': '20', '출고불가재고': '0' },
    { '등록상품ID': '777', '옵션ID': '96000000002', '상품명': 'DUGN 담요', '옵션명': '레드', '판매가능재고': '0', '입고예정수량': '', '출고불가재고': '' },
    { '등록상품ID': '888', '옵션ID': '96000000003', '상품명': 'DUGN 조끼', '옵션명': 'L', '판매가능재고': '500', '입고예정수량': '', '출고불가재고': '' },
  ];
  assert.ok(INV.isInventoryTable(Object.keys(recs[0])));
  const rows = INV.normalizeInventory(recs); const b = rows.find((x) => x.option_id === '96000000001');
  assert.equal(rows.length, 3); assert.equal(b.stock, 40); assert.equal(b.inbound, 20); assert.equal(b.product_id, '777');   // 출고불가 재고는 세지 않음
  // 새 재고현황 화면: 옵션ID 칸 없음, '재고상태' 한 칸에 판매가능·입고중이 함께 → 옵션명으로 옵션을 찾고 숫자를 뽑는다
  const nrec = [
    { '': '', '상품정보': 'DUGN 양면 극세사 망토 똑딱이 담요 대형 고급형 중량UP, 1개 블루 SKU 123', '최근 판매량': '어제 13 매출 (원) 244,400', '재고상태': '판매가능 70일+ 1,061 입고중 0 입고권장 재고 양호', '판매가 (원)': '18,800' },
    { '': '', '상품정보': 'DUGN 양면 극세사 망토 똑딱이 담요 대형 고급형 중량UP, 1개 블루그레이', '최근 판매량': '어제 2', '재고상태': '판매가능 12 입고중 30', '판매가 (원)': '18,800' },
    { '': '', '상품정보': '모르는 상품', '최근 판매량': '', '재고상태': '판매가능 5', '판매가 (원)': '' },
  ];
  const names = [{ option_id: '91000000001', name: 'DUGN 양면 극세사 망토 똑딱이 담요 대형 고급형 중량UP, 1개 블루' }, { option_id: '91000000002', name: 'DUGN 양면 극세사 망토 똑딱이 담요 대형 고급형 중량UP, 1개 블루그레이' }];
  const nr = INV.normalizeInventory(nrec, { names }); const n1 = nr.find((x) => x.option_id === '91000000001'), n2 = nr.find((x) => x.option_id === '91000000002');
  assert.equal(nr.length, 2); assert.equal(n1.stock, 1061); assert.equal(n1.inbound, 0); assert.equal(n2.stock, 12); assert.equal(n2.inbound, 30);
  assert.equal(INV.normalizeInventory([{ '상품정보': 'X 옵션ID 92000000009', '재고상태': '판매가능 7일 40 입고예정 3' }])[0].stock, 40);
  // 판매 기록 옵션명이 옵션값만('1개 블루')이면 상품명+옵션명으로, 칸 앞에 배지 글자가 붙어도 찾는다. 못 찾은 줄은 unmatched 로 알려 준다
  const n3 = INV.normalizeInventory([{ '상품정보': '로켓그로스 DUGN 조끼 남성 겨울, L 그레이', '재고상태': '판매가능 9' }, { '상품정보': '없는 상품 이름입니다', '재고상태': '판매가능 1' }], { names: [{ option_id: '93000000001', name: ['L 그레이', 'DUGN 조끼 남성 겨울 L 그레이'] }] });
  assert.equal(n3.length, 1); assert.equal(n3[0].stock, 9); assert.equal(n3.unmatched.length, 1);
  // 상품정보 칸 속 이름표 없는 숫자: 등록상품ID · 옵션ID · SKU ID → 이름 맞추기보다 먼저 (이름이 같은 다른 옵션으로 잘못 붙지 않게)
  const n4 = INV.normalizeInventory([
    { '상품정보': 'DUGN 바람막이 문풍지 12M, 1개 그레이 16394947286 96101960077 81036452 아이템위너 배지', '재고상태': '판매가능 710 입고중 0' },
    { '상품정보': 'DUGN 바람막이 문풍지 12M, 1개 화이트 16394947286 96101960075 81036451', '재고상태': '판매가능 804' },
  ], { names: [{ option_id: '96101960072', name: 'DUGN 바람막이 문풍지 12M, 1개 그레이' }] });
  assert.deepEqual(n4.map((x) => x.option_id), ['96101960077', '96101960075']); assert.equal(n4[0].product_id, '16394947286'); assert.equal(n4[0].product_name, 'DUGN 바람막이 문풍지 12M, 1개 그레이'); assert.equal(n4[1].stock, 804);
  const sales = {}; const T = '2026-11-21';
  for (let i = 1; i <= 30; i++) { const dt = new Date(2026, 10, 21 - i); const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    sales[iso] = { '96000000001': { option_id: '96000000001', quantity: i <= 7 ? 4 : 1, sales_type: '로켓그로스' }, '96000000002': { option_id: '96000000002', quantity: 1, sales_type: '로켓그로스' }, W: { option_id: '96000000003', quantity: 9, sales_type: '판매자배송' } }; }
  const d = { sales, inventory: { [T]: Object.fromEntries(rows.map((r) => [r.option_id, r])) }, invSettings: { leadDays: 10, coverDays: 30, safetyDays: 7, alertDays: 14 } };
  const f = INV.inventoryForecast(d, T); const blue = f.rows.find((x) => x.option_id === '96000000001'), red = f.rows.find((x) => x.option_id === '96000000002'), vest = f.rows.find((x) => x.option_id === '96000000003');
  assert.equal(blue.r7, 4); assert.equal(blue.rate, 4); assert.equal(blue.daysLeft, 10); assert.equal(blue.level, 'danger');   // 40개 ÷ 하루 4개 = 10일 (입고까지 10일 이하 → 위험)
  assert.equal(blue.stockoutDate, '2026-12-01'); assert.equal(blue.reorder, 4 * 47 - 40 - 20);   // 4 × (10+30+7) − 재고 40 − 입고 예정 20
  assert.equal(INV.inventoryForecast(d, T, { useInbound: false }).rows.find((x) => x.option_id === '96000000001').reorder, 4 * 47 - 40);   // '윙 입고 예정 빼기' 를 끄면 빼지 않음
  assert.equal(red.level, 'out'); assert.equal(vest.level, 'idle'); assert.equal(vest.rate, 0);   // 판매자배송 판매는 창고 재고 속도에 넣지 않음
  assert.deepEqual(f.rows.map((x) => x.level), ['out', 'danger', 'idle']);
  console.log('rocket growth inventory forecast: all checks passed');
}

// 재고: 상품마다 입고 소요일, 시즌 종료일(그 뒤 팔릴 양은 주문 안 함), 상품별 묶기
{
  const INV = await import('../../extension/lib/inventory.js');
  const T = '2026-11-21'; const sales = {};
  for (let i = 1; i <= 30; i++) { const dt = new Date(2026, 10, 21 - i); const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    sales[iso] = { R1: { option_id: 'R1', quantity: 10, sales_type: '로켓그로스' }, R2: { option_id: 'R2', quantity: 5, sales_type: '로켓그로스' }, B1: { option_id: 'B1', quantity: 2, sales_type: '로켓그로스' } }; }
  const inv = { R1: { option_id: 'R1', product_id: 'RIB', product_name: 'DUGN 리본', option_name: '레드', stock: 100, inbound: 0 }, R2: { option_id: 'R2', product_id: 'RIB', product_name: 'DUGN 리본', option_name: '골드', stock: 20, inbound: 0 }, B1: { option_id: 'B1', product_id: 'BLK', product_name: 'DUGN 담요', option_name: '블루', stock: 30, inbound: 0 } };
  const d = { sales, inventory: { [T]: inv }, invSettings: { leadDays: 10, coverDays: 30, safetyDays: 7, alertDays: 14 } };
  S.setInvProduct(d, 'BLK', { leadDays: 35 }); S.setInvProduct(d, 'RIB', { seasonEnd: '2026-12-25' });
  const f = INV.inventoryForecast(d, T); const r1 = f.rows.find((x) => x.option_id === 'R1'), r2 = f.rows.find((x) => x.option_id === 'R2'), b1 = f.rows.find((x) => x.option_id === 'B1');
  assert.equal(b1.lead, 35); assert.equal(b1.level, 'danger'); assert.equal(b1.reorder, 2 * (35 + 30 + 7) - 30);   // 입고 35일: 15일 남은 담요는 '위험', 72일치 주문
  assert.equal(r1.reorder, 10 * 34 - 100); assert.equal(r2.reorder, 5 * 34 - 20);   // 시즌 종료(12/25)까지 34일치만 (기본이면 47일치)
  const g = INV.groupByProduct(f.rows); const rib = g.find((x) => x.product_ids.includes('RIB'));
  assert.equal(rib.options.length, 2); assert.equal(rib.stock, 120); assert.equal(rib.reorder, 240 + 150); assert.equal(rib.rate, 15); assert.equal(rib.level, 'danger');
  const past = INV.inventoryForecast({ ...d, invProduct: { RIB: { seasonEnd: '2026-11-20' } } }, T).rows.find((x) => x.option_id === 'R1');
  assert.equal(past.seasonOver, true); assert.equal(past.reorder, 0);   // 시즌이 끝났으면 주문 추천 없음
  S.setInvProduct(d, 'BLK', { leadDays: '', seasonEnd: '' }); assert.ok(!d.invProduct.BLK);
  console.log('inventory per-product lead time and season end: all checks passed');
}

// 날짜로 나누기: 52번에 있던 담요 옵션을 11/19부터 70번으로 옮김. 52번 보고서에 그 옵션 기록이 없어도 11/18까지는 52번 줄
{
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: spend * 4, impressions: 100, clicks: 10, ad_orders: 1, target_roas: 5, budget: 10000, conversion: 0.1, ctr: 0.1 });
  const C52 = '52. 똑딱이 담요_300%_260915', C70 = '70. 똑딱이 담요_300%_261119';
  const d = { legacy: {}, imports: [], expenses: [], traffic: [], adrows: {}, excludes: {}, campaignOptions: {}, ignore: { ids: [], words: [] }, zeroRoas: {}, margins: [{ option_id: 'K1', effective_from: '', margin: 3000 }, { option_id: 'K2', effective_from: '', margin: 3000 }],
    options: [{ option_id: 'K1', product_name: 'DUGN 담요 그레이', campaign: C70, sort_order: 1 }, { option_id: 'K2', product_name: 'DUGN 담요 아이보리', campaign: C52, sort_order: 2 }],
    ads: { '2026-11-17': { [C52]: ad(C52, 50000) }, '2026-11-18': { [C52]: ad(C52, 50000) }, '2026-11-19': { [C52]: ad(C52, 40000), [C70]: ad(C70, 10000) }, '2026-11-20': { [C52]: ad(C52, 40000), [C70]: ad(C70, 10000) } },
    sales: Object.fromEntries(['2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20'].map((x) => [x, { K1: { option_id: 'K1', quantity: 5, revenue: 100000 }, K2: { option_id: 'K2', quantity: 2, revenue: 40000 } }])) };
  const row = (led, n) => led.campaigns.find((c) => c.campaign === n);
  // 기록이 없으면(지금까지): 52번이 그날 광고비를 썼어도 K1 은 지금 연결된 70번 줄 — 화면에서 본 문제
  let led = computeLedger(d, '2026-11-17', '2026-11-20');
  assert.equal(row(led, C70).days['2026-11-17'].actual_qty, 5);
  assert.throws(() => S.setLinkHistory(d, [], C52, '2026-11-19'));
  assert.throws(() => S.setLinkHistory(d, ['K1'], '', '2026-11-19'));
  const r = S.setLinkHistory(d, ['K1'], C52, '2026-11-19'); assert.equal(r.until, '2026-11-18');
  led = computeLedger(d, '2026-11-17', '2026-11-20');
  assert.equal(row(led, C52).days['2026-11-17'].actual_qty, 7); assert.equal(row(led, C52).days['2026-11-18'].actual_qty, 7);   // 11/18까지 K1(5) + K2(2)
  assert.equal(row(led, C70).days['2026-11-17']?.actual_qty || 0, 0);
  assert.equal(row(led, C70).days['2026-11-19'].actual_qty, 5); assert.equal(row(led, C52).days['2026-11-19'].actual_qty, 2);   // 11/19부터 나뉨
  // 직접 넣은 옵션(manual)이어도 날짜 기록이 먼저
  d.options[0].manual = true; led = computeLedger(d, '2026-11-17', '2026-11-20'); assert.equal(row(led, C52).days['2026-11-18'].actual_qty, 7); delete d.options[0].manual;
  // 같은 캠페인으로 다시 저장하면 날짜만 바뀜
  S.setLinkHistory(d, ['K1'], C52, '2026-11-18'); assert.equal(d.linkHistory.K1.length, 1); assert.equal(d.linkHistory.K1[0].until, '2026-11-17');
  S.setLinkHistory(d, ['K1'], C52, '2026-11-19');
  assert.deepEqual(S.linkHistoryList(d).map((x) => [x.option_id, x.campaign, x.until, x.linked]), [['K1', C52, '2026-11-18', C70]]);
  // 원인 보기: 52번에서 K1 도 보인다
  assert.ok(S.campaignSalesDiag(d, C52, '2026-11-17', '2026-11-20', led.attribution).some((x) => x.option_id === 'K1'));
  // 캠페인 합치기: 기록 안 캠페인 이름도 바뀜
  S.mergeCampaign(d, C52, '52. 담요 새이름'); assert.equal(d.linkHistory.K1[0].campaign, '52. 담요 새이름');
  assert.equal(S.clearLinkHistory(d, ['K1']), 1); assert.ok(!d.linkHistory.K1);
  console.log('date-based option move between campaigns: all checks passed');
}

// 재고: 윙 화면에서 못 읽은 로켓그로스 옵션은 '재고 미확인', 입고 예정은 참고만, 시즌/비시즌 구분, 등록상품ID 일괄 설정
{
  const INV = await import('../../extension/lib/inventory.js');
  const T = '2026-11-21'; const sales = {};
  for (let i = 1; i <= 30; i++) { const dt = new Date(2026, 10, 21 - i); const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
    sales[iso] = Object.fromEntries(['B1', 'B2', 'B8', 'B9'].map((o) => [o, { option_id: o, product_id: '15753767118', product_name: 'DUGN 똑딱이 담요', option_name: '1개 ' + o, quantity: o === 'B9' && i > 1 ? 0 : 2, sales_type: '로켓그로스' }]));
    sales[iso].X1 = { option_id: 'X1', product_id: '777', product_name: 'DUGN 조끼', option_name: 'L', quantity: 1, sales_type: '로켓그로스' };
    sales[iso].W1 = { option_id: 'W1', product_id: '888', product_name: 'DUGN 윙상품', option_name: 'L', quantity: 1, sales_type: '판매자배송' }; }
  sales['2026-08-01'] = { Z1: { option_id: 'Z1', product_id: '999', product_name: 'DUGN 옛 상품', option_name: 'M', quantity: 3, sales_type: '로켓그로스' } };
  // 재고 화면은 B1, B2 만 (등록상품ID 없이 읽힌 예전 줄 포함)
  const inv = { B1: { option_id: 'B1', product_id: '15753767118', product_name: 'DUGN 똑딱이 담요, 1개 B1', stock: 50, inbound: 500 }, B2: { option_id: 'B2', product_id: '', product_name: 'DUGN 똑딱이 담요, 1개 B2', stock: 10, inbound: 0 } };
  const d = { sales, inventory: { [T]: inv }, invSettings: { leadDays: 10, coverDays: 30, safetyDays: 7, alertDays: 14 } };
  let f = INV.inventoryForecast(d, T, { showMissing: true }); const by = (id) => f.rows.find((x) => x.option_id === id);
  assert.equal(by('B2').product_id, '15753767118');   // 판매 기록에서 등록상품ID 를 채움 → 같은 상품으로 묶임
  assert.equal(by('B8').level, 'out'); assert.equal(by('B8').outGuess, true); assert.equal(by('B8').reorder, 2 * 47);   // 하루 2개 팔리던 옵션이 목록에 없으면 품절로 봄
  assert.equal(by('B9').level, 'unknown'); assert.equal(by('B9').missing, true); assert.equal(by('B9').reorder, 0);   // 적게 팔린 옵션은 '재고 미확인' (showMissing 일 때만)
  assert.ok(by('B9')); assert.ok(by('X1'));   // 같은 상품이라 넣음 / 최근 30일 로켓그로스 판매라 넣음
  assert.ok(!by('W1')); assert.ok(!by('Z1'));  // 판매자배송만, 오래전 판매는 넣지 않음
  assert.equal(by('B1').reorder, 0);   // 입고 예정 500 이 충분해 추천 없음
  assert.equal(INV.inventoryForecast(d, T, { showMissing: true, useInbound: false }).rows.find((x) => x.option_id === 'B1').reorder, 2 * 47 - 50);
  const g = INV.groupByProduct(f.rows).find((x) => x.product_ids.includes('15753767118'));
  assert.equal(g.options.length, 4); assert.equal(g.missingCount, 1); assert.equal(g.level, 'out');   // 품절로 본 B8 이 상품 상태에 들어감, 미확인 B9 는 안 넣음
  // 시즌 구분과 일괄 설정
  assert.throws(() => S.setInvProducts(d, [], { season: 'season' }));
  assert.equal(S.setInvProducts(d, ['15753767118', ' 777 ', '777'], { seasonEnd: '2026-12-25' }), 2);
  f = INV.inventoryForecast(d, T, { showMissing: true });
  assert.ok(f.rows.filter((x) => x.product_id === '15753767118').every((x) => x.seasonType === 'season' && x.seasonEnd === '2026-12-25'));   // 등록상품의 모든 옵션 (미확인 옵션 포함)
  assert.equal(INV.inventoryForecast(d, T, { showMissing: true, useInbound: false }).rows.find((x) => x.option_id === 'B1').reorder, 2 * 34 - 50);   // 시즌 종료까지 34일치
  S.setInvProducts(d, ['15753767118'], { leadDays: 35 }); assert.deepEqual(d.invProduct['15753767118'], { leadDays: 35, seasonEnd: '2026-12-25', season: 'season' });   // 다른 칸은 그대로
  S.setInvProducts(d, ['777'], { season: 'year' }); f = INV.inventoryForecast(d, T, { showMissing: true });
  const x1 = f.rows.find((x) => x.option_id === 'X1'); assert.equal(x1.seasonType, 'year'); assert.equal(x1.seasonEnd, '');   // 비시즌이면 시즌 종료일 없음
  S.setInvProducts(d, ['777'], { season: '', seasonEnd: '' }); assert.ok(!d.invProduct['777']);
  assert.equal(INV.seasonTypeOf({ seasonEnd: '2026-12-25' }), 'season'); assert.equal(INV.seasonTypeOf({}), '');
  console.log('inventory missing options, season type, bulk by product ID: all checks passed');
}

// 재고 브랜드 확인: 이름 앞에 배지 글자가 붙어도 브랜드가 들어 있으면 내 것
{
  const loose = S.brandCheckerLoose({ brands: ['DUGN'] }), strict = S.brandChecker({ brands: ['DUGN'] });
  assert.equal(strict('로켓그로스 DUGN 담요'), false); assert.equal(loose('로켓그로스 DUGN 담요'), true);
  assert.equal(loose('아이템위너 dugnstudio 리본'), true); assert.equal(loose('남의 상품'), false); assert.equal(loose('', null), true);
  assert.equal(S.brandCheckerLoose({ brands: [] })('아무거나'), true);
  console.log('inventory loose brand check: all checks passed');
}

// 재고: 같은 날 나눠 읽은 재고 합치기, 옵션ID 가 다르게 읽힌 줄을 이름으로 맞추기, 옵션 이름표와 정렬
{
  const INV = await import('../../extension/lib/inventory.js');
  const T = '2026-11-21'; const d = { sales: {}, inventory: {} };
  S.setInventory(d, T, [{ option_id: 'A', stock: 1 }]); S.setInventory(d, T, [{ option_id: 'B', stock: 2 }], { merge: true }); S.setInventory(d, T, [{ option_id: 'A', stock: 5 }], { merge: true });
  assert.deepEqual(Object.values(d.inventory[T]).map((x) => [x.option_id, x.stock]), [['A', 5], ['B', 2]]);
  S.setInventory(d, T, [{ option_id: 'C', stock: 1 }]); assert.deepEqual(Object.keys(d.inventory[T]), ['C']);   // merge 없으면 바꿔 넣기
  const day = '2026-11-20';
  const s = (o, name) => ({ option_id: o, product_id: 'P', product_name: 'DUGN 담요', option_name: name, quantity: 2, sales_type: '로켓그로스' });
  const e = { sales: { [day]: { S2: s('S2', '2개 블루'), S12: s('S12', '12개 블루'), S3: s('S3', '1개 레드') } },
    inventory: { [T]: { X12: { option_id: 'X12', product_id: 'P', product_name: 'DUGN 담요, 12개 블루', stock: 40 }, S3: { option_id: 'S3', product_id: 'P', product_name: 'DUGN 담요, 1개 레드', stock: 9 } } } };
  const f = INV.inventoryForecast(e, T, { showMissing: true }); const by = (id) => f.rows.find((x) => x.option_id === id);
  assert.equal(by('S12').stock, 40); assert.equal(by('S12').inv_option_id, 'X12'); assert.ok(!by('X12'));   // 다른 ID 로 읽힌 '12개 블루' 를 판매 옵션 S12 로
  assert.ok(!by('S2').inv_option_id); assert.equal(by('S2').stock, 0);   // '2개 블루' 는 '12개 블루' 줄에 붙지 않는다 (목록에 없어 품절로 봄)
  assert.equal(by('S3').label, '1개 레드'); assert.equal(by('S3').stock, 9);
  assert.equal(INV.optionLabel({ product_name: 'DUGN 담요, 1개 블루' }, 'DUGN 담요'), '1개 블루');
  assert.equal(INV.optionLabel({ product_name: 'DUGN 담요 대형, 3개 그레이' }, ''), '3개 그레이');
  const names = ['10개 블루', '2개 블루', '1개 레드', '가방', '하늘'].map((label) => ({ label }));
  assert.deepEqual(INV.sortInventory(names, 'asc').map((x) => x.label), ['1개 레드', '2개 블루', '10개 블루', '가방', '하늘']);
  assert.deepEqual(INV.sortInventory(names, 'desc').map((x) => x.label), ['하늘', '가방', '10개 블루', '2개 블루', '1개 레드']);
  console.log('inventory merge, ID reconcile, labels and sorting: all checks passed');
}

// 재고 묶기: 옵션마다 등록상품ID 가 달라도 상품 이름이 같으면 한 상품 (패딩 조끼), 옵션 이름표는 상품명을 뗀 나머지
{
  const INV = await import('../../extension/lib/inventory.js');
  const T = '2026-11-21', day = '2026-11-20'; const NAME = 'DUGN 더따뜻한 프리미엄 남녀공용 기모 내피 경량 패딩 조끼';
  const v = (o, pid, opt) => ({ option_id: o, product_id: pid, product_name: NAME, option_name: `${NAME}, ${opt}`, quantity: 1, sales_type: '로켓그로스' });
  const d = { sales: { [day]: { V1: v('V1', '16437682321', '블랙, 공용 S'), V2: v('V2', '16443588146', '블랙, 공용 XL'), V3: v('V3', '16445327538', '그레이, 공용 M') } },
    inventory: { [T]: { V1: { option_id: 'V1', product_id: '16437682321', product_name: `로켓그로스 ${NAME}, 블랙, 공용 S`, stock: 30 }, N1: { option_id: 'N1', product_id: '1999', product_name: `${NAME}, 네이비, 공용 L`, stock: 5 } } },
    invProduct: { '16443588146': { leadDays: 25, seasonEnd: '', season: 'year' } } };
  const f = INV.inventoryForecast(d, T, { showMissing: true }); const gs = INV.groupByProduct(f.rows);
  assert.equal(gs.length, 1); const g = gs[0];
  assert.equal(g.options.length, 4); assert.equal(g.product_name, NAME); assert.equal(g.product_ids.length, 4);
  assert.deepEqual(INV.sortInventory(g.options, 'asc', (x) => x.label).map((x) => x.label), ['그레이, 공용 M', '네이비, 공용 L', '블랙, 공용 S', '블랙, 공용 XL']);
  assert.ok(f.rows.every((x) => x.lead === 25 && x.seasonType === 'year'));   // 등록상품ID 하나로 저장한 예전 설정도 상품 전체에
  S.setInvProducts(d, [g.key], { seasonEnd: '2027-02-28' }, { base: { [g.key]: g.ps } });
  assert.ok(INV.inventoryForecast(d, T, { showMissing: true }).rows.every((x) => x.seasonType === 'season' && x.seasonEnd === '2027-02-28' && x.lead === 25));   // 이름 열쇠로 저장하면 그게 먼저
  assert.equal(INV.optionLabel({ option_name: 'DUGN 담요, 1개 블루' }, 'DUGN 담요'), '1개 블루');
  assert.equal(INV.optionLabel({ option_name: '1개 블루' }, 'DUGN 담요'), '1개 블루');
  assert.equal(INV.baseProductName({ product_name: '로켓그로스 DUGN 리본, 레드' }), 'DUGN 리본');
  console.log('inventory grouping by product name across product IDs: all checks passed');
}

// 재고: 화면이 받은 데이터(JSON 줄) → 재고 줄. 재고 칸은 화면 숫자와 맞는 칸으로 고른다
{
  const INV = await import('../../extension/lib/inventory.js');
  const items = Array.from({ length: 6 }, (_, i) => ({ vendorItemId: 96000000001 + i, sellerProductId: '1600000000' + (i % 2), 'parent.productName': 'DUGN 조끼', vendorItemName: `옵션${i + 1}`, totalStock: 100 + i, orderableQuantity: 10 + i, inboundQuantity: 5, stockDays: 30 }));
  const screen = [{ option_id: '96000000001', stock: 10, inbound: 0 }, { option_id: '96000000002', stock: 11, inbound: 0 }, { option_id: '96000000003', stock: 12, inbound: 0 }];
  let m = INV.apiInventoryRows(items, screen);
  assert.equal(m.stockKey, 'orderableQuantity'); assert.match(m.stockHow, /3\/3/);   // totalStock 이 아니라 화면 숫자와 맞는 칸
  assert.equal(m.rows.length, 6); assert.equal(m.rows[5].stock, 15); assert.equal(m.rows[5].option_id, '96000000006'); assert.equal(m.rows[0].product_id, '16000000000'); assert.equal(m.rows[0].option_name, '옵션1');
  m = INV.apiInventoryRows(items, []);   // 맞춰 볼 화면 줄이 없으면 칸 이름 (판매 가능/주문 가능 재고 우선)
  assert.equal(m.stockKey, 'orderableQuantity'); assert.equal(m.inboundKey, 'inboundQuantity');
  assert.equal(INV.apiInventoryRows([], []), null); assert.equal(INV.apiInventoryRows([{ vendorItemId: 96000000001, name: 'x' }], []), null);
  console.log('inventory rows from page data: all checks passed');
}

// 경쟁사 매출 추정: 리뷰 증가 ÷ 리뷰 작성률 × 가격
{
  const C = await import('../../extension/lib/competitor.js');
  assert.throws(() => C.competitorId('그냥 글자')); assert.throws(() => C.competitorId('https://example.com/x'));
  assert.equal(C.competitorId('https://shop.coupang.com/A00123456?source=brandstore'), 'v:A00123456');
  assert.equal(C.competitorId('https://www.coupang.com/np/search?q=%EB%8B%B4%EC%9A%94'), 'q:담요');
  const d = { sales: {} };
  const a = C.addCompetitor(d, 'https://shop.coupang.com/A00123456', 'A사'); C.addCompetitor(d, 'https://shop.coupang.com/A00123456', 'A사 새이름'); assert.equal(d.competitors.length, 1); assert.equal(d.competitors[0].name, 'A사 새이름');
  const day = (n) => { const x = new Date(2026, 10, 7 + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  for (let i = 0; i <= 14; i++) C.setCompetitorSnapshot(d, a.id, day(i), [{ pid: '111', name: '담요', price: 20000, reviews: 1000 + i * 2 }, { pid: '222', name: '조끼', price: 30000, reviews: 50 + (i >= 7 ? 1 : 0) }, ...(i === 14 ? [{ pid: '333', name: '새 상품', price: 9000, reviews: 3 }] : [])]);
  const T = day(14);
  let e = C.estimateCompetitor(d, a.id, T);   // 기본 2%: 하루 리뷰 2개 → 하루 100개 → 월 3000개 × 2만원 = 6천만원
  assert.equal(e.ready, true); assert.equal(e.reliable, true); assert.equal(e.rate.rate, 0.02);
  const p1 = e.products.find((p) => p.pid === '111'); assert.equal(p1.reviewsPerDay, 2); assert.equal(Math.round(p1.estQtyDay), 100); assert.equal(Math.round(p1.estMonthRev), 60000000);
  const p2 = e.products.find((p) => p.pid === '222'); assert.equal(Math.round(p2.estMonthRev), Math.round(1 / 14 / 0.02 * 30 * 30000));
  assert.equal(e.products.find((p) => p.pid === '333').estMonthRev, null);   // 하루만 본 상품은 추정 없음
  assert.equal(e.products[0].pid, '111'); assert.equal(Math.round(e.totalMonthRev), Math.round(60000000 + p2.estMonthRev));
  // 내 스토어로 리뷰 작성률 맞추기: 내 판매 1000개에 리뷰 10개 → 1%
  const m = C.addCompetitor(d, 'https://shop.coupang.com/A00999999', '나', true);
  for (let i = 0; i <= 14; i++) { C.setCompetitorSnapshot(d, m.id, day(i), [{ pid: '900', name: '내 담요', price: 20000, reviews: 500 + Math.floor(i * 10 / 14) }]); if (i) d.sales[day(i)] = { X: { option_id: 'X', quantity: i === 14 ? 1000 - 13 * 71 : 71 } }; }
  const rr = C.reviewRate(d, T); assert.equal(rr.calibrated, true); assert.equal(Math.round(rr.rate * 1000) / 1000, 0.01);
  e = C.estimateCompetitor(d, a.id, T); assert.equal(Math.round(e.products.find((p) => p.pid === '111').estQtyDay), 200);   // 작성률 1% → 판매 2배
  C.removeCompetitor(d, a.id); assert.ok(!d.compSnaps[a.id]); assert.equal(d.competitors.length, 1);
  console.log('competitor revenue estimate: all checks passed');
}

// 경쟁사: 엑셀(CSV) 받기, 하루만 읽었으면 추정 없음
{
  const C = await import('../../extension/lib/competitor.js');
  const d = {}; const c = C.addCompetitor(d, 'https://shop.coupang.com/A00777777', 'B사');
  C.setCompetitorSnapshot(d, c.id, '2026-11-22', [{ pid: '1', name: '담요, "특대"', price: 19900, reviews: 120, rating: 4.5, sold: '1천명 이상 구매' }]);
  const e = C.estimateCompetitor(d, c.id, '2026-11-22'); assert.equal(e.ready, false); assert.equal(e.products.length, 1); assert.equal(e.products[0].estMonthRev, null);
  const csv = C.competitorCsv(d, c.id, '2026-11-22'); const lines = csv.trim().split('\r\n');
  assert.ok(csv.startsWith('﻿상품ID,상품명,가격')); assert.equal(lines.length, 2);
  assert.equal(lines[1], '1,"담요, ""특대""",19900,120,4.5,1천명 이상 구매,,,,,https://www.coupang.com/vp/products/1,2026-11-22');
  C.setCompetitorSnapshot(d, c.id, '2026-11-23', [{ pid: '1', name: '담요', price: 19900, reviews: 122 }]);
  assert.equal(C.estimateCompetitor(d, c.id, '2026-11-23').ready, true);   // 다른 날 한 번 더 읽으면 추정
  console.log('competitor CSV and on-demand estimate: all checks passed');
}

// 재고: 기본은 윙 로켓그로스 재고에 있는 옵션만 (판매 기록에만 있는 옵션은 켜야 보임)
{
  const INV = await import('../../extension/lib/inventory.js');
  const T = '2026-11-22', day = '2026-11-21';
  const sl = (o, n) => ({ option_id: o, product_id: 'P', product_name: 'DUGN 작업복 바지', option_name: n, quantity: 2, sales_type: '로켓그로스' });
  // 30일 동안: A(재고 있음) 하루 2개, S(윙 목록에 없음) 하루 12개 → 품절, B(묶음) 한 달에 3개 → 빼기
  const sales = {}; for (let i = 1; i <= 30; i++) { const x = new Date(2026, 10, 22 - i); const iso = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    sales[iso] = { A: sl('A', '블랙, L'), S: { ...sl('S', '블랙, S'), quantity: 12 }, ...(i % 10 === 0 ? { B: { ...sl('B', '블랙, L'), quantity: 1 } } : {}) }; }
  const d = { sales, inventory: { [T]: { A: { option_id: 'A', product_id: 'P', product_name: 'DUGN 작업복 바지, 블랙, L', stock: 300 } } } };
  const rows = INV.inventoryForecast(d, T).rows; assert.deepEqual(rows.map((x) => x.option_id).sort(), ['A', 'S']);
  const sOut = rows.find((x) => x.option_id === 'S'); assert.equal(sOut.level, 'out'); assert.equal(sOut.outGuess, true); assert.equal(sOut.stock, 0); assert.equal(sOut.reorder, 12 * 47);   // 품절로 보고 발주 추천
  assert.equal(INV.groupByProduct(rows)[0].level, 'out');
  assert.deepEqual(INV.inventoryForecast(d, T, { showMissing: true }).rows.map((x) => x.option_id).sort(), ['A', 'B', 'S']);
  console.log('inventory shows only Rocket Growth stock by default: all checks passed');
}

// 캠페인이 생기기 전 판매: 이름 끝 '_YYMMDD'(만든 날) 전에는 같은 상품의 다른 옵션이 있는 캠페인으로 (날짜 설정 없이 자동)
{
  const ad = (campaign, spend) => ({ campaign, spend, ad_revenue: spend * 4, impressions: 100, clicks: 10, ad_orders: 1, target_roas: 5, budget: 10000, conversion: 0.1, ctr: 0.1 });
  const C52 = '52. 똑딱이 담요_300%_260915', C70 = '70. 똑딱이 담요_300%_261119', CX = '80. 새 슬리퍼_300%_261118';
  const sale = (o, q, pid, pn) => ({ option_id: o, quantity: q, revenue: q * 20000, product_id: pid, product_name: pn, option_name: pn + ', ' + o, sales_type: '로켓그로스' });
  const days = ['2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20'];
  const d = { legacy: {}, imports: [], expenses: [], traffic: [], adrows: {}, excludes: {}, campaignOptions: {}, ignore: { ids: [], words: [] }, zeroRoas: {}, margins: [],
    options: [{ option_id: 'K1', product_name: 'DUGN 담요 그레이', campaign: C70, manual: true }, { option_id: 'K2', product_name: 'DUGN 담요 아이보리', campaign: C52 }, { option_id: 'N1', product_name: 'DUGN 슬리퍼', campaign: CX }],
    ads: Object.fromEntries(days.map((x) => [x, { [C52]: ad(C52, 40000), ...(x >= '2026-11-19' ? { [C70]: ad(C70, 9000) } : {}), ...(x >= '2026-11-18' ? { [CX]: ad(CX, 5000) } : {}) }])),
    sales: Object.fromEntries(days.map((x) => [x, { K1: sale('K1', 5, '157', 'DUGN 똑딱이 담요'), K2: sale('K2', 2, '157', 'DUGN 똑딱이 담요'), N1: sale('N1', 1, '999', 'DUGN 슬리퍼') }])) };
  const led = computeLedger(d, '2026-11-15', '2026-11-20'); const row = (n) => led.campaigns.find((c) => c.campaign === n);
  for (const x of ['2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18']) { assert.equal(row(C52).days[x].actual_qty, 7, x); assert.equal(row(C70).days[x]?.actual_qty || 0, 0, x); }   // 70번 만들기 전: K1 도 52번
  assert.equal(row(C70).days['2026-11-19'].actual_qty, 5); assert.equal(row(C52).days['2026-11-19'].actual_qty, 2);   // 11/19 부터 나뉨
  assert.equal(row(CX).days['2026-11-16'].actual_qty, 1);   // 같은 상품의 다른 캠페인이 없으면 예전처럼 지금 캠페인 줄 (새 캠페인 만들기 전 판매도 반영)
  console.log('sales before a campaign was created go to the sibling campaign: all checks passed');
}

// 재고: 입고 예정과 '주문해 둔 수량' 빼기 (주문은 넣은 날 + 입고 소요일 + 3일까지만)
{
  const INV = await import('../../extension/lib/inventory.js');
  const T = '2026-11-23'; const sales = {};
  for (let i = 1; i <= 30; i++) { const x = new Date(2026, 10, 23 - i); const iso = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; sales[iso] = { A: { option_id: 'A', product_id: 'P', product_name: 'DUGN 슬리퍼', option_name: '그레이, 250', quantity: 10, sales_type: '로켓그로스' } }; }
  const d = { sales, inventory: { [T]: { A: { option_id: 'A', product_id: 'P', product_name: 'DUGN 슬리퍼, 그레이, 250', stock: 100, inbound: 50 } } }, invSettings: { leadDays: 20, coverDays: 30, safetyDays: 7, alertDays: 30 } };
  const r = () => INV.inventoryForecast(d, T).rows[0];
  assert.equal(r().reorder, 10 * 57 - 100 - 50);
  S.setInvOrder(d, 'A', 200, '2026-11-20'); assert.equal(r().ordered, 200); assert.equal(r().reorder, 10 * 57 - 100 - 50 - 200); assert.equal(r().orderEta, '2026-12-10');
  S.setInvOrder(d, 'A', 200, '2026-10-20'); assert.equal(r().ordered, 0); assert.equal(r().orderExpired, true); assert.equal(r().reorder, 10 * 57 - 150);   // 11/12 도착 예정 + 3일 지남 → 그만 뺌
  S.setInvOrder(d, 'A', '', T); assert.ok(!d.invOrders.A);
  S.setInvOrder(d, 'A', 300, T); assert.equal(INV.groupByProduct(INV.inventoryForecast(d, T).rows)[0].ordered, 300);
  console.log('inventory inbound and ordered quantities: all checks passed');
}

// 실시간: 광고센터 표의 지금 목표효율을 그 시각 기록에 담는다 (매시간 바뀐 값 바로 반영, 다시 계산해도 유지)
{
  const RT = await import('../../extension/lib/realtime.js');
  const C = '68. 헤비웨이트 남자 기모 내복 세트_270%_261024';
  const ta = RT.todayAdsRows([{ '캠페인 이름': C, '목표효율': '480%', '오늘 누적광고비': '12,000' }], normalizeAds, '2026-11-23', false);
  assert.equal(ta.rows[0].target_roas, 4.8);
  const d = { options: [], margins: [], sales: {}, ads: { '2026-11-22': { [C]: { campaign: C, target_roas: 5.2, spend: 1 } } } };
  const snap = RT.computeSnapshot(d, [], ta.rows, new Date('2026-11-23T14:02:00'));
  assert.equal(snap.camps[C].target_roas, 4.8);
  assert.equal(RT.recomputeDay(d, [snap])[0].camps[C].target_roas, 4.8);
  console.log('realtime keeps the live target ROAS: all checks passed');
}

// 재고: 입고 예정 직접 적기·출고리스트 올리기 (옵션ID·SKU·상품명+옵션명으로 찾기), 유지 기간, 목록 받기 → 다시 올리기
{
  const INV = await import('../../extension/lib/inventory.js');
  const T = '2026-11-23'; const sales = {};
  for (let i = 1; i <= 30; i++) { const x = new Date(2026, 10, 23 - i); const iso = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; sales[iso] = { A: { option_id: 'A1', product_id: 'P', product_name: 'DUGN 양털 슬리퍼', option_name: 'DUGN 양털 슬리퍼, 그레이, 250', quantity: 10, sales_type: '로켓그로스' } }; }
  const d = { sales, inventory: { [T]: {
    A1: { option_id: 'A1', product_id: 'P', product_name: 'DUGN 양털 슬리퍼, 그레이, 250', stock: 100, inbound: 50, sku: '70001' },
    A2: { option_id: 'A2', product_id: 'P', product_name: 'DUGN 양털 슬리퍼, 그레이, 260', stock: 80, inbound: 0, sku: '70002' },
    A3: { option_id: 'A3', product_id: 'P', product_name: 'DUGN 양털 슬리퍼, 핑크, 240', stock: 10, inbound: 0, sku: '70003' } } },
    invSettings: { leadDays: 20, coverDays: 30, safetyDays: 7, alertDays: 30 } };
  const rows = () => INV.inventoryForecast(d, T).rows; const by = (id) => rows().find((x) => x.option_id === id);
  assert.equal(by('A1').inboundUsed, 50); assert.equal(by('A1').reorder, 570 - 100 - 50);   // 넣은 값 없으면 윙 값
  S.setInvInbound(d, 'A1', 200, T, '직접'); assert.equal(by('A1').inboundUsed, 200); assert.equal(by('A1').reorder, 570 - 100 - 200);   // 직접 적은 값이 윙 값 대신
  // 출고리스트: 옵션ID 줄, SKU 줄, 상품명+옵션명 줄, 같은 옵션 두 줄은 더함, 못 찾는 줄
  const recs = [
    { '옵션ID': 'A2', '상품명': '', '옵션명': '', 'SKU ID': '', '출고수량': '30', '재고': '999' },
    { '옵션ID': '', '상품명': '', '옵션명': '', 'SKU ID': '70003', '출고수량': '12', '재고': '' },
    { '옵션ID': '', '상품명': 'DUGN 양털 슬리퍼', '옵션명': '그레이, 250', 'SKU ID': '', '출고수량': '40', '재고': '' },
    { '옵션ID': '', '상품명': 'DUGN 양털 슬리퍼', '옵션명': '그레이, 250', 'SKU ID': '', '출고수량': '10', '재고': '' },
    { '옵션ID': '', '상품명': '없는 상품', '옵션명': '블루', 'SKU ID': '', '출고수량': '5', '재고': '' } ];
  const r = INV.parseShipment(recs, INV.inventoryForecast(d, T, { showMissing: true }).rows);
  assert.equal(r.how.qty, '출고수량'); assert.deepEqual(Object.fromEntries(r.rows.map((x) => [x.option_id, x.qty])), { A2: 30, A3: 12, A1: 50 }); assert.equal(r.unmatched.length, 1);
  for (const x of r.rows) S.setInvInbound(d, x.option_id, x.qty, T, '출고.xlsx');
  assert.equal(by('A1').inboundMine, 50); assert.equal(by('A3').inboundUsed, 12); assert.equal(by('A3').inboundMineSrc, '출고.xlsx');
  assert.equal(INV.groupByProduct(rows())[0].inboundUsed, 92);
  // 목록 받기 → 다시 올리면 같은 값
  const csv = INV.inboundCsv(rows()); const lines = csv.trim().split('\r\n'); assert.equal(lines.length, 4); assert.ok(lines[0].startsWith('옵션ID,상품명,옵션명,입고 예정 수량'));
  const back = lines.slice(1).map((l) => { const c = l.split(','); return { '옵션ID': c[0], '입고 예정 수량': c[c.length - 5] }; });
  assert.deepEqual(INV.parseShipment(back, rows()).rows.map((x) => x.qty).sort((a, b) => a - b), [12, 30, 50]);
  // 유지 기간(기본 30일)이 지나면 그만 뺌 → 윙 값으로
  S.setInvInbound(d, 'A1', 200, '2026-10-01', '직접'); assert.equal(by('A1').inboundMineExpired, true); assert.equal(by('A1').inboundUsed, 50);
  assert.equal(S.clearInvInbound(d), 3); assert.equal(by('A3').inboundUsed, 0);
  assert.ok(INV.parseShipment([{ '상품명': 'x' }], []).how.error);   // 수량 칸 없으면 알려 줌
  console.log('inventory inbound typed or from a shipment list: all checks passed');
}

// 출고리스트 배송분: 세부 리스트 모양(박스 줄·바코드·상세옵션 순서 다름) 읽기, 출항일은 파일 이름에서, 받은 양 = 재고 증가 + 그 사이 판매로 오래된 배송분부터 채움
{
  const INV = await import('../../extension/lib/inventory.js');
  assert.equal(INV.dateFromShipName('DU 출고리스트 11_22 3PL.xlsx', '2026-11-24'), '2026-11-22');
  assert.equal(INV.dateFromShipName('출고 2026-11-20.xlsx', '2026-11-24'), '2026-11-20');
  assert.equal(INV.dateFromShipName('DU 12_30.xlsx', '2026-01-05'), '2025-12-30');   // 연도 없이 미래면 작년
  assert.equal(INV.dateFromShipName('목록.xlsx', '2026-11-24'), null);
  const VEST = 'DUGN 패딩 조끼';
  const inv = (n) => ({ option_id: 'V' + n, product_id: 'P', product_name: `${VEST}, 블랙, 공용 ${['S', 'M', 'L'][n]}` });
  const sales = {}; for (const day of ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23']) sales[day] = { V0: { option_id: 'V0', product_id: 'P', product_name: VEST, option_name: `${VEST}, 블랙, 공용 S`, quantity: 10, sales_type: '로켓그로스' } };
  const d = { sales, inventory: { '2026-11-20': { V0: { ...inv(0), stock: 100 }, V1: { ...inv(1), stock: 50 } }, '2026-11-24': { V0: { ...inv(0), stock: 150 }, V1: { ...inv(1), stock: 50 } } } };
  const T = '2026-11-24'; const rows0 = INV.inventoryForecast(d, T, { showMissing: true }).rows;
  // 세부 리스트: 박스마다 한 줄, 옵션 글자 순서가 쿠팡과 다름 ('공용 S 블랙' ↔ '블랙, 공용 S')
  const recs = [
    { '출고 방식': '일반택배', '박스남버': 'DU20-1', '품명': VEST, '바코드': '880001', '상세옵션': '공용 S 블랙', '총수량': 50, '재품': '조끼' },
    { '출고 방식': '일반택배', '박스남버': 'DU20-2', '품명': VEST, '바코드': '880001', '상세옵션': '공용 S 블랙', '총수량': 50, '재품': '조끼' },
    { '출고 방식': '일반택배', '박스남버': 'DU20-3', '품명': VEST, '바코드': '880002', '상세옵션': '공용 M 블랙', '총수량': 30, '재품': '조끼' },
    { '출고 방식': '일반택배', '박스남버': 'DU20-4', '품명': VEST, '바코드': '880009', '상세옵션': '공용 XXL 블랙', '총수량': 5, '재품': '조끼' } ];
  const r = INV.parseShipment(recs, rows0, {});
  assert.equal(r.how.qty, '총수량'); assert.equal(r.how.name, '품명+상세옵션');
  assert.deepEqual(Object.fromEntries(r.rows.map((x) => [x.option_id, x.qty])), { V0: 100, V1: 30 }); assert.equal(r.unmatched.length, 1); assert.equal(r.unmatched[0].qty, 5);
  assert.deepEqual(r.learned, { 880001: 'V0', 880002: 'V1' });
  assert.equal(INV.parseShipment([{ '바코드': '880001', '총수량': 7 }], rows0, r.learned).rows[0].option_id, 'V0');   // 다음엔 바코드만으로
  // 배송분 두 개: 11/20 V0 100개·V1 30개, 11/22 V0 80개 → 11/24 재고 V0 100→150 + 그 사이 판매 40(11/20~23) = 받은 양 90 → 11/20 분 90/100, 11/22 분 0/80
  const b1 = S.stockBaseFor(d, '2026-11-20', ['V0', 'V1']); assert.deepEqual(b1, { baseDate: '2026-11-20', base: { V0: 100, V1: 50 } });
  S.addInvShipment(d, { date: '2026-11-20', name: 'a.xlsx', items: { V0: 100, V1: 30 }, ...b1 });
  S.addInvShipment(d, { date: '2026-11-22', name: 'b.xlsx', items: { V0: 80, N9: 40 }, names: { N9: `${VEST}, 블랙, 공용 XL` }, ...S.stockBaseFor(d, '2026-11-22', ['V0', 'N9']) });
  const f = INV.inventoryForecast(d, T); const by = (id) => f.rows.find((x) => x.option_id === id);
  assert.equal(by('V0').ship.received, 90); assert.equal(by('V0').ship.shipped, 180); assert.equal(by('V0').inboundUsed, 90); assert.equal(by('V0').inboundSrc, 'ship');
  assert.deepEqual(by('V0').ship.per.map((p) => [p.date, p.qty, p.got]), [['2026-11-20', 100, 90], ['2026-11-22', 80, 0]]);
  assert.equal(by('V1').inboundUsed, 30);   // V1 재고 그대로 → 아직 안 들어옴
  assert.ok(by('N9')); assert.equal(by('N9').inboundUsed, 40); assert.equal(by('N9').shipOnly, true);   // 윙 목록에 아직 없는 옵션도 배송분으로 보임
  const sum = INV.shipmentSummary(d, INV.inventoryForecast(d, T, { showMissing: true }).rows);
  assert.deepEqual(sum.map((x) => [x.date, x.qty, x.got, x.left]), [['2026-11-22', 120, 0, 120], ['2026-11-20', 130, 90, 40]]);
  // 직접 적은 값이 있으면 그것이 먼저, 배송분 지우기, 유지 기간 지나면 안 셈
  S.setInvInbound(d, 'V0', 5, T, '직접'); assert.equal(INV.inventoryForecast(d, T).rows.find((x) => x.option_id === 'V0').inboundUsed, 5); S.setInvInbound(d, 'V0', '', T);
  assert.equal(S.removeInvShipment(d, d.invShipments[1].id), 1); assert.ok(!INV.inventoryForecast(d, T).rows.find((x) => x.option_id === 'N9'));
  assert.equal(INV.inventoryForecast(d, '2027-01-30').rows.find((x) => x.option_id === 'V1').inboundUsed, 0);
  console.log('shipment lists as inbound with automatic receipt estimate: all checks passed');
}

// 출고리스트에서 못 찾은 줄(그때 쿠팡에 없던 새 옵션)은 배송분에 보관 → 나중에 옵션이 생기면 자동 연결
{
  const INV = await import('../../extension/lib/inventory.js');
  const RIB = 'DUGN 벨벳 리본';
  const d = { sales: {}, inventory: { '2026-11-24': { R1: { option_id: 'R1', product_id: 'P', product_name: `${RIB}, 1개 2.5cm 글리터 레드`, stock: 10 } } } };
  const rows0 = INV.inventoryForecast(d, '2026-11-24', { showMissing: true }).rows;
  const r = INV.parseShipment([{ '품명': RIB, '바코드': 'B1', '상세옵션': '글리터 레드, 2.5cm 5야드, 1개', '수량': 200 }, { '품명': RIB, '바코드': 'B2', '상세옵션': '플로킹 레드, 2.0cm 7야드, 1개', '수량': 300 }], rows0, {});
  assert.equal(r.rows.length, 1); assert.equal(r.unmatched.length, 1); assert.equal(r.unmatched[0].oname, '플로킹 레드, 2.0cm 7야드, 1개');
  S.addInvShipment(d, { date: '2026-11-24', name: 'rib.xlsx', items: Object.fromEntries(r.rows.map((x) => [x.option_id, x.qty])), ...S.stockBaseFor(d, '2026-11-24', ['R1']), pending: r.unmatched });
  let f = INV.inventoryForecast(d, '2026-11-24'); let sum = INV.shipmentSummary(d, INV.inventoryForecast(d, '2026-11-24', { showMissing: true }).rows, f.shipPending);
  assert.equal(sum[0].qty, 500); assert.equal(sum[0].left, 500); assert.equal(sum[0].pending.length, 1);   // 아직 연결 대기
  // 이틀 뒤 윙 목록에 새 옵션이 생겨 재고 120 (=120개 받음)
  d.inventory['2026-11-26'] = { R1: { option_id: 'R1', product_id: 'P', product_name: `${RIB}, 1개 2.5cm 글리터 레드`, stock: 10 }, R2: { option_id: 'R2', product_id: 'P', product_name: `${RIB}, 1개 2.0cm 7야드 플로킹 레드`, stock: 120 } };
  f = INV.inventoryForecast(d, '2026-11-26'); const r2 = f.rows.find((x) => x.option_id === 'R2');
  assert.equal(r2.ship.shipped, 300); assert.equal(r2.ship.received, 120); assert.equal(r2.inboundUsed, 180);
  sum = INV.shipmentSummary(d, INV.inventoryForecast(d, '2026-11-26', { showMissing: true }).rows, f.shipPending); assert.equal(sum[0].pending.length, 0); assert.equal(sum[0].left, 200 + 180);
  console.log('shipment lines for options that appear later get linked: all checks passed');
}

// 출고리스트 이름 맞추기: '2.0cm'='2cm', 글자 조금 달라도 숫자가 같고 많이 겹치면, 헷갈리면 안 붙임 / 직접 연결은 바코드로 기억
{
  const INV = await import('../../extension/lib/inventory.js');
  const G = 'DUGN 벨벳 리본'; const row = (id, label) => ({ option_id: id, group_name: G, label });
  const m = INV.nameMatcher([row('A', '1개 2cm 7야드 플로킹 레드'), row('B', '1개 1cm 7야드 플로킹 레드'), row('C', '1개 2cm 5야드 글리터 레드'), row('D', '1개 2cm 7야드 플로킹 버건디')]);
  assert.equal(m(G, '플로킹 레드, 2.0cm 7야드, 1개')?.option_id, 'A');
  assert.equal(m(G, '플로킹 레드, 1.0 cm 7야드, 1개')?.option_id, 'B');
  assert.equal(m(G, '글리터 레드, 2.0cm 5야드')?.option_id, 'C');
  assert.equal(m(G, '플로킹 레드, 2.0cm 7야드, 1개 특대')?.option_id, 'A');   // 한쪽에 글자가 더 있어도 나머지가 모두 같으면
  assert.equal(m(G, '플로킹 핑크, 2.0cm 7야드, 1개'), null);   // 색이 다르면(레드·버건디에 없는 낱말) 붙이지 않음
  assert.equal(m(G, '레드, 2.0cm'), null);   // 여럿과 똑같이 비슷하면 붙이지 않음
  assert.equal(m(G, '플로킹 레드, 3.8cm 7야드, 1개'), null);   // 숫자가 다르면 안 붙임
  assert.equal(m('다른 상품', '플로킹 레드, 2.0cm 7야드, 1개'), null);
  const d = {}; S.linkShipLine(d, { barcode: '880', label: 'x' }, 'A'); S.linkShipLine(d, { barcode: '', label: '바코드 없는 줄' }, 'B');
  assert.deepEqual(d.invBarcodes, { 880: 'A' }); assert.deepEqual(d.invNameLinks, { '바코드 없는 줄': 'B' }); assert.throws(() => S.linkShipLine(d, { barcode: '1' }, ''));
  console.log('shipment name matching tolerates 2.0cm/2cm and extra words: all checks passed');
}

// 윙 '가격/재고 일괄변경' 엑셀 → 바코드 목록 (바코드 없는 줄은 건너뜀), 출고리스트와 구별
{
  const INV = await import('../../extension/lib/inventory.js');
  const H = ['업체상품 ID', 'Product ID', '옵션 ID', '상품상태', '바코드', '쿠팡 노출 상품명', '업체 등록 상품명', '등록 옵션명', '판매가격', '잔여수량(재고)', '판매수량', '잔여수량'];
  assert.equal(INV.isBarcodeList(H), true);
  assert.equal(INV.isBarcodeList(['출고 방식', '박스남버', '품명', '바코드', '상세옵션', '수량']), false);
  const rec = (oid, bar, opt) => Object.fromEntries(H.map((h) => [h, h === '옵션 ID' ? oid : h === '바코드' ? bar : h === '등록 옵션명' ? opt : h === '업체 등록 상품명' ? 'DUGN 리본' : '']));
  const r = INV.parseBarcodeList([rec('96256074760', '', '1개 3.8cm 플로킹 레드'), rec('96256074802', '8800386691975', '1개 3.8cm 플로킹 레드'), rec('96256074784', '8800386691968', '1개 2.5cm 플로킹 레드')]);
  assert.deepEqual(r.map, { 8800386691975: '96256074802', 8800386691968: '96256074784' }); assert.equal(r.names['96256074802'].option, '1개 3.8cm 플로킹 레드');
  const sh = INV.parseShipment([{ '품명': 'DUGN 리본', '바코드': '8800386691975', '상세옵션': '플로킹 레드, 3.8cm 7야드, 1개', '수량': 500 }], [], r.map);
  assert.deepEqual(sh.rows.map((x) => [x.option_id, x.qty, x.barcode]), [['96256074802', 500, '8800386691975']]);   // 재고 목록에 없어도 바코드로 정확히
  console.log('barcode list from the Wing price/inventory Excel: all checks passed');
}

// 받은 양: 일부만 읽힌 날(옵션이 빠진 날)은 건너뛰고, 작은 증가(반품 등)는 무시, 출항 직후 증가는 이 배송분 것이 아님
{
  const INV = await import('../../extension/lib/inventory.js');
  const row = (stock) => ({ option_id: 'A', product_id: 'P', product_name: 'DUGN 조끼, 블랙, 공용 L', stock });
  const sales = {}; for (const day of ['2026-11-10', '2026-11-21', '2026-11-22', '2026-11-23']) sales[day] = { A: { option_id: 'A', product_id: 'P', product_name: 'DUGN 조끼', option_name: 'DUGN 조끼, 블랙, 공용 L', quantity: 5, sales_type: '로켓그로스' } };
  // 11/21 은 일부만 읽혀 A 가 없음, 11/22·23·24 는 있음 (입고 없음: 재고는 판매만큼 줄고 반품 1개)
  const d = { sales, inventory: { '2026-11-21': { Z: { option_id: 'Z', stock: 1 } }, '2026-11-22': { A: row(300) }, '2026-11-23': { A: row(296) }, '2026-11-24': { A: row(291) } } };
  S.addInvShipment(d, { date: '2026-11-20', name: 's.xlsx', items: { A: 200 }, ...S.stockBaseFor(d, '2026-11-20', ['A']) });
  let a = INV.inventoryForecast(d, '2026-11-24').rows.find((x) => x.option_id === 'A');
  assert.equal(a.ship.received, 0); assert.equal(a.inboundUsed, 200);   // 전엔 11/21 에 없던 A 를 0 으로 보고 300 을 받은 것으로 셌음
  // 11/25 박스 입고: 291 → 451 (+160, 판매 5) → 165 받음
  d.inventory['2026-11-25'] = { A: row(451) }; d.sales['2026-11-24'] = { A: { ...sales['2026-11-23'].A } };
  a = INV.inventoryForecast(d, '2026-11-25').rows.find((x) => x.option_id === 'A');
  assert.equal(a.ship.received, 165); assert.equal(a.inboundUsed, 35);
  console.log('receipt estimate ignores partial reads and small bumps: all checks passed');
}

// 소싱 계산기: 엑셀 '소싱계산기(사뚜)' 수식과 같은 값, 시트 읽기(두 줄 제목, 같은 이름 칸은 국내→해외 순), 카테고리 수수료표(빈 칸은 위 값)
{
  const SRC = await import('../../extension/lib/sourcing.js');
  // 엑셀 4행: 판매가 7900, 수수료 10.8%, 물류 2800, 국내 원가 3400, CN 6.3 (×300)
  const c = SRC.computeRow({ price: 7900, fee: 0.108, logi: 2800, costKr: 3400, costCn: 6.3 }, { fx: 300, target: 0.4 });
  assert.equal(c.fair, 400); assert.equal(Math.round(c.krFinal), 6480); assert.equal(Math.round(c.krMargin * 100) / 100, 481.48); assert.equal(Math.round(c.cnKr), 1890); assert.equal(Math.round(c.cnMargin * 100) / 100, 1991.48);
  assert.equal(Math.round(c.cnRate * 1e4) / 1e4, 0.2521); assert.equal(Math.round(c.cnZero * 100) / 100, 4.36);
  assert.equal(SRC.computeRow({ price: 9900, fee: '10.8', logi: 2400, costCn: 4.5 }, { fx: 350 }).cnKr, 1575);   // 10.8(%) 도 받음, 기본 환율 350
  assert.equal(SRC.computeRow({ price: 1000, fee: 0.108, logi: 2800 }, {}).fair, -2600);   // 엑셀 ROUNDDOWN 처럼 0 쪽으로
  const rows = [[null, 'No.', '소싱 상품 메인 키워드', '시즌', '적정원가 계산', null, null, null, '국내사입', null, null, null, null, null, '해외사입', null, null, null, null, null, null, '노출상품 ID', null, '진행현황'],
    [null, null, null, null, '판매가격 (시장평균가)', '쿠팡 판매수수료', '물류수수료 (입출고+배송)', '적정원가', '상품 링크', '원가', '국내 최종원가', '마진', '마진율', '제로 ROAS', '상품 링크', '원가(CN)', '원가(KR)', '해외 최종원가', '마진', '마진율', '제로 ROAS', null, null, '진행', 'TO DO', '상품소싱', '상품등록', '출고', '입고', '전환세팅', '광고세팅'],
    [null, 1, '비치타올', '시즌', 7900, 0.108, 2800, 400, 'https://kr', 3400, 0, 0, 0, 0, 'https://cn', 6.3, 1890, 0, 0, 0, 0, 8790262924, null, 'Y', '썸네일', '완료', '완료', '미완료', '미완료', '미완료', '미완료'],
    [null, 238, null, null, null, 0.108, null, 0], [null, 2, '약파우치', '비시즌 ', 13800, 0.105, 2800]];
  const r = SRC.importSourcingSheet(rows);
  assert.equal(r.length, 2); assert.deepEqual([r[0].keyword, r[0].season, r[0].price, r[0].linkKr, r[0].costKr, r[0].linkCn, r[0].costCn, r[0].productId, r[0].todo], ['비치타올', '시즌', 7900, 'https://kr', 3400, 'https://cn', 6.3, '8790262924', '썸네일']);
  assert.deepEqual(r[0].steps, { sourced: true, listed: true, shipped: false, received: false, conv: false, ads: false }); assert.equal(r[1].season, '비시즌');
  const ft = SRC.importFeeTable([[null, '대분류', '중분류', '소분류', '기준 수수료'], [null, '가전디지털', '기본 수수료', '-', 0.078], [null, null, '게임', 'PC게임', 0.068], [null, null, null, 'TV/비디오게임', '6.8%']]);
  assert.deepEqual(ft.map(SRC.feeLabel), ['가전디지털 > 기본 수수료 (7.8%)', '가전디지털 > 게임 > PC게임 (6.8%)', '가전디지털 > 게임 > TV/비디오게임 (6.8%)']);
  const csv = SRC.sourcingCsv(r, { fx: 350, target: 0.4 }); assert.ok(csv.split('\r\n')[1].startsWith('1,비치타올,시즌,7900,0.108,2800,400,'));
  console.log('sourcing calculator matches the Excel formulas: all checks passed');
}

// 소싱 계산기: 윙 정산(판매수수료)·가격/재고(노출상품ID ↔ 등록상품ID)·사이즈 리포트로 F·카테고리·사이즈 채우기
{
  const SRC = await import('../../extension/lib/sourcing.js');
  const facts = { bySeller: {}, exposeMap: {} };
  const H = ['정산유형', '정산주기(종료일)', '거래유형', '카테고리ID', '카테고리명', '등록상품 ID', '옵션ID', '개별포장 상품 사이즈', '등록상품명', '판매수수료율(%,VAT별도)', '할인적용 판매수수료율(%,VAT별도)'];
  const tr = [H, ['주정산', '2026-11-08', '주문 정산', '1562', '다운/패딩점퍼', '16409082912', '961', '극소형', 'DUGN 조끼', 10.5, 0], ['주정산', '2026-11-22', '주문 정산', '1562', '다운/패딩점퍼', '16409082912', '962', '극소형', 'DUGN 조끼', 10.8, 9.8], ['주정산', '2026-11-22', '주문 정산취소', '1937', '기타가정용품', '15753767118', '93', '소형', 'DUGN 담요', 10.8, 0]];
  assert.equal(SRC.parseSettlementFees(tr, facts).n, 3);
  assert.equal(facts.bySeller['16409082912'].feeRate, 0.098); assert.equal(facts.bySeller['16409082912'].category, '다운/패딩점퍼'); assert.equal(facts.bySeller['15753767118'].orders, 0);   // 최근 정산, 할인 적용 수수료율 / 취소는 주문 수에 안 셈
  const pi = [['안내'], ['업체상품 ID', 'Product ID', '옵션 ID', '바코드'], ['16409082912', '9000000001', '961', ''], ['15753767118', '9000000002', '93', '880']];
  assert.equal(SRC.parseExposeMap(pi, facts).n, 2); assert.equal(facts.exposeMap['9000000002'], '15753767118');
  const sz = [['안내'], ['등록상품 ID', '옵션ID', 'SKU ID', '등록상품명', '옵션명', '상품 사이즈', null], [null, null, null, null, null, '[2025-01-05 까지]', '[2025-01-06 부터]'], ['15753767118', '93', '1', 'DUGN 담요', '1개', 'Small', '소형']];
  assert.equal(SRC.parseSizeReport(sz, facts).n, 1); assert.equal(facts.bySeller['15753767118'].sizeNow, '소형');
  const rows = [{ productId: '9000000001', fee: 0.108 }, { productId: '9000000003(화이트), 9000000002(우드)', fee: 0.108 }, { productId: '', fee: 0.108 }, { productId: '9999999999', fee: 0.108 }];
  assert.equal(SRC.applyWingFacts(rows, facts), 2);
  assert.deepEqual([rows[0].fee, rows[0].feeSrc, rows[0].category, rows[0].size], [0.098, '정산', '다운/패딩점퍼', '극소형']);
  assert.deepEqual([rows[1].fee, rows[1].feeSrc, rows[1].size, rows[1].sellerId], [0.108, '정산', '소형', '15753767118']);   // 노출상품ID 여러 개 중 연결되는 것 (취소 줄의 수수료율도 실제 값)
  assert.equal(rows[3].feeSrc, undefined);
  console.log('sourcing fees and sizes from Wing settlement files: all checks passed');
}

// 지식재산권 신고: 템플릿 빈칸 채우기 · 대상 줄 읽기 · 중복 신고 막기 · 필수 칸 확인
{
  const IPR = await import('../../extension/lib/ipreport.js');
  assert.equal(IPR.productIdOf('https://www.coupang.com/vp/products/8790262924?itemId=1&vendorItemId=2'), '8790262924');
  assert.equal(IPR.productIdOf('8790262924'), '8790262924'); assert.equal(IPR.productIdOf('https://example.com/x'), '');
  const t = { url: 'https://www.coupang.com/vp/products/1234567890', seller: '짝퉁상회', product: '가품 담요' };
  assert.equal(IPR.fillText('{상품URL} ({상품ID}) {판매자}/{상품명} {날짜} {모름}', t, '2026-11-27'), 'https://www.coupang.com/vp/products/1234567890 (1234567890) 짝퉁상회/가품 담요 2026-11-27 {모름}');
  const tg = IPR.parseTargets('https://www.coupang.com/vp/products/111111 | 가게A | 상품A | 메모A\n\n  https://www.coupang.com/vp/products/222222\tB상회  \n');
  assert.deepEqual(tg.map((x) => [x.productId, x.seller, x.product, x.note]), [['111111', '가게A', '상품A', '메모A'], ['222222', 'B상회', '', '']]);
  const now = new Date().toISOString(); const old = new Date(Date.now() - 100 * 86400000).toISOString();
  const hist = [{ at: now, templateId: 'a', status: 'submitted', target: { url: 'https://www.coupang.com/vp/products/111111?x=1' } }, { at: now, templateId: 'a', status: 'error', target: { url: tg[1].url } }, { at: old, templateId: 'b', status: 'submitted', target: { url: tg[1].url } }];
  assert.ok(IPR.alreadyReported(hist, 'a', tg[0]));            // 같은 사유 · 같은 상품 번호 (주소 뒤가 달라도)
  assert.equal(IPR.alreadyReported(hist, 'b', tg[0]), null);   // 다른 사유는 따로
  assert.equal(IPR.alreadyReported(hist, 'a', tg[1]), null);   // 실패한 건 다시 신고 가능
  assert.equal(IPR.alreadyReported(hist, 'b', tg[1]), null);   // 90일 지난 건 다시
  const form = { fields: [{ key: 'reason', name: 'reason', label: '신고 사유', type: 'nesty', required: true, options: [{ value: 'tm', label: '상표권 침해' }] }, { key: 'desc', name: 'desc', label: '설명', type: 'textarea', required: true }, { key: 'memo', name: 'memo', label: '비고', type: 'text' }, { key: '__attach', name: '__attach', label: '첨부 파일', type: 'file' }] };
  const tpl = { values: { reason: '상표권 침해', desc: '{판매자} 가 {상품URL} 에서 DUGN 상표를 무단 사용', memo: '' } };
  const vals = IPR.formValues(form, tpl, tg[0], '2026-11-27');
  assert.deepEqual(vals.map((v) => [v.key, v.value]), [['reason', '상표권 침해'], ['desc', '가게A 가 https://www.coupang.com/vp/products/111111 에서 DUGN 상표를 무단 사용']]);
  assert.deepEqual(IPR.missingRequired(form, tpl), []); assert.deepEqual(IPR.missingRequired(form, { values: { reason: 'x' } }), ['설명']);
  console.log('IP report templates, targets and duplicate guard: all checks passed');
}

// 쿠팡 Open API: 서명(공식 예제 방식과 같은 값) · 재고/주문 응답 읽기 · 30일 나누기 · API 30일 판매를 발주 속도에 반영
{
  const CP = await import('../../extension/lib/cpapi.js'); const nodeCrypto = await import('node:crypto');
  const now = new Date(Date.UTC(2026, 10, 27, 5, 31, 5));
  assert.equal(CP.signedDate(now), '261127T053105Z');
  assert.equal(CP.signedDate(now), now.toISOString().substr(2, 17).replace(/:/gi, '').replace(/-/gi, '') + 'Z');   // 공식 Node 예제와 같은 식
  const path = CP.RG_ORDERS('A00012345'); const query = CP.buildQuery({ paidDateFrom: '20261101', paidDateTo: '20261127', nextToken: undefined });
  assert.equal(query, 'paidDateFrom=20261101&paidDateTo=20261127');
  const h = await CP.authHeader({ accessKey: 'AK', secretKey: 'SK' }, 'GET', path, query, now);
  const want = nodeCrypto.createHmac('sha256', 'SK').update('261127T053105Z' + 'GET' + path + query).digest('hex');
  assert.equal(h, `CEA algorithm=HmacSHA256, access-key=AK, signed-date=261127T053105Z, signature=${want}`);
  assert.ok(CP.credsOk({ vendorId: 'A01492559', accessKey: 'a', secretKey: 'b' })); assert.ok(!CP.credsOk({ vendorId: '1492559', accessKey: 'a', secretKey: 'b' }));
  // 페이지 넘기며 끝까지 (가짜 서버)
  const seen = []; const pages = { '': { data: [{ vendorItemId: 111, externalSkuId: 9, inventoryDetails: { totalOrderableQuantity: 5 }, salesCountMap: { SALES_COUNT_LAST_THIRTY_DAYS: 60 } }], nextToken: '2' }, 2: { data: [{ vendorItemId: 222, inventoryDetails: { totalOrderableQuantity: 0 }, salesCountMap: {} }, { vendorItemId: 0 }] } };
  const fake = async (url, opt) => { seen.push([url, opt.headers.Authorization.startsWith('CEA algorithm=HmacSHA256, access-key=AK, signed-date=')]); const t = new URL(url).searchParams.get('nextToken') || ''; return { ok: true, status: 200, text: async () => JSON.stringify(pages[t]) }; };
  const inv = await CP.rgInventoryAll({ vendorId: 'A00012345', accessKey: 'AK', secretKey: 'SK' }, { fetchImpl: fake, gap: 0 });
  assert.equal(inv.pages, 2); assert.equal(seen[1][0], 'https://api-gateway.coupang.com/v2/providers/rg_open_api/apis/api/v1/vendors/A00012345/rg/inventory/summaries?nextToken=2'); assert.ok(seen.every((x) => x[1]));
  const rows = CP.inventoryRowsFromApi(inv.items, { 111: { product_name: 'DUGN 담요', option_name: '블루' } });
  assert.deepEqual(rows.map((r) => [r.option_id, r.stock, r.sales30, r.product_name]), [['111', 5, 60, 'DUGN 담요'], ['222', 0, null, '']]);
  // 오류 설명: 403 → IP 안내
  const bad = async () => ({ ok: false, status: 403, text: async () => '' });
  await assert.rejects(CP.cpGet({ vendorId: 'A1', accessKey: 'a', secretKey: 'b' }, '/x', {}, { fetchImpl: bad }), /IP/);
  assert.deepEqual(CP.dateChunks('2026-10-01', '2026-11-27'), [['2026-10-01', '2026-10-30'], ['2026-10-31', '2026-11-27']]);
  const byDay = CP.ordersByDay([{ paidAt: Date.UTC(2026, 10, 26, 16, 0), orderItems: [{ vendorItemId: 111, salesQuantity: 2, unitSalesPrice: '12,900' }] }, { paidAt: Date.UTC(2026, 10, 26, 14, 59), orderItems: [{ vendorItemId: 111, salesQuantity: 1, unitSalesPrice: '12900' }] }]);
  assert.deepEqual(Object.keys(byDay).sort(), ['2026-11-26', '2026-11-27']); assert.equal(byDay['2026-11-27']['111'].revenue, 25800);   // 한국 시각 날짜
  // 발주 속도: 판매 기록이 없어도 API 의 최근 30일 판매(60개 → 하루 2개)로 계산
  const INV = await import('../../extension/lib/inventory.js');
  const d = { inventory: { '2026-11-27': { 111: { option_id: '111', stock: 10, sales30: 60, product_name: 'DUGN 담요', option_name: '블루' } } }, sales: {} };
  const f = INV.inventoryForecast(d, '2026-11-27'); assert.equal(f.rows[0].rate, 2); assert.equal(f.rows[0].daysLeft, 5);
  console.log('Coupang Open API signing, paging and inventory rows: all checks passed');
}

// Open API 재고: 내가 등록한 로켓그로스 옵션만 (반품·중고 재판매 옵션은 등록 목록에 없음)
{
  const CP = await import('../../extension/lib/cpapi.js'); const INV = await import('../../extension/lib/inventory.js');
  const reg = CP.rgItemsFromProducts([{ sellerProductId: 15753767118, sellerProductName: 'DUGN 패딩조끼', statusName: '승인완료', items: [{ itemName: '블랙, 공용 XL', rocketGrowthItemData: { vendorItemId: 96167831007 } }, { itemName: '판매자배송만', marketPlaceItemData: { vendorItemId: 1 }, rocketGrowthItemData: null }] }, { sellerProductId: 2, sellerProductName: 'B', items: [{ itemName: '레드', rocketGrowthItem: { vendorItemId: 555 } }] }]);
  assert.deepEqual(Object.keys(reg).sort(), ['555', '96167831007']); assert.deepEqual(reg['96167831007'], { product_id: '15753767118', product_name: 'DUGN 패딩조끼', option_name: '블랙, 공용 XL', status: '승인완료' });
  const rows = [{ option_id: '96167831007', stock: 601 }, { option_id: '96288800840', stock: 0, option_name: '블랙, 공용 XL' }, { option_id: '555', stock: 3, product_name: '판매 기록 이름' }];
  const sp = CP.splitResale(rows, reg);
  assert.deepEqual(sp.keep.map((x) => [x.option_id, x.product_id, x.product_name, x.option_name]), [['96167831007', '15753767118', 'DUGN 패딩조끼', '블랙, 공용 XL'], ['555', '2', '판매 기록 이름', '레드']]);   // 이름이 이미 있으면 그대로
  assert.deepEqual(sp.resale.map((x) => x.option_id), ['96288800840']);
  assert.equal(CP.splitResale(rows, {}).keep.length, 3);   // 등록 목록을 못 받으면 그대로
  // 반품·중고 옵션이 로켓그로스로 잘 팔려도 '품절 추정' 줄로 넣지 않는다
  const sales = {}; for (let i = 1; i <= 7; i++) sales[`2026-11-${String(20 + i).padStart(2, '0')}`] = { r: { option_id: '96288800840', product_name: 'DUGN 패딩조끼', option_name: '블랙, 공용 XL', sales_type: '로켓그로스', quantity: 3 } };
  const d = { inventory: { '2026-11-28': { 96167831007: { option_id: '96167831007', stock: 601, product_name: 'DUGN 패딩조끼' } } }, sales };
  assert.ok(INV.inventoryForecast(d, '2026-11-28').rows.some((x) => x.option_id === '96288800840'));
  d.invResale = { ids: ['96288800840'] }; assert.ok(!INV.inventoryForecast(d, '2026-11-28').rows.some((x) => x.option_id === '96288800840'));
  console.log('Open API inventory keeps only registered Rocket Growth options: all checks passed');
}

// 옵션 정렬: 사이즈 S<M<L<XL<2XL (프리 맨 뒤), 숫자 크기 순, 색상 먼저면 색상 → 사이즈 · 등록 옵션 중 창고에 없는 것은 재고 0 줄
{
  const INV = await import('../../extension/lib/inventory.js'); const CP = await import('../../extension/lib/cpapi.js');
  const lab = (arr, dir = 'asc') => INV.sortInventory(arr.map((label) => ({ label })), dir).map((x) => x.label);
  assert.deepEqual(lab(['블랙, 공용 XL', '블랙, 공용 S', '블랙, 공용 2XL', '블랙, 공용 M', '블랙, 공용 L', '블랙, 공용 FREE']), ['블랙, 공용 S', '블랙, 공용 M', '블랙, 공용 L', '블랙, 공용 XL', '블랙, 공용 2XL', '블랙, 공용 FREE']);
  assert.deepEqual(lab(['77', '44', '88', '55', '66']), ['44', '55', '66', '77', '88']);
  assert.deepEqual(lab(['네이비 L', '블랙 S', '네이비 S', '네이비 XS']), ['네이비 XS', '네이비 S', '네이비 L', '블랙 S']);
  assert.deepEqual(lab(['공용XL', '공용M', '공용S(90)']), ['공용S(90)', '공용M', '공용XL']);
  assert.deepEqual(lab(['250mm', '230mm', '240mm']), ['230mm', '240mm', '250mm']);
  assert.deepEqual(lab(['블랙, 공용 S', '블랙, 공용 XL', '블랙, 공용 M'], 'desc'), ['블랙, 공용 XL', '블랙, 공용 M', '블랙, 공용 S']);
  const reg = { 1: { product_id: 'P', product_name: '리본', option_name: '레드 2cm', status: '승인완료' }, 2: { product_id: 'P', product_name: '리본', option_name: '그린 2cm', status: '승인완료' }, 3: { product_id: 'Q', product_name: '삭제됨', option_name: 'x', status: '상품삭제' } };
  assert.deepEqual(CP.registeredZeroRows(reg, ['1']).map((x) => [x.option_id, x.stock, x.option_name]), [['2', 0, '그린 2cm']]);
  assert.deepEqual(CP.splitResale([{ option_id: '9' }, { option_id: '1' }], reg, ['9']).keep.map((x) => x.option_id), ['9', '1']);   // '새 상품임' 으로 표시한 옵션
  console.log('size-aware option order and registered zero-stock options: all checks passed');
}

// 지재권 템플릿 묶음: 본문·제목이 웹폼의 설명·제목 칸으로
{
  const IPR = await import('../../extension/lib/ipreport.js');
  const form = { fields: [{ key: 'request[subject]', name: 'request[subject]', label: '제목', type: 'text', required: true }, { key: 'request[description]', name: 'request[description]', label: '설명', type: 'textarea', required: true }, { key: 'cf1', name: 'request[custom_fields][1]', label: '신고 유형', type: 'nesty', required: true, options: [{ value: 'tm', label: '상표권' }] }] };
  assert.deepEqual(IPR.mainFields(form), { desc: 'request[description]', subj: 'request[subject]' });
  const [t] = IPR.parseTemplatePack(JSON.stringify({ kind: 'cc-ip-templates', templates: [{ name: '상표권 – DUGN', subject: '[상표권] {판매자}', body: '{판매자}가 DUGN 상표를 도용', files: [{ name: 'a.pdf', type: 'application/pdf', dataUrl: 'data:application/pdf;base64,JVBERg==' }, { name: 'bad', dataUrl: 'http://x' }] }] }));
  assert.equal(t.files.length, 1);
  assert.deepEqual(IPR.missingRequired(form, t), ['신고 유형']);
  t.values = { cf1: '상표권' };
  assert.deepEqual(IPR.formValues(form, t, { url: 'https://www.coupang.com/vp/products/123456', seller: '○○유한회사' }, '2026-11-27').map((v) => v.value), ['[상표권] ○○유한회사', '○○유한회사가 DUGN 상표를 도용', '상표권']);
  t.values['request[description]'] = '직접 고친 본문'; assert.equal(IPR.formValues(form, t, {}, '2026-11-27')[1].value, '직접 고친 본문');
  assert.throws(() => IPR.parseTemplatePack('{"a":1}'), /묶음/);
  console.log('IP report template packs map body and subject: all checks passed');
}

// 지재권 실제 웹폼 모양: 칸 이름으로 값 넣기 · '선택' 아닌 체크 칸은 모두 체크 · 상품번호만 넣어도 됨 · 접수일자
{
  const IPR = await import('../../extension/lib/ipreport.js');
  const F = (key, label, type = 'text', required = false) => ({ key, name: key, label, type, required, options: [] });
  const form = { fields: [F('e', '이메일 주소', 'email', true), F('c1', '1) 권리자(신고인)명', 'text', true), F('c2', '2) 담당자명'), F('c3', '3) 전화번호'), F('c4', '2 권리자(신고인)의 권리', 'text', true), F('c5', '1) 권리 침해 쿠팡 상품번호', 'text', true), F('c6', '2) 권리 침해 판매자명', 'text', true), F('c7', '4. 신고사유 및 요청사항', 'textarea', true),
    F('k1', '1) 권리자 신분을 증명할 수 있는 서류 첨부여부', 'checkbox'), F('k2', '2-1) 권리를 증명할 수 있는 서류 첨부여부', 'checkbox'), F('k3', '3) 권리의 침해를 입증할 수 있는 자료 첨부여부 (선택 사항)', 'checkbox'), F('k4', '4) 위임장 및 대리인 신분증명 자료 첨부여부 (선택 사항)', 'checkbox'), F('k5', '위 내용을 동의합니다.', 'checkbox'), F('d', '접수일자', 'text', true), F('k6', '신고서 제출 동의', 'checkbox')] };
  const t = { body: '{판매자}가 상표(DUGN)을 도용', checkRequired: true, values: {}, byLabel: { '이메일 주소': 'a@b.c', '권리자(신고인)명': '홍길동', '담당자명': '홍길동', '전화번호': '010-0000-0000', '권리자(신고인)의 권리': '상표권', '쿠팡 상품번호': '{상품ID}', '판매자명': '{판매자}', '신고사유 및 요청사항': '{본문}', '접수일자': '{날짜}' } };
  t.byLabel['신고사유 및 요청사항'] = t.body;
  const [tg] = IPR.parseTargets('8790262924 - 22489012345 | ○○유한회사');
  assert.deepEqual([tg.productId, tg.url, tg.seller], ['8790262924', 'https://www.coupang.com/vp/products/8790262924', '○○유한회사']);
  const vals = Object.fromEntries(IPR.formValues(form, t, tg, '2026-11-28').map((v) => [v.key, v.value]));
  assert.deepEqual(vals, { e: 'a@b.c', c1: '홍길동', c2: '홍길동', c3: '010-0000-0000', c4: '상표권', c5: '8790262924', c6: '○○유한회사', c7: '○○유한회사가 상표(DUGN)을 도용', k1: '예', k2: '예', k5: '예', d: '2026-11-28', k6: '예' });   // 선택 사항(k3, k4)은 체크 안 함
  assert.deepEqual(IPR.missingRequired(form, t), []);
  t.values = { k1: '' }; assert.ok(!('k1' in Object.fromEntries(IPR.formValues(form, t, tg, '2026-11-28').map((v) => [v.key, v.value]))));   // 템플릿에서 끈 체크는 그대로 끔
  console.log('IP report fills the real form by field labels: all checks passed');
}

// 저작권 폴더: 등록번호로 등록증·복제물 사본·녹화본 짝짓기 → 상품별 템플릿 계획
{
  const IPR = await import('../../extension/lib/ipreport.js');
  const E = (path, size = 100, lm = 1) => ({ path, name: path.split('/').pop(), size, lastModified: lm });
  const entries = [E('저작권등록증/저작권등록증_C-2026-001047_DUGN 프리미엄 겨울 무봉제 심리스 여자 보온 기모 나시 세트 상세페이지.pdf'), E('복제물 사본 스캔/저작권 복제물 사본_C-2026-001047_DUGN 프리미엄 겨울 무봉제 심리스 여자 보온 기모 나시 세트 상세페이지.pdf'),
    E('복제물 사본 스캔/저작권 복제물 사본_C-2026-019829_늘어나는 릴 와이어 릴홀더 키링 어린이집 출결카드 도난 방지줄의 상세페이지.pdf'), E('저작권등록증/저작권등록증_C-2026-019829_늘어나는 릴.pdf'), E('녹화본/C-2026-019829 미리캔버스 레이어.mp4'),
    E('저작권등록증/저작권등록증_C-2025-060889_디유지엔 무언가.pdf'), E('저작권등록증/메모.txt')];
  const g = IPR.groupCopyrightFiles(entries);
  assert.deepEqual(g.map((x) => [x.key, !!x.cert, !!x.copy, x.recs.length]), [['C-2025-060889', true, false, 0], ['C-2026-001047', true, true, 0], ['C-2026-019829', true, true, 1]]);
  assert.equal(g[1].title, 'DUGN 프리미엄 겨울 무봉제 심리스 여자 보온 기모 나시 세트'); assert.equal(g[2].title, '늘어나는 릴 와이어 릴홀더 키링 어린이집 출결카드 도난 방지줄');   // '(의) 상세페이지' 뺌
  const tpls = [{ id: 'b', name: '저작권 – 상세페이지 도용', byLabel: { '권리자(신고인)의 권리': '저작권' }, files: [] }, { id: 't1', name: '저작권 – 나시', copyright: { key: 'C-2026-001047', sigs: IPR.copyrightPlan(g, [])[1].sigs }, files: [] }];
  assert.equal(IPR.copyrightBase(tpls).id, 'b');
  const plan = IPR.copyrightPlan(g, tpls);
  assert.deepEqual(plan.map((x) => [x.key, x.action, x.missing.join()]), [['C-2025-060889', 'new', '복제물 사본'], ['C-2026-001047', 'same', ''], ['C-2026-019829', 'new', '']]);
  g[1].recs.push(E('녹화본/C-2026-001047.mp4')); assert.equal(IPR.copyrightPlan(g, tpls)[1].action, 'update');   // 녹화본이 새로 생기면 고침
  assert.deepEqual(IPR.unusedFileIds([{ files: [{ id: 'a' }] }, { files: [{ id: 'b' }] }], ['a', 'c']), ['c']);   // 다른 템플릿이 쓰는 파일은 지우지 않음
  console.log('copyright folder pairs files by registration number: all checks passed');
}

// 마진 엑셀: 양식 만들기(다시 읽어도 같은 표) · 새 마진/적용일 읽기 · 날짜 여러 모양 · 목록에 없는 옵션
{
  const MX = await import('../../extension/lib/marginsheet.js'); const { makeXlsx } = await import('../../extension/lib/xlsxwrite.js'); const { fileToRecords } = await import('../../extension/lib/xlsx.js'); const S2 = await import('../../extension/lib/store.js');
  const d = { options: [{ option_id: '111', campaign: '71 리본', product_name: '리본 A' }, { option_id: '222', campaign: '72 리본', product_name: '리본 B' }], margins: [{ option_id: '111', effective_from: '', margin: 500, note: '' }], sales: {} };
  const rows = MX.marginTemplateRows(d, d.options, '2026-12-03', { 222: { product: 'DUGN 리본', option_name: '레드 2cm' } });
  assert.deepEqual(rows[1], ['71 리본', '111', '', '리본 A', 500, '', '', '']); assert.deepEqual(rows[2].slice(0, 5), ['72 리본', '222', 'DUGN 리본', '레드 2cm', '']);
  // 사장님이 채운 것처럼: 111 은 12-01 부터 900, 222 는 처음부터 1,200원 + 11/15 부터 1500 (줄 복사), 이상한 날짜 한 줄, 모르는 옵션 한 줄
  const filled = [rows[0], [...rows[1].slice(0, 5), 900, '2026-12-01', ''], [...rows[2].slice(0, 5), '1,200원', '', ''], [...rows[2].slice(0, 5), 1500, 46341, ''], ['72 리본', '222', '', '', '', 1600, '내일', ''], ['', '999', '', '', '', 100, '', '']];
  const buf = await makeXlsx([{ name: '마진 입력', rows: filled }, { name: '설명', rows: MX.MARGIN_GUIDE }]);
  const recs = await fileToRecords(buf.buffer, 'x.xlsx', ['옵션', '마진']);
  const r = MX.parseMarginRecords(recs, d, { year: 2026 });
  assert.deepEqual(r.items.map((x) => [x.option_id, x.margin, x.from, x.status]), [['111', 900, '2026-12-01', 'new'], ['222', 1200, '', 'new'], ['222', 1500, '2026-11-15', 'new']]);
  assert.deepEqual(r.unknown, ['999']); assert.equal(r.bad.length, 1); assert.match(r.bad[0], /내일/);
  assert.deepEqual(['2026.12.1', '12/5', '20261201', '2026년 12월 3일', 46357].map((v) => MX.parseDateCell(v, 2026)), ['2026-12-01', '2026-12-05', '2026-12-01', '2026-12-03', '2026-12-01']);
  for (const x of r.items) S2.setMargin(d, x.option_id, x.margin, x.from, 'x');
  const lk = S2.marginLookup(d); assert.deepEqual([lk('111', '2026-11-30'), lk('111', '2026-12-02'), lk('222', '2026-11-01'), lk('222', '2026-11-20')], [500, 900, 1200, 1500]);   // 적용일 전에는 예전 마진
  const r2 = MX.parseMarginRecords(recs, d, { year: 2026 }); assert.ok(r2.items.every((x) => x.status === 'same'));   // 같은 파일을 다시 올리면 바뀔 것 없음
  console.log('margin Excel template and upload with effective dates: all checks passed');
}

// 소싱계산기 시트로 바로 마진 · 목록에 아직 없는 이름은 기억했다가 새 캠페인 옵션이 들어오면 자동으로
{
  const MX = await import('../../extension/lib/marginsheet.js'); const S2 = await import('../../extension/lib/store.js');
  const rows = [[null], [null, 'No.', '소싱 상품\n메인 키워드', '시즌', '적정원가 계산', null, null, null, '국내사입', null, null, null, null, null, '해외사입'], [null, null, null, null, '판매가격', '쿠팡 판매수수료', '물류', '적정원가', '링크', '원가', '국내 최종원가', '마진', '마진율', '제로 ROAS', '링크', '원가', 'KR 원가', '최종원가', '마진'],
    [null, 1, '비치타올', '시즌', 7900, 0.108, 2800, 400, '', 3400, 6480, 481.48, 0.06, 18, '', 6.3, 1890, 4970, 1991.48], [null, 2, '체크 레드 루돌프 2.5cm 4.57m 1개', '시즌', 9900, 0.108, 2650, 1400, '', '', 2915, 5808.88, 0.5, 1.8, '', 2.4, 840, 3755, 3813.88], [null, 3, '1개 구츄리 1.0cm 25YD', '시즌', 9900, 0.108, 2650, 1400, '', '', 2915, 5808.88, 0.5, 1.8, '', 2.4, 840, 3755, 4968.88], [null, 133, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, null, 0]];
  const list = MX.parseSourcingMargins(rows);
  assert.deepEqual(list.map((x) => [x.name, x.margin]), [['비치타올', 1991], ['체크 레드 루돌프 2.5cm 4.57m 1개', 3814], ['1개 구츄리 1.0cm 25YD', 4969]]);   // 해외사입(마지막 '마진' 칸), 원 단위 반올림
  const d = { options: [{ option_id: '71a', campaign: '71 리본', product_name: 'DUGN 크리스마스 포장 리본, 1개, 4.57m, 체크 레드 루돌프 2.5cm' }, { option_id: '71b', campaign: '71 리본', product_name: 'DUGN 크리스마스 포장 리본, 1개, 4.57m, 체크 그린 루돌프 2.5cm' }], margins: [], sales: {} };
  const mm = MX.matchSourcingMargins(d, list, '2026-12-04'); const picks = Object.fromEntries(mm.rows.map((r) => [r.option_id, r.pick]));
  assert.deepEqual(mm.rows.map((r) => [r.option_id, r.pick, r.sure]), [['71a', '체크 레드 루돌프 2.5cm 4.57m 1개', true], ['71b', '', false]]);   // 같은 캠페인의 짝 없는 옵션은 직접 고르기 줄
  const m = MX.sourcingItems(mm.rows, picks, list, '2026-12-04');
  assert.deepEqual(m.items.map((x) => [x.option_id, x.margin, x.from, x.status]), [['71a', 3814, '', 'new']]); assert.deepEqual(m.unmatched.map((x) => x.name), ['비치타올', '1개 구츄리 1.0cm 25YD']);
  d.marginRules = MX.mergeMarginRules([], m.unmatched, '2026-12-04'); assert.deepEqual(d.marginRules.map((x) => x.name), ['1개 구츄리 1.0cm 25YD']);   // 낱말 하나짜리(비치타올)는 기억하지 않음
  // 다음 날 72번 옵션이 광고센터에서 들어옴 → 이름이 같은 옵션에 마진이 자동으로
  d.pendingCampaignOptions = { '72 리본': { at: '2026-12-05', via: 'data', options: [{ option_id: '72a', name: 'DUGN 크리스마스 포장 리본, 1개, 25YD, 구츄리 1.0cm' }, { option_id: '72b', name: 'DUGN 크리스마스 포장 리본, 1개, 25YD, 구츄리 2.0cm' }] } };
  S2.applyPendingCampaignOptions(d, '72 리본');
  const lk = S2.marginLookup(d); assert.equal(lk('72a', '2026-12-05'), 4969); assert.equal(lk('72b', '2026-12-05'), 0);
  S2.setMargin(d, '72b', 999, '', 'x'); d.marginRules.push({ name: '1개 구츄리 2.0cm 25YD', tokens: S2.nameTokens('1개 구츄리 2.0cm 25YD'), margin: 4899, from: '' }); S2.applyMarginRules(d); assert.equal(S2.marginLookup(d)('72b', '2026-12-05'), 999);   // 이미 마진이 있으면 건드리지 않음
  console.log('sourcing sheet margins and remembered names for new campaigns: all checks passed');
}

// 느슨한 이름 비교: 25YD = 22.86m, 1.0cm = 1cm, 띄어쓰기·순서 무시 · 치수가 다르면 짝 아님 · 애매하면 자동으로 넣지 않음
{
  const S2 = await import('../../extension/lib/store.js');
  const sc = (a, b) => S2.nameScore(S2.nameParts(a), S2.nameParts(b));
  assert.equal(sc('1개 구츄리 1.0cm 25YD', '1개, 22.86m, 구츄리 1cm'), 1);
  assert.equal(sc('1개 체크 레드그린 2.0cm 15YD', '체크 레드 그린 2cm 13.72m 1개'), 1);
  assert.equal(sc('1개 프리미엄 루돌프 2.5cm 10YD', '1개, 9.14m, 루돌프 프리미엄 2.5cm'), 1);
  assert.equal(sc('1개 구츄리 1.0cm 25YD', '1개, 22.86m, 구츄리 1.5cm'), 0);   // 폭이 다르면 0
  assert.ok(sc('1개 스노우나이트 레드 1.5cm 25YD', '1개, 22.86m, 스노우 나이트 레드 1.5cm') >= 0.85);
  const mid = sc('1개 솔방울 화이트 1.6cm 25YD', '1개, 22.86m, 솔방울 1.6cm');   // 낱말 하나 빠짐 → 애매
  assert.ok(mid >= 0.45 && mid < 0.95, String(mid));
  const d = { options: [{ option_id: 'a', campaign: '72', product_name: 'DUGN 리본, 1개, 22.86m, 구츄리 1cm' }, { option_id: 'b', campaign: '72', product_name: 'DUGN 리본, 1개, 22.86m, 소나무 1cm' }], margins: [], sales: {},
    marginRules: [{ name: '1개 구츄리 1.0cm 25YD', margin: 4969 }, { name: '1개 소나무 화이트 1.0cm 25YD', margin: 4059 }, { name: '1개 소나무 레드 1.0cm 25YD', margin: 4058 }] };
  const ap = S2.applyMarginRules(d); assert.deepEqual(ap.map((x) => [x.option_id, x.margin]), [['a', 4969]]);   // '소나무' 는 화이트·레드 중 어느 것인지 몰라 넣지 않음
  const sug = S2.marginRuleSuggestions(d); assert.deepEqual(sug.map((x) => [x.option_id, x.sure, x.ranked.length]), [['b', false, 2]]);   // 대신 골라 달라고
  console.log('fuzzy option name matching with yard/meter and manual review: all checks passed');
}

// 마진 엑셀: 아직 목록에 없는 옵션ID 도 (캠페인 칸 '72' → 실제 캠페인 이름)
{
  const MX = await import('../../extension/lib/marginsheet.js');
  const names = ['71. 크리스마스 포장 리본 신형_261201_300%', '72. 크리스마스 포장 리본 구형_261202', '7. 다른 것'];
  assert.equal(MX.resolveCampaign('72', names), names[1]); assert.equal(MX.resolveCampaign('7', names), names[2]); assert.equal(MX.resolveCampaign('9', names), '');
  const r = MX.parseMarginRecords([{ 캠페인: '72', 옵션ID: '941', 옵션명: '구츄리 1.0cm', '새 마진': 4969, 적용일: '' }, { 캠페인: '72', 옵션ID: '942', 옵션명: '사선', '새 마진': '', 적용일: '' }], { options: [], margins: [], sales: {} }, { year: 2026 });
  assert.deepEqual(r.unknownItems.map((u) => [u.option_id, u.margin, u.campaign, u.name]), [['941', 4969, '72', '구츄리 1.0cm']]); assert.deepEqual(r.unknown, ['941']);
  console.log('margin upload accepts option IDs not listed yet: all checks passed');
}

// 마진 엑셀의 캠페인이 운영 중이고, 옵션이 운영하지 않는 예전 캠페인(18번)에 붙어 있으면 → 옮김 + 마진은 새 캠페인 시작일부터
{
  const MX = await import('../../extension/lib/marginsheet.js'); const S2 = await import('../../extension/lib/store.js');
  const C18 = '18. 크리스마스 리본_300%', C72 = '72. 크리스마스 리본 구형_300%_261202';
  const d = { options: [{ option_id: 'a', campaign: C18, product_name: '구츄리 1.0cm' }, { option_id: 'b', campaign: C72, product_name: '체크' }, { option_id: 'c', campaign: C18, product_name: '새것' }], margins: [{ option_id: 'a', effective_from: '', margin: 5204, note: '' }], sales: {} };
  const r = MX.parseMarginRecords([{ 캠페인: '72', 옵션ID: 'a', '새 마진': 4969, 적용일: '' }, { 캠페인: '72', 옵션ID: 'b', '새 마진': 4934, 적용일: '' }, { 캠페인: '72', 옵션ID: 'c', '새 마진': 3000, 적용일: '' }], d, { year: 2026 });
  MX.planCampaignMoves(d, r.items, { names: [C18, C72], status: { [C18]: 'ended', [C72]: 'running' }, startOf: (c) => (c === C72 ? '2026-12-02' : ''), today: '2026-12-04' });
  assert.deepEqual(r.items.map((x) => [x.option_id, !!x.move, x.from, x.status]), [['a', true, '2026-12-02', 'new'], ['b', false, '', 'new'], ['c', true, '', 'new']]);   // 마진 있던 a 는 시작일부터, 마진 없던 c 는 처음부터
  for (const x of r.items) { if (x.move) { S2.setLinkHistory(d, [x.option_id], x.move.from, x.move.start); d.options.find((o) => o.option_id === x.option_id).campaign = x.camp; } S2.setMargin(d, x.option_id, x.margin, x.from, ''); }
  const lk = S2.marginLookup(d); assert.deepEqual([lk('a', '2025-12-10'), lk('a', '2026-12-03')], [5204, 4969]);   // 작년 장부는 그대로
  assert.deepEqual(d.linkHistory.a.map((x) => [x.campaign, x.until]), [[C18, '2026-12-01']]);
  console.log('margin upload moves options off inactive old campaigns: all checks passed');
}

// 적용일 '처음부터' 라고 쓰면 마진이 있던 옵션도 처음부터 바꿈
{
  const MX = await import('../../extension/lib/marginsheet.js');
  const C71 = '71. 리본'; const d = { options: [{ option_id: 'x', campaign: C71, product_name: 'n' }], margins: [{ option_id: 'x', effective_from: '', margin: 6947, note: '' }], sales: {} };
  const r = MX.parseMarginRecords([{ 캠페인: C71, 옵션ID: 'x', '새 마진': 4304, 적용일: '처음부터' }], d, { year: 2026 });
  MX.planCampaignMoves(d, r.items, { names: [C71], status: { [C71]: 'running' }, startOf: () => '2026-12-01', today: '2026-12-04' });
  assert.deepEqual(r.items.map((x) => [x.from, x.status, x.prev]), [['', 'change', 6947]]);
  console.log("effective date '처음부터' replaces the margin from the beginning: all checks passed");
}

// 주문 API → 장부 판매: 엑셀·화면으로 받은 날은 그대로, API 날만 채움
{
  const CP = await import('../../extension/lib/cpapi.js');
  const d = { sales: { '2026-12-02': { 111: { option_id: '111', revenue: 9000, quantity: 1, source: undefined } } } };
  const byDay = CP.ordersByDay([{ paidAt: Date.UTC(2026, 11, 2, 3), orderItems: [{ vendorItemId: 111, salesQuantity: 1, unitSalesPrice: '9900', productName: 'DUGN 리본' }] }, { paidAt: Date.UTC(2026, 11, 3, 3), orderItems: [{ vendorItemId: 111, salesQuantity: 2, unitSalesPrice: '9900', productName: 'DUGN 리본' }, { vendorItemId: 222, salesQuantity: 1, unitSalesPrice: '5000' }] }]);
  const r = CP.salesFromOrders(d, byDay, { from: '2026-12-02', to: '2026-12-04', names: { 111: { product_name: 'DUGN 리본', option_name: 'DUGN 리본, 레드' } } });
  assert.deepEqual(r.kept, ['2026-12-02']); assert.deepEqual(Object.keys(r.days), ['2026-12-03', '2026-12-04']);
  assert.deepEqual([r.days['2026-12-03']['111'].revenue, r.days['2026-12-03']['111'].quantity, r.days['2026-12-03']['111'].option_name, r.days['2026-12-03']['111'].sales_type, r.days['2026-12-03']['111'].source], [19800, 2, 'DUGN 리본, 레드', '로켓그로스', 'api']);
  assert.deepEqual(r.days['2026-12-04'], {});   // 주문이 없는 날은 빈 날
  console.log('Rocket Growth orders API fills ledger sales without touching Excel days: all checks passed');
}

// 반품·취소 API: 개인정보는 버리고, 완료된 반품·취소 수량을 그 주문의 결제일 판매에서 뺌
{
  const CP = await import('../../extension/lib/cpapi.js');
  const raw = [{ receiptId: 1, orderId: 900, receiptType: 'RETURN', receiptStatus: 'RETURNS_COMPLETED', createdAt: '2026-12-03T10:00:00', requesterName: '홍길동', requesterPhoneNumber: '010-0000-0000', requesterAddress: '서울', returnItems: [{ vendorItemId: 111, cancelCount: 1, purchaseCount: 2 }] }];
  const slim = CP.slimReturns(raw, 'RETURN');
  assert.deepEqual(slim, [{ orderId: '900', option_id: '111', qty: 1, type: 'RETURN', status: 'RETURNS_COMPLETED', at: '2026-12-03' }]);
  assert.ok(!JSON.stringify(slim).includes('홍길동') && !JSON.stringify(slim).includes('010'));
  const orders = [{ orderId: 900, paidAt: Date.UTC(2026, 11, 2, 3), orderItems: [{ vendorItemId: 111, salesQuantity: 2, unitSalesPrice: '9,900' }] }, { orderId: 901, paidAt: Date.UTC(2026, 11, 2, 4), orderItems: [{ vendorItemId: 111, salesQuantity: 1, unitSalesPrice: '9900' }, { vendorItemId: 222, salesQuantity: 1, unitSalesPrice: '5000' }] }];
  const net = CP.netOrdersByDay(orders, [...slim, { orderId: '901', option_id: '222', qty: 3, type: 'CANCEL' }, { orderId: '555', option_id: '111', qty: 1, type: 'RETURN' }]);
  const a = net.byDay['2026-12-02']['111'], b = net.byDay['2026-12-02']['222'];
  assert.deepEqual([a.quantity, a.revenue, a.returns, a.gross_qty, b.quantity, b.revenue, b.cancels], [2, 19800, 1, 3, 0, 0, 1]);   // 취소 3개라도 주문 수량(1)까지만
  assert.deepEqual([net.matched, net.unmatched], [2, 1]);
  const r = CP.salesFromOrders({ sales: {} }, net.byDay, { from: '2026-12-02', to: '2026-12-02' });
  assert.deepEqual([r.days['2026-12-02']['111'].returns, r.days['2026-12-02']['111'].gross_qty, r.days['2026-12-02']['222'].cancels], [1, 3, 1]);
  // 호출: 반품완료(CC) 와 취소(CANCEL) 를 따로, 다음 쪽(nextToken)까지
  const calls = []; const fetchImpl = async (url) => { const u = new URL(url); calls.push(Object.fromEntries(u.searchParams)); const tok = u.searchParams.get('nextToken'); const st = u.searchParams.get('status');
    const data = st === 'CC' ? (tok ? [] : raw) : [{ orderId: 901, receiptType: 'CANCEL', receiptStatus: 'CANCEL_COMPLETED', createdAt: '2026-12-03', returnItems: [{ vendorItemId: 222, cancelCount: 1 }] }];
    return new Response(JSON.stringify({ code: 200, data, nextToken: st === 'CC' && !tok ? 'p2' : '' }), { status: 200 }); };
  const rr = await CP.returnsRange({ vendorId: 'A1', accessKey: 'k', secretKey: 's' }, '2026-12-01', '2026-12-04', { fetchImpl, gap: 0 });
  assert.deepEqual(calls.map((c) => [c.status || '', c.cancelType || '', c.nextToken || '', c.createdAtFrom]), [['CC', '', '', '2026-12-01'], ['CC', '', 'p2', '2026-12-01'], ['', 'CANCEL', '', '2026-12-01']]);
  assert.deepEqual(rr.returns.map((x) => [x.orderId, x.type, x.qty]), [['900', 'RETURN', 1], ['901', 'CANCEL', 1]]);
  console.log('returns API subtracts completed returns/cancels from the paid day without keeping PII: all checks passed');
}

// 판매가 확인: 상품 조회 API 의 로켓그로스 판매가 → 지난번과 비교, 새 마진 제안
{
  const CP = await import('../../extension/lib/cpapi.js');
  const fetchImpl = async (url) => { const id = new URL(url).pathname.split('/').pop();
    const data = id === '10' ? { sellerProductName: 'DUGN 리본', statusName: '승인완료', items: [{ itemName: '레드', rocketGrowthItemData: { vendorItemId: 111, priceData: { salePrice: 12900, originalPrice: 15000 } } }, { itemName: '판매자배송', marketPlaceItemData: { vendorItemId: 999 } }] } : { sellerProductName: 'DUGN 가방', items: [{ itemName: '블랙', rocketGrowthItemData: { vendorItemId: 222, priceData: { salePrice: 5000 } } }] };
    return new Response(JSON.stringify({ code: 'SUCCESS', data }), { status: 200 }); };
  const pp = await CP.productPrices({ vendorId: 'A1', accessKey: 'k', secretKey: 's' }, ['10', '20'], { fetchImpl, gap: 0 });
  assert.deepEqual(pp.prices.map((x) => [x.option_id, x.price]), [['111', 12900], ['222', 5000]]);
  assert.deepEqual(Object.keys(pp.items), ['111', '222']); assert.equal(pp.items['111'].product_id, '10');
  const first = CP.priceChanges({}, pp.prices, '2026-12-03'); assert.equal(first.changes.length, 0);   // 처음은 기록만
  const second = CP.priceChanges(first.prices, [{ option_id: '111', price: 11900 }, { option_id: '222', price: 5000 }], '2026-12-04');
  assert.deepEqual(second.changes.map((x) => [x.option_id, x.from, x.to, x.date]), [['111', 12900, 11900, '2026-12-04']]);
  assert.deepEqual(second.prices['111'], { price: 11900, since: '2026-12-04', prev: 12900 }); assert.equal(second.prices['222'].since, '2026-12-03');
  assert.equal(CP.marginAfterPrice(3000, 12900, 11900), Math.round(3000 - 1000 * (1 - 0.108 * 1.1)));   // 1000원 내리면 마진 881원 줄어듦
  console.log('product API sale-price changes are detected with a suggested margin: all checks passed');
}

// 직접 받은 판매 파일: 날짜는 받은 화면 주소에서만 (하루일 때), 모르면 '어제' 로 짐작하지 않음
{
  const IM = await import('../../extension/lib/importer.js');
  assert.equal(IM.dateFromUrl('https://wing.coupang.com/tenants/business-insight/sales-analysis?start_date=2026-12-04&end_date=2026-12-04'), '2026-12-04');
  assert.equal(IM.dateFromUrl('https://wing.coupang.com/x?start_date=20261204&end_date=20261204'), '2026-12-04');
  assert.equal(IM.dateFromUrl('https://wing.coupang.com/x?start_date=2026-12-01&end_date=2026-12-04'), null);   // 여러 날 합계는 하루로 못 넣음
  assert.equal(IM.dateFromUrl('https://wing.coupang.com/tenants/business-insight/sales-analysis'), null);
  assert.equal(IM.dateFromUrl(''), null);
  console.log('manually downloaded sales files are dated from the page URL, never guessed as yesterday: all checks passed');
}

// 목표효율: 직접 적은 값이 보고서로 채운 날의 물려받은 값(예전에 읽은 499%)을 이긴다 + 추천
{
  const S3 = await import('../../extension/lib/store.js');
  const C = '72. 리본'; const d = { ads: { '2026-12-01': { [C]: { campaign: C, target_roas: 4.99, spend: 10000, ad_revenue: 50000, source: 'screen' } }, '2026-12-05': { [C]: { campaign: C, target_roas: 4.99, spend: 10000, ad_revenue: 40000, source: 'report' } }, '2026-12-06': { [C]: { campaign: C, target_roas: 4.99, spend: 10000, ad_revenue: 40000, source: 'report' } } } };
  S3.setTargetRoas(d, C, 4.49, '2026-12-05'); const n = S3.applyTargetLog(d, C);
  assert.equal(n, 2); assert.deepEqual([d.ads['2026-12-01'][C].target_roas, d.ads['2026-12-05'][C].target_roas, d.ads['2026-12-06'][C].target_roas], [4.99, 4.49, 4.49]);
  assert.equal(S3.targetAt(d, C, '2026-12-04'), null); assert.equal(S3.targetAt(d, C, '2026-12-07'), 4.49);
  const band = { min: 1.0, good: 1.5 };   // 제로 300% → 허용 300~450%, 가운데 375%
  const up = S3.recommendTarget({ roas: 2.5, spend: 50000, clicks: 200, orders: 10 }, 3, band, 4.0);   // 손해: 목표 400% 에 실제 250% → 600% 이지만 한 번에 30%(520%)까지
  assert.deepEqual([up.dir, up.value], ['up', 5.2]);
  const down = S3.recommendTarget({ roas: 6.0, spend: 50000, clicks: 200, orders: 10 }, 3, band, 5.0);   // 여유: 5.0 × 3.75/6 = 3.125 → 15%까지만(4.25) → 4.3
  assert.deepEqual([down.dir, down.value], ['down', 4.3]);
  assert.equal(S3.recommendTarget({ roas: 4.0, spend: 50000, clicks: 200, orders: 10 }, 3, band, 4.49).dir, 'keep');
  assert.equal(S3.recommendTarget({ roas: 1.0, spend: 3000, clicks: 10, orders: 1 }, 3, band, 4.0).dir, 'keep');   // 데이터 적음
  assert.deepEqual(S3.recommendTarget({ roas: 2.0, spend: 50000, clicks: 200, orders: 10 }, 3, band, null).value, 3.8);   // 목표 모름 → 가운데
  console.log('target ROAS log overrides stale inherited values and recommendations are bounded: all checks passed');
}

// 목표효율 한꺼번에 적기: 번호·이름·복사한 표 줄
{
  const MX = await import('../../extension/lib/marginsheet.js');
  const names = ['72. 리본 원단', '71. 리본', '18. 리본 예전', '5. 가방'];
  const r = MX.parseTargetLines('72 449%\n71. 리본 500%\n5. 가방\t운영중\t30,000\t350\n없는캠페인 300%\n\n72. 리본 원단 460%', names);
  assert.deepEqual(r.items.map((x) => [x.campaign, x.value]), [['72. 리본 원단', 4.6], ['71. 리본', 5], ['5. 가방', 3.5]]);
  assert.deepEqual(r.bad, ['없는캠페인 300%']);
  console.log('bulk target ROAS lines are matched to campaigns: all checks passed');
}

// 같은 번호 캠페인이 여럿이면 운영 중인 것 / 최근 날짜
{
  const MX = await import('../../extension/lib/marginsheet.js');
  const names = ['66. 양털 작업복 바지_251020', '66. 양털 작업복 바지_261022', '0. 소량 재고 및 광고 안 도는 것들', '6. 가방'];
  assert.equal(MX.campaignByNumber('66', names), '66. 양털 작업복 바지_261022');
  assert.equal(MX.campaignByNumber('66', names, { '66. 양털 작업복 바지_251020': 'running', '66. 양털 작업복 바지_261022': 'ended' }), '66. 양털 작업복 바지_251020');
  assert.equal(MX.campaignByNumber('6', names), '6. 가방');
  const r = MX.parseTargetLines('66 520%\n0 1000%', names);
  assert.deepEqual(r.items.map((x) => [x.campaign, x.value]), [['66. 양털 작업복 바지_261022', 5.2], ['0. 소량 재고 및 광고 안 도는 것들', 10]]);
  console.log('campaign numbers shared by old and new campaigns pick the running/latest one: all checks passed');
}

// 실시간: 주문 API 로 만든 오늘 판매 줄도 실시간 계산에 그대로 들어간다 (윙 판매 화면 대신)
{
  const CP = await import('../../extension/lib/cpapi.js'); const RT = await import('../../extension/lib/realtime.js');
  const now = new Date(); const t = RT.todayIso(now); const C = '72. 리본';
  const by = CP.ordersByDay([{ orderId: 1, paidAt: Date.now() - 60000, orderItems: [{ vendorItemId: 111, salesQuantity: 3, unitSalesPrice: '10,000', productName: 'DUGN 리본 레드' }] }]);
  const sales = Object.values(Object.values(by)[0] || {}).map((x) => ({ date: t, option_id: x.option_id, product_name: x.product_name, option_name: x.product_name, product_id: '', revenue: x.revenue, quantity: x.quantity, sales_type: '로켓그로스', source: 'api' }));
  const d = { options: [{ option_id: '111', campaign: C, product_name: 'DUGN 리본 레드' }], margins: [{ option_id: '111', effective_from: '', margin: 3000, note: '' }], sales: {}, ads: {}, ignore: { ids: [], words: [] } };
  const snap = RT.computeSnapshot(d, sales, [{ campaign: C, spend: 5000, ad_revenue: 20000 }], now);
  assert.deepEqual([snap.camps[C].revenue, snap.camps[C].qty, snap.camps[C].margin], [30000, 3, 9000]);
  console.log('realtime snapshot accepts orders-API sales rows: all checks passed');
}

// 실시간 '지금 할 일': 손해 캠페인은 목표 올리기, 효율 좋고 예산이 거의 소진된 캠페인은 예산 늘리기, 작은 캠페인은 조용히
{
  const S4 = await import('../../extension/lib/store.js');
  const d = { ads: { '2026-12-09': { A: { budget: 100000 }, B: { budget: 100000 } } }, zeroRoas: { A: [{ from: '', value: 3 }], B: [{ from: '', value: 3 }], C: [{ from: '', value: 3 }] }, margins: [], options: [] };
  const snap = { camps: {
    A: { spend: 80000, ad_roas: 1.8, profit: -30000, clicks: 300, ad_orders: 12, target_roas: 4.7 },   // 하한 300% 의 80%(240%) 밑, 손해
    B: { spend: 75000, ad_roas: 5.0, profit: 40000, clicks: 300, ad_orders: 20 },                        // 여유 + 예산 75% 사용
    C: { spend: 10000, ad_roas: 0.5, profit: -8000, clicks: 20, ad_orders: 1 } } };                      // 광고비 작아 제외
  const acts = S4.rtActions(d, snap, '2026-12-10');
  assert.deepEqual(acts.map((a) => [a.campaign, a.kind, a.value ?? null]), [['A', 'up', 6.1], ['B', 'budget', null]]);
  console.log('realtime actions suggest raising targets or budgets only where it matters: all checks passed');
}

// 실시간: 어제 '같은 시각(분까지)' — 판매는 결제 시각으로 정확히, 광고비는 어제 기록 사이를 시간 비례로
{
  const RT = await import('../../extension/lib/realtime.js'); const CP = await import('../../extension/lib/cpapi.js');
  const iso = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  const today = new Date(); today.setHours(13, 27, 0, 0); const t = iso(today); const yd = new Date(today); yd.setDate(yd.getDate() - 1); const y = iso(yd);
  const at = (h, m) => { const x = new Date(yd); x.setHours(h, m, 0, 0); return x.getTime(); };
  const C = '72. 리본'; const d = { options: [{ option_id: '111', campaign: C, product_name: 'DUGN 리본' }], margins: [{ option_id: '111', effective_from: '', margin: 3000, note: '' }], ads: { [y]: { [C]: { spend: 240000 } } }, sales: {} };
  const store = { [y]: [{ at: at(13, 0), hour: 13, total: { spend: 60000 } }, { at: at(18, 0), hour: 18, total: { spend: 120000 } }] };
  const orders = [{ orderId: 1, paidAt: at(10, 0), orderItems: [{ vendorItemId: 111, salesQuantity: 2, unitSalesPrice: '10000', productName: 'DUGN 리본' }] }, { orderId: 2, paidAt: at(13, 20), orderItems: [{ vendorItemId: 111, salesQuantity: 1, unitSalesPrice: '10000', productName: 'DUGN 리본' }] }, { orderId: 3, paidAt: at(13, 40), orderItems: [{ vendorItemId: 111, salesQuantity: 5, unitSalesPrice: '10000', productName: 'DUGN 리본' }] }];
  const rowsFor = (os, day) => Object.values(Object.fromEntries(Object.entries(CP.ordersByDay(os)).map(([k, v]) => [k, v]))[day] || {}).map((x) => ({ option_id: x.option_id, product_name: x.product_name, option_name: x.product_name, revenue: x.revenue, quantity: x.quantity }));
  // ordersByDay 는 한국 시각으로 날짜를 나눈다 → 이 시험은 한국 시각 날짜가 같은 환경에서만 의미가 있어, 날짜 열쇠는 그대로 넘김
  const r = RT.ydaySameTime(d, store, { at: today.getTime(), date: t }, orders, (os, day) => { const by = CP.ordersByDay(os); const k = Object.keys(by).find((x) => x <= day) || day; return rowsFor(os, k); });
  assert.equal(Math.round(r.spend), 65400);   // 13:00 60,000 → 18:00 120,000 사이 27분 = 60,000 + 60,000×27/300 (5,400)
  assert.deepEqual([r.revenue, r.qty, r.spendGapMin], [30000, 3, 27]);   // 13:27 전 결제 3개만
  console.log("realtime compares with yesterday at the same minute: all checks passed");
}
