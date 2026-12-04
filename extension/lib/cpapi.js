// 쿠팡 윙 Open API (공식 판매자 API): HMAC 서명 · 로켓그로스 재고 · 로켓그로스 주문
// 키는 chrome.storage.local 'cpApi' = { vendorId, accessKey, secretKey } 에만 둔다 (백업 파일·동기화에 넣지 않음)
// 문서: developers.coupang.com — HMAC Signature 생성 / 로켓창고 재고 API / 로켓그로스 주문 API(목록 쿼리)
export const CP_HOST = 'https://api-gateway.coupang.com';
export const CP_ORIGIN = 'https://api-gateway.coupang.com/*';
export const RG_INVENTORY = (v) => `/v2/providers/rg_open_api/apis/api/v1/vendors/${encodeURIComponent(v)}/rg/inventory/summaries`;
export const RG_ORDERS = (v) => `/v2/providers/rg_open_api/apis/api/v1/vendors/${encodeURIComponent(v)}/rg/orders`;
export const SELLER_PRODUCTS = '/v2/providers/seller_api/apis/api/v1/marketplace/seller-products';
const PAGE_GAP_MS = 1300;   // 분당 50회 제한 → 한 번 부르고 1.3초 쉼

// 서명 시각: GMT 기준 yyMMdd'T'HHmmss'Z' (예: 261127T053105Z)
export const signedDate = (now = new Date()) => now.toISOString().slice(2, 19).replace(/[-:]/g, '') + 'Z';
// 보내는 쿼리 그대로 서명한다 (넣은 순서 유지, 빈 값은 'key=' 로)
export const buildQuery = (params = {}) => Object.entries(params).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
export async function hmacHex(secret, message) {
  const enc = new TextEncoder(); const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(message)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// Authorization: CEA algorithm=HmacSHA256, access-key=…, signed-date=…, signature=hex(HMAC(secret, 시각+메서드+경로+쿼리))
export async function authHeader({ accessKey, secretKey }, method, path, query = '', now = new Date()) {
  const dt = signedDate(now); const sig = await hmacHex(secretKey, dt + method + path + query);
  return `CEA algorithm=HmacSHA256, access-key=${accessKey}, signed-date=${dt}, signature=${sig}`;
}
export const credsOk = (c) => !!(c && /^A\d{5,}$/i.test(String(c.vendorId || '').trim()) && c.accessKey && c.secretKey);

// 응답 오류를 알아듣기 쉬운 말로 (키·IP·횟수)
export function explainError(status, body = '') {
  const b = String(body || '').slice(0, 300);
  if (status === 401) return `키가 맞지 않거나 기간(180일)이 끝났습니다. 윙 → OPEN API 키 화면의 Access Key · Secret Key 를 다시 넣어 주세요 (${b})`;
  if (status === 403) return /ip|IP|address|허용|whitelist/i.test(b) || !b ? `이 PC 의 인터넷 주소(IP)가 키에 등록돼 있지 않습니다. 집 인터넷 IP 가 바뀌었을 수 있으니 findip.kr 에서 지금 IP 를 확인해 윙 → OPEN API 키 → 수정에서 추가하세요 (${b})` : `거절됨: ${b}`;
  if (status === 429) return '너무 자주 불렀습니다 (분당 50회 제한). 잠시 뒤 다시 하세요';
  if (status === 400) return `요청 값이 맞지 않습니다 — 업체코드(A로 시작)를 확인하세요 (${b})`;
  return `HTTP ${status} ${b}`;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// GET 한 번 (429 면 한 번 쉬었다 다시)
export async function cpGet(creds, path, params = {}, { fetchImpl = fetch, now } = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const query = buildQuery(params);
    const auth = await authHeader(creds, 'GET', path, query, now ? now() : new Date());
    const r = await fetchImpl(`${CP_HOST}${path}${query ? '?' + query : ''}`, { method: 'GET', headers: { Authorization: auth, 'Content-Type': 'application/json;charset=UTF-8' } });
    const text = await r.text();
    if (r.status === 429 && !attempt) { await sleep(15000); continue; }
    if (!r.ok) { const e = new Error(explainError(r.status, text)); e.status = r.status; throw e; }
    try { return JSON.parse(text); } catch { throw new Error(`응답을 읽지 못했습니다: ${text.slice(0, 200)}`); }
  }
  throw new Error(explainError(429));
}
// 로켓창고 재고 전체 (nextToken 으로 끝까지)
export async function rgInventoryAll(creds, { fetchImpl, gap = PAGE_GAP_MS, maxPages = 200, onPage } = {}) {
  const out = []; let token = null; let pages = 0;
  do {
    if (pages) await sleep(gap);
    const j = await cpGet(creds, RG_INVENTORY(creds.vendorId.trim()), token ? { nextToken: token } : {}, { fetchImpl });
    out.push(...(j.data || [])); pages++; onPage?.(pages, out.length);
    const nt = j.nextToken ? String(j.nextToken) : null; token = nt && nt !== token ? nt : null;
  } while (token && pages < maxPages);
  return { items: out, pages };
}
// 내가 등록한 로켓그로스 상품 전체 (등록상품 → 옵션). 반품·중고 재판매 옵션은 여기 없다
export async function rgProductsAll(creds, { fetchImpl, gap = PAGE_GAP_MS, maxPages = 100 } = {}) {
  const out = []; let token = null; let pages = 0;
  do {
    if (pages) await sleep(gap);
    const j = await cpGet(creds, SELLER_PRODUCTS, { vendorId: creds.vendorId.trim(), ...(token ? { nextToken: token } : {}), maxPerPage: 100, businessTypes: 'rocketGrowth' }, { fetchImpl });
    out.push(...(j.data || [])); pages++;
    const nt = j.nextToken != null ? String(j.nextToken).trim() : ''; token = nt && nt !== token ? nt : null;
  } while (token && pages < maxPages);
  return { products: out, pages };
}
// 등록상품 목록 → 로켓그로스 옵션ID 별 { product_id(등록상품ID), product_name, option_name, status }
export function rgItemsFromProducts(products) {
  const out = {};
  for (const p of products || []) for (const it of p?.items || []) {
    const rg = it?.rocketGrowthItemData || it?.rocketGrowthItem; const vid = rg?.vendorItemId; if (vid == null || vid === '') continue;
    out[String(vid)] = { product_id: p.sellerProductId != null ? String(p.sellerProductId) : '', product_name: p.sellerProductName || '', option_name: it.itemName || '', status: p.statusName || '' };
  }
  return out;
}
// 재고 줄을 '내가 등록한 새 상품' 과 '그 밖(반품·중고 재판매 등)' 으로 나눈다. 등록 목록을 못 받았으면 나누지 않음
export function splitResale(rows, reg, keepIds = []) {
  if (!reg || !Object.keys(reg).length) return { keep: rows, resale: [] };
  const keep = [], resale = []; const ok = new Set((keepIds || []).map(String));
  for (const r of rows) { const g = reg[r.option_id]; if (!g) { if (ok.has(r.option_id)) keep.push(r); else resale.push(r); continue; } keep.push({ ...r, product_id: r.product_id || g.product_id, product_name: r.product_name || g.product_name, option_name: r.option_name || g.option_name }); }
  return { keep, resale };
}
// 등록한 로켓그로스 옵션인데 창고 재고 목록에 없는 것 (한 번도 입고 안 됨 등) → 재고 0 줄
export function registeredZeroRows(reg, haveIds) {
  const have = new Set([...(haveIds || [])].map(String)); const out = [];
  for (const [oid, g] of Object.entries(reg || {})) { if (have.has(oid) || /삭제|반려/.test(g.status || '')) continue; out.push({ option_id: oid, stock: 0, sales30: null, product_id: g.product_id, product_name: g.product_name, option_name: g.option_name, source: 'api-reg' }); }
  return out;
}
// 로켓그로스 주문 (결제일 기준, 한 번에 최대 30일 → 나눠 부름)
const ymd = (iso) => iso.replace(/-/g, '');
export const addDaysIso = (iso, n) => { const x = new Date(iso + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export function dateChunks(from, to, span = 30) { const out = []; for (let a = from; a <= to; a = addDaysIso(a, span)) { const b = addDaysIso(a, span - 1); out.push([a, b < to ? b : to]); } return out; }
export async function rgOrders(creds, from, to, { fetchImpl, gap = PAGE_GAP_MS, maxPages = 500 } = {}) {
  const out = []; let pages = 0;
  for (const [a, b] of dateChunks(from, to)) {
    let token = null;
    do {
      if (pages) await sleep(gap);
      const j = await cpGet(creds, RG_ORDERS(creds.vendorId.trim()), { paidDateFrom: ymd(a), paidDateTo: ymd(b), ...(token ? { nextToken: token } : {}) }, { fetchImpl });
      out.push(...(j.data || [])); pages++;
      const nt = j.nextToken ? String(j.nextToken) : null; token = nt && nt !== token ? nt : null;
    } while (token && pages < maxPages);
  }
  return { orders: out, pages };
}

// 재고 API 응답 → 재고 줄 (이름은 판매 기록·예전 재고에서)
// names: { option_id: { product_name, option_name, product_id } }
export function inventoryRowsFromApi(items, names = {}) {
  const rows = [];
  for (const x of items || []) {
    const oid = String(x?.vendorItemId ?? '').trim(); if (!oid || oid === '0') continue;
    const stock = Number(x?.inventoryDetails?.totalOrderableQuantity); const s30 = Number(x?.salesCountMap?.SALES_COUNT_LAST_THIRTY_DAYS);
    const n = names[oid] || {};
    rows.push({ option_id: oid, stock: Number.isFinite(stock) ? stock : 0, sales30: Number.isFinite(s30) ? s30 : null, sku: x?.externalSkuId != null ? String(x.externalSkuId) : '', product_name: n.product_name || '', option_name: n.option_name || '', product_id: n.product_id || '', source: 'api' });
  }
  return rows;
}
// 주문 → 날짜(한국 시각)별 옵션별 수량·금액
export function ordersByDay(orders) {
  const out = {};
  for (const o of orders || []) {
    const t = Number(o?.paidAt); if (!Number.isFinite(t)) continue;
    const day = new Date(t + 9 * 3600000).toISOString().slice(0, 10);
    for (const it of o.orderItems || []) {
      const oid = String(it?.vendorItemId ?? ''); if (!oid || oid === '0') continue;
      const q = Number(it.salesQuantity) || 0; const p = Number(String(it.unitSalesPrice ?? '').replace(/,/g, '')) || 0;
      const c = ((out[day] ||= {})[oid] ||= { option_id: oid, product_name: it.productName || '', quantity: 0, revenue: 0, orders: 0 });
      c.quantity += q; c.revenue += q * p; c.orders += 1;
    }
  }
  return out;
}

// 주문 API 로 받은 날짜별 옵션 판매(ordersByDay) → 장부 판매 행 (로켓그로스). names: 옵션ID → 이름
// 이미 판매분석 엑셀·화면으로 받은 날(source 가 api 가 아닌 줄이 있는 날)은 그대로 둔다 (그쪽이 판매자배송·방문자까지 있어 더 자세함)
export function salesFromOrders(d, byDay, { from, to, names = {} }) {
  const out = {}; const kept = [];
  for (let day = from; day <= to; day = addDaysIso(day, 1)) {
    const cur = d.sales?.[day] || {}; if (Object.values(cur).some((x) => x.source !== 'api')) { kept.push(day); continue; }
    const m = byDay[day] || {}; const rows = {};
    for (const x of Object.values(m)) {
      const n = names[x.option_id] || {};
      rows[x.option_id] = { date: day, option_id: x.option_id, product_name: n.product_name || x.product_name || '', option_name: n.option_name || x.product_name || '', product_id: n.product_id || '', category: '', sales_type: '로켓그로스', revenue: x.revenue, orders: x.orders, quantity: x.quantity, visitors: 0, views: 0, carts: 0, conversion: 0, returns: x.returns ?? null, cancels: x.cancels ?? null, gross_qty: x.gross_qty ?? null, source: 'api' };
    }
    out[day] = rows;
  }
  return { days: out, kept };
}

// ---- 반품·취소 (반품/취소 요청 목록 API): 완료된 반품(CC)과 취소만, 주문번호로 그 주문의 결제일 판매에서 뺀다 ----
// 응답의 이름·전화번호·주소는 쓰지도 저장하지도 않는다 (주문번호 · 옵션ID · 수량 · 상태 · 접수 시각만)
export const RETURNS = (v) => `/v2/providers/openapi/apis/api/v6/vendors/${encodeURIComponent(v)}/returnRequests`;
export function slimReturns(list, type) {
  const out = [];
  for (const r of list || []) for (const it of r?.returnItems || []) {
    const oid = String(it?.vendorItemId ?? ''); const q = Number(it?.cancelCount) || 0; if (!oid || !q) continue;
    out.push({ orderId: String(r.orderId ?? ''), option_id: oid, qty: q, type: type || r.receiptType || '', status: r.receiptStatus || '', at: String(r.createdAt || '').slice(0, 10) });
  }
  return out;
}
export async function returnsRange(creds, from, to, { fetchImpl, gap = PAGE_GAP_MS, maxPages = 200 } = {}) {
  const out = []; let pages = 0;
  for (const [a, b] of dateChunks(from, to)) {
    for (const q of [{ status: 'CC' }, { cancelType: 'CANCEL' }]) {   // 반품완료 · 취소
      let token = null;
      do {
        if (pages) await sleep(gap);
        const j = await cpGet(creds, RETURNS(creds.vendorId.trim()), { createdAtFrom: a, createdAtTo: b, ...q, ...(token ? { nextToken: token } : {}), maxPerPage: 50 }, { fetchImpl });
        out.push(...slimReturns(j.data, q.cancelType ? 'CANCEL' : 'RETURN')); pages++;
        const nt = j.nextToken ? String(j.nextToken) : null; token = nt && nt !== token ? nt : null;
      } while (token && pages < maxPages);
    }
  }
  const seen = new Set(); return { returns: out.filter((x) => { const k = `${x.orderId}|${x.option_id}|${x.type}|${x.qty}|${x.at}`; if (seen.has(k)) return false; seen.add(k); return true; }), pages };
}
// 주문 + 반품·취소 → 날짜별 옵션 판매 (반품·취소 수량을 그 주문의 결제일에서 뺌)
export function netOrdersByDay(orders, returns) {
  const byDay = ordersByDay(orders); const idx = {};
  for (const o of orders || []) {
    const t = Number(o?.paidAt); if (!Number.isFinite(t)) continue;
    const e = (idx[String(o.orderId)] ||= { day: new Date(t + 9 * 3600000).toISOString().slice(0, 10), items: {} });
    for (const it of o.orderItems || []) {
      const oid = String(it?.vendorItemId ?? ''); if (!oid || oid === '0') continue;
      const x = (e.items[oid] ||= { qty: 0, unit: 0 }); x.qty += Number(it.salesQuantity) || 0; x.unit = Number(String(it.unitSalesPrice ?? '').replace(/,/g, '')) || x.unit;
    }
  }
  let matched = 0, unmatched = 0;
  for (const r of returns || []) {
    const o = idx[r.orderId]; const it = o?.items[r.option_id]; const row = o && byDay[o.day]?.[r.option_id];
    if (!row || !it) { unmatched++; continue; }
    const q = Math.min(r.qty, it.qty); if (!q) continue; it.qty -= q;
    if (row.gross_qty == null) row.gross_qty = row.quantity;
    row.quantity -= q; row.revenue -= q * it.unit; row.returns = (row.returns || 0) + (r.type === 'RETURN' ? q : 0); row.cancels = (row.cancels || 0) + (r.type === 'CANCEL' ? q : 0); matched++;
  }
  return { byDay, matched, unmatched };
}

// ---- 판매가 (상품 조회 API: 로켓그로스 옵션의 priceData.salePrice) ----
export async function productPrices(creds, sellerProductIds, { fetchImpl, gap = PAGE_GAP_MS } = {}) {
  const out = []; let n = 0; const errs = []; const items = {};
  for (const id of sellerProductIds) {
    if (n++) await sleep(gap);
    try {
      const j = await cpGet(creds, `${SELLER_PRODUCTS}/${encodeURIComponent(id)}`, {}, { fetchImpl });
      const p0 = j?.data || {};
      for (const it of p0.items || []) {
        const rg = it?.rocketGrowthItemData; const vid = rg?.vendorItemId; if (vid == null || vid === '') continue;
        items[String(vid)] = { product_id: String(id), product_name: p0.sellerProductName || '', option_name: it.itemName || '', status: p0.statusName || '' };
        const p = Number(rg?.priceData?.salePrice); if (Number.isFinite(p) && p > 0) out.push({ option_id: String(vid), price: p, sellerProductId: String(id), name: it.itemName || '', product_name: p0.sellerProductName || '' });
      }
    } catch (e) { errs.push(`${id}: ${e.message}`); if (/IP|키가 맞지/.test(e.message)) break; }
  }
  return { prices: out, items, errors: errs, calls: n };
}
// 지난 판매가와 비교 → 바뀐 옵션 (처음 보는 옵션은 기록만)
export function priceChanges(prev, list, today) {
  const prices = { ...(prev || {}) }; const changes = [];
  for (const x of list) {
    const p = prices[x.option_id];
    if (p && p.price !== x.price) changes.push({ option_id: x.option_id, from: p.price, to: x.price, date: today, name: x.name || '', product_name: x.product_name || '' });
    if (!p || p.price !== x.price) prices[x.option_id] = { price: x.price, since: today, prev: p ? p.price : null };
  }
  return { prices, changes };
}
// 판매가가 바뀌면 마진도 바뀐다: 마진 = 판매가 − (판매가×수수료 + 물류비)×1.1 − 원가 → 차이 = 가격 차이 × (1 − 수수료×1.1)
export const marginAfterPrice = (margin, from, to, fee = 0.108) => Math.round((Number(margin) || 0) + (to - from) * (1 - fee * 1.1));
