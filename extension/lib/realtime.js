// 실시간(오늘) ROAS: 매 정시 판매분석 '오늘' 판매 리포트와 광고센터 '오늘' 캠페인 숫자를 받아,
// 캠페인마다 그 캠페인에 들어 있는 등록상품ID(연결된 옵션의 등록상품) 전체 매출을 합해 광고비와 비교한다.
// 오늘 숫자는 하루가 끝나지 않은 값이라 장부(d.sales·d.ads)에는 넣지 않고 따로(ccrealtime) 둔다.
import { optionFacts, marginLookup, brandChecker } from './store.js';

export const KEY_RT = 'ccrealtime';          // { 'YYYY-MM-DD': [snapshot, ...] } 최근 14일
export const KEY_RT_SALES = 'ccrealtimeSales'; // 방금 받은 오늘 판매 리포트 { date, at, rows }
export const VAT = 1.1;

export function todayIso(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

// 광고센터 캠페인 표 → 캠페인별 오늘 광고비. 표에 '오늘 누적광고비' 칸이 있으면(기간과 상관없이 오늘 쓴 돈) 그 칸을,
// 없고 화면 기간이 오늘이면 일반 광고비·전환매출을 쓴다. 오늘 칸만 쓸 때는 광고센터 전환매출을 모른다(revenueKnown=false)
const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[^\d.\-]/g, '')); return Number.isFinite(n) ? n : 0; };
export function todayAdsRows(records, normalizeAds, date, periodIsToday) {
  const keys = records.length ? Object.keys(records[0]) : [];
  const todayKey = keys.find((k) => /오늘/.test(k) && /광고비|소진|비용/.test(k));
  const campKey = keys.find((k) => /캠페인/.test(k) && !/ID|아이디|유형|타입|상태/.test(k));
  if (todayKey) {
    const rows = records.map((rec) => { const n = normalizeAds([rec], date)[0]; const campaign = n?.campaign || String(rec[campKey] ?? '').trim(); if (!campaign || /합계|총계/.test(campaign)) return null; return { campaign, target_roas: n?.target_roas || null, spend: num(rec[todayKey]), ad_revenue: 0, ad_orders: 0, clicks: 0, impressions: 0, revenueKnown: false }; }).filter(Boolean);
    return { rows, how: todayKey };
  }
  if (periodIsToday) return { rows: normalizeAds(records, date).map((x) => ({ ...x, revenueKnown: true })), how: 'period' };
  return { rows: null, headers: keys };
}

// salesRows: normalizeSales(오늘) 결과, adsRows: 위 todayAdsRows 결과
export function computeSnapshot(d, salesRows, adsRows, at = new Date()) {
  const date = todayIso(at); const facts = optionFacts(d); const margin = marginLookup(d); const mine = brandChecker(d);
  const sales = (salesRows || []).filter((r) => (r.quantity || 0) > 0 || (r.revenue || 0) > 0).filter((r) => mine(r.option_name, r.product_name));
  const todayPid = {}; for (const r of sales) if (r.product_id) todayPid[r.option_id] = String(r.product_id);
  const pidOf = (oid) => String(facts[oid]?.product_id || todayPid[oid] || '');
  // 캠페인 → 연결된 옵션, 그 옵션들의 등록상품ID
  const campOids = {}, campPids = {};
  for (const o of d.options || []) {
    if (!o.campaign) continue;
    (campOids[o.campaign] ||= new Set()).add(o.option_id);
    const p = pidOf(o.option_id); if (p) (campPids[o.campaign] ||= new Set()).add(p);
  }
  // 마진을 넣지 않은 옵션(같은 상품의 다른 색상·윙 옵션 등)은 같은 등록상품 옵션의 마진으로 추정한다 (estQty 로 표시)
  const pidMargin = {};
  for (const o of d.options || []) { const p = pidOf(o.option_id); const m = margin(o.option_id, date) || 0; if (p && m && !pidMargin[p]) pidMargin[p] = m; }
  const marginOf = (r) => { const m = margin(r.option_id, date) || 0; if (m) return [m, false]; const p = String(r.product_id || pidOf(r.option_id) || ''); return p && pidMargin[p] ? [pidMargin[p], true] : [0, false]; };
  const camps = {};
  for (const a of adsRows || []) {
    if (!a.campaign) continue;
    const c = (camps[a.campaign] ||= { spend: 0, ad_revenue: 0, ad_orders: 0, clicks: 0, impressions: 0, revenue: 0, qty: 0, margin: 0, noMarginQty: 0, estQty: 0, products: 0 });
    c.spend += a.spend || 0; c.ad_revenue += a.ad_revenue || 0; c.ad_orders += a.ad_orders || 0; c.clicks += a.clicks || 0; c.impressions += a.impressions || 0;
    if (a.target_roas) c.target_roas = a.target_roas;   // 광고센터 화면의 지금 목표효율 (매시간 바뀐 값 그대로)
  }
  // 판매 한 줄은 캠페인 한 곳에만 넣는다: 옵션이 연결된 캠페인 → 없으면(윙·다른 색상 등) 같은 등록상품 옵션이 연결된 캠페인 중
  // 오늘 광고비를 쓴 곳, 그중 그 상품 옵션이 많이 들어 있는 곳. (한 상품의 옵션을 두 캠페인에 나눠 넣었을 때 매출이 양쪽에 두 번 잡히지 않게)
  const linkedCamp = {}; const pidCampN = {};
  for (const o of d.options || []) { if (!o.campaign) continue; linkedCamp[o.option_id] = o.campaign; const p = pidOf(o.option_id); if (p) { const m = (pidCampN[p] ||= {}); m[o.campaign] = (m[o.campaign] || 0) + 1; } }
  const campFor = (r) => {
    if (linkedCamp[r.option_id]) return linkedCamp[r.option_id];
    const m = pidCampN[String(r.product_id || pidOf(r.option_id) || '')]; if (!m) return null;
    const live = Object.keys(m).filter((c) => camps[c] && camps[c].spend > 0); const pool = live.length ? live : Object.keys(m);
    return pool.sort((a, b) => (m[b] - m[a]) || b.localeCompare(a, 'ko', { numeric: true }))[0];
  };
  for (const r of sales) {
    const c = camps[campFor(r)]; if (!c) continue;
    const [m, est] = marginOf(r);
    c.revenue += r.revenue || 0; c.qty += r.quantity || 0; c.margin += (r.quantity || 0) * m; if (!m) c.noMarginQty += r.quantity || 0; if (est) c.estQty += r.quantity || 0;
  }
  for (const [name, c] of Object.entries(camps)) {
    c.products = (campPids[name] || new Set()).size;
    c.roas = c.spend ? c.revenue / c.spend : 0; c.ad_roas = c.spend ? c.ad_revenue / c.spend : 0; c.profit = c.margin - c.spend * VAT;
  }
  const total = { spend: 0, ad_revenue: 0, revenue: 0, qty: 0, margin: 0, noMarginQty: 0 };
  for (const c of Object.values(camps)) { total.spend += c.spend; total.ad_revenue += c.ad_revenue; }
  for (const r of sales) { const [m, est] = marginOf(r); total.revenue += r.revenue || 0; total.qty += r.quantity || 0; total.margin += (r.quantity || 0) * m; if (!m) total.noMarginQty += r.quantity || 0; if (est) total.estQty = (total.estQty || 0) + (r.quantity || 0); }
  total.roas = total.spend ? total.revenue / total.spend : 0; total.ad_roas = total.spend ? total.ad_revenue / total.spend : 0; total.profit = total.margin - total.spend * VAT;
  // 받은 원본(옵션별 판매·캠페인별 광고비)도 같이 둔다 → 나중에 마진·옵션 연결을 바꾸면 화면에서 다시 계산 (recomputeDay)
  const raw = { sales: (salesRows || []).filter((r) => (r.quantity || 0) > 0 || (r.revenue || 0) > 0).map((r) => ({ option_id: r.option_id, product_id: r.product_id || '', option_name: r.option_name || '', product_name: r.product_name || '', quantity: r.quantity || 0, revenue: r.revenue || 0 })),
    ads: (adsRows || []).map((a) => ({ campaign: a.campaign, target_roas: a.target_roas || null, spend: a.spend || 0, ad_revenue: a.ad_revenue || 0, ad_orders: a.ad_orders || 0, clicks: a.clicks || 0, impressions: a.impressions || 0, revenueKnown: a.revenueKnown })) };
  return { at: at.getTime(), hour: at.getHours(), date, total, camps, adRevenueKnown: (adsRows || []).some((a) => a.revenueKnown !== false), raw };
}
// 저장된 하루치 기록을 지금의 마진·옵션 연결·캠페인 합치기로 다시 계산 (원본이 있는 기록만. 예전 기록은 그대로)
export function recomputeDay(d, snaps) {
  return (snaps || []).map((x) => (x && x.raw ? computeSnapshot(d, x.raw.sales, (x.raw.ads || []).map((a) => ({ ...a, campaign: d.campaignAliases?.[a.campaign] || a.campaign })), new Date(x.at)) : x));
}

// 오늘 누적 광고비는 줄어들 수 없다. 광고센터 표를 덜 읽은 시각(캠페인이 빠지거나 일부 줄만 읽힘)이 있으면
// 캠페인마다 그날 이전 기록 중 가장 큰 값으로 채운다(carried). 빠진 캠페인은 이전 값을 그대로 가져온다.
export function carryForward(snap, prevs) {
  const before = (prevs || []).filter((x) => x && x.date === snap.date && x.at < snap.at);
  if (!before.length) return snap;
  const best = {};
  for (const p of before) for (const [n, c] of Object.entries(p.camps || {})) if (!best[n] || (c.spend || 0) > (best[n].spend || 0)) best[n] = c;
  const camps = { ...snap.camps }; let fixed = 0;
  for (const [n, pc] of Object.entries(best)) {
    const c = camps[n];
    if (!c) { camps[n] = { ...pc, carried: true }; fixed++; continue; }
    if ((c.spend || 0) < (pc.spend || 0)) {
      const spend = pc.spend; camps[n] = { ...c, spend, carried: true, roas: spend ? c.revenue / spend : 0, ad_roas: spend ? (c.ad_revenue || 0) / spend : 0, profit: (c.margin || 0) - spend * VAT }; fixed++;
    }
  }
  if (!fixed) return snap;
  const total = { ...snap.total };
  total.spend = Object.values(camps).reduce((a, c) => a + (c.spend || 0), 0);
  total.ad_revenue = Object.values(camps).reduce((a, c) => a + (c.ad_revenue || 0), 0);
  total.roas = total.spend ? total.revenue / total.spend : 0; total.ad_roas = total.spend ? total.ad_revenue / total.spend : 0;
  total.profit = (total.margin || 0) - total.spend * VAT;
  return { ...snap, camps, total, carried: fixed };
}

// 저장된 하루치 기록을 시간 순서로 고쳐서 돌려준다 (예전에 잘못 저장된 기록도 화면에서 바로잡힘)
export function fixDay(snaps) {
  const out = [];
  for (const s of (snaps || []).slice().sort((a, b) => a.at - b.at)) out.push(carryForward(s, out));
  return out;
}

// 직전 기록과의 차이 = 그 사이(대개 1시간) 동안 쓴 광고비·늘어난 매출
export function deltaOf(snap, prev) {
  if (!prev || prev.date !== snap.date) return null;
  const spend = snap.total.spend - prev.total.spend, revenue = snap.total.revenue - prev.total.revenue, profit = snap.total.profit - prev.total.profit;
  return { spend, revenue, profit, roas: spend > 0 ? revenue / spend : 0, minutes: Math.round((snap.at - prev.at) / 60000) };
}

export function addSnapshot(store, snap, keepDays = 14) {
  const out = { ...(store || {}) }; out[snap.date] = [...(out[snap.date] || []).filter((x) => x.hour !== snap.hour), snap].sort((a, b) => a.at - b.at);
  for (const k of Object.keys(out).sort().slice(0, -keepDays)) delete out[k];
  for (const k of Object.keys(out).sort().slice(0, -3)) out[k] = out[k].map(({ raw, ...x }) => x);   // 원본은 최근 3일만 (저장 공간)
  return out;
}

// 알림 한 줄: 전체 + 이 시간 + 효율이 가장 낮은 캠페인
export function summaryText(snap, prev) {
  const won = (v) => `${Math.round(v).toLocaleString('ko-KR')}원`; const pct = (v) => `${Math.round(v * 100)}%`;
  const t = snap.total; const dl = deltaOf(snap, prev);
  let s = `${snap.hour}시 실시간 — 광고비 ${won(t.spend)} · 매출 ${won(t.revenue)} · ROAS ${pct(t.roas)} · 예상 순이익 ${won(t.profit)}`;
  if (dl && dl.spend > 0) s += ` (지난 ${dl.minutes}분: 광고비 ${won(dl.spend)}, 매출 ${won(dl.revenue)}, ROAS ${pct(dl.roas)})`;
  const worst = Object.entries(snap.camps).filter(([, c]) => c.spend >= 5000).sort((a, b) => a[1].roas - b[1].roas)[0];
  if (worst && worst[1].roas < 2) s += ` · 효율 낮음: ${worst[0]} ROAS ${pct(worst[1].roas)}`;
  return s;
}

// 어제 '같은 시각(분까지)' 값: 판매는 주문의 결제 시각으로 정확히, 광고비는 어제 실시간 기록 사이(0시=0, 하루 끝=장부의 어제 광고비)를 시간 비례로
export function ydaySameTime(d, store, snap, orders, rowsFor) {
  const T = snap.at - 86400000; const y = (() => { const x = new Date(snap.date + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() - 1); return x.toISOString().slice(0, 10); })();
  const dayStart = new Date(y + 'T00:00:00').getTime();
  const pts = [{ at: dayStart, spend: 0, real: true }, ...(store[y] || []).filter((x) => x?.total).sort((a, b) => a.at - b.at).map((x) => ({ at: x.at, spend: x.total.spend || 0, real: true }))];
  const full = Object.values(d.ads?.[y] || {}).reduce((a, x) => a + (x.spend || 0), 0);
  if (full) pts.push({ at: dayStart + 86400000, spend: Math.max(full, pts[pts.length - 1].spend), real: true });
  let spend = null, gapMin = 0;
  for (let i = 0; i < pts.length - 1; i++) if (pts[i].at <= T && T <= pts[i + 1].at) { const f = (T - pts[i].at) / Math.max(1, pts[i + 1].at - pts[i].at); spend = pts[i].spend + f * (pts[i + 1].spend - pts[i].spend); gapMin = Math.round(Math.min(T - pts[i].at, pts[i + 1].at - T) / 60000); break; }
  if (spend == null) return null;
  const tot = computeSnapshot(d, rowsFor(orders.filter((o) => Number(o.paidAt) <= T), y), [], new Date(T)).total;
  return { at: T, spend, revenue: tot.revenue, qty: tot.qty, margin: tot.margin, profit: tot.margin - spend * VAT, roas: spend ? tot.revenue / spend : 0, spendGapMin: gapMin };
}
