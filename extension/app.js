import * as S from './lib/store.js';
import { computeLedger, METRICS, UNMAPPED, ORGANIC } from './lib/ledger.js';
import { normalizeAds, normalizeSales, parseNumber, localIso } from './lib/parse.js';
import { importSalesFile, importAdsFile, dateFromReportName, pasteToRecords } from './lib/importer.js';
import { parseLegacyWorkbook, previewAgainst, applyLegacy, undoImport, removeImportData, listImports } from './lib/legacy.js';
import { barChart, stackedChart, lineChart, sparkline, comboChart, hourCompareChart } from './lib/charts.js';
import { campaignEffects, beforeAfter } from './lib/traffic.js';
import { dataCheck, lastDataDate as lastDataOf, endRef as endRefOf } from './lib/check.js';
import * as AR from './lib/adreport.js';
import { importAdReportFile, importInventoryFile } from './lib/importer.js';
import * as INV from './lib/inventory.js';
import { fileToRecords, fileSheetsRecords, parseXlsx } from './lib/xlsx.js';
import * as COMP from './lib/competitor.js';
import * as SRC from './lib/sourcing.js';
import * as IPR from './lib/ipreport.js';
import * as MX from './lib/marginsheet.js';
import { makeXlsx } from './lib/xlsxwrite.js';
import { fixDay as fixRtDay, recomputeDay as recomputeRtDay, computeSnapshot as computeRtSnapshot } from './lib/realtime.js';
import { updateStatus, reloadIfFilesChanged, checkRemote, ZIP_URL, DEFAULT_FOLDER, probeFolder, applyUpdate, diskVersion } from './lib/update.js';
import { fillWorkbook, inspectWorkbook } from './lib/excelfill.js';
import { loadTemplate, saveTemplate } from './lib/excelstore.js';
import { readBackup } from './lib/gz.js';
import { computeYearTax, monthlyBreakdown, bracketsFor, DEFAULT_TAX_SETTINGS, basicDeduction } from './lib/tax.js';

/* ===== 공통 ===== */
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const fmtInt = (v) => Math.round(v || 0).toLocaleString('ko-KR');
const fmtWon = (v) => (v < 0 ? '-' : '') + fmtInt(Math.abs(v || 0));
const fmt = { won: fmtWon, int: fmtInt, ratio: (v) => Math.round((v || 0) * 100) + '%', pct0: (v) => Math.round((v || 0) * 100) + '%', pct1: (v) => ((v || 0) * 100).toFixed(1) + '%', pct2: (v) => ((v || 0) * 100).toFixed(2) + '%' };
const msg = (id, text, cls = '') => { const e = $(id); if (e) { e.textContent = text; e.className = 'msg ' + cls; } };
// 화면 아래에 잠깐 뜨는 알림 (표 안쪽을 보고 있어도 저장된 것을 알 수 있게)
function toast(text, cls = 'ok') { let t = $('#toast'); if (!t) { t = document.createElement('div'); t.id = 'toast'; document.body.appendChild(t); } t.textContent = text; t.className = 'show ' + cls; clearTimeout(toast._t); toast._t = setTimeout(() => { t.className = ''; }, 2500); }
let today = new Date(); let yday = new Date(today); yday.setDate(today.getDate() - 1);
// 앱 화면을 켜 둔 채 날짜가 바뀌어도 '오늘·어제' 가 맞게 (1분마다·화면으로 돌아올 때 다시 계산)
const refreshToday = () => { today = new Date(); yday = new Date(today); yday.setDate(today.getDate() - 1); };
setInterval(refreshToday, 60000); document.addEventListener('visibilitychange', refreshToday);
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return localIso(d); };
const download = (name, text, type = 'text/csv') => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['﻿' + text], { type })); a.download = name; a.click(); };
const csvEsc = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
let DATA = null;
// 안전 모드(app.html?safe=1): 광고 보고서 줄을 읽지 않고 연다 — 데이터가 커서 화면을 열면 멈출 때 설정·업데이트·백업에 들어가기 위해 (저장은 안 됨)
const SAFE_MODE = new URLSearchParams(location.search).has('safe');
async function reload() { DATA = SAFE_MODE ? await S.loadLight() : await S.load(); return DATA; }

/* ===== 기간 ===== */
const range = { start: null, end: null, preset: '30' };
const lastDataDate = () => (DATA ? lastDataOf(DATA) : null);
// 기준 끝 날짜: 보통 어제. 저장된 데이터가 그보다 뒤 날짜면(리포트 파일 날짜가 오늘로 잡히는 경우) 그 날까지 본다.
const endRef = () => (DATA ? endRefOf(DATA, localIso(yday)) : localIso(yday));
function presetRange(p) {
  const y = endRef();
  if (p === 'yday') return [y, y];   // '어제' = 가장 최근 데이터가 있는 날 (보통 어제)
  if (/^\d+$/.test(p)) return [addDays(y, -(Number(p) - 1)), y];   // 최근 N일 (어제까지)
  if (p === 'month') return [y.slice(0, 8) + '01', y];
  if (p === 'prev') { const d = new Date(today.getFullYear(), today.getMonth() - 1, 1); const e = new Date(today.getFullYear(), today.getMonth(), 0); return [localIso(d), localIso(e)]; }
  if (p === 'all') { const ds = S.dates(DATA); return ds.length ? [ds[0], ds[ds.length - 1]] : [y, y]; }
  return [$('#r-start').value || y, $('#r-end').value || y];
}
function setRange(p) {
  range.preset = p; [range.start, range.end] = presetRange(p);
  $('#r-start').value = range.start; $('#r-end').value = range.end;
  $$('#range button').forEach((b) => b.classList.toggle('active', b.dataset.r === p));
  try { localStorage.setItem('cc-range', p); } catch { /* 무시 */ }
  renderCurrent();
}
$$('#range button').forEach((b) => b.onclick = () => setRange(b.dataset.r));
const prevRange = () => { const len = Math.round((new Date(range.end) - new Date(range.start)) / 86400000) + 1; return [addDays(range.start, -len), addDays(range.start, -1)]; };

/* ===== 페이지 전환 ===== */
const TITLES = { ip: '지재권 신고', sourcing: '소싱 계산기', comp: '경쟁사', inventory: '재고', tax: '세후 순마진', dash: '대시보드', ledger: '광고 장부', campaign: '캠페인 분석', traffic: '트래픽 효과', options: '캠페인 · 옵션', ads: '광고 입력', expense: '광고 외 지출', data: '데이터 · 설정' };
let page = 'dash';
function showPage(p) {
  page = TITLES[p] ? p : 'dash';
  $$('.nav button').forEach((b) => b.classList.toggle('active', b.dataset.page === page));
  $$('main section').forEach((s) => s.style.display = s.id === 'page-' + page ? '' : 'none');
  $('#page-title').textContent = TITLES[page];
  $('#range').style.display = (page === 'dash' || page === 'ledger' || page === 'traffic' || page === 'campaign') ? '' : 'none';
  $('#notice').style.display = page === 'dash' ? '' : 'none';
  renderCurrent();
}
// 탭을 누르면 그 화면의 검색·필터·선택을 처음 상태로 되돌린다 (처음 켰을 때의 값을 기억해 두었다가 복원)
const PAGE_INIT = {};
function snapshotPages() { for (const sec of $$('main section')) { const m = {}; for (const el of sec.querySelectorAll('input[id], select[id], textarea[id], details[id]')) m[el.id] = el.tagName === 'DETAILS' ? el.open : (el.type === 'checkbox' || el.type === 'radio') ? el.checked : el.value; PAGE_INIT[sec.id] = m; } }
function resetPage(p) {
  const m = PAGE_INIT['page-' + p]; if (m) for (const [id, v] of Object.entries(m)) { const el = document.getElementById(id); if (!el) continue; if (el.tagName === 'DETAILS') el.open = v; else if (el.type === 'checkbox' || el.type === 'radio') el.checked = v; else el.value = v; }
  if (p === 'campaign') { cp.tab = 'stats'; cp.area = '합계'; cp.search = ''; cp.kwSearch = ''; cp.checked.clear(); }
  if (p === 'options') { for (const id of ['opt-bulk', 'new-option', 'opt-help']) { const el = $('#' + id); if (el) el.style.display = 'none'; } }
  if (p === 'ledger') { const vp = $('#vis-panel'); if (vp) vp.style.display = 'none'; }
  window.scrollTo({ top: 0 });
}
$$('.nav button').forEach((b) => b.onclick = () => { resetPage(b.dataset.page); if (location.hash.slice(1) === b.dataset.page) showPage(b.dataset.page); else location.hash = b.dataset.page; });
window.addEventListener('hashchange', () => showPage(location.hash.slice(1).split('?')[0]));
function renderCurrent() {
  if (page === 'ip') renderIp(); else if (page === 'sourcing') renderSourcing(); else if (page === 'comp') renderComp(); else if (page === 'inventory') renderInventory(); else if (page === 'tax') renderTax(); else if (page === 'dash') renderDash(); else if (page === 'campaign') renderCampaign(); else if (page === 'expense') renderExpense(); else if (page === 'traffic') renderTrafficEffect(); else if (page === 'ledger') renderLedger(); else if (page === 'options') renderOptions(); else if (page === 'ads') loadAds(); else if (page === 'data') { loadSettings(); renderImports(); }
}
async function refreshAll() { await reload(); renderFoot(); renderCurrent(); try { renderAdrowsBanner(); } catch { /* 무시 */ } }
// 광고 캠페인에 연결돼 있는데 마진이 없는 옵션 → 모든 화면 맨 위에 알림 (마진 0원으로 계산되어 순이익이 실제보다 낮아진다)
function renderMarginAlert() {
  const d = DATA; const st = S.campaignStatus(d); const lookup = S.marginLookup(d); const todayIso = localIso(today);
  const since = addDays(localIso(yday), -29); const sold = {};
  for (const [date, day] of Object.entries(d.sales)) if (date >= since) for (const r of Object.values(day)) if (r.quantity > 0) sold[r.option_id] = (sold[r.option_id] || 0) + r.quantity;
  const ca = S.catchAllCampaigns(d);   // AI·모음 캠페인 옵션은 전용 캠페인을 만들 때 마진을 넣으므로 알리지 않는다
  const missing = d.options.filter((o) => o.campaign && !ca.has(o.campaign) && (S.isRunning(st, o.campaign) || sold[o.option_id]) && !lookup(o.option_id, todayIso));   // 광고를 꺼 둔 캠페인도 최근에 팔린 옵션은 알림
  const byCamp = {}; for (const o of missing) byCamp[o.campaign] = (byCamp[o.campaign] || 0) + 1;
  const soldN = missing.filter((o) => sold[o.option_id]).length;
  const box = $('#margin-banner'); if (!box) return;
  if (!missing.length) { box.innerHTML = ''; return; }
  const camps = S.sortCampaigns(Object.keys(byCamp)).slice(0, 6).map((c) => `${esc(c)} ${byCamp[c]}개`).join(' · ') + (Object.keys(byCamp).length > 6 ? ' 외' : '');
  box.innerHTML = `<div class="notice" style="background:#fff3c4;border-color:#f0d98a;color:#6b4a00">⚠️ <b>마진이 없는 광고 옵션 ${missing.length}개</b>${soldN ? ` (최근 30일에 팔린 것 ${soldN}개)` : ''} — 마진 0원으로 계산돼 순이익이 실제보다 낮게 나옵니다. ${camps} <button class="btn primary sm" id="margin-go">마진 입력하러 가기</button></div>`;
  $('#margin-go').onclick = () => { location.hash = '#options'; showPage('options'); $('#opt-camp').value = ''; $('#opt-search').value = ''; $('#opt-filter').value = 'nomargin'; renderOptions(); $('#options-table').scrollIntoView(); };
}
// 매일 자동 수집 상태 → 모든 화면 맨 위에 (꺼져 있거나, 예약 시각이 지났는데 오늘 것을 아직 못 받았을 때만)
let nudged = false;
const hhmmOf = (t) => new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
function autoDiagnosis(a) {
  const [hh, mm] = String(a.time || '13:00').split(':').map(Number); const now = new Date();
  const at = new Date(now); at.setHours(hh, mm, 0, 0); const past = now >= at;
  const ticks = (a.ticks || []).map(([t, k]) => ({ t, k }));
  const around = ticks.filter((x) => x.t >= at.getTime() - 5 * 60000 && x.t <= Math.min(now.getTime(), at.getTime() + 65 * 60000));
  const before = ticks.filter((x) => x.t < at.getTime()).pop(), after = ticks.find((x) => x.t >= at.getTime());
  let why = '';
  if (past && !around.length) why = `${a.time} 전후로 확장이 한 번도 깨어 있지 않았습니다 → 그 시각에 <b>크롬이 닫혀 있었거나 PC 가 절전(잠자기)</b> 상태였던 것 같습니다${before ? ` (그 전 마지막: ${hhmmOf(before.t)}` : ''}${after ? `${before ? ', ' : ' ('}그 뒤 처음: ${hhmmOf(after.t)})` : before ? ')' : ''}. 크롬 창을 모두 닫으면 확장도 멈춥니다.`;
  else if (past && a.lastAuto && !a.lastAuto.ok && a.lastAuto.date >= a.yesterday) why = `실행은 했지만 실패했습니다: ${esc(a.lastAuto.detail || '')}${a.autoRetry && a.autoRetry.count >= 3 ? ' (오늘 3번 다 실패해서 더 시도하지 않습니다)' : ''}`;
  else if (past) why = '예약 시각은 지났고 확장도 깨어 있었는데 아직 실행 기록이 없습니다 (곧 매시간 점검이 실행합니다)';
  return { past, why };
}
async function renderAutoBanner() {
  if ((await chrome.storage.sync.get({ apiOnly: true })).apiOnly !== false) { const box = $('#auto-banner'); if (box) box.innerHTML = '<div class="notice" style="background:#eef6ff;border-color:#c7dbf7;color:#1c4f8f">🛡 <b>API 전용 모드</b> — 쿠팡 화면을 자동으로 열어 읽는 수집(판매·광고·실시간·재고 화면·경쟁사·지재권 자동 제출)은 멈춰 두었습니다. 재고·주문은 쿠팡 Open API 로 받고, 광고는 광고센터에서 직접 받은 보고서를 \"파일 올리기\"로 넣습니다 (받은 파일을 자동으로 읽지 않음).</div>'; if ((await chrome.storage.sync.get({ apiOnlyReport: false })).apiOnlyReport === true && box) box.firstChild.insertAdjacentHTML('beforeend', ' <b>예외: 매일 예약 시각(13시)에 어제 광고 보고서는 자동으로 받습니다.</b>'); return; }
  const box = $('#auto-banner'); if (!box) return;
  let a = null; try { a = await chrome.runtime.sendMessage({ type: 'autoStatus' }); } catch { a = null; }
  if (!a) { box.innerHTML = '<div class="notice" style="background:#fde2e2;border-color:#f3b4b4;color:#7a1f1f">⛔ 확장의 백그라운드가 응답하지 않습니다. <code>chrome://extensions</code> 에서 쿠팡 광고계산기 카드에 <b>오류</b> 버튼이 있으면 눌러 내용을 보내 주시고, 카드의 ↻ 를 눌러 다시 켜 주세요. 이 상태에서는 자동 수집이 돌지 않습니다.</div>'; return; }
  if (a.hostAccess === false) {
    box.innerHTML = `<div class="notice" style="background:#fde2e2;border-color:#f3b4b4;color:#7a1f1f">⛔ <b>크롬이 이 확장의 쿠팡 사이트 접근을 막고 있습니다.</b> 그래서 판매자센터·광고센터 화면을 읽지 못해 자동 수집이 실패합니다 (확장 프로그램 '사이트 액세스' 가 '클릭 시' 등으로 바뀐 경우). <button class="btn primary sm" id="host-grant">쿠팡 사이트 접근 허용</button> <span class="sub">안 되면 chrome://extensions → 쿠팡 광고계산기 → 세부정보 → 사이트 액세스 → '모든 사이트에서'</span></div>`;
    $('#host-grant').onclick = async () => { let ok = false; try { ok = await chrome.permissions.request({ origins: ['https://*.coupang.com/*'] }); } catch (e) { toast('허용 창을 열지 못했습니다: ' + e.message, 'err'); } if (ok) { toast('허용했습니다. 자동 수집을 다시 시작합니다'); chrome.runtime.sendMessage({ type: 'nudgeAuto' }).catch(() => {}); } setTimeout(renderAutoBanner, 800); };
    return;
  }
  if (!a.enabled) {
    box.innerHTML = `<div class="notice" style="background:#fde2e2;border-color:#f3b4b4;color:#7a1f1f">⛔ <b>매일 자동 수집이 꺼져 있습니다.</b> 그래서 ${esc(a.time)} 에 아무것도 하지 않았습니다. ${a.installedAt ? `(${hhmmOf(a.installedAt)} 에 확장을 새로 설치해서 설정이 처음 상태로 돌아갔습니다) ` : ''}<button class="btn primary sm" id="auto-on">자동 수집 켜기</button></div>`;
    $('#auto-on').onclick = async () => { await chrome.storage.sync.set({ autoEnabled: true }); toast?.('자동 수집을 켰습니다. 매일 ' + a.time + ' 에 수집합니다'); setTimeout(renderAutoBanner, 800); if (typeof loadSettings === 'function') loadSettings(); };
    return;
  }
  const dg = autoDiagnosis(a);
  if (a.running) { box.innerHTML = `<div class="notice">⏳ 지금 자동 수집 중입니다 (${esc(a.yesterday)} 데이터).</div>`; return; }
  if (!dg.past || a.doneToday) {
    // 문제가 없을 때도 한 줄로 상태를 보여 준다 (배너가 안 보이면 '켜져 있는지' 알 수 없어서)
    const last = a.lastAuto && a.lastAuto.at ? ` · 마지막 실행 ${hhmmOf(a.lastAuto.at)} ${a.lastAuto.ok ? '성공' : '실패'}` : '';
    box.innerHTML = a.doneToday
      ? `<div class="sub" style="margin:0 0 8px">✅ 매일 자동 수집 <b style="color:#1baf7a">켜짐</b> · 오늘 수집 완료 (${esc(a.yesterday)} 데이터)${last}</div>`
      : `<div class="sub" style="margin:0 0 8px">⏰ 매일 자동 수집 <b style="color:#1baf7a">켜짐</b> · 오늘 ${esc(a.time)} 에 ${esc(a.yesterday)} 데이터를 받습니다 (그 시각에 크롬이 켜져 있어야 합니다)${last}</div>`;
    return;
  }
  box.innerHTML = `<div class="notice" style="background:#fff3c4;border-color:#f0d98a;color:#6b4a00">⚠️ <b>오늘 ${esc(a.time)} 자동 수집이 아직 안 됐습니다</b> (${esc(a.yesterday)} 데이터). ${dg.why} <button class="btn primary sm" id="auto-run-now">지금 수집</button></div>`;
  $('#auto-run-now').onclick = async () => { $('#auto-run-now').disabled = true; chrome.runtime.sendMessage({ type: 'runAuto' }).catch(() => {}); box.innerHTML = '<div class="notice">⏳ 자동 수집을 시작했습니다. 몇 분 걸립니다.</div>'; setTimeout(renderAutoBanner, 60000); };
  // 앱을 연 지금은 크롬이 켜져 있으니, 못 한 수집이 있으면 바로 시작한다 (실패해서 3번 다 쓴 날은 매시간 점검이 알아서 건너뜀)
  if (!nudged && !(a.lastAuto && a.lastAuto.date >= a.yesterday)) { nudged = true; chrome.runtime.sendMessage({ type: 'nudgeAuto' }).catch(() => {}); setTimeout(renderAutoBanner, 5000); }
}
let lastLocalRefresh = 0;
function renderFoot() {
  lastLocalRefresh = Date.now();
  const ds = S.dates(DATA);
  $('#foot').textContent = ds.length ? `데이터 ${ds[0]} ~ ${ds[ds.length - 1]} · ${ds.length}일 · 캠페인 ${S.campaigns(DATA).length}개` : '아직 데이터가 없습니다';
  renderMarginAlert();
  renderAutoBanner();
}

/* ===== 대시보드 ===== */
// ---- 실시간(오늘) ROAS 카드 ----
async function renderRealtime() {
  const box = $('#rt-card'); if (!box) return;
  const store = (await chrome.storage.local.get('ccrealtime')).ccrealtime || {}; const { realtimeEnabled = false, realtimeFrom = 9, realtimeTo = 23, rtExtraHours = '', autoTime = '13:00', apiOnly = true } = await chrome.storage.sync.get(['realtimeEnabled', 'realtimeFrom', 'realtimeTo', 'rtExtraHours', 'autoTime', 'apiOnly']);
  const plannedHours = realtimeEnabled ? null : apiOnly !== false ? [] : [...new Set([Number(String(autoTime).split(':')[0]), ...String(rtExtraHours).split(/[,\s]+/).map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 23)])];
  const days = Object.keys(store).sort(); const day = days[days.length - 1]; const snaps = day ? fixRtDay(recomputeRtDay(DATA, store[day])) : [];   // 지금 마진·옵션 연결로 다시 계산한 뒤,   // 덜 읽힌 시각은 이전 값으로 채워 누적이 줄지 않게
  const won = (v) => fmtWon(v) + '원'; const pct = (v) => Math.round((v || 0) * 100) + '%';
  const { rtActions: rta } = await chrome.storage.local.get('rtActions');
  const actBox = rta?.date === day && rta.items?.length ? `<div class="notice" style="margin:8px 0;background:#fff6e5;border-color:#f0c36d"><b>🔔 지금 할 일 (${rta.hour}시 기준)</b>${rta.items.map((a) => `<div style="margin-top:3px">${a.kind === 'up' ? '▲' : a.kind === 'budget' ? '💰' : '👀'} ${esc(a.text)}${a.why ? ` <span class="sub" style="font-size:11px">— ${esc(a.why)}</span>` : ''}</div>`).join('')}<div class="sub" style="margin-top:4px;font-size:11.5px">오늘 광고매출은 전환이 늦게 잡혀 실제보다 낮게 보입니다. 목표효율은 광고센터에서 직접 바꾸세요.</div></div>` : '';
  let h = `<div class="row"><h2 style="margin:0">⏱ 실시간 ROAS <span class="sub">${day ? `${day}${day === localIso(today) ? ' (오늘)' : ''}` : '아직 기록 없음'}</span></h2><span class="grow"></span><span class="sub">매 정시 자동: ${realtimeEnabled ? `<b>켜짐</b> (${realtimeFrom}시~${realtimeTo}시)` : '꺼짐 — 데이터 · 설정 → 매일 자동 수집에서 켜기'}</span>${day === localIso(today) && snaps.some((x) => !(x.total?.revenue > 0) && x.total?.spend > 0) ? '<button class="btn sm" id="rt-backfill" title="쿠팡 화면은 열지 않고 Open API 주문의 결제 시각으로 그 시각까지의 매출을 다시 계산합니다">매출 0원 기록 다시 채우기 (주문 API)</button> ' : ''}<button class="btn sm primary" id="rt-now">지금 받기</button></div>`;
  h += actBox;
  { const { ccrealtimeLast: L } = await chrome.storage.local.get('ccrealtimeLast');
    if (L && !L.ok && Date.now() - L.at < 3 * 3600000) h += `<div class="notice" style="background:#fff3c4;border-color:#f0d98a;color:#6b4a00;margin:6px 0">⚠️ ${L.hour}시 실시간을 받지 못했습니다 (${esc(L.why)}). 같은 시각 안에서 몇 분 뒤 자동으로 다시 시도합니다. 급하면 [지금 받기]를 누르세요.</div>`; }
  h += `<p class="sub" style="margin:4px 0 8px">광고센터 '오늘' 광고비와 판매분석 '오늘' 매출(캠페인에 들어 있는 등록상품의 전체 판매, 광고 아닌 판매 포함)을 비교한 대략의 효율입니다. 쿠팡 숫자가 늦게 잡히는 만큼 실제와 차이가 있고, 장부에는 넣지 않습니다(어제 값은 매일 자동 수집으로). 한 번에 1~2분, 작은 창이 떴다 닫힙니다.</p>`;
  let rtChart = null;   // 오늘 vs 어제 그래프 데이터 (innerHTML 뒤에 그림)
  if (snaps.length) {
    const last = snaps[snaps.length - 1]; const t = last.total;
    // 어제 같은 시각 비교: 어제 기록 중 그 시각(없으면 그 전 가장 가까운 시각)
    const prevDay = addDays(day, -1); const ySnaps = store[prevDay] ? fixRtDay(recomputeRtDay(DATA, store[prevDay])) : [];
    const yAt = (hh) => { let r = null; for (const y of ySnaps) if (y.hour <= hh) r = y; return r; };
    const yl = yAt(last.hour); const ys = last.yday || null; const yt = ys || yl?.total || null;
    const hm = (ms) => new Date(ms).toTimeString().slice(0, 5);
    const yLabel = ys ? `어제 같은 시각 ${hm(ys.at)}${ys.spendGapMin > 30 ? ' (광고비는 앞뒤 기록으로 추정)' : ''}` : yl ? `어제 ${yl.hour}시` : '';
    const vsWon = (a, b) => (b == null ? '' : `<div class="sub" style="font-size:11px">${yLabel} ${won(b)} <span class="${a - b >= 0 ? 'pos' : 'neg'}">(${a - b >= 0 ? '+' : ''}${fmtWon(a - b)})</span></div>`);
    const vsPct = (a, b) => (b == null ? '' : `<div class="sub" style="font-size:11px">${yLabel} ${pct(b)} <span class="${a - b >= 0 ? 'pos' : 'neg'}">(${a - b >= 0 ? '+' : ''}${Math.round((a - b) * 100)}%p)</span></div>`);
    // 실시간 ROAS 색: 400% 이상 초록, 300% 이하 빨강, 그 사이 검정
    const roasCls = (v, spend = 1) => { if (!spend) return ''; const r = Math.round((v || 0) * 100); return r >= 400 ? 'roas-hi' : r <= 300 ? 'roas-lo' : ''; };   // 화면에 보이는 반올림 % 기준
    h += `<div class="cp-kpis">${[['광고비(누적)', won(t.spend), yt && vsWon(t.spend, yt.spend)], ['매출(누적)', won(t.revenue), yt && vsWon(t.revenue, yt.revenue)], ['실시간 ROAS', `<span class="${roasCls(t.roas, t.spend)}">${pct(t.roas)}</span>`, yt && vsPct(t.roas, yt.roas)], ['광고센터 ROAS', last.adRevenueKnown === false ? '-' : pct(t.ad_roas), ''], ['예상 순이익', won(t.profit), yt && vsWon(t.profit, yt.profit)], ['기준 시각', new Date(last.at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' }), yt ? '' : '<div class="sub" style="font-size:11px">어제 기록 없음</div>']].map(([k, v, cmp]) => `<div class="kpi"><div class="k">${k}</div><div class="v num">${v}</div>${cmp || ''}</div>`).join('')}</div>`;
    if (t.noMarginQty) h += `<div class="sub">마진이 없는 판매 ${fmtInt(t.noMarginQty)}개는 순이익에서 0원으로 계산했습니다 (캠페인 · 옵션 탭에서 마진을 넣으면 바로 다시 계산됩니다).</div>`;
    if (t.estQty) h += `<div class="sub">마진을 넣지 않은 옵션의 판매 ${fmtInt(t.estQty)}개는 같은 상품 옵션의 마진으로 추정했습니다.</div>`;
    if (!last.raw) h += `<div class="notice sub" style="margin:4px 0">이 시각 기록은 업데이트(v0.56.13) 전에 받아서 마진을 새로 넣어도 다시 계산되지 않습니다. 다음 정시 기록부터 반영됩니다. 급하면 [지금 받기]를 누르세요.</div>`;
    { // 오늘 vs 어제 시간대별 그래프: 같은 시각끼리 위아래로 바로 비교
      const hrs = [...snaps, ...ySnaps].map((x) => x.hour); const h0 = Math.min(Number(realtimeFrom), ...hrs), h1 = Math.max(Number(realtimeTo), ...hrs);
      const hours = []; for (let hh = h0; hh <= h1; hh++) hours.push(hh);
      const at = (arr, key) => hours.map((hh) => { let r = null; for (const x of arr) if (x.hour === hh) r = x; return r ? r.total[key] : null; });
      rtChart = { hours, today: { roas: at(snaps, 'roas'), revenue: at(snaps, 'revenue'), spend: at(snaps, 'spend') }, yday: ySnaps.length ? { roas: at(ySnaps, 'roas'), revenue: at(ySnaps, 'revenue'), spend: at(ySnaps, 'spend') } : null };
      const sw = (c, dash) => `<svg width="22" height="10" style="vertical-align:0;margin-right:5px"><line x1="1" y1="5" x2="21" y2="5" stroke="${c}" stroke-width="2.5" stroke-linecap="round"${dash ? ' stroke-dasharray="5 3"' : ''}/></svg>`;
      h += `<div class="legend" style="margin:10px 0 0">${'<span>' + sw('#2a78d6') + '오늘 (' + day.slice(5).replace('-', '/') + ')</span>'}${ySnaps.length ? '<span>' + sw('#c8742a', true) + '어제 (' + prevDay.slice(5).replace('-', '/') + ')</span>' : '<span class="sub">어제 기록이 없어 오늘만 보입니다</span>'}<span class="sub">각 시각까지 누적 · 마우스를 올리면 같은 시각 값</span></div>`;
      h += `<div class="rt-charts"><div><h3>ROAS (누적)</h3><div class="chart" id="rt-ch-roas"></div></div><div><h3>매출 (누적)</h3><div class="chart" id="rt-ch-rev"></div></div><div><h3>광고비 (누적)</h3><div class="chart" id="rt-ch-spend"></div></div></div>`;
    }
    h += `<details open style="margin-top:8px"><summary>시간대별</summary><div class="tablewrap rt-hourly"><table><thead><tr><th class="l">시각</th><th>광고비(누적)</th><th>매출(누적)</th><th>ROAS(누적)</th><th>그 사이 광고비</th><th>그 사이 매출</th><th>그 사이 ROAS</th><th>예상 순이익</th><th>어제 이 시각 매출</th><th>어제 이 시각 ROAS</th></tr></thead><tbody>`;
    snaps.forEach((x, i) => { const p = i ? snaps[i - 1] : null; const ds = p ? x.total.spend - p.total.spend : x.total.spend, dr = p ? x.total.revenue - p.total.revenue : x.total.revenue; h += `<tr><td class="l">${x.hour}시</td><td class="num">${won(x.total.spend)}${x.carried ? ` <span class="sub" title="이 시각에 광고센터에서 덜 읽힌 캠페인 ${x.carried}개를 이전 값으로 채움">*</span>` : ''}</td><td class="num">${won(x.total.revenue)}</td><td class="num ${roasCls(x.total.roas, x.total.spend)}"><b>${pct(x.total.roas)}</b></td><td class="num">${won(ds)}</td><td class="num">${won(dr)}</td><td class="num ${ds > 0 ? roasCls(dr / ds) : ''}">${ds > 0 ? pct(dr / ds) : '-'}</td><td class="num ${x.total.profit < 0 ? 'neg' : 'pos'}">${won(x.total.profit)}</td>${(() => { const y = yAt(x.hour); if (!y) return '<td class="num sub">-</td><td class="num sub">-</td>'; const dR = x.total.roas - y.total.roas; return `<td class="num sub">${won(y.total.revenue)}</td><td class="num">${pct(y.total.roas)} <span class="${dR >= 0 ? 'pos' : 'neg'}" style="font-size:11px">${dR >= 0 ? '▲' : '▼'}${Math.abs(Math.round(dR * 100))}%p</span></td>`; })()}</tr>`; });
    let missNote = '';
    // 받을 시각이었는데 기록이 없는 시각 (오늘만): 왜 빠졌는지 — 표 밖에 줄바꿈되는 글로 (표가 옆으로 늘어나지 않게)
    if (day === localIso(today)) {
      const { ccrealtimeNotes = {} } = await chrome.storage.local.get('ccrealtimeNotes'); const notes = ccrealtimeNotes[day] || {};
      const have = new Set(snaps.map((x) => x.hour)); const nowH = new Date().getHours(); const miss = [];
      const expect = plannedHours || Array.from({ length: Math.max(0, Number(realtimeTo) - Number(realtimeFrom) + 1) }, (_, i) => Number(realtimeFrom) + i);
      for (const hh of expect) if (hh <= nowH && !have.has(hh) && !(hh === nowH && new Date().getMinutes() < 5)) miss.push(hh);
      if (miss.length) {   // 같은 이유끼리 묶어 짧게: '기록 없음: 1·4·7시 (…)', '15시: 광고 표를 찾지 못했습니다'
        const groups = new Map(); for (const hh of miss) { const why = notes[hh] && !notes[hh].ok ? notes[hh].why.slice(0, 80) : ''; if (!groups.has(why)) groups.set(why, []); groups.get(why).push(hh); }
        const parts = [...groups].map(([why, hs]) => `<b>${hs.map((x) => x + '시').join('·')}</b> ${why ? `(${esc(why)})` : '(기록 없음 — PC·크롬이 꺼져 있었거나 잠자기, 또는 확장이 멈춤)'}`);
        missNote = `<div class="sub rt-miss">빠진 시각: ${parts.join(' · ')}. 지난 시각은 다시 받을 수 없고, 누적 값이라 다음 시각에 합쳐져 보입니다.</div>`;
      }
    }
    h += `</tbody></table></div>${missNote}</details>`;
    if (snaps.some((x) => x.carried)) h += `<div class="sub">* 표시 시각은 광고센터 표가 덜 읽혀(일부 캠페인 누락) 그 캠페인을 이전 시각 광고비로 채웠습니다. 누적 광고비는 줄어들 수 없기 때문입니다.</div>`;
    // 캠페인별 비교 = 어제 최종: 장부에 어제 하루치(광고비·판매)가 들어와 있으면 그것으로 (23시에 컴퓨터가 꺼져 있었어도), 아직이면 어제 마지막 실시간 기록
    const yF = (() => {
      const ads = DATA.ads?.[prevDay], sales = DATA.sales?.[prevDay];
      if (ads && Object.keys(ads).length && sales && Object.keys(sales).length) { try { return { ...computeRtSnapshot(DATA, Object.values(sales), Object.values(ads), new Date(prevDay + 'T23:59:00')), label: '어제 하루 전체' }; } catch { /* 아래로 */ } }
      const lastY = ySnaps[ySnaps.length - 1]; return lastY ? { ...lastY, label: `어제 ${lastY.hour}시 (어제 마지막 수집)` } : null;
    })();
    // 목표효율: 이번 실시간 수집에서 읽은 광고센터 값(매시간 바뀐 것 바로 반영), 없으면 장부의 가장 최근 값
    const tgtLedger = (c) => { const ds = Object.keys(DATA.ads || {}).sort().reverse(); for (const dd of ds) { const a = DATA.ads[dd]?.[c]; if (a?.target_roas) return a.target_roas; } return 0; };
    const tgt = (c) => last.camps?.[c]?.target_roas || tgtLedger(c);
    const rows = Object.entries(last.camps).filter(([, c]) => c.spend > 0 || c.revenue > 0).sort((a, b) => b[1].spend - a[1].spend);
    // 어제 같은 시각에는 있었는데 지금은 광고비·매출이 0인 캠페인도 (오늘 0으로) 보여 준다
    const ZERO = { spend: 0, revenue: 0, qty: 0, roas: 0, ad_roas: 0, profit: 0, products: 1 };
    for (const [n, yc] of Object.entries(yF?.camps || {})) if ((yc.spend > 0 || yc.revenue > 0) && !rows.some(([m]) => m === n)) rows.push([n, { ...ZERO, products: last.camps[n]?.products ?? 1 }]);
    // 칸 아래 연한 회색: 어제 이 시각 값
    const ycell = (n, k, f) => { const yc = yF?.camps?.[n]; if (!yF) return ''; const v = yc ? yc[k] || 0 : 0; return `<div class="ycmp" title="${yF.label} 기준">어제 ${f(v)}</div>`; };
    h += `<details open style="margin-top:8px"><summary>캠페인별 (${new Date(last.at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })} 기준${yF ? ` · 연한 글씨는 ${yF.label}` : ''})</summary><div class="tablewrap rt-camp" style="max-height:min(78vh, 1100px)"><table><thead><tr><th class="l">캠페인</th><th>광고비</th><th>등록상품 매출</th><th>판매수</th><th>실시간 ROAS</th><th>목표효율</th><th>광고센터 ROAS</th><th>예상 순이익</th></tr></thead><tbody>`;
    for (const [n, c] of rows) { const g = tgt(n); const low = g && c.spend > 0 && c.roas < g; h += `<tr><td class="l" title="${esc(n)}">${esc(n)}${c.products ? '' : ' <span class="pill warn" title="이 캠페인에 연결된 옵션이 없어 매출을 모름">옵션 없음</span>'}</td><td class="num">${won(c.spend)}${ycell(n, 'spend', won)}</td><td class="num">${won(c.revenue)} <span class="sub">(상품 ${c.products}개)</span>${(() => { const yc = yF?.camps?.[n]; if (!yF) return ''; const yv = yc?.revenue || 0, dv = c.revenue - yv; return `<div class="ycmp" title="${yF.label} 기준">어제 ${won(yv)}${yv || c.revenue ? ` <span class="${dv >= 0 ? 'pos' : 'neg'}">${dv >= 0 ? '▲' : '▼'}${fmtWon(Math.abs(dv))}</span>` : ''}</div>`; })()}</td><td class="num">${fmtInt(c.qty)}${ycell(n, 'qty', fmtInt)}</td><td class="num ${roasCls(c.roas, c.spend)}" title="${g ? `목표효율 ${pct(g)}${low ? ' 미달' : ''}` : ''}"><b>${c.spend ? pct(c.roas) : '-'}</b>${(() => { const yc = yF?.camps?.[n]; if (!yF) return ''; if (!yc?.spend) return '<div class="ycmp">어제 -</div>'; const up = c.roas - yc.roas >= 0; return `<div class="ycmp" title="${yF.label} 기준">어제 ${pct(yc.roas)}${c.spend ? ` <span class="${up ? 'pos' : 'neg'}">${up ? '▲' : '▼'}</span>` : ''}</div>`; })()}</td><td class="num sub">${g ? pct(g) : ''}${(() => { const lg = tgtLedger(n); return last.camps?.[n]?.target_roas && lg && Math.abs(lg - g) > 0.004 ? `<span class="ycmp" title="오늘 광고센터에서 바뀐 목표효율 (장부의 마지막 값은 ${pct(lg)})">← ${pct(lg)}</span>` : ''; })()}</td><td class="num sub">${c.spend && last.adRevenueKnown !== false ? pct(c.ad_roas) : '-'}</td><td class="num ${c.profit < 0 ? 'neg' : 'pos'}">${won(c.profit)}${ycell(n, 'profit', won)}${c.noMarginQty ? `<div class="sub neg" title="이 캠페인 상품 중 마진을 넣지 않은 옵션의 판매는 0원으로 계산">마진 없음 ${fmtInt(c.noMarginQty)}개</div>` : ''}${c.estQty ? `<div class="sub" title="마진을 넣지 않은 옵션은 같은 상품 옵션의 마진으로 추정">같은 상품 마진으로 추정 ${fmtInt(c.estQty)}개</div>` : ''}</td></tr>`; }
    h += '</tbody></table></div></details>';
  }
  box.innerHTML = h;
  if (rtChart) {
    const ser = (k) => [...(rtChart.yday ? [{ label: '어제', color: '#c8742a', dash: true, values: rtChart.yday[k] }] : []), { label: '오늘', color: '#2a78d6', dots: true, values: rtChart.today[k] }];
    const pctF = (v) => Math.round(v * 100) + '%'; const wonS = (v) => (Math.abs(v) >= 1e4 ? Math.round(v / 1e4).toLocaleString('ko-KR') + '만' : fmtWon(v)) + '원';
    hourCompareChart($('#rt-ch-roas'), rtChart.hours, ser('roas'), { fmt: pctF, tick: pctF, diffFmt: (v) => Math.round(v * 100) + '%p' });
    hourCompareChart($('#rt-ch-rev'), rtChart.hours, ser('revenue'), { fmt: wonS });
    hourCompareChart($('#rt-ch-spend'), rtChart.hours, ser('spend'), { fmt: wonS });
  }
  const bfb = $('#rt-backfill'); if (bfb) bfb.onclick = async () => { bfb.disabled = true; bfb.textContent = '다시 채우는 중…'; const r = await chrome.runtime.sendMessage({ type: 'rtBackfill' }).catch((e) => ({ ok: false, error: e.message })); toast(r?.ok ? (r.fixed ? `${r.fixed}개 시각의 매출을 다시 채웠습니다 (오늘 결제 주문 ${r.todayOrders}건)` : `주문 API 에 오늘 결제 주문이 ${r.todayOrders}건이라 채울 것이 없습니다 (받은 주문 ${r.orders}건)`) : '실패: ' + (r?.error || ''), r?.ok && r.fixed ? '' : 'err'); await renderRealtime(); };
  $('#rt-now').onclick = async () => { const b = $('#rt-now'); b.disabled = true; b.textContent = '받는 중… (1~2분)'; const r = await chrome.runtime.sendMessage({ type: 'realtimeNow' }).catch((e) => ({ ok: false, error: e.message })); if (!r?.ok) toast('실시간 ROAS 를 받지 못했습니다: ' + (r?.error || '').slice(0, 150), 'err'); await renderRealtime(); };
}
try { chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.ccrealtime) renderRealtime(); }); } catch { /* 무시 */ }
async function renderDash() {
  renderRealtime();
  await loadCampVis();
  const has = S.dates(DATA).length > 0;
  $('#dash-empty').style.display = has ? 'none' : ''; $('#dash-body').style.display = has ? '' : 'none';
  if (!has) return;
  const led = computeLedger(DATA, range.start, range.end);
  const [ps, pe] = prevRange(); const prev = computeLedger(DATA, ps, pe);
  const g = led.grand, pg = prev.grand;
  const delta = (cur, before, isPct = false) => {
    if (!before) return '<span class="sub">이전 기간 데이터 없음</span>';
    const diff = cur - before; const rel = before ? diff / Math.abs(before) : 0;
    const cls = diff > 0 ? 'up' : diff < 0 ? 'down' : '';
    const txt = isPct ? `${diff > 0 ? '+' : ''}${(diff * 100).toFixed(1)}%p` : `${diff > 0 ? '+' : ''}${fmtWon(diff)} (${(rel * 100).toFixed(0)}%)`;
    return `<span class="${cls}">${txt}</span> vs 이전 ${Math.round((new Date(range.end) - new Date(range.start)) / 86400000) + 1}일`;
  };
  const organicShare = g.revenue ? g.organic_revenue / g.revenue : 0, prevOrganicShare = pg.revenue ? pg.organic_revenue / pg.revenue : 0;
  await loadTaxSettings();
  const at = periodAfterTax(range.start, range.end), pat = periodAfterTax(ps, pe);
  // 아래 설명은 줄마다 따로 (지출 · 이전 대비가 한 줄에 섞이지 않게)
  const kpis = [
    { k: '세후 순이익 (종합소득세 반영)', v: fmtWon(at.net) + '원', bad: at.net < 0, d: [`세금 ${fmtWon(at.tax)}원 · 실효 ${(at.rate * 100).toFixed(1)}%`, delta(at.net, pat.net)], color: at.net < 0 ? '#d03b3b' : '#1baf7a' },
    { k: '순이익 (광고비 · 광고 외 지출 제외)', v: fmtWon(g.profit_net) + '원', bad: g.profit_net < 0, d: [g.expense ? `광고 외 지출 −${fmtWon(g.expense)}원` : '', delta(g.profit_net, pg.profit_net)], color: g.profit_net < 0 ? '#d03b3b' : '#4a3aa7' },
    { k: '총 매출', v: fmtWon(g.revenue) + '원', d: [delta(g.revenue, pg.revenue)], color: '#17202a' },
    { k: '자연 매출 (광고 외)', v: fmtWon(g.organic_revenue) + '원', d: [`매출의 ${Math.round(organicShare * 100)}%`, delta(organicShare, prevOrganicShare, true)], color: '#1baf7a' },
    { k: '광고비 (부가세 포함)', v: fmtWon(g.spend_vat) + '원', d: [delta(g.spend_vat, pg.spend_vat)], color: '#eb6834' },
    { k: '광고수익률 (ROAS)', v: Math.round(g.roas * 100) + '%', d: [delta(g.roas, pg.roas, true)], color: '#2a78d6' },
    { k: '판매 마진', v: fmtWon(g.margin_total) + '원', d: [`판매 ${fmtInt(g.actual_qty)}개 · 광고 ${fmtInt(g.ad_orders)} / 자연 ${fmtInt(g.organic_qty)}`, g.returns_cancels ? `반품·취소 ${fmtInt(g.returns_cancels)}개` : ''], color: '#4a3aa7' },
  ];
  $('#kpis').innerHTML = kpis.map((x) => `<div class="kpi"><div class="k"><span class="dot" style="background:${x.color}"></span>${x.k}</div><div class="v num ${x.bad ? 'bad' : ''}">${x.v}</div><div class="d">${x.d.filter(Boolean).map((l) => `<div>${l}</div>`).join('')}</div></div>`).join('');

  const dates = led.dates.filter((d) => led.daily[d]);
  const D = (k) => dates.map((d) => led.daily[d][k] || 0);
  barChart($('#ch-profit'), dates, D('profit_net'), { label: '순이익 (지출 차감)' });
  stackedChart($('#ch-rev'), dates, [{ label: '광고 매출', cls: 'ad', color: '#2a78d6', values: D('ad_revenue') }, { label: '자연 매출', cls: 'org', color: '#1baf7a', values: D('organic_revenue') }]);
  lineChart($('#ch-cost'), dates, [{ label: '광고비', cls: 'cost', color: '#eb6834', values: D('spend_vat') }, { label: '광고 매출', cls: 'rev', color: '#2a78d6', values: D('ad_revenue') }]);
  stackedChart($('#ch-qty'), dates, [{ label: '광고 판매', cls: 'ad', color: '#2a78d6', values: D('ad_orders') }, { label: '자연 판매', cls: 'org', color: '#1baf7a', values: D('organic_qty') }]);
  renderCampTable(led);
  renderMonthly();
  const legacyDays = dates.filter((x) => Object.values(led.campaigns).some((c) => c.days[x]?.legacy)).length;
  const chk = dataStatus();
  $('#notice').innerHTML = chk.banners.join('')
    + (legacyDays ? `<div class="notice" style="background:var(--accent-soft);border-color:#c7dbf7;color:#1c4f8f">이 기간 중 ${legacyDays}일(${led.legacyCutoff} 까지)은 광고비·판매 수·마진·순이익을 엑셀 4번 시트 확정값으로 씁니다. 총 매출·자연 매출은 판매 리포트 데이터가 있으면 거기서 가져오고, 없는 날은 총 매출 = 광고 매출로 표시됩니다.</div>` : '');
  renderDataCheck(chk);
  $$('#notice [data-fix]').forEach((b) => b.onclick = () => { const to = b.dataset.fix; $('#r-start').value = range.start; $('#r-end').value = to; setRange('custom'); });
}

/* ===== 데이터 점검 (저장은 됐는데 화면에 안 보일 때 이유를 알려준다) ===== */
function dataStatus() {
  const chk = dataCheck(DATA, range.start, range.end, endRef(), 14);
  const warn = (t) => `<div class="notice" style="background:#fff4e5;border-color:#f3d19e;color:#8a5300">${t}</div>`;
  const banners = chk.issues.map((it) => {
    if (it.type === 'outOfRange') return warn(`가장 최근 저장 데이터는 <b>${it.date}</b> 인데 지금 보는 기간은 ${range.start} ~ ${range.end} 입니다. 그래서 화면에 안 나옵니다. <button class="btn sm" data-fix="${it.date}" style="margin-left:6px">${it.date} 까지 보기</button>`);
    if (it.type === 'excelOnly') return warn(`최근 ${it.days}일치(${it.from} ~ ${it.to})는 <b>엑셀 4번 시트 확정 구간(${it.cutoff} 까지)</b>이라 새로 저장한 광고비·판매 수를 무시합니다. <a href="#data">데이터 · 설정</a> 에서 장부 값을 지우거나, 그 뒤 날짜로 저장하세요.`);
    if (it.type === 'zeroSpend') return warn(`${it.date} 광고 표 ${it.rows}줄은 저장됐지만 <b>광고비가 0원</b>입니다. 광고센터 화면에서 '집행 광고비' 칸이 안 보였을 수 있습니다. 좌우 스크롤로 모든 칸이 보이게 한 뒤 ② 를 다시 눌러 보세요.`);
    if (it.type === 'noMargin') return warn(`이 기간에 <b>마진이 없는 옵션 판매 ${fmtInt(it.qty)}개</b>가 있습니다. 매출에는 잡히지만 판매 마진·순이익에는 0원으로 들어갑니다. <a href="#options">캠페인 · 옵션</a> 에서 마진을 넣어 주세요.`);
    return '';
  }).filter(Boolean);
  return { ...chk, banners };
}
function renderDataCheck(chk) {
  const box = $('#dash-check'); if (!box) return;
  const bad = (r) => !r.inRange || r.excelOnly;
  let h = `<h2>🔎 데이터 점검 <span class="sub">최근 14일 · 저장은 됐는데 화면에 안 보이면 여기를 보세요</span></h2>
    <div class="tablewrap"><table><thead><tr><th class="l">날짜</th><th>판매 옵션</th><th>판매 수</th><th>매출</th><th>광고 캠페인</th><th>광고비</th><th class="l">상태</th></tr></thead><tbody>`;
  for (const r of chk.rows) {
    const st = !r.salesRows && !r.adsRows ? '<span class="sub">데이터 없음</span>'
      : r.excelOnly ? '<span class="pill bad">엑셀 확정 구간 — 무시됨</span>'
      : !r.inRange ? '<span class="pill gray">이 기간 밖</span>'
      : `<span class="pill good">반영됨</span>${r.noMargin ? ` <span class="sub">마진 없는 판매 ${fmtInt(r.noMargin)}개</span>` : ''}${r.noCampaign ? ` <span class="sub">캠페인 미지정 ${fmtInt(r.noCampaign)}개</span>` : ''}`;
    h += `<tr${bad(r) && (r.salesRows || r.adsRows) ? ' style="background:#fff8ec"' : ''}><td class="l">${r.date}</td><td class="num">${r.salesRows || ''}</td><td class="num">${r.qty || ''}</td><td class="num">${r.revenue ? fmtWon(r.revenue) : ''}</td><td class="num">${r.adsRows || ''}</td><td class="num">${r.spend_vat ? fmtWon(r.spend_vat) : (r.adsRows ? '0' : '')}</td><td class="l">${st}</td></tr>`;
  }
  box.innerHTML = h + '</tbody></table></div>';
}
let campSort = { key: 'profit', dir: 'desc' };
// 월별 원본 합계 (판매 리포트 행 합 + 광고센터 합) — 쿠팡 판매분석과 대조용
function renderMonthly() {
  const d = DATA; const rules = S.ignoreRules(d); const m = {};
  const get = (k) => (m[k] ||= { revenue: 0, qty: 0, cancels: 0, rows: 0, days: new Set(), spend: 0, adRev: 0, adDays: new Set(), ignored: 0 });
  for (const [date, day] of Object.entries(d.sales)) { const x = get(date.slice(0, 7)); for (const r of Object.values(day)) { if (S.isIgnoredRow(rules, r)) { x.ignored += r.revenue || 0; continue; } x.revenue += r.revenue || 0; x.qty += r.quantity || 0; x.cancels += Math.abs(r.cancels || 0) + Math.abs(r.returns || 0); x.rows++; x.days.add(date); } }
  for (const [date, day] of Object.entries(d.ads)) { const x = get(date.slice(0, 7)); for (const a of Object.values(day)) { x.spend += a.spend || 0; x.adRev += a.ad_revenue || 0; } x.adDays.add(date); }
  for (const [date, day] of Object.entries(d.legacy || {})) { const x = get(date.slice(0, 7)); if (!d.ads[date]) { for (const L of Object.values(day)) { x.spend += L.spend || 0; x.adRev += L.ad_revenue || 0; } x.adDays.add(date); } }
  const keys = Object.keys(m).sort().reverse(); const t = $('#monthly-table'); if (!t) return;
  const tot = { revenue: 0, qty: 0, cancels: 0, spend: 0, adRev: 0, ignored: 0 };
  t.innerHTML = '<thead><tr><th class="l">월</th><th>판매 데이터 일수</th><th>매출 (판매 리포트)</th><th>판매량</th><th>반품·취소</th><th>무시한 매출</th><th>광고비 (부가세 전)</th><th>광고 매출</th><th>ROAS</th></tr></thead><tbody>'
    + keys.map((k) => { const x = m[k]; for (const f of Object.keys(tot)) tot[f] += x[f]; const daysIn = new Date(Number(k.slice(0, 4)), Number(k.slice(5, 7)), 0).getDate(); const miss = x.days.size < daysIn && k < localIso(yday).slice(0, 7);
      return `<tr><td class="l">${k}</td><td class="num ${miss ? 'neg' : ''}">${x.days.size}/${daysIn}${miss ? ' ⚠' : ''}</td><td class="num">${fmtWon(x.revenue)}</td><td class="num">${fmtInt(x.qty)}</td><td class="num">${fmtInt(x.cancels)}</td><td class="num sub">${x.ignored ? fmtWon(x.ignored) : ''}</td><td class="num">${fmtWon(x.spend)}</td><td class="num">${fmtWon(x.adRev)}</td><td class="num">${x.spend ? Math.round(x.adRev / x.spend * 100) + '%' : '-'}</td></tr>`; }).join('')
    + `<tr class="grand"><td class="l">합계</td><td></td><td class="num">${fmtWon(tot.revenue)}</td><td class="num">${fmtInt(tot.qty)}</td><td class="num">${fmtInt(tot.cancels)}</td><td class="num sub">${tot.ignored ? fmtWon(tot.ignored) : ''}</td><td class="num">${fmtWon(tot.spend)}</td><td class="num">${fmtWon(tot.adRev)}</td><td class="num">${tot.spend ? Math.round(tot.adRev / tot.spend * 100) + '%' : '-'}</td></tr></tbody>`;
}
// 캠페인 옵션 목록 + 현재 마진 + 최근 60일 평균 판매가 (마진을 옵션마다 바꿀 때)
function campOptionRows(c) {
  const lookup = S.marginLookup(DATA); const t = localIso(today); const since = addDays(localIso(yday), -59); const names = S.productNames(DATA);
  const opts = DATA.options.filter((o) => o.campaign === c); const ids = new Set(opts.map((o) => o.option_id)); const rev = {}, qty = {}; const shortNames = S.shortOptionNames(DATA);
  for (const [date, day] of Object.entries(DATA.sales)) { if (date < since) continue; for (const r of Object.values(day)) if (ids.has(r.option_id) && r.quantity > 0) { rev[r.option_id] = (rev[r.option_id] || 0) + (r.revenue || 0); qty[r.option_id] = (qty[r.option_id] || 0) + r.quantity; } }
  return opts.map((o) => { const hist = S.marginHistory(DATA, o.option_id); const cur = [...hist].reverse().find((h) => h.effective_from <= t) || null; return { option_id: o.option_id, name: shortNames[o.option_id] || o.product_name || names[o.option_id] || '', full: o.product_name || names[o.option_id] || '', margin: lookup(o.option_id, t), since: cur ? (cur.effective_from || '처음부터') : '', note: cur?.note || '', hist, price: qty[o.option_id] ? rev[o.option_id] / qty[o.option_id] : 0 }; });
}
// 캠페인에 연결된 옵션들의 현재 마진 요약 { n, same(모두 같으면 그 값) }
function campMargins(c) { const lookup = S.marginLookup(DATA); const t = localIso(today); const vals = DATA.options.filter((o) => o.campaign === c).map((o) => lookup(o.option_id, t)); const set = new Set(vals); return { n: vals.length, same: set.size === 1 ? vals[0] : null }; }
// 광고 효율 점검 (제로 ROAS 대비 최근 평균 ROAS)
let roasDays = 3; try { roasDays = Number(localStorage.getItem('cc-roas-days') || 3); } catch { /* 무시 */ }
let roasOnlyUnset = false;
$('#tgt-bulk-save').onclick = async () => {
  const dd = await reload(); const names = [...new Set([...Object.keys(S.campaignStatus(dd)), ...dd.options.map((o) => o.campaign), ...Object.values(dd.ads || {}).flatMap((x) => Object.keys(x))].filter(Boolean))];
  const r = MX.parseTargetLines($('#tgt-bulk-text').value, names, S.campaignStatus(dd)); const from = $('#tgt-bulk-from').value || localIso(today);
  if (!r.items.length) { msg('#tgt-bulk-msg', `캠페인·목표를 찾지 못했습니다${r.bad.length ? `: ${r.bad.slice(0, 3).join(' / ')}` : ''}`, 'err'); return; }
  let fixed = 0; for (const x of r.items) S.setTargetRoas(dd, x.campaign, x.value, from); for (const x of r.items) fixed += S.applyTargetLog(dd, x.campaign);
  await S.save(dd); await reload(); renderRoasCheck();
  msg('#tgt-bulk-msg', `${from} 부터 ${r.items.map((x) => `${x.campaign} ${Math.round(x.value * 100)}%`).join(', ')} 저장${fixed ? ` · 보고서로 채운 ${fixed}일 고침` : ''}${r.bad.length ? ` · 못 읽은 줄 ${r.bad.length}개: ${r.bad.slice(0, 3).join(' / ')} (장부에 없는 캠페인이거나 같은 번호가 여럿 — 광고 효율 점검 표의 캠페인 이름을 그대로 적으면 됩니다)` : ''}`, r.bad.length ? 'err' : 'ok');
};
function renderRoasCheck() {
  if ($('#tgt-bulk-from') && !$('#tgt-bulk-from').value) $('#tgt-bulk-from').value = localIso(today);
  const sel = $('#roas-days'); sel.value = String(roasDays);
  const { dates, prevDates, rows } = S.roasCheck(DATA, roasDays);
  const md = (x) => x.slice(5).replace('-', '/');
  $('#roas-sub').textContent = dates.length ? `${md(dates[0])} ~ ${md(dates[dates.length - 1])} (${dates.length}일)${prevDates.length ? ` · 비교: ${md(prevDates[0])} ~ ${md(prevDates[prevDates.length - 1])}` : ''}` : '광고 데이터 없음';
  const active = rows.filter((r) => r.status !== 'idle');
  const n = (k) => rows.filter((r) => r.status === k).length;
  const ranked = active.filter((r) => r.zero && r.spend > 0).sort((a, b) => (b.roas / b.zero) - (a.roas / a.zero));
  const best = ranked.slice(0, 3);
  const reds = ranked.filter((r) => r.status === 'red').reverse();   // 조정 필요는 효율 나쁜 순
  const worst = (reds.length ? reds : ranked.slice(-3).reverse().filter((r) => !best.includes(r))).slice(0, 3);
  const li = (r) => `<div>${esc(r.campaign)} — ROAS ${Math.round(r.roas * 100)}% (제로 ${Math.round(r.zero * 100)}%${r.profit != null ? `, 광고 이익 ${fmtWon(r.profit)}원` : ''})</div>`;
  const setN = rows.filter((r) => r.zeroSource === 'manual').length, unsetN = rows.length - setN;
  $('#roas-summary').innerHTML = `<span class="pill bad">조정 필요 ${n('red')}</span> <span class="pill good">적정 ${n('green')}</span> <span class="pill blue">여유 ${n('blue')}</span> <span class="pill warn">제로 ROAS 모름 ${n('unknown')}</span> <span class="pill gray">광고비 없음 ${n('idle')}</span>
    <span class="sub" style="margin-left:10px">제로 ROAS: <span class="pill good">입력됨 ${setN}</span> <span class="pill warn">미입력(기본값) ${unsetN}</span></span> <label class="chk sub"><input type="checkbox" id="roas-only-unset" ${roasOnlyUnset ? 'checked' : ''}> 미입력만 보기</label>`
    + (ranked.length ? `<div class="roas-best" style="width:100%;margin-top:8px"><div class="box"><b>🏆 효율이 가장 좋은 광고</b>${best.map(li).join('')}</div><div class="box"><b>🔧 조정이 필요한 광고</b>${(worst.length ? worst : []).map(li).join('') || '<span class="sub">없음</span>'}</div></div>` : '');
  const t = $('#roas-table');
  const pill = (r) => r.status === 'red' ? '<span class="pill bad">조정 필요</span>' : r.status === 'blue' ? '<span class="pill blue">여유</span>' : r.status === 'green' ? '<span class="pill good">적정</span>' : r.status === 'unknown' ? '<span class="pill warn">제로 모름</span>' : '<span class="pill gray">광고비 없음</span>';
  const dpct = (v) => v == null ? '' : `<div class="sub ${v < 0 ? 'neg' : ''}">${v >= 0 ? '+' : ''}${Math.round(v * 100)}%</div>`;
  const dwon = (v) => v == null ? '' : `<div class="sub ${v < 0 ? 'neg' : ''}">${v >= 0 ? '+' : ''}${fmtWon(v)}</div>`;
  const shownRows = roasOnlyUnset ? rows.filter((r) => r.zeroSource !== 'manual') : rows;
  t.innerHTML = `<thead><tr><th class="l">캠페인</th><th>상태</th><th>모드</th><th>노출<div class="sub">직전 대비</div></th><th>광고비</th><th>광고매출</th><th>ROAS<div class="sub">직전</div></th><th>제로 ROAS</th><th>광고센터 목표</th><th>광고 이익(추정)<div class="sub">직전 대비</div></th><th class="l">판단 · 추천</th></tr></thead><tbody>`
    + shownRows.map((r) => `<tr class="st-${r.status}" data-c="${esc(r.campaign)}"><td class="l">${esc(r.campaign)}</td><td>${pill(r)}</td>
      <td><select class="mode"><option value="normal" ${r.mode === 'normal' ? 'selected' : ''}>보통</option><option value="summer" ${r.mode === 'summer' ? 'selected' : ''}>여름 시즌</option><option value="winter" ${r.mode === 'winter' ? 'selected' : ''}>겨울 시즌</option><option value="season" ${r.mode === 'season' ? 'selected' : ''}>시즌(종료일 직접)</option><option value="off" ${r.mode === 'off' ? 'selected' : ''}>비시즌</option></select><input type="date" class="mode-end" value="${esc(r.modeEnd)}" title="시즌 종료일 (뒤로 갈수록 기준이 빡빡해집니다)" style="${r.mode === 'season' ? '' : 'display:none'}"><div class="sub">${esc(r.band.label)}</div></td>
      <td class="num">${fmtInt(r.impressions)}${dpct(r.trend?.impressions)}</td><td class="num">${fmtWon(r.spend)}${dpct(r.trend?.spend)}</td><td class="num">${fmtWon(r.revenue)}${dpct(r.trend?.revenue)}</td><td class="num"><b>${r.spend ? Math.round(r.roas * 100) + '%' : '-'}</b>${r.trend ? `<div class="sub">직전 ${Math.round(r.trend.roasPrev * 100)}%</div>` : ''}<div class="sub" title="날짜별 ROAS (최근 ${r.daily.length}일)">${r.daily.map((x) => `${x.date.slice(8)}일 ${x.spend ? Math.round(x.roas * 100) + '%' : '-'}`).join(' · ')}</div></td>
      <td class="num zero-cell ${r.zeroSource === 'manual' ? 'zero-set' : 'zero-unset'}"><b>${Math.round(r.zero * 100)}%</b> <button class="btn sm zero-edit" title="제로 ROAS 입력·변경 (시작일부터 적용)">✎</button><div class="sub">${r.zeroSource === 'manual' ? `<span class="pill good">입력됨</span> ${r.zeroFrom ? r.zeroFrom.slice(2) + '~' : '처음부터'}` : '<span class="pill warn">미입력 · 기본값</span>'}${r.zeroUpcoming?.length ? ` · ${r.zeroUpcoming.map((h) => `${h.from.slice(5)}부터 ${Math.round(h.value * 100)}% 예정`).join(', ')}` : ''}${r.calc?.zero ? ` · 계산 ${Math.round(r.calc.zero * 100)}%` : ''}</div>
        <div class="zero-form" hidden><div class="row" style="gap:4px;flex-wrap:nowrap"><input class="zero num" type="number" step="1" placeholder="${Math.round(r.zero * 100)}" style="width:64px">%<button class="btn primary sm zero-save">저장</button></div>
        <details class="zero-margins" style="margin-top:4px;text-align:left"><summary class="sub" style="cursor:pointer">옵션 마진도 함께 바꾸기 (옵션 ${campMargins(r.campaign).n}개, 옵션마다 따로${(() => { const ds = campOptionRows(r.campaign).map((o) => o.since).filter((x) => x && x !== '처음부터').sort(); return ds.length ? ` · 마진 마지막 수정 ${ds[ds.length - 1]}` : ''; })()}) ▾</summary>
          <div class="row" style="gap:4px;flex-wrap:wrap;margin:4px 0"><span class="sub">한 번에 채우기:</span><input class="zm-delta num" type="number" step="1" placeholder="±원" style="width:70px" title="모든 옵션의 현재 마진에 이 금액을 더함(음수면 뺌)"><button class="btn sm zm-apply-delta">모두 ±원</button><input class="zm-pct num" type="number" step="0.1" placeholder="−%" style="width:60px" title="판매가(최근 60일 평균) 기준 % 만큼 마진에서 뺌. 할인율을 넣으세요"><button class="btn sm zm-apply-pct">판매가의 %만큼 빼기</button><span class="sub">비어 있는 칸은 그대로 둡니다</span></div>
          <table class="form-table zm-table"><thead><tr><th class="l">옵션ID</th><th class="l">옵션명</th><th>판매가(평균)</th><th>현재 마진</th><th class="l">적용 시작 (마지막 수정)</th><th>새 마진</th></tr></thead><tbody>
          ${campOptionRows(r.campaign).map((o) => `<tr data-oid="${esc(o.option_id)}" data-price="${o.price || 0}" data-cur="${o.margin}"><td class="l num">${esc(o.option_id)}</td><td class="l" style="max-width:320px;white-space:normal;line-height:1.3" title="${esc(o.full)}">${esc(o.name)}</td><td class="num sub">${o.price ? fmtWon(o.price) : '-'}</td><td class="num">${o.hist.length ? fmtWon(o.margin) : '<span class="pill warn">없음</span>'}</td><td class="l sub" title="${esc(o.hist.map((h) => `${h.effective_from || '처음부터'} ${fmtInt(h.margin)}원${h.note ? ' (' + h.note + ')' : ''}`).join('\n'))}">${o.since ? `${o.since === '처음부터' ? '처음부터' : o.since + '~'}${o.note ? ` · ${esc(o.note)}` : ''}${o.hist.length > 1 ? ` <span class="pill gray">이력 ${o.hist.length}</span>` : ''}` : ''}</td><td><input class="zm-new num" type="number" step="1" placeholder="${Math.round(o.margin)}" style="width:80px"></td></tr>`).join('') || '<tr><td colspan="6" class="sub">이 캠페인에 연결된 옵션이 없습니다</td></tr>'}
          </tbody></table></details>
        <div class="row" style="gap:6px;flex-wrap:nowrap;margin-top:4px;text-align:left"><label class="chk sub"><input type="radio" name="za-${esc(r.campaign)}" class="zero-all" ${r.zeroHistory.length ? '' : 'checked'}> 전체 기간에 적용</label><label class="chk sub"><input type="radio" name="za-${esc(r.campaign)}" class="zero-date" ${r.zeroHistory.length ? 'checked' : ''}> 이 날부터</label><input type="date" class="zero-from" value="${localIso(today)}" style="width:130px" ${r.zeroHistory.length ? '' : 'disabled'}></div>
        ${r.zeroHistory.length ? `<div class="sub" style="text-align:left;margin-top:4px">${r.zeroHistory.map((h) => `<div><code>${h.from || '처음부터'}</code> ${Math.round(h.value * 100)}% <a href="#" class="zero-del" data-from="${h.from}">삭제</a></div>`).join('')}</div>` : ''}
        <div class="sub" style="text-align:left">${r.calc?.zero ? `옵션 마진으로 계산: ${Math.round(r.calc.zero * 100)}% (판매가 ${fmtWon(r.calc.price)}원 · 마진 ${fmtWon(r.calc.margin)}원)` : ''}</div></div></td>
      <td class="num tgt-cell"><b>${r.target ? Math.round(r.target * 100) + '%' : '-'}</b> <button class="btn sm tgt-edit" title="광고센터의 지금 목표효율을 적어 두기 (오늘부터)">✎</button><div class="sub">${r.targetSource === 'manual' ? `직접 적음 ${esc((r.targetFrom || '').slice(5))}~` : r.targetSource === 'read' ? '예전에 읽은 값' : '모름'}${r.targetChanged ? ' · 변경됨' : ''}</div>
        ${r.rec && r.rec.dir !== 'keep' ? `<div class="tgt-rec ${r.rec.dir}" title="${esc(r.rec.why)}">추천 <b>${Math.round(r.rec.value * 100)}%</b> ${r.rec.dir === 'up' ? '▲' : '▼'}<div class="sub" style="font-size:11px;max-width:170px;white-space:normal">${esc(r.rec.why)}</div><button class="btn primary sm tgt-done" data-v="${r.rec.value}">광고센터에서 이렇게 바꿈</button></div>` : r.rec ? `<div class="sub" title="${esc(r.rec.why)}">추천: 유지</div><div class="sub" style="font-size:11px;max-width:170px;white-space:normal">${esc(r.rec.why)}</div>` : ''}
        <div class="tgt-form" hidden><input class="tgt-in num" type="number" step="10" placeholder="${r.target ? Math.round(r.target * 100) : ''}" style="width:64px">% <button class="btn primary sm tgt-save">저장</button><div class="sub" style="margin-top:2px">바꾼 날 <input type="date" class="tgt-from" value="${localIso(today)}" style="width:125px"></div></div></td><td class="num ${r.profit != null && r.profit < 0 ? 'neg' : ''}">${r.profit != null ? fmtWon(r.profit) + '원' : '-'}${dwon(r.trend?.profit)}</td><td class="note">${esc(r.note)}</td></tr>`).join('')
    + '</tbody>';
  const saveTarget = async (c, ratio, from = localIso(today)) => { const dd = await reload(); S.setTargetRoas(dd, c, ratio, from); const n = S.applyTargetLog(dd, c); await S.save(dd); await reload(); renderRoasCheck(); toast(`${c} 목표효율 ${Math.round(ratio * 100)}% 를 ${from} 부터 기록했습니다${n ? ` (보고서로 채운 ${n}일 고침)` : ''}`); };
  t.querySelectorAll('button.tgt-edit').forEach((b) => b.onclick = () => { const f = b.closest('td').querySelector('.tgt-form'); f.hidden = !f.hidden; if (!f.hidden) f.querySelector('input').focus(); });
  t.querySelectorAll('button.tgt-save').forEach((b) => b.onclick = () => { const td = b.closest('td'); const v = parseFloat(td.querySelector('input.tgt-in').value); if (!(v > 0)) { toast('목표효율(%)을 넣어 주세요', 'err'); return; } saveTarget(b.closest('tr').dataset.c, v / 100, td.querySelector('input.tgt-from').value || localIso(today)); });
  t.querySelectorAll('button.tgt-done').forEach((b) => b.onclick = () => saveTarget(b.closest('tr').dataset.c, Number(b.dataset.v)));
  t.querySelectorAll('button.zero-edit').forEach((b) => b.onclick = () => { const f = b.closest('td').querySelector('.zero-form'); f.hidden = !f.hidden; if (!f.hidden) f.querySelector('input.zero').focus(); });
  t.querySelectorAll('button.zero-save').forEach((b) => b.onclick = async () => {
    const td = b.closest('td'); const c = td.closest('tr').dataset.c; const v = parseFloat(td.querySelector('input.zero').value);
    const fromAll = td.querySelector('input.zero-all').checked; const from = fromAll ? '' : (td.querySelector('input.zero-from').value || '');
    if (!(v > 0)) { toast('제로 ROAS 값을 넣어 주세요', 'err'); return; }
    if (!fromAll && !from) { toast('적용 시작 날짜를 고르거나 "처음부터"를 선택하세요', 'err'); return; }
    if (fromAll) { for (const h of S.zeroRoasHistory(DATA, c)) S.deleteZeroRoas(DATA, c, h.from); }   // 처음부터 = 이력을 지우고 하나로
    S.setZeroRoas(DATA, c, v / 100, from);
    // 옵션 마진도 함께 (옵션마다 적은 값만, 같은 시작일로)
    let mgN = 0;
    for (const tr of td.querySelectorAll('tr[data-oid]')) { const txt = tr.querySelector('input.zm-new').value; if (txt === '') continue; const mg = parseNumber(txt) || 0; const id = tr.dataset.oid; if (fromAll) for (const h of S.marginHistory(DATA, id)) S.deleteMargin(DATA, id, h.effective_from); S.setMargin(DATA, id, mg, from, '제로 ROAS 와 함께 변경'); mgN++; }
    const mgNote = mgN ? ` · 옵션 ${mgN}개 마진 변경` : '';
    await S.save(DATA); renderRoasCheck(); renderFoot(); toast(`${c} 제로 ROAS ${v}% (${from ? from + '부터' : '전체 기간'})${mgNote} 저장`);
  });
  t.querySelectorAll('a.zero-del').forEach((a) => a.onclick = async (ev) => { ev.preventDefault(); const c = a.closest('tr').dataset.c; S.deleteZeroRoas(DATA, c, a.dataset.from); await S.save(DATA); renderRoasCheck(); toast(`${c} 제로 ROAS 이력 삭제`); });
  t.querySelectorAll('input.zero-all, input.zero-date').forEach((r) => r.onchange = () => { const td = r.closest('td'); td.querySelector('input.zero-from').disabled = td.querySelector('input.zero-all').checked; });
  // 한 번에 채우기: 모두 ±원 / 판매가의 % 만큼 빼기 → 옵션별 새 마진 칸을 채워 준다 (저장 전에 하나씩 고칠 수 있음)
  t.querySelectorAll('button.zm-apply-delta').forEach((b) => b.onclick = () => { const box = b.closest('details'); const dv = parseNumber(box.querySelector('input.zm-delta').value); if (dv == null) return; box.querySelectorAll('tr[data-oid]').forEach((tr) => { tr.querySelector('input.zm-new').value = Math.round(Number(tr.dataset.cur) + dv); }); });
  t.querySelectorAll('button.zm-apply-pct').forEach((b) => b.onclick = () => { const box = b.closest('details'); const pc = parseFloat(box.querySelector('input.zm-pct').value); if (!(pc > 0)) return; let skipped = 0; box.querySelectorAll('tr[data-oid]').forEach((tr) => { const price = Number(tr.dataset.price); if (!price) { skipped++; return; } tr.querySelector('input.zm-new').value = Math.round(Number(tr.dataset.cur) - price * pc / 100); }); if (skipped) toast(`판매가를 모르는 옵션 ${skipped}개는 비워 두었습니다 (최근 60일 판매 없음)`, ''); });
  const dz = $('#roas-default'); if (dz && document.activeElement !== dz) dz.value = Math.round(S.zeroRoasDefault(DATA) * 100);
  const card = $('#roas-card'); if (card && !card._bound) { card._bound = true; try { card.open = localStorage.getItem('cc-roas-open') === '1'; } catch { card.open = false; } card.addEventListener('toggle', () => { try { localStorage.setItem('cc-roas-open', card.open ? '1' : '0'); } catch { /* 무시 */ } }); }
  const ou = $('#roas-only-unset'); if (ou) ou.onchange = () => { roasOnlyUnset = ou.checked; renderRoasCheck(); };
  const saveMode = async (tr) => { const c = tr.dataset.c; const mode = tr.querySelector('select.mode').value; const end = tr.querySelector('input.mode-end').value; S.setCampMode(DATA, c, mode, end); await S.save(DATA); renderRoasCheck(); toast(`${c}: ${({ season: '시즌' + (end ? ' (종료 ' + end + ')' : ''), summer: '여름 시즌', winter: '겨울 시즌', off: '비시즌' })[mode] || '보통'}`); };
  t.querySelectorAll('select.mode').forEach((el) => el.onchange = () => { const tr = el.closest('tr'); tr.querySelector('input.mode-end').style.display = el.value === 'season' ? '' : 'none'; saveMode(tr); });
  t.querySelectorAll('input.mode-end').forEach((el) => el.onchange = () => saveMode(el.closest('tr')));
}
$('#roas-default').onchange = async () => { const v = parseFloat($('#roas-default').value); S.setZeroRoasDefault(DATA, v > 0 ? v / 100 : null); await S.save(DATA); renderRoasCheck(); toast(`기본 제로 ROAS ${Math.round(S.zeroRoasDefault(DATA) * 100)}%`); };
$('#roas-days').onchange = () => { roasDays = Number($('#roas-days').value); try { localStorage.setItem('cc-roas-days', String(roasDays)); } catch { /* 무시 */ } renderRoasCheck(); };
function renderCampTable(led) {
  const hideZero = $('#camp-hide-zero').checked;
  const cols = [['campaign', '캠페인', 'l'], ['traffic', '트래픽', ''], ['spend_vat', '광고비', 'won'], ['ad_revenue', '광고 매출', 'won'], ['roas', 'ROAS', 'ratio'], ['target_roas', '목표', 'ratio'], ['ad_orders', '광고 판매', 'int'], ['organic_qty', '자연 판매', 'int'], ['returns_cancels', '반품·취소', 'int'], ['actual_qty', '실제 판매', 'int'], ['revenue', '총 매출', 'won'], ['margin_total', '판매 마진', 'won'], ['profit', '순이익', 'won'], ['trend', '추세', '']];
  let rows = led.campaigns.map((c) => { const t = { ...c.total, campaign: c.campaign, days: c.days }; const lastDay = Object.keys(c.days).sort().pop(); t.target_roas = lastDay ? c.days[lastDay].target_roas : 0; return t; }).filter((t) => t.days && Object.keys(t.days).length);
  if (hideZero) rows = rows.filter((t) => t.spend_vat > 0 || t.ad_orders > 0);
  const hiddenN = rows.filter((t) => visOf(t.campaign) === 'hidden').length;
  if (!$('#camp-show-hidden').checked) rows = rows.filter((t) => visOf(t.campaign) !== 'hidden');
  rows.sort((a, b) => { const k = campSort.key; const va = a[k], vb = b[k]; const r = typeof va === 'string' ? va.localeCompare(vb, 'ko') : (va || 0) - (vb || 0); return campSort.dir === 'asc' ? r : -r; });
  $('#camp-sub').textContent = `${range.start} ~ ${range.end} · ${rows.length}개 캠페인` + (hiddenN && !$('#camp-show-hidden').checked ? ` (숨김 ${hiddenN}개 제외, 합계에는 포함)` : '');
  let h = '<thead><tr>' + cols.map(([k, l, f]) => `<th class="${f === 'l' ? 'l ' : ''}${k !== 'trend' ? 'sort' : ''} ${campSort.key === k ? campSort.dir : ''}" data-k="${k}">${l}</th>`).join('') + '</tr></thead><tbody>';
  for (const t of rows) {
    const roasCls = t.target_roas && t.roas ? (t.roas >= t.target_roas ? 'pos' : 'neg') : '';
    h += `<tr>` + cols.map(([k, , f]) => {
      if (k === 'campaign') return `<td class="l link" data-camp="${esc(t.campaign)}">${esc(t.campaign)}</td>`;
      if (k === 'trend') { const ds = Object.keys(t.days).sort(); return `<td>${sparkline(ds.slice(-30).map((d) => t.days[d].profit), 90, 22, '#4a3aa7')}</td>`; }
      if (k === 'traffic') { const st = S.trafficStatus(DATA, t.campaign, led.end); return `<td class="num">${st ? `<span class="pill traffic" title="${esc(st.memo)}">🚦 ${st.slots} (${st.since.slice(5).replace('-', '/')}~)</span>` : ''}</td>`; }
      if (k === 'roas') return `<td class="num ${roasCls}">${fmt.ratio(t.roas)}</td>`;
      if (k === 'profit') return `<td class="num ${t.profit < 0 ? 'neg' : 'pos'}">${fmtWon(t.profit)}</td>`;
      return `<td class="num">${fmt[f](t[k])}</td>`;
    }).join('') + '</tr>';
  }
  const g = led.grand;
  h += `</tbody><tfoot><tr><td class="l">합계</td><td></td><td class="num">${fmtWon(g.spend_vat)}</td><td class="num">${fmtWon(g.ad_revenue)}</td><td class="num">${fmt.ratio(g.roas)}</td><td></td><td class="num">${fmtInt(g.ad_orders)}</td><td class="num">${fmtInt(g.organic_qty)}</td><td class="num">${fmtInt(g.returns_cancels)}</td><td class="num">${fmtInt(g.actual_qty)}</td><td class="num">${fmtWon(g.revenue)}</td><td class="num">${fmtWon(g.margin_total)}</td><td class="num ${g.profit < 0 ? 'neg' : 'pos'}">${fmtWon(g.profit)}</td><td></td></tr></tfoot>`;
  $('#camp-table').innerHTML = h;
  $$('#camp-table th.sort').forEach((th) => th.onclick = () => { const k = th.dataset.k; campSort = { key: k, dir: campSort.key === k && campSort.dir === 'desc' ? 'asc' : 'desc' }; renderCampTable(led); });
  $$('#camp-table td.link').forEach((td) => td.onclick = () => openCampaign(td.dataset.camp, led));
}
$('#camp-hide-zero').onchange = () => renderDash(); $('#camp-show-hidden').onchange = () => renderDash();

/* ===== 캠페인 상세 (드로어) ===== */
function openCampaign(name, led) {
  const c = led.campaigns.find((x) => x.campaign === name); if (!c) return;
  const ds = Object.keys(c.days).sort();
  const cols = [['spend_vat', '광고비'], ['ad_revenue', '광고 매출'], ['roas', 'ROAS'], ['target_roas', '목표'], ['cpc', 'CPC'], ['impressions', '노출'], ['clicks', '클릭'], ['ctr', '클릭률'], ['conversion', '전환율'], ['ad_orders', '광고 판매'], ['organic_qty', '자연 판매'], ['revenue', '총 매출'], ['margin_total', '마진'], ['profit', '순이익']];
  const F = Object.fromEntries(METRICS.map(([k, , f]) => [k, f]));
  let h = `<div class="row"><h2 style="font-size:17px">${esc(name)}</h2><span class="sub">${range.start} ~ ${range.end}</span><span class="grow"></span><button class="btn sm" id="drawer-close">닫기 ✕</button></div>
    <div class="charts" style="margin-top:12px"><div class="card chart-card"><h2>일별 순이익</h2><div class="chart" id="dc-profit" style="height:180px"></div></div><div class="card chart-card"><h2>광고비 · 광고 매출</h2><div class="chart" id="dc-cost" style="height:180px"></div></div></div>
    <div class="tablewrap" style="max-height:52vh"><table><thead><tr><th class="l">날짜</th>${cols.map(([, l]) => `<th>${l}</th>`).join('')}<th class="l">ACTION</th></tr></thead><tbody>`;
  for (const d of ds.slice().reverse()) { const v = c.days[d]; h += `<tr><td class="l">${d}</td>` + cols.map(([k]) => `<td class="num ${k === 'profit' ? (v.profit < 0 ? 'neg' : 'pos') : ''}">${v.has_ads || !['spend_vat', 'ad_revenue', 'roas', 'target_roas', 'cpc', 'impressions', 'clicks', 'ctr', 'conversion', 'ad_orders'].includes(k) ? fmt[F[k] || 'won'](v[k]) : ''}</td>`).join('') + `<td class="l">${esc(v.action)}</td></tr>`; }
  const t = c.total; h += `</tbody><tfoot><tr><td class="l">합계</td>` + cols.map(([k]) => `<td class="num">${k === 'target_roas' ? '' : fmt[F[k] || 'won'](t[k])}</td>`).join('') + '<td></td></tr></tfoot></table></div>';
  $('#drawer').innerHTML = h; $('#drawer').classList.add('open'); $('#backdrop').classList.add('open');
  barChart($('#dc-profit'), ds, ds.map((d) => c.days[d].profit));
  lineChart($('#dc-cost'), ds, [{ label: '광고비', cls: 'cost', color: '#eb6834', values: ds.map((d) => c.days[d].spend_vat) }, { label: '광고 매출', cls: 'rev', color: '#2a78d6', values: ds.map((d) => c.days[d].ad_revenue) }]);
  $('#drawer-close').onclick = closeDrawer;
}
function closeDrawer() { $('#drawer').classList.remove('open'); $('#backdrop').classList.remove('open'); }
$('#backdrop').onclick = closeDrawer;

/* ===== 캠페인 분석 (광고 보고서: 옵션·키워드) ===== */
const cp = { campaign: null, tab: 'stats', sort: { keywords: ['spend', 'desc'], options: ['spend', 'desc'], sold: ['orders', 'desc'], stats: ['key', 'asc'] }, search: '', kwSearch: '', checked: new Set() };
try { cp.campaign = localStorage.getItem('cc-cp-campaign') || null; } catch { /* 무시 */ }
const F = { won: (v) => fmtWon(v) + '원', int: fmtInt, pct1: (v) => ((v || 0) * 100).toFixed(1) + '%', pct2: (v) => ((v || 0) * 100).toFixed(2) + '%', ratio: (v) => Math.round((v || 0) * 100) + '%' };
const CP_COLS = [['impressions', '노출', 'int'], ['clicks', '클릭', 'int'], ['ctr', '클릭률', 'pct2'], ['orders', '주문', 'int'], ['conversion', '전환율', 'pct1'], ['cpc', 'CPC', 'won'], ['spend', '광고비', 'won'], ['revenue', '광고매출', 'won'], ['roas', 'ROAS', 'ratio']];
function renderCampaign() {
  const has = AR.reportDates(DATA).length > 0;
  $('#cp-empty').style.display = has ? 'none' : ''; $('#cp-body').style.display = has ? '' : 'none';
  if (!has) return;
  // 왼쪽 목록: 기간 내 광고비 순으로, 보고서에 있는 캠페인 (검색)
  const allRows = AR.selectRows(DATA, { from: range.start, to: range.end });
  const camps = AR.byCampaign(allRows); const names = S.sortCampaigns(AR.campaignsOf(DATA));
  const spendOf = Object.fromEntries(camps.map((c) => [c.key, c]));
  const q = cp.search.trim();
  // 운영 중인 캠페인만 기본 표시. 중단·삭제된 것은 '중단·삭제된 캠페인도 보기' 를 켜면 회색으로 함께
  const status = S.campaignStatus(DATA); const running = (n) => S.isRunning(status, n);
  const idle = names.filter((n) => !running(n)); const showIdle = $('#cp-show-idle').checked;
  const list = names.filter((n) => (!q || n.includes(q)) && (showIdle || running(n)));
  $('#cp-idle-n').textContent = idle.length ? `(${idle.length}개)` : '';
  if (!cp.campaign || !list.includes(cp.campaign)) cp.campaign = list[0] || null;
  $('#cp-list').innerHTML = list.map((n) => { const c = spendOf[n]; return `<button data-cp="${esc(n)}" class="${n === cp.campaign ? 'active' : ''}${running(n) ? '' : ' idle'}">${esc(n)}${running(n) ? '' : ' <span class="pill gray">중단·삭제</span>'}<span class="sub">${c ? `광고비 ${fmtWon(c.spend)}원 · ROAS ${F.ratio(c.roas)}` : '이 기간 데이터 없음'}</span></button>`; }).join('') || '<div class="sub" style="padding:8px">표시할 캠페인이 없습니다</div>';
  $('#cp-show-idle').onchange = () => renderCampaign();
  $$('#cp-list button').forEach((b) => b.onclick = () => { cp.campaign = b.dataset.cp; cp.checked.clear(); try { localStorage.setItem('cc-cp-campaign', cp.campaign); } catch { /* 무시 */ } renderCampaign(); });
  $('#cp-search').oninput = (e) => { cp.search = e.target.value; renderCampaign(); };
  $$('#cp-tabs button').forEach((b) => { b.classList.toggle('active', b.dataset.tab === cp.tab); b.onclick = () => { cp.tab = b.dataset.tab; renderCampaign(); }; });
  $('#cp-title').textContent = cp.campaign || '캠페인을 고르세요';
  if (!cp.campaign) { $('#cp-panel').innerHTML = '<div class="sub">왼쪽에서 캠페인을 고르세요. 중단·삭제된 캠페인을 보려면 "중단·삭제된 캠페인도 보기"를 켜세요.</div>'; $('#cp-sub').textContent = ''; $('#cp-range').textContent = ''; return; }
  $('#cp-range').textContent = `${range.start} ~ ${range.end}`;
  $('#cp-ex-count').textContent = (DATA.excludes?.[cp.campaign] || []).length;
  const rows = allRows.filter((r) => r.campaign === cp.campaign);
  const ds = [...new Set(rows.map((r) => r.date))].sort();
  $('#cp-sub').textContent = ds.length ? `보고서 ${ds[0]} ~ ${ds[ds.length - 1]} (${ds.length}일)` : '이 기간 보고서 없음';
  const panel = $('#cp-panel');
  if (cp.tab === 'stats') renderCpStats(panel, rows);
  else if (cp.tab === 'sold' || cp.tab === 'options') renderCpOptions(panel, rows, cp.tab === 'sold');
  else if (cp.tab === 'keywords') renderCpKeywords(panel, rows);
  else renderCpExcludes(panel, rows);
}
function cpKpis(t) {
  const k = [['광고비', F.won(t.spend), '#eb6834'], ['광고매출', F.won(t.revenue), '#2a78d6'], ['ROAS', F.ratio(t.roas), '#2a78d6'], ['주문', fmtInt(t.orders) + '건', '#4a3aa7'], ['노출', fmtInt(t.impressions), '#17202a'], ['클릭', fmtInt(t.clicks) + ` (${F.pct2(t.ctr)})`, '#17202a'], ['전환율', F.pct1(t.conversion), '#1baf7a'], ['CPC', F.won(t.cpc), '#eb6834']];
  return `<div class="cp-kpis">${k.map(([l, v, c]) => `<div class="kpi"><div class="k"><span class="dot" style="background:${c}"></span>${l}</div><div class="v num">${v}</div></div>`).join('')}</div>`;
}
function sortRows(list, key, dir) { return [...list].sort((a, b) => { const va = a[key], vb = b[key]; const r = typeof va === 'string' ? va.localeCompare(vb, 'ko') : (va || 0) - (vb || 0); return dir === 'asc' ? r : -r; }); }
function cpTable(list, firstCol, tabKey, opts = {}) {
  const [sk, sd] = cp.sort[tabKey];
  const sorted = sortRows(list, sk, sd);
  const th = (k, l, cls = '') => `<th class="sort ${cls} ${sk === k ? sd : ''}" data-sk="${k}">${l}</th>`;
  let h = `<div class="tablewrap" style="max-height:62vh"><table><thead><tr>${opts.check ? '<th><input type="checkbox" id="cp-check-all"></th>' : ''}${th('label', firstCol, 'l')}${CP_COLS.map(([k, l]) => th(k, l)).join('')}</tr></thead><tbody>`;
  for (const r of sorted) {
    h += `<tr>${opts.check ? `<td><input type="checkbox" data-kw="${esc(r.key)}" ${cp.checked.has(r.key) ? 'checked' : ''}></td>` : ''}<td class="l kw">${esc(r.label)}${opts.badge ? opts.badge(r) : ''}</td>${CP_COLS.map(([k, , f]) => `<td class="num ${k === 'roas' ? (r.roas >= 1 ? 'pos' : r.spend ? 'neg' : '') : ''}">${F[f](r[k])}</td>`).join('')}</tr>`;
  }
  h += `</tbody>${opts.total ? `<tfoot><tr>${opts.check ? '<td></td>' : ''}<td class="l">합계</td>${CP_COLS.map(([k, , f]) => `<td class="num">${F[f](opts.total[k])}</td>`).join('')}</tr></tfoot>` : ''}</table></div>`;
  return h;
}
function bindSort(panel, tabKey) {
  panel.querySelectorAll('th.sort').forEach((th) => th.onclick = () => { const k = th.dataset.sk; const [ck, cd] = cp.sort[tabKey]; cp.sort[tabKey] = [k, ck === k && cd === 'desc' ? 'asc' : 'desc']; renderCampaign(); });
}
const AREA_COLOR = { 검색: '#2a78d6', 비검색: '#1baf7a', 합계: '#4a3aa7', ROAS: '#3b5bdb' };
function renderCpStats(panel, rows) {
  const marginFn = S.marginLookup(DATA);
  const dates = AR.dateList(range.start, range.end);
  const byDay = AR.byDateArea(rows, dates);
  const area = cp.area || '합계';
  const pick = (list) => (area === '합계' ? list : list.filter((r) => AR.areaOf(r) === area));
  const cur = AR.total(pick(rows));
  // 이전 기간 (같은 길이)
  const [ps, pe] = prevRange(); const prevRows = pick(AR.selectRows(DATA, { from: ps, to: pe, campaign: cp.campaign })); const prev = AR.total(prevRows);
  const seriesOf = (k) => byDay.map((d) => d[area][k] || 0);
  const vs = (a, b, f, pct) => { if (!b) return '<span class="sub">vs 이전 데이터 없음</span>'; const diff = a - b; const cls = diff > 0 ? 'up' : diff < 0 ? 'down' : ''; return `<span class="${cls}">${diff > 0 ? '+' : ''}${pct ? ((diff) * 100).toFixed(2) + '%p' : f(diff)}</span> <span class="sub">vs ${f(b)}</span>`; };
  const cards = [
    ['광고비', F.won(cur.spend), vs(cur.spend, prev.spend, F.won), 'spend', '#eb6834'],
    ['광고매출', F.won(cur.revenue), vs(cur.revenue, prev.revenue, F.won), 'revenue', '#2a78d6'],
    ['ROAS', F.ratio(cur.roas), vs(cur.roas, prev.roas, F.ratio, true), 'roas', '#3b5bdb'],
    ['클릭률', F.pct2(cur.ctr), vs(cur.ctr, prev.ctr, F.pct2, true), 'ctr', '#1baf7a'],
    ['전환율', F.pct2(cur.conversion), vs(cur.conversion, prev.conversion, F.pct2, true), 'conversion', '#1baf7a'],
    ['CPC', F.won(cur.cpc), vs(cur.cpc, prev.cpc, F.won), 'cpc', '#eb6834'],
  ];
  // 노출 영역 표
  const areas = AR.byArea(rows); const tot = AR.total(rows);
  const rowsArea = [...areas.map((a) => ({ ...a, margin: AR.marginOf(rows.filter((r) => AR.areaOf(r) === a.key), marginFn) })), { ...tot, key: '합계', label: '합계', margin: AR.marginOf(rows, marginFn) }];
  const pctOf = (v, t) => (t ? ` <span class="sub">(${Math.round(v / t * 100)}%)</span>` : '');
  const cols = [['impressions', '노출수', (r) => fmtInt(r.impressions)], ['clicks', '클릭', (r) => fmtInt(r.clicks)], ['orders', '주문', (r) => fmtInt(r.orders)], ['ctr', '클릭률', (r) => F.pct2(r.ctr)], ['conversion', '전환율', (r) => F.pct2(r.conversion)], ['cpm', 'CPM', (r) => F.won(r.cpm)], ['cpc', 'CPC', (r) => F.won(r.cpc)],
    ['spend', '광고비', (r) => `<span style="color:#eb6834">${F.won(r.spend)}</span>${r.key !== '합계' ? pctOf(r.spend, tot.spend) : ''}`], ['revenue', '광고매출', (r) => `<span style="color:#2a78d6">${F.won(r.revenue)}</span>${r.key !== '합계' ? pctOf(r.revenue, tot.revenue) : ''}`],
    ['roas', 'ROAS', (r) => `<b class="${r.roas >= 1 ? 'pos' : r.spend ? 'neg' : ''}">${F.ratio(r.roas)}</b>`], ['cpa', '전환당비용', (r) => F.won(r.cpa)], ['aov', '객단가', (r) => F.won(r.aov)], ['margin', '마진', (r) => `<b class="${r.margin < 0 ? 'neg' : 'pos'}">${F.won(r.margin)}</b>`]];
  let h = `<div class="cp-panel-head"><h2 style="margin:0">기간 비교 <span class="sub">${range.start} ~ ${range.end} vs ${ps} ~ ${pe}</span></h2><span class="grow"></span><div class="seg" id="cp-area">${['합계', '검색', '비검색'].map((a) => `<button data-area="${a}" class="${a === area ? 'active' : ''}">${a === '합계' ? '전체' : a}</button>`).join('')}</div></div>
    <div class="cp-kpis cp-compare">${cards.map(([l, v, d, k, c]) => `<div class="kpi"><div class="k"><span class="dot" style="background:${c}"></span>${l}</div><div class="v num">${v}</div><div class="d">${d}</div><div class="spark">${sparkline(seriesOf(k), 160, 30, c)}</div></div>`).join('')}</div>
    <h2 style="margin-top:14px">노출 영역별 <span class="sub">주문·매출은 클릭 후 14일 전환 기준 · 마진 = 판매수량 × 개당 마진 − 광고비</span></h2>
    <div class="tablewrap"><table><thead><tr><th class="l">노출 영역</th>${cols.map(([, l]) => `<th>${l}</th>`).join('')}</tr></thead><tbody>${rowsArea.map((r) => `<tr class="${r.key === '합계' ? 'grand-row' : ''}"><td class="l" style="color:${AREA_COLOR[r.key] || 'inherit'};font-weight:600">${r.key}</td>${cols.map(([, , f]) => `<td class="num">${f(r)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  // 차트들
  const charts = [
    ['통합 지표', 'cc-all', '광고비(막대) · 광고매출(선) · ROAS(오른쪽)'],
    ['매출 차트', 'cc-rev', `일 평균 ${F.won(tot.revenue / Math.max(1, dates.length))}`],
    ['광고비 차트', 'cc-spend', `일 평균 ${F.won(tot.spend / Math.max(1, dates.length))}`],
    ['노출수 차트', 'cc-imp', ''], ['클릭률 차트', 'cc-ctr', ''], ['전환율 차트', 'cc-cvr', ''], ['CPC 차트', 'cc-cpc', ''],
  ];
  h += `<div class="cp-charts">${charts.map(([t, id, sub]) => `<div class="card chart-card"><h2>${t} <span class="sub">${sub}</span></h2><div class="legend"><span><i style="background:${AREA_COLOR.검색}"></i>검색</span><span><i style="background:${AREA_COLOR.비검색}"></i>비검색</span><span><i style="background:${AREA_COLOR.ROAS}"></i>총ROAS (오른쪽)</span></div><div class="chart" id="${id}"></div></div>`).join('')}</div>`;
  h += `<details style="margin-top:12px"><summary>일별 표</summary><div id="cc-daily"></div></details>`;
  panel.innerHTML = h;
  $$('#cp-area button').forEach((b) => b.onclick = () => { cp.area = b.dataset.area; renderCampaign(); });
  const S1 = (a, k) => byDay.map((d) => d[a][k] || 0);
  const roas = byDay.map((d) => d.합계.roas || 0);
  const roasLine = { label: '총ROAS', color: AREA_COLOR.ROAS, values: roas, axis: 'right', dash: true };
  comboChart($('#cc-all'), dates, { bars: [{ label: '검색 광고비', color: AREA_COLOR.검색, values: S1('검색', 'spend') }, { label: '비검색 광고비', color: AREA_COLOR.비검색, values: S1('비검색', 'spend') }], lines: [{ label: '광고매출', color: '#eb6834', values: byDay.map((d) => d.합계.revenue || 0) }, roasLine] });
  comboChart($('#cc-rev'), dates, { bars: [{ label: '검색 매출', color: AREA_COLOR.검색, values: S1('검색', 'revenue') }, { label: '비검색 매출', color: AREA_COLOR.비검색, values: S1('비검색', 'revenue') }], lines: [roasLine] });
  comboChart($('#cc-spend'), dates, { bars: [{ label: '검색 광고비', color: AREA_COLOR.검색, values: S1('검색', 'spend') }, { label: '비검색 광고비', color: AREA_COLOR.비검색, values: S1('비검색', 'spend') }], lines: [roasLine] });
  const lineOf = (k, fmt) => ({ lines: [{ label: '검색', color: AREA_COLOR.검색, values: S1('검색', k), fmt }, { label: '비검색', color: AREA_COLOR.비검색, values: S1('비검색', k), fmt }, roasLine], leftFmt: fmt });
  comboChart($('#cc-imp'), dates, lineOf('impressions', (v) => fmtInt(v)));
  comboChart($('#cc-ctr'), dates, lineOf('ctr', F.pct2));
  comboChart($('#cc-cvr'), dates, lineOf('conversion', F.pct2));
  comboChart($('#cc-cpc'), dates, lineOf('cpc', F.won));
  const days = AR.byDate(rows).map((x) => ({ ...x, label: x.key }));
  $('#cc-daily').innerHTML = cpTable(days, '날짜', 'stats', { total: tot }); bindSort(panel, 'stats');
}
function renderCpOptions(panel, rows, soldOnly) {
  let list = AR.byOption(rows);
  if (soldOnly) list = list.filter((o) => o.orders > 0);
  const t = AR.total(rows);
  const badge = (o) => (o.key !== o.label ? ` <span class="sub">${esc(o.key)}</span>` : '') + (o.orders > 0 ? ' <span class="pill sold">판매</span>' : '');
  panel.innerHTML = `<div class="cp-panel-head"><h2 style="margin:0">${soldOnly ? '팔린 옵션' : '전체 옵션'} <span class="sub">${list.length}개</span></h2><span class="grow"></span><span class="sub">이 캠페인에서 어떤 옵션이 팔렸는지. 옵션 이름은 보고서의 광고집행 상품명</span></div>` + cpTable(list, '옵션', soldOnly ? 'sold' : 'options', { total: t, badge });
  bindSort(panel, soldOnly ? 'sold' : 'options');
}
function renderCpKeywords(panel, rows) {
  const ex = new Set((DATA.excludes?.[cp.campaign] || []).map((x) => x.keyword));
  const q = cp.kwSearch.trim();
  let list = AR.byKeyword(rows.map((r) => (/^[-–—ㆍ·]?$/.test(r.keyword || '') ? { ...r, keyword: '' } : r))).filter((k) => !q || k.key.includes(q));
  const t = AR.total(rows);
  const badge = (r) => (r.key === AR.NO_KEYWORD ? ' <span class="sub" title="상품 상세페이지·홈·카테고리 등 검색어 없이 노출된 광고. 보고서에는 키워드가 - 로 적힙니다. 제외 키워드로 막을 수 없습니다">ⓘ 검색어 없는 지면</span>' : '') + (r.orders > 0 ? ' <span class="pill sold">판매</span>' : '') + (ex.has(r.key) ? ' <span class="pill warn">제외 담김</span>' : '');
  panel.innerHTML = `<div class="cp-panel-head"><h2 style="margin:0">전체 키워드 <span class="sub">${list.length}개</span></h2><input type="text" id="cp-kw-search" placeholder="키워드 검색" value="${esc(cp.kwSearch)}" style="width:180px"><button class="btn sm" id="cp-suggest">광고비만 나가는 키워드 고르기</button><span class="grow"></span><button class="btn primary sm" id="cp-add-ex">✓ 제외 키워드 담기 (<span id="cp-sel-n">${cp.checked.size}</span>)</button></div>
    <p class="sub" style="margin:0 0 8px">광고비만 나가고 주문이 없는 키워드를 체크해 제외 키워드에 담으세요. 담긴 목록은 '제외 키워드' 탭에서 복사해 광고센터에 등록할 수 있습니다.</p>` + cpTable(list, '키워드', 'keywords', { check: true, badge, total: t });
  bindSort(panel, 'keywords');
  $('#cp-kw-search').oninput = (e) => { cp.kwSearch = e.target.value; renderCampaign(); setTimeout(() => { const i = $('#cp-kw-search'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }, 0); };
  panel.querySelectorAll('input[data-kw]').forEach((c) => c.onchange = () => { if (c.checked) cp.checked.add(c.dataset.kw); else cp.checked.delete(c.dataset.kw); $('#cp-sel-n').textContent = cp.checked.size; });
  const all = $('#cp-check-all'); if (all) all.onchange = () => { panel.querySelectorAll('input[data-kw]').forEach((c) => { c.checked = all.checked; if (all.checked) cp.checked.add(c.dataset.kw); else cp.checked.delete(c.dataset.kw); }); $('#cp-sel-n').textContent = cp.checked.size; };
  $('#cp-suggest').onclick = () => { cp.checked = new Set(AR.excludeCandidates(rows).map((k) => k.key)); renderCampaign(); };
  $('#cp-add-ex').onclick = async () => { if (!cp.checked.size) { alert('키워드를 먼저 체크하세요'); return; } const d = await reload(); let n = 0; for (const k of cp.checked) if (S.addExclude(d, cp.campaign, k)) n++; await S.save(d); cp.checked.clear(); await reload(); cp.tab = 'excludes'; renderCampaign(); msg('#cp-sub', `${n}개 담았습니다`, 'ok'); };
}
function renderCpExcludes(panel, rows) {
  const list = DATA.excludes?.[cp.campaign] || [];
  const stats = Object.fromEntries(AR.byKeyword(rows).map((k) => [k.key, k]));
  panel.innerHTML = `<div class="cp-panel-head"><h2 style="margin:0">제외 키워드 <span class="sub">${list.length}개</span></h2><span class="grow"></span><button class="btn sm" id="cp-ex-copy">모두 복사</button><button class="btn sm" id="cp-ex-copy-new">아직 등록 안 한 것만 복사</button><button class="btn sm" id="cp-ex-synced">복사한 것 등록 완료로 표시</button></div>
    <div class="row" style="margin:0 0 8px"><button class="btn primary sm" id="cp-ex-push">🚀 쿠팡 광고센터에 등록 (아직 ${list.filter((x) => !x.synced).length}개)</button><button class="btn sm" id="cp-ex-dry" title="등록은 하지 않고 캠페인 화면을 열어 제외 키워드 넣는 곳까지만 가 보고 무엇이 보이는지 알려 줍니다">화면 확인만</button><span id="cp-ex-push-msg" class="msg"></span></div>
    <p class="sub" style="margin:0 0 8px">자동 등록이 안 되면 복사한 뒤 광고센터 → 캠페인 → 제외 키워드에 붙여넣어 등록하세요 (줄바꿈으로 나뉘어 있습니다). 등록을 마치면 '등록 완료로 표시' 를 눌러 두면 다음부터 새로 담은 것만 구분됩니다. 광고센터에 자동 등록은 다음 단계에서 넣습니다.</p>
    <div class="row" style="margin-bottom:8px"><input type="text" id="cp-ex-add" placeholder="직접 추가할 키워드" style="width:220px"><button class="btn sm" id="cp-ex-add-btn">추가</button></div>
    <div class="tablewrap" style="max-height:60vh"><table><thead><tr><th class="l">키워드</th><th>담은 날</th><th>등록</th><th>기간 광고비</th><th>주문</th><th>ROAS</th><th></th></tr></thead><tbody>` +
    list.map((x) => { const k = stats[x.keyword]; return `<tr><td class="l kw">${esc(x.keyword)}</td><td>${x.added_at}</td><td>${x.synced ? '<span class="pill good">등록됨</span>' : '<span class="pill warn">아직</span>'}</td><td class="num">${k ? F.won(k.spend) : '-'}</td><td class="num">${k ? fmtInt(k.orders) : '-'}</td><td class="num">${k ? F.ratio(k.roas) : '-'}</td><td><button class="btn danger sm" data-rm="${esc(x.keyword)}">빼기</button></td></tr>`; }).join('') + '</tbody></table></div>';
  const copy = async (only) => { const ks = list.filter((x) => !only || !x.synced).map((x) => x.keyword); if (!ks.length) { msg('#cp-sub', '복사할 키워드가 없습니다', 'err'); return; } await navigator.clipboard.writeText(ks.join('\n')); msg('#cp-sub', `${ks.length}개 복사됨`, 'ok'); };
  $('#cp-ex-copy').onclick = () => copy(false); $('#cp-ex-copy-new').onclick = () => copy(true);
  const push = async (dryRun) => {
    const ks = list.filter((x) => !x.synced).map((x) => x.keyword);
    if (!dryRun && !ks.length) { msg('#cp-ex-push-msg', '등록할 새 키워드가 없습니다', 'err'); return; }
    if (!dryRun && !confirm(`광고센터의 캠페인 "${cp.campaign}" 에 제외 키워드 ${ks.length}개를 등록합니다. 창이 떠서 광고센터를 조작하니 끝날 때까지 건드리지 마세요. 진행할까요?`)) return;
    $('#cp-ex-push').disabled = true; $('#cp-ex-dry').disabled = true; msg('#cp-ex-push-msg', dryRun ? '광고센터 캠페인 화면을 열어 보는 중… (30초쯤)' : `등록 중… ${ks.length}개 (1분쯤)`);
    const r = await chrome.runtime.sendMessage({ type: 'registerExcludes', campaign: cp.campaign, keywords: ks, dryRun });
    $('#cp-ex-push').disabled = false; $('#cp-ex-dry').disabled = false;
    if (!r) { msg('#cp-ex-push-msg', '응답 없음', 'err'); return; }
    if (r.dryRun) { msg('#cp-ex-push-msg', `확인만 함: ${r.steps.join(' → ')} · 화면: ${(r.diag || '').slice(0, 400)}`, r.ok ? '' : 'err'); return; }
    if (r.ok) { msg('#cp-ex-push-msg', `${r.found.length}개 등록 확인${r.missing?.length ? ` · 화면에서 안 보인 것 ${r.missing.length}개: ${r.missing.slice(0, 5).join(', ')}` : ''} (${r.steps.join(' → ')})`, 'ok'); await reload(); renderCampaign(); }
    else msg('#cp-ex-push-msg', `실패: ${r.error}`, 'err');
  };
  $('#cp-ex-push').onclick = () => push(false); $('#cp-ex-dry').onclick = () => push(true);
  $('#cp-ex-synced').onclick = async () => { const d = await reload(); S.markExcludesSynced(d, cp.campaign, list.map((x) => x.keyword)); await S.save(d); await reload(); renderCampaign(); };
  $('#cp-ex-add-btn').onclick = async () => { const k = $('#cp-ex-add').value.trim(); if (!k) return; const d = await reload(); S.addExclude(d, cp.campaign, k); await S.save(d); await reload(); renderCampaign(); };
  panel.querySelectorAll('[data-rm]').forEach((b) => b.onclick = async () => { const d = await reload(); S.removeExclude(d, cp.campaign, b.dataset.rm); await S.save(d); await reload(); renderCampaign(); });
}

/* ===== 트래픽 효과 ===== */
const fmtDelta = (v) => { const p = Math.round(v * 100); return `<span class="${p > 0 ? 'pos' : p < 0 ? 'neg' : ''}" style="font-weight:700">${p > 0 ? '+' : ''}${p}%</span>`; };
const verdictOf = (ba) => {
  if (!ba || !ba.before.days || !ba.after.days) return { cls: 'gray', text: '비교 불가' };
  if (ba.after.days < 5) return { cls: 'gray', text: `아직 판단 이름 (${ba.after.days}일)` };
  const d = ba.delta.organic_revenue;
  if (d >= 0.2) return { cls: 'good', text: '효과 있음' }; if (d <= -0.1) return { cls: 'bad', text: '효과 없음' }; return { cls: 'gray', text: '비슷함' };
};
let tfEffects = [];
function renderTrafficEffect() {
  const tr = DATA.traffic || [];
  $('#tf-empty').style.display = tr.length ? 'none' : ''; $('#tf-body').style.display = tr.length ? '' : 'none';
  if (!tr.length) return;
  const led = computeLedger(DATA, range.start, range.end);
  tfEffects = campaignEffects(led, tr);
  const sel = $('#tf-camp'); const cur = sel.value;
  const names = S.sortCampaigns([...new Set(tr.map((t) => t.campaign))]);
  sel.innerHTML = names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  const active = names.find((n) => S.trafficStatus(DATA, n, localIso(yday)));
  sel.value = names.includes(cur) ? cur : (active || names[0]);
  // 전체 캠페인 요약 (접힘)
  const ledAll = computeLedger(DATA);
  let h = '<thead><tr><th class="l">캠페인</th><th class="l">트래픽</th><th>자연 매출/일<div class="sub">전 → 후</div></th><th>자연 판매/일<div class="sub">전 → 후</div></th><th>판정</th></tr></thead><tbody>';
  for (const n of names) {
    const entries = tr.filter((t) => t.campaign === n).sort((a, b) => b.start.localeCompare(a.start)); const ba = beforeAfter(ledAll, n, entries[0]); const v = verdictOf(ba); const st = S.trafficStatus(DATA, n, localIso(yday));
    h += `<tr><td class="l link" data-tf="${esc(n)}">${esc(n)}</td><td class="l">${st ? `<span class="pill traffic">🚦 ${st.slots}슬롯 (${st.since.slice(5).replace('-', '/')}~)</span>` : '<span class="sub">종료</span>'}</td><td class="num">${ba ? `${fmtWon(ba.before.organic_revenue)} → ${fmtWon(ba.after.organic_revenue)} ${fmtDelta(ba.delta.organic_revenue)}` : '-'}</td><td class="num">${ba ? `${ba.before.organic_qty.toFixed(1)} → ${ba.after.organic_qty.toFixed(1)} ${fmtDelta(ba.delta.organic_qty)}` : '-'}</td><td><span class="pill ${v.cls}">${v.text}</span></td></tr>`;
  }
  $('#tf-table').innerHTML = h + '</tbody>';
  $$('#tf-table td.link').forEach((td) => td.onclick = () => { $('#tf-camp').value = td.dataset.tf; renderTrafficDetail(); });
  renderTrafficDetail();
}
function renderTrafficDetail() {
  const name = $('#tf-camp').value; const e = tfEffects.find((x) => x.campaign === name);
  const entries = (DATA.traffic || []).filter((t) => t.campaign === name).sort((a, b) => a.start.localeCompare(b.start));
  const st = S.trafficStatus(DATA, name, localIso(yday));
  $('#tf-status').textContent = st ? `현재 ${st.slots}슬롯 사용 중 (${st.since}부터)` : '현재 트래픽 사용 안 함';
  const ledAll = computeLedger(DATA); const latest = entries[entries.length - 1]; const ba = latest ? beforeAfter(ledAll, name, latest) : null; const v = verdictOf(ba);
  if (ba && ba.before.days && ba.after.days) {
    const b0 = ba.before.organic_revenue, a0 = ba.after.organic_revenue; const up = a0 >= b0;
    $('#tf-headline').innerHTML = `트래픽을 켠 뒤 자연 매출이 하루 평균 <b>${fmtWon(b0)}원 → ${fmtWon(a0)}원</b> (${fmtDelta(ba.delta.organic_revenue)}) ${up ? '늘었습니다' : '줄었습니다'}. <span class="pill ${v.cls}" style="font-size:13px;vertical-align:middle">${v.text}</span>`;
    $('#tf-basis').textContent = `비교 기준: 트래픽 전 ${ba.beforeFrom} ~ ${ba.beforeTo} (${ba.before.days}일 데이터) vs 트래픽 후 ${ba.afterFrom} ~ ${ba.afterTo} (${ba.after.days}일 데이터, ${latest.slots}슬롯). 자연 매출 = 총 매출 − 광고 전환 매출.`;
    const tiles = [['자연 매출 / 일', fmtWon(b0) + '원', fmtWon(a0) + '원', ba.delta.organic_revenue, '#1baf7a'], ['자연 판매 수 / 일', ba.before.organic_qty.toFixed(1) + '개', ba.after.organic_qty.toFixed(1) + '개', ba.delta.organic_qty, '#1baf7a'], ['총 매출 / 일', fmtWon(ba.before.revenue) + '원', fmtWon(ba.after.revenue) + '원', ba.delta.revenue, '#17202a']];
    $('#tf-kpis').innerHTML = tiles.map(([k, b, a, d, color]) => `<div class="kpi"><div class="k"><span class="dot" style="background:${color}"></span>${k}</div><div class="v num" style="font-size:18px"><span class="sub" style="font-size:13px;font-weight:400">${b} →</span> ${a}</div><div class="d">${fmtDelta(d)} 변화</div></div>`).join('');
  } else {
    $('#tf-headline').textContent = '아직 비교할 데이터가 부족합니다.'; $('#tf-basis').textContent = '트래픽 시작 전후로 판매 데이터가 며칠 쌓이면 자동으로 계산됩니다.'; $('#tf-kpis').innerHTML = '';
  }
  // 일별 차트
  if (e) { const key = $('#tf-metric').value; const days = e.days.slice().sort((x, y) => x.date.localeCompare(y.date)); const unit = key === 'organic_qty' ? '개' : '원';
    barChart($('#tf-chart'), days.map((x) => x.date), days.map((x) => x[key] || 0), { label: $('#tf-metric').selectedOptions[0].textContent, classes: days.map((x) => x.traffic_slots > 0 ? 'on' : 'off'), unit, extra: (i) => `<div class="r"><span>트래픽</span><span>${days[i].traffic_slots > 0 ? days[i].traffic_slots + '슬롯' : '없음'}</span></div>` }); }
  else $('#tf-chart').innerHTML = '<div class="empty sub">선택한 기간에 데이터가 없습니다</div>';
  // 기간별 표 (2번 이상 켰다 껐다 했을 때 의미 있음)
  $('#tf-periods-card').style.display = entries.length > 1 ? '' : 'none';
  let h = '<thead><tr><th class="l">트래픽 기간</th><th>슬롯</th><th>자연 매출/일<div class="sub">전 → 후</div></th><th>자연 판매/일<div class="sub">전 → 후</div></th><th>총 매출/일<div class="sub">전 → 후</div></th><th>판정</th></tr></thead><tbody>';
  for (const t of entries) { const b = beforeAfter(ledAll, name, t); if (!b) continue; const vv = verdictOf(b);
    h += `<tr><td class="l">${t.start} ~ ${t.end || '진행 중'}${t.memo ? `<div class="sub">${esc(t.memo)}</div>` : ''}</td><td class="num">${t.slots}</td><td class="num">${fmtWon(b.before.organic_revenue)} → ${fmtWon(b.after.organic_revenue)} ${fmtDelta(b.delta.organic_revenue)}</td><td class="num">${b.before.organic_qty.toFixed(1)} → ${b.after.organic_qty.toFixed(1)} ${fmtDelta(b.delta.organic_qty)}</td><td class="num">${fmtWon(b.before.revenue)} → ${fmtWon(b.after.revenue)} ${fmtDelta(b.delta.revenue)}</td><td><span class="pill ${vv.cls}">${vv.text}</span></td></tr>`; }
  $('#tf-ba').innerHTML = h + '</tbody>';
}
$('#tf-camp').onchange = renderTrafficDetail; $('#tf-metric').onchange = renderTrafficDetail;

/* ===== 캠페인 표시 설정 (자동 / 항상 / 숨김) ===== */
let campVis = {}; // { 캠페인: 'always' | 'hidden' } (없으면 자동)
async function loadCampVis() { const r = await chrome.storage.local.get('campaignVisibility'); campVis = r.campaignVisibility || {}; }
async function saveCampVis() { await chrome.storage.local.set({ campaignVisibility: campVis }); }
const visOf = (c) => campVis[c] || 'auto';
function campaignStats() {
  const since = addDays(localIso(yday), -29); const last = {}, spend30 = {};
  for (const [date, day] of Object.entries(DATA.ads)) for (const [c, a] of Object.entries(day)) { if (a.spend > 0 && (!last[c] || date > last[c])) last[c] = date; if (date >= since) spend30[c] = (spend30[c] || 0) + (a.spend || 0); }
  for (const [date, day] of Object.entries(DATA.legacy || {})) for (const [c, L] of Object.entries(day)) { if (L.spend_vat > 0 && (!last[c] || date > last[c])) last[c] = date; if (date >= since) spend30[c] = (spend30[c] || 0) + (L.spend || 0); }
  return { last, spend30 };
}
function renderVisPanel() {
  const camps = S.campaigns(DATA); const { last, spend30 } = campaignStats(); const q = ($('#vis-search').value || '').toLowerCase();
  const n = { always: 0, hidden: 0 }; camps.forEach((c) => { if (campVis[c]) n[campVis[c]]++; });
  $('#vis-summary').textContent = `전체 ${camps.length}개 · 항상 ${n.always}개 · 숨김 ${n.hidden}개`;
  const tb = $('#vis-table tbody'); tb.innerHTML = '';
  for (const c of camps) {
    if (q && !c.toLowerCase().includes(q)) continue;
    const tr = document.createElement('tr'); const v = visOf(c);
    tr.innerHTML = `<td class="l">${esc(c)}</td><td class="num sub">${last[c] || '-'}</td><td class="num">${fmtWon(spend30[c] || 0)}</td><td class="l">` +
      ['auto', 'always', 'hidden'].map((m) => `<label class="chk" style="margin-right:8px"><input type="radio" name="vis-${esc(c)}" value="${m}" ${v === m ? 'checked' : ''}> ${m === 'auto' ? '자동' : m === 'always' ? '항상' : '숨김'}</label>`).join('') + '</td>';
    if (v === 'hidden') tr.style.opacity = '.55';
    tr.querySelectorAll('input[type=radio]').forEach((r) => r.onchange = async () => { if (r.value === 'auto') delete campVis[c]; else campVis[c] = r.value; await saveCampVis(); renderVisPanel(); renderLedgerTable(); });
    tb.appendChild(tr);
  }
}
$('#vis-toggle').onclick = () => { const e = $('#vis-panel'); e.style.display = e.style.display === 'none' ? '' : 'none'; if (e.style.display !== 'none') renderVisPanel(); };
$('#vis-search').oninput = () => renderVisPanel();
$('#vis-reset').onclick = async () => { if (confirm('모든 캠페인을 자동 표시로 되돌릴까요?')) { campVis = {}; await saveCampVis(); renderVisPanel(); renderLedgerTable(); } };
$('#vis-hide-old').onclick = async () => { const { spend30 } = campaignStats(); let k = 0; for (const c of S.campaigns(DATA)) if (!(spend30[c] > 0) && campVis[c] !== 'always') { campVis[c] = 'hidden'; k++; } await saveCampVis(); renderVisPanel(); renderLedgerTable(); msg('#lg-warn', ''); alert(`${k}개 캠페인을 숨겼습니다.`); };
$('#lg-show-hidden').onchange = () => renderLedgerTable();
$('#lg-camp').onchange = () => renderLedgerTable();
function stepCamp(n) { const sel = $('#lg-camp'); const i = sel.selectedIndex + n; if (i >= 0 && i < sel.options.length) { sel.selectedIndex = i; renderLedgerTable(); } }
$('#lg-camp-prev').onclick = () => stepCamp(-1); $('#lg-camp-next').onclick = () => stepCamp(1);

/* ===== 광고 장부 (피벗) ===== */
const DEFAULT_METRICS = ['target_roas', 'budget', 'traffic_slots', 'roas', 'spend_vat', 'cpc', 'impressions', 'ctr', 'conversion', 'ad_orders', 'organic_qty', 'returns_cancels', 'actual_qty', 'margin_total', 'profit'];
const QTY_ROWS = new Set(['ad_orders', 'organic_qty', 'gross_qty', 'returns_cancels', 'actual_qty']);
// 판매 수 줄의 뜻 (항목 이름에 마우스를 올리면 보임)
const METRIC_HINT = {
  ad_orders: '광고센터의 전환 판매 수 (취소 전 기준)',
  organic_qty: '총 판매 수 − 광고 전환 판매 수 (광고 아닌 경로로 팔린 수)',
  gross_qty: '취소·반품이 빠지기 전 판매 수. 리포트의 \'총 판매수\' 열',
  returns_cancels: "리포트의 '총 취소된 상품수'. 열이 없으면 광고 전환 판매 수가 실제 판매 수를 넘는 만큼으로 추정",
  actual_qty: "리포트의 '판매량' = 총 판매 수 − 반품·취소 수. 매출·마진은 이 수 기준",
};
const CHANGE_ROWS = { target_roas: (v) => Math.round(v * 100) + '%', budget: (v) => fmtWon(v) + '원', traffic_slots: (v) => (v || 0) + '슬롯' };
let shownMetrics = new Set(DEFAULT_METRICS);
try { const saved = JSON.parse(localStorage.getItem('cc-metrics') || 'null'); if (Array.isArray(saved) && saved.length && saved.includes('returns_cancels') && saved.includes('budget') && saved.includes('traffic_slots') && saved.includes('impressions')) shownMetrics = new Set(saved); } catch { /* 무시 */ }
function renderMetricPicker() {
  $('#metric-picker').innerHTML = METRICS.map(([k, l]) => `<label class="chk"><input type="checkbox" data-m="${k}" ${shownMetrics.has(k) ? 'checked' : ''}> ${l}</label>`).join('') + `<button class="btn sm" id="metric-all">전체</button><button class="btn sm" id="metric-basic">기본</button>`;
  $$('#metric-picker input').forEach((i) => i.onchange = () => { if (i.checked) shownMetrics.add(i.dataset.m); else shownMetrics.delete(i.dataset.m); try { localStorage.setItem('cc-metrics', JSON.stringify([...shownMetrics])); } catch { /* 무시 */ } renderLedgerTable(); });
  $('#metric-all').onclick = () => { shownMetrics = new Set(METRICS.map(([k]) => k)); renderMetricPicker(); renderLedgerTable(); };
  $('#metric-basic').onclick = () => { shownMetrics = new Set(DEFAULT_METRICS); renderMetricPicker(); renderLedgerTable(); };
}
let ledgerCache = null;
async function renderLedger() { renderMetricPicker(); await loadCampVis(); ledgerCache = computeLedger(DATA, range.start, range.end); renderRoasCheck(); renderVisPanel(); renderTrafficPanel(); renderLedgerTable(); renderNoAd(); }
// 광고 없이 팔린 옵션 목록 (마진 입력 유도)
function renderNoAd() {
  const led = ledgerCache; const mineChk = S.brandChecker(DATA); const all0 = led?.noad_options || []; const list = all0.filter((n) => mineChk(n.name, n.product)); const notMine = all0.length - list.length; const names = S.productNames(DATA);
  const noMargin = list.filter((n) => !n.margin).length;
  $('#noad-count').textContent = (list.length ? `— ${list.length}개 · 판매 ${fmtInt(list.reduce((a, n) => a + n.qty, 0))}개${noMargin ? ` · 마진 없음 ${noMargin}개` : ''}` : '— 없음') + (notMine ? ` · 내 브랜드가 아닌 ${notMine}개 숨김` : '');
  const tb = $('#noad-table tbody'); tb.innerHTML = '';
  // 같은 등록상품(또는 같은 옵션 이름)의 옵션이 이미 캠페인에 있으면 그 캠페인을 추천. 반품·리퍼 등급 옵션은 추천하지 않는다
  const sug = S.campaignSuggester(DATA); const resale = S.resaleChecker(DATA); const mOf = S.marginLookup(DATA);
  const recOf = (n) => { if (n.linked) return null; const r = sug({ option_id: n.option_id, option_name: n.name, product: n.product }); if (!r || r.via === '같은 상품명') return null; const why = resale(n.option_id, r.option_id, n.name); if (why) return { ...r, resale: why }; return { ...r, margin: mOf(r.option_id, n.last || led.end) || 0 }; };
  const recs = Object.fromEntries(list.map((n) => [n.option_id, recOf(n)]));
  const linkable = list.filter((n) => recs[n.option_id] && !recs[n.option_id].resale);
  const bulk = $('#noad-bulk');
  bulk.innerHTML = linkable.length ? `<div class="notice" style="margin-bottom:6px">🔗 이 중 <b>${linkable.length}개</b>는 같은 상품의 다른 옵션이 이미 캠페인에 있습니다 (판매 ${fmtInt(linkable.reduce((a, n) => a + n.qty, 0))}개). <button class="btn primary sm" id="noad-link-all">같은 상품의 캠페인으로 한꺼번에 연결</button> <span class="sub">쿠팡 광고에는 넣지 않고 이 장부에서만 그 캠페인 줄에 넣습니다. 마진은 같은 상품 옵션의 마진을 그대로 씁니다(없으면 비워 둠 — 나중에 넣기). 반품·리퍼 등급으로 보이는 옵션은 빼고 연결합니다. 예전 판매까지 모두 반영됩니다.</span></div>` : '';
  const linkOne = (dd, n) => { const r = recs[n.option_id]; S.addLedgerOption(dd, { option_id: n.option_id, campaign: r.campaign, margin: r.margin || null, name: n.name, product: n.product }); };
  const linkAllBtn = $('#noad-link-all');
  if (linkAllBtn) linkAllBtn.onclick = async () => {
    const camps = [...new Set(linkable.map((n) => recs[n.option_id].campaign))];
    if (!confirm(`${linkable.length}개 옵션을 ${camps.length}개 캠페인(${camps.slice(0, 5).join(', ')}${camps.length > 5 ? ' 등' : ''}) 장부에 연결할까요?`)) return;
    const dd = await reload(); for (const n of linkable) linkOne(dd, n); await S.save(dd); await refreshAll(); toast(`${linkable.length}개 옵션을 캠페인 장부에 연결했습니다`);
  };
  for (const n of list.slice(0, 300)) {
    const rec = recs[n.option_id];
    const why = (n.reason === UNMAPPED ? (n.listed ? '캠페인에 연결되지 않은 옵션' : '옵션 목록에 없는 옵션 (윙 판매 등)') : `연결 캠페인 ${esc(n.linked)} 이(가) 광고센터 목록에서 사라짐 (삭제)`)
      + (rec ? (rec.resale ? `<div class="sub">반품·리퍼로 보여 연결 추천 안 함 (${esc(rec.resale)})</div>` : `<div>→ 추천: <b>${esc(rec.campaign)}</b> <span class="sub">(${esc(rec.via)}${rec.margin ? `, 마진 ${fmtWon(rec.margin)}` : ''})</span></div>`) : '');
    const tr = document.createElement('tr'); if (!n.margin) tr.className = 'warnrow';
    tr.innerHTML = `<td class="l num">${esc(n.option_id)}</td><td class="l">${esc(n.product || names[n.option_id] || '')}${n.name ? `<div class="sub">${esc(n.name)}</div>` : ''}</td><td class="l sub">${why}</td><td class="num">${fmtInt(n.qty)}</td><td class="num">${fmtWon(n.revenue)}</td><td class="num ${n.margin ? '' : 'neg'}">${n.margin ? fmtWon(n.margin) : '마진 없음'}</td><td class="num">${n.last.slice(5).replace('-', '/')}</td><td><button class="btn sm ${n.margin ? '' : 'primary'}" data-go="${esc(n.option_id)}" data-listed="${n.listed ? 1 : 0}">${n.listed ? '마진 입력' : '목록에 추가'}</button></td>`;
    if (rec && !rec.resale) { const b2 = document.createElement('button'); b2.className = 'btn sm primary'; b2.textContent = '연결'; b2.title = `${rec.campaign} 장부에 연결`; b2.style.marginRight = '4px'; b2.onclick = async () => { const dd = await reload(); linkOne(dd, n); await S.save(dd); await refreshAll(); toast(`${n.option_id} → ${rec.campaign} 장부에 연결했습니다`); }; const td = tr.lastElementChild; td.prepend(b2); td.querySelector('button[data-go]').classList.remove('primary'); }
    tr.querySelector('button[data-go]').onclick = () => {
      location.hash = '#options'; showPage('options');
      if (n.listed) { $('#opt-camp').value = ''; $('#opt-filter').value = 'all'; $('#opt-search').value = n.option_id; renderOptions(); $('#options-table').scrollIntoView(); }
      else { $('#unlisted-details').open = true; $('#unlisted-search').value = n.option_id; renderUnlisted(); $('#unlisted-details').scrollIntoView(); }
    };
    tb.appendChild(tr);
  }
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest && e.target.closest('[data-kind-ded]'); if (!b) return;
  const name = b.dataset.kindDed; if (!confirm(`'${name}' 을(를) 한 상품의 전용 캠페인으로 볼까요? (모음 캠페인 처리를 하지 않습니다)`)) return;
  const dd = await reload(); dd.campaignKinds = { ...(dd.campaignKinds || {}), [name]: 'dedicated' }; await S.save(dd); await refreshAll(); toast(`${name} → 전용 캠페인으로 봅니다`);
});
function renderLedgerTable() {
  const led = ledgerCache; if (!led) return;
  const hideEmpty = $('#lg-hide-empty').checked, showAction = $('#lg-action').checked;
  const has = new Set(); led.campaigns.forEach((c) => Object.keys(c.days).forEach((d) => has.add(d)));
  let dates = led.dates.filter((d) => !hideEmpty || has.has(d));
  let warn = '';
  if (!has.size) warn += `<div class="notice">이 기간(${led.start}${led.start !== led.end ? ' ~ ' + led.end : ''})에는 아직 저장된 데이터가 없습니다. 어제 데이터는 예약 시각(설정, 기본 13:00) 이후 자동 수집됩니다. 위의 <b>최근 7일</b>이나 <b>최근 30일</b>을 누르면 장부가 보입니다.</div>`;
  if (dates.length > 124) { warn = `<div class="notice">기간이 ${dates.length}일이라 최근 124일만 표시합니다. 더 긴 기간은 위의 기간을 나누어 보거나 CSV 로 내보내세요.</div>`; dates = dates.slice(-124); }
  $('#lg-warn').innerHTML = warn;
  const cols = []; let m = null;
  dates.forEach((d) => { const mk = d.slice(0, 7); if (m && mk !== m) cols.push({ sum: m }); cols.push({ date: d }); m = mk; });
  if (m) cols.push({ sum: m });
  const metrics = led.metrics.filter((x) => shownMetrics.has(x.key));
  let h = '<thead><tr><th class="camp">캠페인</th><th class="lbl">항목</th>' + cols.map((c) => c.date ? `<th>${c.date.slice(5).replace('-', '/')}</th>` : `<th class="sum">${parseInt(c.sum.slice(5))}월 합계</th>`).join('') + '</tr></thead><tbody>';
  // 전체 순이익 = 판매 마진 − 광고비 − 광고 외 지출 (한 줄로). 지출이 있는 날은 툴팁에 내역
  // 전체 줄: 캠페인 순이익 합계 = 판매 마진 − 광고비(부가세 포함). 엑셀 마진계산기와 같은 기준. 광고 외 지출은 장부에서 빼지 않고 대시보드·세후 순마진에서만 반영
  const baseOf = (c) => c.date ? led.total_profit[c.date] : led.month_profit[c.sum];
  h += '<tr class="grand"><td class="camp">전체</td><td class="lbl"><b>전체 순이익</b><div class="sub">판매 마진 − 광고비(부가세 포함) · 광고 외 지출은 대시보드에서만 반영</div></td>' + cols.map((c) => { const v = baseOf(c); return `<td class="total num ${v < 0 ? 'neg' : ''}">${v == null ? '' : fmtWon(v)}</td>`; }).join('') + '</tr>';
  // 전날(광고 데이터가 있는 직전 날) 값과 비교하기 위한 준비
  const prevOf = (c, date) => { let p = null; for (const d of Object.keys(c.days).sort()) { if (d >= date) break; if (c.days[d].has_ads) p = c.days[d]; } return p; };
  const adsOnly = new Set(['target_roas', 'roas', 'budget', 'spend_vat', 'cpc', 'impressions', 'ctr', 'conversion', 'ad_orders', 'ad_revenue']);
  const showHidden = $('#lg-show-hidden').checked;
  const byName = Object.fromEntries(led.campaigns.map((c) => [c.campaign, c]));
  const allCamps = S.sortCampaigns([...new Set([...S.campaigns(DATA), ...led.campaigns.map((c) => c.campaign)])]);   // '(캠페인 없음)'·'(광고 없는 판매)' 줄 포함
  // 캠페인 선택 목록 (표시되는 캠페인만)
  // 자동 표시: 기간 안에 광고비를 썼거나(또는 엑셀 확정값) 판매가 있는 캠페인. 광고를 꺼 둔 캠페인도 판매가 있으면 보이고, 삭제된 캠페인의 판매는 '(광고 없는 판매)' 줄에 들어간다
  const ranIn = (c) => !!c && Object.keys(c.days).some((dd) => dates.includes(dd) && (c.days[dd].spend > 0 || c.days[dd].spend_vat > 0 || c.days[dd].legacy));
  const hasIn = (c) => !!c && Object.keys(c.days).some((dd) => dates.includes(dd));
  const soldIn = (c) => !!c && Object.keys(c.days).some((dd) => dates.includes(dd) && c.days[dd].actual_qty > 0);   // 광고를 꺼도 판매가 있으면 보인다
  const autoShow = (name) => { const c = byName[name]; return name === UNMAPPED || name === ORGANIC ? hasIn(c) : ranIn(c) || soldIn(c); };
  const visibleCamps = allCamps.filter((name) => { const v = visOf(name); if (v === 'hidden' && !showHidden) return false; return v === 'always' || (showHidden ? hasIn(byName[name]) : autoShow(name)); });
  const idleN = allCamps.filter((name) => visOf(name) === 'auto' && !autoShow(name) && hasIn(byName[name])).length;
  if (led.ignored_qty) $('#lg-warn').innerHTML += `<div class="notice sub">기록하지 않기로 한 판매(재판매·리퍼 등) ${fmtInt(led.ignored_qty)}개는 이 기간 장부에서 뺐습니다. 캠페인·옵션 탭 → 팔렸지만 목록에 없는 옵션 → 무시 중인 판매 옵션에서 되돌릴 수 있습니다.</div>`;
  { // 모음(AI) 캠페인 안내: 여기서 팔린 옵션은 전용 캠페인을 만들면 만들기 전 판매까지 전용 캠페인 줄로 옮겨 보인다
    const ca = [...S.catchAllCampaigns(DATA)].filter((n) => byName[n]);
    if (ca.length) {
      $('#lg-warn').innerHTML += `<div class="notice sub">🧺 여러 상품을 함께 광고하는 <b>모음(AI) 캠페인</b>으로 본 것: ${ca.map((n) => `${esc(n)} <button class="btn sm" data-kind-ded="${esc(n)}">전용 캠페인이에요</button>`).join(' · ')} — 여기서 팔리던 옵션은 그 상품의 전용 캠페인을 만들면, 만들기 전 판매까지 전용 캠페인 줄로 옮겨 보입니다 (광고비는 이 줄에 그대로). 마진 없음 알림도 하지 않습니다.</div>`;
    }
  }
  if (idleN && !showHidden) $('#lg-warn').innerHTML += `<div class="notice sub">이 기간에 광고비도 판매도 없는 캠페인 ${idleN}개는 표시하지 않습니다. 보려면 '숨긴 캠페인 보기'를 켜세요.</div>`;
  const sel = $('#lg-camp'); const cur = sel.value;
  sel.innerHTML = '<option value="">전체 (모든 캠페인)</option>' + visibleCamps.map((n) => `<option value="${esc(n)}" ${n === cur ? 'selected' : ''}>${esc(n)}</option>`).join('');
  if (cur && !visibleCamps.includes(cur)) sel.value = '';
  const only = sel.value;
  if (led.legacyCutoff && led.start <= led.legacyCutoff) $('#lg-warn').innerHTML += `<div class="notice" style="background:var(--accent-soft);border-color:#c7dbf7;color:#1c4f8f">${led.legacyCutoff} 까지는 광고비·판매 수·마진·순이익을 엑셀 4번 시트 확정값으로 씁니다 (매출은 판매 리포트에서).</div>`;
  // 광고 전환은 있는데 캠페인에 연결된 옵션이 하나도 없는 캠페인 (예전엔 전환 수가 전부 '반품'으로 보였음)
  const linkedCamps = new Set(DATA.options.map((o) => o.campaign));
  const noLink = new Set(allCamps.filter((n) => n !== UNMAPPED && n !== ORGANIC && !linkedCamps.has(n) && Object.entries(byName[n]?.days || {}).some(([dd, x]) => dates.includes(dd) && x.ad_orders > 0)));
  // 옵션은 연결돼 있는데 이 기간 광고 전환만 있고 판매가 하나도 안 잡힌 캠페인 → 원인 보기
  const sumIn = (n, k) => Object.entries(byName[n]?.days || {}).reduce((a, [dd, x]) => a + (dates.includes(dd) ? x[k] || 0 : 0), 0);
  const noSale = new Set(allCamps.filter((n) => n !== UNMAPPED && n !== ORGANIC && linkedCamps.has(n) && sumIn(n, 'ad_orders') > 0 && sumIn(n, 'actual_qty') === 0));
  for (const name of allCamps) {
    const v = visOf(name); const c = byName[name] || { campaign: name, days: {}, months: {} };
    if (only && name !== only) continue;
    if (v === 'hidden' && !showHidden) continue;
    const hasData = showHidden ? hasIn(c) : autoShow(name);
    if (v !== 'always' && !hasData) continue;
    const rowCount = metrics.length + (showAction ? 1 : 0);
    metrics.forEach((mt, i) => {
      const isProfit = mt.key === 'profit';
      const trNow = i === 0 ? S.trafficStatus(DATA, name, led.end) : null;
      h += `<tr class="${isProfit ? 'profit' : ''}${QTY_ROWS.has(mt.key) ? ' qty' : ''}${mt.key === 'traffic_slots' ? ' traffic' : ''}">` + (i === 0 ? `<td class="camp" rowspan="${rowCount}">${esc(c.campaign)}${v === 'always' ? ' <span class="pill gray">항상</span>' : v === 'hidden' ? ' <span class="pill warn">숨김</span>' : ''}${trNow ? `<div><span class="pill traffic" title="${esc(trNow.memo)}">🚦 ${trNow.slots}슬롯 (${trNow.since.slice(5).replace('-', '/')}~)</span></div>` : ''}${noLink.has(name) ? `<div class="warn-link"><span class="neg">⚠ 연결된 옵션 없음</span> — 광고 전환은 있는데 이 캠페인 옵션의 판매가 안 잡혀 판매·마진이 0입니다 <button class="btn sm" data-led-fetch="${esc(name)}">쿠팡에서 옵션 가져오기</button></div>` : ''}${noSale.has(name) ? `<div class="warn-link"><span class="neg">⚠ 광고 전환 ${fmtInt(sumIn(name, 'ad_orders'))}건인데 판매가 안 잡힘</span> <button class="btn sm" data-led-diag="${esc(name)}">원인 보기</button></div>` : ''}<div><a href="#" class="sub" data-vis="${esc(name)}">${v === 'hidden' ? '다시 보기' : '숨기기'}</a> · <a href="#" class="sub" data-tr="${esc(name)}">트래픽</a></div></td>` : '') + `<td class="lbl"${METRIC_HINT[mt.key] ? ` title="${esc(METRIC_HINT[mt.key])}"` : ''}>${mt.label}</td>`;
      for (const col of cols) {
        const cell = col.date ? c.days[col.date] : c.months[col.sum];
        let cls = col.sum ? 'sum ' : '';
        if (!cell || (col.sum && mt.key === 'target_roas')) { h += `<td class="${cls}"></td>`; continue; }
        const v = cell[mt.key];
        if (mt.key === 'traffic_slots') { const on = v > 0; let t = ''; if (col.date && on) { const p = prevOf(c, col.date); const pv = p ? (p.traffic_slots || 0) : 0; if (pv !== v) { cls += ' chg'; t = `전일 ${pv}슬롯 → ${v}슬롯`; } } h += `<td class="${cls} num ${on ? 'on' : ''}" ${t ? `title="${esc(t)}"` : ''}>${on ? v : ''}</td>`; continue; }
        if (isProfit) cls += v < 0 ? 'neg' : 'pos';
        if (col.date && cell.unmapped_qty > 0 && (mt.key === 'margin_total' || isProfit)) cls += ' flag';
        const blank = adsOnly.has(mt.key) && (col.date ? !cell.has_ads : !cell.spend && !cell.impressions);
        let title = '', extra = '';
        if (col.date && cell.has_ads && CHANGE_ROWS[mt.key]) {
          const p = prevOf(c, col.date);
          if (p && Math.abs((p[mt.key] || 0) - (v || 0)) > 1e-9) { cls += ' chg'; title = `전일 ${CHANGE_ROWS[mt.key](p[mt.key] || 0)} → ${CHANGE_ROWS[mt.key](v || 0)}`; }
          if (mt.key === 'target_roas' && cell.action) { extra = ` <span class="memo" title="${esc(cell.action)}">📝</span>`; title = (title ? title + ' · ' : '') + '메모: ' + cell.action; }
        }
        // 반품·취소 수는 빠져나간 수이므로 앞에 - 를 붙여 보여준다 (저장된 값은 그대로 양수)
        const shown = mt.key === 'returns_cancels' && v > 0 ? '-' + fmtInt(v) : fmt[mt.fmt](v);
        if (mt.key === 'returns_cancels' && v > 0) cls += ' neg';
        h += `<td class="${cls} num" ${title ? `title="${esc(title)}"` : ''}>${blank ? '' : shown}${extra}</td>`;
      }
      h += '</tr>';
    });
    if (showAction) h += '<tr class="action"><td class="lbl">ACTION 메모</td>' + cols.map((col) => col.date ? `<td class="l memo-cell" title="${esc(c.days[col.date]?.action || '')}">${esc(c.days[col.date]?.action || '')}</td>` : '<td class="sum"></td>').join('') + '</tr>';
  }
  $('#lg-table').innerHTML = h + '</tbody>';
  // 날짜 머리글 바로 아래에 '전체 순이익' 줄을 고정 (아래로 내려도 그날 이익과 날짜가 보이게)
  { const th = $('#lg-table thead'); let top = th ? th.getBoundingClientRect().height : 0; for (const tr of $$('#lg-table tr.grand')) { tr.querySelectorAll('td').forEach((td) => td.style.top = top + 'px'); top += tr.getBoundingClientRect().height; } }
  syncLedgerScroll(true);
  $$('#lg-table a[data-vis]').forEach((a) => a.onclick = async (ev) => { ev.preventDefault(); const c = a.dataset.vis; if (visOf(c) === 'hidden') delete campVis[c]; else campVis[c] = 'hidden'; await saveCampVis(); renderVisPanel(); renderLedgerTable(); });
  $$('#lg-table button[data-led-diag]').forEach((b) => b.onclick = () => showSalesDiag(b.dataset.ledDiag, dates[0], dates[dates.length - 1]));
  $$('#lg-table button[data-led-fetch]').forEach((b) => b.onclick = async () => { b.disabled = true; b.textContent = '광고센터에서 읽는 중… (1분쯤)'; const camp = b.dataset.ledFetch; await fetchCampOpts([camp]); await reload(); renderLedgerTable(); if (!DATA.options.some((o) => o.campaign === camp)) toast(`${camp}: 옵션을 바로 넣지 못했습니다. 캠페인 · 옵션 탭 위쪽의 확인 상자(또는 실패 이유)를 봐 주세요`, 'err'); else toast(`${camp}: 옵션을 연결했습니다. 판매·마진이 다시 계산됐습니다`); });
  $$('#lg-table a[data-tr]').forEach((a) => a.onclick = (ev) => { ev.preventDefault(); $('#tr-details').open = true; $('#tr-camp').value = a.dataset.tr; renderTrafficPanel(); $('#tr-panel').scrollIntoView({ block: 'nearest' }); $('#tr-start').focus(); });
}

// 캠페인 줄에 판매가 안 잡히는 원인: 연결된 옵션 / 이 캠페인이 광고한 옵션 / 같은 상품으로 팔린 옵션이 각각 어디(어느 줄)로 들어갔는지
function showSalesDiag(camp, start, end) {
  const led = ledgerCache; const rows = S.campaignSalesDiag(DATA, camp, start, end, led?.attribution || {});
  const facts = S.optionFacts(DATA); const mOf = S.marginLookup(DATA);
  const mine = rows.filter((r) => r.linked === camp);
  const marginFor = (oid) => { const pid = facts[oid]?.product_id; const sib = mine.find((r) => pid && facts[r.option_id]?.product_id === pid && mOf(r.option_id, end)); return sib ? mOf(sib.option_id, end) : null; };
  const resale = S.resaleChecker(DATA);
  const wentTxt = (w) => Object.entries(w).map(([c, q]) => `${esc(c)} ${fmtInt(q)}개`).join(', ') || '<span class="sub">없음</span>';
  const tip = !rows.some((r) => r.sold) ? '이 캠페인 옵션과 같은 상품의 판매가 이 기간 판매 데이터에 하나도 없습니다. 판매 리포트가 빠졌거나(날짜를 정해 가져오기), 광고센터 옵션ID 와 판매 옵션ID 가 다른 경우입니다.'
    : rows.some((r) => r.linked === camp && r.sold && !r.went[camp]) ? '연결된 옵션의 판매가 다른 캠페인 줄로 들어갔습니다(그날 다른 캠페인이 같은 옵션을 광고). 그 캠페인이 여러 상품을 함께 돌리는 모음(AI) 캠페인이면 장부 위쪽 안내에서 지정하세요.'
    : '팔린 옵션이 이 캠페인에 연결돼 있지 않습니다. 아래 [이 캠페인에 연결] 을 누르면 예전 판매까지 이 줄에 들어갑니다.';
  let h = `<div class="notice" id="lg-diag"><div class="row"><b>🔎 ${esc(camp)} — 판매가 안 잡히는 원인 (${start} ~ ${end})</b><span class="grow"></span><button class="btn sm" id="lg-diag-close">닫기</button></div><p class="sub" style="margin:4px 0">${tip}</p>`;
  h += `<div class="tablewrap" style="max-height:320px"><table><thead><tr><th class="l">옵션ID</th><th class="l">옵션명</th><th class="l">지금 연결</th><th>이 캠페인 광고 전환</th><th>기간 판매</th><th class="l">장부에서 들어간 줄</th><th></th></tr></thead><tbody>`;
  for (const r of rows) {
    const why = r.linked !== camp ? resale(r.option_id, null, r.name) : '';
    h += `<tr><td class="l num">${esc(r.option_id)}</td><td class="l">${esc(r.name)}${r.sameProduct ? ' <span class="pill gray">같은 상품</span>' : ''}${r.advertised ? ' <span class="pill">광고함</span>' : ''}</td><td class="l">${r.linked ? esc(r.linked) : '<span class="neg">연결 없음</span>'}</td><td class="num">${fmtInt(r.conv)}</td><td class="num">${fmtInt(r.sold)}</td><td class="l">${wentTxt(r.went)}</td><td>${r.linked !== camp && r.sold && !r.mine ? '<span class="sub">내 브랜드 아님</span>' : r.linked !== camp && r.sold ? (why ? `<span class="sub">반품·리퍼로 보임</span>` : `<button class="btn sm primary" data-diag-link="${esc(r.option_id)}">이 캠페인에 연결</button>`) : ''}</td></tr>`;
  }
  h += '</tbody></table></div></div>';
  const old = $('#lg-diag'); if (old) old.remove();
  $('#lg-warn').insertAdjacentHTML('afterbegin', h); $('#lg-diag').scrollIntoView({ block: 'center' });
  $('#lg-diag-close').onclick = () => $('#lg-diag').remove();
  $$('#lg-diag button[data-diag-link]').forEach((b) => b.onclick = async () => {
    const oid = b.dataset.diagLink; const r = rows.find((x) => x.option_id === oid); const dd = await reload();
    S.addLedgerOption(dd, { option_id: oid, campaign: camp, margin: marginFor(oid), name: r?.name || '' }); await S.save(dd); await refreshAll();
    toast(`${oid} → ${camp} 장부에 연결했습니다${marginFor(oid) ? '' : ' (마진은 캠페인 · 옵션 탭에서 넣어 주세요)'}`); showSalesDiag(camp, start, end);
  });
}

/* ===== 로켓그로스 재고 ===== */
async function renderInventory() {
  const { invUrl = '' } = await chrome.storage.sync.get('invUrl'); if (document.activeElement !== $('#inv-url')) $('#inv-url').value = invUrl;
  const f = INV.inventoryForecast(DATA, localIso(today), { showMissing: $('#inv-show-missing').checked }); const st = f.settings;
  for (const [id, k] of [['#inv-lead', 'leadDays'], ['#inv-cover', 'coverDays'], ['#inv-safety', 'safetyDays'], ['#inv-alert', 'alertDays']]) if (document.activeElement !== $(id)) $(id).value = st[k];
  if (document.activeElement !== $('#inv-keep')) $('#inv-keep').value = st.inboundKeepDays || 14;
  $('#inv-use-inbound').checked = st.useInbound !== false; $('#inv-th-inbound').innerHTML = st.useInbound !== false ? '입고 예정' : '입고 예정<br><span class="sub">(빼지 않음)</span>';
  const meta = DATA.inventoryMeta?.date === f.asOf ? DATA.inventoryMeta : null;
  const a = meta?.api; const notDone = a && a.items && (a.reason || a.err || (a.total && a.total > a.items) || (!a.added && a.requests <= 1 && !a.total));
  const apiTxt = a ? (a.items ? ` · 서버 데이터 ${a.items}개${a.mode ? ` [${a.mode} ${a.requests}번${a.stop ? ' · ' + a.stop : ''}]` : ''}${a.total ? ` (서버가 말한 전체 ${a.total}개${a.total > a.items ? ' — 덜 읽음' : ''})` : ''}${notDone ? ` · 더 불러오기: ${a.reason || a.err || a.stop || '안 됨'}${a.mode ? ` [${a.mode}]` : ''} (요청 칸: ${(a.keys || '-').slice(0, 120)} / 응답 칸: ${(a.topKeys || '-').slice(0, 80)})` : ''}` : ` · 서버 데이터 못 읽음 (${a.why})`) : '';
  $('#inv-asof').textContent = f.asOf ? `${f.asOf} 기준${meta?.source === 'api' ? ` · 쿠팡 Open API ${meta.saved}개 옵션${meta.resale ? ` (반품·중고 등 등록 상품에 없는 옵션 ${meta.resale}개 뺌)` : ''}` : meta ? ` · 윙 화면 ${meta.screenRows}줄 ${meta.pages}쪽${apiTxt}${meta.excel ? ` + 엑셀 ${meta.excel}개` : ''}` : ''}` : '아직 재고를 읽지 않았습니다';
  const sortBy = $('#inv-sort').value || 'asc';
  const mine0 = S.brandCheckerLoose(DATA); const onlyMine = $('#inv-only-mine').checked; const mine = (...n) => !onlyMine || mine0(...n);
  const q = ($('#inv-search').value || '').trim().toLowerCase(); const onlyLow = $('#inv-only-low').checked; const sf = $('#inv-season-filter').value;
  const hidBrand = onlyMine ? f.rows.filter((x) => !mine0(x.option_name, x.product_name, x.group_name)).length : 0;
  const deadOpt = (x) => x.level === 'idle' && !(x.stock > 0); const liveKeys = new Set(f.rows.filter((x) => !deadOpt(x)).map((x) => x.key));
  const hideDead = (x) => onlyLow && !q && deadOpt(x) && !liveKeys.has(x.key);   // 안 팔리고 재고 없는 '상품'만 숨김 — 보이는 상품은 옵션을 모두 (검색하면 숨긴 것도)
  const hidIdle = f.rows.filter(hideDead).length;
  const rows = f.rows.filter((x) => (q || mine(x.option_name, x.product_name, x.group_name)) && (!q || `${x.option_id} ${x.product_id} ${x.product_name} ${x.option_name} ${x.group_name} ${x.label}`.toLowerCase().includes(q)) && !hideDead(x) && (!sf || (sf === 'none' ? !x.seasonType : x.seasonType === sf)));
  const LV = { out: ['품절', 'neg'], danger: ['위험', 'neg'], warn: ['주의', 'warn'], unknown: ['재고 미확인', 'gray'], ok: ['여유', 'pos'], idle: ['판매 없음', 'sub'] };
  const nLow = rows.filter((x) => ['out', 'danger', 'warn'].includes(x.level)).length; const nMiss = rows.filter((x) => x.missing).length;
  const nProd = new Set(rows.map((x) => x.key)).size; const inv0 = Object.keys((DATA.inventory || {})[f.asOf] || {}).length;
  $('#inv-count').textContent = f.asOf ? `윙에서 읽은 옵션 ${inv0}개 · 보이는 상품 ${nProd}개 / 옵션 ${rows.length}개 · 부족·품절 ${nLow}개${nMiss ? ` · 재고 미확인 ${nMiss}개` : ''}${hidBrand ? ` · 다른 브랜드라 숨김 ${hidBrand}개` : ''}${hidIdle ? ` · 판매·재고 없어 숨김 ${hidIdle}개` : ''}` : '';
  const one = (v) => (v >= 10 ? Math.round(v) : v.toFixed(1));
  const pill = (lv) => { const [t, c] = LV[lv]; return `<span class="pill ${c === 'pos' ? '' : 'gray'}" style="${c === 'neg' ? 'background:#fde2e1;color:#b42318' : c === 'warn' ? 'background:#fff3c4;color:#6b4a00' : ''}">${t}</span>`; };
  const seasonBadge = (x) => x.seasonType === 'season' ? `<span class="pill" style="background:#fde8f1;color:#a3195b">시즌${x.seasonEnd ? ` ~${x.seasonEnd.slice(5).replace('-', '/')}` : ''}</span>` : x.seasonType === 'year' ? '<span class="pill" style="background:#e6f4ea;color:#1e6b34">비시즌</span>' : '<span class="pill gray">구분 없음</span>';
  const cells = (x) => `<td class="num">${x.missing ? '<span class="sub" title="윙 재고 화면에서 이 옵션을 못 읽었습니다 (품절이라 목록에 없거나 다음 쪽)">?</span>' : `<b>${fmtInt(x.stock)}</b>`}</td><td class="num">${x.options ? (x.inboundUsed ? fmtInt(x.inboundUsed) : '') : `<input type="number" class="tiny" min="0" data-inv-in="${esc(x.option_id)}" value="${x.inboundMine || ''}" placeholder="${x.inboundSrc === 'ship' ? fmtInt(x.inboundUsed) : x.inbound ? fmtInt(x.inbound) : '0'}" title="입고 예정 수량 (비우면 윙 값${x.inbound ? ' ' + fmtInt(x.inbound) + '개' : ''} 사용)">${x.inboundSrc === 'ship' && !x.inboundMine ? `<div class="sub" style="font-size:11px" title="${esc((x.ship.per || []).map((q) => `${q.date} 출항 ${q.qty}개 중 ${q.got}개 받음`).join(' / '))} (받은 수량 = 재고 증가 + 그 사이 판매로 추정)">배송분 ${(x.ship.per || []).map((q) => q.date.slice(5).replace('-', '/')).join('·')} · 보냄 ${fmtInt(x.ship.shipped)} · 받음 ~${fmtInt(x.ship.received)}</div>` : ''}${x.inboundMine ? `<div class="sub" style="font-size:11px">${x.inboundMineDate ? x.inboundMineDate.slice(5).replace('-', '/') : ''} ${esc(x.inboundMineSrc === '직접' ? '입력' : '출고리스트')}${x.inbound ? ` · 윙 ${fmtInt(x.inbound)}` : ''}</div>` : x.inboundMineExpired ? `<div class="sub" style="font-size:11px" title="유지 기간이 지나 빼지 않습니다">${x.inboundMineQty}개 · 기간 지남</div>` : x.inbound ? `<div class="sub" style="font-size:11px">윙 값${st.useInbound !== false ? '' : ' (빼지 않음)'}</div>` : ''}`}</td><td class="num">${x.options ? (x.ordered ? fmtInt(x.ordered) : '') : `<input type="number" class="tiny" min="0" data-inv-ord="${esc(x.option_id)}" value="${x.ordered || ''}" placeholder="0" title="공장에 주문해 둔 수량 (넣은 날부터 입고 소요일 + 3일까지 발주 추천에서 뺌)">${x.ordered && x.orderEta ? `<div class="sub" style="font-size:11px">${x.orderDate.slice(5).replace('-', '/')} 주문 · ${x.orderEta.slice(5).replace('-', '/')} 도착 예정</div>` : x.orderExpired ? `<div class="sub" style="font-size:11px" title="도착 예정일이 지나 빼지 않습니다. 아직 안 왔으면 다시 넣으세요">${x.orderQty}개 · ${x.orderEta.slice(5).replace('-', '/')} 지남</div>` : ''}`}</td><td class="num">${x.rate ? `${one(x.r7)} / ${one(x.r30)}` : '-'}</td><td class="num ${['out', 'danger'].includes(x.level) ? 'neg' : ''}">${x.missing ? '' : x.rate ? (x.stock <= 0 ? '0' : Math.floor(x.daysLeft) + '일') : '-'}</td><td class="num">${x.stockoutDate ? x.stockoutDate.slice(5).replace('-', '/') : ''}</td><td class="num">${x.seasonOver ? '<span class="sub">시즌 끝</span>' : x.reorder ? `<b>${fmtInt(x.reorder)}개</b>` : ''}${x.reorderIfOut ? `<div class="sub" style="font-size:11px">품절이면 ${fmtInt(x.reorderIfOut)}개</div>` : ''}</td>`;
  const optRow = (x, sub) => `<tr${sub ? ' class="inv-opt"' : ''}><td class="l">${pill(x.level)}</td><td class="l num">${esc(x.option_id)}</td><td class="l">${sub ? `<span class="sub">${esc(x.label)}</span>${x.outGuess ? ' <span class="sub" style="font-size:11px" title="최근 로켓그로스로 하루 1개 이상 팔렸는데 윙 재고 목록에 없어 품절로 봅니다 (윙은 품절 옵션을 목록에서 뺌)">· 윙 목록에 없음(품절로 봄)</span>' : ''}${x.inv_option_id ? ` <span class="sub" style="font-size:11px" title="윙 재고 화면에는 다른 옵션ID(${esc(x.inv_option_id)})로 나와 이름으로 맞춤">≈</span>` : ''}` : `${esc(x.group_name || x.product_name)} ${seasonBadge(x)}<div class="sub">${esc(x.label)}</div>`}</td>${cells(x)}</tr>`;
  let html = '';
  if ($('#inv-group').checked) {
    for (const g of INV.sortInventory(INV.groupByProduct(rows), sortBy, (g) => g.product_name).slice(0, 300)) {
      const ps = g.ps || {}; const k = esc(g.key); const stype = INV.seasonTypeOf(ps);
      html += `<tr class="inv-prod"><td class="l">${pill(g.level)}</td><td class="l sub"><label class="chk" title="위 '등록상품ID로 일괄' 에 함께 적용${g.product_ids.length > 1 ? ' · 등록상품ID: ' + esc(g.product_ids.join(', ')) : ''}"><input type="checkbox" data-inv-pick="${k}"> ${g.product_ids.length > 1 ? `등록상품ID ${g.product_ids.length}개` : esc(g.product_id || '')}</label></td><td class="l"><b>${esc(g.product_name)}</b> ${seasonBadge(g)} <span class="sub">옵션 ${g.options.length}개${g.missingCount ? ` (재고 미확인 ${g.missingCount}개)` : ''}</span>
        <div class="row" style="margin-top:4px;gap:4px"><select data-inv-stype="${k}"><option value="" ${!stype ? 'selected' : ''}>구분 없음</option><option value="season" ${stype === 'season' ? 'selected' : ''}>시즌 상품</option><option value="year" ${stype === 'year' ? 'selected' : ''}>비시즌(연중)</option></select><span class="sub">입고 소요</span><input type="number" class="tiny" data-inv-lead="${k}" min="0" max="180" placeholder="${st.leadDays}" value="${ps.leadDays ?? ''}"><span class="sub">일 · 시즌 종료</span><input type="date" data-inv-season="${k}" value="${esc(ps.seasonEnd || '')}" style="width:140px" ${stype === 'year' ? 'disabled' : ''}><button class="btn sm" data-inv-psave="${k}">저장</button></div></td>${cells(g)}</tr>`;
      html += INV.sortInventory(g.options, sortBy, (x) => x.label).map((x) => optRow(x, true)).join('');
    }
  } else html = INV.sortInventory(rows, sortBy, (x) => `${x.group_name || x.product_name} ${x.label}`).slice(0, 600).map((x) => optRow(x, false)).join('');
  $('#inv-table tbody').innerHTML = html;
  // Open API 로 읽을 때 뺀 옵션 (등록 상품 목록에 없음 = 반품·중고 재판매 등) — 새 상품이 잘못 빠졌으면 '새 상품임'
  { const rs = DATA.invResale; const items = rs?.at === f.asOf ? rs.items || [] : [];
    $('#inv-resale').innerHTML = items.length ? `<details><summary class="sub">재고에서 뺀 옵션 ${items.length}개 (등록 상품 목록에 없음 — 반품·중고 재판매 등, 재고 ${fmtInt(rs.stock || 0)}개). 새 상품이 잘못 빠졌으면 '새 상품임' 을 누르세요</summary><table class="tbl" style="font-size:12.5px;margin-top:4px"><thead><tr><th class="l">옵션ID</th><th class="l">이름 (판매 기록)</th><th>재고</th><th>최근 30일 판매</th><th></th></tr></thead><tbody>${INV.sortInventory(items, 'asc', (x) => `${x.product_name} ${x.option_name}`).map((x) => `<tr><td class="l num">${esc(x.option_id)}</td><td class="l">${esc([x.product_name, x.option_name].filter(Boolean).join(' · ') || '(이름 모름)')}</td><td class="num">${fmtInt(x.stock || 0)}</td><td class="num">${x.sales30 ?? ''}</td><td><button class="btn sm" data-inv-keep="${esc(x.option_id)}">새 상품임</button></td></tr>`).join('')}</tbody></table></details>` : '';
    $$('#inv-resale [data-inv-keep]').forEach((b) => b.onclick = async () => {
      const dd = await reload(); const oid = b.dataset.invKeep; dd.invResaleKeep = [...new Set([...(dd.invResaleKeep || []), oid])];
      const it = (dd.invResale?.items || []).find((x) => x.option_id === oid); if (it && dd.invResale.at) { S.setInventory(dd, dd.invResale.at, [it], { merge: true }); dd.invResale.items = dd.invResale.items.filter((x) => x.option_id !== oid); dd.invResale.ids = (dd.invResale.ids || []).filter((x) => x !== oid); }
      await S.save(dd); await reload(); renderFoot(); renderInventory(); msg('#inv-msg', `${oid} 은 앞으로 재고에 넣습니다`, 'ok');
    }); }
  // 배송분 목록 (출항일마다): 보낸 수량 · 받은 수량(재고 증가 + 그 사이 판매로 추정) · 남은 수량
  { const ff = INV.inventoryForecast(DATA, localIso(today), { showMissing: true }); const list = INV.shipmentSummary(DATA, ff.rows, ff.shipPending);
    $('#inv-ship-list').innerHTML = list.length ? `<table class="tbl" style="font-size:12.5px"><thead><tr><th class="l">출항일</th><th class="l">출고리스트</th><th>옵션</th><th>보낸 수량</th><th>받은 수량(추정)</th><th>남은 입고 예정</th><th class="l">상태</th><th></th></tr></thead><tbody>${list.slice(0, 30).map((x) => `<tr><td class="l">${esc(x.date)}</td><td class="l sub">${esc(x.name)}</td><td class="num">${x.options}</td><td class="num">${fmtInt(x.qty)}</td><td class="num">${x.got == null ? '' : fmtInt(x.got)}</td><td class="num"><b>${x.left == null ? '' : fmtInt(x.left)}</b></td><td class="l sub">${!x.active ? '기간 지나 빼지 않음' : x.left <= 0 ? '입고 끝 (추정)' : x.got > 0 ? '일부 입고' : '오는 중'}${x.pending?.length ? ` · <a href="#" data-ship-link="${esc(x.id)}" title="${esc(x.pending.map((q) => `${q.label} ${q.qty}개`).join('\n'))}">옵션 연결 대기 ${x.pending.length}줄 — 직접 연결</a>` : ''}</td><td><button class="btn sm" data-ship-del="${esc(x.id)}">지우기</button></td></tr>`).join('')}</tbody></table>` : '';
    // 직접 연결: 못 찾은 줄마다 같은 상품의 옵션 중 고르기
    $$('#inv-ship-list a[data-ship-link]').forEach((a) => a.onclick = (ev) => {
      ev.preventDefault(); const sh = list.find((y) => y.id === a.dataset.shipLink); if (!sh) return;
      const nk = (v) => String(v || '').replace(/[\s,·_()\[\]\-/]/g, '').toLowerCase();
      const all = ff.rows.slice().sort((p, q) => INV.nameCompare(`${p.group_name} ${p.label}`, `${q.group_name} ${q.label}`));
      const box = document.createElement('div'); box.className = 'card'; box.style.margin = '6px 0';
      box.innerHTML = `<b>옵션 직접 연결</b> <span class="sub">— ${esc(sh.date)} 배송분. 한 번 연결하면 바코드를 기억해 다음 출고리스트부터 자동으로 찾습니다</span>` + sh.pending.map((q, i) => {
        const same = all.filter((r) => { const g = nk(r.group_name), pg = nk(q.pname); return g && pg && (g.includes(pg) || pg.includes(g)); }); const cands = same.length ? same : all;
        return `<div class="row" style="margin-top:6px;gap:6px"><span style="min-width:340px">${esc(q.oname || q.label)} <span class="sub">${fmtInt(q.qty)}개${q.barcode ? ' · 바코드 ' + esc(q.barcode) : ''}</span></span><select data-link-i="${i}" style="max-width:420px"><option value="">(옵션 고르기)</option>${cands.map((r) => `<option value="${esc(r.option_id)}">${esc(r.label)} · ${esc(r.option_id)}${same.length ? '' : ' · ' + esc((r.group_name || '').slice(0, 20))}</option>`).join('')}</select></div>`;
      }).join('') + `<div class="row" style="margin-top:8px"><button class="btn primary sm" data-link-save>연결 저장</button><button class="btn sm" data-link-close>닫기</button></div>`;
      a.closest('table').after(box);
      box.querySelector('[data-link-close]').onclick = () => box.remove();
      box.querySelector('[data-link-save]').onclick = async () => {
        const dd = await reload(); let n = 0;
        for (const sel of box.querySelectorAll('select[data-link-i]')) if (sel.value) { S.linkShipLine(dd, sh.pending[Number(sel.dataset.linkI)], sel.value); n++; }
        await S.save(dd); await reload(); renderInventory(); msg('#inv-msg', n ? `${n}줄을 옵션에 연결했습니다 (다음 출고리스트부터 자동)` : '고른 옵션이 없습니다', n ? 'ok' : 'err');
      };
    });
    $$('#inv-ship-list button[data-ship-del]').forEach((b) => b.onclick = async () => { if (!confirm('이 배송분을 지울까요?')) return; const dd = await reload(); S.removeInvShipment(dd, b.dataset.shipDel); await S.save(dd); await reload(); renderInventory(); }); }
  const field = (attr, key) => $(`#inv-table [${attr}="${CSS.escape(key)}"]`);
  $$('#inv-table input[data-inv-in]').forEach((inp) => inp.onchange = async () => { const dd = await reload(); const n = S.setInvInbound(dd, inp.dataset.invIn, inp.value, localIso(today), '직접'); await S.save(dd); await reload(); renderInventory(); msg('#inv-msg', n ? `입고 예정 ${n}개를 넣었습니다` : '입고 예정을 지웠습니다 (윙 값 사용)', 'ok'); });
  $$('#inv-table input[data-inv-ord]').forEach((inp) => inp.onchange = async () => { const dd = await reload(); const n = S.setInvOrder(dd, inp.dataset.invOrd, inp.value, localIso(today)); await S.save(dd); await reload(); renderInventory(); msg('#inv-msg', n ? `주문해 둔 수량 ${n}개를 넣었습니다 (발주 추천에서 뺌)` : '주문해 둔 수량을 지웠습니다', 'ok'); });
  $$('#inv-table select[data-inv-stype]').forEach((sel) => sel.onchange = () => { const e = field('data-inv-season', sel.dataset.invStype); if (e) e.disabled = sel.value === 'year'; });
  $$('#inv-table button[data-inv-psave]').forEach((b) => b.onclick = async () => {
    const key = b.dataset.invPsave; const lead = field('data-inv-lead', key).value.trim(); const season = field('data-inv-stype', key).value; let end = field('data-inv-season', key).value;
    if (season === 'year') end = ''; const s2 = season || (end ? 'season' : '');
    const dd = await reload(); S.setInvProduct(dd, key, { leadDays: lead, seasonEnd: end, season: s2 }); await S.save(dd); await reload(); renderInventory(); msg('#inv-msg', '상품 설정을 저장했습니다 (그 상품의 모든 옵션에 적용)', 'ok');
  });
}
$('#inv-bulk-go').onclick = async () => {
  const typed = ($('#inv-bulk-ids').value || '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  const picked = $$('#inv-table input[data-inv-pick]').filter((x) => x.checked).map((x) => x.dataset.invPick);
  const ids = [...new Set([...typed, ...picked])];
  const sv = $('#inv-bulk-season').value, end = $('#inv-bulk-end').value, lead = $('#inv-bulk-lead').value.trim();
  const patch = {};
  if (sv === 'season' || sv === 'year') patch.season = sv; else if (sv === 'none') { patch.season = ''; patch.seasonEnd = ''; }
  if (end) patch.seasonEnd = end; if (sv === 'year') patch.seasonEnd = '';
  if (lead !== '') patch.leadDays = Number(lead);
  if (!Object.keys(patch).length) { msg('#inv-msg', '구분·시즌 종료일·입고 소요일 중 하나는 넣으세요', 'err'); return; }
  try {
    // 넣은 등록상품ID(또는 옵션ID) → 그 상품 묶음 (옵션마다 등록상품ID 가 달라도 같은 상품이면 함께)
    const fr = INV.inventoryForecast(DATA, localIso(today), { showMissing: $('#inv-show-missing').checked }).rows; const keys = new Set(picked); const unknown = [];
    for (const id of typed) { const hit = fr.filter((x) => x.product_id === id || x.option_id === id || x.key === id); if (hit.length) hit.forEach((x) => keys.add(x.key)); else { unknown.push(id); keys.add(id); } }
    const base = Object.fromEntries(fr.map((x) => [x.key, x.ps || {}]));
    const dd = await reload(); const n = S.setInvProducts(dd, [...keys], patch, { base }); await S.save(dd); await reload(); renderInventory();
    msg('#inv-msg', `상품 ${n}개의 모든 옵션에 적용했습니다${unknown.length ? ` (재고 목록에 아직 없는 ID: ${unknown.slice(0, 5).join(', ')}${unknown.length > 5 ? ' 등' : ''})` : ''}`, 'ok');
    $('#inv-bulk-ids').value = '';
  } catch (e) { msg('#inv-msg', e.message, 'err'); }
};
$('#inv-season-filter').onchange = () => renderInventory();
// 입고 예정: 출고리스트 올리기 / 목록 받기 / 모두 지우기 / 유지 기간
$('#inv-ship-file').onchange = async (ev) => {
  const files = [...ev.target.files]; ev.target.value = ''; if (!files.length) return;
  const day = localIso(today); const notes = []; let anyErr = false;
  try {
    const rowsAll = INV.inventoryForecast(DATA, day, { showMissing: true }).rows;
    const dd = await reload(); if ($('#inv-ship-replace').checked) S.clearInvInbound(dd);
    // 바코드 목록(윙 가격/재고 엑셀)을 먼저 처리해야 같이 고른 출고리스트가 바코드로 맞는다
    const bufs = await Promise.all(files.map((f) => f.arrayBuffer())); const isBL = await Promise.all(bufs.map((b, i) => fileSheetsRecords(b, files[i].name, ['바코드']).then((sh) => sh.some((x) => INV.isBarcodeList(Object.keys(x.records[0] || {})))).catch(() => false)));
    const order = files.map((f, i) => i).sort((x, y) => Number(isBL[y]) - Number(isBL[x]));
    for (const fi of order) {
      const fl = files[fi];
      try {
        const buf = bufs[fi];
        // 윙 '가격/재고 일괄변경' 엑셀이면: 바코드 목록으로 저장 (출고리스트 바코드 → 옵션ID 를 정확히)
        const bsheets = await fileSheetsRecords(buf, fl.name, ['바코드']).catch(() => []);
        const bl = bsheets.find((sh) => INV.isBarcodeList(Object.keys(sh.records[0] || {})));
        if (bl) {
          const r0 = INV.parseBarcodeList(bl.records); const n = Object.keys(r0.map).length; if (!n) throw new Error('바코드가 있는 옵션이 없습니다');
          dd.invBarcodes = { ...(dd.invBarcodes || {}), ...r0.map }; dd.invOptionNames = { ...(dd.invOptionNames || {}), ...r0.names };
          notes.push(`바코드 목록 '${fl.name}': 옵션 ${fmtInt(n)}개의 바코드를 저장했습니다 (출고리스트를 바코드로 정확히 찾음 · 이미 올린 출고리스트도 다시 올리면 바코드로 다시 맞춤)`); continue;
        }
        const sheets = await fileSheetsRecords(buf, fl.name, ['수량']);
        if (!sheets.length) throw new Error('수량 칸이 있는 표가 없습니다');
        // 시트마다 읽어 보고 옵션을 가장 많이 찾은 시트 (출고리스트의 '세부 리스트' 같은 시트)
        const best = sheets.map((sh) => ({ sh, r: INV.parseShipment(sh.records, rowsAll, dd.invBarcodes || {}) })).sort((a, b) => b.r.rows.length - a.r.rows.length || a.r.unmatched.length - b.r.unmatched.length)[0];
        const r = best.r; if (r.how.error) throw new Error(r.how.error);
        if (!r.rows.length) throw new Error(`옵션을 하나도 찾지 못했습니다${r.unmatched.length ? ` — 예: ${r.unmatched.slice(0, 3).map((u) => u.label).join(' / ')}` : ''}`);
        const date = INV.dateFromShipName(fl.name, day) || $('#inv-ship-date').value || day;
        const items = Object.fromEntries(r.rows.map((x) => [x.option_id, x.qty])); const names = Object.fromEntries(r.rows.map((x) => [x.option_id, x.name]));
        const { base, baseDate } = S.stockBaseFor(dd, date, Object.keys(items));
        // 같은 파일을 다시 올리면 바꿔 넣음 (두 번 더해지지 않게)
        dd.invShipments = (dd.invShipments || []).filter((x) => !(x.name === fl.name && x.date === date));
        S.addInvShipment(dd, { date, name: fl.name, items, names, barcodes: Object.fromEntries(r.rows.filter((x) => x.barcode).map((x) => [x.option_id, x.barcode])), base, baseDate, pending: r.unmatched });   // 못 찾은 줄도 보관: 쿠팡에 옵션이 생기면 자동 연결
        dd.invBarcodes = { ...(dd.invBarcodes || {}), ...r.learned };
        const total = r.rows.reduce((a, x) => a + x.qty, 0);
        notes.push(`${date.slice(5).replace('-', '/')} 출항 '${fl.name}' (${best.sh.name}): 옵션 ${r.rows.length}개 ${fmtInt(total)}개${r.unmatched.length ? ` · 아직 쿠팡 목록에 없는 옵션 ${r.unmatched.length}줄은 보관해 두고 옵션이 생기면 자동 연결 (${r.unmatched.slice(0, 3).map((u) => `${u.label} ${u.qty}개`).join(' / ')})` : ''}`);
      } catch (e) { anyErr = true; notes.push(`'${fl.name}': ${e.message}`); }
    }
    await S.save(dd); await reload(); renderInventory();
    msg('#inv-msg', notes.join(' ;; '), anyErr ? 'err' : 'ok');
  } catch (e) { msg('#inv-msg', e.message, 'err'); }
};
$('#inv-ship-dl').onclick = () => { const rows = INV.inventoryForecast(DATA, localIso(today), { showMissing: true }).rows; const csv = INV.inboundCsv(rows); const n = csv.trim().split('\r\n').length - 1; if (!n) { msg('#inv-msg', '넣어 둔 입고 예정이 없습니다', 'err'); return; } download(`입고예정_${localIso(today)}.csv`, csv, 'text/csv;charset=utf-8'); msg('#inv-msg', `입고 예정 ${n}개 옵션을 파일로 받았습니다`, 'ok'); };
$('#inv-ship-clear').onclick = async () => { if (!confirm('넣어 둔 입고 예정을 모두 지울까요? (윙 값은 그대로)')) return; const dd = await reload(); const n = S.clearInvInbound(dd); await S.save(dd); await reload(); renderInventory(); msg('#inv-msg', `입고 예정 ${n}개를 지웠습니다`, 'ok'); };
$('#inv-keep').onchange = async () => { const dd = await reload(); S.setInvSettings(dd, { inboundKeepDays: Math.max(1, Math.min(90, Number($('#inv-keep').value) || 14)) }); await S.save(dd); await reload(); renderInventory(); msg('#inv-msg', '입고 예정 유지 기간을 저장했습니다', 'ok'); }; $('#inv-show-missing').onchange = () => renderInventory();
try { const v = localStorage.getItem('invSort'); if (v) $('#inv-sort').value = v; } catch { /* 무시 */ }
$('#inv-sort').onchange = () => { try { localStorage.setItem('invSort', $('#inv-sort').value); } catch { /* 무시 */ } renderInventory(); }; $('#inv-only-mine').onchange = () => renderInventory();
$('#inv-search').oninput = () => renderInventory(); $('#inv-only-low').onchange = () => renderInventory(); $('#inv-group').onchange = () => renderInventory();
$('#inv-url-save').onclick = async () => { const v = $('#inv-url').value.trim(); if (v && !/^https:\/\/[^/]*coupang\.com\//.test(v)) { msg('#inv-msg', '쿠팡 윙 주소(https://wing.coupang.com/…)를 넣어 주세요', 'err'); return; } await chrome.storage.sync.set({ invUrl: v }); msg('#inv-msg', v ? '저장했습니다. 매일 자동 수집 뒤 재고도 읽습니다' : '지웠습니다', 'ok'); };
$('#inv-set-save').onclick = async () => { const dd = await reload(); S.setInvSettings(dd, { leadDays: Number($('#inv-lead').value) || 0, coverDays: Number($('#inv-cover').value) || 30, safetyDays: Number($('#inv-safety').value) || 0, alertDays: Number($('#inv-alert').value) || 14, useInbound: $('#inv-use-inbound').checked }); await S.save(dd); await reload(); renderInventory(); msg('#inv-msg', '계산 기준을 저장했습니다', 'ok'); };
$('#inv-now').onclick = async () => { const b = $('#inv-now'); b.disabled = true; msg('#inv-msg', '윙 재고 화면을 여는 중… (작은 창이 떴다 닫힙니다, 1분쯤)'); const r = await chrome.runtime.sendMessage({ type: 'inventoryNow' }).catch((e) => ({ ok: false, error: e.message })); b.disabled = false; await reload(); renderInventory(); msg('#inv-msg', r?.ok ? '재고를 읽었습니다' : `읽지 못했습니다: ${(r?.error || '').slice(0, 300)}`, r?.ok ? 'ok' : 'err'); };
$('#inv-file').onchange = async (ev) => { const fl = ev.target.files[0]; if (!fl) return; try { const r = await importInventoryFile(await fl.arrayBuffer(), fl.name); await reload(); renderInventory(); msg('#inv-msg', `재고 ${r.saved}개 옵션을 저장했습니다`, 'ok'); } catch (e) { msg('#inv-msg', e.message, 'err'); } ev.target.value = ''; };

/* ===== 지식재산권 신고 ===== */
let ipCur = null;   // 지금 고친 템플릿 id
let ipDirty = false;   // 템플릿 칸을 고치는 중 (저장 전) → 자동 새로 그리기로 지우지 않음
const ipSaved = async (dd) => { await S.save(dd); await reload(); lastLocalRefresh = Date.now(); };
const ipTpls = () => DATA.ipTemplates || [];
async function renderIp() {
  const granted = await chrome.permissions.contains({ origins: [IPR.IP_ORIGIN] }).catch(() => false);
  $('#ip-perm').style.display = granted ? 'none' : ''; $('#ip-open').href = IPR.IP_FORM_URL;
  const form = DATA.ipForm; $('#ip-form-info').textContent = form?.fields?.length ? `웹폼 칸 ${form.fields.length}개 (${form.readAt.replace('T', ' ')} 읽음)` : granted ? '아직 웹폼 칸을 읽지 않았습니다' : '먼저 사이트 접근을 허용해 주세요';
  const tpls = ipTpls(); if (!ipCur || !tpls.some((t) => t.id === ipCur)) ipCur = tpls[0]?.id || null;
  const opts = (sel) => tpls.map((t) => `<option value="${esc(t.id)}" ${t.id === sel ? 'selected' : ''}>${esc(t.name)}</option>`).join('');
  $('#ip-tpl').innerHTML = tpls.length ? opts(ipCur) : '<option value="">(템플릿 없음)</option>';
  const runSel = $('#ip-run-tpl').value; $('#ip-run-tpl').innerHTML = tpls.length ? opts(tpls.some((t) => t.id === runSel) ? runSel : ipCur) : '<option value="">(템플릿 없음)</option>';
  renderIpTemplate(false); renderIpHistory(); crInfo();
}
function renderIpTemplate(force = true) {
  if (!force && ipDirty) return; ipDirty = false;
  const t = ipTpls().find((x) => x.id === ipCur); const box = $('#ip-tpl-body'); const form = DATA.ipForm;
  if (!t) { box.innerHTML = '<div class="sub">위에서 <b>+ 새 템플릿</b> 을 누르세요 (예: 상표권 – DUGN 상표 도용 / 저작권 – 상세페이지 이미지 도용).</div>'; $('#ip-tpl-miss').textContent = ''; return; }
  if (!form?.fields?.length) { box.innerHTML = '<div class="sub">먼저 위에서 <b>웹폼 칸 읽기</b> 를 해 주세요. 쿠팡 웹폼의 칸이 그대로 여기에 나타납니다.</div>'; return; }
  const miss = IPR.missingRequired(form, t); $('#ip-tpl-miss').textContent = miss.length ? `필수 칸 비어 있음: ${miss.join(', ')}` : '';
  let h = `<div class="row" style="gap:6px"><span class="sub" style="width:150px">템플릿 이름</span><input id="ip-tpl-name" value="${esc(t.name)}" style="width:360px"></div>`;
  for (const f of form.fields) {
    if (f.type === 'file') {
      h += `<div class="row" style="gap:6px;margin-top:6px;align-items:flex-start"><span class="sub" style="width:150px">첨부 서류</span><div><label class="btn sm">파일 추가 <input type="file" id="ip-file" multiple style="display:none"></label> <span class="sub">(상표등록증·저작권등록증·복제물 사본·작업 녹화본·사업자등록증명원 등, 한 파일 50MB 까지 — 한 번 올리면 저장)</span><div>${(t.files || []).map((fl) => `<span class="pill" style="margin:3px 4px 0 0">${esc(fl.name)} <span class="sub">${Math.round(fl.size / 1024)}KB</span> <a href="#" data-ip-fdel="${esc(fl.id)}">✕</a></span>`).join('') || '<span class="sub">없음</span>'}</div></div></div>`;
      continue;
    }
    const v = IPR.templateValue(form, t, f.key) ?? ''; const req = f.required ? ' <b style="color:#dc2626">*</b>' : '';
    let ctl;
    if (f.options?.length) ctl = `<select data-ip-k="${esc(f.key)}" style="max-width:520px"><option value="">(고르지 않음)</option>${f.options.map((o) => `<option value="${esc(o.label)}" ${o.label === v || o.value === v ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
    else if (f.type === 'checkbox') ctl = `<label class="chk"><input type="checkbox" data-ip-k="${esc(f.key)}" ${/^(1|true|예|네|체크|동의|yes|on|v|o)$/i.test(String(v)) ? 'checked' : ''}> 체크</label>`;
    else if (f.type === 'textarea') ctl = `<textarea data-ip-k="${esc(f.key)}" rows="5" style="width:640px">${esc(v)}</textarea>`;
    else ctl = `<input data-ip-k="${esc(f.key)}" value="${esc(v)}" style="width:520px">`;
    h += `<div class="row" style="gap:6px;margin-top:6px;align-items:flex-start"><span class="sub" style="width:150px" title="${esc(f.name)}">${esc(f.label)}${req}${f.hidden ? '<div style="font-size:10.5px">(위 칸에 따라 나타남)</div>' : ''}</span><div>${ctl}${f.hint ? `<div class="sub" style="font-size:11px;max-width:640px">${esc(f.hint)}</div>` : ''}</div></div>`;
  }
  h += `<div class="row" style="margin-top:8px"><button class="btn primary sm" id="ip-tpl-save">템플릿 저장</button></div>`;
  box.innerHTML = h; box.oninput = box.onchange = (ev) => { if (ev.target.matches('[data-ip-k], #ip-tpl-name')) ipDirty = true; };
  $('#ip-tpl-save').onclick = async () => {
    const dd = await reload(); const tt = (dd.ipTemplates || []).find((x) => x.id === ipCur); if (!tt) return;
    tt.name = $('#ip-tpl-name').value.trim() || tt.name; tt.values = {};
    for (const el of $$('#ip-tpl-body [data-ip-k]')) tt.values[el.dataset.ipK] = el.type === 'checkbox' ? (el.checked ? '예' : '') : el.value;
    await ipSaved(dd); ipDirty = false; renderIp(); msg('#ip-msg', '템플릿을 저장했습니다', 'ok');
  };
  const fi = $('#ip-file'); if (fi) fi.onchange = async (ev) => {
    const fls = [...ev.target.files]; ev.target.value = ''; if (!fls.length) return;
    const dd = await reload(); const tt = (dd.ipTemplates || []).find((x) => x.id === ipCur); if (!tt) return; tt.files ||= [];
    for (const fl of fls) { if (fl.size > 50 * 1024 * 1024) { msg('#ip-msg', `'${fl.name}' 은 50MB 가 넘어 넣지 않았습니다 (쿠팡 웹폼 첨부 한도) — 구글 드라이브에 올리고 링크를 신고사유에 적으세요`, 'err'); continue; } const id = Math.random().toString(36).slice(2, 10); const dataUrl = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(fl); }); await chrome.storage.local.set({ ['ipfile:' + id]: { name: fl.name, type: fl.type, dataUrl } }); tt.files.push({ id, name: fl.name, type: fl.type, size: fl.size }); }
    await ipSaved(dd); renderIpTemplate(); msg('#ip-msg', '첨부 서류를 저장했습니다', 'ok');
  };
  $$('#ip-tpl-body a[data-ip-fdel]').forEach((a) => a.onclick = async (ev) => { ev.preventDefault(); const dd = await reload(); const tt = (dd.ipTemplates || []).find((x) => x.id === ipCur); tt.files = (tt.files || []).filter((f) => f.id !== a.dataset.ipFdel); await chrome.storage.local.remove(IPR.unusedFileIds(dd.ipTemplates, [a.dataset.ipFdel]).map((id) => 'ipfile:' + id)); await ipSaved(dd); renderIpTemplate(); });
}
function renderIpHistory() {
  const hs = (DATA.ipHistory || []).slice().reverse().slice(0, 300); const L = { submitted: '접수됨', filled: '채움(직접 제출)', skipped: '건너뜀', unknown: '확인 필요', error: '실패' };
  $('#ip-history').innerHTML = hs.length ? `<div class="tablewrap" style="max-height:360px"><table><thead><tr><th class="l">날짜</th><th class="l">사유</th><th class="l">상품</th><th class="l">판매자</th><th class="l">결과</th><th class="l">접수 번호 · 메모</th></tr></thead><tbody>${hs.map((h) => `<tr><td class="l sub">${esc(h.at.slice(0, 16).replace('T', ' '))}</td><td class="l">${esc(h.templateName)}</td><td class="l"><a href="${esc(h.target?.url || '')}" target="_blank" rel="noopener">${esc(h.target?.product || h.target?.productId || h.target?.url || '')}</a></td><td class="l">${esc(h.target?.seller || '')}</td><td class="l ${h.status === 'submitted' ? 'pos' : h.status === 'error' ? 'neg' : ''}">${L[h.status] || h.status}</td><td class="l sub">${h.ticket ? `<a href="https://sellersupport-help.coupangcorp.com/hc/ko/requests/${esc(h.ticket)}" target="_blank" rel="noopener">#${esc(h.ticket)}</a> ` : ''}${esc(h.error || '')}</td></tr>`).join('')}</tbody></table></div>` : '<div class="sub">아직 신고 기록이 없습니다</div>';
}
$('#ip-perm').onclick = async () => { const ok = await chrome.permissions.request({ origins: [IPR.IP_ORIGIN] }).catch(() => false); msg('#ip-msg', ok ? '허용했습니다. 이제 웹폼 칸 읽기를 누르세요' : '허용하지 않았습니다', ok ? 'ok' : 'err'); renderIp(); };
$('#ip-read').onclick = async () => { const b = $('#ip-read'); b.disabled = true; msg('#ip-msg', '웹폼을 여는 중… (작은 탭이 열렸다 닫힙니다)'); const r = await chrome.runtime.sendMessage({ type: 'ipReadForm' }).catch((e) => ({ ok: false, error: e.message })); b.disabled = false; await reload(); renderIp(); msg('#ip-msg', r?.ok ? `웹폼 칸 ${r.fields}개를 읽었습니다` : r?.error || '읽지 못했습니다', r?.ok ? 'ok' : 'err'); };
$('#ip-tpl').onchange = () => { if (ipDirty && !confirm('저장하지 않은 템플릿 내용이 있습니다. 버리고 다른 템플릿으로 갈까요?')) { $('#ip-tpl').value = ipCur; return; } ipCur = $('#ip-tpl').value; renderIpTemplate(); };
$('#ip-pack').onchange = async (ev) => {
  const fl = ev.target.files[0]; ev.target.value = ''; if (!fl) return;
  try {
    const pack = IPR.parseTemplatePack(await fl.text()); if (!pack.length) throw new Error('템플릿이 없습니다');
    const dd = await reload(); dd.ipTemplates ||= []; const names = [];
    for (const t of pack) {
      const files = [];
      for (const f of t.files) { const id = Math.random().toString(36).slice(2, 10); await chrome.storage.local.set({ ['ipfile:' + id]: { name: f.name, type: f.type || '', dataUrl: f.dataUrl } }); files.push({ id, name: f.name, type: f.type || '', size: Math.round((f.dataUrl.length - f.dataUrl.indexOf(',') - 1) * 0.75) }); }
      let name = t.name; while (dd.ipTemplates.some((x) => x.name === name)) name += ' (새로 가져옴)';
      const nt = { id: Math.random().toString(36).slice(2, 10), name, subject: t.subject, body: t.body, values: t.values, byLabel: t.byLabel, checkRequired: t.checkRequired, files }; dd.ipTemplates.push(nt); names.push(`${name} (첨부 ${files.length}개)`); ipCur = nt.id;
    }
    await ipSaved(dd); ipDirty = false; renderIp(); msg('#ip-msg', `템플릿 ${pack.length}개를 가져왔습니다: ${names.join(', ')}`, 'ok');
  } catch (e) { msg('#ip-msg', e.message, 'err'); }
};
// ---- 저작권 폴더 (이 PC 의 폴더를 확장이 직접 읽음 — 폴더 연결은 처음 한 번, 이후엔 '불러오기' 때 읽기 허용만) ----
const handleDb = () => new Promise((res, rej) => { const r = indexedDB.open('cc-handles', 1); r.onupgradeneeded = () => r.result.createObjectStore('h'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const handleGet = async (k) => { const db = await handleDb(); return new Promise((res, rej) => { const q = db.transaction('h').objectStore('h').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => rej(q.error); }); };
const handleSet = async (k, v) => { const db = await handleDb(); return new Promise((res, rej) => { const q = db.transaction('h', 'readwrite').objectStore('h').put(v, k); q.onsuccess = () => res(); q.onerror = () => rej(q.error); }); };
let crHandleMem = null;   // 이번에 연 화면에서 고른 폴더 (저장이 안 되는 환경에서도 바로 씀)
async function crDir(ask) {
  const h = crHandleMem || await handleGet('copyrightDir').catch(() => null); if (!h) return null;
  let p = await h.queryPermission({ mode: 'read' }); if (p !== 'granted' && ask) p = await h.requestPermission({ mode: 'read' });
  return p === 'granted' ? h : null;
}
async function crWalk(dir, path = '', depth = 0, out = []) {
  for await (const e of dir.values()) {
    const p = path ? `${path}/${e.name}` : e.name;
    if (e.kind === 'directory') { if (depth < 3) await crWalk(e, p, depth + 1, out); }
    else if (IPR.CR_KEY_RE.test(e.name)) { const f = await e.getFile(); out.push({ path: p, name: e.name, size: f.size, lastModified: f.lastModified, file: f }); }
  }
  return out;
}
const fileToDataUrl = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
async function crInfo() { const h = crHandleMem || await handleGet('copyrightDir').catch(() => null); $('#ip-cr-info').textContent = h ? `연결된 폴더: ${h.name} · 저작권 템플릿 ${(DATA.ipTemplates || []).filter((t) => t.copyright).length}개` : '아직 연결 안 함'; }
let crPlan = null;
$('#ip-cr-pick').onclick = async () => {
  if (!window.showDirectoryPicker) { msg('#ip-msg', '이 크롬에서는 폴더 연결을 쓸 수 없습니다', 'err'); return; }
  try { const h = await window.showDirectoryPicker({ id: 'cc-copyright', mode: 'read' }); crHandleMem = h; await handleSet('copyrightDir', h).catch(() => {}); crInfo(); msg('#ip-msg', `'${h.name}' 폴더를 연결했습니다. '폴더에서 불러오기' 를 누르세요`, 'ok'); }
  catch (e) { if (e.name !== 'AbortError') msg('#ip-msg', e.message, 'err'); }
};
$('#ip-cr-scan').onclick = async () => {
  const dir = await crDir(true); if (!dir) { msg('#ip-msg', "먼저 '폴더 연결' 로 저작권 폴더를 골라 주세요 (또는 읽기를 허용해 주세요)", 'err'); return; }
  msg('#ip-msg', '폴더를 읽는 중…');
  const entries = await crWalk(dir); const groups = IPR.groupCopyrightFiles(entries); crPlan = IPR.copyrightPlan(groups, DATA.ipTemplates);
  const base = IPR.copyrightBase(DATA.ipTemplates);
  const A = { new: ['새로 만듦', 'pos'], update: ['파일 바뀜 → 고침', 'warn'], same: ['그대로', 'sub'] };
  $('#ip-cr-plan').innerHTML = !crPlan.length ? '<div class="sub">등록번호(C-0000-000000)가 들어간 파일을 찾지 못했습니다</div>' :
    `${base ? '' : '<div class="msg err">먼저 템플릿 묶음 가져오기로 \'저작권 – 상세페이지 도용\' 템플릿을 넣어 주세요 (본문·칸 값·사업자등록증명원을 거기서 가져옵니다)</div>'}
    <div class="tablewrap" style="max-height:320px"><table><thead><tr><th></th><th class="l">등록번호</th><th class="l">상품 (복제물 사본 파일 이름)</th><th class="l">등록증</th><th class="l">복제물 사본</th><th class="l">녹화본</th><th class="l">할 일</th></tr></thead><tbody>${crPlan.map((x, i) => `<tr><td><input type="checkbox" data-cr-i="${i}" ${x.action !== 'same' && !x.missing.length ? 'checked' : ''} ${x.action === 'same' ? 'disabled' : ''}></td><td class="l num">${esc(x.key)}</td><td class="l">${esc(x.title)}</td><td class="l">${x.group.cert ? '✓' : '<span class="neg">없음</span>'}</td><td class="l">${x.group.copy ? '✓' : '<span class="neg">없음</span>'}</td><td class="l">${x.group.recs.length ? `${x.group.recs.length}개` : '<span class="sub">없음</span>'}</td><td class="l ${A[x.action][1]}">${A[x.action][0]}${x.missing.length ? ` <span class="sub">(${x.missing.join('·')} 없음)</span>` : ''}</td></tr>`).join('')}</tbody></table></div>
    <div class="row" style="margin-top:6px;gap:6px"><button class="btn primary sm" id="ip-cr-apply" ${base ? '' : 'disabled'}>고른 것 템플릿으로 만들기/고치기</button><span class="sub">새로 ${crPlan.filter((x) => x.action === 'new').length} · 바뀜 ${crPlan.filter((x) => x.action === 'update').length} · 그대로 ${crPlan.filter((x) => x.action === 'same').length}</span></div>`;
  msg('#ip-msg', `등록번호 ${crPlan.length}개를 찾았습니다 (파일 ${entries.length}개)`, 'ok');
  const ap = $('#ip-cr-apply'); if (ap) ap.onclick = crApply;
};
async function crApply() {
  const pick = $$('#ip-cr-plan [data-cr-i]').filter((c) => c.checked).map((c) => crPlan[+c.dataset.crI]); if (!pick.length) { msg('#ip-msg', '고른 줄이 없습니다', 'err'); return; }
  const dd = await reload(); const base = IPR.copyrightBase(dd.ipTemplates); if (!base) return;
  const baseFiles = (base.files || []).filter((f) => /사업자/.test(f.name));   // 사업자등록증명원은 기본 템플릿 것을 같이 씀 (새로 발급받으면 기본 템플릿에서 바꾸고 다시 불러오기)
  let made = 0, fixed = 0;
  for (const x of pick) {
    msg('#ip-msg', `${x.key} ${x.title} 파일 넣는 중…`);
    const files = [];
    for (const e of [x.group.cert, x.group.copy, ...x.group.recs].filter(Boolean)) {
      if (e.size > 50 * 1024 * 1024) { msg('#ip-msg', `'${e.name}' 은 50MB 가 넘어 넣지 않았습니다`, 'err'); continue; }
      const id = Math.random().toString(36).slice(2, 10); await chrome.storage.local.set({ ['ipfile:' + id]: { name: e.name, type: e.file.type || '', dataUrl: await fileToDataUrl(e.file) } }); files.push({ id, name: e.name, type: e.file.type || '', size: e.size });
    }
    const name = `저작권 – ${x.title}`.slice(0, 60);
    let t = dd.ipTemplates.find((y) => y.copyright?.key === x.key);
    if (!t) { t = { id: Math.random().toString(36).slice(2, 10), name, subject: base.subject, body: base.body, values: JSON.parse(JSON.stringify(base.values || {})), byLabel: JSON.parse(JSON.stringify(base.byLabel || {})), checkRequired: base.checkRequired, files: [] }; dd.ipTemplates.push(t); made++; }
    else fixed++;
    const prev = new Set(t.copyright?.fileIds || []); const removed = (t.files || []).filter((f) => prev.has(f.id));
    const extras = (t.files || []).filter((f) => !prev.has(f.id) && !/사업자/.test(f.name));   // 사장님이 직접 더 넣은 파일은 그대로
    t.files = [...files, ...baseFiles, ...extras];
    t.copyright = { key: x.key, title: x.title, sigs: x.sigs, fileIds: files.map((f) => f.id), at: new Date().toISOString().slice(0, 10) };
    await chrome.storage.local.remove(IPR.unusedFileIds(dd.ipTemplates, removed.map((f) => f.id)).map((id) => 'ipfile:' + id));
  }
  // 사업자등록증명원을 기본 템플릿에서 바꿨으면 폴더 템플릿 전부에 반영
  const oldBiz = [];
  for (const t of dd.ipTemplates.filter((y) => y.copyright)) { oldBiz.push(...(t.files || []).filter((f) => /사업자/.test(f.name) && !baseFiles.some((b) => b.id === f.id)).map((f) => f.id)); t.files = [...(t.files || []).filter((f) => !/사업자/.test(f.name)), ...baseFiles]; }
  await chrome.storage.local.remove(IPR.unusedFileIds(dd.ipTemplates, oldBiz).map((id) => 'ipfile:' + id));
  await ipSaved(dd); crPlan = null; $('#ip-cr-plan').innerHTML = ''; renderIp(); msg('#ip-msg', `저작권 템플릿 ${made}개를 만들고 ${fixed}개를 고쳤습니다`, 'ok');
}
$('#ip-tpl-new').onclick = async () => { const name = prompt('템플릿 이름 (예: 상표권 – DUGN 상표 도용)'); if (!name) return; const dd = await reload(); dd.ipTemplates ||= []; const t = { id: Math.random().toString(36).slice(2, 10), name: name.trim(), values: {}, files: [] }; dd.ipTemplates.push(t); await ipSaved(dd); ipCur = t.id; ipDirty = false; renderIp(); };
$('#ip-tpl-copy').onclick = async () => { const dd = await reload(); const src = (dd.ipTemplates || []).find((x) => x.id === ipCur); if (!src) return; const t = { ...JSON.parse(JSON.stringify(src)), id: Math.random().toString(36).slice(2, 10), name: src.name + ' (복사)' }; delete t.copyright; dd.ipTemplates.push(t); await ipSaved(dd); ipCur = t.id; ipDirty = false; renderIp(); };
$('#ip-tpl-del').onclick = async () => { const dd = await reload(); const t = (dd.ipTemplates || []).find((x) => x.id === ipCur); if (!t || !confirm(`'${t.name}' 템플릿을 지울까요? (첨부 서류도 지워집니다)`)) return; dd.ipTemplates = dd.ipTemplates.filter((x) => x.id !== ipCur); await chrome.storage.local.remove(IPR.unusedFileIds(dd.ipTemplates, (t.files || []).map((f) => f.id)).map((id) => 'ipfile:' + id)); await ipSaved(dd); ipCur = null; ipDirty = false; renderIp(); };
const ipTargets = () => IPR.parseTargets($('#ip-targets').value);
$('#ip-preview').onclick = () => {
  const t = ipTpls().find((x) => x.id === $('#ip-run-tpl').value); const tg = ipTargets(); if (!t || !tg.length) { msg('#ip-run-msg', '사유와 침해 상품 주소를 넣으세요', 'err'); return; }
  const day = localIso(today);
  $('#ip-preview-box').innerHTML = tg.map((x, i) => { const dup = IPR.alreadyReported(DATA.ipHistory, t.id, x); const vals = IPR.formValues(DATA.ipForm, t, x, day); return `<details class="card" ${i ? '' : 'open'} style="margin-top:6px"><summary><b>${i + 1}. ${esc(x.url)}</b> ${dup ? `<span class="pill" style="background:#fff3c4;color:#6b4a00">이미 ${esc(dup.at.slice(0, 10))} 신고</span>` : ''}</summary>${vals.map((v) => `<div style="margin-top:4px"><span class="sub">${esc(v.label)}</span><div style="white-space:pre-wrap">${esc(v.value)}</div></div>`).join('')}<div class="sub" style="margin-top:4px">첨부: ${(t.files || []).map((f) => esc(f.name)).join(', ') || '없음'}</div></details>`; }).join('');
};
async function ipRun(submit) {
  const t = ipTpls().find((x) => x.id === $('#ip-run-tpl').value); const tg = ipTargets(); if (!t || !tg.length) { msg('#ip-run-msg', '사유와 침해 상품 주소를 넣으세요', 'err'); return; }
  if (ipDirty && t.id === ipCur) { msg('#ip-run-msg', '템플릿에 저장하지 않은 내용이 있습니다. 먼저 템플릿 저장을 눌러 주세요', 'err'); return; }
  const miss = IPR.missingRequired(DATA.ipForm, t); if (miss.length) { msg('#ip-run-msg', `템플릿의 필수 칸이 비어 있습니다: ${miss.join(', ')}`, 'err'); return; }
  if (submit && !confirm(`'${t.name}' 사유로 ${tg.length}건을 쿠팡에 제출합니다.\n\n신고 내용이 사실이며, 본인이 권리자(또는 권리자에게 위임받은 대리인)임을 확인합니다.\n허위 신고는 법적 책임이 따를 수 있습니다. 계속할까요?`)) return;
  for (const b of ['#ip-submit', '#ip-fill']) $(b).disabled = true; msg('#ip-run-msg', `${tg.length}건 진행 중… (쿠팡 웹폼 탭이 차례로 열립니다)`);
  const r = await chrome.runtime.sendMessage({ type: 'ipFile', templateId: t.id, targets: tg, submit, force: $('#ip-force').checked }).catch((e) => ({ ok: false, error: e.message }));
  for (const b of ['#ip-submit', '#ip-fill']) $(b).disabled = false; await reload(); renderIpHistory();
  if (!r?.ok) { msg('#ip-run-msg', r?.error || '실패', 'err'); return; }
  const c = (k) => r.results.filter((x) => x.status === k).length;
  msg('#ip-run-msg', `접수 ${c('submitted')}건 · 채움 ${c('filled')}건 · 건너뜀 ${c('skipped')}건${c('error') + c('unknown') ? ` · 확인 필요 ${c('error') + c('unknown')}건 (그 뒤는 멈춤 — 기록을 보세요)` : ''}`, c('error') + c('unknown') ? 'err' : 'ok');
}
$('#ip-submit').onclick = () => ipRun(true); $('#ip-fill').onclick = () => ipRun(false);

/* ===== 소싱 계산기 ===== */
const srcSettings = () => ({ ...SRC.DEFAULT_SOURCING, ...((DATA.sourcing || {}).fx != null ? { fx: DATA.sourcing.fx } : {}), ...((DATA.sourcing || {}).target != null ? { target: DATA.sourcing.target } : {}) });
function srcCalcCells(r) {
  const c = SRC.computeRow(r, srcSettings()); const w = (v) => (v == null ? '' : fmtWon(Math.round(v))); const p = (v) => (v == null ? '' : `${(v * 100).toFixed(1)}%`); const z = (v) => (v == null || !isFinite(v) ? '-' : v < 0 ? '적자' : v.toFixed(2));
  const cls = (v) => (v == null ? '' : v < 0 ? 'neg' : v >= 0.3 ? 'pos' : '');
  return { fair: c.fair == null ? '' : fmtWon(c.fair), krMargin: w(c.krMargin), krRate: p(c.krRate), krRateCls: cls(c.krRate), krZero: z(c.krZero), cnKr: w(c.cnKr), cnMargin: w(c.cnMargin), cnRate: p(c.cnRate), cnRateCls: cls(c.cnRate), cnZero: z(c.cnZero), krMarginCls: c.krMargin < 0 ? 'neg' : '', cnMarginCls: c.cnMargin < 0 ? 'neg' : '' };
}
function srcRowHtml(r) {
  const c = srcCalcCells(r); const i = (k, w, ph = '', type = 'text') => `<input type="${type}" data-src-k="${k}" value="${esc(r[k] ?? '')}" placeholder="${esc(ph)}" style="width:${w}px">`;
  const link = (u, t) => (u && /^https?:/.test(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener" title="${esc(u)}">${t}↗</a>` : '');
  const SHORT = { sourced: '소싱', listed: '등록', shipped: '출고', received: '입고', conv: '전환', ads: '광고' };
  const steps = SRC.STEPS.map(([k, l]) => `<span class="src-step ${r.steps?.[k] ? 'on' : ''}" data-src-step="${k}" title="${l} (누르면 완료/미완료)">${SHORT[k]}</span>`).join('');
  return `<tr data-src-id="${esc(r.id)}"><td class="num sub">${esc(r.no || '')}</td><td class="l">${i('keyword', 130)}</td><td><select data-src-k="season">${['시즌', '비시즌', ''].map((s) => `<option value="${s}" ${(r.season || '') === s ? 'selected' : ''}>${s || '-'}</option>`).join('')}</select></td>
    <td>${i('price', 70, '판매가')}</td><td class="l"><input list="src-cats" data-src-k="category" value="${esc(r.category || '')}" placeholder="카테고리 고르기" style="width:150px"> ${i('fee', 48, '0.108')}${r.feeSrc === '정산' ? ' <span class="pill" title="윙 정산 엑셀의 실제 판매수수료율" style="font-size:10.5px">정산</span>' : ''}</td><td>${i('logi', 58, '물류비')}${r.size ? `<div class="sub" style="font-size:11px" title="쿠팡 물류센터가 잰 사이즈 유형">${esc(r.size)}</div>` : ''}</td><td class="num"><b data-src-c="fair">${c.fair}</b></td>
    <td class="l">${link(r.linkKr, '국내')}</td><td>${i('costKr', 62, '원가')}</td><td class="num ${c.krMarginCls}" data-src-c="krMargin">${c.krMargin}</td><td class="num ${c.krRateCls}" data-src-c="krRate">${c.krRate}</td><td class="num sub" data-src-c="krZero">${c.krZero}</td>
    <td>${i('costCn', 52, 'CN')}</td><td class="num sub" data-src-c="cnKr">${c.cnKr}</td><td class="num ${c.cnMarginCls}" data-src-c="cnMargin"><b>${c.cnMargin}</b></td><td class="num ${c.cnRateCls}" data-src-c="cnRate"><b>${c.cnRate}</b></td><td class="num sub" data-src-c="cnZero">${c.cnZero}</td><td class="l">${link(r.linkCn, '해외')}</td>
    <td>${i('productId', 92, '노출상품ID')}</td><td class="l">${i('todo', 120, 'TO DO')}<div class="src-steps">${steps}</div></td><td><button class="btn sm" data-src-del title="이 줄 지우기">✕</button></td></tr>`;
}
async function renderSourcing() {
  const st = srcSettings(); if (document.activeElement !== $('#src-fx')) $('#src-fx').value = st.fx; if (document.activeElement !== $('#src-target')) $('#src-target').value = Math.round(st.target * 100);
  $('#src-cats').innerHTML = (DATA.feeTable || []).map((f) => `<option value="${esc(SRC.feeLabel(f))}">`).join('');
  const all = (DATA.sourcing?.rows || []); const q = ($('#src-search').value || '').trim().toLowerCase(); const sea = $('#src-season').value; const onlyPid = $('#src-only-pid').checked;
  let rows = all.filter((r) => (!q || `${r.keyword} ${r.productId} ${r.todo}`.toLowerCase().includes(q)) && (!sea || r.season === sea) && (!onlyPid || r.productId));
  const sort = $('#src-sort').value; const key = (r) => SRC.computeRow(r, st);
  if (sort === 'cnRate-desc') rows = rows.slice().sort((a, b) => (key(b).cnRate ?? -9) - (key(a).cnRate ?? -9)); else if (sort === 'cnRate-asc') rows = rows.slice().sort((a, b) => (key(a).cnRate ?? 9) - (key(b).cnRate ?? 9)); else if (sort === 'price-desc') rows = rows.slice().sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0));
  $('#src-count').textContent = all.length ? `상품 ${all.length}개${rows.length !== all.length ? ` · 보이는 ${rows.length}개` : ''} · 환율 CN×${st.fx}` : '아직 상품이 없습니다 — 엑셀에서 가져오거나 상품을 추가하세요';
  $('#src-table tbody').innerHTML = rows.map(srcRowHtml).join('');
}
// 한 칸 고치면: 그 줄만 다시 계산·저장 (표를 다시 그리지 않아 입력 중인 칸이 그대로)
async function srcSave(id, patch) {
  const dd = await reload(); dd.sourcing ||= { rows: [] }; const r = dd.sourcing.rows.find((x) => x.id === id); if (!r) return null;
  Object.assign(r, patch); await S.save(dd); await reload(); return (DATA.sourcing?.rows || []).find((x) => x.id === id);
}
function srcRefreshRow(tr, r) { const c = srcCalcCells(r); for (const el of tr.querySelectorAll('[data-src-c]')) { const k = el.dataset.srcC; el.textContent = c[k]; if (k === 'cnRate' || k === 'krRate') el.className = `num ${c[k + 'Cls']}`; if (k === 'cnMargin' || k === 'krMargin') el.className = `num ${c[k + 'Cls']}`; } }
$('#src-table').addEventListener('change', async (ev) => {
  const el = ev.target; const tr = el.closest('tr[data-src-id]'); if (!tr || !el.dataset.srcK) return;
  const k = el.dataset.srcK; const raw = el.value.trim(); const numK = ['price', 'logi', 'costKr', 'costCn'].includes(k); const patch = { [k]: numK && raw !== '' && Number.isFinite(Number(raw.replace(/,/g, ''))) ? Number(raw.replace(/,/g, '')) : raw };
  if (k === 'category') { const f = (DATA.feeTable || []).find((x) => SRC.feeLabel(x) === el.value); if (f) { patch.fee = f.rate; const fi = tr.querySelector('input[data-src-k="fee"]'); if (fi) fi.value = f.rate; } }
  if (k === 'fee') { patch.fee = SRC.feeRate(el.value) ?? ''; patch.feeSrc = ''; }
  const r = await srcSave(tr.dataset.srcId, patch); if (r) srcRefreshRow(tr, r);
});
$('#src-table').addEventListener('click', async (ev) => {
  const tr = ev.target.closest('tr[data-src-id]'); if (!tr) return;
  const sp = ev.target.closest('[data-src-step]'); if (sp) { const cur = (DATA.sourcing?.rows || []).find((x) => x.id === tr.dataset.srcId); const steps = { ...(cur?.steps || {}), [sp.dataset.srcStep]: !cur?.steps?.[sp.dataset.srcStep] }; await srcSave(tr.dataset.srcId, { steps }); sp.classList.toggle('on', steps[sp.dataset.srcStep]); return; }
  if (ev.target.closest('[data-src-del]')) { if (!confirm('이 상품 줄을 지울까요?')) return; const dd = await reload(); dd.sourcing.rows = dd.sourcing.rows.filter((x) => x.id !== tr.dataset.srcId); await S.save(dd); await reload(); renderSourcing(); }
});
$('#src-wing').onchange = async (ev) => {
  const files = [...ev.target.files]; ev.target.value = ''; if (!files.length) return;
  try {
    const dd = await reload(); const facts = dd.wingFacts || { bySeller: {}, exposeMap: {} }; const notes = [];
    for (const fl of files) {
      const sheets = await parseXlsx(await fl.arrayBuffer()); let used = false;
      for (const sh of sheets) {
        let r = SRC.parseSettlementFees(sh.rows, facts); if (r.n) { notes.push(`정산 '${fl.name}': ${fmtInt(r.n)}줄`); used = true; continue; }
        r = SRC.parseExposeMap(sh.rows, facts); if (r.n || sh.rows.some((x) => x && SRC.isPriceInventory(x.map((c) => String(c ?? ''))))) { notes.push(`가격/재고 '${fl.name}': 노출상품ID ${fmtInt(r.n)}개 연결`); used = true; continue; }
        r = SRC.parseSizeReport(sh.rows, facts); if (r.n) { notes.push(`사이즈 '${fl.name}': ${fmtInt(r.n)}줄`); used = true; }
      }
      if (!used) notes.push(`'${fl.name}': 알아보지 못한 파일`);
    }
    dd.wingFacts = { ...facts, updated: new Date().toISOString().slice(0, 16) };
    const rows = dd.sourcing?.rows || []; const n = SRC.applyWingFacts(rows, dd.wingFacts);
    const withPid = rows.filter((r) => SRC.exposeIds(r.productId).length).length; const noMap = rows.filter((r) => SRC.exposeIds(r.productId).length && !SRC.exposeIds(r.productId).some((e) => dd.wingFacts.exposeMap[e])).length;
    await S.save(dd); await reload(); renderSourcing();
    const feeN = rows.filter((r) => r.feeSrc === '정산').length;
    msg('#src-msg', `${notes.join(' · ')} → 노출상품ID 있는 ${withPid}개 중 ${n}개 연결: 실제 판매수수료 ${feeN}개 (나머지는 이 기간에 판매가 없어 사이즈·카테고리만)${noMap ? ` (노출상품ID 를 등록상품ID 로 못 바꾼 ${noMap}개 — 윙 가격/재고 엑셀을 같이 올리면 연결)` : ''}`, n ? 'ok' : 'err');
  } catch (e) { msg('#src-msg', e.message, 'err'); }
};
$('#src-add').onclick = async () => { const dd = await reload(); dd.sourcing ||= { rows: [] }; const r = SRC.newRow(); r.no = String((dd.sourcing.rows.reduce((m, x) => Math.max(m, Number(x.no) || 0), 0)) + 1); dd.sourcing.rows.unshift(r); await S.save(dd); await reload(); $('#src-sort').value = 'no'; renderSourcing(); };
$('#src-set-save').onclick = async () => { const dd = await reload(); dd.sourcing ||= { rows: [] }; dd.sourcing.fx = Math.max(1, Number($('#src-fx').value) || SRC.DEFAULT_SOURCING.fx); dd.sourcing.target = Math.max(0, Math.min(0.9, (Number($('#src-target').value) || 40) / 100)); await S.save(dd); await reload(); renderSourcing(); msg('#src-msg', '저장했습니다 (모든 줄 다시 계산)', 'ok'); };
$('#src-csv').onclick = () => { const rows = DATA.sourcing?.rows || []; if (!rows.length) { msg('#src-msg', '상품이 없습니다', 'err'); return; } download(`소싱계산기_${localIso(today)}.csv`, SRC.sourcingCsv(rows, srcSettings()), 'text/csv;charset=utf-8'); };
$('#src-file').onchange = async (ev) => {
  const fl = ev.target.files[0]; ev.target.value = ''; if (!fl) return;
  try {
    const sheets = await parseXlsx(await fl.arrayBuffer()); let rows = null, sheetName = ''; let fees = [];
    for (const sh of sheets) { const r = SRC.importSourcingSheet(sh.rows); if (r && (!rows || /사뚜|소싱계산기/.test(sh.name))) { rows = r; sheetName = sh.name; } const f = SRC.importFeeTable(sh.rows); if (f.length > fees.length) fees = f; }
    if (!rows) throw new Error("'판매가격'·'원가(CN)' 칸이 있는 시트를 찾지 못했습니다");
    const dd = await reload(); const had = (dd.sourcing?.rows || []).length;
    if (had && !confirm(`지금 목록(${had}개)을 '${sheetName}' 시트의 ${rows.length}개로 바꿀까요?`)) return;
    dd.sourcing = { ...(dd.sourcing || {}), rows }; if (fees.length) dd.feeTable = fees;
    if (dd.wingFacts) SRC.applyWingFacts(rows, dd.wingFacts);   // 전에 올린 윙 정산·가격/재고 파일로 실제 수수료 다시 채움
    await S.save(dd); await reload(); renderSourcing(); msg('#src-msg', `'${sheetName}' 에서 상품 ${rows.length}개${fees.length ? `, 카테고리 수수료 ${fees.length}개` : ''}를 가져왔습니다`, 'ok');
  } catch (e) { msg('#src-msg', e.message, 'err'); }
};
for (const id of ['#src-search', '#src-season', '#src-sort', '#src-only-pid']) $(id).addEventListener(id === '#src-search' ? 'input' : 'change', () => renderSourcing());

/* ===== 경쟁사 매출 추정 ===== */
function renderComp() {
  const t = localIso(today); const st = { ...COMP.DEFAULT_COMP, ...(DATA.compSettings || {}) };
  if (document.activeElement !== $('#comp-rate')) $('#comp-rate').value = Math.round(st.reviewRate * 1000) / 10;
  if (document.activeElement !== $('#comp-days')) $('#comp-days').value = st.days;
  const rr = COMP.reviewRate(DATA, t); $('#comp-rate-how').textContent = rr.calibrated ? `지금 쓰는 값 ${Math.round(rr.rate * 1000) / 10}% (${rr.how})` : '';
  const list = DATA.competitors || []; const wonM = (v) => (v >= 1e8 ? (v / 1e8).toFixed(1) + '억' : v >= 1e4 ? Math.round(v / 1e4).toLocaleString('ko-KR') + '만' : fmtInt(v)) + '원';
  if (!list.length) { $('#comp-list').innerHTML = '<div class="card empty">아직 넣은 경쟁사가 없습니다. 위에 스토어 주소를 넣고 추가하세요.</div>'; return; }
  let h = '';
  for (const c of list) {
    const e = COMP.estimateCompetitor(DATA, c.id, t);
    const head = !e.lastDate ? '<span class="sub">아직 읽지 않음 — \'지금 읽기\' 를 누르세요</span>'
      : !e.ready ? `<span class="sub">상품 ${e.products.length}개 · ${e.lastDate.slice(5).replace('-', '/')} 읽음 · 매출 추정은 다른 날 한 번 더 읽으면 나옵니다</span>`
      : `<b class="num" style="font-size:20px">${wonM(e.totalMonthRev)}</b> <span class="sub">/ 월 추정 · 하루 ${fmtInt(e.totalMonthQty / 30)}개 · 상품 ${e.measured}개 · ${e.firstDate.slice(5).replace('-', '/')}~${e.lastDate.slice(5).replace('-', '/')} ${e.span}일 사이 리뷰 증가${e.reliable ? '' : ' (7일 안 돼 거침)'} · 리뷰 작성률 ${Math.round(e.rate.rate * 1000) / 10}%</span>`;
    h += `<details class="card" open style="margin-top:12px"><summary><b>${esc(c.name)}</b>${c.mine ? ' <span class="pill">내 스토어</span>' : ''} ${head}</summary>
      <div class="row" style="margin:6px 0;gap:6px"><a class="sub" href="${esc(c.url)}" target="_blank" rel="noopener">스토어 열기</a><button class="btn primary sm" data-comp-now="${esc(c.id)}">지금 읽기 (전체 상품)</button><button class="btn sm" data-comp-csv="${esc(c.id)}" ${e.lastDate ? '' : 'disabled'}>엑셀로 받기</button><button class="btn sm" data-comp-del="${esc(c.id)}">빼기</button></div>
      ${e.products.length ? `<div class="tablewrap" style="max-height:420px"><table><thead><tr><th class="l">상품</th><th>가격</th><th>리뷰 수</th><th>하루 리뷰 +</th><th>하루 판매(추정)</th><th>월 판매(추정)</th><th>월 매출(추정)</th></tr></thead><tbody>${e.products.slice(0, 300).map((p) => `<tr><td class="l"><a href="https://www.coupang.com/vp/products/${esc(p.pid)}" target="_blank" rel="noopener">${esc(p.name || p.pid)}</a>${p.sold ? ` <span class="pill gray">${esc(p.sold)}</span>` : ''}</td><td class="num">${p.price ? fmtInt(p.price) : '-'}</td><td class="num">${p.reviews != null ? fmtInt(p.reviews) : '-'}</td><td class="num">${p.reviewsPerDay != null ? (Math.round(p.reviewsPerDay * 10) / 10) : '<span class="sub">기록 중</span>'}</td><td class="num">${p.estQtyDay != null ? fmtInt(p.estQtyDay) : ''}</td><td class="num">${p.estMonthQty != null ? fmtInt(p.estMonthQty) : ''}</td><td class="num"><b>${p.estMonthRev != null ? wonM(p.estMonthRev) : ''}</b></td></tr>`).join('')}</tbody></table></div>` : ''}
    </details>`;
  }
  $('#comp-list').innerHTML = h;
  $$('#comp-list button[data-comp-del]').forEach((b) => b.onclick = async () => { if (!confirm('이 경쟁사와 기록을 지울까요?')) return; const dd = await reload(); COMP.removeCompetitor(dd, b.dataset.compDel); await S.save(dd); await reload(); renderComp(); });
  $$('#comp-list button[data-comp-now]').forEach((b) => b.onclick = () => compNow(b, b.dataset.compNow));
  $$('#comp-list button[data-comp-csv]').forEach((b) => b.onclick = () => {
    const c = list.find((x) => x.id === b.dataset.compCsv); const csv = COMP.competitorCsv(DATA, c.id, t);
    const filename = `경쟁사_${String(c.name).replace(/[\\/:*?"<>|~]/g, '_')}_${t}.csv`;
    download(filename, csv.replace(/^\ufeff/, ''), 'text/csv;charset=utf-8'); msg('#comp-msg', `받았습니다: ${filename} (다운로드 폴더)`, 'ok');
  });
}
async function compNow(b, id = null) {
  b.disabled = true; msg('#comp-msg', '스토어 전체 상품을 읽는 중… (작은 창이 떴다 닫힙니다. 상품이 많으면 몇 분 걸립니다)');
  const r = await chrome.runtime.sendMessage({ type: 'competitorNow', id }).catch((e) => ({ ok: false, error: e.message }));
  b.disabled = false; await reload(); renderComp(); msg('#comp-msg', r?.ok ? `읽었습니다 (${r.done}곳${r.saved != null ? `, 상품 ${r.saved}개` : ''})` : `읽지 못했습니다: ${(r?.error || '').slice(0, 200)}`, r?.ok ? 'ok' : 'err');
}
$('#comp-add').onclick = async () => {
  try { const dd = await reload(); const c = COMP.addCompetitor(dd, $('#comp-url').value, $('#comp-name').value.trim(), $('#comp-mine').checked); await S.save(dd); await reload(); $('#comp-url').value = ''; $('#comp-name').value = ''; $('#comp-mine').checked = false; renderComp(); msg('#comp-msg', `'${c.name}' 를 넣었습니다. 지금 한 번 읽어 둘게요`, 'ok'); compNow($('#comp-now'), c.id); }
  catch (e) { msg('#comp-msg', e.message, 'err'); }
};
$('#comp-now').onclick = () => compNow($('#comp-now'));
$('#comp-set-save').onclick = async () => { const dd = await reload(); dd.compSettings = { ...(dd.compSettings || {}), reviewRate: Math.max(0.003, Math.min(0.2, (Number($('#comp-rate').value) || 2) / 100)), days: Math.max(3, Math.min(60, Number($('#comp-days').value) || 14)) }; await S.save(dd); await reload(); renderComp(); msg('#comp-msg', '저장했습니다', 'ok'); };

/* ===== 캠페인 합치기 ===== */
function renderMergeCard() {
  const fromSel = $('#merge-from'), toSel = $('#merge-to'); if (!fromSel) return;
  const names = S.sortCampaigns(S.campaigns(DATA)); const keep = [fromSel.value, toSel.value];
  const opts = (sel) => '<option value="">(캠페인 고르기)</option>' + names.map((n) => `<option value="${esc(n)}" ${n === sel ? 'selected' : ''}>${esc(n)}</option>`).join('');
  fromSel.innerHTML = opts(keep[0]); toSel.innerHTML = opts(keep[1]);
  const show = () => {
    const f = fromSel.value, t = toSel.value; if (!f) { $('#merge-preview').textContent = ''; return; }
    const u = S.campaignUsage(DATA, f);
    $('#merge-preview').innerHTML = `<b>${esc(f)}</b>: 광고 ${u.adsDays}일${u.first ? ` (${u.first.slice(5)} ~ ${u.last.slice(5)}, 광고비 ${fmtWon(u.spend)}원)` : ''} · 광고 보고서 ${fmtInt(u.adrows)}줄 · 연결 옵션 ${u.options}개${u.excludes ? ` · 제외 키워드 ${u.excludes}개` : ''}${u.traffic ? ` · 트래픽 ${u.traffic}건` : ''}${u.legacyDays ? ` · 엑셀 4번 시트 ${u.legacyDays}일` : ''}${t && t !== f ? ` → <b>${esc(t)}</b> 로 옮깁니다` : ''}`;
  };
  fromSel.onchange = show; toSel.onchange = show; show();
}
$('#merge-go').onclick = async () => {
  const f = $('#merge-from').value, t = $('#merge-to').value;
  if (!f || !t || f === t) { msg('#merge-msg', '옮길 캠페인과 받을 캠페인을 다르게 고르세요', 'err'); return; }
  if (!confirm(`'${f}' 의 데이터를 모두 '${t}' 로 옮기고 '${f}' 를 지웁니다. 되돌릴 수 없습니다. 계속할까요?`)) return;
  try {
    const dd = await reload(); const u = S.mergeCampaign(dd, f, t); await S.save(dd);
    // 화면 쪽에 따로 둔 것: 숨김/항상 보기 설정, 실시간 ROAS 기록
    await loadCampVis(); if (campVis[f]) { if (!campVis[t]) campVis[t] = campVis[f]; delete campVis[f]; await saveCampVis(); }
    const { ccrealtime = {} } = await chrome.storage.local.get('ccrealtime'); let rtCh = false;
    for (const snaps of Object.values(ccrealtime)) for (const sn of snaps) { const a = sn.camps?.[f]; if (!a) continue; const b = sn.camps[t]; if (!b) sn.camps[t] = a; else { for (const k of ['spend', 'ad_revenue', 'ad_orders', 'clicks', 'impressions', 'revenue', 'qty', 'margin', 'noMarginQty', 'profit']) b[k] = (b[k] || 0) + (a[k] || 0); b.roas = b.spend ? b.revenue / b.spend : 0; b.ad_roas = b.spend ? b.ad_revenue / b.spend : 0; } delete sn.camps[f]; rtCh = true; }
    if (rtCh) await chrome.storage.local.set({ ccrealtime });
    await refreshAll(); renderMergeCard();
    msg('#merge-msg', `합쳤습니다: 광고 ${u.adsDays}일, 보고서 ${fmtInt(u.adrows)}줄, 옵션 ${u.options}개를 '${t}' 로 옮김`, 'ok'); toast(`'${f}' → '${t}' 합치기 완료`);
  } catch (e) { msg('#merge-msg', e.message, 'err'); }
};
$('#merge-card').addEventListener('toggle', () => { if ($('#merge-card').open) renderMergeCard(); });

/* ===== 옵션을 날짜로 나누기 ===== */
function renderLinkHistCard() {
  const nowSel = $('#lh-now'), prevSel = $('#lh-prev'); if (!nowSel) return;
  const names = S.sortCampaigns(S.campaigns(DATA)); const keep = [nowSel.value, prevSel.value];
  const opts = (sel) => '<option value="">(캠페인 고르기)</option>' + names.map((n) => `<option value="${esc(n)}" ${n === sel ? 'selected' : ''}>${esc(n)}</option>`).join('');
  nowSel.innerHTML = opts(keep[0]); prevSel.innerHTML = opts(keep[1]);
  const showOpts = () => {
    const c = nowSel.value; if (!c) { $('#lh-opts').innerHTML = ''; return; }
    const list = (DATA.options || []).filter((o) => o.campaign === c);
    $('#lh-opts').innerHTML = list.length ? `옮긴 옵션 (지금 '${esc(c)}' 에 연결된 ${list.length}개 · 옮긴 것만 체크):<div style="display:flex;flex-wrap:wrap;gap:4px 14px;margin-top:4px">${list.map((o) => `<label class="chk"><input type="checkbox" data-lh-oid="${esc(o.option_id)}" checked> ${esc(o.option_id)} <span class="sub">${esc(String(o.option_name || o.product_name || '').slice(0, 40))}</span></label>`).join('')}</div>` : `'${esc(c)}' 에 연결된 옵션이 없습니다`;
  };
  nowSel.onchange = showOpts; showOpts();
  const rows = S.linkHistoryList(DATA);
  $('#lh-list').innerHTML = rows.length ? `<div class="sub" style="margin-bottom:4px">저장된 기록 (그 날까지는 예전 캠페인 줄에 넣습니다)</div><table class="tbl"><thead><tr><th class="l">옵션ID</th><th class="l">지금 캠페인</th><th class="l">예전 캠페인</th><th>이 날까지 예전 캠페인</th><th></th></tr></thead><tbody>${rows.map((r) => `<tr><td class="l num">${esc(r.option_id)}</td><td class="l">${esc(r.linked)}</td><td class="l">${esc(r.campaign)}</td><td class="num">${esc(r.until)}</td><td><button class="btn sm" data-lh-del="${esc(r.option_id)}">지우기</button></td></tr>`).join('')}</tbody></table>` : '';
  $$('#lh-list button[data-lh-del]').forEach((b) => b.onclick = async () => { const dd = await reload(); S.clearLinkHistory(dd, [b.dataset.lhDel]); await S.save(dd); await refreshAll(); renderLinkHistCard(); msg('#lh-msg', '기록을 지웠습니다', 'ok'); });
}
$('#lh-save').onclick = async () => {
  const now = $('#lh-now').value, prev = $('#lh-prev').value, date = $('#lh-date').value;
  if (!now || !prev || now === prev) { msg('#lh-msg', '지금 캠페인과 그 전 캠페인을 다르게 고르세요', 'err'); return; }
  const ids = $$('#lh-opts input[data-lh-oid]').filter((x) => x.checked).map((x) => x.dataset.lhOid);
  try {
    const dd = await reload(); const r = S.setLinkHistory(dd, ids, prev, date); await S.save(dd); await refreshAll(); renderLinkHistCard();
    msg('#lh-msg', `저장했습니다: 옵션 ${r.options}개는 ${r.until.slice(5).replace('-', '/')}까지 '${prev}', ${date.slice(5).replace('-', '/')}부터 '${now}' 줄에 들어갑니다`, 'ok');
  } catch (e) { msg('#lh-msg', e.message, 'err'); }
};
$('#lh-card').addEventListener('toggle', () => { if ($('#lh-card').open) renderLinkHistCard(); });

/* ===== 트래픽 슬롯 설정 ===== */
// 트래픽 슬롯 칸은 접힘이 기본. 펼친 상태는 기억한다
try { $('#tr-details').open = localStorage.getItem('cc-tr-open') === '1'; } catch { /* 무시 */ }
$('#tr-details').addEventListener('toggle', () => { try { localStorage.setItem('cc-tr-open', $('#tr-details').open ? '1' : '0'); } catch { /* 무시 */ } if ($('#tr-details').open) renderTrafficPanel(); });
$('#tr-add').onclick = async () => {
  const camp = $('#tr-camp').value.trim(), start = $('#tr-start').value, end = $('#tr-end').value, slots = Number($('#tr-slots').value);
  if (!camp || !start || !slots) { msg('#tr-msg', '캠페인 · 시작일 · 슬롯 수를 넣어 주세요', 'err'); return; }
  if (end && end < start) { msg('#tr-msg', '종료일이 시작일보다 빠릅니다', 'err'); return; }
  const d = await reload(); S.addTraffic(d, { campaign: camp, start, end, slots, memo: $('#tr-memo').value }); await S.save(d); await reload();
  msg('#tr-msg', '추가됨', 'ok'); $('#tr-memo').value = ''; renderTrafficPanel(); ledgerCache = computeLedger(DATA, range.start, range.end); renderLedgerTable();
};
function renderTrafficPanel() {
  const d = DATA; const list = [...(d.traffic || [])].sort((a, b) => (b.end ? 0 : 1) - (a.end ? 0 : 1) || b.start.localeCompare(a.start));
  $('#camp-list-tr').innerHTML = S.campaigns(d).map((c) => `<option value="${esc(c)}">`).join('');
  if (!$('#tr-start').value) $('#tr-start').value = localIso(yday);
  const active = list.filter((t) => !t.end || t.end >= localIso(yday));
  $('#tr-summary').textContent = active.length ? `진행 중 ${active.length}건 · ${active.reduce((a, t) => a + t.slots, 0)}슬롯` : '설정 없음';
  const tb = $('#tr-table tbody'); tb.innerHTML = '';
  for (const t of list) {
    const tr = document.createElement('tr'); const ongoing = !t.end;
    tr.innerHTML = `<td class="l">${esc(t.campaign)}</td><td class="l"><input type="date" data-k="start" value="${t.start}"></td><td class="l"><input type="date" data-k="end" value="${t.end}"> ${ongoing ? '<span class="pill traffic">진행 중</span>' : ''}</td><td><input type="number" data-k="slots" value="${t.slots}" class="tiny" min="1"></td><td class="l"><input type="text" data-k="memo" value="${esc(t.memo)}" style="width:180px"></td><td class="actions"><button class="btn primary sm">저장</button> ${ongoing ? '<button class="btn sm" data-stop>어제부로 종료</button>' : ''} <button class="btn danger sm">삭제</button></td>`;
    const btns = tr.querySelectorAll('button'); const save = btns[0], del = btns[btns.length - 1], stop = tr.querySelector('[data-stop]');
    const g = (k) => tr.querySelector(`[data-k=${k}]`).value;
    save.onclick = async () => { const dd = await reload(); S.addTraffic(dd, { id: t.id, campaign: t.campaign, start: g('start'), end: g('end'), slots: Number(g('slots')), memo: g('memo') }); await S.save(dd); await reload(); renderTrafficPanel(); ledgerCache = computeLedger(DATA, range.start, range.end); renderLedgerTable(); msg('#tr-msg', '저장됨', 'ok'); };
    if (stop) stop.onclick = async () => { const dd = await reload(); S.addTraffic(dd, { ...t, end: localIso(yday) }); await S.save(dd); await reload(); renderTrafficPanel(); ledgerCache = computeLedger(DATA, range.start, range.end); renderLedgerTable(); };
    del.onclick = async () => { if (confirm('이 트래픽 설정을 삭제할까요?')) { const dd = await reload(); S.deleteTraffic(dd, t.id); await S.save(dd); await reload(); renderTrafficPanel(); ledgerCache = computeLedger(DATA, range.start, range.end); renderLedgerTable(); } };
    tb.appendChild(tr);
  }
}
// 위쪽 가로 스크롤바(아래 표와 동기화) + 렌더 후 가장 최근 날짜(오른쪽 끝)가 보이도록
function syncLedgerScroll(toEnd) {
  const wrap = $('#lg-wrap'), top = $('#lg-topscroll'), inner = $('#lg-topscroll-inner'); if (!wrap || !top) return;
  inner.style.width = $('#lg-table').scrollWidth + 'px';
  if (toEnd) requestAnimationFrame(() => { wrap.scrollLeft = wrap.scrollWidth; top.scrollLeft = wrap.scrollLeft; });
}
{ let lock = false; $('#lg-topscroll').addEventListener('scroll', () => { if (lock) return; lock = true; $('#lg-wrap').scrollLeft = $('#lg-topscroll').scrollLeft; lock = false; }); $('#lg-wrap').addEventListener('scroll', () => { if (lock) return; lock = true; $('#lg-topscroll').scrollLeft = $('#lg-wrap').scrollLeft; lock = false; }); window.addEventListener('resize', () => syncLedgerScroll(false)); }
$('#lg-hide-empty').onchange = renderLedgerTable; $('#lg-action').onchange = renderLedgerTable;
$('#lg-csv').onclick = () => {
  const led = ledgerCache; if (!led) return;
  const lines = [['캠페인', '항목', ...led.dates].map(csvEsc).join(',')];
  for (const c of led.campaigns) for (const mt of led.metrics) lines.push([c.campaign, mt.label, ...led.dates.map((d) => c.days[d] ? Math.round(c.days[d][mt.key] * 10000) / 10000 : '')].map(csvEsc).join(','));
  lines.push(['전체', '전체 순이익 (광고비·광고 외 지출 차감)', ...led.dates.map((d) => Math.round((led.daily[d]?.profit_net || 0) * 100) / 100)].join(','));
  download(`광고장부_${led.start}_${led.end}.csv`, lines.join('\n'));
};

/* ===== 캠페인 · 옵션 ===== */
$('#opt-search').oninput = () => renderOptions(); $('#opt-filter').onchange = () => renderOptions();
$('#opt-new-toggle').onclick = () => { $('#new-option').style.display = 'flex'; $('#no-id').focus(); };
$('#opt-save-all').onclick = saveAllDirty;
document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && location.hash.startsWith('#options')) { e.preventDefault(); saveAllDirty(); } });
$('#opt-dirty-cancel').onclick = () => renderOptions();
$('#opt-help-toggle').onclick = (e) => { e.preventDefault(); const h = $('#opt-help'); h.style.display = h.style.display === 'none' ? '' : 'none'; };
$('#opt-bulk-toggle').onclick = () => { const b = $('#opt-bulk'); b.style.display = b.style.display === 'none' ? 'flex' : 'none'; b.closest('.card').querySelector('details.inline').open = false; };
document.addEventListener('click', (e) => { $$('details.inline[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; }); });
$('#opt-new-save').onclick = async () => {
  const id = $('#no-id').value.trim(); if (!id) { msg('#opt-msg', '옵션ID 를 넣어 주세요', 'err'); return; }
  const d = await reload(); S.upsertOption(d, { option_id: id, product_name: $('#no-name').value, campaign: $('#no-camp').value });
  if ($('#no-margin').value !== '') S.setMargin(d, id, parseNumber($('#no-margin').value) || 0, '');
  await S.save(d); ['#no-id', '#no-name', '#no-camp', '#no-margin'].forEach((s) => $(s).value = ''); msg('#opt-msg', '추가됨', 'ok'); refreshAll();
};
function suggestions() {
  // 같은 상품(판매 리포트의 상품명)의 다른 옵션이 캠페인에 연결돼 있으면 그 캠페인을 제안
  const d = DATA; const prod = S.productNames(d); const byProd = {};
  for (const o of d.options) (byProd[prod[o.option_id] || ''] ||= []).push(o);
  const sug = {}; const groups = {};
  for (const [pn, list] of Object.entries(byProd)) {
    const camps = {}; for (const o of list) if (o.campaign) camps[o.campaign] = (camps[o.campaign] || 0) + 1;
    const best = Object.entries(camps).sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    const margins = new Set(list.filter((o) => o.campaign).map((o) => S.marginLookup(d)(o.option_id, localIso(today))).filter((m) => m > 0));
    groups[pn] = { options: list, campaign: best, margin: margins.size === 1 ? [...margins][0] : null, mapped: list.filter((o) => o.campaign).length };
    if (best) for (const o of list) if (!o.campaign) sug[o.option_id] = best;
  }
  return { sug, groups, prod };
}
// 옵션 줄의 입력값을 데이터에 반영 (저장은 호출한 쪽에서). 무엇을 바꿨는지 글자로 돌려준다
function applyRow(dd, tr) {
  const o = tr._opt; const g = (k) => tr.querySelector(`[data-k=${k}]`).value; const parts = [];
  const cur = dd.options.find((x) => x.option_id === o.option_id);
  if (!cur || cur.campaign !== g('campaign').trim()) parts.push('캠페인');
  if (!cur || cur.product_name !== g('product_name').trim()) parts.push('상품명');
  S.upsertOption(dd, { option_id: o.option_id, product_name: g('product_name'), campaign: g('campaign') });
  if (g('margin') !== '') { S.setMargin(dd, o.option_id, parseNumber(g('margin')) || 0, g('effective_from') || '', g('note')); parts.push(`마진 ${fmtInt(parseNumber(g('margin')) || 0)}원${g('effective_from') ? ' ' + g('effective_from') + '부터' : ''}`); }
  return parts.join(' · ');
}
// 저장한 줄을 다시 그린 뒤 초록색으로 잠깐 표시 (적용됐는지 바로 보이게)
function flashSaved(ids) {
  const set = new Set(ids.map(String)); let first = null;
  for (const tr of $$('#options-table tbody tr')) { if (!tr._opt || !set.has(String(tr._opt.option_id))) continue; tr.classList.add('saved'); const c = tr.querySelector('td'); if (c && !c.querySelector('.saved-badge')) c.insertAdjacentHTML('beforeend', '<div class="saved-badge">✓ 저장됨</div>'); first ||= tr; setTimeout(() => tr.classList.remove('saved'), 2500); }
  return first;
}
function dirtyRows() { return $$('#options-table tbody tr.dirty'); }
function updateDirtyBar() {
  const rows = dirtyRows(); const n = rows.length; const bar = $('#opt-dirtybar'); if (!bar) return;
  bar.style.display = n ? 'flex' : 'none'; $('#opt-dirty-n').textContent = n; $('#opt-save-all').textContent = `입력한 ${n}개 모두 저장`;
  const byCamp = {}; for (const r of rows) { const k = r._opt.campaign || '(캠페인 없음)'; byCamp[k] = (byCamp[k] || 0) + 1; }
  $$('#options-table tr.camphdr').forEach((tr) => { const k = byCamp[tr.dataset.camp] || 0; tr.querySelector('.camp-dirty-n').textContent = k; tr.querySelector('.camp-save').classList.toggle('primary', k > 0); });
}
async function saveAllDirty() {
  const rows = dirtyRows(); if (!rows.length) { toast('바뀐 줄이 없습니다', ''); return; }
  const dd = await reload(); const ids = [];
  for (const tr of rows) { applyRow(dd, tr); ids.push(tr._opt.option_id); tr.classList.remove('dirty'); }
  await S.save(dd); await reload(); renderOptions(); renderFoot(); flashSaved(ids);
  toast(`${ids.length}개 저장됨`); msg('#opt-msg', `${ids.length}개 저장됨: ${ids.join(', ')}`, 'ok');
}
/* ===== 마진 엑셀 (양식 받기 · 올리기) ===== */
function mxOptions() {   // 위 '캠페인' 상자에서 고른 것 기준
  const v = $('#opt-camp').value; const st = S.campaignStatus(DATA); const run = (c) => S.isRunning(st, c);
  const list = DATA.options.filter((o) => v === '' ? o.campaign && run(o.campaign) : v === '__none' ? !o.campaign : v === '__idle' ? o.campaign && !run(o.campaign) : o.campaign === v);
  const order = S.sortCampaigns([...new Set(list.map((o) => o.campaign || ''))]);
  return list.sort((a, b) => (order.indexOf(a.campaign || '') - order.indexOf(b.campaign || '')) || ((a.sort_order ?? 0) - (b.sort_order ?? 0)));
}
$('#opt-mx-dl').onclick = async () => {
  const opts = mxOptions(); if (!opts.length) { msg('#opt-msg', '고른 캠페인에 옵션이 없습니다', 'err'); return; }
  const rows = MX.marginTemplateRows(DATA, opts, localIso(today), S.optionFacts(DATA));
  const bytes = await makeXlsx([{ name: '마진 입력', rows, widths: [16, 16, 40, 34, 10, 10, 13, 20] }, { name: '설명', rows: MX.MARGIN_GUIDE, widths: [130], headerRows: 1 }]);
  const v = $('#opt-camp').value; const tag = v && !v.startsWith('__') ? v.replace(/[\\/:*?"<>|]/g, '').slice(0, 30) : v === '__none' ? '캠페인없음' : '전체';
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })); a.download = `마진입력_${tag}_${localIso(today)}.xlsx`; a.click();
};
let mxParsed = null;
// 소싱계산기(또는 기억해 둔 이름)로 짝짓기 화면: 확실한 짝은 미리 골라 두고, 애매한 줄은 '확인 필요' 로 직접 고르게
function mxSrcRender({ rows, list, source, file = '', remember = false, box = '#opt-mx-box' }) {
  const o = Object.fromEntries(DATA.options.map((x) => [x.option_id, x])); const facts = S.optionFacts(DATA);
  const nm = (id) => esc(S.optionPartOf(facts[id]?.option_name || o[id]?.product_name || '').trim().slice(0, 70) || id);
  const corder = S.sortCampaigns([...new Set(rows.map((r) => r.campaign))]); const sorted = [...rows].sort((a, b) => (corder.indexOf(a.campaign) - corder.indexOf(b.campaign)) || (Number(a.sure) - Number(b.sure)));   // 캠페인 순, 그 안에서 노란 줄 먼저
  const nSure = rows.filter((r) => r.sure).length, nAsk = rows.length - nSure;
  const optList = (r) => { const top = r.ranked.map((x) => x.name); const rest = list.map((x) => x.name).filter((n) => !top.includes(n)); return `<option value="">(넣지 않음)</option>${r.ranked.map((x, i) => `<option value="${esc(x.name)}" ${r.pick === x.name ? 'selected' : ''}>${i === 0 && !r.sure ? '추천 · ' : ''}${esc(x.name)} — ${fmtInt(x.margin)}원 (${Math.round(x.score * 100)}%)</option>`).join('')}${rest.length ? `<option disabled>── 그 밖의 이름 ──</option>${rest.map((n) => { const x = list.find((y) => y.name === n); return `<option value="${esc(n)}">${esc(n)} — ${fmtInt(x.margin)}원</option>`; }).join('')}` : ''}`; };
  $(box).innerHTML = `<div class="card" style="padding:10px 12px"><b>${esc(source)}로 마진 넣기</b> <span class="sub">${esc(file)} · 확실한 짝 ${nSure} · 확인 필요 ${nAsk}</span>
    <div class="sub" style="margin-top:4px">옵션명과 소싱계산기 이름을 비교했습니다 (치수·길이·개수는 같아야 하고, 25YD = 22.86m · 1.0cm = 1cm · 띄어쓰기·순서는 무시). <b style="color:#b45309">노란 줄</b>은 확실하지 않아 비워 두었으니 칸에서 골라 주세요. 마진이 없던 옵션은 처음부터, 있던 옵션은 오늘부터.</div>
    ${nAsk ? `<div class="row" style="margin-top:4px;gap:6px"><button class="btn sm" id="mx-src-suggest">노란 줄 모두 추천대로 고르기</button></div>` : ''}
    <div class="tablewrap" style="max-height:420px;margin-top:6px"><table><thead><tr><th class="l">캠페인</th><th class="l">옵션ID</th><th class="l">옵션</th><th>지금 마진</th><th class="l">소싱계산기 짝 (마진)</th></tr></thead><tbody>${sorted.map((r) => `<tr style="${r.sure ? '' : 'background:#fff7e0'}"><td class="l sub">${esc(r.campaign)}</td><td class="l num">${esc(r.option_id)}</td><td class="l">${nm(r.option_id)}</td><td class="num sub">${r.cur ? fmtInt(r.cur) : '-'}</td><td class="l"><select data-mx-opt="${esc(r.option_id)}" data-mx-top="${esc(r.ranked[0]?.name || '')}" style="max-width:460px">${optList(r)}</select></td></tr>`).join('')}</tbody></table></div>
    ${remember ? `<label class="chk" style="margin-top:6px"><input type="checkbox" id="opt-mx-remember" checked> 아무 옵션과도 짝짓지 않은 이름은 기억해 두었다가, 새 캠페인 옵션이 들어오면 확실한 것은 자동으로 넣고 애매한 것은 이 화면처럼 골라 달라고 알리기</label>` : ''}
    <div class="row" style="margin-top:6px;gap:6px"><button class="btn primary sm" id="mx-src-apply">고른 짝으로 마진 저장</button><button class="btn sm" id="mx-src-close">닫기</button><span class="sub" id="mx-src-n"></span></div></div>`;
  const count = () => { $('#mx-src-n').textContent = `${$$(`${box} [data-mx-opt]`).filter((x) => x.value).length}개 옵션에 넣음`; };
  $$(`${box} [data-mx-opt]`).forEach((x) => x.onchange = count); count();
  const sg = $('#mx-src-suggest'); if (sg) sg.onclick = () => { $$(`${box} [data-mx-opt]`).forEach((x) => { if (!x.value && x.dataset.mxTop) x.value = x.dataset.mxTop; }); count(); };
  $('#mx-src-close').onclick = () => { $(box).innerHTML = ''; };
  $('#mx-src-apply').onclick = async () => {
    const picks = Object.fromEntries($$(`${box} [data-mx-opt]`).map((x) => [x.dataset.mxOpt, x.value]));
    const { items, unmatched } = MX.sourcingItems(rows, picks, list, localIso(today));
    const dd = await reload(); let n = 0;
    for (const x of items) { if (x.status === 'same') continue; S.setMargin(dd, x.option_id, x.margin, x.from, x.note); n++; }
    const rem = remember && $('#opt-mx-remember')?.checked; if (rem) dd.marginRules = MX.mergeMarginRules(dd.marginRules, unmatched.map((x) => ({ name: x.name, margin: x.margin, tokens: S.nameTokens(x.name) })), localIso(today));
    await S.save(dd); await reload(); $(box).innerHTML = ''; renderFoot(); renderOptions(); msg('#opt-msg', `마진 ${n}개를 저장했습니다${rem ? ` · 아직 짝이 없는 이름 ${dd.marginRules.length}개를 기억해 둠` : ''}`, 'ok');
  };
}
// 옵션 화면: 기억해 둔 이름과 비슷하지만 확실하지 않은 새 옵션 → 골라 달라고
// 판매가가 바뀐 옵션 (Open API 판매가 확인): 마진 = 판매가 − 수수료·물류비(부가세 포함) − 원가 → 판매가 차이 × (1 − 수수료×1.1) 만큼 마진이 바뀜
function priceFee() { try { const v = Number(localStorage.getItem('priceFee')); return v > 0 && v < 50 ? v : 10.8; } catch { return 10.8; } }
function renderPriceChanges() {
  const el = $('#opt-price'); if (!el) return;
  const open = (DATA.priceChanges || []).filter((x) => x.state === 'open'); if (!open.length) { el.innerHTML = ''; return; }
  const lk = S.marginLookup(DATA); const o = Object.fromEntries(DATA.options.map((x) => [x.option_id, x])); const facts = S.optionFacts(DATA); const fee = priceFee() / 100;
  const rows = open.map((x) => { const cur = lk(x.option_id, x.date); return { ...x, cur, sug: cur ? Math.round(cur + (x.to - x.from) * (1 - fee * 1.1)) : '' }; }).sort((a, b) => (b.cur ? 1 : 0) - (a.cur ? 1 : 0) || (o[a.option_id]?.campaign || '').localeCompare(o[b.option_id]?.campaign || ''));
  const nm = (x) => esc([facts[x.option_id]?.product || x.product_name || o[x.option_id]?.product_name || '', facts[x.option_id]?.option_name || x.name || ''].filter(Boolean).join(' · ').slice(0, 70));
  el.innerHTML = `<div class="card" style="padding:10px 12px;margin-bottom:8px;border-color:#f0c36d"><b>💲 판매가가 바뀐 옵션 ${rows.length}개</b> <span class="sub">쿠팡 Open API 판매가 확인 (${esc(DATA.priceMeta?.at?.replace('T', ' ') || '')}). 새 마진 = 지금 마진 + 판매가 차이 × (1 − 수수료 × 1.1). 수수료 <input id="pc-fee" type="number" step="0.1" value="${priceFee()}" style="width:56px">% · 적용일은 바뀐 걸 알아챈 날이라 실제로 바꾼 날과 하루쯤 다를 수 있으니 고쳐 쓰세요.</span>
    <div class="tablewrap" style="max-height:300px;margin-top:6px"><table><thead><tr><th><input type="checkbox" id="pc-all" checked></th><th class="l">캠페인</th><th class="l">옵션ID</th><th class="l">상품 · 옵션</th><th>판매가</th><th>지금 마진</th><th>새 마진</th><th class="l">적용일</th><th></th></tr></thead><tbody>${rows.map((x) => `<tr data-pc="${esc(x.option_id)}"><td><input type="checkbox" data-pc-on ${x.cur ? 'checked' : ''}></td><td class="l sub">${esc(o[x.option_id]?.campaign || '')}</td><td class="l num">${esc(x.option_id)}</td><td class="l">${nm(x)}</td><td class="num">${fmtInt(x.from)} → <b>${fmtInt(x.to)}</b> <span class="sub">(${x.to > x.from ? '+' : ''}${fmtInt(x.to - x.from)})</span></td><td class="num sub">${x.cur ? fmtInt(x.cur) : '-'}</td><td><input type="number" data-pc-m value="${x.sug}" style="width:80px" placeholder="직접"></td><td><input type="date" data-pc-d value="${esc(x.date)}"></td><td><button class="btn sm" data-pc-skip>무시</button></td></tr>`).join('')}</tbody></table></div>
    <div class="row" style="margin-top:6px;gap:6px"><button class="btn primary sm" id="pc-apply">고른 옵션 마진 바꾸기</button><button class="btn sm" id="pc-skip-all">모두 무시</button><span class="sub">마진이 없던 옵션은 새 마진을 직접 적어야 저장됩니다.</span></div></div>`;
  const done = async (ids, state, set) => { const dd = await reload(); let n = 0; for (const c of dd.priceChanges || []) if (c.state === 'open' && ids.includes(c.option_id)) { if (set) { const v = set[c.option_id]; if (!v) continue; S.setMargin(dd, c.option_id, v.m, v.d, `판매가 ${c.from}→${c.to}원`); } c.state = state; n++; } await S.save(dd); await reload(); renderFoot(); renderOptions(); return n; };
  $('#pc-fee').onchange = () => { try { localStorage.setItem('priceFee', String(Number($('#pc-fee').value) || 10.8)); } catch { /* 무시 */ } renderPriceChanges(); };
  $('#pc-all').onchange = () => { for (const c of el.querySelectorAll('[data-pc-on]')) c.checked = $('#pc-all').checked; };
  for (const b of el.querySelectorAll('[data-pc-skip]')) b.onclick = () => done([b.closest('tr').dataset.pc], 'ignored');
  $('#pc-skip-all').onclick = async () => { if (!confirm(`판매가 알림 ${rows.length}개를 모두 무시할까요? (마진은 그대로)`)) return; await done(rows.map((x) => x.option_id), 'ignored'); };
  $('#pc-apply').onclick = async () => {
    const set = {}; for (const tr of el.querySelectorAll('tr[data-pc]')) { if (!tr.querySelector('[data-pc-on]').checked) continue; const m = Number(tr.querySelector('[data-pc-m]').value); const d = tr.querySelector('[data-pc-d]').value; if (Number.isFinite(m) && tr.querySelector('[data-pc-m]').value !== '' && d) set[tr.dataset.pc] = { m, d }; }
    const ids = Object.keys(set); if (!ids.length) { msg('#opt-msg', '바꿀 옵션을 고르고 새 마진을 적어 주세요', 'err'); return; }
    const n = await done(ids, 'done', set); msg('#opt-msg', `판매가가 바뀐 옵션 ${n}개의 마진을 바꿨습니다 (적용일부터)`, 'ok');
  };
}
function renderRuleSuggest() {
  const el = $('#opt-mx-rule'); if (!el) return; if ($('#opt-mx-box').innerHTML) { el.innerHTML = ''; return; }
  const sug = S.marginRuleSuggestions(DATA).filter((x) => !x.sure);
  if (!sug.length) { el.innerHTML = (DATA.marginRules || []).length ? `<div class="sub" style="margin-bottom:6px">기억해 둔 소싱계산기 이름 ${DATA.marginRules.length}개 — 새 캠페인 옵션이 들어오면 마진을 넣습니다 <a href="#" id="mx-rules-clear">지우기</a></div>` : ''; const c = $('#mx-rules-clear'); if (c) c.onclick = async (ev) => { ev.preventDefault(); if (!confirm('기억해 둔 이름을 모두 지울까요?')) return; const dd = await reload(); dd.marginRules = []; await S.save(dd); await reload(); renderOptions(); }; return; }
  const list = DATA.marginRules.map((r) => ({ name: r.name, margin: r.margin }));
  el.innerHTML = `<div class="notice" style="margin-bottom:6px">🔎 새로 들어온 옵션 ${sug.length}개가 기억해 둔 소싱계산기 이름과 비슷하지만 확실하지 않습니다 <button class="btn sm" id="mx-rule-open">짝 골라 마진 넣기</button></div>`;
  $('#mx-rule-open').onclick = () => { const o = Object.fromEntries(DATA.options.map((x) => [x.option_id, x])); mxSrcRender({ rows: sug.map((x) => ({ option_id: x.option_id, campaign: o[x.option_id]?.campaign || '', ranked: x.ranked, pick: '', sure: false, has: false, cur: 0 })), list, source: '기억해 둔 소싱계산기 이름' }); el.innerHTML = ''; };
}
$('#opt-mx-file').onchange = async (ev) => {
  const fl = ev.target.files[0]; ev.target.value = ''; if (!fl) return;
  try {
    const buf = await fl.arrayBuffer(); let recs = [];
    try { recs = await fileToRecords(buf, fl.name, ['옵션', '마진']); } catch { /* 소싱계산기만 있는 파일 */ }
    let r = recs.length ? MX.parseMarginRecords(recs, DATA, { year: today.getFullYear() }) : null;
    if (!r || r.error || !r.items.length) {   // '새 마진' 이 비어 있으면: 같은 파일의 소싱계산기 시트(C열 이름 · 해외사입 마진)로
      const sheets = /\.xlsx$/i.test(fl.name) ? await parseXlsx(buf) : []; const sh = sheets.find((s) => /소싱/.test(s.name || '')) || sheets.find((s) => MX.parseSourcingMargins(s.rows)?.length);
      const list = sh ? MX.parseSourcingMargins(sh.rows) : null;
      if (list?.length) { const m = MX.matchSourcingMargins(DATA, list, localIso(today)); mxSrcRender({ rows: m.rows, list, source: `'${sh.name || '소싱계산기'}' 시트`, file: fl.name, remember: true }); return; }
      else if (r?.error) throw new Error(r.error); else if (!r) throw new Error("'옵션ID' 와 '새 마진' 칸이 있는 표나 소싱계산기 시트를 찾지 못했습니다");
    }
    mxParsed = r;
    { const st = S.campaignStatus(DATA); const names = [...new Set([...Object.keys(st), ...DATA.options.map((x) => x.campaign).filter(Boolean)])];
      const startOf = (c) => Object.keys(DATA.ads || {}).filter((dt) => DATA.ads[dt]?.[c]).sort()[0] || '';
      MX.planCampaignMoves(DATA, r.items, { names, status: st, startOf, today: localIso(today) }); }
    const o = Object.fromEntries(DATA.options.map((x) => [x.option_id, x])); const facts = S.optionFacts(DATA);
    const act = r.items.filter((x) => x.status !== 'same' || x.move); const lkNow = S.marginLookup(DATA); const nMove = r.items.filter((x) => x.move).length;
    const nm = (id) => esc([facts[id]?.product || o[id]?.product_name || '', facts[id]?.option_name || ''].filter(Boolean).join(' · ').slice(0, 60));
    $('#opt-mx-box').innerHTML = `<div class="card" style="padding:10px 12px"><b>마진 엑셀 미리보기</b> <span class="sub">${esc(fl.name)} · 새로 ${r.items.filter((x) => x.status === 'new').length} · 바뀜 ${r.items.filter((x) => x.status === 'change').length} · 같음 ${r.items.filter((x) => x.status === 'same').length}${r.unknown.length ? ` · 아직 목록에 없는 옵션ID ${r.unknown.length}개(아래에서 고름)` : ''}${r.bad.length ? ` · 못 읽은 줄 ${r.bad.length}개` : ''}</span>
      ${nMove ? `<div class="sub" style="margin-top:4px">🔀 운영하지 않는 예전 캠페인에 붙어 있던 옵션 ${nMove}개를 엑셀의 캠페인(운영 중)으로 옮깁니다. 옮긴 날 전의 판매는 예전 캠페인 그대로이고, 마진이 있던 옵션은 새 캠페인 시작일부터 새 마진을 씁니다.</div>` : ''}${r.items.some((x) => x.camp && !x.fromSet && x.from && !x.move) ? `<div class="sub" style="margin-top:4px">이미 마진이 있던 옵션은 적용일을 비워 두었으면 엑셀의 캠페인(운영 중) 시작일부터 새 마진을 씁니다 (그 전 장부는 예전 마진 그대로).</div>` : ''}
      ${r.sourcing ? `<div class="sub" style="margin-top:4px">'${esc(r.sourcing)}' 시트의 이름과 마진(해외사입)으로 옵션명 낱말이 똑같은 옵션에 넣습니다. 마진이 없던 옵션은 처음부터, 이미 있던 옵션은 오늘부터.</div>` : ''}
      ${r.unmatched?.length ? `<label class="chk" style="margin-top:4px"><input type="checkbox" id="opt-mx-remember" checked> 목록에 아직 없는 이름 ${r.unmatched.length}개(${r.unmatched.slice(0, 6).map((x) => esc(x.name)).join(', ')}${r.unmatched.length > 6 ? ' …' : ''})는 기억해 두었다가, 새 캠페인 옵션이 들어오면 마진을 자동으로 넣기</label>` : ''}
      ${r.bad.length ? `<div class="msg err" style="margin-top:4px">${r.bad.slice(0, 8).map(esc).join('<br>')}</div>` : ''}${r.unknownItems?.length ? (() => { const st = S.campaignStatus(DATA); const names = [...new Set([...Object.keys(st), ...DATA.options.map((x) => x.campaign).filter(Boolean)])]; for (const u of r.unknownItems) u.camp = MX.resolveCampaign(u.campaign, names); const byC = {}; for (const u of r.unknownItems) byC[u.camp || '(캠페인 모름)'] = (byC[u.camp || '(캠페인 모름)'] || 0) + 1;
        return `<label class="chk" style="margin-top:4px"><input type="checkbox" id="opt-mx-unknown" checked> 아직 목록에 없는 옵션 ${r.unknownItems.length}개도 마진 저장 — ${Object.entries(byC).map(([c, n]) => `${esc(c)} ${n}개`).join(' · ')}${r.unknownItems.some((u) => u.camp) ? ' (캠페인을 알면 옵션 목록에도 그 캠페인으로 넣음)' : ''}</label><div class="sub" style="font-size:11.5px">옵션ID: ${r.unknownItems.slice(0, 12).map((u) => esc(u.option_id)).join(', ')}${r.unknownItems.length > 12 ? ' …' : ''}</div>`; })() : ''}
      ${act.length ? `<div class="tablewrap" style="max-height:300px;margin-top:6px"><table><thead><tr><th class="l">캠페인</th><th class="l">옵션ID</th><th class="l">상품 · 옵션</th><th>지금 마진</th><th>새 마진</th><th class="l">적용일</th></tr></thead><tbody>${act.slice(0, 500).map((x) => `<tr><td class="l sub">${x.move ? `<s>${esc(x.move.from || '(없음)')}</s> → <b style="color:var(--ink)">${esc(x.camp)}</b> <span style="font-size:11px">(${esc(x.move.start)} 부터)</span>` : esc(o[x.option_id]?.campaign || '')}</td><td class="l num">${esc(x.option_id)}</td><td class="l">${nm(x.option_id)}</td><td class="num sub">${(() => { const v = lkNow(x.option_id, localIso(today)); return v ? fmtInt(v) : '-'; })()}</td><td class="num"><b>${fmtInt(x.margin)}</b></td><td class="l">${x.from || '<span class="sub">처음부터</span>'}</td></tr>`).join('')}</tbody></table></div>` : '<div class="sub" style="margin-top:4px">바꿀 마진이 없습니다 (모두 같음)</div>'}
      <div class="row" style="margin-top:6px;gap:6px"><button class="btn primary sm" id="opt-mx-apply" ${act.length || r.unmatched?.length || r.unknownItems?.length ? '' : 'disabled'}>${act.length + (r.unknownItems?.length || 0)}개 저장${r.unmatched?.length ? ' (+ 이름 기억)' : ''}</button><button class="btn sm" id="opt-mx-cancel">닫기</button></div></div>`;
    $('#opt-mx-cancel').onclick = () => { mxParsed = null; $('#opt-mx-box').innerHTML = ''; };
    $('#opt-mx-apply').onclick = async () => {
      const dd = await reload(); let n = 0;
      let moved = 0;
      for (const x of mxParsed.items) {
        if (x.move) { const o = dd.options.find((y) => y.option_id === x.option_id); if (o && o.campaign !== x.camp) { if (x.move.from) S.setLinkHistory(dd, [x.option_id], x.move.from, x.move.start); o.campaign = x.camp; moved++; } }
        if (x.status === 'same') continue; S.setMargin(dd, x.option_id, x.margin, x.from, x.note || '엑셀 마진 올리기'); n++;
      }
      if (mxParsed.unknownItems?.length && $('#opt-mx-unknown')?.checked) for (const u of mxParsed.unknownItems) {
        S.setMargin(dd, u.option_id, u.margin, u.from, u.note || '엑셀 마진 올리기'); n++;
        if (u.camp && !dd.options.some((o) => o.option_id === u.option_id)) S.upsertOption(dd, { option_id: u.option_id, product_name: u.name || u.option_id, campaign: u.camp, source: 'manual' });
      }
      const remember = mxParsed.unmatched?.length && $('#opt-mx-remember')?.checked; if (remember) dd.marginRules = MX.mergeMarginRules(dd.marginRules, mxParsed.unmatched, localIso(today));
      await S.save(dd); await reload(); mxParsed = null; $('#opt-mx-box').innerHTML = ''; renderFoot(); renderOptions(); msg('#opt-msg', `마진 ${n}개를 저장했습니다${moved ? ` · 옵션 ${moved}개를 운영 중인 캠페인으로 옮김` : ''}${remember ? ` · 아직 목록에 없는 이름 ${dd.marginRules.length}개를 기억해 둠 (옵션이 들어오면 자동으로 마진)` : ''}`, 'ok');
    };
  } catch (e) { $('#opt-mx-box').innerHTML = `<div class="msg err">${esc(e.message)}</div>`; }
};
function renderOptions() {
  const d = DATA; try { renderRuleSuggest(); } catch (e) { console.warn(e); } try { renderPriceChanges(); } catch (e) { console.warn(e); }
  const nUnlisted = renderUnlisted();
  const lookup = S.marginLookup(d); const todayIso = localIso(today);
  const since = addDays(localIso(yday), -29); const soldRecently = new Set(); const soldQty = {};
  for (const [date, day] of Object.entries(d.sales)) for (const r of Object.values(day)) { if (date >= since && r.quantity > 0) { soldRecently.add(r.option_id); soldQty[r.option_id] = (soldQty[r.option_id] || 0) + r.quantity; } }
  const q = $('#opt-search').value.trim().toLowerCase(); const f = $('#opt-filter').value; const grouped = $('#opt-group').checked;
  // 캠페인 선택 상자 (번호순). 선택돼 있으면 그 캠페인 옵션만
  const campSel = $('#opt-camp'); const curCamp = campSel.value;
  const status = S.campaignStatus(d); const running = (c) => S.isRunning(status, c);
  const linkedCamps = S.sortCampaigns([...new Set(d.options.map((o) => o.campaign).filter(Boolean))]);
  const idleCamps = linkedCamps.filter((c) => !running(c)); const idleOpts = d.options.filter((o) => o.campaign && !running(o.campaign)).length;
  campSel.innerHTML = '<option value="">운영 중인 캠페인 전체</option>' + linkedCamps.filter(running).map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('') + '<option value="__none">(캠페인 없음)</option>' + (idleCamps.length ? `<option value="__idle">⏸ 중단·삭제된 캠페인 (${idleCamps.length}개 · 옵션 ${idleOpts}개)</option>` : '');
  campSel.value = [...campSel.options].some((o) => o.value === curCamp) ? curCamp : '';
  const onlyCamp = campSel.value;
  // 오늘 최근 캠페인으로 옮긴 옵션 안내
  const todayAll = (d.relinks || []).filter((r) => r.when === todayIso); const relBox = $('#opt-relink');
  const todayRel = todayAll.filter((r) => r.why !== 'sibling'); const todaySib = todayAll.filter((r) => r.why === 'sibling');
  const todayAdd = (d.autoAdded || []).filter((r) => r.when === todayIso);
  const todayLink = (d.autoLinked || []).filter((r) => r.when === todayIso);
  const todayResale = (d.removedResale || []).filter((r) => r.when === todayIso);
  const todayRev = (d.revertedLinks || []).filter((r) => r.when === todayIso);
  const todayPrune = (d.prunedOptions || []).filter((r) => r.when === todayIso);
  const todayRestP = (d.restoredPrune || []).filter((r) => r.when === todayIso);
  if (relBox) { if (todayRel.length || todayAdd.length || todayLink.length || todaySib.length || todayResale.length || todayRev.length || todayPrune.length || todayRestP.length) { const pairs = {}; for (const r of todayRel) { const k = `${r.from || '(없음)'} → ${r.to}`; pairs[k] = (pairs[k] || 0) + 1; } relBox.style.display = '';
      const parts = [];
      if (todayRel.length) parts.push(`🔁 오늘 옵션 ${todayRel.length}개를 최근 광고 캠페인으로 옮겼습니다: ` + Object.entries(pairs).map(([k, n]) => `${esc(k)} (${n}개)`).join(' · ') + ` <span class="sub">— 광고 보고서·광고센터에서 그 캠페인이 이 옵션을 광고한 것이 확인돼서입니다. 마진은 그대로입니다.</span>`);
      if (todayAdd.length) { const by = {}; for (const a of todayAdd) by[a.campaign] = (by[a.campaign] || 0) + 1; parts.push(`➕ 오늘 광고 보고서·광고센터에서 옵션 ${todayAdd.length}개를 목록에 넣었습니다: ` + Object.entries(by).map(([c, n]) => `${esc(c)} (${n}개)`).join(' · ') + ` <span class="sub">— 마진이 비어 있으니 '마진 없는 옵션' 에서 넣어 주세요.</span>`); }
      if (todayLink.length) { const by = {}; for (const a of todayLink) by[a.campaign] = (by[a.campaign] || 0) + 1; parts.push(`🔗 오늘 같은 상품의 다른 옵션ID(윙 판매 등) ${todayLink.length}개를 그 상품의 캠페인 장부에 넣었습니다 (쿠팡 광고에는 안 넣음): ` + Object.entries(by).map(([c, n]) => `${esc(c)} (${n}개)`).join(' · ') + ' <span class="sub">— 윙은 마진이 다르니 마진을 넣어 주세요 (위 노란 알림)</span>'); }
      if (todaySib.length) { const by = {}; for (const r of todaySib) { const k = `${r.from || '(없음)'} → ${r.to}`; by[k] = (by[k] || 0) + 1; } parts.push(`🔗 오늘 같은 상품의 옵션 ${todaySib.length}개를 그 상품 전용 캠페인 장부로 옮겼습니다 (쿠팡 광고는 그대로, 윙 옵션 등): ` + Object.entries(by).map(([k, n]) => `${esc(k)} (${n}개)`).join(' · ') + ' <span class="sub">— 윙은 마진이 다르니 마진을 따로 넣어 주세요</span>'); }
      if (todayRestP.length) parts.push(`↩️ 지난 버전이 광고 보고서만 보고 뺀 옵션 ${todayRestP.length}개를 되살렸습니다 (보고서에는 클릭이 난 옵션만 있어 76·77 같은 옵션이 잘못 빠졌음). 캠페인 옵션은 머리줄의 <b>⟳ 쿠팡에서 옵션 가져오기</b> 로 광고센터 목록을 읽어 확인한 뒤 맞춥니다`);
      if (todayPrune.length) { const by = {}; for (const r of todayPrune) by[r.campaign || '(캠페인 없음)'] = (by[r.campaign || '(캠페인 없음)'] || 0) + 1; parts.push(`🧽 옵션 목록을 정리했습니다: 광고센터 목록에 없거나 자동으로 들어간 마진 없는 옵션 ${todayPrune.length}개를 뺐습니다 (마진 이력은 남겨 둠) — ` + Object.entries(by).slice(0, 10).map(([c, n]) => `${esc(c)} ${n}개`).join(' · ') + (Object.keys(by).length > 10 ? ' 외' : '') + ` <button class="btn sm" id="prune-undo">되돌리기</button>`); }
      if ((d.pruneUnverified || []).length) parts.push(`<span class="sub">광고 보고서·광고센터 상품 목록이 없어 확인하지 못한 캠페인은 그대로 두었습니다: ${d.pruneUnverified.slice(0, 8).map(esc).join(', ')}${d.pruneUnverified.length > 8 ? ' 외' : ''}</span>`);
      if (todayRev.length) parts.push(`↩️ 예전 버전이 같은 상품이라고 자동으로 캠페인 장부에 넣었던 옵션 ${todayRev.length}개(마진 안 넣은 것)를 되돌렸습니다. 장부에 함께 볼 옵션은 각 캠페인 머리줄의 <b>＋ 장부에 옵션 추가</b> 로 직접 넣어 주세요 (넣기 전 판매도 모두 반영)`);
      if (todayResale.length) parts.push(`🧹 오늘 자동으로 들어갔던 반품·재판매 옵션 ${todayResale.length}개를 목록에서 뺐습니다 (마진을 넣은 것·직접 넣은 것은 그대로): ` + todayResale.slice(0, 8).map((r) => `${esc(r.option_id)} ${esc(String(r.name || '').slice(0, 30))} (${esc(r.why)})`).join(' · ') + (todayResale.length > 8 ? ' 외' : '') + ' <span class="sub">— 새 제품인데 빠졌으면 \'팔렸지만 목록에 없는 옵션\'에서 직접 넣으세요</span>');
      relBox.innerHTML = parts.join('<br>');
      const ub = $('#prune-undo'); if (ub) ub.onclick = async () => { if (!confirm('오늘 정리로 뺀 옵션을 모두 되돌릴까요?')) return; const dd = await reload(); const n = S.undoPrune(dd, todayIso); await S.save(dd); await reload(); renderOptions(); renderFoot(); toast(`${n}개 되돌림`); };
    } else relBox.style.display = 'none'; }
  renderCampaignOptionReview(d);
  const camps = S.campaigns(d); const { sug, groups, prod } = suggestions();
  const pass = (o) => {
    const hist = S.marginHistory(d, o.option_id);
    if (f === 'mapped' && !o.campaign) return false; if (f === 'unmapped' && o.campaign) return false;
    if (f === 'nomargin' && hist.length) return false; if (f === 'sold30' && !soldRecently.has(o.option_id)) return false;
    if (f === 'suggest' && !sug[o.option_id]) return false;
    if (onlyCamp === '__none') { if (o.campaign) return false; }
    else if (onlyCamp === '__idle') { if (!o.campaign || running(o.campaign)) return false; }
    else if (onlyCamp) { if (o.campaign !== onlyCamp) return false; }
    else if (o.campaign && !running(o.campaign) && !q) return false;   // 기본: 중단·삭제된 캠페인의 옵션은 숨김 (검색 중에는 보임)
    return !q || `${o.option_id} ${o.product_name} ${o.campaign} ${prod[o.option_id] || ''}`.toLowerCase().includes(q);
  };
  const sortMode = $('#opt-sort').value;
  const byCamp = (a, b) => { const ca = a.campaign || '(캠페인 없음)', cb = b.campaign || '(캠페인 없음)'; if (ca !== cb) { if (ca === '(캠페인 없음)') return 1; if (cb === '(캠페인 없음)') return -1; const [na, sa] = S.campaignKey(ca), [nb, sb] = S.campaignKey(cb); return na - nb || sa.localeCompare(sb, 'ko'); } return a.sort_order - b.sort_order; };
  const list = (sortMode === 'campaign' ? [...d.options].sort(byCamp) : S.sortedOptions(d)).filter(pass);
  const nNew = renderNewCampaigns(d);
  const nSug = Object.keys(sug).length;
  const nNoMargin = d.options.filter((o) => o.campaign && running(o.campaign) && !S.marginHistory(d, o.option_id).length).length;
  const todo = [];
  if (nNew) todo.push(`<span class="pill warn" data-todo="newcamp">🆕 새 캠페인 ${nNew}개 — 옵션 연결 필요</span>`);
  if (nNoMargin) todo.push(`<span class="pill bad" data-todo="nomargin">마진 없는 옵션 ${nNoMargin}개</span>`);
  if (nUnlisted) todo.push(`<span class="pill gray" data-todo="unlisted">🛒 팔렸지만 목록에 없는 옵션 ${nUnlisted}개</span>`);
  if (nSug) todo.push(`<span class="pill good" data-todo="suggest">같은 상품이 연결된 옵션 ${nSug}개 (제안)</span>`);
  $('#opt-todo').innerHTML = todo.length ? `<span class="sub">할 일</span> ` + todo.join(' ') : '';
  $$('#opt-todo [data-todo]').forEach((el) => el.onclick = () => {
    const k = el.dataset.todo;
    if (k === 'newcamp' || k === 'unlisted') { const det = $(k === 'newcamp' ? '#newcamp-details' : '#unlisted-details'); det.open = true; det.scrollIntoView({ behavior: 'smooth' }); }
    else { $('#opt-filter').value = k; $('#opt-search').value = ''; $('#opt-camp').value = ''; renderOptions(); }
  });
  $('#opt-bulk-n').textContent = `— ${list.length}개`; optBulkList = list.map((o) => o.option_id);
  if (!$('#opt-bulk-from').value) $('#opt-bulk-from').value = todayIso;
  const cc = $('#opt-camp-card'); cc.innerHTML = '';
  if (onlyCamp && !onlyCamp.startsWith('__')) {
    const card = campCard(d, onlyCamp, { onlyMissing: true }); const nCand = card.querySelectorAll('tbody tr').length - 1;
    const head = document.createElement('div'); head.className = 'sub'; head.style.margin = '0 0 4px';
    head.textContent = nCand ? `광고 보고서·광고센터 기준으로 이 캠페인이 광고하지만 아직 목록에 없는 옵션 ${nCand}개 — 마진을 넣고 추가하세요. 옵션이 더 있어야 하면 '쿠팡에서 옵션 가져오기'를 누르세요.` : `이 캠페인이 광고하는 옵션 중 목록에 없는 것은 아직 모릅니다. 옵션이 더 있어야 하면 '쿠팡에서 옵션 가져오기'를 눌러 광고센터의 상품 목록을 읽어 오세요.`;
    cc.appendChild(head); cc.appendChild(card); cc.style.display = '';
  } else cc.style.display = 'none';
  $('#opt-count').textContent = `${list.length}개 표시 / 전체 ${d.options.length}개 · 캠페인 없음 ${d.options.filter((o) => !o.campaign).length}개 · 제안 ${nSug}개${idleOpts && onlyCamp !== '__idle' ? ` · 중단·삭제 캠페인 옵션 ${idleOpts}개 숨김` : ''}`;
  $('#opt-apply-suggest').style.display = nSug ? '' : 'none';
  if (!document.getElementById('camp-list')) $('#options-table').insertAdjacentHTML('beforebegin', `<datalist id="camp-list"></datalist>`);
  document.getElementById('camp-list').innerHTML = camps.map((c) => `<option value="${esc(c)}">`).join('');
  const tb = $('#options-table tbody'); const wrap = tb.closest('.tablewrap'); const keepScroll = wrap ? wrap.scrollTop : 0;
  // 저장 안 한 입력(노란 줄)은 다시 그려도 남긴다
  const pending = {}; for (const tr of tb.querySelectorAll('tr.dirty')) { const v = {}; tr.querySelectorAll('input[data-k]').forEach((i) => { v[i.dataset.k] = i.value; }); pending[tr._opt.option_id] = v; }
  tb.innerHTML = '';
  if (wrap) requestAnimationFrame(() => { wrap.scrollTop = keepScroll; });
  updateDirtyBar();
  const facts = S.optionFacts(d);
  const rowFor = (o) => {
    const hist = S.marginHistory(d, o.option_id); const sg = sug[o.option_id];
    const tr = document.createElement('tr'); if (o.campaign && !hist.length) tr.className = 'warnrow';
    tr.innerHTML = `<td class="l num">${esc(o.option_id)}${soldQty[o.option_id] ? `<div class="sub">최근30일 ${fmtInt(soldQty[o.option_id])}개</div>` : ''}</td>
      <td class="l"><input class="wide" data-k="product_name" value="${esc(o.product_name && o.product_name !== '-' ? o.product_name : (facts[o.option_id]?.option_name || o.product_name))}" title="${esc(facts[o.option_id]?.option_name || o.product_name)}">${(() => { const lab = S.optionLabel(facts[o.option_id]?.option_name || o.product_name, facts[o.option_id]?.product || o.product || ''); return lab ? `<div class="sub" style="font-weight:600">옵션: ${esc(lab)}</div>` : ''; })()}</td>
      <td class="l"><input data-k="campaign" list="camp-list" value="${esc(o.campaign)}" placeholder="${sg ? '제안: ' + esc(sg) : '(광고 안 함)'}" ${!o.campaign ? 'style="border-color:' + (sg ? 'var(--accent)' : '#dc2626') + '"' : ''}>${sg ? `<div><a href="#" class="sub" data-sug="${esc(o.option_id)}">같은 상품처럼 ${esc(sg)} 적용</a></div>` : ''}</td>
      <td class="num">${fmtInt(lookup(o.option_id, todayIso))}</td>
      <td class="l"><ul class="hist">${hist.map((m) => `<li><code>${m.effective_from || '처음부터'}</code>${fmtInt(m.margin)}원 ${m.note ? '<span class="sub">' + esc(m.note) + '</span>' : ''}<a href="#" class="sub" data-del="${m.effective_from}">삭제</a></li>`).join('') || '<li class="sub">없음 (0원으로 계산)</li>'}</ul></td>
      <td class="l change"><div class="row"><input type="number" class="tiny" data-k="margin" placeholder="새 마진"><input type="date" data-k="effective_from" value="${hist.length ? todayIso : ''}"><input class="short" data-k="note" placeholder="사유"></div></td>
      <td class="actions"><button class="btn primary sm">저장</button> <button class="btn danger sm">삭제</button></td>`;
    const [save, del] = tr.querySelectorAll('button');
    tr._opt = o;
    tr.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', () => { tr.classList.add('dirty'); updateDirtyBar(); }));
    save.onclick = async () => { save.disabled = true; save.textContent = '저장 중…'; const dd = await reload(); const what = applyRow(dd, tr); await S.save(dd); tr.classList.remove('dirty'); await reload(); renderOptions(); renderFoot(); flashSaved([o.option_id]); toast(`${o.option_id} 저장됨${what ? ' (' + what + ')' : ''}`); msg('#opt-msg', `${o.option_id} 저장됨`, 'ok'); };
    del.onclick = async () => { if (confirm(`옵션 ${o.option_id} 를 목록에서 삭제할까요? (마진 이력도 삭제)`)) { const dd = await reload(); S.deleteOption(dd, o.option_id); await S.save(dd); refreshAll(); } };
    tr.querySelectorAll('a[data-del]').forEach((a) => a.onclick = async (ev) => { ev.preventDefault(); if (confirm('이 마진 이력을 삭제할까요?')) { const dd = await reload(); S.deleteMargin(dd, o.option_id, a.dataset.del); await S.save(dd); await reload(); renderOptions(); } });
    tr.querySelectorAll('a[data-sug]').forEach((a) => a.onclick = async (ev) => { ev.preventDefault(); const dd = await reload(); const oo = dd.options.find((x) => x.option_id === a.dataset.sug); S.upsertOption(dd, { ...oo, campaign: sug[oo.option_id] }); await S.save(dd); await reload(); renderOptions(); });
    return tr;
  };
  let shown = 0;
  // 캠페인 번호순으로 볼 때: 캠페인이 바뀌는 자리에 캠페인 머리글 + '이 캠페인 입력한 것 저장' 버튼 (줄마다 저장 누르지 않게)
  let lastCamp = null;
  const campHeader = (camp) => {
    if (sortMode !== 'campaign') return; const key = camp || '(캠페인 없음)'; if (key === lastCamp) return; lastCamp = key;
    const n = list.filter((o) => (o.campaign || '(캠페인 없음)') === key).length;
    const tr = document.createElement('tr'); tr.className = 'camphdr'; tr.dataset.camp = key;
    tr.innerHTML = `<td colspan="7" class="l"><div class="row"><b>📢 ${esc(key)}</b><span class="sub">옵션 ${n}개</span><span class="grow"></span>${key !== '(캠페인 없음)' ? '<button class="btn sm camp-fetch" title="광고센터에서 이 캠페인에 넣어 둔 옵션 목록을 읽어 와 옵션 목록을 그대로 맞춥니다 (창이 떴다 닫힘)">⟳ 쿠팡에서 옵션 가져오기</button> ' : ''}${key !== '(캠페인 없음)' ? '<button class="btn sm camp-addopt" title="쿠팡 광고에는 넣지 않고, 이 캠페인 장부에 함께 볼 옵션(윙 옵션 등)을 넣습니다. 넣기 전 판매도 모두 이 캠페인 줄에 들어갑니다">＋ 장부에 옵션 추가</button> ' : ''}<button class="btn primary sm camp-save">이 캠페인 입력한 것 저장 <span class="camp-dirty-n">0</span>개</button></div></td>`;
    const addBtn = tr.querySelector('.camp-addopt'); if (addBtn) addBtn.onclick = () => toggleLedgerAdd(tr, key);
    const fBtn = tr.querySelector('.camp-fetch'); if (fBtn) fBtn.onclick = async () => { fBtn.disabled = true; fBtn.textContent = '읽는 중…'; await fetchCampOpts([key]); };
    tr.querySelector('.camp-save').onclick = async () => {
      const rows = dirtyRows().filter((r) => (r._opt.campaign || '(캠페인 없음)') === key); if (!rows.length) { toast('이 캠페인에 바뀐 줄이 없습니다', ''); return; }
      const ids = rows.map((r) => r._opt.option_id); const dd = await reload(); for (const r of rows) { applyRow(dd, r); r.classList.remove('dirty'); } await S.save(dd); await reload(); renderOptions(); renderFoot(); flashSaved(ids); toast(`${key}: ${rows.length}개 저장됨`);
    };
    tb.appendChild(tr);
  };
  if (grouped) {
    // 묶음 = 캠페인 + 상품 (같은 상품이라도 캠페인이 다르면 각 캠페인 머리줄 아래에 따로)
    const order = []; const seen = new Set(); const keyOf = (o) => `${o.campaign || ''}\u0001${prod[o.option_id] || ''}`;
    for (const o of list) { const k = keyOf(o); if (!seen.has(k)) { seen.add(k); order.push(k); } }
    for (const k of order) {
      const pn = k.split('\u0001')[1]; const g = groups[pn]; const members = list.filter((o) => keyOf(o) === k);
      campHeader(members[0]?.campaign || '');
      const hdr = document.createElement('tr'); hdr.className = 'grp';
      hdr.innerHTML = `<td colspan="7" class="l"><div class="row"><b>${esc(pn || '(상품명 없음)')}</b><span class="sub">옵션 ${members.length}개${g.options.length !== members.length ? ` (이 상품 전체 ${g.options.length}개)` : ""} · 캠페인 연결 ${g.mapped}개${g.campaign ? ' · ' + esc(g.campaign) : ''}${g.margin != null ? ` · 마진 ${fmtInt(g.margin)}원` : ''}</span><span class="grow"></span><button class="btn sm" data-gtools="1">이 상품 전체 바꾸기 ▾</button></div>
        <div class="row grp-tools" hidden><input class="short" data-gk="campaign" list="camp-list" value="${esc(g.campaign)}" placeholder="캠페인" style="width:200px"><input type="number" class="tiny" data-gk="margin" value="${g.margin ?? ''}" placeholder="마진(선택)"><button class="btn sm" data-gapply="1">캠페인 없는 옵션 모두에 적용</button>
        <span class="sub" style="margin-left:8px">|</span><input type="number" class="tiny" data-gk="newmargin" placeholder="새 마진"><input type="number" class="tiny" data-gk="newzero" placeholder="제로 ROAS %" title="비우면 그대로. 넣으면 이 상품의 캠페인(${esc(g.campaign || '없음')}) 제로 ROAS 도 같은 시작일로 바뀝니다"><input type="date" data-gk="from" value="${todayIso}"><button class="btn sm" data-gmargin="1" title="이 상품의 모든 옵션(${g.options.length}개)에 새 마진을 시작일부터 적용">옵션 ${g.options.length}개 모두 새 마진 적용</button></div></td>`;
      hdr.querySelector('[data-gtools]').onclick = () => { const t = hdr.querySelector('.grp-tools'); t.hidden = !t.hidden; };
      hdr.querySelector('[data-gmargin]').onclick = async () => {
        const mg = parseNumber(hdr.querySelector('[data-gk=newmargin]').value); const from = hdr.querySelector('[data-gk=from]').value || '';
        if (mg == null || hdr.querySelector('[data-gk=newmargin]').value === '') { msg('#opt-msg', '새 마진을 넣어 주세요', 'err'); return; }
        const zTxt = hdr.querySelector('[data-gk=newzero]').value; const z = zTxt !== '' ? parseFloat(zTxt) : null;
        if (!confirm(`${pn || '(상품명 없음)'} 옵션 ${g.options.length}개에 마진 ${fmtInt(mg)}원을 ${from ? from + ' 부터' : '처음부터'} 적용할까요?${z > 0 && g.campaign ? ` (캠페인 ${g.campaign} 제로 ROAS 도 ${z}% 로)` : ''}`)) return;
        for (const o of g.options) S.setMargin(DATA, o.option_id, mg, from, '');
        if (z > 0 && g.campaign) S.setZeroRoas(DATA, g.campaign, z / 100, from);
        await S.save(DATA);
        msg('#opt-msg', `${g.options.length}개 옵션에 마진 ${fmtInt(mg)}원 (${from || '처음부터'}) 저장${z > 0 && g.campaign ? ` · 제로 ROAS ${z}%` : ''}`, 'ok'); renderOptions(); renderFoot();
      };
      hdr.querySelector('[data-gapply]').onclick = async () => {
        const camp = hdr.querySelector('[data-gk=campaign]').value.trim(); const mg = parseNumber(hdr.querySelector('[data-gk=margin]').value);
        if (!camp) { msg('#opt-msg', '캠페인 이름을 넣어 주세요', 'err'); return; }
        const dd = await reload(); let k = 0;
        for (const o of g.options) { const oo = dd.options.find((x) => x.option_id === o.option_id); if (oo && !oo.campaign) { S.upsertOption(dd, { ...oo, campaign: camp }); if (mg && !S.marginHistory(dd, o.option_id).length) S.setMargin(dd, o.option_id, mg, ''); k++; } }
        await S.save(dd); msg('#opt-msg', `${k}개 옵션에 ${camp} 적용`, 'ok'); await reload(); renderOptions(); renderFoot();
      };
      tb.appendChild(hdr);
      for (const o of members) { if (shown++ >= 400) break; tb.appendChild(rowFor(o)); }
      if (shown >= 400) break;
    }
  } else {
    for (const o of list.slice(0, 400)) { campHeader(o.campaign || ''); tb.appendChild(rowFor(o)); shown++; }
  }
  if (list.length > 400) tb.insertAdjacentHTML('beforeend', `<tr><td colspan="7" class="sub">400개까지만 표시합니다. 검색이나 필터로 줄여 주세요.</td></tr>`);
  for (const tr of tb.querySelectorAll('tr')) { const v = tr._opt && pending[tr._opt.option_id]; if (!v) continue; tr.querySelectorAll('input[data-k]').forEach((i) => { if (v[i.dataset.k] != null) i.value = v[i.dataset.k]; }); tr.classList.add('dirty'); }
  updateDirtyBar();
}
$('#opt-group').onchange = () => renderOptions(); $('#opt-sort').onchange = () => renderOptions(); $('#opt-camp').onchange = () => renderOptions();
let optBulkList = [];
$('#opt-bulk-save').onclick = async () => {
  const margin = parseNumber($('#opt-bulk-margin').value); const from = $('#opt-bulk-from').value || ''; const note = $('#opt-bulk-note').value.trim();
  if (margin == null || $('#opt-bulk-margin').value === '') { msg('#opt-msg', '새 마진을 넣어 주세요', 'err'); return; }
  if (!optBulkList.length) { msg('#opt-msg', '표시된 옵션이 없습니다', 'err'); return; }
  if (!confirm(`표시된 옵션 ${optBulkList.length}개에 마진 ${fmtInt(margin)}원을 ${from ? from + ' 부터' : '처음부터'} 적용할까요?`)) return;
  const dd = await reload(); for (const id of optBulkList) S.setMargin(dd, id, margin, from, note); await S.save(dd); await reload();
  msg('#opt-msg', `${optBulkList.length}개 옵션에 마진 ${fmtInt(margin)}원 (${from || '처음부터'}) 저장`, 'ok'); $('#opt-bulk-margin').value = ''; renderOptions(); renderFoot();
};
$('#copt-fetch-all').onclick = async () => {
  const d = DATA; const st = S.campaignStatus(d); const ca = S.catchAllCampaigns(d);
  const camps = S.sortCampaigns(Object.keys(st).filter((c) => st[c] === 'running' && !ca.has(c)));
  if (!camps.length) { toast('운영 중인 캠페인이 없습니다', 'err'); return; }
  if (!confirm(`운영 중인 캠페인 ${camps.length}개의 옵션 목록을 광고센터에서 읽어 옵니다 (${Math.ceil(camps.length * 12 / 60)}분쯤). 계속할까요?`)) return;
  $('#copt-fetch-all').disabled = true; try { await fetchCampOpts(camps); } finally { $('#copt-fetch-all').disabled = false; }
};
let coptFails = {};   // 캠페인 → { error, diag } (가져오기 실패, 화면에 크게 보여 줌)
async function fetchCampOpts(camps) {
  const box = $('#copt-review'); if (box) { box.innerHTML = `<div class="notice">⏳ 광고센터에서 ${camps.map(esc).join(', ')} 의 옵션 목록을 읽는 중입니다… (작은 창이 떴다 닫힙니다, 1분쯤)</div>`; box.scrollIntoView({ block: 'center' }); }
  msg('#newcamp-msg', `광고센터에서 ${camps.length}개 캠페인의 옵션을 읽는 중… (창이 떴다 닫힙니다)`); msg('#opt-msg', '');
  const r = await chrome.runtime.sendMessage({ type: 'campaignOptions', campaigns: camps }).catch((e) => ({ ok: false, error: e.message }));
  coptFails = {};
  if (!r?.ok) for (const c of camps) coptFails[c] = { error: r?.error || '응답 없음' };
  else for (const [c, x] of Object.entries(r.results || {})) if (!x.ok) coptFails[c] = { error: x.error, diag: x.diag };
  await reload(); renderOptions(); msg('#newcamp-msg', '');
  const done = Object.entries(r?.results || {}).filter(([, x]) => x.ok && x.applied);
  if (done.length) toast(done.map(([c, x]) => `${c}: 옵션 ${x.applied.added}개 추가${x.applied.moved ? `, ${x.applied.moved}개 옮김` : ''}`).join(' · '));
  $('#copt-review')?.scrollIntoView({ block: 'center' });
}
// 광고센터에서 읽은 캠페인 옵션 목록 확인 → '이대로 맞추기' 를 눌러야 반영 (잘못 읽은 번호로 옵션이 바뀌지 않게)
function renderCampaignOptionReview(d) {
  const box = $('#copt-review'); if (!box) return;
  const pend = d.pendingCampaignOptions || {}; const facts = S.optionFacts(d); const linked = Object.fromEntries(d.options.map((o) => [o.option_id, o]));
  const sold = {}; const since = addDays(localIso(yday), -29); for (const [dt, day] of Object.entries(d.sales)) if (dt >= since) for (const r of Object.values(day)) sold[r.option_id] = (sold[r.option_id] || 0) + (r.quantity || 0);
  let html = '';
  for (const [c, f] of Object.entries(coptFails)) {
    const g = f.diag; const info = g ? `주소: ${g.url}\n화면 제목: ${g.title}\n'ID' 글자: ${(g.bits || []).join(' / ')}\n표 제목: ${(g.heads || []).join(' ; ')}\n받은 데이터 ${g.responses}건, 옵션 ${g.sniffed}개\n데이터 키: ${g.keys}` : '';
    html += `<div class="card" style="border-color:#f3b4b4;background:#fde2e2;margin-top:12px"><b>⛔ ${esc(c)} 옵션 목록을 광고센터에서 읽지 못했습니다</b><div class="sub" style="margin-top:4px">${esc(f.error || '')}</div>${info ? `<details style="margin-top:6px" open><summary class="sub">화면에서 본 것 (이 내용을 복사해 보내 주시면 맞추겠습니다)</summary><pre class="log" style="white-space:pre-wrap">${esc(info)}</pre><button class="btn sm" data-copydiag="${esc(c)}">복사</button></details>` : ''}<div class="sub" style="margin-top:6px">그동안은 <b>＋ 장부에 옵션 추가</b> 로 옵션을 직접 넣을 수 있습니다.</div></div>`;
  }
  for (const [c, p] of Object.entries(pend)) {
    const ids = new Set(p.options.map((o) => String(o.option_id)));
    const rows = p.options.map((o) => { const cur = linked[o.option_id]; const where = !cur ? '<span class="sub">새로 넣음</span>' : cur.campaign === c ? '그대로' : `<b>${esc(cur.campaign || '(캠페인 없음)')}</b> → 이 캠페인`; const nm = o.name || facts[o.option_id]?.option_name || ''; return `<tr><td class="l num">${esc(o.option_id)}</td><td class="l">${esc(nm)}</td><td class="num">${fmtInt(sold[o.option_id] || 0)}</td><td class="l">${where}</td></tr>`; }).join('');
    const gone = d.options.filter((o) => o.campaign === c && !o.manual && !ids.has(o.option_id));
    const known = p.options.filter((o) => facts[o.option_id] || linked[o.option_id]).length;
    html += `<div class="card" style="border-color:#c7dbf7;margin-top:12px"><b>📋 광고센터에서 읽은 ${esc(c)} 옵션 ${p.options.length}개</b> <span class="sub">${p.at} · ${(String(p.via || '').startsWith('data') ? '화면 데이터에서' : '화면 글자에서') + (String(p.via || '').includes(',') ? ' · ' + String(p.via).split(', ').slice(1).join(', ') : '')} 읽음</span>
      ${known === 0 ? '<div class="neg" style="margin-top:4px">⚠️ 읽은 번호가 판매·옵션 기록에 하나도 없습니다. 옵션ID 가 아닌 번호(상품ID 등)를 읽었을 수 있으니 확인해 주세요.</div>' : ''}
      <div class="tablewrap" style="max-height:260px;margin-top:6px"><table><thead><tr><th class="l">옵션ID</th><th class="l">옵션명</th><th>최근30일 판매</th><th class="l">옵션 목록에서</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${gone.length ? `<div class="sub" style="margin-top:6px">이 목록에 없어 이 캠페인에서 빠질 옵션 ${gone.length}개: ${gone.slice(0, 10).map((o) => esc(o.option_id)).join(', ')}${gone.length > 10 ? ' 외' : ''} (직접 장부에 추가한 옵션은 그대로, 마진 이력은 남음)</div>` : ''}
      <div class="row" style="margin-top:8px"><button class="btn primary sm" data-copt-apply="${esc(c)}">이 목록대로 맞추기</button><button class="btn sm" data-copt-drop="${esc(c)}">버리기</button></div></div>`;
  }
  const nPend = Object.keys(pend).length;
  if (nPend >= 2) html = `<div class="row" style="margin-top:12px"><button class="btn primary sm" id="copt-apply-all">모두 이 목록대로 맞추기 (${nPend}개 캠페인)</button><span class="sub">아래 캠페인마다 읽은 목록대로 옵션을 맞춥니다</span></div>` + html;
  box.innerHTML = html;
  const aa = $('#copt-apply-all'); if (aa) aa.onclick = async () => { const dd = await reload(); let mv = 0, ad = 0, rm = 0; for (const c of Object.keys(dd.pendingCampaignOptions || {})) { const r = S.applyPendingCampaignOptions(dd, c); if (r) { mv += r.moved.length; ad += r.added.length; rm += r.removed.length; } } await S.save(dd); await reload(); renderOptions(); renderFoot(); toast(`${nPend}개 캠페인 맞춤: 옮김 ${mv} · 추가 ${ad} · 뺌 ${rm}`); };
  box.querySelectorAll('[data-copt-apply]').forEach((b) => b.onclick = async () => { const c = b.dataset.coptApply; const dd = await reload(); const r = S.applyPendingCampaignOptions(dd, c); await S.save(dd); await reload(); renderOptions(); renderFoot(); toast(`${c}: 옵션 ${r ? `옮김 ${r.moved.length} · 추가 ${r.added.length} · 뺌 ${r.removed.length}` : '반영'}`); });
  box.querySelectorAll('[data-copt-drop]').forEach((b) => b.onclick = async () => { const dd = await reload(); delete dd.pendingCampaignOptions[b.dataset.coptDrop]; await S.save(dd); await reload(); renderOptions(); });
  box.querySelectorAll('[data-copydiag]').forEach((b) => b.onclick = () => { const pre = b.parentElement.querySelector('pre'); navigator.clipboard.writeText(pre.textContent).then(() => toast('복사했습니다'), () => toast('복사 실패', 'err')); });
}
// 옵션이 하나도 연결되지 않은 캠페인 (새로 만든 광고). 광고 보고서에 그 캠페인이 광고한 옵션ID 가 있으면 후보로 보여 준다.
// 캠페인 하나의 옵션 후보 카드 (광고 보고서·광고센터에서 읽은 옵션 + 직접 입력). onlyMissing: 이미 목록에 있는 옵션은 빼고
function campCard(d, c, { onlyMissing = false } = {}) {
  const listed = new Set(d.options.map((o) => o.option_id));
  const names = S.productNames(d);
  // 보고서에서 이 캠페인이 광고한 옵션 (광고비 순)
  const cand = {};
  for (const rows of Object.values(d.adrows || {})) for (const r of rows) if (r.campaign === c && r.option_id) { const x = (cand[r.option_id] ||= { option_id: r.option_id, name: r.product_name, spend: 0, orders: 0 }); x.spend += r.spend || 0; x.orders += r.orders14 || 0; if (r.product_name) x.name = r.product_name; }
  // 광고센터에서 읽어 온 옵션도 후보에 합친다
  const fetched = d.campaignOptions?.[c];
  for (const o of fetched?.options || []) { const x = (cand[o.option_id] ||= { option_id: o.option_id, name: o.name, spend: 0, orders: 0 }); if (!x.name) x.name = o.name; x.fromAds = true; }
  const opts = Object.values(cand).filter((o) => !onlyMissing || !listed.has(o.option_id)).sort((a, b) => b.spend - a.spend);
  const div = document.createElement('div'); div.className = 'card'; div.style.margin = '6px 0'; div.style.padding = '10px 12px';
  const srcNote = opts.length ? `${fetched ? `광고센터에서 읽음(${fetched.at}) ` : ''}${opts.some((o) => o.spend) ? '보고서 광고비 있음 ' : ''}옵션 ${opts.length}개` : '옵션을 아직 모름';
  div.innerHTML = `<div class="row"><b>${esc(c)}</b><span class="sub">${srcNote}</span><span class="grow"></span><button class="btn sm" data-fetch="${esc(c)}">쿠팡에서 옵션 가져오기</button></div>
    <table class="form-table" style="margin-top:6px"><thead><tr><th class="l">옵션ID</th><th class="l">옵션명</th><th>광고비</th><th>주문</th><th class="l">개당 마진</th><th></th></tr></thead><tbody>
    ${opts.map((o) => `<tr><td class="l num">${esc(o.option_id)}${listed.has(o.option_id) ? ' <span class="pill gray">목록에 있음</span>' : ''}</td><td class="l">${esc(o.name || names[o.option_id] || '')}</td><td class="num">${fmtWon(o.spend)}</td><td class="num">${fmtInt(o.orders)}</td><td class="l"><input type="number" class="tiny" data-margin placeholder="원"></td><td><button class="btn primary sm" data-add="${esc(o.option_id)}" data-name="${esc(o.name || '')}">${listed.has(o.option_id) ? '연결 + 마진' : '추가'}</button></td></tr>`).join('')}
    <tr><td class="l"><input type="text" class="short" data-newid placeholder="옵션ID 직접 입력"></td><td class="l"><input class="wide" data-newname placeholder="옵션명(선택)"></td><td></td><td></td><td class="l"><input type="number" class="tiny" data-margin placeholder="원"></td><td><button class="btn sm" data-add="" >추가</button></td></tr>
    </tbody></table>
    ${opts.length > 1 ? `<div class="row" style="margin-top:6px"><input type="number" class="tiny" data-margin-all placeholder="마진"><button class="btn sm" data-add-all="1">위 옵션 ${opts.length}개 모두 이 마진으로 추가</button></div>` : ''}`;
  const addOne = async (id, name, margin) => { const dd = await reload(); S.upsertOption(dd, { option_id: id, product_name: name || dd.options.find((x) => x.option_id === id)?.product_name || S.optionFacts(dd)[id]?.option_name || '', campaign: c, source: 'manual' }); const oo = dd.options.find((x) => x.option_id === S.cleanIdPublic(id)); if (oo) oo.manual = true; if (margin) S.setMargin(dd, id, margin, ''); await S.save(dd); };
  div.querySelectorAll('button[data-add]').forEach((b) => b.onclick = async () => {
    const tr = b.closest('tr'); const id = b.dataset.add || tr.querySelector('[data-newid]')?.value.trim(); if (!id) { msg('#opt-msg', '옵션ID 를 넣어 주세요', 'err'); return; }
    const name = b.dataset.name || tr.querySelector('[data-newname]')?.value.trim() || ''; const margin = parseNumber(tr.querySelector('[data-margin]').value) || 0;
    await addOne(id, name, margin); await reload(); msg('#opt-msg', `${id} → ${c}${margin ? ` · 마진 ${fmtInt(margin)}원` : ''}`, 'ok'); renderOptions(); renderFoot();
  });
  div.querySelector('[data-fetch]').onclick = () => fetchCampOpts([c]);
  const all = div.querySelector('[data-add-all]'); if (all) all.onclick = async () => { const margin = parseNumber(div.querySelector('[data-margin-all]').value) || 0; for (const o of opts) await addOne(o.option_id, o.name, margin); await reload(); msg('#opt-msg', `${opts.length}개 옵션을 ${c} 에 연결`, 'ok'); renderOptions(); renderFoot(); };
  return div;
}
function renderNewCampaigns(d) {
  const mapped = {}; for (const o of d.options) if (o.campaign) mapped[o.campaign] = (mapped[o.campaign] || 0) + 1;
  // 최근 60일 광고센터 목록이나 광고 보고서에 있는 캠페인만 (엑셀 시절의 끝난 캠페인은 제외)
  const since = addDays(localIso(yday), -59); const recent = new Set();
  for (const [date, day] of Object.entries(d.ads)) if (date >= since) for (const c of Object.keys(day)) recent.add(c);
  for (const [date, rows] of Object.entries(d.adrows || {})) if (date >= since) for (const r of rows) recent.add(r.campaign);
  const camps = S.sortCampaigns([...recent]).filter((c) => c && c !== '(캠페인 없음)' && !mapped[c]);
  $('#newcamp-count').textContent = camps.length ? `— ${camps.length}개` : '— 없음';
  // 기본은 닫힘. 사용자가 열어 둔 상태는 다시 그릴 때 유지
  const box = $('#newcamp-list'); box.innerHTML = '';
  if (camps.length) {
    const top = document.createElement('div'); top.className = 'row'; top.style.margin = '4px 0 8px';
    top.innerHTML = `<button class="btn primary sm" id="newcamp-fetch-all">쿠팡에서 옵션 가져오기 (${camps.length}개 캠페인 모두)</button><span class="sub">광고센터를 열어 캠페인을 하나씩 누르고 상품 목록의 옵션명·ID 를 읽어 옵니다 (캠페인당 10초쯤, 창이 떴다 닫힙니다)</span><span id="newcamp-msg" class="msg"></span>`;
    box.appendChild(top);
    top.querySelector('#newcamp-fetch-all').onclick = () => fetchCampOpts(camps);
  }
  for (const c of camps) box.appendChild(campCard(d, c));
  return camps.length;
}
function renderUnlisted() {
  const days = Number($('#unlisted-days').value || 30); const since = addDays(localIso(yday), -(days - 1));
  const list = S.unlistedSoldOptions(DATA, since); const q = ($('#unlisted-search').value || '').toLowerCase();
  $('#unlisted-count').textContent = (list.length ? `— 최근 ${days}일 ${list.length}개` : `— 없음 (최근 ${days}일)`) + (list.notMine ? ` · 내 브랜드가 아닌 ${list.notMine}개 숨김` : '');
  const tb = $('#unlisted-table tbody'); tb.innerHTML = '';
  for (const u of list.filter((x) => !q || `${x.option_id} ${x.option_name} ${x.product}`.toLowerCase().includes(q)).slice(0, 300)) {
    const tr = document.createElement('tr');
    const camps = S.sortCampaigns(S.campaigns(DATA)); const sg = u.suggest;
    const sel = `<select data-k="camp" style="max-width:190px"><option value="">(캠페인 고르기)</option>${camps.map((c) => `<option value="${esc(c)}" ${sg && !u.resale && sg.campaign === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>`;
    tr.innerHTML = `<td class="l num">${esc(u.option_id)}</td><td class="l">${esc(u.option_name)}</td><td class="l sub">${esc(u.product)}</td><td class="l sub">${esc(u.sales_type || '')}</td><td class="num">${fmtInt(u.qty)}</td><td class="num">${fmtWon(u.revenue)}</td><td class="num sub">${u.last}</td>`
      + `<td class="l">${sel} <input type="number" data-k="margin" placeholder="마진(원)" style="width:80px"> <button class="btn primary sm" data-link>장부에 넣기</button>${u.resale ? `<div class="neg sub">반품·재판매로 보임 (${esc(u.resale)}) — 새 제품이면 직접 넣으세요</div>` : sg ? `<div class="sub">추천: ${esc(sg.campaign)} (${esc(sg.via)})</div>` : ''}</td>`
      + `<td><button class="btn sm" data-ignore title="기록하지 않음 (장부·이 목록에서 뺌)">무시</button></td>`;
    tr.querySelector('[data-link]').onclick = async () => {
      const camp = tr.querySelector('[data-k=camp]').value; const mg = tr.querySelector('[data-k=margin]').value;
      if (!camp) { toast('넣을 캠페인을 골라 주세요', 'err'); return; }
      const dd = await reload(); linkToCampaign(dd, u, camp, mg); await S.save(dd); await reload(); renderOptions(); refreshAll();
      toast(`${u.option_id} → ${camp} 장부에 넣음${mg ? '' : ' (마진을 꼭 넣어 주세요)'}`);
    };
    const ign = tr.querySelector('[data-ignore]');
    ign.onclick = async () => { const dd = await reload(); S.ignoreOption(dd, u.option_id, true); await S.save(dd); await reload(); renderOptions(); toast(`${u.option_id} 무시 (기록 안 함)`); };
    tb.appendChild(tr);
  }
  renderIgnored(since);
  return list.length;
}
// 윙 옵션 등 목록에 없는 옵션을 캠페인 장부에 넣는다 (쿠팡 광고에는 넣지 않음). 추천의 기준이 된 옵션을 기억해 두어, 그 옵션이 새 캠페인으로 옮겨 가면 함께 옮긴다
function linkToCampaign(dd, u, camp, margin) {
  S.upsertOption(dd, { option_id: u.option_id, product_name: u.option_name || '', product: u.product || '', campaign: camp, source: 'wing-link' });
  const o = dd.options.find((x) => x.option_id === String(u.option_id)); if (o) { o.manual = true; if (u.suggest && u.suggest.campaign === camp) o.ref = u.suggest.option_id; }   // 직접 넣은 것은 반품 정리에서 빼지 않는다
  if (margin !== '' && margin != null && !isNaN(Number(margin))) S.setMargin(dd, u.option_id, Number(margin), '', '윙 옵션 (장부에 넣기)');
}
$('#unlisted-link-all').onclick = async () => {
  const days = Number($('#unlisted-days').value || 30); const since = addDays(localIso(yday), -(days - 1));
  const dd = await reload(); const list = S.unlistedSoldOptions(dd, since).filter((u) => u.suggest && !u.resale);   // 반품·재판매로 보이는 것은 빼고
  if (!list.length) { msg('#unlisted-link-msg', '추천 캠페인이 있는 옵션이 없습니다', 'err'); return; }
  if (!confirm(`${list.length}개 옵션을 추천 캠페인 장부에 넣습니다 (쿠팡 광고에는 넣지 않음). 마진은 옵션 목록에서 따로 넣어야 합니다. 계속할까요?`)) return;
  for (const u of list) linkToCampaign(dd, u, u.suggest.campaign, '');
  await S.save(dd); await reload(); renderOptions(); refreshAll();
  msg('#unlisted-link-msg', `${list.length}개 넣음 — 마진 없는 옵션은 화면 위 노란 알림에서 바로 넣을 수 있습니다`, 'ok');
};
// 판매 데이터에서 찾기: 쿠팡 판매 리포트(매일 받는 파일)에 그 옵션이 있었는지, 있으면 장부 어느 줄로 갔는지(무시·목록 없음·캠페인)
function renderSalesFind() {
  const d = DATA; const days = Number($('#sf-days').value || 7); const since = addDays(localIso(yday), -(days - 1));
  const q = ($('#sf-q').value || '').trim().toLowerCase(); const rules = S.ignoreRules(d); const linked = Object.fromEntries(d.options.map((o) => [o.option_id, o.campaign]));
  // 날짜별 판매방식 합계 (윙 판매가 리포트에 들어오는지 한눈에)
  const dates = Object.keys(d.sales).filter((x) => x >= since).sort();
  $('#sf-types').innerHTML = dates.length ? '판매 리포트의 판매방식별 판매량: ' + dates.map((dt) => { const by = {}; for (const r of Object.values(d.sales[dt])) { const k = r.sales_type || '(판매방식 없음)'; by[k] = (by[k] || 0) + (r.quantity || 0); } return `<b>${dt.slice(5).replace('-', '/')}</b> ${Object.entries(by).map(([k, v]) => `${esc(k)} ${fmtInt(v)}`).join(' · ')}`; }).join(' &nbsp;|&nbsp; ') : `최근 ${days}일 판매 데이터가 없습니다`;
  const tb = $('#sf-table tbody'); tb.innerHTML = ''; if (!q) return;
  const rows = [];
  for (const dt of dates) for (const r of Object.values(d.sales[dt])) if (`${r.option_id} ${r.option_name || ''} ${r.product_name || ''}`.toLowerCase().includes(q)) rows.push({ dt, r });
  rows.sort((a, b) => b.dt.localeCompare(a.dt) || (b.r.quantity || 0) - (a.r.quantity || 0));
  if (!rows.length) { tb.innerHTML = `<tr><td class="l" colspan="8">최근 ${days}일 판매 리포트에 '${esc(q)}' 가 들어간 옵션이 없습니다. → 쿠팡에서 받은 판매 파일(비즈니스 인사이트 판매분석)에 이 상품이 없었다는 뜻입니다. 윙 주문이면 아직 결제·집계 전이거나, 판매분석 화면의 판매방식 필터가 '전체'가 아닐 수 있습니다. 그 날 판매분석 엑셀을 직접 받아 보내 주시면 확인하겠습니다.</td></tr>`; return; }
  for (const { dt, r } of rows.slice(0, 300)) {
    const ign = S.isIgnoredRow(rules, r); const c = linked[r.option_id];
    const where = ign ? `<span class="neg">무시됨</span> (무시 단어·버튼)` : c ? esc(c) : '<span class="neg">목록에 없음</span> → 아래 \'팔렸지만 목록에 없는 옵션\'';
    const tr = document.createElement('tr');
    tr.innerHTML = `<td class="l">${dt}</td><td class="l num">${esc(r.option_id)}</td><td class="l">${esc(r.option_name || r.product_name || '')}</td><td class="l sub">${esc(r.sales_type || '')}</td><td class="num">${fmtInt(r.orders || 0)}</td><td class="num">${fmtInt(r.quantity || 0)}</td><td class="num">${fmtWon(r.revenue || 0)}</td><td class="l">${where}</td>`;
    tb.appendChild(tr);
  }
}
$('#sf-go').onclick = renderSalesFind; $('#sf-q').onkeydown = (e) => { if (e.key === 'Enter') renderSalesFind(); }; $('#sf-days').onchange = renderSalesFind;
$('#salesfind-details').addEventListener('toggle', () => { if ($('#salesfind-details').open) renderSalesFind(); });
// 캠페인 장부에 옵션 직접 추가: 판매된 적 있는 옵션 중에서 골라 마진과 함께 넣는다 (쿠팡 광고는 그대로). 넣기 전 판매도 이 캠페인 줄로
function toggleLedgerAdd(hdr, camp) {
  const next = hdr.nextElementSibling; if (next && next.classList.contains('ledger-add')) { next.remove(); return; }
  const row = document.createElement('tr'); row.className = 'ledger-add';
  row.innerHTML = `<td colspan="7" class="l" style="background:var(--accent-soft,#eef4fd)"><div class="row"><b>＋ ${esc(camp)} 장부에 넣을 옵션</b><input type="text" class="la-q" placeholder="옵션명·옵션ID 검색" style="width:220px"><span class="sub">최근 180일에 팔린 옵션 · 같은 상품이 위에 · 마진을 넣고 추가 (넣기 전 판매도 모두 이 캠페인 줄에 들어갑니다)</span><span class="grow"></span><button class="btn sm la-close">닫기</button></div><div class="tablewrap" style="max-height:340px;margin-top:6px"><table><thead><tr><th class="l">옵션ID</th><th class="l">옵션명</th><th class="l">판매방식</th><th>판매량</th><th>개당</th><th class="l">지금 장부</th><th>마진(원)</th><th></th></tr></thead><tbody></tbody></table></div></td>`;
  hdr.after(row);
  const draw = () => {
    const q = row.querySelector('.la-q').value.trim().toLowerCase(); const tb = row.querySelector('tbody'); tb.innerHTML = '';
    const list = S.ledgerOptionCandidates(DATA, camp).filter((c) => !q || `${c.option_id} ${c.option_name} ${c.product}`.toLowerCase().includes(q)).slice(0, 60);
    if (!list.length) { tb.innerHTML = '<tr><td class="l sub" colspan="8">넣을 수 있는 옵션이 없습니다 (최근 180일 판매 기준)</td></tr>'; return; }
    for (const c of list) {
      const tr = document.createElement('tr'); if (c.same) tr.style.background = '#f3f9ef';
      tr.innerHTML = `<td class="l num">${esc(c.option_id)}</td><td class="l">${esc(c.option_name || c.product)}${c.same ? ' <span class="sub">· 같은 상품</span>' : ''}${c.resale ? `<div class="neg sub">반품·재판매로 보임 (${esc(c.resale)})</div>` : ''}</td><td class="l sub">${esc(c.sales_type || '')}</td><td class="num">${fmtInt(c.qty)}</td><td class="num">${fmtWon(c.unit)}</td><td class="l sub">${esc(c.linked || '목록에 없음')}</td><td><input type="number" class="tiny" placeholder="마진"></td><td><button class="btn primary sm">추가</button></td>`;
      tr.querySelector('button').onclick = async () => {
        const mg = tr.querySelector('input').value;
        if (c.resale && !confirm(`${c.option_id} 는 반품·재판매로 보입니다 (${c.resale}). 그래도 ${camp} 장부에 넣을까요?`)) return;
        if (mg === '' && !confirm('마진을 비워 두면 0원으로 계산됩니다. 나중에 넣어도 됩니다. 이대로 추가할까요?')) return;
        const dd = await reload(); const r = S.addLedgerOption(dd, { option_id: c.option_id, campaign: camp, margin: mg }); await S.save(dd); await reload();
        toast(`${c.option_id} → ${camp} 장부에 추가${r.qty ? ` (지난 판매 ${fmtInt(r.qty)}개, ${r.first} 부터 반영)` : ''}`);
        renderOptions(); renderFoot();
      };
      tb.appendChild(tr);
    }
  };
  row.querySelector('.la-q').oninput = draw; row.querySelector('.la-close').onclick = () => row.remove(); draw(); row.querySelector('.la-q').focus();
}
$('#opt-clean-auto').onclick = async () => {
  const dd = await reload(); const before = dd.options.length; const r = S.removeAutoNoMargin(dd);
  if (!r.length) { toast('지울 노란 줄이 없습니다', ''); return; }
  if (!confirm(`프로그램이 자동으로 넣었고 마진이 없는 옵션 ${r.length}개를 지웁니다 (엑셀·직접 넣은 것·광고센터 목록에 있는 것은 그대로). 옵션 탭 위 되돌리기로 되돌릴 수 있습니다. 계속할까요?`)) return;
  await S.save(dd); await reload(); renderOptions(); renderFoot(); toast(`${before - dd.options.length}개 지웠습니다`);
};
$('#opt-prune').onclick = async () => {
  const dd = await reload(); const ev = S.campaignEvidence(dd);
  const n = dd.options.filter((o) => !o.manual && (!o.campaign || (ev[o.campaign] && !ev[o.campaign].has(o.option_id)))).length;
  if (!n) { toast('뺄 옵션이 없습니다 (광고센터 목록을 읽어 확인한 캠페인만 정리합니다 — 캠페인 머리줄의 ⟳ 쿠팡에서 옵션 가져오기)', ''); return; }
  if (!confirm(`광고센터에서 읽어 확인한 캠페인 목록에 없는 옵션 ${n}개를 목록에서 뺍니다 (목록을 아직 안 읽은 캠페인은 그대로, 직접 '장부에 옵션 추가' 한 것도 그대로, 마진 이력은 남김). 옵션 탭 위의 되돌리기로 되돌릴 수 있습니다. 계속할까요?`)) return;
  const r = S.pruneToCampaignOptions(dd); await S.save(dd); await reload(); renderOptions(); renderFoot(); toast(`${r.removed.length}개 뺐습니다`);
};
function renderIgnored(since) {
  const d = DATA; $('#ignore-words').value = (d.ignore?.words || []).join(', '); $('#brands').value = (d.brands || []).join(', ');
  const list = S.ignoredSoldOptions(d, since); $('#ignored-count').textContent = list.length ? `— ${list.length}개` : '— 없음';
  const tb = $('#ignored-table tbody'); tb.innerHTML = '';
  for (const u of list.slice(0, 200)) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td class="l num">${esc(u.option_id)}</td><td class="l">${esc(u.option_name)}</td><td class="l sub">${esc(u.product)}</td><td class="num">${fmtInt(u.qty)}</td><td class="num">${fmtWon(u.revenue)}</td><td class="l sub">${u.byId ? '무시 버튼' : '무시 단어'}</td><td>${u.byId ? '<button class="btn sm">되돌리기</button>' : ''}</td>`;
    const b = tr.querySelector('button'); if (b) b.onclick = async () => { const dd = await reload(); S.ignoreOption(dd, u.option_id, false); await S.save(dd); await reload(); renderOptions(); };
    tb.appendChild(tr);
  }
}
$('#brands-save').onclick = async () => { const dd = await reload(); S.setBrands(dd, $('#brands').value.split(/[,，\n]/)); await S.save(dd); await reload(); renderOptions(); refreshAll(); msg('#brands-msg', `내 브랜드 ${(dd.brands || []).join(', ') || '(없음 — 모두 내 것으로 봄)'} 저장`, 'ok'); };
$('#ignore-words-save').onclick = async () => { const dd = await reload(); S.setIgnoreWords(dd, $('#ignore-words').value.split(/[,，\n]/)); await S.save(dd); await reload(); renderOptions(); refreshAll(); msg('#ignore-msg', `무시 단어 ${dd.ignore.words.length}개 저장`, 'ok'); };
$('#unlisted-days').onchange = renderUnlisted; $('#unlisted-search').oninput = renderUnlisted;
// 정리: 마진 이력이 없고 직접 추가한 것도 아닌 옵션(= 예전 버전이 판매 리포트에서 자동 등록한 것)을 목록에서 뺀다. 되돌릴 수 있게 보관.
function autoAddedOptions(d) { return d.options.filter((o) => !S.marginHistory(d, o.option_id).length && o.source !== 'manual' && o.source !== 'excel'); }
$('#opt-cleanup').onclick = async () => {
  const dd = await reload(); const victims = autoAddedOptions(dd);
  if (!victims.length) { msg('#opt-msg', '정리할 옵션이 없습니다.', 'ok'); return; }
  if (!confirm(`마진이 없고 엑셀·직접 추가가 아닌 옵션 ${victims.length}개를 목록에서 뺄까요? (판매 데이터는 그대로이고, 캠페인 연결만 사라져 '(캠페인 없음)'으로 집계됩니다. 데이터 · 설정의 백업에서 되돌릴 수 있습니다)`)) return;
  const ids = new Set(victims.map((o) => o.option_id)); dd.removedOptions = [...(dd.removedOptions || []), ...victims]; dd.options = dd.options.filter((o) => !ids.has(o.option_id)); await S.save(dd);
  msg('#opt-msg', `${victims.length}개 옵션을 목록에서 뺐습니다.`, 'ok'); await reload(); renderOptions(); renderFoot();
};
// 업데이트 후 한 번: 예전 버전이 자동 등록한 옵션을 정리한다
async function migrateAutoOptions() {
  const { migratedAutoOptions } = await chrome.storage.local.get('migratedAutoOptions'); if (migratedAutoOptions) return;
  const dd = await reload(); const victims = autoAddedOptions(dd);
  if (victims.length) { const ids = new Set(victims.map((o) => o.option_id)); dd.removedOptions = [...(dd.removedOptions || []), ...victims]; dd.options = dd.options.filter((o) => !ids.has(o.option_id)); await S.save(dd); await reload(); }
  await chrome.storage.local.set({ migratedAutoOptions: true });
}
$('#opt-apply-suggest').onclick = async () => {
  const { sug } = suggestions(); const n = Object.keys(sug).length; if (!n) return;
  if (!confirm(`캠페인이 없는 옵션 ${n}개를 같은 상품의 다른 옵션과 같은 캠페인으로 연결할까요? (마진은 옵션마다 다를 수 있어 넣지 않습니다)`)) return;
  const dd = await reload(); for (const [id, camp] of Object.entries(sug)) { const oo = dd.options.find((x) => x.option_id === id); if (oo) S.upsertOption(dd, { ...oo, campaign: camp }); }
  await S.save(dd); msg('#opt-msg', `${n}개 옵션 연결됨. 마진이 없는 옵션은 노란 줄로 표시됩니다.`, 'ok'); await reload(); renderOptions(); renderFoot();
};

/* ===== 광고 입력 ===== */
const ADS_FIELDS = ['target_roas', 'budget', 'spend', 'ad_revenue', 'conversion', 'ctr', 'impressions', 'clicks', 'ad_orders'];
const ADS_HEAD = { campaign: '캠페인 이름', target_roas: '목표효율', budget: '광고예산', spend: '집행 광고비', ad_revenue: '광고전환 매출', conversion: '전환율', ctr: '클릭률', impressions: '노출수', clicks: '클릭수', ad_orders: '광고전환 판매수', action: 'ACTION' };
$('#ads-date').onchange = loadAds; $('#ads-prev').onclick = () => shiftAdsDate(-1); $('#ads-next').onclick = () => shiftAdsDate(1);
$('#ads-add').onclick = () => addAdsRow(); $('#ads-save').onclick = saveAds;
function shiftAdsDate(n) { $('#ads-date').value = addDays($('#ads-date').value, n); loadAds(); }
function loadAds() {
  if (!$('#ads-date').value) $('#ads-date').value = localIso(yday);
  const d = DATA; const date = $('#ads-date').value; const rows = d.ads[date] || {};
  const names = Object.keys(rows); for (const c of S.campaigns(d)) if (!names.includes(c) && Object.values(d.ads).slice(-14).some((day) => day[c])) names.push(c);
  $('#ads-table tbody').innerHTML = ''; names.forEach((c) => addAdsRow(c, rows[c]));
  const missing = names.filter((c) => !rows[c]).length;
  msg('#ads-msg', names.length ? (missing ? `빈 줄 ${missing}개는 이 날짜 광고센터 목록에서 읽히지 않은 캠페인입니다 (광고를 안 했으면 정상, 목록 일부만 읽혔으면 데이터·설정에서 그 날짜를 다시 수집하세요)` : '') : '이 날짜에 저장된 광고 데이터가 없습니다. 행을 추가해 입력할 수 있습니다.');
}
function addAdsRow(campaign = '', row = null) {
  const tr = document.createElement('tr');
  const disp = { target_roas: (v) => v ? Math.round(v * 100) + '%' : '', conversion: (v) => v ? (v * 100).toFixed(2) + '%' : '', ctr: (v) => v ? (v * 100).toFixed(2) + '%' : '' };
  const num = (v) => v == null || v === '' ? '' : Math.round(v * 100) / 100;
  tr.innerHTML = `<td class="l"><input class="wide" data-k="campaign" value="${esc(campaign)}" placeholder="캠페인 이름"></td>` + ADS_FIELDS.map((k) => `<td><input data-k="${k}" value="${row ? (disp[k] ? disp[k](row[k]) : num(row[k])) : ''}"></td>`).join('') + `<td class="l"><input class="wide" data-k="action" value="${row ? esc(row.action) : ''}"></td><td><button class="btn danger sm">삭제</button></td>`;
  tr.querySelector('button').onclick = async () => { const name = tr.querySelector('[data-k=campaign]').value; if (row && name && confirm(`${$('#ads-date').value} ${name} 광고 데이터를 삭제할까요?`)) { const d = await reload(); S.deleteAds(d, $('#ads-date').value, name); await S.save(d); } tr.remove(); };
  $('#ads-table tbody').appendChild(tr);
}
async function saveAds() {
  const recs = [...$('#ads-table tbody').rows].map((tr) => { const o = {}; tr.querySelectorAll('input').forEach((i) => o[ADS_HEAD[i.dataset.k]] = i.value); return o; });
  const rows = normalizeAds(recs, $('#ads-date').value, true);
  const d = await reload(); const n = S.upsertAds(d, rows); await S.save(d); msg('#ads-msg', `${n}개 캠페인 저장됨`, 'ok'); renderFoot();
}
$('#paste-date').value = localIso(yday);
$('#paste-go').onclick = async () => {
  const kind = document.querySelector('input[name=paste-kind]:checked').value; const date = $('#paste-date').value || localIso(yday);
  const recs = pasteToRecords($('#paste-text').value, kind === 'ads' ? ['캠페인'] : ['옵션', '매출']);
  if (!recs.length) { msg('#paste-msg', '머리글 줄을 찾지 못했습니다. 캠페인 이름/광고비 같은 머리글부터 복사해 주세요.', 'err'); return; }
  const rows = kind === 'ads' ? normalizeAds(recs, date) : normalizeSales(recs, date);
  if (!rows.length) { msg('#paste-msg', `표는 읽었지만 인식된 행이 없습니다 (머리글: ${Object.keys(recs[0]).join(', ')})`, 'err'); return; }
  const d = await reload(); const n = kind === 'ads' ? S.upsertAds(d, rows) : S.upsertSales(d, rows); await S.save(d);
  msg('#paste-msg', `${date} ${kind === 'ads' ? '광고' : '판매'} ${n}건 저장`, 'ok'); refreshAll();
};

/* ===== 데이터 · 설정 ===== */
let pendingFiles = [];
$('#import-date').value = localIso(yday);
$('#import-sales').onchange = (ev) => {
  pendingFiles = [...ev.target.files]; ev.target.value = ''; if (!pendingFiles.length) return;
  const base = $('#import-date').value || localIso(yday);
  $('#import-rows').innerHTML = pendingFiles.map((f, i) => `<tr><td class="l">${esc(f.name)}</td><td class="l"><input type="date" data-i="${i}" value="${dateFromReportName(f.name) || base}"></td><td class="l sub" data-res="${i}"></td></tr>`).join('');
  $('#import-list').style.display = 'block'; msg('#import-msg', '');
};
$('#import-clear').onclick = () => { pendingFiles = []; $('#import-list').style.display = 'none'; };
$('#import-go').onclick = async () => {
  let bad = 0;
  for (let i = 0; i < pendingFiles.length; i++) {
    const f = pendingFiles[i]; const date = $(`#import-rows input[data-i="${i}"]`).value; const cell = $(`#import-rows [data-res="${i}"]`);
    try { const r = await importSalesFile(await f.arrayBuffer(), f.name, date); cell.textContent = `${r.date} 판매 ${r.saved}건 저장` + (r.unmapped ? ` (캠페인 없는 옵션 ${r.unmapped}개)` : ''); cell.style.color = 'var(--good)'; }
    catch (e) { cell.textContent = e.message; cell.style.color = 'var(--bad)'; bad++; }
  }
  msg('#import-msg', bad ? `${pendingFiles.length - bad}개 저장, ${bad}개 실패` : `${pendingFiles.length}개 파일 저장 완료`, bad ? 'err' : 'ok'); await reload(); renderFoot();
};
$('#import-ads').onchange = async (ev) => {
  const f = ev.target.files[0]; if (!f) return;
  try { const r = await importAdsFile(await f.arrayBuffer(), f.name, $('#import-date').value || null); msg('#import-msg', `${f.name} → ${r.date} 광고 ${r.saved}건 저장`, 'ok'); } catch (e) { msg('#import-msg', e.message, 'err'); }
  ev.target.value = ''; await reload(); renderFoot();
};
let legacyParsed = null;
$('#import-legacy').onchange = async (ev) => {
  const f = ev.target.files[0]; if (!f) return; msg('#legacy-msg', '엑셀을 읽는 중… (큰 파일은 10초 정도 걸립니다)'); $('#legacy-preview').style.display = 'none';
  try {
    legacyParsed = await parseLegacyWorkbook(await f.arrayBuffer(), f.name);
    const pv = previewAgainst(DATA, legacyParsed);
    $('#legacy-summary').innerHTML = `파일: <b>${esc(f.name)}</b><br>기간 <b>${legacyParsed.from} ~ ${legacyParsed.to}</b> (${legacyParsed.dates.length}일) · 캠페인 ${legacyParsed.campaigns.length}개 · 캠페인×날짜 ${fmtInt(legacyParsed.cells)}칸<br>`
      + (pv.overlapDays ? `이미 엑셀에서 가져온 날짜 ${pv.overlapDays}일은 덮어씁니다.<br>` : '')
      + (pv.dailyDays ? `확장 프로그램으로 저장한 날짜 ${pv.dailyDays}일은 그 데이터가 우선이고, 엑셀 값은 비어 있는 쪽만 채웁니다.<br>` : '')
      + `3번 시트(실제 판매): <b>${fmtInt(pv.salesRows)}행</b> 전부 저장${legacyParsed.salesFrom ? ` (${legacyParsed.salesFrom} ~ ${legacyParsed.salesTo})` : ''}${pv.salesOverwrite ? ` · 이미 있는 ${fmtInt(pv.salesOverwrite)}행은 덮어씀` : ''}<br>`
      + `1번 시트: 옵션 ${legacyParsed.mapping.length}개 (새 옵션 ${pv.newOptions}개) · 마진은 <b>${legacyParsed.marginFrom}</b>부터 적용`
      + (legacyParsed.checkedDays ? `<br>엑셀 '전체 순이익' 줄과 대조: ${legacyParsed.checkedDays}일 중 ${legacyParsed.mismatch.length ? `<b class="neg">${legacyParsed.mismatch.length}일 불일치</b> (${legacyParsed.mismatch.slice(0, 5).map((m) => `${m.date.slice(5)} 엑셀 ${fmtWon(m.excel)} / 읽은 값 ${fmtWon(m.ours)}`).join(', ')}${legacyParsed.mismatch.length > 5 ? ' …' : ''})` : '<b>불일치 없음 ✓</b>'}` : '');
    $('#legacy-preview').style.display = 'block'; msg('#legacy-msg', '내용을 확인하고 적용을 누르세요.');
  } catch (e) { msg('#legacy-msg', e.message, 'err'); legacyParsed = null; }
  ev.target.value = '';
};
$('#legacy-cancel').onclick = () => { legacyParsed = null; $('#legacy-preview').style.display = 'none'; msg('#legacy-msg', ''); };
$('#legacy-apply').onclick = async () => {
  if (!legacyParsed) return; msg('#legacy-msg', '적용 중…');
  try { const r = await applyLegacy(legacyParsed, { withMapping: $('#legacy-with-mapping').checked }); msg('#legacy-msg', `적용됨: 장부 ${r.from} ~ ${r.to} ${fmtInt(r.cells)}칸 · 판매 ${fmtInt(r.salesSaved)}행` + (r.mappedOptions ? ` · 옵션 ${r.mappedOptions}개, 마진 ${r.mappedMargins}개` : '') + '. 대시보드에서 확인하세요. 잘못됐으면 아래 기록에서 되돌리기.', 'ok'); }
  catch (e) { msg('#legacy-msg', e.message, 'err'); }
  legacyParsed = null; $('#legacy-preview').style.display = 'none'; await reload(); renderFoot(); renderImports();
};
async function renderImports() {
  const list = await listImports(); const box = $('#legacy-history');
  if (!list.length) { box.innerHTML = ''; return; }
  box.innerHTML = '<b class="sub">가져오기 기록</b>' + list.map((i) => `<div class="row" style="margin-top:6px;padding:8px 10px;border:1px solid var(--line);border-radius:8px"><span><b>${esc(i.source || '엑셀')}</b> <span class="sub">${new Date(i.at).toLocaleString('ko-KR')} · ${i.from} ~ ${i.to} · 캠페인 ${i.campaigns}개 · ${fmtInt(i.cells)}칸${i.salesSaved ? ` · 판매 ${fmtInt(i.salesSaved)}행` : ''}${i.mappedOptions ? ` · 옵션 ${i.mappedOptions}개` : ''}</span></span><span class="grow"></span><button class="btn sm" data-undo="${i.id}">되돌리기</button><button class="btn danger sm" data-remove="${i.id}">장부 값 삭제</button></div>`).join('')
    + '<div class="sub" style="margin-top:4px">되돌리기 = 가져오기 전 상태로 복구(옵션·마진 포함). 장부 값 삭제 = 이 가져오기로 들어온 캠페인×날짜 값만 지우고 옵션·마진은 둠.</div>';
  box.querySelectorAll('[data-undo]').forEach((b) => b.onclick = async () => { if (confirm('이 가져오기를 되돌릴까요? 가져오기 전 상태로 복구됩니다.')) { await undoImport(b.dataset.undo); msg('#legacy-msg', '되돌렸습니다.', 'ok'); refreshAll(); renderImports(); } });
  box.querySelectorAll('[data-remove]').forEach((b) => b.onclick = async () => { if (confirm('이 가져오기로 들어온 장부 값을 삭제할까요? (옵션·마진은 남습니다)')) { const n = await removeImportData(b.dataset.remove); msg('#legacy-msg', `${fmtInt(n)}칸 삭제`, 'ok'); refreshAll(); renderImports(); } });
}
$('#wipe').onclick = async () => {
  if (!confirm('정말 모든 데이터(판매·광고·엑셀 장부·옵션·마진)를 지울까요? 백업 파일을 먼저 받아 두세요.')) return;
  if (!confirm('마지막 확인: 지운 데이터는 백업 파일로만 복구할 수 있습니다. 진행할까요?')) return;
  await S.replaceAll({}); msg('#data-msg', '모두 지웠습니다.', 'ok'); refreshAll(); renderImports();
};
{ const a = new Date(yday); a.setDate(a.getDate() - 6); $('#range-start').value = localIso(a); $('#range-end').value = localIso(yday); }
const rangeDates = () => { const out = []; for (let d = $('#range-start').value; d <= $('#range-end').value; d = addDays(d, 1)) out.push(d); return out; };
$$('#range-card [data-fill]').forEach((b) => b.onclick = async () => {
  refreshToday(); const n = Number(b.dataset.fill); const end = localIso(yday); const safe = await S.safeEndIso();
  $('#range-start').value = addDays(end, -(n - 1)); $('#range-end').value = end; $('#range-check').click();
  // 예약 시각(기본 13:00) 전이면 어제 숫자는 아직 덜 잡혀 있어 받지 않는다 → 눈에 띄게 알려 준다
  const { autoTime = '13:00' } = await chrome.storage.sync.get('autoTime').catch(() => ({}));
  $('#range-early').innerHTML = safe !== end ? `<div class="notice">⏰ 지금은 예약 시각(${esc(autoTime)}) 전이라 <b>어제(${end.slice(5).replace('-', '/')})</b> 숫자는 쿠팡에 아직 덜 잡혀 있어 받지 않습니다. ${esc(autoTime)} 이후 자동 수집에서 받고, 지금 가져오기를 누르면 ${safe.slice(5).replace('-', '/')} 까지만 받습니다.</div>` : '';
});
$('#range-since').onclick = () => {
  const end = localIso(yday); const last = lastDataDate();
  const start = last ? (last < end ? addDays(last, 1) : end) : addDays(end, -6);
  $('#range-start').value = start > end ? end : start; $('#range-end').value = end; $('#range-check').click();
};
$('#range-report').onclick = async () => {
  const from = $('#range-start').value, to = $('#range-end').value; if (!from || !to || from > to) { msg('#range-report-msg', '시작~끝 날짜를 확인해 주세요', 'err'); return; }
  const y = await S.safeEndIso(); const end = to > y ? y : to;
  if (from > end) { msg('#range-report-msg', `예약 시각 전이라 어제 데이터는 아직 받지 않습니다 (${y} 까지). 예약 시각 이후에 다시 누르세요`, 'err'); return; }
  msg('#range-report-msg', `${from} ~ ${end} 광고 보고서 받는 중… (창이 떠서 광고센터 보고서 화면을 엽니다. 진행은 아래 기록에)`);
  chrome.runtime.sendMessage({ type: 'collectReportRange', from, to: end }).then((r) => { if (r && r.error) msg('#range-report-msg', r.error, 'err'); else msg('#range-report-msg', r && r.ok ? '광고 보고서 받기 끝' : '일부 구간 실패 — 아래 기록 참고', r && r.ok ? 'ok' : 'err'); loadSettings(); refreshAll(); });
  $('#range-log').style.display = 'block'; $('#range-stop').style.display = ''; $('#range-go').disabled = true; $('#range-report').disabled = true; setTimeout(pollJob, 800);
};
$('#range-check').onclick = () => { const d = DATA; const ds = rangeDates(); const ms = ds.filter((x) => !d.sales[x]), ma = ds.filter((x) => !d.ads[x]); const mr = ds.filter((x) => Object.values(d.ads[x] || {}).some((a) => (a.spend || 0) > 0) && !((d.adrows || {})[x] || []).length); $('#range-missing-list').innerHTML = `판매 없는 날 ${ms.length}일: ${ms.map((x) => x.slice(5)).join(', ') || '없음'}<br>광고 없는 날 ${ma.length}일: ${ma.map((x) => x.slice(5)).join(', ') || '없음'}<br>광고비는 있는데 광고 보고서가 없는 날 ${mr.length}일: ${mr.map((x) => x.slice(5)).join(', ') || '없음'}${mr.length ? ' <span class="sub">(캠페인 분석이 0으로 보입니다 → 가져오기를 누르면 보고서도 받습니다)</span>' : ''}`; };
$('#range-go').onclick = async () => {
  const kinds = [$('#range-sales').checked && 'sales', $('#range-ads').checked && 'ads'].filter(Boolean); if (!kinds.length) return;
  await chrome.runtime.sendMessage({ type: 'collectRange', start: $('#range-start').value, end: $('#range-end').value, kinds, onlyMissing: $('#range-missing').checked });
  $('#range-log').style.display = 'block'; $('#range-stop').style.display = ''; $('#range-go').disabled = true; pollJob();
};
$('#range-stop').onclick = () => chrome.runtime.sendMessage({ type: 'cancelJob' });
async function pollJob() { const j = await chrome.runtime.sendMessage({ type: 'jobStatus' }); $('#range-log').textContent = `${j.done}/${j.total} 진행\n` + j.log.join('\n'); if (j.running) setTimeout(pollJob, 1500); else { $('#range-stop').style.display = 'none'; $('#range-go').disabled = false; $('#range-report').disabled = false; refreshAll(); } }
const showLastBackup = async () => { try { const { lastBackup } = await chrome.storage.local.get('lastBackup'); $('#backup-last').textContent = lastBackup ? `마지막 자동 백업: ${new Date(lastBackup.at).toLocaleString('ko-KR')} (${Math.round((lastBackup.size || 0) / 1024)}KB)` : '아직 자동 백업이 없습니다 (첫 자동 수집 뒤 생깁니다).'; } catch { /* 무시 */ } };
showLastBackup();
$('#backup-auto').onclick = async () => { msg('#data-msg', '저장 중…'); const r = await chrome.runtime.sendMessage({ type: 'autoBackup' }).catch(() => null); msg('#data-msg', r?.ok ? '다운로드\\쿠팡광고계산기_백업\\ 에 저장했습니다' : '저장하지 못했습니다 (기록을 보세요)', r?.ok ? 'ok' : 'err'); showLastBackup(); };

// ---- 엑셀 마진계산기 채우기 ----
const xlInfo = async () => {
  try {
    const t = await loadTemplate(); const { lastExcelFill } = await chrome.storage.local.get('lastExcelFill');
    $('#xl-info').textContent = t ? `올려 둔 파일: ${t.name || '(이름 없음)'} · 마지막 날짜 ${t.lastDate || '?'} · ${new Date(t.savedAt).toLocaleString('ko-KR')}${t.source === 'auto' ? ' (자동으로 채운 파일)' : ''}` : '올려 둔 파일 없음';
    if (lastExcelFill) $('#xl-result').textContent = `마지막 채우기: ${new Date(lastExcelFill.at).toLocaleString('ko-KR')} ${lastExcelFill.from}~${lastExcelFill.to} → ${lastExcelFill.file}`;
    const { excelAuto = false } = await chrome.storage.sync.get('excelAuto'); $('#xl-auto').checked = !!excelAuto;
  } catch { /* 무시 */ }
};
(async () => { $('#xl-to').value = await S.safeEndIso(); xlInfo(); })();
$('#xl-auto').onchange = async () => { await chrome.storage.sync.set({ excelAuto: $('#xl-auto').checked }); msg('#xl-msg', $('#xl-auto').checked ? '자동 채우기 켬 (파일을 올려 두어야 합니다)' : '자동 채우기 끔', 'ok'); };
$('#xl-file').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return; e.target.value = '';
  msg('#xl-msg', '파일 읽는 중…');
  try {
    const buf = await f.arrayBuffer(); const info = await inspectWorkbook(buf);
    const last = [info.adsLast, info.salesLast].filter(Boolean).sort().pop() || null;
    await saveTemplate(new Uint8Array(buf), { name: f.name, lastDate: last, source: 'upload' });
    msg('#xl-msg', `올려 두었습니다 (광고 ${info.adsLast || '?'} · 매출 ${info.salesLast || '?'} 까지 있음)`, 'ok'); xlInfo();
  } catch (err) { msg('#xl-msg', err.message, 'err'); }
};
$('#xl-fill').onclick = async () => {
  const t = await loadTemplate(); if (!t?.bytes) { msg('#xl-msg', '먼저 엑셀 파일을 올려 주세요', 'err'); return; }
  const to = $('#xl-to').value || await S.safeEndIso(); msg('#xl-msg', '채우는 중… (파일이 크면 10초쯤 걸립니다)');
  try {
    const d = await reload(); const bytes = t.bytes instanceof Uint8Array ? t.bytes : new Uint8Array(t.bytes);
    const { bytes: out, report } = await fillWorkbook(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), d, { to, marginOf: S.marginLookup(d), campaignStatus: S.campaignStatus(d) });
    const n = report.ads + report.sales + report.options + report.campaigns.length;
    const base = (t.name || '마진계산기.xlsx').replace(/(_채움_\d{4}-\d{2}-\d{2})?\.xlsx$/i, '');
    if (!n) { msg('#xl-msg', `새로 넣을 데이터가 없습니다 (엑셀은 ${report.excelLast} 까지, 요청 ${report.from}~${report.to})`, 'err'); return; }
    const name = `${base}_채움_${report.to}.xlsx`;
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })); a.download = name; a.click();
    await saveTemplate(out, { name: `${base}.xlsx`, lastDate: report.to, source: 'fill' });
    await chrome.storage.local.set({ lastExcelFill: { at: Date.now(), file: name, from: report.from, to: report.to, report } });
    msg('#xl-msg', `받았습니다: ${name}`, 'ok');
    const lines = [`${report.from} ~ ${report.to}: 2번 광고 ${fmtInt(report.ads)}줄, 3번 매출 ${fmtInt(report.sales)}줄, 1번 옵션 ${report.options}개 추가`];
    if (report.campaigns.length) lines.push(`4번 새 캠페인 블록: ${report.campaigns.join(', ')}`);
    if (report.relinked.length) lines.push(`캠페인 바뀐 옵션(1번 시트 갱신): ${report.relinked.map((x) => `${x.option_id} ${x.from}→${x.to}`).join(', ')}`);
    if (report.marginChanged.length) lines.push(`마진 바뀐 옵션(1번 시트 갱신): ${report.marginChanged.map((x) => `${x.option_id} ${fmtInt(x.from)}→${fmtInt(x.to)}`).join(', ')}`);
    lines.push('다음에는 방금 받은 파일에 이어서 채웁니다. 엑셀에서 5번 이후 시트를 직접 고쳤다면 그 파일을 다시 올려 두세요.');
    $('#xl-result').innerHTML = lines.map((x) => `<div>${esc(x)}</div>`).join(''); xlInfo();
  } catch (err) { msg('#xl-msg', `실패: ${err.message}`, 'err'); }
};
$('#backup').onclick = async () => { const d = await reload(); const settings = await chrome.storage.sync.get(null).catch(() => ({})); download(`쿠팡광고계산기_백업_${localIso(today)}.json`, JSON.stringify({ ...d, __settings: settings, __backupAt: new Date().toISOString() }), 'application/json'); };
$('#restore').onchange = async (ev) => {
  const f = ev.target.files[0]; if (!f) return;
  try {
    const d = await readBackup(await f.arrayBuffer()); if (!d.sales || !d.ads) throw new Error('백업 파일 형식이 아닙니다');
    if (confirm('현재 데이터를 백업 파일 내용으로 바꿉니다. 계속할까요?')) {
      await S.replaceAll(d);
      // 백업에 설정(자동 수집 켜기·시각·주소·계정 이름 등)이 들어 있으면 함께 되살린다. 쿠팡 비밀번호는 백업에 넣지 않으므로 다시 입력해야 한다
      let set = false; if (d.__settings && typeof d.__settings === 'object' && Object.keys(d.__settings).length) { await chrome.storage.sync.set(d.__settings); set = true; }
      msg('#data-msg', set ? '복원됨 (설정도 되살림 · 자동 로그인 비밀번호는 다시 넣어 주세요)' : '복원됨 (이 백업에는 설정이 없어 자동 수집 켜기 등은 직접 다시 해 주세요)', 'ok'); refreshAll(); loadSettings?.();
    }
  }
  catch (e) { msg('#data-msg', e.message, 'err'); }
  ev.target.value = '';
};
$('#sales-csv').onclick = () => { const d = DATA; const keys = ['date', 'option_id', 'option_name', 'product_name', 'product_id', 'category', 'sales_type', 'revenue', 'orders', 'quantity', 'visitors', 'views', 'carts', 'conversion']; const lines = [['날짜', '옵션ID', '옵션명', '상품명', '등록상품ID', '카테고리', '판매방식', '매출', '주문', '판매량', '방문자', '조회', '장바구니', '구매전환율'].join(',')]; for (const date of Object.keys(d.sales).sort()) for (const r of Object.values(d.sales[date])) lines.push(keys.map((k) => csvEsc(r[k])).join(',')); download('판매데이터.csv', lines.join('\n')); };
$('#ads-csv').onclick = () => { const d = DATA; const keys = ['date', 'campaign', 'target_roas', 'budget', 'spend', 'ad_revenue', 'conversion', 'ctr', 'impressions', 'clicks', 'ad_orders', 'action']; const lines = [['날짜', '캠페인', '목표효율', '광고예산', '집행광고비', '광고전환매출', '전환율', '클릭률', '노출수', '클릭수', '광고전환판매수', 'ACTION'].join(',')]; for (const date of Object.keys(d.ads).sort()) for (const r of Object.values(d.ads[date])) lines.push(keys.map((k) => csvEsc(r[k])).join(',')); download('광고데이터.csv', lines.join('\n')); };
const SETTINGS = { salesUrl: 'https://wing.coupang.com/tenants/business-insight/sales-analysis?start_date={date}&end_date={date}', adsUrl: 'https://advertising.coupang.com/marketing/dashboard/sales', autoEnabled: false, autoTime: '13:00', waitSeconds: 12, fillMissingDays: 7, ownWindow: true, reportEnabled: true, adsReportUrl: '', adsAccount: '', sellerName: '', serverSync: false, server: 'http://127.0.0.1:8765', realtimeEnabled: false, realtimeFrom: 9, realtimeTo: 23, invApiFallback: false, apiOnly: true, apiOnlyReport: false, rtExtraHours: '' };
async function loadSettings() {
  const s = await chrome.storage.sync.get(SETTINGS);
  for (const k of Object.keys(SETTINGS)) { const el = $('#set-' + k); if (!el) continue; if (el.type === 'checkbox') el.checked = !!s[k]; else el.value = s[k]; }
  const { logs = [] } = await chrome.storage.local.get('logs'); $('#auto-log').textContent = logs.slice(-20).join('\n') || '(자동 수집 기록 없음)';
  loadLogin(); loadCpApi();
  try {
    const a = await chrome.runtime.sendMessage({ type: 'autoStatus' });
    const when = a.nextAt ? new Date(a.nextAt).toLocaleString('ko-KR') : '-';
    const last = a.lastAuto ? `${new Date(a.lastAuto.at).toLocaleString('ko-KR')} · ${a.lastAuto.ok ? '성공' : '실패'} (${a.lastAuto.detail || ''})` : '아직 실행된 적 없음';
    const today = a.running ? '<b style="color:#2a78d6">지금 수집 중</b>' : a.doneToday ? `<b style="color:#1baf7a">오늘 완료</b> (${a.yesterday} 데이터)` : `<b style="color:#d03b3b">오늘 아직 안 됨</b> (${a.yesterday} 데이터 없음 — ${a.time} 이 지났으면 1시간 안에 스스로 다시 시도합니다)`;
    let lg = ''; try { const l = await chrome.runtime.sendMessage({ type: 'loginStatus' }); lg = l.enabled && l.hasPw ? ' · 자동 로그인 <span class="dot" style="background:#1baf7a"></span><b style="color:#1baf7a">켜짐</b>' : ' · 자동 로그인 <span class="dot" style="background:#d03b3b"></span><b style="color:#d03b3b">꺼짐</b>'; } catch { /* 무시 */ }
    $('#auto-status').innerHTML = a.enabled
      ? `자동 수집 <span class="dot" style="background:#1baf7a"></span><b style="color:#1baf7a">켜짐</b>${lg} · 매일 ${a.time} · ${today} · 다음 예정 <b>${when}</b> · 마지막 실행 ${last}`
      : `자동 수집 <span class="dot" style="background:#d03b3b"></span><b style="color:#d03b3b">꺼짐</b>${lg} — 위 '자동 수집 켜기'를 체크하고 <b>설정 저장</b>을 눌러야 매일 ${a.time} 에 저장됩니다. 마지막 실행 ${last}`;
    const tk = (a.ticks || []).slice().reverse(); const KN = { hourly: '매시간 점검', daily: '예약 알람', startup: '크롬 시작', install: '설치', update: '업데이트', app: '앱 열림', catchup: '시작 뒤 보충', 'retry-auto': '재시도', 'update-remote': '업데이트 확인', 'update-disk': '파일 확인' };
    $('#auto-ticks').innerHTML = tk.length ? tk.slice(0, 60).map(([t, k]) => `${hhmmOf(t)} ${esc(KN[k] || k)}`).join(' · ') : '기록 없음 (이번 버전부터 기록합니다)';
    const dg = autoDiagnosis(a); if (a.enabled && dg.past && !a.doneToday && !a.running && dg.why) $('#auto-status').innerHTML += `<br>↳ ${dg.why}`;
  } catch { $('#auto-status').textContent = ''; }
}
async function loadCpApi() {
  try {
    const c = await chrome.runtime.sendMessage({ type: 'cpApiStatus' }); $('#cp-vendor').value = c.vendorId || ''; $('#cp-access').value = ''; $('#cp-access').placeholder = c.accessTail ? `Access Key 저장됨 (…${c.accessTail}) — 바꿀 때만` : 'Access Key'; $('#cp-secret').value = ''; $('#cp-secret').placeholder = c.hasSecret ? 'Secret Key 저장됨 — 바꿀 때만' : 'Secret Key';
    const L = c.last; const on = c.ok && c.perm;
    $('#cp-sub').innerHTML = !c.ok ? '<span class="sub">키 없음 (윙 화면으로 읽음)</span>' : !c.perm ? '<b style="color:#d03b3b">API 주소 허용 필요</b> <span class="sub">(저장하고 연결 확인을 누르세요)</span>' : L && !L.ok ? `<span class="dot" style="background:#d03b3b"></span><b style="color:#d03b3b">마지막 호출 실패</b> <span class="sub">${esc(new Date(L.at).toLocaleString())} — ${esc(L.err)}</span>` : `<span class="dot" style="background:#1baf7a"></span><b style="color:#1baf7a">연결됨</b>${L?.okAt ? ` <span class="sub">(${esc(new Date(L.okAt).toLocaleString())} 성공)</span>` : ''}`;
    if (on !== undefined) $('#cp-clear').disabled = !c.ok && !c.vendorId;
  } catch { /* 무시 */ }
}
$('#cp-save').onclick = async () => {
  const vendorId = $('#cp-vendor').value.trim().toUpperCase(), accessKey = $('#cp-access').value.trim(), secretKey = $('#cp-secret').value.trim();
  if (!/^A\d{5,}$/.test(vendorId)) { msg('#cp-msg', '업체코드는 A로 시작하는 번호입니다 (윙 OPEN API 키 화면의 업체코드)', 'err'); return; }
  const granted = await chrome.permissions.request({ origins: ['https://api-gateway.coupang.com/*'] }).catch(() => false);   // 버튼을 누른 순간에만 물어볼 수 있음
  const sv = await chrome.runtime.sendMessage({ type: 'cpApiSave', vendorId, accessKey, secretKey });
  if (!sv?.ok) { msg('#cp-msg', 'Access Key 와 Secret Key 를 넣어 주세요', 'err'); loadCpApi(); return; }
  if (!granted) { msg('#cp-msg', '키는 저장했지만 쿠팡 API 주소 접근을 허용하지 않아 쓸 수 없습니다. 다시 누르고 허용해 주세요', 'err'); loadCpApi(); return; }
  msg('#cp-msg', '연결 확인 중…'); const r = await chrome.runtime.sendMessage({ type: 'cpApiTest' }).catch((e) => ({ ok: false, error: e.message }));
  msg('#cp-msg', r?.ok ? `연결됨 — 로켓창고 재고 첫 쪽 ${r.first}개${r.more ? ' (더 있음)' : ''}. 이제 재고는 API 로 읽습니다 (재고 화면 → 지금 읽기)` : r?.error || '실패', r?.ok ? 'ok' : 'err'); loadCpApi();
};
$('#sales-del').onclick = async () => {
  const day = $('#sales-del-date').value; if (!day) { msg('#import-msg', '지울 날짜를 고르세요', 'err'); return; }
  const dd = await reload(); const n = Object.keys(dd.sales[day] || {}).length; if (!n) { msg('#import-msg', `${day} 에는 판매가 없습니다`, 'err'); return; }
  if (!confirm(`${day} 판매 ${n}줄을 지울까요? (광고·마진은 그대로)`)) return;
  delete dd.sales[day]; await S.save(dd); await reload(); renderFoot(); msg('#import-msg', `${day} 판매 ${n}줄을 지웠습니다. 맞는 날짜로 파일을 다시 올리세요`, 'ok');
};
$('#set-apiOnlyReport').onchange = async () => { const on = $('#set-apiOnlyReport').checked; await chrome.storage.sync.set({ apiOnlyReport: on }); toast(on ? `API 전용 모드에서도 매일 예약 시각에 광고 보고서는 받습니다` : '광고 보고서 자동 받기를 껐습니다'); renderAutoBanner(); };
$('#set-invApiFallback').onchange = async () => { await chrome.storage.sync.set({ invApiFallback: $('#set-invApiFallback').checked }); msg('#cp-msg', '저장했습니다', 'ok'); };
$('#set-apiOnly').onchange = async () => { const on = $('#set-apiOnly').checked; if (!on && !confirm('API 전용 모드를 끄면 쿠팡 화면 자동 수집(매일 수집·실시간 등)이 다시 켜집니다. 쿠팡 정책상 제재될 수 있습니다. 끌까요?')) { $('#set-apiOnly').checked = true; return; } await chrome.storage.sync.set({ apiOnly: on }); toast(on ? 'API 전용 모드: 쿠팡 화면 자동 수집을 멈췄습니다' : 'API 전용 모드를 껐습니다'); renderAutoBanner(); };
$('#cp-orders').onclick = async () => { const b = $('#cp-orders'); b.disabled = true; msg('#cp-orders-msg', '주문을 받는 중… (최근 30일, 1분쯤)'); const r = await chrome.runtime.sendMessage({ type: 'cpOrdersSync', days: 30 }).catch((e) => ({ ok: false, error: e.message })); b.disabled = false; msg('#cp-orders-msg', r?.ok ? `${r.from} ~ ${r.to} 주문 ${r.orders}건 → 판매 ${r.rows}줄${r.kept ? ` (엑셀로 받은 ${r.kept}일은 그대로)` : ''}${r.returnsError ? ` · 반품 목록 실패: ${r.returnsError}` : ` · 반품 ${r.returns}개·취소 ${r.cancels}개 중 ${r.matched}건 뺌`}` : r?.error || '실패', r?.ok ? 'ok' : 'err'); await reload(); renderFoot(); };
$('#cp-prices').onclick = async () => { const b = $('#cp-prices'); b.disabled = true; msg('#cp-prices-msg', '판매가를 확인하는 중… (상품 수에 따라 몇 분)'); const r = await chrome.runtime.sendMessage({ type: 'cpPriceSync' }).catch((e) => ({ ok: false, error: e.message })); b.disabled = false; msg('#cp-prices-msg', r?.ok ? `상품 ${r.products}개 · 옵션 ${r.options}개 확인${r.first ? ' — 처음이라 지금 가격을 기준으로 기록했습니다' : r.changed ? ` — 판매가 바뀐 옵션 ${r.changed}개 (옵션·마진 화면)` : ' — 바뀐 판매가 없음'}` : r?.error || '실패', r?.ok ? 'ok' : 'err'); await reload(); };
$('#cp-clear').onclick = async () => { if (!confirm('저장된 Open API 키를 지울까요? (재고는 다시 윙 화면으로 읽습니다)')) return; await chrome.runtime.sendMessage({ type: 'cpApiClear' }); msg('#cp-msg', '지웠습니다', 'ok'); loadCpApi(); };
async function loadLogin() {
  try { const l = await chrome.runtime.sendMessage({ type: 'loginStatus' }); $('#login-enabled').checked = !!l.enabled; $('#login-id').value = l.id || ''; $('#login-pw').value = ''; $('#login-pw').placeholder = l.hasPw ? '비밀번호 저장됨 (바꿀 때만 입력)' : '비밀번호'; const on = l.enabled && l.hasPw; $('#login-sub').innerHTML = on ? '<span class="dot" style="background:#1baf7a"></span><b style="color:#1baf7a">켜짐</b>' : '<span class="dot" style="background:#d03b3b"></span><b style="color:#d03b3b">꺼짐</b>' + (l.enabled && !l.hasPw ? ' <span class="sub">(비밀번호가 없어 동작 안 함)</span>' : ''); } catch { /* 무시 */ }
}
$('#login-save').onclick = async () => {
  const id = $('#login-id').value.trim(), pw = $('#login-pw').value, enabled = $('#login-enabled').checked;
  const cur = await chrome.runtime.sendMessage({ type: 'loginStatus' });
  if (enabled && (!id || (!pw && !cur.hasPw))) { msg('#login-msg', '아이디와 비밀번호를 넣어 주세요', 'err'); return; }
  if (pw) await chrome.runtime.sendMessage({ type: 'saveLogin', id, pw, enabled });
  else { await chrome.storage.local.set({ loginId: id, autoLogin: enabled }); }
  msg('#login-msg', enabled ? '자동 로그인 켜짐. 로그인이 풀려 있을 때 대신 로그인합니다.' : '자동 로그인 꺼짐', enabled ? 'ok' : 'err'); loadLogin(); loadSettings();
};
$('#login-clear').onclick = async () => { if (!confirm('저장된 아이디·비밀번호를 지우고 자동 로그인을 끌까요?')) return; await chrome.runtime.sendMessage({ type: 'clearLogin' }); msg('#login-msg', '지웠습니다', 'ok'); loadLogin(); };
$('#import-adreport').onchange = async (e) => {
  const files = [...e.target.files]; if (!files.length) return;
  msg('#adreport-msg', `${files.length}개 파일 읽는 중…`); const out = [];
  for (const f of files) {
    try { const r = await importAdReportFile(await f.arrayBuffer(), f.name, null); out.push(r.empty ? `${f.name}: 제목 줄만 있고 데이터가 0줄인 보고서입니다 (쿠팡이 아직 그 날을 집계하기 전에 만든 파일이면 광고센터에서 새로 만들어 받으세요) — 0행 저장` : `${f.name}: ${r.from}${r.from !== r.to ? ` ~ ${r.to}` : ''} ${r.days}일 · 캠페인 ${r.campaigns}개 · ${fmtInt(r.saved)}행 저장`); }
    catch (err) { out.push(`${f.name}: 실패 — ${err.message}`); }
  }
  e.target.value = '';
  msg('#adreport-msg', out.every((x) => x.includes('저장')) ? '저장했습니다' : '일부 실패', out.every((x) => x.includes('저장')) ? 'ok' : 'err');
  $('#adreport-info').innerHTML = out.map((x) => `<div>${esc(x)}</div>`).join('') + `<div style="margin-top:4px"><a href="#campaign">캠페인 분석</a> 에서 보세요.</div>`;
  await refreshAll();
};
$$('[data-reseturl]').forEach((b) => b.onclick = async () => { const k = b.dataset.reseturl; $('#set-' + k).value = SETTINGS[k]; await chrome.storage.sync.set({ [k]: SETTINGS[k] }); msg('#set-msg', '기본 주소로 되돌리고 저장했습니다', 'ok'); });
$$('[data-testurl]').forEach((b) => b.onclick = async () => {
  const kind = b.dataset.testurl;
  // 시험은 지금 칸에 적힌 주소로 한다 → 먼저 저장
  await chrome.storage.sync.set({ salesUrl: $('#set-salesUrl').value.trim(), adsUrl: $('#set-adsUrl').value.trim() });
  b.disabled = true; $('#url-test').textContent = `${kind === 'sales' ? '판매분석' : '광고 관리'} 주소를 열어 보는 중… (탭이 열렸다 닫힙니다)`;
  const r = await chrome.runtime.sendMessage({ type: 'testUrl', kind });
  b.disabled = false;
  const accLine = r.account?.length ? `<div>화면에 보이는 이름 후보: ${esc(r.account.join(' / '))} — 내 계정 이름을 위 칸에 적어 두세요.</div>` : '';
  if (r.hint) $('#url-test').innerHTML = `<span style="color:#a52a2a">${esc(r.hint)}</span>` + accLine;
  else if (r.ok) $('#url-test').innerHTML = `<span style="color:#0a7a0a">읽었습니다</span> · ${r.rows ? `${r.rows}줄 · 열: ${esc(r.headers.join(', '))}` : esc(r.download || '')}${r.date ? ` · 화면 날짜 ${r.date}` : ''}` + accLine;
  else $('#url-test').innerHTML = `<span style="color:#a52a2a">이 주소에서는 표도 다운로드 버튼도 못 찾았습니다</span> (${esc(r.url || '')}). ${esc(r.page || '')}. 로그인이 풀렸거나 다른 화면일 수 있습니다.`;
});
$('#report-now').onclick = async () => {
  await chrome.storage.sync.set({ adsReportUrl: $('#set-adsReportUrl').value.trim(), reportEnabled: $('#set-reportEnabled').checked, adsAccount: $('#set-adsAccount').value.trim() });
  msg('#set-msg', '광고 보고서 받는 중… (창이 떠서 광고센터 보고서 화면을 엽니다, 1~2분)'); $('#report-now').disabled = true;
  const r = await chrome.runtime.sendMessage({ type: 'collectReport' });
  $('#report-now').disabled = false;
  msg('#set-msg', r.ok ? `보고서 ${r.date} ${fmtInt(r.saved)}행 저장` : r.error, r.ok ? 'ok' : 'err'); loadSettings(); refreshAll();
};
$('#ads-clean-names').onclick = async () => {
  const dd = await reload(); const changed = S.cleanCampaignNames(dd); const map = S.cleanCampaignNames.last || {};
  if (changed) { await S.save(dd); await reload(); }
  const pairs = Object.entries(map).map(([a, b]) => `${a} → ${b}`);
  msg('#ads-msg', pairs.length ? `${pairs.length}개 이름 정리: ${pairs.join(' / ')}` : '정리할 이름이 없습니다 (배지·버튼 글자가 붙은 캠페인 이름 없음)', pairs.length ? 'ok' : '');
  loadAds(); renderFoot();
};
$('#ads-delete-day').onclick = async () => {
  const date = $('#ads-date').value; const d = await reload(); const n = Object.keys(d.ads[date] || {}).length;
  if (!n) { msg('#ads-msg', '이 날짜에 광고 데이터가 없습니다', 'err'); return; }
  if (!confirm(`${date} 광고 데이터 ${n}건(캠페인 ${Object.keys(d.ads[date]).slice(0, 5).join(', ')}${n > 5 ? ' …' : ''})을 모두 지울까요?`)) return;
  delete d.ads[date]; await S.save(d); await reload(); loadAds(); msg('#ads-msg', `${date} 광고 ${n}건 삭제`, 'ok');
};
$('#set-save').onclick = async () => { const out = {}; for (const k of Object.keys(SETTINGS)) { const el = $('#set-' + k); if (!el) continue; out[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) : el.value.trim(); } await chrome.storage.sync.set(out); msg('#set-msg', '저장됨', 'ok'); };
$('#run-auto').onclick = async () => { msg('#set-msg', '자동 수집 중… (작은 창이 떠서 쿠팡 화면을 열고 끝나면 닫힙니다, 1~2분)'); const rs = await chrome.runtime.sendMessage({ type: 'runAuto' }); msg('#set-msg', rs.every((r) => r.ok) ? '완료' : rs.map((r) => r.ok ? '성공' : r.error).join(' / '), rs.every((r) => r.ok) ? 'ok' : 'err'); loadSettings(); refreshAll(); };

/* ===== 광고 외 지출 ===== */
$('#ex-date').value = localIso(yday);
$('#ex-cat').innerHTML = S.EXPENSE_CATEGORIES.map((c) => `<option value="${c}">${c}</option>`).join('') + '<option value="__custom">직접 입력…</option>';
$('#ex-cat').onchange = () => { $('#ex-cat-custom').style.display = $('#ex-cat').value === '__custom' ? '' : 'none'; };
$('#ex-add').onclick = async () => {
  const cat = $('#ex-cat').value === '__custom' ? $('#ex-cat-custom').value.trim() : $('#ex-cat').value;
  const amount = parseNumber($('#ex-amount').value);
  if (!$('#ex-date').value || !cat || !amount) { msg('#ex-msg', '날짜 · 사유 · 금액을 넣어 주세요', 'err'); return; }
  const d = await reload(); S.addExpense(d, { date: $('#ex-date').value, category: cat, amount, memo: $('#ex-memo').value, mode: $('#ex-mode').value, days: Number($('#ex-days').value) || 30 }); await S.save(d);
  $('#ex-amount').value = ''; $('#ex-memo').value = ''; msg('#ex-msg', '추가됨', 'ok'); await reload(); $('#ex-month').value = $('#ex-date').value.slice(0, 7); renderExpense(); renderFoot();
};
$('#ex-month').onchange = () => renderExpense();
function renderExpense() {
  const d = DATA; const list = [...(d.expenses || [])].sort((a, b) => b.date.localeCompare(a.date));
  const months = [...new Set([...list.map((e) => e.date.slice(0, 7)), localIso(yday).slice(0, 7)])].sort().reverse();
  const sel = $('#ex-month'); const cur = sel.value || (list[0] ? list[0].date.slice(0, 7) : months[0]);
  sel.innerHTML = '<option value="">전체</option>' + months.map((m) => `<option value="${m}" ${m === cur ? 'selected' : ''}>${m.replace('-', '년 ')}월</option>`).join('');
  const shown = list.filter((e) => !sel.value || e.date.startsWith(sel.value));
  $('#ex-sub').textContent = `${shown.length}건 · ${fmtWon(shown.reduce((a, e) => a + e.amount, 0))}원`;
  const tb = $('#ex-table tbody'); tb.innerHTML = '';
  for (const e of shown) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td class="l"><input type="date" data-k="date" value="${e.date}"></td><td class="l"><input type="text" data-k="category" value="${esc(e.category)}" list="ex-cat-list" style="width:110px"></td><td><input type="number" data-k="amount" value="${e.amount}" style="width:120px"></td><td class="l"><input type="text" data-k="memo" value="${esc(e.memo)}" style="width:200px"></td><td class="l"><select data-k="mode"><option value="span" ${e.mode === 'span' || !e.mode ? 'selected' : ''}>입력일부터 N일</option><option value="month" ${e.mode === 'month' ? 'selected' : ''}>월에 나눠</option><option value="day" ${e.mode === 'day' ? 'selected' : ''}>그 날에</option></select> <input type="number" data-k="days" value="${e.days || 30}" min="1" style="width:56px" title="나눌 일수">일</td><td class="actions"><button class="btn primary sm">저장</button> <button class="btn danger sm">삭제</button></td>`;
    const [save, del] = tr.querySelectorAll('button');
    save.onclick = async () => { const g = (k) => tr.querySelector(`[data-k=${k}]`).value; const dd = await reload(); S.addExpense(dd, { id: e.id, date: g('date'), category: g('category'), amount: parseNumber(g('amount')), memo: g('memo'), mode: g('mode'), days: Number(g('days')) || 30 }); await S.save(dd); await reload(); renderExpense(); msg('#ex-msg', '저장됨', 'ok'); };
    del.onclick = async () => { if (confirm('이 지출을 삭제할까요?')) { const dd = await reload(); S.deleteExpense(dd, e.id); await S.save(dd); await reload(); renderExpense(); } };
    tb.appendChild(tr);
  }
  if (!document.getElementById('ex-cat-list')) document.body.insertAdjacentHTML('beforeend', `<datalist id="ex-cat-list">${S.EXPENSE_CATEGORIES.map((c) => `<option value="${c}">`).join('')}</datalist>`);
  // 월별 합계
  const allMonths = [...new Set([...S.dates(d).map((x) => x.slice(0, 7)), ...list.map((e) => e.date.slice(0, 7))])].sort().reverse().slice(0, 24);
  const mt = $('#ex-month-table tbody'); mt.innerHTML = '';
  for (const mk of allMonths) {
    const [y, m] = mk.split('-').map(Number); const endDay = new Date(y, m, 0).getDate();
    const led = computeLedger(d, `${mk}-01`, `${mk}-${String(endDay).padStart(2, '0')}`);
    const byCat = {}; for (const e of list.filter((x) => x.date.startsWith(mk))) byCat[e.category] = (byCat[e.category] || 0) + e.amount;
    mt.insertAdjacentHTML('beforeend', `<tr><td class="l">${mk.replace('-', '년 ')}월</td><td class="num">${fmtWon(led.grand.profit)}</td><td class="num">${led.grand.expense ? '−' + fmtWon(led.grand.expense) : ''}</td><td class="num ${led.grand.profit_net < 0 ? 'neg' : 'pos'}">${fmtWon(led.grand.profit_net)}</td><td class="l sub">${Object.entries(byCat).map(([c, v]) => `${esc(c)} ${fmtWon(v)}`).join(' · ')}</td></tr>`);
  }
}

/* ===== 세후 순마진 (종합소득세 추정) ===== */
// 기간의 세후 순이익: 연도별로 (기간 끝까지 누적 순이익의 세금) − (기간 시작 전날까지 누적 순이익의 세금)
function yearProfitUntil(y, until) { if (until < `${y}-01-01`) return 0; const led = computeLedger(DATA, `${y}-01-01`, until); return Object.values(led.daily).reduce((a, v) => a + v.profit_net, 0); }
function periodAfterTax(start, end) {
  let profit = 0, tax = 0;
  for (let y = Number(start.slice(0, 4)); y <= Number(end.slice(0, 4)); y++) {
    const st = taxSettingsFor(y);
    const s = start > `${y}-01-01` ? start : `${y}-01-01`, e = end < `${y}-12-31` ? end : `${y}-12-31`;
    const before = yearProfitUntil(y, addDays(s, -1)), through = yearProfitUntil(y, e);
    const t = computeYearTax(y, through, st).bizTax - computeYearTax(y, before, st).bizTax;
    profit += through - before; tax += Math.max(0, t);
  }
  return { profit, tax, net: profit - tax, rate: profit > 0 ? tax / profit : 0 };
}
let taxSettingsAll = {};
async function loadTaxSettings() { const r = await chrome.storage.sync.get('taxSettings'); taxSettingsAll = r.taxSettings || {}; }
const taxSettingsFor = (y) => ({ ...DEFAULT_TAX_SETTINGS, ...(taxSettingsAll.default || {}), ...(taxSettingsAll[y] || {}) });
async function renderTax() {
  await loadTaxSettings();
  const years = [...new Set([...S.dates(DATA).map((d) => d.slice(0, 4)), String(today.getFullYear())])].sort().reverse();
  const sel = $('#tax-year'); const cur = sel.value || String(today.getFullYear());
  sel.innerHTML = years.map((y) => `<option value="${y}" ${y === cur ? 'selected' : ''}>${y}년</option>`).join('');
  const y = Number(sel.value); const st = taxSettingsFor(y);
  for (const k of ['salary', 'reliefRate', 'extraDeductions', 'otherCredits', 'extraExpenses']) $('#tx-' + k).value = st[k] ?? 0;
  $('#tx-localTax').checked = !!st.localTax; $('#tx-spouse').checked = !!st.spouse; $('#tx-children').value = (st.childrenBirthYears || []).join(', ');
  $('#tx-basic').textContent = `본인${st.spouse ? '·배우자' : ''}${(st.childrenBirthYears || []).length ? '·자녀 ' + st.childrenBirthYears.length + '명' : ''} = ${fmtWon(basicDeduction(st))}원`;
  const led = computeLedger(DATA, `${y}-01-01`, `${y}-12-31`);
  const monthly = {}; for (const [d, v] of Object.entries(led.daily)) { const m = Number(d.slice(5, 7)); monthly[m] = (monthly[m] || 0) + v.profit_net; }
  const total = Object.values(monthly).reduce((a, b) => a + b, 0);
  const r = computeYearTax(y, total, st);
  const lastDate = S.dates(DATA).filter((d) => d.startsWith(String(y))).pop();
  $('#tax-sub').textContent = lastDate ? `${y}-01-01 ~ ${lastDate} 장부 기준` : '이 연도의 데이터가 없습니다';
  const kpis = [
    { k: '연 누적 순이익 (세전, 광고 외 지출 차감)', v: fmtWon(total) + '원', d: led.grand.expense ? `광고 외 지출 −${fmtWon(led.grand.expense)}원 반영` : '', color: '#4a3aa7' },
    { k: '쿠팡 몫 세금 (지방세 포함)', v: fmtWon(r.bizTax) + '원', d: `실효세율 ${(r.effectiveRate * 100).toFixed(1)}%`, color: '#eb6834' },
    { k: '세후 순마진', v: fmtWon(r.netAfterTax) + '원', bad: r.netAfterTax < 0, d: `순이익의 ${total ? Math.round(r.netAfterTax / total * 100) : 0}%`, color: '#1baf7a' },
    { k: '한계세율 (다음 1원에 붙는 세율)', v: (r.marginalEffective * 100).toFixed(2) + '%', d: `${Math.round(r.withBiz.marginal * 100)}% 구간 × (1 − 감면 ${Math.round(r.reliefApplied * 100)}%)${st.localTax ? ' × 지방세 1.1' : ''}${r.reliefApplied < st.reliefRate / 100 - 1e-9 ? ' · 최저한세로 감면 제한' : ''}`, color: '#2a78d6' },
    { k: '근로소득', v: fmtWon(st.salary) + '원', d: `근로소득금액 ${fmtWon(r.earned)}원`, color: '#17202a' },
  ];
  $('#tax-kpis').innerHTML = kpis.map((x) => `<div class="kpi"><div class="k"><span class="dot" style="background:${x.color}"></span>${x.k}</div><div class="v num ${x.bad ? 'bad' : ''}">${x.v}</div><div class="d">${x.d || ''}</div></div>`).join('');
  // 월별
  const mb = monthlyBreakdown(y, monthly, st);
  let h = '<thead><tr><th class="l">월</th><th>순이익</th><th>누적</th><th>세금</th><th>세후 순이익</th><th>세율</th></tr></thead><tbody>';
  for (const m of mb) { if (m.empty) { h += `<tr><td class="l">${m.month}월</td><td class="sub" colspan="5" style="text-align:left">데이터 없음</td></tr>`; continue; } h += `<tr><td class="l">${m.month}월</td><td class="num ${m.profit < 0 ? 'neg' : ''}">${fmtWon(m.profit)}</td><td class="num">${fmtWon(m.cum)}</td><td class="num">${fmtWon(m.tax)}</td><td class="num ${m.net < 0 ? 'neg' : 'pos'}">${fmtWon(m.net)}</td><td class="num">${m.profit > 0 ? (m.rate * 100).toFixed(1) + '%' : ''}</td></tr>`; }
  h += `</tbody><tfoot><tr><td class="l">합계</td><td class="num">${fmtWon(total)}</td><td></td><td class="num">${fmtWon(r.bizTax)}</td><td class="num ${r.netAfterTax < 0 ? 'neg' : 'pos'}">${fmtWon(r.netAfterTax)}</td><td class="num">${(r.effectiveRate * 100).toFixed(1)}%</td></tr></tfoot>`;
  $('#tax-month-table').innerHTML = h;
  // 계산 내역
  const W = r.withBiz, O = r.salaryOnly;
  const fam = `본인${st.spouse ? '·배우자' : ''}${(st.childrenBirthYears || []).length ? '·자녀' + st.childrenBirthYears.length : ''}`;
  const rows = [['근로소득금액', r.earned, r.earned], ['사업소득금액 (쿠팡)', W.total - r.earned, 0], ['종합소득금액', W.total, O.total], [`− 소득공제 (기본공제 ${fam} ${fmtWon(r.basicDeduction)} + 추가 ${fmtWon(st.extraDeductions || 0)})`, r.deductions, r.deductions], ['과세표준', W.base, O.base],
    ['산출세액', W.gross, O.gross], ['− 근로소득세액공제', W.earnedCredit, O.earnedCredit], ['− 청년창업 세액감면', W.relief, O.relief], [`− 자녀세액공제 (8세 이상 자녀)`, W.childCredit, O.childCredit], ['− 기타 세액공제', st.otherCredits, st.otherCredits], ['결정세액', W.determined, O.determined], ['+ 지방소득세', W.local, O.local], ['총 세금', W.all, O.all]];
  $('#tax-detail-sub').textContent = `${y}년 귀속`;
  $('#tax-detail-table').innerHTML = '<thead><tr><th class="l">항목</th><th>근로 + 쿠팡</th><th>근로만</th><th>차이 (쿠팡 몫)</th></tr></thead><tbody>' + rows.map(([l, a, b]) => `<tr class="${/총 세금|과세표준|결정세액/.test(l) ? 'profit' : ''}"><td class="l">${l}</td><td class="num">${fmtWon(a)}</td><td class="num">${fmtWon(b)}</td><td class="num">${fmtWon(a - b)}</td></tr>`).join('') + '</tbody>';
  const br = bracketsFor(y); let lo = 0;
  $('#tax-bracket-table').innerHTML = '<thead><tr><th class="l">과세표준 구간</th><th>세율</th><th>누진공제</th></tr></thead><tbody>' + br.map(([cap, rate, ded]) => { const hit = W.base > lo && W.base <= cap; const row = `<tr style="${hit ? 'background:var(--accent-soft);font-weight:700' : ''}"><td class="l">${lo ? fmtWon(lo) + ' 초과 ' : ''}${cap === Infinity ? '' : fmtWon(cap) + ' 이하'}${hit ? ' ← 현재 구간' : ''}</td><td class="num">${Math.round(rate * 100)}%</td><td class="num">${fmtWon(ded)}</td></tr>`; lo = cap; return row; }).join('') + '</tbody>';
}
$('#tax-year').onchange = () => renderTax();
$('#tax-settings-toggle').onclick = () => { const e = $('#tax-settings'); e.style.display = e.style.display === 'none' ? '' : 'none'; };
$('#tx-save').onclick = async () => {
  const y = $('#tax-year').value; await loadTaxSettings();
  const children = $('#tx-children').value.split(/[,\s]+/).map((x) => parseInt(x, 10)).filter((x) => x >= 1950 && x <= 2100);
  taxSettingsAll[y] = { salary: Number($('#tx-salary').value), reliefRate: Number($('#tx-reliefRate').value), spouse: $('#tx-spouse').checked, childrenBirthYears: children, extraDeductions: Number($('#tx-extraDeductions').value), otherCredits: Number($('#tx-otherCredits').value), extraExpenses: Number($('#tx-extraExpenses').value), localTax: $('#tx-localTax').checked };
  taxSettingsAll.default = taxSettingsAll[y]; // 새 연도 기본값으로도 사용
  await chrome.storage.sync.set({ taxSettings: taxSettingsAll }); msg('#tx-msg', '저장됨', 'ok'); renderTax();
};

/* ===== 업데이트 ===== */
async function renderUpdate(force = false) {
  const u = force ? { latest: await checkRemote(true), current: chrome.runtime.getManifest().version } : await updateStatus();
  u.hasUpdate = !!u.latest && u.latest !== u.current && (await import('./lib/update.js')).cmpVersion(u.latest, u.current) > 0;
  $('#upd-sub').textContent = `지금 v${u.current}` + (u.latest ? ` · 최신 v${u.latest}` : ' · 최신 버전을 확인하지 못함');
  $('#update-banner').innerHTML = u.hasUpdate ? `<div class="notice">🆕 새 버전 <b>v${u.latest}</b> 이 있습니다 (지금 v${u.current}). <button class="btn primary sm" id="upd-apply-banner">지금 업데이트</button> <span class="sub">버튼 하나로 받아서 새로고침합니다. 안 되면 폴더의 업데이트.bat 을 더블클릭하세요.</span> <a href="#update">자세히</a></div>` : '';
  const b = $('#upd-apply-banner'); if (b) b.onclick = () => { showPage('data'); $('#update-card').scrollIntoView(); $('#upd-apply').click(); };
  return u;
}
// 한 번에 업데이트: 폴더 확인 → 파일 내려받아 덮어쓰기 → 버전 확인 → 새로고침
let updating = false;
// 다운로드 권한을 가진 다른 확장(켜진 것) — 이런 확장이 다운로드 이름을 정하면 크롬이 우리가 준 파일 이름을 무시한다
async function downloadExtList() {
  // 다른 위치에서 불러온 광고계산기(같은 이름)는 절대 끄지 않는다 — 그쪽 데이터가 진짜일 수 있다
  const me = chrome.runtime.getManifest().name;
  try { const all = await chrome.management.getAll(); return all.filter((x) => x.enabled && x.id !== chrome.runtime.id && x.name !== me && x.type === 'extension' && (x.permissions || []).includes('downloads')); } catch { return []; }
}
async function downloadExtensions() { return (await downloadExtList()).map((x) => x.name); }
// 업데이트하는 동안만 그 확장들을 잠깐 끈다 (끝나면 바로 다시 켬. 도중에 새로고침돼도 background 가 시작할 때 다시 켠다)
async function pauseDownloadExts() {
  const list = await downloadExtList(); const off = [];
  for (const x of list) { try { await chrome.management.setEnabled(x.id, false); off.push(x.id); } catch { /* 못 끄는 것(정책 설치 등)은 그대로 */ } }
  if (off.length) await chrome.storage.local.set({ pausedForUpdate: { ids: off, at: Date.now() } });
  return list.filter((x) => off.includes(x.id)).map((x) => x.name);
}
async function resumeDownloadExts() {
  const { pausedForUpdate } = await chrome.storage.local.get('pausedForUpdate'); if (!pausedForUpdate) return;
  for (const id of pausedForUpdate.ids || []) { try { await chrome.management.setEnabled(id, true); } catch { /* 무시 */ } }
  await chrome.storage.local.remove('pausedForUpdate');
}
async function runInAppUpdate() {
  if (updating) return; updating = true; const btn = $('#upd-apply'); btn.disabled = true;
  const say = (t, cls = '') => msg('#upd-progress', t, cls);
  try {
    let folder = $('#upd-folder').value.trim().replace(/[\\/]+$/, '');
    // chrome://extensions 의 '소스' 전체 경로를 붙여 넣은 경우: 다운로드 폴더 아래 부분만 남긴다 (…\Downloads\폴더\extension → 폴더)
    const full = folder.match(/^(?:[a-zA-Z]:[\\/]|\/)/) ? folder : null;
    if (full) {
      // 크롬 다운로드 위치(루트)를 알아내 그 아래 상대 경로로 바꾼다 (D:\\Claude작업\\… 처럼 다운로드 위치를 바꿔 쓰는 경우도)
      say('크롬 다운로드 위치 확인 중…'); const p0 = await probeFolder('');
      const p0p = String(p0.path || ''); const root = (/[\\/]extension[\\/]update-probe\.txt$/i.test(p0p) ? p0p.replace(/[\\/]extension[\\/]update-probe\.txt$/i, '') : p0p.replace(/[\\/][^\\/]*$/, '')).replace(/[\\/]+$/, '');
      const norm = (x) => x.replace(/\//g, '\\').toLowerCase(); let rel = null;
      if (root && norm(full).startsWith(norm(root) + '\\')) rel = full.slice(root.length + 1);
      else { const mm = full.match(/[\\/]downloads[\\/](.*)$/i); if (mm && /[\\/]downloads$/i.test(root)) rel = mm[1]; }
      if (rel == null) { say(`그 경로(${full})는 크롬 다운로드 위치(${root || '?'}) 밖이라 앱 안 업데이트로는 바꿀 수 없습니다. 그 폴더 안의 '업데이트.bat' 을 더블클릭하세요 (다운로드 위치와 상관없이 됩니다).`, 'err'); return; }
      folder = rel.replace(/[\\/]extension$/i, '').replace(/\\/g, '/');
    }
    // 흔한 경우를 차례로 시험: 적은 폴더 → 윈도우 '압축 풀기'가 만드는 같은 이름 두 겹 → 다운로드 폴더 바로 아래 extension
    const cands = [...new Set([folder, folder ? `${folder}/${folder.split('/').pop()}` : null, ''].filter((x) => x != null))];
    let pr = null, hit = null;
    const tryAll = async () => { for (const c of cands) { say(`폴더 확인 중… (${c || '다운로드 폴더 바로 아래'}/extension)`); pr = await probeFolder(c); if (pr.ok) { hit = c; break; } } };
    // 다운로드 권한을 가진 다른 확장(CocoCut·이미지 다운로더 등)은 파일 이름을 바꿔 저장시켜 프로그램 파일을 망가뜨릴 수 있다
    // → 확인부터 파일 받기가 끝날 때까지만 잠깐 끄고, 끝나면(실패해도) 바로 다시 켠다
    const paused = await pauseDownloadExts();
    if (paused.length) { say(`업데이트하는 동안만 다운로드 확장 ${paused.length}개(${paused.join(', ')})를 잠깐 끕니다…`); await new Promise((r) => setTimeout(r, 1500)); }
    await tryAll();
    if (hit == null) {
      // 크롬이 파일 이름을 바꿔 저장했으면(다른 확장이 다운로드 이름을 정하는 경우 등) 그 파일이 놓인 폴더를 다운로드 위치로 본다
      const renamed = !/[\\/]extension[\\/]update-probe\.txt$/i.test(pr.path);
      const root = renamed ? pr.path.replace(/[\\/][^\\/]*$/, '') : pr.path.replace(/[\\/][^\\/]*[\\/]extension[\\/]update-probe\.txt$/i, '').replace(/[\\/]extension[\\/]update-probe\.txt$/i, '');
      if (renamed) { const sus = await downloadExtensions(); say(`크롬이 업데이트 파일을 정한 이름대로 저장하지 않고 '${pr.path}' 로 바꿔 저장했습니다. 다운로드 이름을 바꾸는 다른 확장 프로그램 때문입니다${sus.length ? ` — 의심되는 확장: ${sus.map((x) => `「${x}」`).join(', ')} (chrome://extensions 에서 잠시 꺼 두면 앱 안 업데이트·백업 파일 이름이 정상이 됩니다)` : ''}. 이 상태에선 앱 안 업데이트가 안 되니, 프로그램 폴더(chrome://extensions → 쿠팡 광고계산기 → 세부정보 → 소스) 안의 '업데이트.bat' 을 더블클릭하세요.`, 'err'); return; }
      say(`크롬의 다운로드 위치(${root}) 안에 실행 중인 프로그램 폴더가 없습니다. 앱 안 업데이트는 크롬 '다운로드' 로 파일을 덮어써서, 다운로드 위치 안의 폴더만 바꿀 수 있습니다. 두 가지 중 하나를 하세요: ① 프로그램 폴더(chrome://extensions → 쿠팡 광고계산기 → 세부정보 → 소스) 안의 '업데이트.bat' 을 더블클릭 (다운로드 위치와 상관없이 됩니다) ② 크롬 설정 → 다운로드 → 위치를 프로그램 폴더가 있는 다운로드 폴더(예: C:\\Users\\…\\Downloads)로 바꾼 뒤 다시 누르기`, 'err'); return;
    }
    if (hit !== folder) { folder = hit; $('#upd-folder').value = hit; }
    await chrome.storage.local.set({ updateFolder: folder });
    const latest = await checkRemote(true); const cur = chrome.runtime.getManifest().version;
    say(`파일 받는 중… (v${cur} → v${latest || '?'})`);
    const r = await applyUpdate(folder, (t) => say(`받는 중 ${t}`));
    if (!r.ok) { say(`일부 파일을 못 받았습니다: ${r.failed.join(' / ')}. 폴더의 업데이트.bat 을 실행해 마무리하세요.`, 'err'); return; }
    if (r.diskVersion && r.diskVersion !== cur) {
      say(`완료: v${cur} → v${r.diskVersion}. 3초 뒤 새로고침합니다…`, 'ok');
      await chrome.storage.local.set({ reopenAppAfterUpdate: location.hash || '#data' });
      setTimeout(() => chrome.runtime.reload(), 3000);
    } else say(`파일 ${r.files}개를 받았지만 버전이 그대로입니다 (v${r.diskVersion || cur}). 이미 최신이거나, 폴더가 실행 중인 확장 폴더가 아닐 수 있습니다.`, r.diskVersion === latest ? 'ok' : 'err');
  } catch (e) { say('업데이트 실패: ' + e.message + ' — 폴더의 업데이트.bat 을 실행하세요.', 'err'); }
  finally { await resumeDownloadExts().catch(() => {}); updating = false; btn.disabled = false; }
}
$('#upd-apply').onclick = runInAppUpdate;
chrome.storage.local.get('updateFolder').then((r) => { $('#upd-folder').value = r.updateFolder ?? DEFAULT_FOLDER; });
$('#upd-check').onclick = async () => { msg('#upd-msg', '확인 중…'); const u = await renderUpdate(true); msg('#upd-msg', u.hasUpdate ? `새 버전 v${u.latest} 이 있습니다. 위의 '지금 업데이트' 를 누르세요.` : '최신 버전입니다.', u.hasUpdate ? 'err' : 'ok'); };
$('#upd-reload').onclick = async () => { if (!(await reloadIfFilesChanged())) { if (confirm('파일이 아직 바뀌지 않았습니다. 그래도 새로고침할까요?')) chrome.runtime.reload(); } };
$('#upd-zip').href = ZIP_URL;

// 예전 광고 보고서 한 덩어리가 너무 커서 읽지 않았을 때(읽으면 확장이 멈춤): 안내와 정리 버튼
function renderAdrowsBanner() {
  const box = $('#adrows-banner'); if (!box) return; const big = S.adrowsTooBig;
  if (SAFE_MODE) { box.innerHTML = `<div class="notice" style="background:#fff3c4;border-color:#f0d98a;color:#6b4a00;margin-bottom:10px">🛟 <b>안전 모드</b>: 광고 보고서(키워드·옵션) 데이터를 읽지 않고 열었습니다. 업데이트·백업·설정은 쓸 수 있지만 <b>장부를 고치거나 저장할 수는 없습니다</b>. 업데이트 후 주소 끝의 <code>?safe=1</code> 을 지우고 다시 여세요.</div>`; return; }
  if (!big) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="notice" style="background:#fff3c4;border-color:#f0d98a;color:#6b4a00;margin-bottom:10px">⚠️ 예전 광고 보고서 데이터(${Math.round(big / 1e6)}MB)가 너무 커서, 읽으면 크롬이 광고계산기를 멈추게 해 <b>읽지 않았습니다</b>. 장부·판매·광고비는 그대로이고, 캠페인 분석(키워드·옵션)만 비어 보입니다.<br>
    ① 데이터 · 설정 → <b>복원</b>에 최근 자동 백업(.gz)을 올리면 광고 보고서도 달별로 나눠 다시 저장됩니다. 또는 ② <b>날짜를 정해 가져오기 → 📢 이 기간 광고 보고서 받기</b>로 필요한 기간(예: 최근 90일)을 다시 받으세요.
    <button class="btn sm" id="adrows-drop">읽지 못한 예전 데이터 지우기 (저장 공간 비우기)</button></div>`;
  $('#adrows-drop').onclick = async () => { if (!confirm('읽지 못한 예전 광고 보고서 데이터를 지울까요? (백업 파일에는 남아 있습니다)')) return; await S.dropOldAdrows(); renderAdrowsBanner(); toast('지웠습니다'); };
}
/* ===== 초기화 ===== */
// 광고계산기 탭은 하나만: 이 탭을 열면 예전에 열어 둔 다른 광고계산기 탭은 닫는다 (탭마다 수백 MB 를 써서 여러 개면 크롬이 확장을 멈춘다)
(async () => { try { const me = await chrome.tabs.getCurrent(); const others = (await chrome.tabs.query({ url: chrome.runtime.getURL('app.html') + '*' })).filter((t) => t.id !== me?.id); if (others.length) await chrome.tabs.remove(others.map((t) => t.id)); } catch { /* 무시 */ } })();
$('#ver').textContent = 'v' + chrome.runtime.getManifest().version;
renderAdrowsBanner();
renderUpdate();
reloadIfFilesChanged();
$('#ads-date').value = localIso(yday);
async function migrateEndDateBug() {
  if (SAFE_MODE) return;
  const { migratedEndDate } = await chrome.storage.local.get('migratedEndDate'); if (migratedEndDate) return;
  const dd = await reload(); const legacyDates = Object.keys(dd.legacy || {}).filter((x) => Object.keys(dd.legacy[x]).length).sort(); const cutoff = legacyDates[legacyDates.length - 1];
  let n = 0;
  if (cutoff) for (const date of Object.keys(dd.ads)) if (date <= cutoff) { n += Object.keys(dd.ads[date]).length; delete dd.ads[date]; }
  if (n) { await S.save(dd); await reload(); const { logs = [] } = await chrome.storage.local.get('logs'); logs.push(`${new Date().toLocaleString('ko-KR')} [정리] 종료일 열 오인으로 잘못된 날짜(${cutoff} 이전)에 저장된 광고 ${n}건 삭제`); await chrome.storage.local.set({ logs: logs.slice(-100) }); }
  await chrome.storage.local.set({ migratedEndDate: true });
}
(async () => {
  await reload(); await migrateAutoOptions(); await migrateEndDateBug(); renderFoot();
  let p = '30'; try { p = localStorage.getItem('cc-range') || '30'; } catch { /* 무시 */ }
  if (p === 'custom') p = '30';
  range.preset = p; [range.start, range.end] = presetRange(p); $('#r-start').value = range.start; $('#r-end').value = range.end;
  $$('#range button').forEach((b) => b.classList.toggle('active', b.dataset.r === p));
  const hash = location.hash.slice(1);
  if (hash === 'import' || hash === 'range' || hash === 'paste' || hash === 'update') { showPage(hash === 'paste' ? 'ads' : 'data'); if (hash === 'paste') $('#paste-details').open = true; if (hash === 'update') setTimeout(() => $('#update-card').scrollIntoView(), 100); }
  else showPage(hash || 'dash');
  snapshotPages();
  // 백그라운드(자동 수집 등)가 바꾼 것만 다시 그린다. 이 화면이 방금 저장해서 이미 다시 그렸으면 건너뜀 (두 번 그려 느려지던 것)
  chrome.storage.onChanged.addListener((ch, area) => { if (area !== 'local' || !(ch.ccdata || Object.keys(ch).some((k) => k.startsWith('ccadrows')))) return; const at = Date.now(); setTimeout(() => { if (lastLocalRefresh >= at - 50) return; reload().then(() => { renderFoot(); renderCurrent(); }); }, 700); });
  // 다른 탭에서 저장하고 이 탭으로 돌아왔을 때도 최신 데이터로 다시 그린다
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshAll(); });
})();
