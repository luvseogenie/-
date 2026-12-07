// 판매 리포트 파일(xlsx/csv) → 저장. 팝업, 앱 페이지, 백그라운드에서 공통으로 쓴다.
import * as S from './store.js';
import { fileToRecords, fileHeaders } from './xlsx.js';
import { normalizeSales, normalizeAds, parseDate, yesterdayIso, lastHeaders } from './parse.js';
import { isAdReport, normalizeAdReport } from './adreport.js';
import { todayIso, KEY_RT_SALES } from './realtime.js';
import { isInventoryTable, normalizeInventory } from './inventory.js';
export { lastHeaders };
export async function logHeaders(kind, filename) { try { const { logs = [] } = await chrome.storage.local.get('logs'); logs.push(`${new Date().toLocaleString('ko-KR')} [파일 헤더] ${kind} ${filename || ''}: ${(lastHeaders[kind] || []).join(' | ')}`); await chrome.storage.local.set({ logs: logs.slice(-100) }); } catch { /* 무시 */ } }

// 파일명에 '20250901~20250901' 처럼 기간이 있고 시작=끝이면 그 날짜가 데이터 날짜다.
// (파일명의 단독 날짜는 다운로드한 날일 수 있어 사용자가 고른 날짜보다 뒤로 둔다)
export function dateFromReportName(filename) {
  const m = String(filename || '').match(/(20\d{2})[.\-]?(\d{2})[.\-]?(\d{2})\s*[~\-_]\s*(20\d{2})[.\-]?(\d{2})[.\-]?(\d{2})/);
  if (m && m[1] + m[2] + m[3] === m[4] + m[5] + m[6]) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}

export const NO_DATE_MSG = '파일 이름에도 받은 화면 주소에도 날짜가 없어 어느 날 판매인지 알 수 없어 저장하지 않았습니다 — 데이터 → 📂 판매 리포트 파일 올리기에서 날짜를 확인하고 올려 주세요';
// 다운로드 주소(받은 화면)의 날짜: start_date 와 end_date 가 같은 하루일 때만
export function dateFromUrl(u) {
  try { const q = new URL(u).searchParams; const a = q.get('start_date') || q.get('startDate') || q.get('fromDate'), b = q.get('end_date') || q.get('endDate') || q.get('toDate') || a; const iso = (x) => { const m = String(x || '').match(/^(20\d{2})-?(\d{2})-?(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; }; return iso(a) && iso(a) === iso(b) ? iso(a) : null; } catch { return null; }
}
// strict: 사람이 직접 받은 파일처럼 날짜를 모르면 '어제' 로 짐작하지 않고 저장하지 않는다
export async function importSalesFile(buf, filename, date, { strict = false } = {}) {
  const records = await fileToRecords(buf, filename, ['옵션', '매출']);
  if (!records.length) throw new Error('파일에서 옵션ID·매출 열이 있는 표를 찾지 못했습니다. "상품별 판매 리포트" 파일이 맞는지 확인하세요.');
  date = dateFromReportName(filename) || date || parseDate(filename) || (strict ? null : yesterdayIso());
  if (!date) throw new Error(NO_DATE_MSG);
  const rows = normalizeSales(records, date);
  await logHeaders('sales', filename);
  if (!rows.length) throw new Error(`표는 찾았지만 인식된 행이 없습니다 (헤더: ${Object.keys(records[0]).join(', ')})`);
  // 오늘(하루가 안 끝난) 판매는 장부에 넣지 않고 실시간 ROAS 용으로만 둔다
  if (date >= todayIso()) { await chrome.storage.local.set({ [KEY_RT_SALES]: { date, at: Date.now(), rows } }); return { date, saved: rows.length, records, realtime: true, unmapped: 0 }; }
  const d = await S.load();
  const n = S.upsertSales(d, rows);
  await S.save(d);
  return { date, saved: n, records, unmapped: S.unmappedOptionIds(d).length };
}

export async function importAdsFile(buf, filename, date, { strict = false } = {}) {
  const records = await fileToRecords(buf, filename, ['캠페인']);
  if (!records.length) throw new Error('파일에서 캠페인 열이 있는 표를 찾지 못했습니다.');
  date = dateFromReportName(filename) || date || parseDate(filename) || (strict ? null : yesterdayIso());
  if (!date) throw new Error(NO_DATE_MSG.replace('판매', '광고'));
  const rows = normalizeAds(records, date);
  if (!rows.length) throw new Error('표는 찾았지만 인식된 캠페인 행이 없습니다.');
  const d = await S.load(); const n = S.upsertAds(d, rows); await S.save(d);
  return { date, saved: n, records };
}

// 광고센터 '보고서' 파일 (키워드·옵션별 일별 성과)
export async function importAdReportFile(buf, filename, date) {
  const records = await fileToRecords(buf, filename, ['캠페인']);
  if (!records.length) {
    // 제목 줄만 있고 데이터가 0줄인 보고서: 쿠팡이 아직 그 날을 집계하기 전(다음날 오전)이거나 광고가 없던 기간. 오류가 아니라 '빈 보고서'로 돌려준다
    const hdr = await fileHeaders(buf, filename, ['캠페인']);
    if (hdr && isAdReport(hdr)) { lastHeaders.adreport = hdr; const d0 = dateFromReportName(filename) || date || null; return { kind: 'adreport', empty: true, saved: 0, filled: 0, skippedFill: [], date: d0, from: d0, to: d0, days: 0, campaigns: 0, records: [] }; }
    throw new Error('광고 보고서 파일이 아닙니다 (캠페인·키워드/옵션·노출 열이 필요합니다)');
  }
  if (!isAdReport(Object.keys(records[0]))) throw new Error('광고 보고서 파일이 아닙니다 (캠페인·키워드/옵션·노출 열이 필요합니다)');
  lastHeaders.adreport = Object.keys(records[0]);
  await logHeaders('adreport', filename);
  const rows = normalizeAdReport(records, dateFromReportName(filename) || date || null);
  if (!rows.length) throw new Error('보고서에서 인식된 행이 없습니다 (날짜·캠페인 열을 확인하세요)');
  const d = await S.load(); const n = S.upsertAdRows(d, rows);
  const ds = [...new Set(rows.map((r) => r.date))].sort();
  const maxDate = await S.safeEndIso();   // 예약 시각 전에는 어제 값을 장부에 넣지 않는다 (아직 덜 잡힌 숫자)
  const filled = S.fillAdsFromReport(d, ds.filter((x) => x <= maxDate));   // 광고 관리 화면 값이 없는 날은 보고서 합으로 장부 광고 값을 채운다
  await S.save(d);
  return { kind: 'adreport', saved: n, filled, skippedFill: ds.filter((x) => x > maxDate), date: ds[ds.length - 1], from: ds[0], to: ds[ds.length - 1], days: ds.length, campaigns: new Set(rows.map((r) => r.campaign)).size, records };
}

// 파일 헤더를 보고 판매 리포트인지 광고 보고서인지 판단해 저장한다.
// 로켓그로스 재고 엑셀 (윙 재고 화면에서 받은 파일) → 오늘 날짜 재고로 저장
export async function importInventoryFile(buf, filename, records = null) {
  records ||= await fileToRecords(buf, filename, ['재고']);
  const rows = normalizeInventory(records); if (!rows.length) throw new Error(`재고 파일에서 옵션ID·재고 열을 찾지 못했습니다 (파일의 칸 이름: ${Object.keys(records[0] || {}).slice(0, 15).join(' | ') || '없음'})`);
  const t = new Date(); const date = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  const d = await S.load(); S.setInventory(d, date, rows, { merge: true }); await S.save(d);
  return { kind: 'inventory', date, saved: rows.length, records };
}
export async function importAnyFile(buf, filename, date, opts = {}) {
  const inv = await fileToRecords(buf, filename, ['재고']).catch(() => []);
  if (inv.length && isInventoryTable(Object.keys(inv[0]))) return importInventoryFile(buf, filename, inv);
  const ads = await fileToRecords(buf, filename, ['캠페인']).catch(() => []);
  if (ads.length && isAdReport(Object.keys(ads[0]))) return importAdReportFile(buf, filename, date);
  if (!ads.length) { const hdr = await fileHeaders(buf, filename, ['캠페인']); if (hdr && isAdReport(hdr)) return importAdReportFile(buf, filename, date); }   // 데이터 0줄인 광고 보고서
  const sales = await fileToRecords(buf, filename, ['옵션', '매출']).catch(() => []);
  const isAds = ads.length && (!sales.length || Object.keys(ads[0]).some((h) => /광고비|노출|클릭/.test(h)));
  if (isAds) { const r = await importAdsFile(buf, filename, date, opts); return { ...r, kind: 'ads' }; }
  const r = await importSalesFile(buf, filename, date, opts); return { ...r, kind: 'sales' };
}

// 화면에서 드래그 복사한 텍스트(탭/여러 칸 공백 구분) → records
export function pasteToRecords(text, mustHave) {
  const lines = text.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const split = (l) => (l.includes('\t') ? l.split('\t') : l.split(/\s{2,}|\s\|\s/)).map((c) => c.trim());
  const rows = lines.map(split);
  const h = rows.findIndex((r) => mustHave.every((k) => r.join('|').replace(/\s/g, '').includes(k)));
  if (h < 0) return [];
  const headers = rows[h];
  return rows.slice(h + 1).filter((r) => r.length >= 2).map((r) => { const o = {}; headers.forEach((k, i) => { if (k) o[k] = r[i] ?? ''; }); return o; });
}
