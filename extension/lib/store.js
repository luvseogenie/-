import { cleanCampaignName } from './parse.js';
// 모든 데이터를 chrome.storage.local 에 보관한다. (서버 없음)
// 구조: { options:[{option_id, product_name, campaign, sort_order}], margins:[{option_id, effective_from('' = 처음부터), margin, note}],
//         sales:{ 'YYYY-MM-DD': { option_id: row } }, ads:{ 'YYYY-MM-DD': { campaign: row } },
//         legacy:{ 'YYYY-MM-DD': { campaign: {확정 장부 값} } }  ← 예전 엑셀 4번 시트에서 가져온 값 (옵션별 데이터가 없을 때 그대로 씀)
//         imports:[{id, at, source, from, to, cells, before:{…}}]  ← 가져오기 기록 (되돌리기용) }
const KEY = 'ccdata';
const KEY_ADROWS = 'ccadrows';   // (예전 형식) 광고 보고서 행 전체를 한 덩어리로 — 읽으면 월별로 옮기고 지운다
// 광고 보고서 행(adrows)은 수십만 줄·수백 MB 라 '월별' 로 나눠 저장한다: ccadrows@YYYY-MM. 한 덩어리로 두면 크롬이 한 번에 주고받다
// (읽기·다른 화면에 바뀐 값 알리기) 확장이 멈출 수 있다. ccadrowsMonths = 저장된 달 목록
const KEY_AR_MONTHS = 'ccadrowsMonths';
const arKey = (m) => 'ccadrows@' + m;
const monthOf = (date) => String(date).slice(0, 7);
export const OLD_ADROWS_LIMIT = 600 * 1000 * 1000;   // 예전 한 덩어리가 이보다 크면 읽지 않는다 (읽다가 확장이 멈춤)
async function readAdrows() {
  const st = chrome.storage.local; const out = {};
  const r0 = await st.get(KEY_AR_MONTHS); const months = r0[KEY_AR_MONTHS];
  if (Array.isArray(months)) { for (const m of months) { const r = await st.get(arKey(m)); Object.assign(out, r[arKey(m)] || {}); } return { adrows: out }; }
  let bytes = -1; try { bytes = await st.getBytesInUse(KEY_ADROWS); } catch { /* 지원 안 함 */ }
  if (bytes > OLD_ADROWS_LIMIT) return { adrows: out, tooBig: bytes };
  const r = await st.get(KEY_ADROWS);
  return { adrows: r[KEY_ADROWS] && typeof r[KEY_ADROWS] === 'object' ? r[KEY_ADROWS] : out, old: !!r[KEY_ADROWS] };
}
async function writeAdrows(adrows, onlyMonths = null) {   // 달마다 따로 저장 (onlyMonths: 바뀐 달만)
  const st = chrome.storage.local; const byM = {};
  for (const [date, rows] of Object.entries(adrows || {})) (byM[monthOf(date)] ||= {})[date] = rows;
  const months = Object.keys(byM).sort(); const prev = (await st.get(KEY_AR_MONTHS))[KEY_AR_MONTHS] || [];
  for (const m of months) if (!onlyMonths || onlyMonths.has(m) || !prev.includes(m)) await st.set({ [arKey(m)]: byM[m] });
  const gone = prev.filter((m) => !byM[m]); if (gone.length) await st.remove(gone.map(arKey));
  await st.set({ [KEY_AR_MONTHS]: months });
}
const EMPTY = () => ({ options: [], margins: [], sales: {}, ads: {}, legacy: {}, imports: [], expenses: [], traffic: [], adrows: {}, excludes: {}, campaignOptions: {}, ignore: { ids: [], words: [] }, zeroRoas: {} });
// adrows 가 바뀌었는지: 큰 데이터를 매번 훑지 않도록 바꾸는 곳(upsertAdRows·이름 정리·날짜 삭제)에서 버전 번호를 올린다
const adV = (a) => (a && a.__v) || 0;
export function bumpAdrows(a, dates = null) {   // dates 를 주면 그 날짜의 달만 다시 저장 (없으면 전부)
  if (!a || typeof a !== 'object') return;
  Object.defineProperty(a, '__v', { value: adV(a) + 1, writable: true, configurable: true, enumerable: false });
  let dirty = a.__dirty; if (!dates || dirty === 'all') dirty = 'all'; else { dirty = dirty instanceof Set ? dirty : new Set(); for (const x of dates) dirty.add(monthOf(x)); }
  Object.defineProperty(a, '__dirty', { value: dirty, writable: true, configurable: true, enumerable: false });
}
let savedRef = null, savedV = 0;
// 광고 보고서 색인 (캠페인별 옵션, 옵션별 캠페인·최근 날짜, 날짜×옵션의 대표 행, 캠페인이 처음 보인 날) — adrows 버전이 같으면 다시 만들지 않는다
const adIdxCache = new WeakMap();
export function adIndex(d) {
  const a = d.adrows || {}; const c = adIdxCache.get(a); if (c && c.v === adV(a)) return c.idx;
  const byCamp = {}, everAt = {}, adOpt = {}, firstSeen = {};
  for (const date of Object.keys(a)) for (const r of a[date]) {
    if (!r || !r.campaign) continue; if (!firstSeen[r.campaign] || firstSeen[r.campaign] > date) firstSeen[r.campaign] = date;
    if (!r.option_id) continue; const oid = String(r.option_id);
    (byCamp[r.campaign] ||= new Set()).add(oid);
    const m = (everAt[oid] ||= {}); if (!m[r.campaign] || m[r.campaign] < date) m[r.campaign] = date;
    const k = date + '|' + oid; if (!adOpt[k] || (adOpt[k].spend || 0) < (r.spend || 0)) adOpt[k] = r;
  }
  const idx = { byCamp, everAt, adOpt, firstSeen }; adIdxCache.set(a, { v: adV(a), idx }); return idx;
}
// adrows 는 한 번 읽으면 메모리에 두고, 다른 곳(백그라운드 수집)에서 바뀌면 onChanged 로 받은 새 값으로 갈아 끼운다 — 매번 큰 데이터를 다시 읽지 않게
let adrowsCache = null;
try {
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local' || !adrowsCache) return;
    const keys = Object.keys(ch).filter((k) => k.startsWith('ccadrows@')); if (!keys.length) return;
    for (const k of keys) { const m = k.slice('ccadrows@'.length); for (const date of Object.keys(adrowsCache)) if (monthOf(date) === m) delete adrowsCache[date]; Object.assign(adrowsCache, ch[k].newValue || {}); }
    bumpAdrows(adrowsCache); Object.defineProperty(adrowsCache, '__dirty', { value: null, writable: true, configurable: true, enumerable: false }); savedRef = adrowsCache; savedV = adV(adrowsCache);   // 다른 곳에서 저장한 달만 갈아 끼움
  });
} catch { /* 테스트 환경 */ }

// 가벼운 읽기: 광고 보고서 줄(ccadrows, 수십만 줄·수백 MB)은 빼고 읽는다. 팝업처럼 날짜·옵션만 보면 되는 곳용. 이걸로 읽은 값은 save 하면 안 된다
export async function loadLight() { const r = await chrome.storage.local.get(KEY); const d = { ...EMPTY(), ...(r[KEY] || {}) }; Object.defineProperty(d, '__light', { value: true }); return d; }
export let adrowsTooBig = 0;   // 예전 한 덩어리가 너무 커서 읽지 않았으면 그 크기(바이트) — 화면에서 안내
export async function load() {
  const r = await chrome.storage.local.get(KEY);
  const d = { ...EMPTY(), ...(r[KEY] || {}) };
  if (adrowsCache) { d.adrows = adrowsCache; }
  else {
    const got = await readAdrows();
    if (got.tooBig) adrowsTooBig = got.tooBig;
    if (got.old) { await writeAdrows(got.adrows); await chrome.storage.local.remove(KEY_ADROWS); }   // 예전 한 덩어리 → 월별로 옮김
    if (Object.keys(got.adrows).length || !d.adrows || !Object.keys(d.adrows).length) d.adrows = got.adrows;   // (더 예전: ccdata 안에 adrows → 다음 저장 때 월별로)
    adrowsCache = d.adrows; savedRef = got.adrows === d.adrows ? d.adrows : null; savedV = adV(d.adrows);
  }
  for (const [c, v] of Object.entries(d.zeroRoas || {})) if (typeof v === 'number') d.zeroRoas[c] = [{ from: '', value: v }];
  // 오늘·미래 날짜로 잘못 들어간 판매·광고 값은 지운다 (하루가 안 끝난 값)
  let futureChanged = false; { const y = yesterdayLocal(); for (const k of ['sales', 'ads']) for (const date of Object.keys(d[k] || {})) if (date > y) { delete d[k][date]; futureChanged = true; } }
  // 예전 방식('그 달에 나눠')으로 넣어 둔 지출은 한 번만 '입력일부터 30일 1/30' 으로 바꾼다 (사용자 요청). 그날만(day)은 그대로
  let expChanged = false;
  if (!d.expenseSpanMigrated) { for (const e of d.expenses || []) { if (e.mode !== 'day') { e.mode = 'span'; e.days = e.days || 30; expChanged = true; } } d.expenseSpanMigrated = true; expChanged = true; }
  // 보고서로 채운 날의 목표효율·예산 0 → 가까운 날 값 물려받기 (한 번)
  let carried = 0; if (!d.reportCarryMigrated) { carried = carryReportAdSettings(d); d.reportCarryMigrated = true; carried = carried || 1; }
  const changed = cleanCampaignNames(d);
  const moved = relinkOptions(d);
  const added = autoAddOptions(d);
  // 반품·리퍼 재판매 옵션(등급마다 옵션ID 가 새로 생김)은 기록하지 않는다 — 기본 무시 단어 (한 번, 사용자가 지우면 다시 넣지 않음)
  let ignChanged = false; if (!d.ignoreDefaultsApplied) { d.ignore ||= { ids: [], words: [] }; d.ignore.words = [...new Set([...(d.ignore.words || []), '반품', '리퍼', '중고'])]; d.ignoreDefaultsApplied = true; ignChanged = true; }
  // v0.51.2 의 가격 기준으로 잘못 뺀 옵션 되살리기 (한 번): 이름·무시 규칙에 안 걸리는 것만
  let restored = [], restFlag = false; if (!d.resaleRestore1) { restored = restoreWrongResale(d); d.resaleRestore1 = true; restFlag = true; }
  // 옵션 이름 통일 (한 번): 엑셀·광고 보고서·판매 리포트에서 온 이름이 섞여 있어 판매 리포트의 '상품명, 옵션' 이름으로 맞춘다
  let nameFlag = false; if (!d.nameNorm1) { normalizeOptionNames(d); d.nameNorm1 = true; nameFlag = true; }
  let autoNmFlag = false; if (!d.autoNoMargin1) { removeAutoNoMargin(d); d.autoNoMargin1 = true; autoNmFlag = true; }
  // 내 브랜드가 아닌 상품을 예전에 '추천 캠페인 모두 장부에 넣기' 등으로 넣었으면 뺀다 (한 번). 광고센터 캠페인 목록에 있는 것은 그대로
  if (!Array.isArray(d.brands)) { d.brands = detectBrands(d); autoNmFlag = true; }
  if (!d.notMine1) { removeNotMine(d); d.notMine1 = true; autoNmFlag = true; }
  const removedResale = removeAutoResale(d);
  // 옵션 목록 = 쿠팡 광고 캠페인에 실제로 들어 있는 옵션 + 직접 '장부에 옵션 추가' 한 옵션. 나머지는 지운다 (한 번, 이후는 옵션 탭의 정리 버튼)
  let pruneFlag = false; if (!d.pruneFix1) { const back = restoreReportPrune(d); d.pruneFix1 = true; d.pruneV1 = true; pruneFlag = true; if (back.length) { const when = new Date().toISOString().slice(0, 10); d.restoredPrune = [...(d.restoredPrune || []), ...back.map((x) => ({ option_id: x.option_id, campaign: x.campaign, when }))].slice(-500); } }
  // 같은 상품 옵션을 자동으로 캠페인 장부에 넣던 것은 그만두고(헷갈림), 캠페인마다 직접 '장부에 옵션 추가' 로 넣는다. 예전에 자동으로 넣은 것 중 마진을 안 넣은 것은 되돌린다 (한 번)
  const linkedAuto = []; let reverted = [], revFlag = false; if (!d.autoLinkReverted) { reverted = revertAutoLinks(d); d.autoLinkReverted = true; revFlag = true; }
  if (changed || moved.length || added.length || linkedAuto.length || removedResale.length || reverted.length || revFlag || restored.length || restFlag || pruneFlag || nameFlag || autoNmFlag || expChanged || futureChanged || carried || ignChanged) await save(d);
  return d;
}
// ---- 광고 보고서·광고센터에 나온 옵션을 목록에 자동 등록 ----
// 운영 중인 캠페인이 광고한 옵션(보고서 adrows, 광고센터에서 읽은 campaignOptions)이 목록에 없으면 그 캠페인에 연결해 넣는다 (마진은 비어 있음 → '마진 없음'으로 표시).
export function autoAddOptions(d) {
  const st = campaignStatus(d); if (!Object.keys(st).length) return [];
  const listed = new Set(d.options.map((o) => o.option_id)); const cand = {};
  // 광고 보고서에 찍힌 옵션은 넣지 않는다: 쿠팡이 같은 상품의 다른 옵션ID(반품 등급 등)로도 광고를 내보내 넣지 않은 옵션이 붙었음. 광고센터에서 읽어 확인한 캠페인 목록만
  const gone = new Set(d.deletedOptions || []);   // 사용자가 직접 지운 옵션은 다시 넣지 않는다
  for (const [c, v] of Object.entries(d.campaignOptions || {})) if (st[c] === 'running') for (const o of v.options || []) if (!listed.has(String(o.option_id)) && !gone.has(cleanId(o.option_id))) { const x = (cand[o.option_id] ||= { option_id: String(o.option_id), campaign: c, name: '' }); if (o.name && !x.name) x.name = o.name; }
  const names = productNames(d); const added = []; const resale = resaleChecker(d);
  // 같은 옵션 이름의 새 제품 옵션(이미 목록에 있는 것)과 가격을 비교하려고
  const facts = optionFacts(d); const byBase = {}; for (const o of d.options) { const k = baseName(facts[o.option_id]?.option_name || o.product_name); if (k && !byBase[k]) byBase[k] = o.option_id; }
  for (const x of Object.values(cand)) {
    const k = baseName(facts[x.option_id]?.option_name || x.name); if (resale(x.option_id, byBase[k] || null, x.name)) continue;   // 반품·재판매 옵션은 넣지 않는다
    upsertOption(d, { option_id: x.option_id, product_name: x.name || names[x.option_id] || '', campaign: x.campaign, source: 'adreport' }); added.push(x);
  }
  if (added.length) { const when = new Date().toISOString().slice(0, 10); d.autoAdded = [...(d.autoAdded || []), ...added.map((x) => ({ ...x, when }))].slice(-500); }
  return added;
}
// ---- 반품·재판매 옵션 가려내기 ----
// 쿠팡은 반품된 상품을 등급별로 새 옵션ID 로 다시 판다. 이런 옵션은 장부에 자동으로 넣지 않는다 (새 제품 옵션만).
// 판단: ① 무시 규칙(무시 단어·무시 버튼)에 걸림 ② 옵션 이름의 옵션 부분(상품명 뒤)에 반품·리퍼·중고·등급 같은 말 ③ 같은 옵션 이름의 새 제품 옵션보다 개당 가격이 15% 넘게 쌈
// 앞 글자가 한글이면 다른 낱말의 일부로 본다 (슬리퍼의 '리퍼', 미개봉의 '개봉' 등)
const GRADE_RE = /(?<![가-힣])(?:반품|리퍼|중고|재판매|개봉|등급|최상|아울렛)|[BCS]\s*급/i;
export function optionFacts(d) {
  const f = {};
  for (const date of Object.keys(d.sales || {}).sort()) for (const r of Object.values(d.sales[date])) {
    const x = (f[r.option_id] ||= { qty: 0, rev: 0, option_name: '', product: '', product_id: '', row: null });
    if (r.quantity > 0) { x.qty += r.quantity; x.rev += r.revenue || 0; }
    if (r.option_name) x.option_name = r.option_name; if (r.product_name) x.product = r.product_name; if (r.product_id) x.product_id = String(r.product_id); x.row = r;
  }
  for (const x of Object.values(f)) x.unit = x.qty ? x.rev / x.qty : 0;
  return f;
}
const variantOf = (name, product) => { let v = String(name || ''); if (product && v.startsWith(product)) v = v.slice(product.length); return v; };
const baseName = (name) => String(name || '').replace(GRADE_RE, '').replace(/[\s,·_()\[\]\-]/g, '').toLowerCase();
export function resaleChecker(d, facts = optionFacts(d), { byPrice = false } = {}) {
  const rules = ignoreRules(d);
  // 가격 비교는 화면 안내용으로만 쓴다 (윙 가격이 그로스보다 비싸면 새 제품 그로스 옵션이 '싸다'고 잘못 걸린다)
  return (oid, refOid = null, nameHint = '') => {
    const x = facts[oid] || {}; const name = x.option_name || nameHint;
    if (x.row && isIgnoredRow(rules, x.row)) return '무시 규칙';
    if (rules.ids.has(String(oid))) return '무시 규칙';
    if (GRADE_RE.test(variantOf(name, x.product))) return '이름에 반품·등급 표시';
    const ref = refOid ? facts[refOid] : null;
    if (byPrice && ref && ref.unit && x.unit && baseName(name) === baseName(ref.option_name) && String(oid) !== String(refOid) && x.unit < ref.unit * 0.85) return `같은 옵션보다 ${Math.round((1 - x.unit / ref.unit) * 100)}% 쌈`;
    return '';
  };
}
// ---- 여러 상품을 한꺼번에 광고하는 '모음' 캠페인 (AI 스마트광고, '0. 소량 재고 …' 같은 것) ----
// 이런 캠페인에서 며칠 팔리다가 그 상품 전용 캠페인을 새로 만들면, 전용 캠페인을 만들기 전 판매도 전용 캠페인 줄로 옮겨 보여 준다 (장부·옮기기에서 사용).
// 기준: 광고한(또는 연결된) 옵션의 상품이 3가지 이상이거나, 이름이 '0.' 으로 시작. d.campaignKinds[이름] = 'catchall' | 'dedicated' 로 직접 정할 수 있다
export function catchAllCampaigns(d) {
  // 상품 단위로 센다: 판매 리포트의 등록상품ID(없으면 상품명). 옵션 이름(색·사이즈가 붙은 이름)으로 세면 한 상품의 옵션 3개가 '3가지 상품' 이 되어 잘못 걸린다
  const pid = {}; for (const day of Object.values(d.sales || {})) for (const r of Object.values(day)) if (r.product_id || r.product_name) pid[r.option_id] = String(r.product_id || r.product_name).replace(/\s/g, '');
  const prods = {}; const add = (c, oid, prodName) => { if (!c) return; const k = pid[oid] || String(prodName || '').replace(/\s/g, '') || null; if (k) (prods[c] ||= new Set()).add(k); };
  for (const [c, set] of Object.entries(adIndex(d).byCamp)) for (const oid of set) add(c, oid, null);
  for (const [c, v] of Object.entries(d.campaignOptions || {})) for (const o of v.options || []) add(c, String(o.option_id), null);
  for (const o of d.options || []) if (o.source !== 'wing-link' && !o.manual) add(o.campaign, o.option_id, o.product);
  const out = new Set(); const kinds = d.campaignKinds || {};
  const names = new Set([...Object.keys(prods), ...Object.keys(kinds)]); for (const day of Object.values(d.ads || {})) for (const c of Object.keys(day || {})) names.add(c);
  for (const o of d.options || []) if (o.campaign) names.add(o.campaign);
  for (const c of names) { if (kinds[c] === 'dedicated') continue; if (kinds[c] === 'catchall' || /^\s*0\s*[.\-_)]/.test(c) || (prods[c] && prods[c].size >= 3)) out.add(c); }
  return out;
}
// ---- 캠페인 상태: 광고센터 목록(ads)을 마지막으로 읽은 날 기준 ----
// running: 목록에 있고 최근 7일 안에 광고비가 있거나 새로 생긴 캠페인 / paused: 목록엔 있지만 광고비 없음 / deleted: 목록에서 사라짐
// 옵션·엑셀에만 있고 광고센터 목록에서 본 적 없는 캠페인은 결과에 없다(끝난 캠페인). 광고 목록을 한 번도 안 읽었으면 {} (모두 운영 중으로 취급)
export function campaignStatus(d) {
  const dates = Object.keys(d.ads || {}).filter((x) => Object.keys(d.ads[x]).length).sort(); if (!dates.length) return {};
  const latest = dates[dates.length - 1];
  const wa = new Date(latest + 'T00:00:00'); wa.setDate(wa.getDate() - 6); const weekAgo = `${wa.getFullYear()}-${String(wa.getMonth() + 1).padStart(2, '0')}-${String(wa.getDate()).padStart(2, '0')}`;
  const recent = dates.filter((x) => x >= weekAgo);   // 마지막 수집일 기준 최근 7일
  const first = {}; for (const date of dates) for (const c of Object.keys(d.ads[date])) if (!first[c]) first[c] = date;
  const out = {};
  for (const c of Object.keys(first)) {
    if (!d.ads[latest][c]) { out[c] = 'deleted'; continue; }
    const spent = recent.some((date) => (d.ads[date][c]?.spend || 0) > 0);
    out[c] = spent || first[c] >= weekAgo ? 'running' : 'paused';   // 광고비가 있거나 생긴 지 7일 안(아직 광고비가 없어도 새 캠페인)
  }
  return out;
}
export const isRunning = (status, c) => !Object.keys(status).length || status[c] === 'running';
// ---- 옵션을 가장 최근 캠페인으로 옮기기 ----
// 광고 보고서(adrows)·광고센터에서 읽은 캠페인 옵션(campaignOptions)에 '이 옵션을 이 캠페인이 광고했다'는 근거가 있으면,
// 지금 연결된 캠페인이 중단·삭제됐거나 근거가 없을 때 운영 중인 최신 캠페인으로 옮긴다. 옮긴 내역은 d.relinks 에 남는다.
export function relinkOptions(d) {
  const st = campaignStatus(d); if (!Object.keys(st).length) return [];
  const ev = {};
  for (const [oid, m0] of Object.entries(adIndex(d).everAt)) ev[oid] = { ...m0 };
  for (const [c, v] of Object.entries(d.campaignOptions || {})) for (const o of v.options || []) { const m = (ev[o.option_id] ||= {}); if (!m[c] || m[c] < v.at) m[c] = v.at; }
  const moved = []; const ca = catchAllCampaigns(d);
  for (const o of d.options) {
    if (o.source === 'wing-link') continue;   // 장부에만 넣은 옵션은 아래에서 기준 옵션을 따라간다
    const m = ev[o.option_id]; if (!m) continue;
    // 전용 캠페인을 모음(AI) 캠페인보다 먼저, 그 안에서는 최근 근거 순
    const running = Object.entries(m).filter(([c]) => st[c] === 'running').sort((a, b) => (ca.has(a[0]) - ca.has(b[0])) || b[1].localeCompare(a[1]));
    if (!running.length) continue;
    const [best, at] = running[0];
    if (best === o.campaign) continue;
    if (ca.has(best) && o.campaign && !ca.has(o.campaign)) continue;   // 전용 캠페인 → 모음(AI) 캠페인으로는 옮기지 않는다
    if (st[o.campaign] === 'running' && m[o.campaign] && !(ca.has(o.campaign) && !ca.has(best))) continue;   // 지금 캠페인도 운영 중이고 근거가 있으면 그대로 (단, 모음 캠페인 → 새 전용 캠페인은 옮김)
    moved.push({ option_id: o.option_id, from: o.campaign, to: best, at });
    o.campaign = best;
  }
  // 장부에만 넣은 윙 옵션은 기준 옵션(같은 상품의 그로스 옵션)이 옮겨 간 캠페인으로 함께 옮긴다
  const byId = Object.fromEntries(d.options.map((o) => [o.option_id, o]));
  for (const o of d.options) if (o.source === 'wing-link' && o.ref && byId[o.ref] && byId[o.ref].campaign && byId[o.ref].campaign !== o.campaign) { moved.push({ option_id: o.option_id, from: o.campaign, to: byId[o.ref].campaign, at: '', why: 'sibling' }); o.campaign = byId[o.ref].campaign; }
  if (moved.length) { const when = new Date().toISOString().slice(0, 10); d.relinks = [...(d.relinks || []), ...moved.map((x) => ({ ...x, when }))].slice(-300); }
  return moved;
}
// 배지·버튼 글자가 붙은 채 저장된 캠페인 이름('AI 스마트광고 0. …', '31. 피크닉매트 수정 삭제')을 정리해 같은 캠페인으로 합친다. 바뀐 게 있으면 true
export function cleanCampaignNames(d) {
  // 1) 규칙으로 배지·버튼 글자 떼기  2) 그래도 남은 것: 번호로 시작하는 다른 캠페인 이름을 통째로 품고 있으면 그 이름으로 ('오늘의 Pick31. 피크닉매트' ⊃ '31. 피크닉매트')
  const names = new Set();
  for (const day of Object.values(d.ads || {})) for (const c of Object.keys(day)) names.add(c);
  for (const day of Object.values(d.legacy || {})) for (const c of Object.keys(day)) names.add(c);
  for (const c of Object.keys(d.campaignOptions || {})) names.add(c);
  for (const c of Object.keys(d.excludes || {})) names.add(c);
  for (const o of d.options || []) if (o.campaign) names.add(o.campaign);
  for (const rows of Object.values(d.adrows || {})) for (const r of rows) if (r.campaign) names.add(r.campaign);
  const step1 = {}; for (const n of names) step1[n] = cleanCampaignName(n);
  const known = [...new Set(Object.values(step1))].filter((n) => /^\d{1,4}\.\s*\S/.test(n)).sort((a, b) => a.length - b.length);
  // 품고 있는 이름으로 합치는 건 남는 글자가 배지·버튼 단어뿐일 때만 ('오늘의 Pick31. 피크닉' → '31. 피크닉' 은 되고, '1. 타이머_236%_구' → '1. 타이머_236%' 는 다른 캠페인이므로 안 됨)
  const JUNK = /^(?:\s*(?:AI\s*스마트\s*광고|오늘의\s*Pick|NEW|추천|HOT|BEST|베스트|인기|수정|삭제|복사|편집|더보기))*\s*$/i;
  const map = {};
  for (const n of names) {
    let c = step1[n];
    const inner = known.find((k) => k !== c && c.includes(k) && JUNK.test(c.replace(k, ' ')));
    if (inner) c = inner;
    if (c !== n) map[n] = c;
  }
  if (Object.keys(map).length) { const when = new Date().toISOString().slice(0, 16); d.nameMerges = [...(d.nameMerges || []), ...Object.entries(map).map(([from, to]) => ({ from, to, when }))].slice(-300); }   // 무엇을 합쳤는지 남긴다
  const fix = (name) => map[name] || name;
  const merge = (obj, mergeRow) => { for (const k of Object.keys(obj)) { const c = fix(k); if (c === k) continue; const v = obj[k]; delete obj[k]; if (mergeRow && obj[c]) obj[c] = mergeRow(obj[c], v); else if (!obj[c]) obj[c] = v; if (v && typeof v === 'object' && !Array.isArray(v) && 'campaign' in v) v.campaign = c; } };
  for (const date of Object.keys(d.ads || {})) merge(d.ads[date], (a, b) => (zeroAds(a) && !zeroAds(b) ? b : a));
  for (const date of Object.keys(d.legacy || {})) merge(d.legacy[date]);
  merge(d.campaignOptions || {}, (a, b) => (a.at >= b.at ? a : b));
  merge(d.excludes || {}, (a, b) => [...a, ...b.filter((x) => !a.some((y) => y.keyword === x.keyword))]);
  for (const o of d.options || []) if (o.campaign) o.campaign = fix(o.campaign);
  let renamed = false; for (const date of Object.keys(d.adrows || {})) for (const r of d.adrows[date]) if (r.campaign) { const f = fix(r.campaign); if (f !== r.campaign) { r.campaign = f; renamed = true; } }
  if (renamed) bumpAdrows(d.adrows);
  cleanCampaignNames.last = map;   // { 원래 이름: 정리된 이름 } (화면 안내용)
  return Object.keys(map).length > 0;
}
// 로켓그로스 재고: d.inventory = { 'YYYY-MM-DD': { option_id: { option_id, product_name, option_name, product_id, stock, inbound } } } — 최근 60일만
// merge: 같은 날 앞서 읽은 재고에 더한다 (화면 여러 쪽 + 엑셀처럼 나눠 읽어도 빠지지 않게, 새 값이 이김)
export function setInventory(d, date, rows, { merge = false } = {}) {
  d.inventory ||= {}; const prev = merge ? d.inventory[date] || {} : {};
  d.inventory[date] = { ...prev, ...Object.fromEntries(rows.map((r) => [r.option_id, { ...(prev[r.option_id] || {}), ...Object.fromEntries(Object.entries(r).filter(([, v]) => v !== '' && v != null)) }])) };   // 칸마다: 새 값이 있으면 새 값, 없으면(예: 엑셀엔 SKU 없음) 앞서 읽은 값
  for (const k of Object.keys(d.inventory).sort().slice(0, -60)) delete d.inventory[k];
  return rows.length;
}
// 주문해 둔 수량 (공장에 주문했지만 아직 쿠팡에 안 들어온 것): 옵션마다 { qty, date: 넣은 날 }. 0·빈칸이면 지움
// 입고 예정 (직접 적기·출고리스트): 옵션마다 { qty, date: 넣은 날, src }. 0·빈칸이면 지움
export function setInvInbound(d, optionId, qty, date, src = '직접') {
  d.invInbound ||= {}; const n = Math.max(0, Math.round(Number(qty) || 0));
  if (!n) delete d.invInbound[optionId]; else d.invInbound[optionId] = { qty: n, date, src };
  return n;
}
export function clearInvInbound(d) { const n = Object.keys(d.invInbound || {}).length + (d.invShipments || []).length; d.invInbound = {}; d.invShipments = []; return n; }
// 배송분(출항할 때 올린 출고리스트 하나): { id, date: 출항일, name: 파일 이름, items: { option_id: 수량 }, base: { option_id: 그때 재고 }, baseDate }
export function addInvShipment(d, { date, name = '', items = {}, names = {}, barcodes = {}, base = {}, baseDate = null, pending = [] }) {
  d.invShipments ||= []; const id = `${date}-${Math.random().toString(36).slice(2, 8)}`;
  d.invShipments.push({ id, date, name, items, names, barcodes, base, baseDate: baseDate || date, pending: pending.map(({ label, barcode, pname, oname, qty }) => ({ label, barcode, pname, oname, qty })), at: new Date().toISOString().slice(0, 16) });
  d.invShipments = d.invShipments.slice(-200); return id;
}
// 출고리스트 줄 ↔ 옵션 직접 연결: 바코드가 있으면 바코드로, 없으면 줄 이름으로 기억 (다음 출고리스트부터 자동)
export function linkShipLine(d, { barcode = '', label = '' }, optionId) {
  if (!optionId) throw new Error('연결할 옵션을 고르세요');
  if (barcode) d.invBarcodes = { ...(d.invBarcodes || {}), [barcode]: String(optionId) };
  else d.invNameLinks = { ...(d.invNameLinks || {}), [label]: String(optionId) };
}
export function removeInvShipment(d, id) { const n = (d.invShipments || []).length; d.invShipments = (d.invShipments || []).filter((s) => s.id !== id); return n - d.invShipments.length; }
// 배송분의 기준 재고: 출항일(또는 그 전) 가장 가까운 날의 윙 재고 (그날 없던 옵션은 0 = 품절이던 것)
export function stockBaseFor(d, date, optionIds) {
  const days = Object.keys(d.inventory || {}).filter((x) => x <= date).sort(); const bd = days[days.length - 1] || Object.keys(d.inventory || {}).sort()[0] || null;
  const inv = bd ? d.inventory[bd] : {}; return { baseDate: bd, base: Object.fromEntries(optionIds.map((o) => [o, Number(inv?.[o]?.stock) || 0])) };
}
export function setInvOrder(d, optionId, qty, date) {
  d.invOrders ||= {}; const n = Math.max(0, Math.round(Number(qty) || 0));
  if (!n) delete d.invOrders[optionId]; else d.invOrders[optionId] = { qty: n, date };
  return n;
}
export function setInvSettings(d, st) { d.invSettings = { ...(d.invSettings || {}), ...st }; }
// 상품마다: 입고 소요일(비우면 기본값), 시즌 종료일(그 뒤 팔릴 양은 발주 추천에서 뺌). key = 등록상품ID
// season: 'season'(시즌) | 'year'(비시즌·연중) | ''(미정)
export function setInvProduct(d, key, { leadDays = '', seasonEnd = '', season = '' } = {}) {
  d.invProduct ||= {}; const v = { leadDays: leadDays === '' || leadDays == null ? '' : Number(leadDays), seasonEnd: season === 'year' ? '' : seasonEnd || '', season: season || '' };
  if (v.leadDays === '' && !v.seasonEnd && !v.season) delete d.invProduct[key]; else d.invProduct[key] = v;
}
// 여러 등록상품ID 에 한 번에: patch 의 칸 중 undefined 는 그대로 둔다 (예: 시즌 종료일만 일괄로 넣고 입고 소요일은 상품마다 그대로)
export function setInvProducts(d, keys, patch = {}, { base = {} } = {}) {   // base: 지금 적용 중인 설정 (예전에 등록상품ID 로 저장한 것) — 처음 저장할 때 이어받는다
  const ids = [...new Set((keys || []).map((k) => String(k).trim()).filter(Boolean))]; if (!ids.length) throw new Error('등록상품ID 를 하나 이상 넣거나 고르세요');
  for (const k of ids) {
    const cur = (d.invProduct || {})[k] || base[k] || {}; const next = { leadDays: cur.leadDays ?? '', seasonEnd: cur.seasonEnd || '', season: cur.season || '' };
    for (const f of ['leadDays', 'seasonEnd', 'season']) if (patch[f] !== undefined) next[f] = patch[f];
    if (patch.seasonEnd && patch.season === undefined && next.season !== 'season') next.season = 'season';   // 시즌 종료일을 넣으면 시즌 상품
    setInvProduct(d, k, next);
  }
  return ids.length;
}
// ---- 캠페인 합치기 (잘못 만든·이름을 바꾼 캠페인 → 다른 캠페인으로) ----
// d.campaignAliases = { 옛 이름: 새 이름 }: 합친 뒤에 옛 이름으로 들어오는 광고 값·보고서도 새 이름으로 넣는다
const aliasOf = (d, c) => { const m = d.campaignAliases || {}; let x = c; for (let i = 0; i < 5 && m[x]; i++) x = m[x]; return x; };
const aliasRow = (d, r) => (r && r.campaign && d.campaignAliases?.[r.campaign] ? { ...r, campaign: aliasOf(d, r.campaign) } : r);
const ADS_SUM = ['spend', 'ad_revenue', 'impressions', 'clicks', 'ad_orders'];
function sumAds(a, b) {   // 같은 날 두 캠페인 값이 다 있으면 더한다 (목표효율·예산·메모는 합칠 쪽 값 우선)
  const o = { ...b, ...a }; for (const k of ADS_SUM) o[k] = (a[k] || 0) + (b[k] || 0);
  o.ctr = o.impressions ? o.clicks / o.impressions : 0; o.conversion = o.clicks ? o.ad_orders / o.clicks : 0;
  o.target_roas = a.target_roas || b.target_roas || 0; o.budget = a.budget || b.budget || 0; o.action = [a.action, b.action].filter(Boolean).join(' / ');
  return o;
}
// 이 캠페인 이름이 어디에 얼마나 쓰였는지 (합치기 전 확인용)
export function campaignUsage(d, c) {
  const u = { adsDays: 0, adrows: 0, options: 0, legacyDays: 0, excludes: (d.excludes?.[c] || []).length, traffic: (d.traffic || []).filter((t) => t.campaign === c).length, spend: 0, first: '', last: '' };
  for (const [date, day] of Object.entries(d.ads || {})) if (day[c]) { u.adsDays++; u.spend += day[c].spend || 0; if (!u.first || date < u.first) u.first = date; if (date > u.last) u.last = date; }
  for (const rows of Object.values(d.adrows || {})) for (const r of rows) if (r.campaign === c) u.adrows++;
  for (const o of d.options || []) if (o.campaign === c) u.options++;
  for (const day of Object.values(d.legacy || {})) if (day[c]) u.legacyDays++;
  return u;
}
// 날짜로 나누기: 옵션들이 startDate 부터 지금 캠페인, 그 전날까지는 fromCampaign 에 있었다고 기록
// d.linkHistory = { option_id: [{ campaign, until: 'YYYY-MM-DD' }] } (until 오름차순, 그 날까지 그 캠페인)
const addDaysIso = (iso, n) => { const x = new Date(iso + 'T00:00:00'); x.setDate(x.getDate() + n); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
export function setLinkHistory(d, optionIds, fromCampaign, startDate) {
  fromCampaign = String(fromCampaign || '').trim();
  if (!fromCampaign) throw new Error('그 전에 있던 캠페인을 고르세요');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(startDate || ''))) throw new Error('옮긴 날짜를 넣으세요');
  const ids = [...new Set((optionIds || []).map((x) => String(x).trim()).filter(Boolean))]; if (!ids.length) throw new Error('옵션을 하나 이상 고르세요');
  const until = addDaysIso(startDate, -1); const h = (d.linkHistory ||= {});
  for (const oid of ids) {
    const list = (h[oid] || []).filter((x) => x.until !== until && x.campaign !== fromCampaign);   // 같은 캠페인 기록은 새 날짜로 바꾼다
    list.push({ campaign: fromCampaign, until, at: new Date().toISOString().slice(0, 16) });
    h[oid] = list.sort((a, b) => a.until.localeCompare(b.until));
  }
  return { options: ids.length, until };
}
export function clearLinkHistory(d, optionIds) {
  const h = d.linkHistory || {}; let n = 0;
  for (const oid of optionIds || Object.keys(h)) if (h[oid]) { delete h[oid]; n++; }
  return n;
}
// 화면용: [{ option_id, campaign, until, linked }]
export function linkHistoryList(d) {
  const linked = Object.fromEntries((d.options || []).map((o) => [o.option_id, o.campaign]));
  const out = []; for (const [oid, list] of Object.entries(d.linkHistory || {})) for (const x of list) out.push({ option_id: oid, campaign: x.campaign, until: x.until, linked: linked[oid] || '' });
  return out.sort((a, b) => (a.linked || '').localeCompare(b.linked || '') || a.until.localeCompare(b.until) || a.option_id.localeCompare(b.option_id));
}
export function mergeCampaign(d, from, to) {
  from = String(from || '').trim(); to = String(to || '').trim();
  if (!from || !to || from === to) throw new Error('합칠 두 캠페인을 다르게 고르세요');
  const moved = campaignUsage(d, from);
  for (const date of Object.keys(d.ads || {})) { const day = d.ads[date]; if (!day[from]) continue; const v = { ...day[from], campaign: to }; day[to] = day[to] ? sumAds(day[to], v) : v; delete day[from]; }
  for (const date of Object.keys(d.legacy || {})) { const day = d.legacy[date]; if (!day[from]) continue; const v = day[from]; if (!day[to]) day[to] = v; else for (const [k, x] of Object.entries(v)) if (typeof x === 'number' && typeof day[to][k] === 'number' && !/roas|ctr|cpc|conversion|ratio|budget|target/i.test(k)) day[to][k] += x; delete day[from]; }
  let ren = false; for (const rows of Object.values(d.adrows || {})) for (const r of rows) if (r.campaign === from) { r.campaign = to; ren = true; }
  if (ren) bumpAdrows(d.adrows);
  for (const o of d.options || []) if (o.campaign === from) o.campaign = to;
  for (const key of ['campaignOptions', 'pendingCampaignOptions']) {
    const m = d[key]; if (!m || !m[from]) continue;
    if (!m[to]) m[to] = m[from]; else if (key === 'campaignOptions') { const ids = new Set((m[to].options || []).map((x) => String(x.option_id))); m[to] = { ...m[to], options: [...(m[to].options || []), ...(m[from].options || []).filter((x) => !ids.has(String(x.option_id)))] }; }
    delete m[from];
  }
  if (d.excludes?.[from]) { const a = d.excludes[to] || []; d.excludes[to] = [...a, ...d.excludes[from].filter((x) => !a.some((y) => y.keyword === x.keyword))]; delete d.excludes[from]; }
  for (const t of d.traffic || []) if (t.campaign === from) t.campaign = to;
  for (const r of d.relinks || []) { if (r.from === from) r.from = to; if (r.to === from) r.to = to; }
  for (const list of Object.values(d.linkHistory || {})) for (const x of list) if (x.campaign === from) x.campaign = to;
  for (const key of ['campaignKinds', 'campMode', 'zeroRoas']) { const m = d[key]; if (m && from in m) { if (!(to in m)) m[to] = m[from]; delete m[from]; } }
  d.campaignAliases = { ...(d.campaignAliases || {}), [from]: to }; for (const [k, v] of Object.entries(d.campaignAliases)) if (v === from) d.campaignAliases[k] = to;
  const when = new Date().toISOString().slice(0, 16); d.nameMerges = [...(d.nameMerges || []), { from, to, when, manual: true }].slice(-300);
  return moved;
}
const zeroAds = (r) => !r || ['spend', 'ad_revenue', 'impressions', 'clicks', 'ad_orders'].every((k) => !r[k]);
export async function save(d) {
  if (d && d.__light) throw new Error('가벼운 읽기(loadLight)로 읽은 데이터는 저장할 수 없습니다');
  const { adrows, ...rest } = d;
  if (adrows !== savedRef || adV(adrows) !== savedV) {
    const dirty = adrows === savedRef && adrows?.__dirty instanceof Set ? adrows.__dirty : null;
    await writeAdrows(adrows || {}, dirty);
    if (adrows) Object.defineProperty(adrows, '__dirty', { value: null, writable: true, configurable: true, enumerable: false });
  }
  await chrome.storage.local.set({ [KEY]: rest }); savedRef = adrows || null; savedV = adV(adrows); adrowsCache = adrows || {};
}
export async function replaceAll(d) {
  const { __settings, __backupAt, ...data } = d || {}; const full = { ...EMPTY(), ...data }; const { adrows, ...rest } = full;
  await chrome.storage.local.remove(KEY_ADROWS).catch(() => {});   // 예전 한 덩어리는 지운다
  await writeAdrows(adrows || {}); await chrome.storage.local.set({ [KEY]: rest });
  adrowsCache = adrows || {}; savedRef = adrowsCache; savedV = adV(adrowsCache); adrowsTooBig = 0;
}
// 너무 커서 읽지 못한 예전 광고 보고서 한 덩어리를 지운다 (백업 파일에는 남아 있음)
export async function dropOldAdrows() { await chrome.storage.local.remove(KEY_ADROWS); adrowsTooBig = 0; }

const cleanId = (v) => { let s = String(v ?? '').trim().replace(/,/g, ''); if (s.endsWith('.0')) s = s.slice(0, -2); return s; };
export const cleanIdPublic = (v) => cleanId(v);

export function upsertOption(d, { option_id, product_name = '', campaign = '', product = null, source = null, sort_order = null }) {
  option_id = cleanId(option_id);
  if (source === 'manual' && d.deletedOptions?.length) d.deletedOptions = d.deletedOptions.filter((x) => x !== option_id);   // 직접 다시 넣으면 '지운 옵션'에서 뺀다
  const cur = d.options.find((o) => o.option_id === option_id);
  if (cur) { cur.product_name = product_name.trim(); cur.campaign = campaign.trim(); if (product) cur.product = product.trim(); if (source) cur.source = source; if (sort_order != null) cur.sort_order = sort_order; }
  else d.options.push({ option_id, product_name: product_name.trim(), campaign: campaign.trim(), product: (product || '').trim(), source: source || 'manual', sort_order: sort_order ?? (Math.max(0, ...d.options.map((o) => o.sort_order)) + 1) });
}
// 목록에 없는데 판매된 옵션 (최근 N일). 목록은 엑셀 1번 시트/직접 추가한 옵션만 유지한다.
// ---- 기록하지 않을 판매 (재판매·리퍼 등): 옵션ID 목록 + 옵션명/상품명에 든 단어 ----
// 무시 낱말은 다른 낱말 속에 들어 있으면 걸지 않는다: 한글로 시작하는 낱말은 앞 글자가 한글이 아닐 때만 (슬리퍼 ≠ 리퍼, 미개봉 ≠ 개봉)
const escRe = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function ignoreRules(d) {
  const g = d.ignore || {}; const words = (g.words || []).map((w) => String(w).trim().toLowerCase()).filter(Boolean);
  return { ids: new Set(g.ids || []), words, res: words.map((w) => new RegExp((/^[가-힣]/.test(w) ? '(?<![가-힣])' : '') + escRe(w), 'i')) };
}
export function isIgnoredRow(rules, r) {
  if (rules.ids.has(String(r.option_id))) return true;
  if (!rules.words.length) return false;
  const t = `${r.option_name || ''} ${r.product_name || ''} ${r.sales_type || ''}`.toLowerCase();
  return (rules.res || rules.words.map((w) => new RegExp(escRe(w), 'i'))).some((re) => re.test(t));
}
export function ignoreOption(d, option_id, on = true) { d.ignore ||= { ids: [], words: [] }; const id = String(option_id); d.ignore.ids = (d.ignore.ids || []).filter((x) => x !== id); if (on) d.ignore.ids.push(id); }
export function setIgnoreWords(d, words) { d.ignore ||= { ids: [], words: [] }; d.ignore.words = [...new Set(words.map((w) => String(w).trim()).filter(Boolean))]; }
// 무시 규칙에 걸리는 판매 옵션 목록 (되돌리기 화면용)
export function ignoredSoldOptions(d, sinceIso) {
  const rules = ignoreRules(d); const out = {};
  for (const [date, day] of Object.entries(d.sales)) { if (date < sinceIso) continue; for (const r of Object.values(day)) { if (!isIgnoredRow(rules, r)) continue; const o = (out[r.option_id] ||= { option_id: r.option_id, option_name: r.option_name, product: r.product_name, qty: 0, revenue: 0, last: '', byId: rules.ids.has(String(r.option_id)) }); o.qty += r.quantity || 0; o.revenue += r.revenue || 0; if (date > o.last) o.last = date; } }
  return Object.values(out).sort((a, b) => b.qty - a.qty);
}
// 내 제품인지: 상품명·옵션명이 내 브랜드 이름(기본 DUGN — DUGNSTUDIO 도 포함)으로 시작하는가. 이름을 모르면 내 것으로 본다.
// 남의 제품(판매 데이터에 섞여 들어온 것)은 장부 추천·자동 넣기·한꺼번에 넣기에서 뺀다
export const DEFAULT_BRANDS = ['DUGN'];
export function brandChecker(d) {
  const b = (Array.isArray(d.brands) ? d.brands : []).map((x) => String(x).trim().toLowerCase().replace(/\s+/g, '')).filter(Boolean);
  if (!b.length) return () => true;
  const norm = (n) => String(n || '').trim().toLowerCase().replace(/^[\[(【「<\s]+/, '').replace(/\s+/g, '');
  return (...names) => { const ns = names.map(norm).filter((n) => n && n !== '-'); return !ns.length || ns.some((n) => b.some((x) => n.startsWith(x))); };
}
// 재고용: 윙 재고 화면은 내 계정 재고라, 이름 맨 앞이 아니어도(앞에 '로켓그로스'·'아이템위너' 같은 배지 글자가 붙어도) 브랜드가 들어 있으면 내 것
export function brandCheckerLoose(d) {
  const b = (Array.isArray(d.brands) ? d.brands : []).map((x) => String(x).trim().toLowerCase().replace(/\s+/g, '')).filter(Boolean);
  if (!b.length) return () => true;
  return (...names) => { const ns = names.map((n) => String(n || '').toLowerCase().replace(/\s+/g, '')).filter((n) => n && n !== '-'); return !ns.length || ns.some((n) => b.some((x) => n.includes(x))); };
}
export function removeNotMine(d) {
  const mine = brandChecker(d); const facts = optionFacts(d); const ev = campaignEvidence(d); const out = [];
  d.options = d.options.filter((o) => {
    if (!['wing-link', 'adreport', 'restored'].includes(o.source)) return true;
    if (o.campaign && ev[o.campaign]?.has(o.option_id)) return true;
    if (mine(facts[o.option_id]?.option_name || o.product_name, facts[o.option_id]?.product || o.product)) return true;
    out.push({ option_id: o.option_id, campaign: o.campaign || '', name: facts[o.option_id]?.option_name || o.product_name, why: '내 브랜드 아님' }); return false;
  });
  if (out.length) { const when = new Date().toISOString().slice(0, 10); d.removedResale = [...(d.removedResale || []), ...out.map((x) => ({ ...x, when }))].slice(-500); }
  return out;
}
// 처음 한 번: 판매 데이터의 상품명이 기본 브랜드(DUGN)로 시작하는 게 있으면 그것을 내 브랜드로 (없으면 비워 둠 = 모두 내 것)
export function detectBrands(d) {
  for (const day of Object.values(d.sales || {})) for (const r of Object.values(day)) { const n = String(r.product_name || r.option_name || '').trim().toLowerCase(); if (DEFAULT_BRANDS.some((b) => n.startsWith(b.toLowerCase()))) return [...DEFAULT_BRANDS]; }
  return [];
}
export function setBrands(d, list) { d.brands = [...new Set(list.map((w) => String(w).trim()).filter(Boolean))]; }
export function unlistedSoldOptions(d, sinceIso) {
  const listed = new Set(d.options.map((o) => o.option_id)); const out = {}; const rules = ignoreRules(d); const mine = brandChecker(d);
  for (const [date, day] of Object.entries(d.sales)) { if (date < sinceIso) continue; for (const r of Object.values(day)) { if (listed.has(r.option_id) || !(r.quantity > 0) || isIgnoredRow(rules, r)) continue; const o = (out[r.option_id] ||= { option_id: r.option_id, option_name: r.option_name, product: r.product_name, product_id: r.product_id || '', sales_type: r.sales_type || '', qty: 0, revenue: 0, last: '' }); o.qty += r.quantity; o.revenue += r.revenue || 0; if (date > o.last) { o.last = date; if (r.sales_type) o.sales_type = r.sales_type; if (r.product_id) o.product_id = r.product_id; } } }
  const sug = campaignSuggester(d); const resale = resaleChecker(d, undefined, { byPrice: true });
  const all = Object.values(out); const list = all.filter((o) => mine(o.option_name, o.product));
  const res = list.map((o) => { const g = sug(o); return { ...o, suggest: g, resale: resale(o.option_id, g?.option_id || null, o.option_name) }; }).sort((a, b) => b.qty - a.qty);
  res.notMine = all.length - list.length; return res;
}
// 캠페인별 '쿠팡 광고에 들어 있는 옵션' 근거: 광고센터 캠페인 상품 목록(campaignOptions) + 광고 보고서에서 그 캠페인이 광고한 옵션(adrows)
// 프로그램이 자동으로 넣은 옵션 중 마진이 없는 것(장부에 노란 줄)을 뺀다: 광고 보고서·되살리기 등으로 들어왔고 광고센터 목록에서 확인되지 않은 것.
// 엑셀에서 온 것, 직접 넣은 것, 광고센터 목록에 있는 것, 마진을 넣은 것은 그대로. 진짜 캠페인 옵션이면 광고센터 목록을 읽을 때 다시 들어온다
export function removeAutoNoMargin(d) {
  const ev = campaignEvidence(d); const out = [];
  d.options = d.options.filter((o) => {
    if (o.manual || !['adreport', 'restored', 'wing-link'].includes(o.source) || marginHistory(d, o.option_id).length) return true;   // 자동으로 넣은 출처가 분명한 것만 (출처가 없는 옛 옵션·엑셀·직접 넣은 것은 그대로)
    if (o.campaign && ev[o.campaign]?.has(o.option_id)) return true;
    out.push({ option_id: o.option_id, campaign: o.campaign || '', name: o.product_name, why: '자동으로 들어간 마진 없는 옵션' }); return false;
  });
  if (out.length) { const when = new Date().toISOString().slice(0, 10); d.prunedOptions = [...(d.prunedOptions || []), ...out.map((x) => ({ ...x, when }))].slice(-2000); }
  return out;
}
export function normalizeOptionNames(d) {
  const facts = optionFacts(d); const ad = {}; for (const v of Object.values(d.campaignOptions || {})) for (const o of v.options || []) if (o.name) ad[o.option_id] = o.name;
  let n = 0; for (const o of d.options) { const nm = facts[o.option_id]?.option_name || ad[o.option_id]; if (nm && nm !== o.product_name) { o.product_name = nm; n++; } if (!o.product && facts[o.option_id]?.product) o.product = facts[o.option_id].product; }
  return n;
}
export function campaignEvidence(d) {
  // 정리 기준은 광고센터에서 읽어 와 사용자가 확인한 캠페인 상품 목록뿐이다.
  // (광고 보고서는 '클릭이 발생한 키워드만' 담겨 클릭이 없던 옵션이 빠지므로 정리 기준으로 쓰지 않는다)
  const ev = {};
  for (const [c, v] of Object.entries(d.campaignOptions || {})) if ((v.options || []).length) ev[c] = new Set(v.options.map((o) => String(o.option_id)));
  return ev;
}
// 광고센터에서 읽어 온 목록(확인 대기)을 반영: 그 캠페인의 옵션 목록이 된다. 목록의 옵션은 그 캠페인으로 옮기거나 추가하고, 목록에 없는 옵션은 뺀다 (직접 추가한 것은 그대로)
export function applyPendingCampaignOptions(d, camp) {
  const p = d.pendingCampaignOptions?.[camp]; if (!p) return null;
  d.campaignOptions ||= {}; d.campaignOptions[camp] = { at: p.at, options: p.options };
  delete d.pendingCampaignOptions[camp];
  const facts = optionFacts(d); const moved = [], added = [];
  for (const o of p.options) {
    const cur = d.options.find((x) => x.option_id === String(o.option_id));
    if (cur) {
      if (o.name && o.name.length >= 3) cur.product_name = o.name;   // 광고센터에 적힌 이름(상품명, 옵션)이 정확하므로 그것으로
      if (cur.campaign !== camp && !cur.manual) { moved.push({ option_id: cur.option_id, from: cur.campaign, to: camp }); cur.campaign = camp; if (cur.source === 'wing-link') cur.source = 'adcenter'; }
    }
    else if (!isDeletedOption(d, o.option_id)) { upsertOption(d, { option_id: o.option_id, product_name: o.name || facts[o.option_id]?.option_name || '', product: facts[o.option_id]?.product || '', campaign: camp, source: 'adcenter' }); added.push(o.option_id); }
  }
  if (moved.length) { const when = new Date().toISOString().slice(0, 10); d.relinks = [...(d.relinks || []), ...moved.map((x) => ({ ...x, at: '', when, why: 'adcenter' }))].slice(-300); }
  const pr = pruneToCampaignOptions(d, camp);
  applyMarginRules(d);   // 기억해 둔 마진 이름(소싱계산기) 이 맞는 새 옵션에는 마진을 바로 넣는다
  return { moved, added, removed: pr.removed };
}
// 확인 대기 목록을 반영하면 무엇이 바뀌는지 (미리 보기). 빠지는 옵션이 없고, 옮기는 것도 모음(AI) 캠페인·캠페인 없음에서 오는 것뿐이면 '안전' → 바로 반영해도 된다
export function pendingImpact(d, camp) {
  const p = d.pendingCampaignOptions?.[camp]; if (!p) return null;
  const ids = new Set(p.options.map((o) => String(o.option_id))); const ca = catchAllCampaigns(d); const byId = Object.fromEntries(d.options.map((o) => [o.option_id, o]));
  const adds = p.options.filter((o) => !byId[o.option_id] && !isDeletedOption(d, o.option_id)).length;
  const moves = p.options.filter((o) => byId[o.option_id] && byId[o.option_id].campaign !== camp && !byId[o.option_id].manual);
  const removals = d.options.filter((o) => o.campaign === camp && !o.manual && !ids.has(o.option_id)).length;
  const safe = removals === 0 && moves.every((o) => !byId[o.option_id].campaign || ca.has(byId[o.option_id].campaign));
  return { adds, moves: moves.length, removals, safe };
}
// v0.53.0 이 광고 보고서 기준으로 뺀 옵션 되살리기 (한 번): 광고센터 목록을 아직 안 읽은 캠페인의 것만
export function restoreReportPrune(d) {
  const have = new Set(d.options.map((o) => o.option_id)); const out = [];
  for (const r of d.prunedOptions || []) {
    if (r.why !== '쿠팡 광고 캠페인에 없음' || have.has(r.option_id) || (d.campaignOptions?.[r.campaign]?.options || []).length) continue;
    upsertOption(d, { option_id: r.option_id, product_name: r.name || '', campaign: r.campaign || '', source: 'restored' }); have.add(r.option_id); out.push(r);
  }
  if (out.length) d.prunedOptions = (d.prunedOptions || []).filter((r) => !out.includes(r));
  return out;
}
// 옵션 목록 정리: 쿠팡 광고 캠페인에 들어 있지 않은 옵션은 목록에서 뺀다 (직접 '장부에 옵션 추가' 한 것은 그대로).
// 근거(광고 보고서·광고센터 상품 목록)가 하나도 없는 캠페인은 확인할 수 없어 그대로 둔다. 마진 이력은 지우지 않는다 (다시 넣으면 그대로 살아남)
export function pruneToCampaignOptions(d, only = null) {
  const ev = campaignEvidence(d); const removed = []; const unverified = new Set();
  d.options = d.options.filter((o) => {
    if (o.manual) return true;
    if (only && o.campaign !== only) return true;
    if (!o.campaign) { removed.push({ option_id: o.option_id, campaign: '', name: o.product_name, why: '캠페인 없음' }); return false; }
    const e = ev[o.campaign]; if (!e) { unverified.add(o.campaign); return true; }
    if (e.has(o.option_id)) return true;
    removed.push({ option_id: o.option_id, campaign: o.campaign, name: o.product_name, why: '광고센터 캠페인 목록에 없음' }); return false;
  });
  const when = new Date().toISOString().slice(0, 10);
  if (removed.length) d.prunedOptions = [...(d.prunedOptions || []), ...removed.map((x) => ({ ...x, when }))].slice(-2000);
  if (!only) d.pruneUnverified = [...unverified];
  return { removed, unverified: [...unverified] };
}
// 정리로 뺀 옵션 되돌리기 (그 날 뺀 것 전부)
export function undoPrune(d, when) {
  const have = new Set(d.options.map((o) => o.option_id)); let n = 0;
  for (const r of d.prunedOptions || []) if (r.when === when && !have.has(r.option_id)) { upsertOption(d, { option_id: r.option_id, product_name: r.name || '', campaign: r.campaign || '', source: 'restored' }); have.add(r.option_id); n++; }
  d.prunedOptions = (d.prunedOptions || []).filter((r) => r.when !== when);
  return n;
}
export function restoreWrongResale(d) {
  const resale = resaleChecker(d); const have = new Set(d.options.map((o) => o.option_id)); const out = [];
  for (const r of d.removedResale || []) {
    if (have.has(r.option_id) || !/쌈/.test(r.why || '')) continue;   // 가격 때문에 뺀 것만
    if (resale(r.option_id, null, r.name)) continue;
    upsertOption(d, { option_id: r.option_id, product_name: r.name || '', campaign: r.campaign || '', source: 'adreport' }); have.add(r.option_id); out.push(r);
  }
  if (out.length) { const when = new Date().toISOString().slice(0, 10); d.restoredOptions = [...(d.restoredOptions || []), ...out.map((x) => ({ option_id: x.option_id, campaign: x.campaign, when }))].slice(-300); }
  return out;
}
// 예전 버전이 자동으로 캠페인 장부에 넣은 옵션(같은 상품 연결) 중 마진을 안 넣은 것을 되돌린다: 모음 캠페인에서 옮겨 온 것은 원래 캠페인으로, 목록에 없던 것은 목록에서 뺀다
export function revertAutoLinks(d) {
  const out = []; const sib = {}; for (const r of d.relinks || []) if (r.why === 'sibling' && r.from) sib[r.option_id] ||= r.from;
  d.options = d.options.filter((o) => {
    if (o.source !== 'wing-link' || o.manual || marginHistory(d, o.option_id).length) return true;
    if (sib[o.option_id]) { out.push({ option_id: o.option_id, from: o.campaign, to: sib[o.option_id] }); o.campaign = sib[o.option_id]; o.source = 'adreport'; delete o.ref; return true; }
    out.push({ option_id: o.option_id, from: o.campaign, to: '' }); return false;
  });
  if (out.length) { const when = new Date().toISOString().slice(0, 10); d.revertedLinks = [...(d.revertedLinks || []), ...out.map((x) => ({ ...x, when }))].slice(-300); }
  return out;
}
// 캠페인 장부에 옵션 직접 추가 (쿠팡 광고에는 안 넣음): 그 캠페인 줄에 그 옵션의 판매가 들어간다. 추가하기 전 판매도 모두 (장부는 연결대로 다시 계산)
export function addLedgerOption(d, { option_id, campaign, margin = null, name = '', product = '' }) {
  option_id = cleanId(option_id);
  const facts = optionFacts(d); const f = facts[option_id] || {};
  upsertOption(d, { option_id, product_name: name || f.option_name || '', product: product || f.product || '', campaign, source: 'wing-link' });
  const o = d.options.find((x) => x.option_id === option_id); o.manual = true; delete o.ref;
  // 같은 등록상품의 옵션이 이 캠페인에 있으면 그것을 기준으로 삼아, 그 옵션이 새 캠페인으로 옮겨 가면 함께 옮긴다
  const sib = d.options.find((x) => x.option_id !== option_id && x.campaign === campaign && x.source !== 'wing-link' && facts[x.option_id]?.product_id && facts[x.option_id].product_id === f.product_id); if (sib) o.ref = sib.option_id;
  if (margin != null && margin !== '' && !isNaN(Number(margin))) setMargin(d, option_id, Number(margin), '', '캠페인 장부에 추가');
  let qty = 0, first = ''; for (const [date, day] of Object.entries(d.sales || {})) { const r = day[option_id]; if (r && r.quantity > 0) { qty += r.quantity; if (!first || date < first) first = date; } }
  return { qty, first };
}
// 캠페인 장부에 추가할 수 있는 옵션 후보: 판매된 적 있는 옵션 중 이 캠페인에 없는 것. 같은 등록상품(이 캠페인 옵션과)인 것을 먼저
export function ledgerOptionCandidates(d, campaign, days = 180) {
  const y = new Date(); y.setDate(y.getDate() - days); const since = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  const facts = optionFacts(d); const resale = resaleChecker(d, facts, { byPrice: true }); const linked = Object.fromEntries(d.options.map((o) => [o.option_id, o.campaign])); const mine = brandChecker(d);
  const pids = new Set(d.options.filter((o) => o.campaign === campaign).map((o) => facts[o.option_id]?.product_id).filter(Boolean));
  const agg = {};
  for (const [date, day] of Object.entries(d.sales || {})) { if (date < since) continue; for (const r of Object.values(day)) { if (linked[r.option_id] === campaign || !(r.quantity > 0)) continue; const a = (agg[r.option_id] ||= { option_id: r.option_id, qty: 0, revenue: 0, last: '', sales_type: '' }); a.qty += r.quantity; a.revenue += r.revenue || 0; if (date > a.last) { a.last = date; a.sales_type = r.sales_type || a.sales_type; } } }
  const byBase = {}; for (const o of d.options) if (o.campaign === campaign) { const k = baseName(facts[o.option_id]?.option_name || o.product_name); if (k) byBase[k] = o.option_id; }
  return Object.values(agg).filter((a) => mine(facts[a.option_id]?.option_name, facts[a.option_id]?.product)).map((a) => { const f = facts[a.option_id] || {}; return { ...a, option_name: f.option_name || '', product: f.product || '', unit: a.qty ? a.revenue / a.qty : 0, same: !!(f.product_id && pids.has(f.product_id)), linked: linked[a.option_id] || '', resale: resale(a.option_id, byBase[baseName(f.option_name)] || null, f.option_name) }; })
    .sort((x, y) => (y.same - x.same) || (y.qty - x.qty));
}
// 자동으로 들어간(광고 보고서·같은 상품 연결) 옵션 중 반품·재판매로 보이는 것을 목록에서 뺀다. 직접 넣었거나 마진을 넣은 옵션은 그대로
export function removeAutoResale(d) {
  const facts = optionFacts(d); const resale = resaleChecker(d, facts);
  const byBase = {}; for (const o of d.options) { if (o.source === 'adreport' || o.source === 'wing-link') continue; const k = baseName(facts[o.option_id]?.option_name || o.product_name); if (k && !byBase[k]) byBase[k] = o.option_id; }
  for (const o of d.options) if (o.source === 'adreport' || o.source === 'wing-link') { const k = baseName(facts[o.option_id]?.option_name || o.product_name); if (k && !byBase[k] && !resale(o.option_id, null, o.product_name)) byBase[k] = o.option_id; }
  const out = []; const ca = catchAllCampaigns(d); const own = new Set();   // 전용 캠페인이 실제로 광고한 옵션 (그 캠페인에 등록된 옵션)
  for (const [c, set] of Object.entries(adIndex(d).byCamp)) if (!ca.has(c)) for (const oid of set) own.add(oid);
  for (const [c, v] of Object.entries(d.campaignOptions || {})) if (!ca.has(c)) for (const o of v.options || []) own.add(String(o.option_id));
  d.options = d.options.filter((o) => {
    if (!(o.source === 'adreport' || o.source === 'wing-link') || o.manual || marginHistory(d, o.option_id).length || own.has(o.option_id)) return true;
    const k = baseName(facts[o.option_id]?.option_name || o.product_name); const why = resale(o.option_id, o.ref || byBase[k] || null, o.product_name);
    if (!why) return true; out.push({ option_id: o.option_id, campaign: o.campaign, name: facts[o.option_id]?.option_name || o.product_name, why }); return false;
  });
  if (out.length) { const when = new Date().toISOString().slice(0, 10); d.removedResale = [...(d.removedResale || []), ...out.map((x) => ({ ...x, when }))].slice(-500); }
  return out;
}
// 목록에 없는데 팔린 옵션 중 같은 등록상품·같은 옵션 이름의 옵션이 캠페인에 있으면(그로스 품절로 윙에서 팔린 옵션 등) 그 캠페인 장부에 자동으로 넣는다.
// 쿠팡 광고에는 넣지 않는다. 마진은 따로 넣어야 해서 '마진 없는 광고 옵션' 알림에 뜬다. 상품명만 같은 경우는 추천으로만 보여 준다
export function autoLinkSameProduct(d, days = 60) {
  const y = new Date(); y.setDate(y.getDate() - days); const since = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  const resale = resaleChecker(d);
  const list = unlistedSoldOptions(d, since).filter((u) => u.suggest && u.suggest.via !== '같은 상품명' && !resale(u.option_id, u.suggest.option_id, u.option_name));
  const when = new Date().toISOString().slice(0, 10);
  for (const u of list) {
    upsertOption(d, { option_id: u.option_id, product_name: u.option_name || '', product: u.product || '', campaign: u.suggest.campaign, source: 'wing-link' });
    const o = d.options.find((x) => x.option_id === cleanId(u.option_id)); if (o) o.ref = u.suggest.option_id;
  }
  if (list.length) d.autoLinked = [...(d.autoLinked || []), ...list.map((u) => ({ option_id: u.option_id, campaign: u.suggest.campaign, via: u.suggest.via, sales_type: u.sales_type, when }))].slice(-300);
  return list;
}
// 캠페인 줄에 광고 전환은 있는데 판매가 안 잡힐 때 원인 보기: 이 캠페인에 연결된 옵션, 광고 보고서에서 이 캠페인이 광고한 옵션,
// 그 옵션들과 같은 등록상품으로 팔린 옵션을 모아 각각 기간 판매 수와 장부에서 실제로 들어간 줄(attribution: computeLedger 결과)을 보여 준다
export function campaignSalesDiag(d, camp, start, end, attribution = {}) {
  const facts = optionFacts(d); const linkedTo = Object.fromEntries(d.options.map((o) => [o.option_id, o.campaign]));
  const conv = {}, ads = new Set();
  for (const [date, rows] of Object.entries(d.adrows || {})) { if (date < start || date > end) continue; for (const r of rows) if (r.campaign === camp && r.option_id) { const k = String(r.option_id); ads.add(k); conv[k] = (conv[k] || 0) + (r.qty14 || r.orders14 || 0); } }
  const sold = {}; for (const [date, day] of Object.entries(d.sales || {})) { if (date < start || date > end) continue; for (const r of Object.values(day)) if (r.quantity > 0) sold[r.option_id] = (sold[r.option_id] || 0) + r.quantity; }
  const hist = Object.entries(d.linkHistory || {}).filter(([, l]) => l.some((x) => x.campaign === camp && x.until >= start)).map(([oid]) => oid);   // 날짜로 나눠 예전에 이 캠페인에 있던 옵션
  const base = new Set([...d.options.filter((o) => o.campaign === camp).map((o) => o.option_id), ...ads, ...hist]);
  const pids = new Set([...base].map((oid) => facts[oid]?.product_id).filter(Boolean));
  // 광고에 넣은 옵션이 한 번도 안 팔렸으면 등록상품ID 를 몰라서, 상품명(옵션명의 첫 덩어리)으로도 같은 상품을 찾는다
  const nm = (x) => String(x || '').split(',')[0].replace(/[\s·_()\[\]-]/g, '').toLowerCase();
  const names = new Set([...base].map((oid) => nm(facts[oid]?.product || d.options.find((o) => o.option_id === oid)?.product || facts[oid]?.option_name || d.options.find((o) => o.option_id === oid)?.product_name)).filter((x) => x.length >= 2));
  const all = new Set(base); for (const oid of Object.keys(sold)) if (pids.has(facts[oid]?.product_id) || names.has(nm(facts[oid]?.product)) || names.has(nm(facts[oid]?.option_name))) all.add(oid);
  const mine = brandChecker(d);
  return [...all].map((oid) => ({ option_id: oid, name: facts[oid]?.option_name || d.options.find((o) => o.option_id === oid)?.product_name || '', linked: linkedTo[oid] || '', advertised: ads.has(oid), conv: conv[oid] || 0, sold: sold[oid] || 0, went: attribution[oid] || {}, sameProduct: !base.has(oid), mine: mine(facts[oid]?.option_name, facts[oid]?.product) }))
    .sort((a, b) => (b.conv - a.conv) || (b.sold - a.sold));
}
// 목록에 없는 옵션(윙 판매 등)을 어느 캠페인 장부에 넣으면 될지 추천: 같은 등록상품ID → 같은 옵션 이름 → 같은 상품명 순으로,
// 이미 캠페인에 연결된 옵션(대개 로켓그로스 옵션)을 찾는다. 쿠팡 광고에는 넣지 않고 이 프로그램 장부에서만 그 캠페인 줄에 넣는 용도
export function campaignSuggester(d) {
  const info = {};   // option_id → { product_id, option_name, product }
  for (const date of Object.keys(d.sales).sort()) for (const r of Object.values(d.sales[date])) info[r.option_id] = { product_id: r.product_id || info[r.option_id]?.product_id || '', option_name: r.option_name || info[r.option_id]?.option_name || '', product: r.product_name || info[r.option_id]?.product || '' };
  const nm = (x) => String(x || '').replace(/[\s,·_()\[\]-]/g, '').toLowerCase();
  const byPid = {}, byName = {}, byProd = {};
  const st = campaignStatus(d); const rank = (c) => (st[c] === 'running' ? 0 : st[c] === 'paused' ? 1 : st[c] ? 2 : 1);
  const ca = catchAllCampaigns(d);   // 모음(AI) 캠페인은 추천하지 않는다 (같은 상품의 전용 캠페인으로 보내려는 것이므로)
  for (const o of d.options) {
    if (!o.campaign || o.source === 'wing-link' || ca.has(o.campaign)) continue; const i = info[o.option_id] || {};
    const add = (map, k) => { if (!k) return; const cur = map[k]; if (!cur || rank(o.campaign) < rank(cur.campaign)) map[k] = { campaign: o.campaign, option_id: o.option_id }; };
    add(byPid, String(i.product_id || '')); add(byName, nm(i.option_name || o.product_name)); add(byProd, nm(i.product || o.product));
  }
  return (u) => {
    const pid = String(u.product_id || info[u.option_id]?.product_id || '');
    if (pid && byPid[pid]) return { ...byPid[pid], via: '같은 등록상품' };
    const n = nm(u.option_name); if (n && byName[n]) return { ...byName[n], via: '같은 옵션 이름' };
    const p = nm(u.product); if (p && byProd[p]) return { ...byProd[p], via: '같은 상품명' };
    return null;
  };
}
// 옵션ID → 상품명(판매 리포트의 '상품명' 열). 옵션에 저장된 값이 없으면 판매 데이터에서 찾는다.
// 옵션ID → 짧은 옵션 이름: 판매 리포트의 옵션명에서 상품명(앞부분)을 뗀 것 ('DUGN 브러시, 베이지' → '베이지')
// 'DUGN … 문풍지 12M, 1개, 화이트' → '12M, 1개, 화이트' (상품명 부분을 떼고 옵션 부분만). 상품명을 모르면 마지막 쉼표 두 덩어리
export function optionLabel(full, product = '') {
  let s = String(full || '').trim(); if (!s || s === '-') return '';
  if (product && s.startsWith(product)) { const v = s.slice(product.length).replace(/^[\s,·\-–|/]+/, '').trim(); if (v) return v; }
  const parts = s.split(',').map((x) => x.trim()).filter(Boolean); return parts.length >= 3 ? parts.slice(-2).join(', ') : parts.length === 2 ? parts[1] : s;
}
export function shortOptionNames(d) {
  const out = {}; const prod = productNames(d);
  const strip = (name, pn) => { let s = String(name || '').trim(); if (pn && s.startsWith(pn)) s = s.slice(pn.length); s = s.replace(/^[\s,،·\-–|/]+/, '').trim(); return s || name || ''; };
  for (const date of Object.keys(d.sales).sort()) for (const r of Object.values(d.sales[date])) if (r.option_name) out[r.option_id] = strip(r.option_name, r.product_name || prod[r.option_id]);
  for (const o of d.options) if (!out[o.option_id] && o.product_name) out[o.option_id] = strip(o.product_name, o.product || prod[o.option_id]);
  return out;
}
export function productNames(d) {
  const out = {};
  for (const o of d.options) if (o.product) out[o.option_id] = o.product;
  for (const date of Object.keys(d.sales).sort()) for (const r of Object.values(d.sales[date])) if (r.product_name) out[r.option_id] = r.product_name;
  for (const o of d.options) if (!out[o.option_id]) out[o.option_id] = (o.product_name || '').split(',')[0].trim();
  return out;
}
export function deleteOption(d, option_id) {
  option_id = cleanId(option_id);
  d.options = d.options.filter((o) => o.option_id !== option_id);
  d.margins = d.margins.filter((m) => m.option_id !== option_id);
  // 직접 지운 옵션은 기억해 두고 자동으로 다시 넣지 않는다 (광고센터 캠페인에 남아 있어도). '장부에 옵션 추가'로 직접 넣으면 풀린다
  d.deletedOptions = [...new Set([...(d.deletedOptions || []), option_id])].slice(-2000);
}
export function isDeletedOption(d, option_id) { return (d.deletedOptions || []).includes(cleanId(option_id)); }
export function setMargin(d, option_id, margin, effective_from = '', note = '') {
  option_id = cleanId(option_id); effective_from = effective_from || '';
  const cur = d.margins.find((m) => m.option_id === option_id && m.effective_from === effective_from);
  if (cur) { cur.margin = Number(margin); cur.note = note; }
  else d.margins.push({ option_id, effective_from, margin: Number(margin), note });
}
export function deleteMargin(d, option_id, effective_from = '') {
  option_id = cleanId(option_id); effective_from = effective_from || '';
  d.margins = d.margins.filter((m) => !(m.option_id === option_id && m.effective_from === effective_from));
}
export function marginLookup(d) {
  const by = {};
  for (const m of [...d.margins].sort((a, b) => a.effective_from.localeCompare(b.effective_from))) (by[m.option_id] ||= []).push(m);
  return (option_id, date) => {
    let v = 0;
    for (const m of by[cleanId(option_id)] || []) { if (m.effective_from <= date) v = m.margin; else break; }
    return v;
  };
}
// 오늘(또는 미래) 날짜의 데이터는 어차피 하루가 안 끝난 값이라 절대 저장하지 않는다
export const yesterdayLocal = () => { const y = new Date(); y.setDate(y.getDate() - 1); return `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`; };
export function upsertSales(d, rows) {
  let n = 0; const y = yesterdayLocal();
  for (const r of rows) { if (r.date > y) continue; (d.sales[r.date] ||= {})[r.option_id] = r; n++; }
  return n;
}
export function upsertAds(d, rows) {
  let n = 0; const yl = yesterdayLocal(); rows = rows.filter((r) => r.date <= yl).map((r) => aliasRow(d, r));
  for (const r of rows) {
    const day = (d.ads[r.date] ||= {});
    const prev = day[r.campaign];
    if (prev && !r.action) r.action = prev.action || '';
    // 성과 숫자가 모두 0인 새 값이 이미 있는 숫자를 덮어쓰지 않게 (덜 채워진 화면을 읽은 경우)
    const zero = (x) => !(x.spend || x.impressions || x.clicks || x.ad_revenue || x.ad_orders);
    if (prev && zero(r) && !zero(prev)) { day[r.campaign] = { ...prev, target_roas: r.target_roas || prev.target_roas, budget: r.budget || prev.budget, action: r.action }; n++; continue; }
    day[r.campaign] = r; n++;
  }
  return n;
}
export function deleteAds(d, date, campaign) { if (d.ads[date]) { delete d.ads[date][campaign]; if (!Object.keys(d.ads[date]).length) delete d.ads[date]; } }
export function deleteSalesDate(d, date) { delete d.sales[date]; }
export function sortedOptions(d) { return [...d.options].sort((a, b) => a.sort_order - b.sort_order); }
// 캠페인 이름 앞의 번호(1., 2., … 43.) 순. 번호가 없으면 이름순, '(캠페인 없음)' 은 맨 뒤.
export function campaignKey(name) {
  const m = String(name).match(/^\s*(\d+)/);
  return [m ? Number(m[1]) : Number.MAX_SAFE_INTEGER - 1, String(name)];
}
const TAIL = ['(광고 없는 판매)', '(캠페인 없음)'];   // 맨 뒤에 이 순서로
export function sortCampaigns(list) {
  return [...list].sort((a, b) => {
    const la = TAIL.indexOf(a), lb = TAIL.indexOf(b); if (la >= 0 || lb >= 0) return la - lb;
    const [na, sa] = campaignKey(a), [nb, sb] = campaignKey(b);
    return na - nb || sa.localeCompare(sb, 'ko');
  });
}
export function campaigns(d) {
  const out = new Set();
  for (const o of d.options) if (o.campaign) out.add(o.campaign);
  for (const day of Object.values(d.ads)) for (const c of Object.keys(day)) out.add(c);
  for (const day of Object.values(d.legacy || {})) for (const c of Object.keys(day)) out.add(c);
  return sortCampaigns([...out]);
}
// ---- 광고 보고서 행 (키워드·옵션별 일별). 같은 날짜·캠페인은 새 파일 내용으로 통째로 바뀐다 ----
// 광고 보고서(adrows: 키워드·옵션별 일별)를 캠페인·날짜로 합쳐 광고 관리 화면 값(ads)이 없는 날을 채운다.
// 광고비·클릭·전환매출·판매수는 보고서 합이 곧 캠페인 값. 노출수는 '클릭이 발생한 키워드만' 받은 보고서라 조금 적을 수 있다. 목표효율·예산은 보고서에 없어 비워 둔다.
export function adsFromAdRows(date, rows) {
  const by = {};
  for (const r of rows) { if (!r.campaign) continue; const x = (by[r.campaign] ||= { date, campaign: r.campaign, spend: 0, ad_revenue: 0, impressions: 0, clicks: 0, ad_orders: 0, target_roas: 0, budget: 0, conversion: 0, ctr: 0, action: '', source: 'report' }); x.spend += r.spend || 0; x.ad_revenue += r.revenue14 || 0; x.impressions += r.impressions || 0; x.clicks += r.clicks || 0; x.ad_orders += (r.qty14 || r.orders14 || 0); }
  for (const x of Object.values(by)) { x.ctr = x.impressions ? x.clicks / x.impressions : 0; x.conversion = x.clicks ? x.ad_orders / x.clicks : 0; }
  return Object.values(by);
}
// 보고서에는 목표효율·광고예산이 없다 → 그 캠페인을 광고 관리 화면에서 읽은 가장 가까운 날(먼저 이전, 없으면 이후)의 값을 물려받는다
export function carryAdSettings(d, date, campaign) {
  const has = (a) => a && (a.target_roas || a.budget) && a.source !== 'report';
  const dates = Object.keys(d.ads || {}).sort();
  let best = null;
  for (let i = dates.length - 1; i >= 0; i--) { if (dates[i] >= date) continue; const a = d.ads[dates[i]][campaign]; if (has(a)) { best = a; break; } }
  if (!best) for (const dt of dates) { if (dt <= date) continue; const a = d.ads[dt][campaign]; if (has(a)) { best = a; break; } }
  return best ? { target_roas: best.target_roas || 0, budget: best.budget || 0 } : null;
}
export function fillAdsFromReport(d, dates = null) {
  let n = 0; const list = dates || Object.keys(d.adrows || {});
  for (const date of list) {
    const rows = d.adrows?.[date]; if (!rows || !rows.length) continue;
    const day = (d.ads[date] ||= {});
    for (const x of adsFromAdRows(date, rows)) {
      const cur = day[x.campaign]; if (cur && !zeroAds(cur) && cur.source !== 'report') continue;
      if (cur) { x.target_roas = cur.target_roas || 0; x.budget = cur.budget || 0; x.action = cur.action || ''; }
      if (!x.target_roas && !x.budget) { const c = carryAdSettings(d, date, x.campaign); if (c) Object.assign(x, c); }
      { const t = targetAt(d, x.campaign, date); if (t) x.target_roas = t; }   // 직접 적은 목표효율이 있으면 그 값
      day[x.campaign] = x; n++;
    }
  }
  return n;
}
// 이미 보고서로 채워 둔 날 중 목표효율·예산이 0인 것을 물려받기로 채운다 (한 번)
export function carryReportAdSettings(d) {
  let n = 0;
  for (const [date, day] of Object.entries(d.ads || {})) for (const a of Object.values(day)) {
    if (a.source !== 'report' || a.target_roas || a.budget) continue;
    const c = carryAdSettings(d, date, a.campaign); if (c && (c.target_roas || c.budget)) { Object.assign(a, c); n++; }
  }
  return n;
}
export function upsertAdRows(d, rows) {
  d.adrows ||= {}; rows = rows.map((r) => aliasRow(d, r));
  const touched = new Set(rows.map((r) => r.date + '|' + r.campaign));
  const byDate = {};
  for (const r of rows) (byDate[r.date] ||= []).push(r);
  let n = 0;
  for (const [date, list] of Object.entries(byDate)) {
    const keep = (d.adrows[date] || []).filter((r) => !touched.has(date + '|' + r.campaign));
    d.adrows[date] = keep.concat(list); n += list.length; bumpAdrows(d.adrows, [date]);
  }
  return n;
}
// ---- 광고센터에서 읽어 온 캠페인별 광고 옵션 (캠페인 상세 화면의 상품 목록) ----
export function setCampaignOptions(d, campaign, list) { d.campaignOptions ||= {}; d.campaignOptions[campaign] = { at: new Date().toISOString().slice(0, 10), options: list.map((o) => ({ option_id: String(o.option_id), name: String(o.name || '') })) }; }
// ---- 제외 키워드 담기 (캠페인별) ----
export function addExclude(d, campaign, keyword, memo = '') {
  d.excludes ||= {}; const list = (d.excludes[campaign] ||= []);
  const k = String(keyword || '').trim(); if (!k) return false;
  if (list.some((x) => x.keyword === k)) return false;
  list.push({ keyword: k, added_at: new Date().toISOString().slice(0, 10), memo: String(memo || ''), synced: false });
  return true;
}
export function removeExclude(d, campaign, keyword) { if (!d.excludes?.[campaign]) return; d.excludes[campaign] = d.excludes[campaign].filter((x) => x.keyword !== keyword); }
export function markExcludesSynced(d, campaign, keywords) { for (const x of d.excludes?.[campaign] || []) if (keywords.includes(x.keyword)) x.synced = true; }

export function dates(d) { return [...new Set([...Object.keys(d.sales), ...Object.keys(d.ads), ...Object.keys(d.legacy || {})])].sort(); }
export function unmappedOptionIds(d) {
  const mapped = new Set(d.options.filter((o) => o.campaign).map((o) => o.option_id));
  const ids = new Set();
  for (const day of Object.values(d.sales)) for (const id of Object.keys(day)) if (!mapped.has(id)) ids.add(id);
  return [...ids].sort();
}
// ---- 마진 이름 규칙: 옵션ID 를 아직 모를 때(새 캠페인) 소싱계산기 이름으로 마진을 기억해 두었다가, 이름이 같은 옵션이 목록에 들어오면 넣는다 ----
// 이름 비교는 낱말 묶음이 똑같을 때만 (순서·쉼표·띄어쓰기 무시): '체크 레드 루돌프 2.5cm 4.57m 1개' = '1개, 4.57m, 체크 레드 루돌프 2.5cm'
export const nameTokens = (s) => [...new Set(String(s || '').replace(/ /g, ' ').split(/[\s,]+/).map((t) => t.trim().toLowerCase()).filter(Boolean))].sort();
export const optionPartOf = (name) => { const s = String(name || ''); return s.includes(',') ? s.slice(s.indexOf(',') + 1) : s; };
export const sameNameTokens = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
export function optionNameFor(d, facts, o) { return facts[o.option_id]?.option_name || o.product_name || ''; }
// 느슨한 이름 비교: 치수(cm·mm)·길이(m, yd→m: 25YD = 22.86m)·개수(1개)는 같아야 하고, 나머지 낱말은 띄어쓰기·순서를 무시하고 비슷한 정도
const MEAS_RE = /(\d+(?:\.\d+)?)\s*(cm|mm|yds?|야드|m|개|p)(?![a-z가-힣])/gi;
export function nameParts(s) {
  let t = String(s || '').replace(/ /g, ' ').toLowerCase(); const meas = {};
  t = t.replace(MEAS_RE, (all, n, u) => {
    const v = Number(n); let k, x;
    if (u === 'cm') { k = 'cm'; x = v; } else if (u === 'mm') { k = 'cm'; x = v / 10; } else if (u === 'm') { k = 'm'; x = v; } else if (/^y|야드/.test(u)) { k = 'm'; x = v * 0.9144; } else { k = 'n'; x = v; }
    (meas[k] ||= new Set()).add(String(Math.round(x * 100) / 100)); return ' ';
  });
  const words = t.split(/[\s,()[\]/+·_\-:]+/).filter(Boolean);
  return { meas, words, joined: words.join(''), sorted: [...words].sort().join('') };
}
const bigrams = (s) => { const m = new Map(); for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); } return m; };
const dice = (a, b) => { if (a === b) return 1; if (a.length < 2 || b.length < 2) return 0; const A = bigrams(a), B = bigrams(b); let n = 0; for (const [k, v] of A) n += Math.min(v, B.get(k) || 0); return (2 * n) / (a.length - 1 + b.length - 1); };
export function nameScore(a, b) {
  let pen = 1;
  for (const k of ['cm', 'm', 'n']) {
    const x = a.meas[k], y = b.meas[k];
    if (x && y) { if ([...x].sort().join() !== [...y].sort().join()) return 0; }
    else if (x || y) { if (k === 'n' && [...(x || y)].join() === '1') continue; pen *= 0.9; }
  }
  if (!a.joined && !b.joined) return pen;
  let w = a.joined === b.joined || a.sorted === b.sorted ? 1 : Math.max(dice(a.joined, b.joined), dice(a.sorted, b.sorted));
  const small = a.words.length <= b.words.length ? a : b, big = small === a ? b : a;
  if (w < 1 && small.words.length >= 2 && small.words.every((t) => big.joined.includes(t))) w = Math.max(w, 0.8);   // 낱말 두 개 이상이 모두 들어 있을 때만
  if (!['cm', 'm'].some((k) => a.meas[k] && b.meas[k])) pen *= 0.6;   // 폭·길이가 양쪽에 다 있어 같은지 확인된 게 없으면 약한 증거
  return Math.round(w * pen * 1000) / 1000;
}
export const MATCH_SURE = 0.85, MATCH_MAYBE = 0.45;
// 옵션 이름에 가장 비슷한 후보들 (list: [{ name, margin }])
export function rankNames(optName, list) {
  const p = nameParts(optionPartOf(optName));
  return list.map((x) => ({ x, score: nameScore(p, x.parts || (x.parts = nameParts(x.name))) })).filter((r) => r.score > 0).sort((a, b) => b.score - a.score);
}
// 확실한 짝: 점수가 높고 두 번째와 차이가 남 (같은 마진이면 차이가 없어도 됨)
export const sureOf = (ranked) => { const [a, b] = ranked; return a && a.score >= MATCH_SURE && (!b || b.score < a.score - 0.1 || b.x.margin === a.x.margin) ? a : null; };
export function applyMarginRules(d, facts = null) {
  const rules = d.marginRules || []; if (!rules.length) return [];
  facts ||= optionFacts(d); const out = [];
  for (const o of d.options || []) {
    if (marginHistory(d, o.option_id).length) continue;   // 이미 마진이 있는 옵션은 건드리지 않음
    const hit = sureOf(rankNames(optionNameFor(d, facts, o), rules)); if (!hit) continue;   // 애매하면 넣지 않고 앱에서 고르게
    setMargin(d, o.option_id, hit.x.margin, hit.x.from || '', `소싱계산기: ${hit.x.name}`); out.push({ option_id: o.option_id, campaign: o.campaign, margin: hit.x.margin, name: hit.x.name });
  }
  for (const r of rules) delete r.parts;
  return out;
}
// 기억해 둔 이름과 비슷하지만 확실하지 않은 옵션 (앱에서 골라 달라고 보여 줌)
export function marginRuleSuggestions(d) {
  const rules = d.marginRules || []; if (!rules.length) return [];
  const facts = optionFacts(d); const out = [];
  for (const o of d.options || []) {
    if (marginHistory(d, o.option_id).length) continue;
    const ranked = rankNames(optionNameFor(d, facts, o), rules); if (!ranked.length || ranked[0].score < MATCH_MAYBE) continue;
    out.push({ option_id: o.option_id, ranked: ranked.slice(0, 8).map((r) => ({ name: r.x.name, margin: r.x.margin, score: r.score })), sure: !!sureOf(ranked) });
  }
  for (const r of rules) delete r.parts;
  return out;
}
export function marginHistory(d, option_id) {
  return d.margins.filter((m) => m.option_id === option_id).sort((a, b) => a.effective_from.localeCompare(b.effective_from));
}

// ---- 광고 외 지출 (트래픽·마케팅 등 수기 입력) ----
export const EXPENSE_CATEGORIES = ['트래픽', '3PL', '마케팅', '체험단', '택배', '포장·부자재', '인증', '기타'];
export function addExpense(d, { date, category, amount, memo = '', mode = 'span', days = 30, id = null }) {
  d.expenses ||= [];
  // mode: span = 입력일부터 days 일 동안 1/n 씩 (기본 30일) / month = 그 달에 나눠 / day = 그날만
  const e = { id: id || 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), date, category: String(category || '기타').trim(), amount: Number(amount) || 0, memo: String(memo || '').trim(), mode: mode === 'day' ? 'day' : mode === 'month' ? 'month' : 'span', days: Math.max(1, Number(days) || 30) };
  const i = d.expenses.findIndex((x) => x.id === e.id); if (i >= 0) d.expenses[i] = e; else d.expenses.push(e);
  return e;
}
export function deleteExpense(d, id) { d.expenses = (d.expenses || []).filter((x) => x.id !== id); }
// 날짜별 지출 배분: mode 'month' 는 그 달 일수로 나눠 매일 반영, 'day' 는 그 날에 반영
export function expensesByDay(d, start, end) {
  const out = {};
  for (const e of d.expenses || []) {
    if (!e.date || !e.amount) continue;
    if (e.mode === 'day') { if (e.date >= start && e.date <= end) out[e.date] = (out[e.date] || 0) + e.amount; continue; }
    if (e.mode === 'span' || !e.mode) {   // 입력일부터 days 일 동안 1/n
      const n = Math.max(1, Number(e.days) || 30); const per = e.amount / n; const d0 = new Date(e.date + 'T00:00:00');
      for (let i = 0; i < n; i++) { const dt = new Date(d0); dt.setDate(d0.getDate() + i); const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`; if (iso > end) break; if (iso >= start) out[iso] = (out[iso] || 0) + per; }
      continue;
    }
    const [y, m] = e.date.split('-').map(Number); const days = new Date(y, m, 0).getDate(); const per = e.amount / days;
    for (let day = 1; day <= days; day++) { const iso = `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`; if (iso >= start && iso <= end) out[iso] = (out[iso] || 0) + per; }
  }
  return out;
}

// ---- 트래픽 슬롯 (캠페인별 사용 기간과 슬롯 수, 수기 입력) ----
export function addTraffic(d, { id = null, campaign, start, end = '', slots, memo = '' }) {
  d.traffic ||= [];
  const t = { id: id || 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), campaign: String(campaign || '').trim(), start, end: end || '', slots: Number(slots) || 0, memo: String(memo || '').trim() };
  const i = d.traffic.findIndex((x) => x.id === t.id); if (i >= 0) d.traffic[i] = t; else d.traffic.push(t);
  return t;
}
export function deleteTraffic(d, id) { d.traffic = (d.traffic || []).filter((x) => x.id !== id); }
// 캠페인·날짜의 슬롯 수 (겹치면 합산)
export function trafficSlots(d, campaign, date) {
  let n = 0; for (const t of d.traffic || []) if (t.campaign === campaign && t.start && date >= t.start && (!t.end || date <= t.end)) n += t.slots;
  return n;
}
// 캠페인별 현재(또는 지정일) 상태 요약: { slots, since }
export function trafficStatus(d, campaign, date) {
  const active = (d.traffic || []).filter((t) => t.campaign === campaign && t.start && date >= t.start && (!t.end || date <= t.end));
  if (!active.length) return null;
  return { slots: active.reduce((a, t) => a + t.slots, 0), since: active.map((t) => t.start).sort()[0], memo: active.map((t) => t.memo).filter(Boolean).join(' / ') };
}

// ---- 제로 ROAS(손익분기 광고수익률) ----
// 광고센터 ROAS = 광고매출 ÷ 광고비(부가세 전). 광고비엔 부가세 10% 가 붙으므로 손익분기는 ROAS = 판매가 × 1.1 ÷ 개당 마진.
// 캠페인 옵션들의 최근 판매(매출·판매량·마진)로 계산하고, 사용자가 직접 넣은 값(d.zeroRoas)이 있으면 그 값을 쓴다.
export const DEFAULT_ZERO_ROAS = 2.5;   // 사용자가 따로 안 정하면 250%
export function zeroRoasDefault(d) { return d.zeroRoasDefault > 0 ? d.zeroRoasDefault : DEFAULT_ZERO_ROAS; }
export function setZeroRoasDefault(d, ratio) { if (ratio > 0) d.zeroRoasDefault = ratio; else delete d.zeroRoasDefault; }
// 캠페인별 제로 ROAS 이력: d.zeroRoas[campaign] = [{ from: 'YYYY-MM-DD' | '' (처음부터), value }] — 할인·가격 변경으로 바뀌면 시작일부터만 새 값 적용
export function zeroRoasHistory(d, campaign) { const v = d.zeroRoas?.[campaign]; if (!v) return []; if (typeof v === 'number') return [{ from: '', value: v }]; return [...v].sort((a, b) => a.from.localeCompare(b.from)); }
export function zeroRoasAt(d, campaign, date) { let val = null; for (const h of zeroRoasHistory(d, campaign)) { if (h.from <= date) val = h.value; else break; } return val; }
export function setZeroRoas(d, campaign, ratio, from = '') {
  d.zeroRoas ||= {}; from = from || '';
  let list = zeroRoasHistory(d, campaign);
  if (ratio == null || !(ratio > 0)) list = list.filter((h) => h.from !== from);
  else { const cur = list.find((h) => h.from === from); if (cur) cur.value = ratio; else list.push({ from, value: ratio }); }
  if (list.length) d.zeroRoas[campaign] = list.sort((a, b) => a.from.localeCompare(b.from)); else delete d.zeroRoas[campaign];
}
export function deleteZeroRoas(d, campaign, from = '') { setZeroRoas(d, campaign, null, from); }
export function computeZeroRoas(d, campaign, sinceIso) {
  const ids = new Set(d.options.filter((o) => o.campaign === campaign).map((o) => o.option_id)); if (!ids.size) return null;
  const margin = marginLookup(d); const rules = ignoreRules(d); let rev = 0, qty = 0, mg = 0;
  for (const [date, day] of Object.entries(d.sales)) { if (date < sinceIso) continue; for (const r of Object.values(day)) { if (!ids.has(r.option_id) || !(r.quantity > 0) || isIgnoredRow(rules, r)) continue; rev += r.revenue || 0; qty += r.quantity; mg += r.quantity * margin(r.option_id, date); } }
  if (!qty || !rev) return null;
  const price = rev / qty, m = mg / qty;
  return { price, margin: m, qty, zero: m > 0 ? (price * 1.1) / m : null };
}
// ---- 캠페인 모드: 시즌 / 비시즌 / 보통 (추천 기준이 달라진다) ----
export function setCampMode(d, campaign, mode, end = '') { d.campMode ||= {}; if (!mode || mode === 'normal') delete d.campMode[campaign]; else d.campMode[campaign] = { mode, end: mode === 'season' ? (end || '') : '' }; }
// 모드·시즌 남은 날짜에 따른 허용 범위 (제로 ROAS 의 배수). min 미만이면 조정 필요, good 이상이면 여유
// 여름/겨울 시즌 기간 (월-일). 겨울은 해를 넘긴다
export const SEASONS = { summer: { start: '05-01', end: '08-31', label: '여름' }, winter: { start: '11-01', end: '02-28', label: '겨울' } };
// 오늘이 속한(또는 가장 가까운) 시즌 구간 → { start, end, inSeason, progress(0~1) }
export function seasonWindow(kind, todayIso) {
  const sd = SEASONS[kind]; if (!sd) return null;
  const y = Number(todayIso.slice(0, 4)); const md = todayIso.slice(5);
  const crosses = sd.start > sd.end;   // 겨울처럼 해를 넘김
  let sy = y; if (crosses && md <= sd.end) sy = y - 1;   // 1~2월이면 작년 11월에 시작한 겨울
  const start = `${sy}-${sd.start}`, end = `${crosses ? sy + 1 : sy}-${sd.end}`;
  const inSeason = todayIso >= start && todayIso <= end;
  const days = (a, b) => Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 86400000);
  const progress = inSeason ? days(start, todayIso) / Math.max(1, days(start, end)) : null;
  return { start, end, inSeason, progress, left: inSeason ? days(todayIso, end) : null };
}
// 광고센터 목표효율(목표 ROAS)을 사장님이 직접 적은 기록: d.targetLog[campaign] = [{ from, value(비율) }]
// (광고 관리 화면을 더 읽지 않으니, 광고센터에서 바꾼 값을 여기 적어 두면 그 날부터 그 값으로 본다)
export function targetHistory(d, c) { return [...(d.targetLog?.[c] || [])].sort((a, b) => a.from.localeCompare(b.from)); }
export function targetAt(d, c, date) { let v = null; for (const h of targetHistory(d, c)) { if (h.from <= date) v = h.value; else break; } return v; }
export function setTargetRoas(d, c, ratio, from) {
  const list = ((d.targetLog ||= {})[c] ||= []); const cur = list.find((h) => h.from === from);
  if (!(ratio > 0)) { d.targetLog[c] = list.filter((h) => h.from !== from); return; }
  if (cur) cur.value = ratio; else list.push({ from, value: ratio });
}
// 목표효율 추천: 실제 ROAS 가 허용 범위(제로 × 하한 ~ 제로 × 여유) 가운데로 오도록.
// 쿠팡은 목표보다 실제가 낮게(또는 높게) 나오는 경향이 캠페인마다 달라서, 지금 목표 대비 실제 비율(달성률)을 유지한다고 보고 계산한다.
// 한 번에 크게 바꾸면 노출이 갑자기 끊기거나 늘어나므로 올릴 땐 최대 30%, 내릴 땐 최대 15% 까지만.
// 직접 적은 목표효율을 보고서로 채운 날(물려받은 값)에 반영 — 광고 관리 화면에서 읽은 날 값은 그대로
export function applyTargetLog(d, c = null) {
  let n = 0;
  for (const [date, day] of Object.entries(d.ads || {})) for (const [camp, a] of Object.entries(day)) {
    if ((c && camp !== c) || a.source !== 'report') continue; const t = targetAt(d, camp, date); if (t && a.target_roas !== t) { a.target_roas = t; n++; }
  }
  return n;
}
export function recommendTarget({ roas, spend, clicks = 0, orders = 0 }, zero, band, target) {
  if (!zero || !(spend > 0)) return null;
  const lo = zero * band.min, hi = zero * band.good, aim = (lo + hi) / 2; const pc = (v) => Math.round(v * 100);
  const r10 = (v) => Math.round(v * 10) / 10;   // 10% 단위
  if (orders < 3 && clicks < 30) return { value: target, dir: 'keep', why: `데이터가 적어(클릭 ${clicks} · 전환 ${orders}건) 판단 보류 — 며칠 더 쌓인 뒤 보세요` };
  if (roas >= lo && roas < hi) return { value: target, dir: 'keep', why: `실제 ROAS ${pc(roas)}% 가 적정 범위(${pc(lo)}~${pc(hi)}%) 안 — 유지` };
  if (!target) return { value: r10(Math.max(aim, lo)), dir: roas < lo ? 'up' : 'down', why: `지금 목표를 몰라 적정 범위 가운데(${pc(aim)}%)로 — 광고센터의 지금 목표를 적어 두면 더 정확해집니다` };
  let v = target * aim / Math.max(roas, 0.01); const up = roas < lo;
  if (up) v = Math.min(v, target * 1.3); else v = Math.max(v, target * 0.85, lo);
  v = r10(v); if (up && v <= target) v = r10(target + 0.1); if (!up && v >= target) return { value: target, dir: 'keep', why: `여유는 있지만 더 내리면 허용 하한(${pc(lo)}%) 아래 — 유지` };
  return { value: v, dir: up ? 'up' : 'down', why: `목표 ${pc(target)}% 에 실제 ${pc(roas)}% (달성률 ${pc(roas / target)}%) → 실제 ${pc(aim)}% 를 노리면 목표 ${pc(target * aim / Math.max(roas, 0.01))}%${up ? ' (한 번에 30%까지만 올림)' : ' (한 번에 15%까지만 내림)'}` };
}
export function roasBand(modeInfo, todayIso) {
  const mode = modeInfo?.mode || 'normal';
  if (mode === 'off') return { min: 1.2, good: 1.8, label: '비시즌', hint: '비시즌: 이익 나는 광고만 남기고 예산은 보수적으로' };
  if (mode === 'summer' || mode === 'winter') {
    const w = seasonWindow(mode, todayIso); const nm = SEASONS[mode].label;
    if (!w.inSeason) return { min: 1.2, good: 1.8, label: `${nm} 상품 · 지금은 비시즌`, hint: `${nm} 시즌(${SEASONS[mode].start.replace('-', '/')}~${SEASONS[mode].end.replace('-', '/')}) 밖: 이익 나는 광고만, 예산 보수적으로` };
    if (w.progress < 0.4) return { min: 0.85, good: 1.2, label: `${nm} 시즌 초반 (D-${w.left})`, hint: `${nm} 시즌 초반: 노출·순위를 위해 제로보다 약간 낮은 ROAS 까지 허용, 공격적으로`, left: w.left };
    if (w.progress < 0.75) return { min: 1.0, good: 1.5, label: `${nm} 시즌 중반 (D-${w.left})`, hint: `${nm} 시즌 중반: 제로 이상 지키면서 노출 유지`, left: w.left };
    return { min: 1.2, good: 1.8, label: `${nm} 시즌 후반 (D-${w.left})`, hint: `${nm} 시즌 후반: 손해 광고는 바로 정리, 이익 나는 것만 (재고 소진 위주)`, left: w.left };
  }
  if (mode === 'season') {
    const end = modeInfo.end; const left = end ? Math.round((new Date(end + 'T00:00:00') - new Date(todayIso + 'T00:00:00')) / 86400000) : null;
    if (left == null || left > 30) return { min: 0.85, good: 1.2, label: '시즌 초·중반', hint: '시즌 초·중반: 노출·순위를 위해 제로보다 약간 낮은 ROAS 까지 허용', left };
    if (left > 14) return { min: 1.0, good: 1.4, label: `시즌 후반 (D-${left})`, hint: '시즌 후반: 제로 이상은 지키면서 노출 유지', left };
    return { min: 1.2, good: 1.8, label: `시즌 막바지 (D-${Math.max(left, 0)})`, hint: '시즌 막바지: 손해 광고는 바로 정리, 이익 나는 것만', left };
  }
  return { min: 1.0, good: 1.5, label: '보통', hint: '' };
}
// 최근 N일(광고 데이터가 있는 날 기준) 캠페인별 효율 점검 + 직전 N일과 비교(노출·광고비·광고 이익 증감, 목표 ROAS 변경 효과). 운영 중인 캠페인만.
// 상태: red = 허용 하한 미만(조정 필요) / blue = 여유 / green = 적정 / unknown = 제로 ROAS 모름 / idle = 광고비 없음
export function roasCheck(d, days = 3) {
  const st = campaignStatus(d); const allDates = Object.keys(d.ads).filter((x) => Object.keys(d.ads[x]).length).sort();
  const adDates = allDates.slice(-days); const prevDates = allDates.slice(-days * 2, -days);
  if (!adDates.length) return { dates: [], prevDates: [], rows: [] };
  const last = adDates[adDates.length - 1];
  const wa = new Date(last + 'T00:00:00'); wa.setDate(wa.getDate() - 29); const since = `${wa.getFullYear()}-${String(wa.getMonth() + 1).padStart(2, '0')}-${String(wa.getDate()).padStart(2, '0')}`;
  const sum = (dates) => { const agg = {}; for (const date of dates) for (const [c, a] of Object.entries(d.ads[date])) { if (!isRunning(st, c)) continue; const x = (agg[c] ||= { spend: 0, revenue: 0, orders: 0, clicks: 0, impressions: 0, target: null, targetFirst: null, budget: 0, days: 0 }); x.spend += a.spend || 0; x.revenue += a.ad_revenue || 0; x.orders += a.ad_orders || 0; x.clicks += a.clicks || 0; x.impressions += a.impressions || 0; const tg = targetAt(d, c, date) || a.target_roas; if (tg) { x.target = tg; if (x.targetFirst == null) x.targetFirst = tg; } if (a.budget) x.budget = a.budget; x.days++; } return agg; };
  const cur = sum(adDates), prev = sum(prevDates);
  const pct = (a, b) => (b ? (a - b) / b : null);
  const rows = Object.keys(cur).map((c) => {
    const x = { campaign: c, ...cur[c] }; const p = prev[c] || null;
    // 제로 ROAS 우선순위: 캠페인에 직접 넣은 값 > 기본값(설정, 처음엔 250%) . 옵션 마진으로 계산한 값은 참고로만 보여 준다
    const calc = computeZeroRoas(d, c, since); const dflt = zeroRoasDefault(d);
    const zeroOn = (date) => zeroRoasAt(d, c, date) || dflt;
    // 지금 쓰는 제로 ROAS = 오늘 기준으로 유효한 값 (오늘부터 적용한 것도 바로 '입력됨'으로). 날짜별 이익 계산은 그날 값으로
    const todayIso = (() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; })();
    const manual = zeroRoasAt(d, c, todayIso); const zero = manual || dflt; const roas = x.spend ? x.revenue / x.spend : 0;
    const hist = zeroRoasHistory(d, c); const curEntry = [...hist].reverse().find((h) => h.from <= todayIso) || null; const upcoming = hist.filter((h) => h.from > todayIso);
    // 광고 이익(추정) = Σ날짜별 광고매출 ÷ 그날의 제로 ROAS − 광고비(부가세 포함). 제로가 날짜별로 다르면 그날 값으로
    const profitOf = (dates) => { let v = 0, any = false; for (const date of dates) { const a = d.ads[date]?.[c]; if (!a) continue; any = true; v += (a.ad_revenue || 0) / zeroOn(date) - (a.spend || 0) * 1.1; } return any ? v : null; };
    const profit = profitOf(adDates), prevProfit = p ? profitOf(prevDates) : null;
    const modeInfo = d.campMode?.[c] || null; const band = roasBand(modeInfo, last);
    const daily = adDates.map((date) => { const a = d.ads[date]?.[c]; return { date, spend: a?.spend || 0, revenue: a?.ad_revenue || 0, roas: a?.spend ? (a.ad_revenue || 0) / a.spend : 0 }; });
    const trend = p ? { impressions: pct(x.impressions, p.impressions), spend: pct(x.spend, p.spend), revenue: pct(x.revenue, p.revenue), profit: profit != null && prevProfit != null ? profit - prevProfit : null, roasPrev: p.spend ? p.revenue / p.spend : 0, targetPrev: p.target } : null;
    const targetChanged = !!(trend && trend.targetPrev && x.target && Math.abs(trend.targetPrev - x.target) > 0.005) || (x.targetFirst && x.target && Math.abs(x.targetFirst - x.target) > 0.005);
    let status = 'idle'; const tips = [];
    if (x.spend > 0) {
      if (!zero) { status = 'unknown'; tips.push('제로 ROAS 를 모릅니다 — 옵션 마진을 넣거나 직접 입력하세요'); }
      else {
        const lo = zero * band.min, hi = zero * band.good;
        if (roas < lo) { status = 'red'; tips.push(`ROAS ${Math.round(roas * 100)}% < 허용 하한 ${Math.round(lo * 100)}% (제로 ${Math.round(zero * 100)}%${band.min !== 1 ? ` × ${band.min}` : ''}) — 목표 ROAS 를 ${Math.round(lo * 100)}% 이상으로 올리거나 입찰·키워드를 줄이세요`); }
        else if (roas >= hi) { status = 'blue'; tips.push(`ROAS ${Math.round(roas * 100)}% ≥ ${Math.round(hi * 100)}% — 여유. 목표 ROAS 를 낮춰 노출을 늘릴 여지${x.budget && x.spend / x.days >= x.budget * 0.9 ? ', 예산이 거의 소진되니 예산 증액 검토' : ''}`); }
        else { status = 'green'; tips.push(`적정 (허용 ${Math.round(lo * 100)}~${Math.round(hi * 100)}%)`); }
        if (x.target && x.target < zero && band.min >= 1) tips.push(`광고센터 목표(${Math.round(x.target * 100)}%)가 제로(${Math.round(zero * 100)}%)보다 낮게 설정돼 있습니다`);
      }
      if (trend) {
        const parts = [];
        if (trend.impressions != null) parts.push(`노출 ${trend.impressions >= 0 ? '+' : ''}${Math.round(trend.impressions * 100)}%`);
        if (trend.profit != null) parts.push(`광고 이익 ${trend.profit >= 0 ? '+' : ''}${Math.round(trend.profit).toLocaleString('ko-KR')}원`);
        if (parts.length) {
          const head = targetChanged ? `목표 ROAS ${Math.round((trend.targetPrev || x.targetFirst) * 100)}% → ${Math.round(x.target * 100)}% 로 바꾼 뒤 ` : '직전 기간 대비 ';
          let verdict = '';
          if (targetChanged) {
            if (trend.profit != null && trend.profit < 0 && trend.impressions != null && trend.impressions < -0.2) verdict = ' → 노출과 이익이 함께 줄어 조정이 지나쳤습니다. 목표를 조금 되돌리세요';
            else if (trend.profit != null && trend.profit >= 0) verdict = ' → 이익이 늘어 조정이 잘 됐습니다. 유지';
            else if (trend.impressions != null && trend.impressions > 0.2 && trend.profit != null && trend.profit < 0) verdict = ' → 노출은 늘었지만 이익이 줄었습니다. 목표를 조금 올리세요';
          } else if (trend.impressions != null && trend.impressions < -0.3 && status !== 'red') verdict = ' → 노출이 크게 줄었습니다. 목표 ROAS 를 낮추거나 예산·입찰을 확인하세요';
          tips.push(head + parts.join(', ') + verdict);
        }
      }
      if (calc?.zero && Math.abs(calc.zero - zero) / zero > 0.25) tips.push(`옵션 마진으로 계산한 제로는 ${Math.round(calc.zero * 100)}% (쓰는 값 ${Math.round(zero * 100)}%) — 차이가 크면 마진·판매가를 확인하세요`);
      if (band.hint) tips.push(band.hint);
    }
    const tNow = targetAt(d, c, todayIso); const tLog = targetHistory(d, c); const target = tNow || x.target || null;
    const tFrom = tNow ? [...tLog].reverse().find((h) => h.from <= todayIso)?.from : '';
    // 데이터 기간이 끝난 뒤에 목표를 바꿨으면, 지금 숫자는 예전 목표의 결과 → 새 목표로 며칠 쌓일 때까지 추천하지 않음 (추천이 꼬리를 물고 커지지 않게)
    const rec = tNow && x.target && Math.abs(tNow - x.target) > 0.005 && tFrom > last
      ? { value: tNow, dir: 'keep', why: `${tFrom.slice(5)} 에 목표를 ${Math.round(tNow * 100)}% 로 바꿨습니다 — 바뀐 목표로 2~3일 쌓인 보고서를 넣은 뒤 다시 보세요` }
      : recommendTarget({ roas, spend: x.spend, clicks: x.clicks, orders: x.orders }, zero, band, x.target || tNow || null);
    return { ...x, roas, daily, target, targetSource: tNow ? 'manual' : x.target ? 'read' : '', targetFrom: tFrom, rec, zero, zeroSource: manual ? 'manual' : 'default', zeroFrom: curEntry?.from || '', zeroUpcoming: upcoming, zeroHistory: hist, calc, profit, prevProfit, trend, targetChanged, mode: modeInfo?.mode || 'normal', modeEnd: modeInfo?.end || '', band, status, note: tips.join(' · ') };
  });
  const order = { red: 0, unknown: 1, green: 2, blue: 3, idle: 4 };
  rows.sort((a, b) => order[a.status] - order[b.status] || b.spend - a.spend);
  return { dates: adDates, prevDates, rows };
}

// ---- 어제 데이터를 받아도 되는 시각 ----
// 쿠팡 숫자는 오전엔 덜 잡혀 있어서, 설정한 예약 시각(기본 13:00) 전에는 '어제'를 받지 않는다 → 그 전에는 그저께까지만
export async function safeEndIso(now = new Date()) {
  let autoTime = '13:00';
  try { const r = await chrome.storage.sync.get('autoTime'); if (r && r.autoTime) autoTime = r.autoTime; } catch { /* 설정 없음 */ }
  const [hh, mm] = String(autoTime).split(':').map(Number);
  const y = new Date(now); y.setDate(y.getDate() - 1);
  if (now.getHours() * 60 + now.getMinutes() < hh * 60 + mm) y.setDate(y.getDate() - 1);
  return `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
}

// 실시간(오늘 지금까지) 숫자로 '지금 할 일' — 주문이 몰리기 전(18시 등)에 손볼 것만, 광고비가 어느 정도 쓰인 캠페인만
// 오늘 광고매출은 전환이 늦게 잡혀 실제보다 낮게 보이므로 허용 하한의 80% 밑이면서 예상 순이익이 마이너스일 때만 '올리기'
export function rtActions(d, snap, today, { minSpend = 20000 } = {}) {
  const out = []; const won = (v) => `${Math.round(v).toLocaleString('ko-KR')}원`; const pc = (v) => `${Math.round(v * 100)}%`;
  const lastBudget = (c) => { for (const dt of Object.keys(d.ads || {}).sort().reverse()) { const b = d.ads[dt]?.[c]?.budget; if (b) return b; } return 0; };
  for (const [c, x] of Object.entries(snap?.camps || {})) {
    if (!(x.spend >= minSpend)) continue;
    const zero = zeroRoasAt(d, c, today) || zeroRoasDefault(d); const band = roasBand(d.campMode?.[c] || null, today);
    const lo = zero * band.min, hi = zero * band.good; const roas = x.ad_roas || 0;
    const target = x.target_roas || targetAt(d, c, today) || null;
    if (roas < lo * 0.8 && (x.profit ?? -1) < 0) {
      const rec = recommendTarget({ roas, spend: x.spend, clicks: x.clicks || 0, orders: x.ad_orders || 0 }, zero, band, target);
      if (rec && rec.dir === 'up') out.push({ campaign: c, kind: 'up', value: rec.value, text: `${c}: 오늘 광고비 ${won(x.spend)} · 광고 ROAS ${pc(roas)} (허용 하한 ${pc(lo)}) · 예상 순이익 ${won(x.profit ?? 0)} → 목표 ${target ? pc(target) + '→' : ''}${pc(rec.value)}`, why: rec.why, loss: x.profit ?? 0 });
      else out.push({ campaign: c, kind: 'watch', text: `${c}: 오늘 광고비 ${won(x.spend)} · 광고 ROAS ${pc(roas)} (허용 하한 ${pc(lo)}) — 아직 데이터가 적어 지켜보기`, loss: x.profit ?? 0 });
    } else if (roas >= hi) {
      const b = lastBudget(c);
      if (b && x.spend >= b * 0.7) out.push({ campaign: c, kind: 'budget', text: `${c}: 광고 ROAS ${pc(roas)} 로 좋고 예산의 ${pc(x.spend / b)} 를 썼습니다 (예산 ${won(b)}) → 저녁 주문 전에 예산 늘리기 검토`, loss: 0 });
    }
  }
  return out.sort((a, b) => (a.kind === 'up' ? 0 : a.kind === 'watch' ? 1 : 2) - (b.kind === 'up' ? 0 : b.kind === 'watch' ? 1 : 2) || a.loss - b.loss);
}
