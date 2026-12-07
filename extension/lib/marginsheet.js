// 옵션별 마진을 엑셀로 주고받기: 양식(지금 마진이 채워진 표) 내려받기 → '새 마진'·'적용일' 채워 올리기
import { marginLookup, cleanIdPublic as cleanId, nameTokens, optionPartOf, sameNameTokens, optionNameFor, marginHistory, optionFacts, rankNames, sureOf, MATCH_MAYBE } from './store.js';
export const MARGIN_HEAD = ['캠페인', '옵션ID', '상품명', '옵션명', '지금 마진', '새 마진', '적용일', '메모'];
export const MARGIN_GUIDE = [
  ['마진 엑셀 쓰는 법'],
  ['1. "마진 입력" 시트에서 바꿀 옵션의 "새 마진" 칸에 원 단위 숫자를 넣습니다 (예: 1200). 비워 둔 줄은 그대로 둡니다.'],
  ['2. "적용일" 에 그 마진을 쓰기 시작한 날을 넣습니다 (예: 2026-12-01). 그 날부터 장부에 그 마진이 쓰입니다. 그 전 날짜는 예전 마진 그대로.'],
  ['   적용일을 비우면: 마진이 없던 옵션은 "처음부터", 이미 마진이 있던 옵션은 지금 운영 중인 캠페인의 시작일부터. 꼭 처음부터 바꾸려면 적용일에 "처음부터" 라고 쓰세요.'],
  ['3. 같은 옵션을 여러 줄로 넣으면 날짜마다 마진이 바뀌는 이력이 됩니다 (예: 11-01 부터 900, 12-01 부터 1200). 줄을 복사해서 붙이면 됩니다.'],
  ['4. 옵션ID 는 고치지 마세요. 캠페인·상품명·옵션명·지금 마진 칸은 보기용이라 고쳐도 반영되지 않습니다.'],
  ['5. 다 채우면 광고계산기 → 캠페인 · 옵션 → "마진 엑셀 올리기" 로 올리고, 미리보기를 확인한 뒤 저장합니다.'],
];
// 양식 줄: options = [{ option_id, campaign, product_name }], facts = 판매 기록(옵션명 등)
export function marginTemplateRows(d, options, today, facts = {}) {
  const lookup = marginLookup(d);
  const rows = options.map((o) => {
    const f = facts[o.option_id] || {}; const cur = lookup(o.option_id, today);
    return [o.campaign || '', String(o.option_id), f.product || o.product || '', f.option_name || o.product_name || '', cur || '', '', '', ''];
  });
  return [MARGIN_HEAD, ...rows];
}
// 날짜 칸: 엑셀 날짜 숫자 · 2026-12-01 · 2026.12.1 · 2026/12/1 · 12/1(올해) · 20261201
export function parseDateCell(v, year = new Date().getFullYear()) {
  if (v == null || v === '') return '';
  if (/처음/.test(String(v))) return '';   // '처음부터'
  if (typeof v === 'number' || /^\d{5}(\.\d+)?$/.test(String(v).trim())) {
    const n = Number(v); if (n > 20000 && n < 80000) { const t = new Date(Date.UTC(1899, 11, 30) + Math.round(n) * 86400000); return t.toISOString().slice(0, 10); }
  }
  const s = String(v).trim().replace(/\s+/g, '');
  let m = s.match(/^(\d{4})[-./년](\d{1,2})[-./월](\d{1,2})일?/); if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[-./월](\d{1,2})일?$/); if (m) return `${year}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return null;   // 알아볼 수 없음
}
export const parseWon = (v) => { if (v == null || v === '') return null; if (typeof v === 'number') return v; const s = String(v).replace(/[,\s원₩]/g, ''); return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN; };
// 올린 표(records: [{ 머리글: 값 }]) → 저장할 마진 목록 + 문제
export function parseMarginRecords(records, d, { year, knownIds } = {}) {
  const keys = Object.keys(records[0] || {}); const norm = (k) => String(k).replace(/\s+/g, '');
  const kId = keys.find((k) => /옵션id|옵션아이디|^옵션번호$|optionid/i.test(norm(k)));
  const kMargin = keys.find((k) => /^새마진/.test(norm(k))) || keys.find((k) => norm(k) === '마진') || keys.find((k) => /마진/.test(norm(k)) && !/지금|현재|예전/.test(norm(k)));
  const kFrom = keys.find((k) => /적용일|시작일|적용날짜|날짜/.test(norm(k)));
  const kNote = keys.find((k) => /메모|비고/.test(norm(k))); const kCamp = keys.find((k) => /캠페인/.test(norm(k))); const kName = keys.find((k) => /옵션명/.test(norm(k))) || keys.find((k) => /상품명/.test(norm(k)));
  if (!kId || !kMargin) return { error: `'옵션ID' 칸과 '새 마진'(또는 '마진') 칸이 있어야 합니다 (찾은 칸: ${keys.join(', ')})`, items: [], unknown: [], bad: [] };
  const known = knownIds || new Set([...(d.options || []).map((o) => String(o.option_id)), ...Object.values(d.sales || {}).flatMap((day) => Object.keys(day))]);
  const items = [], unknown = [], bad = []; const seen = new Map();
  records.forEach((r, i) => {
    const id = cleanId(r[kId]); const mv = parseWon(r[kMargin]); if (!id || mv == null) return;
    const row = i + 2;
    if (Number.isNaN(mv)) { bad.push(`${row}줄 ${id}: 마진 '${r[kMargin]}' 을 숫자로 못 읽음`); return; }
    const from = kFrom ? parseDateCell(r[kFrom], year) : ''; if (from === null) { bad.push(`${row}줄 ${id}: 적용일 '${r[kFrom]}' 을 날짜로 못 읽음 (예: 2026-12-01)`); return; }
    if (!known.has(id)) { unknown.push({ option_id: id, margin: mv, from, note: kNote ? String(r[kNote] || '') : '', campaign: kCamp ? String(r[kCamp] || '').trim() : '', name: kName ? String(r[kName] || '').trim() : '' }); return; }
    const key = `${id}|${from}`; if (seen.has(key)) items.splice(seen.get(key), 1, null);   // 같은 옵션·같은 날짜가 두 줄이면 아래 줄
    seen.set(key, items.length);
    const prev = (d.margins || []).find((m) => m.option_id === id && m.effective_from === from);
    items.push({ option_id: id, margin: mv, from, fromSet: kFrom ? String(r[kFrom] ?? '').trim() !== '' : false, note: kNote ? String(r[kNote] || '') : '', status: !prev ? 'new' : prev.margin === mv ? 'same' : 'change', prev: prev ? prev.margin : null, campaign: kCamp ? String(r[kCamp] || '').trim() : '' });
  });
  const uq = new Map(); for (const u of unknown) uq.set(`${u.option_id}|${u.from}`, u);
  return { items: items.filter(Boolean), unknown: [...new Set(unknown.map((u) => u.option_id))], unknownItems: [...uq.values()], bad, cols: { id: kId, margin: kMargin, from: kFrom || null } };
}

// ---- 소싱계산기 시트(C열 이름 · 해외사입 '마진' 칸)로 바로: 옵션명 낱말이 똑같은 옵션에 마진 ----
// rows: 시트의 [[칸…]…]. 머리글에 '마진' 이 여러 번이면 마지막(해외사입) 칸, 이름은 '키워드'·'옵션'·'상품명' 칸
export function parseSourcingMargins(rows) {
  const norm = (v) => String(v ?? '').replace(/\s+/g, '');
  let hr = -1, mc = -1, nc = -1;
  for (let i = 0; i < Math.min(rows.length, 8); i++) { const r = rows[i] || []; r.forEach((v, j) => { if (norm(v) === '마진') { hr = i; mc = Math.max(mc, j); } }); }
  for (let i = 0; i <= Math.max(hr, 0) && i < 8; i++) (rows[i] || []).forEach((v, j) => { if (nc < 0 && /키워드|옵션명|상품명/.test(norm(v))) nc = j; });
  if (hr < 0 || mc < 0 || nc < 0) return null;
  const out = [];
  for (const r of rows.slice(hr + 1)) {
    const name = String(r?.[nc] ?? '').replace(/ /g, ' ').replace(/\s+/g, ' ').trim(); const m = Number(r?.[mc]);
    if (!name || !Number.isFinite(m) || !m) continue;
    out.push({ name, margin: Math.round(m), tokens: nameTokens(name) });
  }
  return out;
}
// 목록의 옵션과 짝짓기 → items(parseMarginRecords 와 같은 모양) + 아직 목록에 없는 이름(unmatched)
// rows: 옵션마다 { option_id, ranked:[{name, margin, score}], pick(확실하면 그 이름), sure, has(이미 마진), cur }
// 확실한 짝이 하나라도 있는 캠페인의 다른 옵션은 짝이 없어도 '직접 고르기' 줄로 보여 준다
export function matchSourcingMargins(d, list, today) {
  const facts = optionFacts(d); const lookup = marginLookup(d); const rows = [];
  for (const o of d.options || []) {
    const ranked = rankNames(optionNameFor(d, facts, o), list); const sure = sureOf(ranked);
    rows.push({ option_id: o.option_id, campaign: o.campaign || '', ranked: ranked.slice(0, 8).map((r) => ({ name: r.x.name, margin: r.x.margin, score: r.score })), pick: sure ? sure.x.name : '', sure: !!sure, has: marginHistory(d, o.option_id).length > 0, cur: lookup(o.option_id, today) });
  }
  const camps = new Set(rows.filter((r) => r.sure || (r.ranked[0]?.score || 0) >= MATCH_MAYBE).map((r) => r.campaign).filter(Boolean));
  const shown = rows.filter((r) => r.sure || (r.ranked[0]?.score || 0) >= MATCH_MAYBE || (camps.has(r.campaign) && !r.has));
  for (const x of list) delete x.parts;
  return { rows: shown, list };
}
// 고른 짝 → 저장할 마진 (마진이 없던 옵션은 처음부터, 있던 옵션은 오늘부터)
export function sourcingItems(rows, picks, list, today) {
  const by = Object.fromEntries(list.map((x) => [x.name, x])); const items = [];
  for (const r of rows) {
    const name = picks[r.option_id]; const s = name && by[name]; if (!s) continue;
    const from = r.has ? today : ''; const status = !r.has ? 'new' : r.cur === s.margin ? 'same' : 'change';
    items.push({ option_id: r.option_id, margin: s.margin, from, note: `소싱계산기: ${s.name}`, status, prev: r.has ? r.cur : null });
  }
  const used = new Set(Object.values(picks).filter(Boolean));
  return { items, unmatched: list.filter((x) => !used.has(x.name)) };
}
// 기억해 둘 이름 규칙 합치기 (같은 낱말 묶음이면 새 값으로)
export function mergeMarginRules(rules, add, today) {
  const out = [...(rules || [])];
  for (const x of add) { if ((x.tokens || []).length < 2) continue; const i = out.findIndex((r) => sameNameTokens(r.tokens, x.tokens)); const r = { name: x.name, tokens: x.tokens, margin: x.margin, from: '', at: today }; if (i >= 0) out[i] = r; else out.push(r); }
  return out.slice(-500);
}

// 엑셀의 캠페인 칸('72' 처럼 번호만 써도) → 실제 캠페인 이름 (하나로 정해질 때만)
export function resolveCampaign(text, names) {
  const t = String(text || '').trim(); if (!t) return '';
  if (names.includes(t)) return t;
  const hits = names.filter((n) => n.startsWith(t + '.') || n.startsWith(t + ' ') || n.startsWith(t + '_') || n.startsWith(t + '번'));
  return hits.length === 1 ? hits[0] : '';
}

// 엑셀의 캠페인이 지금 운영 중인데 옵션이 운영하지 않는(예전) 캠페인에 붙어 있으면 → 새 캠페인으로 옮김 (시작일 전 판매는 예전 캠페인 그대로)
// 마진이 이미 있던 옵션은 적용일을 비웠어도 새 캠페인 시작일부터 (지난 장부를 바꾸지 않게)
export function planCampaignMoves(d, items, { names, status, startOf, today }) {
  const byId = Object.fromEntries((d.options || []).map((o) => [o.option_id, o]));
  for (const it of items) {
    it.camp = resolveCampaign(it.campaign, names); const o = byId[it.option_id];
    if (it.camp && o && o.campaign !== it.camp && status[it.camp] === 'running' && status[o.campaign] !== 'running') it.move = { from: o.campaign || '', start: startOf(it.camp) || today };
    const runStart = it.camp && status[it.camp] === 'running' ? (it.move ? it.move.start : startOf(it.camp)) : '';
    if (runStart && !it.fromSet && marginHistory(d, it.option_id).length) {   // 마진이 있던 옵션: 적용일을 비웠으면 지금 캠페인 시작일부터 (지난 장부는 그대로)
      it.from = runStart; const prev = (d.margins || []).find((m) => m.option_id === it.option_id && m.effective_from === it.from);
      it.status = !prev ? 'new' : prev.margin === it.margin ? 'same' : 'change'; it.prev = prev ? prev.margin : null;
    }
  }
  return items;
}

// 목표효율 한꺼번에 적기: 줄마다 '캠페인 목표%' (예: "72 449%", "72. 리본 원단 449", 광고센터 표를 복사해 붙여도 됨)
// 캠페인은 이름 그대로 / 앞 번호(72) / 줄 안에 들어 있는 가장 긴 캠페인 이름으로 찾는다. 목표는 '%' 붙은 숫자, 없으면 줄의 마지막 50~5000 숫자
// 번호만으로 캠페인 찾기: 같은 번호가 여럿(이름 바꾼 예전 캠페인 등)이면 운영 중인 것 → 이름 끝 날짜(YYMMDD)가 가장 최근인 것
export function campaignByNumber(num, names, status = {}) {
  let hits = names.filter((n) => new RegExp(`^${num}(?:[.\\s_]|번)`).test(n)); if (hits.length <= 1) return hits[0] || '';
  const run = hits.filter((n) => status[n] === 'running'); if (run.length === 1) return run[0]; if (run.length) hits = run;
  const dateOf = (n) => (String(n).match(/(\d{6})\s*$/) || [])[1] || '';
  const sorted = [...hits].sort((x, y) => dateOf(y).localeCompare(dateOf(x))); return dateOf(sorted[0]) && dateOf(sorted[0]) !== dateOf(sorted[1]) ? sorted[0] : '';
}
export function parseTargetLines(text, names, status = {}) {
  const items = [], bad = []; const byLen = [...names].sort((a, b) => b.length - a.length);
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/\t/g, ' ').replace(/(\d),(?=\d{3}\b)/g, '$1').trim(); if (!line) continue;
    let camp = byLen.find((n) => line.includes(n)) || ''; let rest = camp ? line.replace(camp, ' ') : line;
    if (!camp) { const lead = line.match(/^(\d{1,3})(?=[.\s_번])/); if (lead) { camp = campaignByNumber(lead[1], names, status); if (camp) rest = line.slice(lead[0].length); } }
    if (!camp) { const head = line.replace(/(\d{2,4}(?:\.\d+)?)\s*%.*$/, '').trim(); camp = resolveCampaign(head, names); if (camp) rest = line.slice(head.length); }
    const pcts = [...rest.matchAll(/(\d{2,4}(?:\.\d+)?)\s*%/g)].map((m) => Number(m[1]));
    const nums = [...rest.matchAll(/(?<![\d.])(\d{2,4}(?:\.\d+)?)(?![\d.])/g)].map((m) => Number(m[1])).filter((v) => v >= 50 && v <= 5000);
    const value = pcts.length ? pcts[pcts.length - 1] : nums.length ? nums[nums.length - 1] : null;
    if (camp && value > 0) items.push({ campaign: camp, value: value / 100, line }); else bad.push(line);
  }
  const seen = new Map(); for (const x of items) seen.set(x.campaign, x);   // 같은 캠페인이 여러 줄이면 마지막 줄
  return { items: [...seen.values()], bad };
}
