// 서비스 워커: 매일 정해진 시각의 자동 수집(탭 열기 → '어제' 클릭 → 표 읽기 → 저장), 선택적 서버 전송.
import * as S from './lib/store.js';
import { fillWorkbook } from './lib/excelfill.js';
import { putFile, loadTemplate, saveTemplate } from './lib/excelstore.js';
import { gzip, gzipJsonStream } from './lib/gz.js';
import { normalizeSales, normalizeAds, yesterdayIso } from './lib/parse.js';
import { importAnyFile, dateFromUrl } from './lib/importer.js';
import { checkRemote, reloadIfFilesChanged, rememberName } from './lib/update.js';
import * as RT from './lib/realtime.js';
import * as INV from './lib/inventory.js';
import * as COMP from './lib/competitor.js';
import * as IPR from './lib/ipreport.js';
import * as CP from './lib/cpapi.js';

const DEFAULTS = { salesUrl: 'https://wing.coupang.com/tenants/business-insight/sales-analysis?start_date={date}&end_date={date}', adsUrl: 'https://advertising.coupang.com/marketing/dashboard/sales', autoEnabled: false, autoTime: '13:00', waitSeconds: 12, fillMissingDays: 7, ownWindow: true, reportEnabled: true, adsReportUrl: '', adsAccount: '', sellerName: '', serverSync: false, server: 'http://127.0.0.1:8765', excelAuto: false, realtimeEnabled: false, realtimeFrom: 9, realtimeTo: 23, invUrl: '', invApiFallback: false, apiOnly: true, apiOnlyReport: false, rtExtraHours: '' };
// API 전용 모드(기본): 쿠팡 화면을 자동으로 열어 읽는 일은 하지 않는다 (공식 Open API · 사장님이 직접 받은 파일만)
const API_ONLY_MSG = 'API 전용 모드라 쿠팡 화면을 자동으로 열어 읽지 않습니다 (데이터 · 설정 → API 전용 모드)';
const apiOnlyOn = (s) => s?.apiOnly !== false;
// API 전용 모드에서도 매일 예약 시각(13시) 광고 보고서만은 받는다 (사장님 선택, 데이터 · 설정에서 끌 수 있음)
// 쿠팡 페이지에 자동으로 들어가는 스크립트(화면 읽기 · 화면이 받은 데이터 모으기): API 전용 모드에서는 아예 넣지 않는다
const CC_SCRIPTS = [
  { id: 'cc-content', matches: ['https://*.coupang.com/*'], js: ['content.js'], runAt: 'document_idle', allFrames: true },
  { id: 'cc-sniff', matches: ['https://advertising.coupang.com/*'], js: ['sniff.js'], runAt: 'document_start', world: 'MAIN', allFrames: false },
  { id: 'cc-sniff-inv', matches: ['https://wing.coupang.com/tenants/rfm*'], js: ['sniff_inv.js'], runAt: 'document_start', world: 'MAIN', allFrames: false },
];
async function syncContentScripts() {
  try {
    const on = (await chrome.storage.sync.get({ apiOnly: true })).apiOnly !== false;
    const have = (await chrome.scripting.getRegisteredContentScripts()).map((x) => x.id); const ours = have.filter((id) => CC_SCRIPTS.some((c) => c.id === id));
    if (on) { if (ours.length) await chrome.scripting.unregisterContentScripts({ ids: ours }); }
    else { const add = CC_SCRIPTS.filter((c) => !have.includes(c.id)); if (add.length) await chrome.scripting.registerContentScripts(add.map((c) => ({ ...c, persistAcrossSessions: true }))); }
  } catch (e) { console.warn('content scripts', e); }
}
syncContentScripts();
const reportExempt = (s) => apiOnlyOn(s) && s?.apiOnlyReport === true && s?.reportEnabled !== false;
let expectUntil = 0, expectDate = null;
let reportWaiter = null; // 리포트 다운로드 → 저장 결과를 기다리는 resolve
const waitForReport = (ms) => new Promise((resolve) => { reportWaiter = resolve; setTimeout(() => { if (reportWaiter === resolve) { reportWaiter = null; resolve({ ok: false, error: '다운로드 대기 시간 초과' }); } }, ms); });
const settle = (r) => { const w = reportWaiter; reportWaiter = null; if (w) w(r); };
const getSettings = async () => ({ ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function log(line) {
  const { logs = [] } = await chrome.storage.local.get('logs');
  logs.push(`${new Date().toLocaleString('ko-KR')} ${line}`);
  await chrome.storage.local.set({ logs: logs.slice(-100) });
}

async function saveLocal(kind, date, records) {
  const rows = kind === 'sales' ? normalizeSales(records, date) : normalizeAds(records, date);
  if (!rows.length) throw new Error(`${kind === 'sales' ? '판매' : '광고'} 표는 찾았지만 인식된 행이 없습니다`);
  const d = await S.load();
  const n = kind === 'sales' ? S.upsertSales(d, rows) : S.upsertAds(d, rows);
  await S.save(d);
  return n;
}

// 고급: 파이썬 서버(coupang_calc)로도 보내기. 실패하면 조용히 큐에 보관.
async function syncServer(kind, date, records) {
  const s = await getSettings();
  if (!s.serverSync) return;
  try {
    const r = await fetch(`${s.server}/api/records`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, date, records }) });
    if (!r.ok) throw new Error(`서버 오류 ${r.status}`);
  } catch (e) {
    const { queue = [] } = await chrome.storage.local.get('queue');
    queue.push({ kind, date, records }); await chrome.storage.local.set({ queue: queue.slice(-50) });
    await log(`[서버] 전송 실패, 큐 보관: ${e.message}`);
  }
}
async function flushQueue() {
  const s = await getSettings(); if (!s.serverSync) return;
  const { queue = [] } = await chrome.storage.local.get('queue'); const left = [];
  for (const it of queue) { try { const r = await fetch(`${s.server}/api/records`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(it) }); if (!r.ok) left.push(it); } catch { left.push(it); } }
  await chrome.storage.local.set({ queue: left });
}

async function readFromTab(tabId, kind, type = 'read') {
  let ids = [0];
  try { const frames = await chrome.webNavigation.getAllFrames({ tabId }); if (frames) ids = frames.map((f) => f.frameId); } catch { /* 무시 */ }
  let best = null;
  for (const frameId of ids) {
    try { const r = await chrome.tabs.sendMessage(tabId, { type, kind }, { frameId }); if (r?.ok && (!best || r.records.length > best.records.length)) best = r; } catch { /* 무시 */ }
  }
  return best;
}
// 화면에 content.js 넣기: 모든 프레임 → 안 되면 본 화면만 → 그래도 안 되면 이미 들어가 있는지(manifest 로 자동 주입) 물어본다. 실패 이유는 lastInjectError 에 남긴다
let lastInjectError = '';
const inject = async (tabId) => {
  try { await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] }); return true; } catch (e) { lastInjectError = e?.message || String(e); }
  try { await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] }); return true; } catch (e) { lastInjectError = e?.message || String(e); }
  try { const r = await chrome.tabs.sendMessage(tabId, { type: 'pageInfo' }); if (r) return true; } catch { /* 없음 */ }
  return false;
};
// 크롬이 이 확장의 쿠팡 사이트 접근을 막았는지 (확장 세부정보 → 사이트 액세스 '클릭 시' 등)
const COUPANG_ORIGINS = ['https://*.coupang.com/*'];
async function hostAccess() { try { return await chrome.permissions.contains({ origins: COUPANG_ORIGINS }); } catch { return true; } }
// 스크립트를 못 넣는 탭(크롬 오류 페이지, 쿠팡이 아닌 주소, 아직 로딩 중)이면 무엇인지 알려 주고, 오류 페이지면 새로 고친다
async function tabState(tabId) {
  try { const t = await chrome.tabs.get(tabId); return { url: t.url || t.pendingUrl || '', title: t.title || '', status: t.status || '' }; } catch { return { url: '', title: '', status: 'closed' }; }
}
async function ensureInjectable(tabId, s) {
  if (await inject(tabId)) return null;
  for (let i = 0; i < 3; i++) {
    const t = await tabState(tabId);
    if (t.status === 'closed') return '탭이 닫혔습니다';
    if (/^chrome-error:|^chrome:/.test(t.url) || (!t.url && t.status === 'complete')) {
      await log(`[자동] 화면이 크롬 오류 페이지(${t.title || t.url || '빈 화면'})라 새로 고칩니다`);
      await chrome.tabs.reload(tabId).catch(() => {}); await sleep(Math.min(s.waitSeconds, 10) * 1000);
    } else if (t.url && !/coupang\.com/.test(t.url)) {
      return `쿠팡이 아닌 주소로 넘어갔습니다: ${t.url.slice(0, 100)}`;
    } else { await sleep(3000); }   // 아직 로딩 중
    if (await inject(tabId)) return null;
  }
  const t = await tabState(tabId);
  const access = await hostAccess();
  if (!access) { await chrome.storage.local.set({ hostAccessLost: Date.now() }); return `크롬이 이 확장의 쿠팡 사이트 접근을 막고 있습니다 (확장 프로그램 사이트 액세스). 광고계산기 앱 화면 맨 위의 '쿠팡 사이트 접근 허용' 을 누르거나, chrome://extensions → 쿠팡 광고계산기 세부정보 → 사이트 액세스를 '모든 사이트에서' 로 바꿔 주세요`; }
  return `화면에 스크립트를 넣지 못했습니다 (주소 ${t.url.slice(0, 100) || '없음'}, 제목 "${t.title.slice(0, 40)}", 상태 ${t.status}, 크롬 오류: ${String(lastInjectError).slice(0, 200) || '없음'})`;
}
// 백그라운드 탭은 화면이 늦게 그려질 수 있다 → 표가 보일 때까지 정해진 시간까지 다시 읽어 본다
async function readWithRetry(tabId, kind, deadline) {
  for (;;) {
    await inject(tabId);
    const r = await readFromTab(tabId, kind);
    if (r) return r;
    if (Date.now() >= deadline) return null;
    await sleep(2500);
  }
}

// 페이지 안(MAIN world)에서 실행되는 훅. 확장이 연 창에는 '사용자 클릭' 이 없어 window.open / target=_blank 로 여는
// 다운로드가 팝업 차단에 걸린다 → 새 창을 열지 않고 그 주소만 이벤트로 넘겨 확장이 직접 받는다.
function pageDownloadHook() {
  if (window.__ccHooked) return; window.__ccHooked = true;
  const abs = (u) => { try { return new URL(String(u), location.href).href; } catch { return String(u); } };   // '/fcc/download/…' 같은 상대 주소 → 절대 주소
  const send = (url, how) => { try { document.dispatchEvent(new CustomEvent('cc-download-url', { detail: { url: abs(url), how } })); } catch { /* 무시 */ } };
  const fakeWindow = (how) => {
    let href = '';
    const loc = { assign: (u) => send(u, how + '.assign'), replace: (u) => send(u, how + '.replace'), toString: () => href };
    Object.defineProperty(loc, 'href', { get: () => href, set: (u) => { href = String(u); send(u, how + '.href'); } });
    return { closed: false, close() {}, focus() {}, blur() {}, location: loc, document: { write() {}, close() {} }, opener: window };
  };
  window.open = function (url) { if (url && String(url) !== 'about:blank') { send(url, 'window.open'); return fakeWindow('window.open'); } return fakeWindow('window.open()'); };
  // blob 다운로드: 페이지가 URL.createObjectURL(blob) 로 만든 주소를 <a download> 로 누르면 확장이 그 파일을 읽을 수 없다
  // → blob 을 기억해 두었다가 그 주소가 눌리면 내용을 base64 로 이벤트에 실어 보낸다 (다운로드 자체는 그대로 진행)
  const blobs = new Map(); const origCreate = URL.createObjectURL.bind(URL);
  const sendBlob = (blob, name, how) => { const fr = new FileReader(); fr.onload = () => { try { document.dispatchEvent(new CustomEvent('cc-download-blob', { detail: { name: name || '', size: blob.size, type: blob.type || '', data: String(fr.result).split(',')[1] || '', how } })); } catch { /* 무시 */ } }; fr.readAsDataURL(blob); };
  // 화면에 붙이지 않은 <a> 로 내려주면 클릭 이벤트가 문서까지 오지 않는다 → 파일(blob)이 만들어지는 순간 바로 보낸다 (작은 이미지 등은 제외)
  URL.createObjectURL = function (obj) { const u = origCreate(obj); try { if (obj instanceof Blob) { blobs.set(u, obj); if (obj.size > 500 && !/^image\//.test(obj.type || '')) sendBlob(obj, '', 'createObjectURL'); } } catch { /* 무시 */ } return u; };
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[href^="blob:"]') : null;
    if (a) { const b = blobs.get(a.href); if (b) sendBlob(b, a.download || '', 'a[blob]'); }
  }, true);
  const origClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () { try { if (/^blob:/.test(this.href)) { const b = blobs.get(this.href); if (b) sendBlob(b, this.download || '', 'a.click(blob)'); } } catch { /* 무시 */ } return origClick.call(this); };
  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a[target="_blank"][href]') : null;
    if (a && /^https?:/.test(a.href) && !/^javascript:/.test(a.getAttribute('href') || '')) { e.preventDefault(); e.stopImmediatePropagation(); send(a.href, 'a[target=_blank]'); }
  }, true);
  document.addEventListener('submit', (e) => {
    const f = e.target; if (!f || f.target !== '_blank') return;
    if ((f.method || 'get').toLowerCase() === 'get') { e.preventDefault(); const u = new URL(f.action || location.href); new FormData(f).forEach((v, k) => u.searchParams.set(k, v)); send(u.href, 'form[target=_blank]'); }
  }, true);
}
const installHook = (tabId) => chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: pageDownloadHook }).catch(() => {});
let lastHookedUrl = null;   // 가로챈 다운로드 주소 (진단용)
const recentHooked = new Map();   // 같은 주소가 잇달아 두 번 잡히면(메뉴 클릭 이벤트가 겹침) 한 번만 받는다
let lastReportSavedAt = 0;        // 메뉴 클릭이 두 번 먹으면 새 파일 주소가 또 생기므로, 저장 직후 60초 안의 주소는 무시
async function fetchAndImport(url, how, baseUrl) {
  try { url = new URL(url, baseUrl || undefined).href; } catch { /* 그대로 */ }
  if (Date.now() - lastReportSavedAt < 60000 || reportFetching) return;
  const seen = recentHooked.get(url); if (seen && Date.now() - seen < 60000) return; recentHooked.set(url, Date.now());
  reportFetching = true; try { await fetchAndImportInner(url, how); } finally { reportFetching = false; }
}
let reportFetching = false;
let blobPending = false; const recentBlobs = new Map();
async function fetchAndImportInner(url, how) {
  lastHookedUrl = { url, how, at: Date.now() };
  try {
    const r = await fetch(url, { credentials: 'include' }); if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const cd = r.headers.get('content-disposition') || ''; const m = cd.match(/filename\*?=(?:UTF-8'')?"?([^";]+)/i);
    let name = m ? decodeURIComponent(m[1]) : (new URL(url).pathname.split('/').pop() || 'report.xlsx');
    if (!/\.(xlsx|xls|csv)$/i.test(name)) name += '.xlsx';
    const buf = await r.arrayBuffer();
    const res = await importAnyFile(buf, name, expectDate);
    expectDate = null;
    const label = res.kind === 'ads' ? '광고' : '판매';
    await log(`[다운로드] ${how} 로 받은 ${name} → ${res.date} ${label} ${res.saved}건 ${res.realtime ? '읽음 (오늘 실시간 ROAS 용 — 장부에는 넣지 않음)' : '저장'}`);
    lastReportSavedAt = Date.now();
    settle({ ok: true, saved: res.saved, date: res.date, kind: res.kind });
  } catch (e) {
    await log(`[다운로드] 주소를 직접 받아 읽지 못해(${e.message}) 크롬 다운로드로 넘깁니다: ${url.slice(0, 120)}`);
    try { await chrome.downloads.download({ url }); } catch (e2) { settle({ ok: false, error: `다운로드 시작 실패: ${e2.message}` }); }
  }
}

// 로그인 화면이면 (자동 로그인이 켜져 있을 때) 대신 로그인하고 원래 주소로 다시 간다
async function ensureLoggedIn(tabId, url, s) {
  const info = () => chrome.tabs.sendMessage(tabId, { type: 'pageInfo' }).catch(() => null);
  let p = await info();
  // 광고센터: 로그인이 풀리면 '어느 계정으로 로그인할지' 고르는 화면이 먼저 뜬다 → 왼쪽(쿠팡 윙 판매자) '로그인하기' 를 누르고 다음 화면으로
  if (p?.hasLoginChooser) {
    const c = await chrome.tabs.sendMessage(tabId, { type: 'clickLoginChooser' }).catch(() => null);
    await log(`[로그인] 광고센터 로그인 선택 화면 → '로그인하기' ${c?.ok ? '누름' : '못 찾음'}`);
    if (!c?.ok) return { needed: true, ok: false, reason: '광고센터 로그인 선택 화면에서 로그인하기 버튼을 찾지 못했습니다' };
    const t0 = Date.now(); let moved = false;
    while (Date.now() - t0 < 20000) { await sleep(2000); await inject(tabId); p = await info(); if (p && !p.hasLoginChooser) { moved = true; break; } }
    if (!moved) return { needed: true, ok: false, reason: "'로그인하기' 를 눌렀지만 화면이 바뀌지 않았습니다" };
    if (!p?.hasLogin) {   // 윙 세션이 살아 있어 바로 돌아온 경우
      const st = await tabState(tabId);
      if (!st.url.startsWith(url.split('?')[0])) { await chrome.tabs.update(tabId, { url }); await sleep(Math.min(s.waitSeconds, 8) * 1000); await inject(tabId); }
      await log('[로그인] 광고센터 로그인 통과 (윙 세션 사용)');
      return { needed: true, ok: true };
    }
  }
  if (!p?.hasLogin) return { needed: false };
  const { loginId = '', loginPw = '', autoLogin = false } = await chrome.storage.local.get(['loginId', 'loginPw', 'autoLogin']);
  if (!autoLogin || !loginId || !loginPw) return { needed: true, ok: false, reason: '로그인이 풀려 있습니다. 쿠팡에 로그인해 주세요 (설정의 자동 로그인을 켜 두면 대신 로그인합니다)' };
  let pw = ''; try { pw = decodeURIComponent(escape(atob(loginPw))); } catch { pw = ''; }
  const r = await chrome.tabs.sendMessage(tabId, { type: 'login', id: loginId, pw }).catch(() => null);
  if (!r?.ok) return { needed: true, ok: false, reason: `자동 로그인 실패: ${r?.reason || '로그인 칸을 찾지 못했습니다'}` };
  const t0 = Date.now();
  while (Date.now() - t0 < 25000) { await sleep(2500); await inject(tabId); p = await info(); if (p && !p.hasLogin) break; }
  if (!p || p.hasLogin) return { needed: true, ok: false, reason: '자동 로그인을 시도했지만 로그인 화면이 그대로입니다 (비밀번호가 틀렸거나 인증번호·로봇 확인이 필요). 직접 로그인해 주세요' };
  await log(`[로그인] 자동 로그인 성공 (${r.how})`);
  // 로그인 뒤 다른 화면으로 갔으면 원래 주소로
  await chrome.tabs.update(tabId, { url }); await sleep(Math.min(s.waitSeconds, 8) * 1000); await inject(tabId);
  return { needed: true, ok: true };
}

// 열린 화면이 내 계정인지 확인한다 (쿠팡 아이디 하나에 광고 계정이 여럿이거나, 다른 아이디로 로그인돼 있을 때 남의 숫자를 저장하지 않게)
async function ensureAccount(tabId, kind, s) {
  const want = String(kind === 'sales' ? s.sellerName : s.adsAccount || '').trim();
  const p = await chrome.tabs.sendMessage(tabId, { type: 'pageInfo' }).catch(() => null);
  const seen = [p?.title || '', ...(p?.header || [])];
  if (!want) return { ok: true, seen };
  const has = () => seen.some((t) => t.includes(want));
  if (has()) return { ok: true, seen };
  // 계정 전환 메뉴가 있으면 이름을 눌러 본다
  const c = await click(tabId, [want]); await sleep(4000); await inject(tabId);
  const p2 = await chrome.tabs.sendMessage(tabId, { type: 'pageInfo' }).catch(() => null);
  const seen2 = [p2?.title || '', ...(p2?.header || [])];
  if (seen2.some((t) => t.includes(want))) { await log(`[계정] '${want}' 로 전환했습니다 (${c.ok ? c.text : ''})`); return { ok: true, seen: seen2, switched: true }; }
  return { ok: false, seen: seen2, reason: `${kind === 'sales' ? '판매자센터' : '광고센터'} 화면이 '${want}' 계정이 아닙니다 (화면에 보이는 이름: ${seen2.filter(Boolean).slice(0, 8).join(' / ') || '없음'}). 저장하지 않았습니다. 쿠팡에서 '${want}' 계정으로 바꿔 두거나 설정의 계정 이름을 확인하세요` };
}

// 수집용 탭. 크롬은 보이지 않는(배경) 탭에서 화면 그리기를 멈추기 때문에, 기본은 작은 창을 따로 띄워 보이게 한다.
async function openWorkTab(url, s) {
  if (apiOnlyOn(s)) throw new Error(API_ONLY_MSG);
  if (!s.ownWindow) { const tab = await chrome.tabs.create({ url, active: false }); return { tab, close: () => chrome.tabs.remove(tab.id).catch(() => {}) }; }
  let prev = null; try { prev = await chrome.windows.getLastFocused(); } catch { /* 무시 */ }
  const win = await chrome.windows.create({ url, focused: true, type: 'normal', width: 1280, height: 860 });
  const tab = win.tabs?.[0] || (await chrome.tabs.query({ windowId: win.id }))[0];
  return { tab, close: async () => { await chrome.windows.remove(win.id).catch(() => {}); if (prev?.id && prev.id !== win.id) await chrome.windows.update(prev.id, { focused: true }).catch(() => {}); } };
}
// 실패했을 때 화면이 어땠는지 (로그인 화면인지, 아직 비어 있는지) 한 줄로
async function describePage(tabId) {
  try { const p = await chrome.tabs.sendMessage(tabId, { type: 'pageInfo' }); return `화면: "${(p.title || '').slice(0, 30)}" 글자 ${p.textLength}자, 캠페인 글자 ${p.hasCampaignText ? '있음' : '없음'}, 엑셀 다운로드 ${p.hasExcelDownload ? '있음' : '없음'}${p.hasLogin ? ', 로그인 화면으로 보임' : ''}`; }
  catch { const t = await tabState(tabId); return `화면 상태를 읽지 못함(스크립트 미주입) — 주소 ${t.url.slice(0, 100) || '없음'}, 제목 "${t.title.slice(0, 40)}", 상태 ${t.status}`; }
}

// 광고센터는 캠페인 목록(이름·목표·예산)을 먼저 그리고 성과 숫자(광고비·노출·클릭)는 뒤에 채운다.
// 성과 숫자가 하나라도 들어오고, 3초 간격 두 번 읽은 내용이 같아질 때까지 기다린다.
const NUM_HEADER = /노출|클릭|광고비|매출|전환/;
const hasNumbers = (r) => r?.records?.some((rec) => Object.entries(rec).some(([k, v]) => NUM_HEADER.test(k) && parseFloat(String(v).replace(/[^\d.]/g, '')) > 0));
async function readAdsSettled(tabId, deadline) {
  let prev = null;
  for (;;) {
    await inject(tabId);
    const r = await readFromTab(tabId, 'ads');
    if (r) {
      const same = prev && JSON.stringify(prev.records) === JSON.stringify(r.records);
      if (hasNumbers(r) && same) return r;
      if (Date.now() >= deadline) { r.notes = [...(r.notes || []), hasNumbers(r) ? '숫자 안정 전 마감' : '성과 숫자 없음(0)']; return r; }
      prev = r;
    } else if (Date.now() >= deadline) return null;
    await sleep(3000);
  }
}

// 주소가 도메인만이거나 목록 화면이 아닐 때 무엇을 고쳐야 하는지 알려 준다
function urlHint(kind, baseUrl) {
  const bare = /^https?:\/\/[^/]+\/?$/.test(String(baseUrl || '').trim());
  if (kind === 'ads' && (bare || !/\/marketing\//.test(baseUrl))) {
    return `광고 관리 주소가 캠페인 목록 화면이 아닙니다 (${baseUrl}). 광고센터 → 광고 관리 → 매출 성장 화면을 연 뒤 그 주소를 넣거나, 설정의 '기본 주소로' 를 누르세요 (${DEFAULTS.adsUrl})`;
  }
  if (kind === 'sales' && bare) return `판매분석 주소가 도메인만 있습니다 (${baseUrl}). 설정의 '기본 주소로' 를 누르세요 (${DEFAULTS.salesUrl})`;
  return null;
}

async function collectKind(kind, dateOverride, opts = {}) {
  const s = await getSettings();
  const target = opts.realtime ? RT.todayIso() : dateOverride || yesterdayIso();   // 실시간: 오늘 (장부에는 넣지 않음)
  const baseUrl = kind === 'sales' ? s.salesUrl : s.adsUrl;
  // 날짜를 콕 집어 받는데 주소에 {date} 가 없으면, 화면에 뜬 날(보통 어제) 값을 그 날짜로 잘못 저장하게 된다 → 미리 막는다
  if (!opts.realtime && dateOverride && !baseUrl.includes('{date}') && dateOverride !== yesterdayIso()) {
    throw new Error(`${kind === 'sales' ? '판매분석' : '광고 관리'} 주소에 {date} 가 없어 ${dateOverride} 를 열 수 없습니다. 광고센터에서 기간을 정해 보고서를 받아 '파일 올리기' 로 올리거나, 주소에 {date} 를 넣어 주세요`);
  }
  const url = baseUrl.replace(/\{date\}/g, target);
  const { tab, close } = await openWorkTab(url, s);
  const deadline = Date.now() + s.waitSeconds * 1000 + (kind === 'ads' ? 70000 : 45000);   // 화면이 늦게 떠도 이 시간까지는 기다린다
  try {
    await sleep(Math.min(s.waitSeconds, 8) * 1000);
    const bad = await ensureInjectable(tab.id, s); if (bad) throw new Error(`${kind === 'sales' ? '판매분석' : '광고 관리'} 화면을 열지 못했습니다: ${bad}`);
    const li = await ensureLoggedIn(tab.id, url, s);
    if (li.needed && !li.ok) throw new Error(li.reason);
    const acc = await ensureAccount(tab.id, kind, s);
    if (!acc.ok) throw new Error(acc.reason);
    if (!(kind === 'sales' ? s.sellerName : s.adsAccount)) await log(`[계정] ${KIND_NAME[kind]} 화면의 이름 후보: ${acc.seen.filter(Boolean).slice(0, 8).join(' / ')} — 설정의 '${kind === 'sales' ? '판매자센터 상호' : '광고 계정 이름'}' 에 내 것을 적어 두면 다른 계정이 열렸을 때 저장하지 않습니다`);
    const needYesterday = !url.includes('{date}') && !url.includes(target);
    const periodMsg = opts.realtime ? 'selectToday' : 'clickYesterday'; let todaySteps = [];
    const pickToday = async () => { const r = await chrome.tabs.sendMessage(tab.id, { type: 'selectToday' }).catch((e) => ({ ok: false, steps: [e.message] })); todaySteps = [...todaySteps, ...(r?.steps || [])]; if (r && !r.ok && r.buttons) todaySteps.push(`화면 버튼: ${r.buttons.join(' | ').slice(0, 300)}${r.inputs?.length ? ` · 입력칸: ${r.inputs.join(' | ').slice(0, 120)}` : ''}`); return r?.ok; };
    if (needYesterday && !opts.realtime) { try { await chrome.tabs.sendMessage(tab.id, { type: periodMsg }); await sleep(4000); } catch { /* 무시 */ } }   // 실시간은 기간을 바꾸지 않고 표의 '오늘 누적광고비' 칸을 읽는다
    let popupNote = '';
    if (kind === 'ads') { const cp0 = await chrome.tabs.sendMessage(tab.id, { type: 'closePopups' }).catch(() => null); if (cp0?.ok) { popupNote = `팝업 닫음(${cp0.closed.join(', ')})`; await sleep(2000); } }   // 공지 팝업이 표를 가리면 먼저 닫는다
    let r = kind === 'ads' ? await readAdsSettled(tab.id, deadline) : await readWithRetry(tab.id, kind, Date.now() + s.waitSeconds * 1000);
    if (r && popupNote) r.notes = [...(r.notes || []), popupNote];
    if (!r && kind === 'ads') {
      // 표가 안 보이면: 공지 팝업이 가렸을 수 있다 → 닫아 보고, 그래도 없으면 화면을 새로 고쳐 한 번 더 기다린다
      const cp = await chrome.tabs.sendMessage(tab.id, { type: 'closePopups' }).catch(() => null);
      if (cp?.ok) { popupNote = [popupNote, `팝업 닫음(${cp.closed.join(', ')})`].filter(Boolean).join(', '); await sleep(2500); r = await readAdsSettled(tab.id, Date.now() + 30000); }
      if (!r) {
        await chrome.tabs.reload(tab.id).catch(() => {}); await sleep(Math.min(s.waitSeconds, 10) * 1000); await inject(tab.id);
        // 새로 고치면 기간이 기본값(최근 7일 등)으로 돌아간다 → '어제' 를 다시 누른다 (안 그러면 여러 날 합계를 하루치로 저장)
        if (needYesterday && !opts.realtime) { await chrome.tabs.sendMessage(tab.id, { type: 'closePopups' }).catch(() => null); await chrome.tabs.sendMessage(tab.id, { type: periodMsg }).catch(() => null); await sleep(4000); await inject(tab.id); }
        r = await readAdsSettled(tab.id, Date.now() + 45000); popupNote = [popupNote, '새로 고쳐 다시 읽음'].filter(Boolean).join(', '); }
      if (r) r.notes = [...(r.notes || []), popupNote];
    }
    if (r && kind === 'ads') {
      // 화면이 어제 하루가 아니면(다른 날, 또는 여러 날 합계) 한 번 더 '어제' 를 눌러 보고, 그래도 아니면 저장하지 않는다
      const wrong = (x) => (x?.period && x.period.start !== x.period.end) || (x?.date && x.date !== target);
      if (!opts.realtime && wrong(r)) {
        const c = opts.realtime ? { clicked: await pickToday() } : await chrome.tabs.sendMessage(tab.id, { type: periodMsg }).catch(() => ({ clicked: false }));
        await sleep(4000); await inject(tab.id);
        r = (await readFromTab(tab.id, kind)) || r;
        if (wrong(r)) {
          const shown = r.period && r.period.start !== r.period.end ? `${r.period.start} ~ ${r.period.end} (여러 날 합계)` : r.date;
          if (opts.realtime) throw new Error(`광고센터 화면 기간이 ${shown} 이라 오늘(${target}) 값이 아닙니다. 오늘로 바꾸기: ${todaySteps.join(' → ').slice(0, 700) || '시도 없음'}`);
          throw new Error(`광고센터 화면 기간이 ${shown} 이라 어제(${target}) 값이 아닙니다. '어제' 버튼을 ${c?.clicked ? '눌렀지만 바뀌지 않았습니다' : '찾지 못했습니다'} — 저장하지 않았습니다. 광고센터에서 기간을 '어제' 로 바꿔 두면 다음부터 그대로 열립니다`);
        }
      }
      // 여러 쪽이면 전체 읽기. 끝 쪽까지 못 갔으면 3초 뒤 한 번 더.
      let full = await readFromTab(tab.id, kind, 'readAll');
      if (full && full.total > 1 && (full.pages || 0) < full.total) { await sleep(3000); const again = await readFromTab(tab.id, kind, 'readAll'); if (again?.records?.length > (full.records?.length || 0)) full = again; }
      if (full?.records?.length > r.records.length) r = { ...full, notes: [...(r.notes || []), ...(full.notes || [])] };
      else if (full) r.notes = [...(r.notes || []), ...(full.notes || []), `전체 읽기 ${full.pages || '?'}쪽/${full.total || '?'}쪽 ${full.records?.length || 0}건`];
      if (opts.realtime) return { ok: true, records: r.records, notes: r.notes || [], date: r.date || null, period: r.period || null };   // 실시간: 저장하지 않고 돌려준다
      // 끝 쪽까지 못 갔거나 화면의 전체 개수보다 적게 읽었으면 '일부만 읽음' → 창을 새로 열어 다시 (마지막 시도면 일부라도 저장)
      const partial = full && ((full.total > 1 && (full.pages || 0) < full.total) || (full.shownTotal && full.shownTotal > (r.records?.length || 0)));
      if (partial && !opts.lastTry) throw new Error(`광고 목록 일부만 읽혔습니다 (${r.records.length}건, ${(r.notes || []).join(', ')})`);
      if (partial) r.notes = [...(r.notes || []), '⚠ 일부만 읽힌 채 저장됨 — 다시 수집하면 채워집니다'];
      if (!hasNumbers(r)) throw new Error(`광고 목록 ${r.records.length}줄을 읽었지만 광고비·노출·클릭이 모두 0입니다 (성과 숫자가 아직 안 채워진 것으로 보여 저장하지 않았습니다). 설정의 대기(초)를 올려 보세요`);
      // 일부 줄만 성과가 0이면(늦게 채워지는 줄) 3초 뒤 한 번 더 읽어, 캠페인별로 숫자가 있는 쪽을 쓴다
      const rowHasNumbers = (rec) => Object.entries(rec).some(([k, v]) => NUM_HEADER.test(k) && parseFloat(String(v).replace(/[^\d.]/g, '')) > 0);
      let zeros = r.records.filter((rec) => !rowHasNumbers(rec)).length;
      if (zeros) {
        await sleep(3000);
        const again = await readFromTab(tab.id, kind, 'readAll');
        if (again?.records?.length) {
          const key = (rec) => String(Object.values(rec)[0] || '');
          const byName = new Map(again.records.map((rec) => [key(rec), rec]));
          r.records = r.records.map((rec) => (!rowHasNumbers(rec) && rowHasNumbers(byName.get(key(rec)) || {}) ? byName.get(key(rec)) : rec));
          for (const rec of again.records) if (!r.records.some((x) => key(x) === key(rec))) r.records.push(rec);
          const left = r.records.filter((rec) => !rowHasNumbers(rec)).length;
          r.notes = [...(r.notes || []), `성과 0인 줄 ${zeros}개 → 다시 읽어 ${zeros - left}개 채움${left ? `, ${left}개는 여전히 0` : ''}`];
        }
      }
    }
    if (!r && kind === 'sales') {
      // 판매분석은 표가 없다 → 엑셀 다운로드 → 상품별 판매 리포트. 다운로드 감지가 이어서 저장한다.
      let c = null;
      for (let i = 0; i < 3 && Date.now() < deadline; i++) {
        await inject(tab.id);
        c = await chrome.tabs.sendMessage(tab.id, { type: 'clickDownloadReport' }).catch(() => null);
        if (c?.ok) break;
        await sleep(4000);
      }
      if (!c?.ok) throw new Error(`${c?.reason || '엑셀 다운로드 버튼을 찾지 못했습니다'} (${url}) — ${await describePage(tab.id)}. 화면이 다 뜨기 전이면 설정의 '대기(초)' 를 올려 보세요`);
      // 버튼은 찾았다 → 새 창 열기를 가로채는 훅을 심고 실제로 누른 뒤 파일을 기다린다. 30초 안에 안 오면 한 번 더 누른다.
      await installHook(tab.id);
      expectUntil = Date.now() + 150000; expectDate = target; lastHookedUrl = null;
      let res = null;
      for (let i = 0; i < 2 && !res?.ok; i++) {
        const waiting = waitForReport(i === 0 ? 30000 : 60000);
        await chrome.tabs.sendMessage(tab.id, { type: 'clickDownloadReport' }).catch(() => null);
        res = await waiting; // 훅(fetchAndImport) 또는 downloads.onChanged 에서 저장이 끝나면 풀린다
      }
      if (!res?.ok) throw new Error(`${res?.error || '리포트 저장 실패'} — 다운로드 메뉴는 눌렀지만 파일이 내려오지 않았습니다 (${await describePage(tab.id)}${lastHookedUrl ? `, 가로챈 주소 ${lastHookedUrl.how}` : ', 새 창 열기 감지 안 됨'}). 크롬 설정의 '다운로드 전에 저장 위치 묻기' 가 켜져 있으면 꺼 주세요`);
      return { ok: true, saved: res.saved, date: res.date };
    }
    if (!r) {
      let extra = '';
      if (kind === 'ads') { const bd = await chrome.tabs.sendMessage(tab.id, { type: 'buttonsDiag' }).catch(() => null); if (bd?.buttons?.length) extra = ` · 화면 버튼: ${bd.buttons.slice(0, 20).join(' | ').slice(0, 300)}`; if (popupNote) extra += ` · ${popupNote}`; }
      throw new Error(urlHint(kind, baseUrl) || `${kind === 'sales' ? '판매' : '광고'} 표를 찾지 못했습니다 (${url}) — ${await describePage(tab.id)}${extra}. 로그인이 풀렸거나 화면이 아직 안 그려진 것일 수 있습니다`);
    }
    // 화면에 뜬 날짜가 요청한 날짜와 다르면 저장하지 않는다 (다른 날 숫자가 그 날짜로 들어가는 사고 방지)
    if (dateOverride && r.date && r.date !== dateOverride) throw new Error(`화면에 보이는 날짜(${r.date})가 요청한 날짜(${dateOverride})와 달라 저장하지 않았습니다`);
    const date = dateOverride || r.date || yesterdayIso();
    if (date > yesterdayIso()) throw new Error(`화면 날짜가 ${date}(오늘 또는 미래)라 저장하지 않았습니다. 화면이 '오늘' 기간으로 열려 어제(${yesterdayIso()}) 값이 아닙니다`);
    if (kind === 'ads') {
      // 화면 기간을 확인하지 못했는데 광고비 합계가 평소 하루치보다 훨씬 크면 여러 날 합계로 보고 저장하지 않는다 (다시 시도됨)
      const tot = normalizeAds(r.records, date).reduce((a, x) => a + (x.spend || 0), 0);
      const d0 = await S.load(); const hist = Object.keys(d0.ads || {}).filter((x) => x < date).sort().slice(-14).map((x) => Object.values(d0.ads[x] || {}).reduce((a, y) => a + (y.spend || 0), 0)).filter((v) => v > 0).sort((a, b) => a - b);
      const med = hist.length ? hist[Math.floor(hist.length / 2)] : 0;
      if (!r.period && !r.date && hist.length >= 5 && tot > med * 2.5) throw new Error(`광고센터 화면의 기간을 확인하지 못했고, 광고비 합계(${Math.round(tot).toLocaleString('ko-KR')}원)가 평소 하루(${Math.round(med).toLocaleString('ko-KR')}원)의 ${(tot / med).toFixed(1)}배라 여러 날 합계로 보여 저장하지 않았습니다`);
      if (r.period && r.period.start === r.period.end && r.period.start !== date) throw new Error(`화면 기간(${r.period.start})이 ${date} 가 아니라 저장하지 않았습니다`);
    }
    const n = await saveLocal(kind, date, r.records);
    await syncServer(kind, date, r.records);
    await log(`[자동] ${kind === 'sales' ? '판매' : '광고'} ${date} ${n}건 저장` + (kind === 'ads' ? ` (${r.pages ? `${r.pages}/${r.total || '?'}쪽` : '1쪽'}${r.notes?.length ? ', ' + r.notes.join(', ') : ''})` : ''));
    return { ok: true, saved: n, date };
  } finally { await close(); }
}

// ---- 광고 보고서(키워드·옵션별) 자동 받기: 보고서 화면 → 어제 → 키워드 → 다운로드. 화면 구조를 글자로 찾는다. ----
const click = (tabId, texts, opts = {}) => chrome.tabs.sendMessage(tabId, { type: 'clickText', texts, ...opts }).catch(() => ({ ok: false }));
const diag = async (tabId) => { const d = await chrome.tabs.sendMessage(tabId, { type: 'buttonsDiag' }).catch(() => null); return d ? `주소 ${d.url.slice(0, 90)} · 버튼: ${d.buttons.join(' | ').slice(0, 600)} · 입력칸: ${d.inputs.join(', ')}` : '화면 정보 없음'; };
async function collectReport(dateOverride, span = null) {
  let s = await getSettings(); if (reportExempt(s)) s = { ...s, apiOnly: false };
  const target = dateOverride || yesterdayIso();
  const from = span?.from || target, to = span?.to || target;   // 기간 보고서면 from~to, 아니면 어제 하루
  const url = (s.adsReportUrl || s.adsUrl).replace(/\{date\}/g, target);
  const { tab, close } = await openWorkTab(url, s);
  const steps = [];
  try {
    await sleep(Math.min(s.waitSeconds, 8) * 1000);
    const bad = await ensureInjectable(tab.id, s); if (bad) throw new Error(`광고센터를 열지 못했습니다: ${bad}`);
    const li = await ensureLoggedIn(tab.id, url, s); if (li.needed && !li.ok) throw new Error(li.reason);
    const acc = await ensureAccount(tab.id, 'ads', s); if (!acc.ok) throw new Error(acc.reason);
    const info = () => chrome.tabs.sendMessage(tab.id, { type: 'pageInfo' }).catch(() => null);
    // 1) 보고서 화면으로. 지금 화면이 보고서 화면인지 확인하고, 아니면 메뉴 링크 → 후보 주소 순으로 찾는다. 찾은 주소만 설정에 저장.
    // 옮겨 간 화면이 로그인 화면이면(광고센터 세션이 도중에 풀림) 로그인하고 그 주소로 다시 간다 — 로그인 화면을 '보고서 화면 아님' 으로 오해하지 않게
    const onLogin = async () => { const st = await tabState(tab.id); const p = await info(); return /\/user\/login|\/login/i.test(st.url || '') || !!(p?.hasLogin || p?.hasLoginChooser); };
    const goto = async (u) => {
      await chrome.tabs.update(tab.id, { url: u }); await sleep(Math.min(s.waitSeconds, 8) * 1000); await inject(tab.id);
      if (await onLogin()) { const r = await ensureLoggedIn(tab.id, u, s); steps.push(`로그인 화면이 떠서 로그인 ${r.ok ? '함' : `실패(${r.reason || ''})`}`); if (r.needed && !r.ok) throw new Error(r.reason); }
    };
    const isReportPage = async () => {
      const d = await chrome.tabs.sendMessage(tab.id, { type: 'buttonsDiag' }).catch(() => null); if (!d) return false;
      const b = d.buttons.join('|'); const st = await tabState(tab.id);
      const notDash = !/\/dashboard\//.test(st.url);
      return (notDash && /report|보고서/i.test(st.url) && /다운로드|생성|조회|키워드|요청/.test(b)) || /보고서 다운로드|보고서 생성|보고서 만들기|보고서 요청/.test(b);
    };
    const tried = [];
    let onReport = await isReportPage();
    if (!onReport && await onLogin()) { const r = await ensureLoggedIn(tab.id, url, s); steps.push(`로그인 화면이라 로그인 ${r.ok ? '함' : '실패'}`); if (r.needed && !r.ok) throw new Error(r.reason); onReport = await isReportPage(); }
    if (!onReport && s.adsReportUrl && s.adsReportUrl !== s.adsUrl) {
      tried.push('설정 주소'); await goto(s.adsReportUrl); onReport = await isReportPage();
      // 로그인 화면 등으로 잠깐 못 연 것일 수 있으니, 정말 다른 화면이 열렸을 때만 지운다
      if (!onReport && !(await onLogin())) { await chrome.storage.sync.set({ adsReportUrl: '' }); steps.push('설정의 보고서 주소가 보고서 화면이 아니라 지움'); await goto(url); }
    }
    // 쿠팡 광고보고서 화면의 알려진 주소부터 (설정이 지워졌어도 바로 찾게)
    if (!onReport) { const known = new URL(url).origin + '/marketing-reporting/billboard/reports/pa'; tried.push(known); await goto(known); onReport = await isReportPage(); if (onReport) steps.push('알려진 보고서 주소 = 보고서 화면'); }
    if (!onReport) {
      const l = await chrome.tabs.sendMessage(tab.id, { type: 'findLink', texts: ['광고보고서', '광고 보고서', '보고서 다운로드', '보고서', '리포트'] }).catch(() => ({ ok: false }));
      if (l?.ok && l.href !== url) { tried.push(l.href); await goto(l.href); onReport = await isReportPage(); steps.push(`메뉴 링크 ${l.href.slice(0, 70)} ${onReport ? '= 보고서 화면' : '(보고서 화면 아님)'}`); }
      else steps.push('보고서 메뉴 링크 없음');
    }
    if (!onReport) {
      // 메뉴가 자바스크립트 버튼이면: 상위 메뉴에 마우스를 올려 연 뒤 '광고보고서' 를 실제 클릭 방식으로
      for (const parent of ['광고 관리', '보고서', '광고보고서']) { await chrome.tabs.sendMessage(tab.id, { type: 'hoverText', texts: [parent] }).catch(() => null); await sleep(700); }
      const c = await click(tab.id, ['광고보고서', '광고 보고서', '보고서 다운로드', '보고서']);
      await sleep(5000); await inject(tab.id);
      const st = await tabState(tab.id); onReport = await isReportPage();
      steps.push(`메뉴 클릭 ${c.ok ? `(${c.text})` : '실패'} → ${st.url.slice(0, 70)} ${onReport ? '= 보고서 화면' : '(아님)'}`);
      if (!onReport && st.url !== url) await goto(url);
    }
    if (!onReport) {
      // 광고센터 스크립트 파일에서 'report' 가 들어간 화면 경로를 찾아 본다
      const origin = new URL(url).origin;
      const found = new Set();
      try {
        const { urls = [] } = await chrome.tabs.sendMessage(tab.id, { type: 'scriptUrls' }).catch(() => ({ urls: [] }));
        for (const su of urls.slice(0, 12)) {
          try { const txt = await (await fetch(su, { credentials: 'include' })).text(); for (const m of txt.matchAll(/["'`](\/marketing\/[A-Za-z0-9\-_/]*report[A-Za-z0-9\-_/]*)["'`]/gi)) found.add(m[1]); } catch { /* 무시 */ }
          if (found.size >= 8) break;
        }
      } catch { /* 무시 */ }
      steps.push(`스크립트에서 찾은 경로 ${found.size}개${found.size ? ': ' + [...found].slice(0, 6).join(', ') : ''}`);
      for (const path of [...found].slice(0, 8)) { tried.push(path); await goto(origin + path); if (await isReportPage()) { onReport = true; steps.push(`경로 ${path} = 보고서 화면`); break; } }
    }
    if (!onReport) {
      const origin = new URL(url).origin;
      for (const path of ['/marketing/report', '/marketing/reports', '/marketing/report/campaign', '/marketing/report/download', '/marketing/dashboard/report', '/report', '/reports']) {
        tried.push(path); await goto(origin + path); if (await isReportPage()) { onReport = true; steps.push(`후보 주소 ${path} = 보고서 화면`); break; }
      }
    }
    if (onReport) { const st = await tabState(tab.id); if (st.url && st.url !== s.adsReportUrl) await chrome.storage.sync.set({ adsReportUrl: st.url }); }
    else { const d = await chrome.tabs.sendMessage(tab.id, { type: 'buttonsDiag' }).catch(() => null); throw new Error(`광고 보고서 화면을 찾지 못했습니다 (${steps.join(' → ')}; 시도: ${tried.join(', ')}). 화면의 보고서 관련 링크: ${(d?.links || []).join(' ; ') || '없음'} · 버튼: ${(d?.buttons || []).join(' | ').slice(0, 400)}`); }
    // 쿠팡 광고보고서 화면(marketing-reporting/billboard/reports/pa): 위에서 조건을 정해 '보고서 만들기' → 아래 '요청한 보고서' 목록에 생김 → 줄의 '다운로드'(blob)
    await installHook(tab.id);
    expectUntil = Date.now() + 240000; expectDate = target; lastHookedUrl = null;
    const fromC = from.replace(/-/g, ''), toC = to.replace(/-/g, '');
    // 목록 줄 찾기: 줄에 적힌 날짜들이 정확히 from·to 이고(생성 시각은 제외) '키워드/일별' 글자가 있는 줄
    const rowTexts = []; const onlyDates = from === to ? [from] : [from, to];
    expectDate = to;
    const excludeRows = [];   // 받아 봤더니 데이터가 0줄이던 옛 보고서 줄(만든 시각이 달라 글자가 다름) — 새로 만든 줄을 찾을 때 건너뛴다
    const rowFor = async () => chrome.tabs.sendMessage(tab.id, { type: 'findRowByText', texts: rowTexts, mustHave: ['키워드', 'keyword', '일별', 'daily'], onlyDates, excludeRows }).catch(() => ({ ok: false }));
    const tryDownloadRow = async (label) => {
      const waiting = waitForReport(60000);
      const c = await chrome.tabs.sendMessage(tab.id, { type: 'clickInRow', texts: rowTexts, button: ['다운로드'], onlyDates, excludeRows }).catch(() => ({ ok: false }));
      steps.push(`${label}: 어제 날짜 줄의 다운로드 ${c?.ok ? `누름(${(c.rowText || '').slice(0, 40)})` : '못 찾음'}`);
      if (!c?.ok) { settle(null); return null; }
      const r = await waiting;
      if (r?.ok && r.empty) { if (c.rowFull) excludeRows.push(c.rowFull); steps.push(`${label}는 데이터 0줄(빈 보고서)`); }
      return r;
    };
    let res = null;
    // 2) 이미 만들어진 어제 보고서가 목록에 있으면 바로 받는다. 받았는데 0줄이면(집계 전에 만든 것) 새로 만든다
    let row = await rowFor();
    for (let i = 0; row?.ok && i < 4; i++) {   // 목록의 같은 기간 줄이 여럿(집계 전에 만든 빈 것들)이면 차례로 받아 보고, 데이터가 있는 것을 만나면 멈춘다
      res = await tryDownloadRow(i ? `기존 보고서 ${i + 1}` : '기존 보고서');
      if (!res?.ok || !res.empty) break;
      row = await rowFor();
    }
    // 3) 없으면 만든다: 기간 설정 → 시작일·종료일 = 어제 → 일별 → 키워드 포함 체크 → 보고서 만들기 → 목록 새로 고침하며 기다림
    const emptyOld = !!(res?.ok && res.empty);
    if (!res?.ok || emptyOld) {
      const c1 = await click(tab.id, ['기간 설정', '직접 설정', '기간설정']); steps.push(`기간 설정 ${c1.ok ? '누름' : '못 찾음'}`); await sleep(800);
      const f = await chrome.tabs.sendMessage(tab.id, { type: 'fillDates', labels: ['시작일', '종료일'], value: target, values: [from, to] }).catch(() => ({ ok: false }));
      steps.push(`날짜 입력 ${f?.ok ? `됨(${(f.values || [f.how]).join(' ~ ')})` : '못 함'}`); await sleep(800);
      const c2 = await click(tab.id, ['일별'], { exactOnly: true }); steps.push(`일별 ${c2.ok ? '누름' : '못 찾음'}`); await sleep(500);
      const lv = await chrome.tabs.sendMessage(tab.id, { type: 'clickRadio', values: ['keyword'], texts: ['캠페인 > 광고그룹 > 상품 > 키워드', '키워드'] }).catch(() => ({ ok: false }));
      steps.push(`단위=키워드 ${lv?.ok ? lv.how : '못 찾음'}`); await sleep(500);
      const ck = await chrome.tabs.sendMessage(tab.id, { type: 'setCheckbox', texts: ['클릭이 발생한 키워드만 보고서에 포함', '키워드만 보고서에 포함'], checked: true }).catch(() => ({ ok: false }));
      steps.push(`키워드 포함 ${ck?.ok ? (ck.changed ? '체크함' : '이미 체크') : '못 찾음'}`); await sleep(500);
      // 캠페인 전체 선택: 기간을 바꾼 직후엔 목록이 비어 있을 수 있어 체크된 게 없으면 잠시 뒤 다시 (최대 3번)
      let cs = null;
      for (let i = 0; i < 3; i++) { cs = await chrome.tabs.sendMessage(tab.id, { type: 'selectAllCampaigns' }).catch(() => ({ ok: false })); if (cs?.ok) break; await sleep(2500); await inject(tab.id); }
      steps.push(`캠페인 ${cs?.ok ? cs.how : `선택 못 함(${cs?.how || '응답 없음'})`}`); await sleep(800);
      const hadReserve = (await chrome.tabs.sendMessage(tab.id, { type: 'hasClickable', texts: ['보고서 예약'] }).catch(() => ({ ok: false }))).ok;
      const linesOf = async () => (await chrome.tabs.sendMessage(tab.id, { type: 'textLines' }).catch(() => null))?.lines || [];
      const before = await linesOf();
      const newSince = async (base) => { const now = await linesOf(); const b = new Set(base); return now.filter((x) => !b.has(x)).slice(0, 15); };
      const mk = await click(tab.id, ['보고서 만들기', '보고서 생성', '만들기']); steps.push(`보고서 만들기 ${mk.ok ? '누름' : (mk.disabled ? '버튼이 비활성(캠페인이 선택되지 않은 듯)' : '못 찾음')}`);
      if (mk.ok) {
        await sleep(1200); await inject(tab.id);
        const al = await chrome.tabs.sendMessage(tab.id, { type: 'pageAlerts' }).catch(() => null); if (al?.alerts?.length) steps.push(`화면 안내: ${al.alerts.join(' | ')}`);
        // 기간이 길면 바로 만들지 않고 '보고서 예약' 확인 창이 뜬다 → 예약 버튼(정확히 그 글자)을 누른다
        const appeared = await newSince(before); if (appeared.length) steps.push(`만들기 뒤 새로 뜬 글자: ${appeared.map((x) => `「${x}」`).join(' ')}`);
        let rv = await click(tab.id, ['보고서 예약', '예약하기', '예약', '확인'], { exactOnly: true, inDialog: true });
        if (!rv.ok && !hadReserve) rv = await click(tab.id, ['보고서 예약'], { exactOnly: true });   // 창 모양을 못 알아봐도, 만들기 뒤에 새로 생긴 '보고서 예약' 버튼이면 누른다
        if (rv.ok) {
          steps.push(`'${rv.text}' 누름${hadReserve ? '(원래 있던 버튼)' : '(만들기 뒤 생긴 버튼)'}`); await sleep(1500); await inject(tab.id);
          const ap2 = await newSince(before); if (ap2.length) steps.push(`그 뒤 화면: ${ap2.map((x) => `「${x}」`).join(' ')}`);
          const c3 = await click(tab.id, ['예약하기', '예약 등록', '등록', '저장', '확인', '보고서 예약'], { exactOnly: true, inDialog: true });
          steps.push(c3.ok ? `창 안 '${c3.text}' 누름` : '창 안 확인 버튼 못 찾음');
        } else steps.push(`확인 창 못 찾음${hadReserve ? " ('보고서 예약' 버튼은 원래부터 있음)" : ''}`);
        const t0 = Date.now(); let found = false; const limit = from === to ? 300000 : 600000;   // 하루치도 지난 날은 몇 분 걸릴 때가 있어 5분, 기간 보고서는 10분
        while (Date.now() - t0 < limit) {
          await sleep(6000); await inject(tab.id);
          await click(tab.id, ['목록 새로 고침', '새로 고침', '새로고침']);
          await sleep(2500); await inject(tab.id);
          row = await rowFor(); if (row?.ok && /다운로드/.test(row.rowText || '')) { found = true; break; }
        }
        steps.push(found ? `목록에 생김 (${Math.round((Date.now() - t0) / 1000)}초)` : `${Math.round(limit / 60000)}분 안에 목록에 안 생김`);
        if (!found) { const lr = await chrome.tabs.sendMessage(tab.id, { type: 'listRows', words: ['다운로드', '키워드', 'keyword'], n: 5 }).catch(() => null); if (lr?.rows?.length) steps.push(`목록 위쪽 줄: ${lr.rows.map((r) => `「${r}」`).join(' ')}`); }
        if (found) res = await tryDownloadRow('새 보고서');
      }
    }
    if (!res?.ok) throw new Error(`광고 보고서를 받지 못했습니다 (${steps.join(' → ')}). 보고서 화면: ${await diag(tab.id)}`);
    if (res.empty) { await log(`[자동] 광고 보고서 ${from === to ? from : `${from}~${to}`}: 데이터가 0줄입니다 — 쿠팡이 아직 집계하기 전이면 잠시 뒤 다시 받습니다 (${steps.join(' → ')})`); return { ok: true, empty: true, saved: 0, date: res.date || to, from, to }; }
    if (res.kind && res.kind !== 'adreport') await log(`[보고서] 받은 파일이 광고 보고서가 아니라 ${res.kind} 로 저장됐습니다`);
    await log(`[자동] 광고 보고서 ${from === to ? res.date : `${from}~${to}`} ${res.saved}행 저장 (${steps.join(' → ')})`);
    return { ok: true, saved: res.saved, date: res.date, from, to };
  } finally { await close(); }
}

// ---- 광고센터에서 캠페인의 광고 옵션(상품명·옵션ID) 읽어 오기: 캠페인 목록 → 캠페인 이름 클릭 → 상품 표 ----
async function fetchCampaignOptions(campaigns) {
  const s = await getSettings();
  const url = s.adsUrl.replace(/\{date\}/g, yesterdayIso());
  const { tab, close } = await openWorkTab(url, s);
  const results = {};
  try {
    await sleep(Math.min(s.waitSeconds, 8) * 1000);
    const bad = await ensureInjectable(tab.id, s); if (bad) throw new Error(`광고센터를 열지 못했습니다: ${bad}`);
    const li = await ensureLoggedIn(tab.id, url, s); if (li.needed && !li.ok) throw new Error(li.reason);
    const acc = await ensureAccount(tab.id, 'ads', s); if (!acc.ok) throw new Error(acc.reason);
    await readWithRetry(tab.id, 'ads', Date.now() + 30000);   // 목록이 뜰 때까지
    for (const camp of campaigns) {
      try {
        const st0 = await tabState(tab.id);
        if (st0.url !== url) { await chrome.tabs.update(tab.id, { url }); await sleep(Math.min(s.waitSeconds, 8) * 1000); await inject(tab.id); await readWithRetry(tab.id, 'ads', Date.now() + 30000); }
        // 목록에서 이름이 든 줄의 링크 주소로 이동. 링크가 없으면 이름을 눌러 본다
        let rl = await chrome.tabs.sendMessage(tab.id, { type: 'findRowLink', text: camp }).catch(() => ({ ok: false, reason: '스크립트 없음' }));
        // 캠페인 목록이 여러 쪽이면 다음 쪽들에서도 찾는다 (최대 10쪽)
        let listPages = 1;
        for (let n = 2; rl?.reason === '이름 없음' && n <= 10; n++) {
          const pg = await chrome.tabs.sendMessage(tab.id, { type: 'listPage', n }).catch(() => null); if (!pg?.ok) break;
          listPages = n; await sleep(1500); await inject(tab.id);
          rl = await chrome.tabs.sendMessage(tab.id, { type: 'findRowLink', text: camp }).catch(() => ({ ok: false, reason: '스크립트 없음' }));
        }
        if (rl?.reason === '이름 없음') { results[camp] = { ok: false, error: `광고센터 목록(${listPages}쪽까지 봄)에 이 이름의 캠페인이 없습니다. 끝났거나 지운 캠페인이면 정상이고, 광고센터에서 이름을 바꿨다면(목표효율 숫자 등) 장부의 이름과 달라서입니다` }; continue; }
        if (rl?.fuzzy) await log(`[옵션] ${camp}: 광고센터 목록에서 같은 이름이 없어 ${rl.fuzzy}로 '${rl.matched}' 을(를) 찾았습니다`);
        let how = '';
        if (rl?.ok && rl.href && rl.href !== url) { await chrome.tabs.update(tab.id, { url: rl.href }); how = `줄 링크 ${rl.href.slice(0, 70)}`; }
        else { const c = await chrome.tabs.sendMessage(tab.id, { type: 'clickRowName', text: camp }).catch(() => ({ ok: false })); how = `이름 클릭(${c?.ok ? '됨' : '실패'})`; }
        // 상품 목록이 뜰 때까지 (ID: 숫자 가 보이면)
        let opts = []; const t0 = Date.now();
        let lastR = null, via = '';
        const readOnce = async () => { await inject(tab.id); const r = await chrome.tabs.sendMessage(tab.id, { type: 'readCampaignOptions' }).catch(() => null); lastR = r || lastR; return r; };
        while (Date.now() - t0 < 30000) { await sleep(2500); const r = await readOnce(); if (r?.ok && r.options.length) { opts = r.options; via = r.via || ''; break; } }
        // 처음 읽은 뒤에도 줄이 더 그려질 수 있어, 개수가 두 번 연속 같을 때까지 더 읽는다 (최대 15초)
        const merge = (list) => { let added = 0; for (const o of list || []) if (!opts.some((x) => String(x.option_id) === String(o.option_id))) { opts.push(o); added++; } return added; };
        if (opts.length) { const t1 = Date.now(); let same = 0; while (same < 2 && Date.now() - t1 < 15000) { await sleep(2000); const r = await readOnce(); same = r?.ok && merge(r.options) === 0 ? same + 1 : 0; } }
        // 상품 표가 여러 쪽이면(한 쪽에 10개 등) 다음 쪽을 눌러 가며 모은다 (최대 10쪽)
        let pages = 1, pagerNote = '';
        for (let i = 0; opts.length && i < 9; i++) {
          const pg = await chrome.tabs.sendMessage(tab.id, { type: 'optionsPager', click: true }).catch(() => null);
          if (!pg?.ok) { pagerNote = pg?.total ? `화면의 총 개수 ${pg.total}개` : ''; break; }
          await sleep(3000); const r = await readOnce(); pages++; if (!merge(r?.options)) { await sleep(2500); const r2 = await readOnce(); if (!merge(r2?.options)) break; }
        }
        if (pages > 1) via = `${via || 'screen'}, ${pages}쪽`;
        if (pagerNote) via = `${via || 'screen'}, ${pagerNote}`;
        if (!opts.length && lastR?.diag) { const g = lastR.diag; await log(`[옵션] ${camp} 상품 목록을 못 읽음 — 주소 ${g.url} · 제목 ${g.title} · 'ID' 글자: ${(g.bits || []).join(' / ').slice(0, 300)} · 표 제목: ${(g.heads || []).join(' ; ').slice(0, 200)} · 받은 데이터 ${g.responses}건, 옵션 ${g.sniffed}개 · 데이터 키: ${(g.keys || '').slice(0, 300)}`); }
        if (!opts.length) { const st = await tabState(tab.id); results[camp] = { ok: false, diag: lastR?.diag || null, error: `상품 목록(옵션ID)을 찾지 못했습니다 — ${how}, 지금 주소 ${st.url.slice(0, 80)}, 줄 구조 ${rl?.rowTag || '?'} 링크 ${(rl?.anchors || []).join(', ').slice(0, 120) || '없음'}, 이름 요소 ${rl?.html || ''}` }; continue; }
        // 바로 반영하지 않고 '확인 대기'로 둔다 → 앱에서 목록을 보여 주고 사용자가 '이대로 맞추기' 를 누르면 반영
        const d = await S.load(); d.pendingCampaignOptions = { ...(d.pendingCampaignOptions || {}), [camp]: { at: new Date().toISOString().slice(0, 10), via, options: opts.map((o) => ({ option_id: String(o.option_id), name: String(o.name || '') })) } };
        // 추가만 하는 경우(새 캠페인 등, 빠지는 옵션 없음)는 바로 반영. 빠지거나 다른 캠페인에서 옮겨 오는 옵션이 있으면 앱에서 확인 후 반영
        const imp = S.pendingImpact(d, camp); let applied = null;
        if (imp?.safe) { const r = S.applyPendingCampaignOptions(d, camp); applied = { added: r.added.length, moved: r.moved.length }; await log(`[옵션] ${camp}: 광고센터 목록대로 바로 반영 (추가 ${r.added.length}, 옮김 ${r.moved.length})`); }
        await S.save(d);
        results[camp] = { ok: true, options: opts, via, applied };
        await log(`[옵션] ${camp}: 광고센터에서 옵션 ${opts.length}개 읽음 (${String(via).startsWith('data') ? '화면 데이터' : '화면 글자'}에서${String(via).includes(',') ? ` · ${String(via).split(', ').slice(1).join(', ')}` : ''}, 확인 대기) ${opts.map((o) => o.option_id).join(', ').slice(0, 120)}`);
      } catch (e) { results[camp] = { ok: false, error: e.message }; }
    }
    return { ok: true, results };
  } finally { await close(); }
}
// 매일: 운영 중인 전용 캠페인 중 광고센터 상품 목록을 아직 안 읽었거나 7일이 지난 것을 읽어 온다 (하루 최대 8개)
async function refreshCampaignOptions() {
  try {
    if (apiOnlyOn(await getSettings())) return;
    const d = await S.load(); const st = S.campaignStatus(d); const ca = S.catchAllCampaigns(d);
    const old = new Date(); old.setDate(old.getDate() - 7); const oldIso = `${old.getFullYear()}-${String(old.getMonth() + 1).padStart(2, '0')}-${String(old.getDate()).padStart(2, '0')}`;
    // 연결된 옵션이 하나도 없는 캠페인을 먼저 (장부에 판매가 0으로 보이는 캠페인)
    const linked = new Set(d.options.map((o) => o.campaign));
    const want = Object.keys(st).filter((c) => st[c] === 'running' && !ca.has(c) && (!linked.has(c) || !d.campaignOptions?.[c] || (d.campaignOptions[c].at || '') < oldIso))
      .sort((a, b) => linked.has(a) - linked.has(b)).slice(0, 8);
    if (!want.length) return;
    await log(`[옵션] 광고센터에서 캠페인 옵션 목록 읽기: ${want.join(', ')}`);
    await fetchCampaignOptions(want);
  } catch (e) { await log(`[옵션] 캠페인 옵션 목록 읽기 실패: ${e.message}`); }
}

// ---- 제외 키워드를 광고센터 캠페인에 등록 ----
// 캠페인 화면 → '키워드' 탭 → '제외 키워드 (추가)' → 글 상자에 한 줄에 하나씩 → 창 안의 추가/등록/확인 → 화면에 키워드가 보이는지 확인.
// 화면 구조를 모르는 채로 짠 부분이라 단계마다 기록을 남기고, dryRun 이면 글 상자를 채우기 직전까지만 해 보고 무엇이 보였는지 돌려준다.
async function registerExcludes(campaign, keywords, dryRun = false) {
  const s = await getSettings();
  const url = s.adsUrl.replace(/\{date\}/g, yesterdayIso());
  const { tab, close } = await openWorkTab(url, s);
  const steps = [];
  const m = (o) => chrome.tabs.sendMessage(tab.id, o).catch(() => null);
  try {
    await sleep(Math.min(s.waitSeconds, 8) * 1000);
    const bad = await ensureInjectable(tab.id, s); if (bad) throw new Error(`광고센터를 열지 못했습니다: ${bad}`);
    const li = await ensureLoggedIn(tab.id, url, s); if (li.needed && !li.ok) throw new Error(li.reason);
    const acc = await ensureAccount(tab.id, 'ads', s); if (!acc.ok) throw new Error(acc.reason);
    await readWithRetry(tab.id, 'ads', Date.now() + 30000);
    const rl = await m({ type: 'findRowLink', text: campaign });
    if (rl?.reason === '이름 없음') throw new Error('광고센터 목록에 이 캠페인이 없습니다 (끝났거나 지운 캠페인이면 정상)');
    if (rl?.ok && rl.href && rl.href !== url) { await chrome.tabs.update(tab.id, { url: rl.href }); steps.push('캠페인 화면으로 이동'); }
    else { const c = await m({ type: 'clickRowName', text: campaign }); steps.push(`캠페인 이름 클릭(${c?.ok ? '됨' : '실패'})`); }
    await sleep(Math.min(s.waitSeconds, 8) * 1000); await inject(tab.id);
    const linesOf = async () => (await m({ type: 'textLines' }))?.lines || [];
    const newSince = async (base) => { const now = await linesOf(); const b = new Set(base); return now.filter((x) => !b.has(x)).slice(0, 15); };
    // 1) 키워드 탭
    const before1 = await linesOf();
    const t1 = await click(tab.id, ['키워드 관리', '키워드', '검색어', '제외 키워드'], { exactOnly: true }); steps.push(`키워드 탭 ${t1?.ok ? `'${t1.text}' 누름` : '못 찾음'}`); await sleep(2500); await inject(tab.id);
    // 2) 제외 키워드 추가
    const knownTa = (await m({ type: 'textareaKeys' }))?.keys || [];
    const t2 = await click(tab.id, ['제외 키워드 추가', '제외키워드 추가', '제외 키워드 등록', '제외 키워드', '제외키워드', '네거티브 키워드']); steps.push(`제외 키워드 ${t2?.ok ? `'${t2.text}' 누름` : '못 찾음'}`); await sleep(2000); await inject(tab.id);
    const t2b = await click(tab.id, ['추가', '키워드 추가', '등록', '+ 추가'], { exactOnly: true, inDialog: false }); if (t2b?.ok && !(await m({ type: 'textareaKeys' }))?.keys?.length) { steps.push(`'${t2b.text}' 누름`); await sleep(1500); await inject(tab.id); }
    const appeared = await newSince(before1); if (appeared.length) steps.push(`새로 뜬 글자: ${appeared.map((x) => `「${x}」`).join(' ')}`);
    if (dryRun) { const diagTxt = await diag(tab.id); return { ok: true, dryRun: true, steps, diag: diagTxt }; }
    // 3) 글 상자에 키워드 (한 줄에 하나)
    const f = await m({ type: 'fillTextarea', text: keywords.join('\n'), known: knownTa });
    if (!f?.ok) throw new Error(`키워드를 넣을 글 상자를 찾지 못했습니다 (${steps.join(' → ')}). 입력칸: ${(f?.inputs || []).join(', ')}. 화면: ${await diag(tab.id)}`);
    steps.push(`글 상자에 ${keywords.length}개 입력 (${f.inDialog ? '창 안' : '화면'}, ${f.placeholder || f.tag})`); await sleep(800);
    // 4) 창 안의 추가/등록/저장/확인
    const before2 = await linesOf();
    let c3 = await click(tab.id, ['추가', '등록', '저장', '확인', '적용', '추가하기', '등록하기'], { exactOnly: true, inDialog: true });
    if (!c3?.ok) c3 = await click(tab.id, ['키워드 추가', '제외 키워드 추가', '추가', '등록', '저장'], { exactOnly: true });
    steps.push(c3?.ok ? `'${c3.text}' 누름` : '추가/등록 버튼 못 찾음'); await sleep(3000); await inject(tab.id);
    const after = await newSince(before2); if (after.length) steps.push(`그 뒤 화면: ${after.map((x) => `「${x}」`).join(' ')}`);
    // 5) 확인 창이 더 뜨면 (예: '제외 키워드를 추가할까요?') 확인
    const c4 = await click(tab.id, ['확인', '예', '등록'], { exactOnly: true, inDialog: true }); if (c4?.ok) { steps.push(`확인 창 '${c4.text}' 누름`); await sleep(2500); await inject(tab.id); }
    // 6) 화면에 보이는 키워드 = 등록된 것으로
    const lines = (await linesOf()).map((x) => x.toLowerCase());
    const found = keywords.filter((k) => lines.some((l) => l.includes(k.toLowerCase())));
    if (found.length) { const d = await S.load(); S.markExcludesSynced(d, campaign, found); await S.save(d); }
    await log(`[제외 키워드] ${campaign}: ${keywords.length}개 중 ${found.length}개 화면에서 확인 (${steps.join(' → ')})`);
    return { ok: found.length > 0, steps, found, missing: keywords.filter((k) => !found.includes(k)), error: found.length ? null : `등록됐는지 화면에서 확인되지 않았습니다 (${steps.join(' → ')}). 화면: ${await diag(tab.id)}` };
  } catch (e) { return { ok: false, steps, error: e.message }; }
  finally { await close(); }
}

// 지난 기간 광고 보고서: 31일씩 나눠 차례로 받는다 (예전 1달치 등)
const job = { running: false, total: 0, done: 0, log: [], cancel: false };
async function collectReportRange(from, to) {
  // 최근 구간부터 거꾸로 31일씩. 쿠팡이 더 이상 주지 않는 옛날 구간(빈 보고서·실패)이 2번 이어지면 멈춘다.
  if (job.running) return { ok: false, error: '이미 수집 중입니다' };
  const add = (iso, n) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const safe = await S.safeEndIso(); const capped = to > safe;
  if (capped) { to = safe; if (from > to) return { ok: false, error: `예약 시각 전이라 어제 데이터는 아직 받지 않습니다 (${safe} 까지만). 예약 시각 이후에 다시 누르세요` }; }
  const spans = []; for (let cur = from; cur <= to; cur = add(cur, 31)) spans.push({ from: cur, to: add(cur, 30) < to ? add(cur, 30) : to });
  spans.reverse();
  Object.assign(job, { running: true, total: spans.length, done: 0, log: [], cancel: false });
  if (capped) job.log.push(`예약 시각 전이라 어제 데이터는 받지 않습니다 → ${to} 까지만 (어제 것은 예약 시각의 자동 수집에서)`);
  const out = []; let emptyRun = 0;
  for (const sp of spans) {
    if (job.cancel) { job.log.push('중단됨'); break; }
    try {
      const r = await collectReport(null, sp); out.push({ ...sp, ok: true, saved: r.saved });
      job.log.push(`${sp.from}~${sp.to} 광고 보고서: ${r.saved}행 저장`);
      emptyRun = r.saved ? 0 : emptyRun + 1;
    } catch (e) {
      out.push({ ...sp, ok: false, error: e.message }); job.log.push(`${sp.from}~${sp.to} 광고 보고서: 실패 — ${e.message}`); await log(`[보고서] ${sp.from}~${sp.to} 실패: ${e.message}`); emptyRun++;
    }
    job.done++;
    if (emptyRun >= 2 && job.done < job.total) { job.log.push(`${sp.from} 이전은 쿠팡 광고센터가 보고서를 주지 않는 것 같아 여기서 멈춥니다 (빈 보고서·실패가 2번 연속)`); break; }
  }
  job.running = false;
  const okN = out.filter((x) => x.ok && x.saved).length, failN = out.filter((x) => !x.ok).length;
  await log(`[보고서 기간] ${from}~${to}: ${okN}구간 저장${failN ? `, ${failN}구간 실패` : ''}`);
  return { ok: out.every((x) => x.ok), parts: out };
}

// ---- 특정 날짜/기간 수집 (앱 페이지의 '지난 날짜 채우기', 자동 수집의 빠진 날 보충) ----
function isoRange(start, end) { const out = []; const d = new Date(start + 'T00:00:00'); const e = new Date(end + 'T00:00:00'); for (; d <= e; d.setDate(d.getDate() + 1)) out.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`); return out; }
// 광고비가 있는데 광고 보고서(캠페인 분석·장부 옵션별 값의 바탕)가 없는 날 — 판매·광고 값만 있고 보고서만 빠진 날도 채우려고
const spentNoReport = (d, x) => Object.values(d.ads[x] || {}).some((a) => (a.spend || 0) > 0) && !((d.adrows || {})[x] || []).length;
async function missingDates(dates, kinds) {
  const d = await S.load();
  const has = (o) => !!Object.keys(o || {}).length;   // 빈 날({})은 없는 것으로
  return dates.filter((date) => (kinds.includes('sales') && !has(d.sales[date])) || (kinds.includes('ads') && !has(d.ads[date])));
}
async function collectRange(start, end, kinds, onlyMissing) {
  if (job.running) return { ok: false, error: '이미 수집 중입니다' };
  for (let i = 0; rtRunning && i < 60; i++) await sleep(5000);
  const safe = await S.safeEndIso();
  let dates = isoRange(start, end).filter((x) => x <= safe);
  const cut = isoRange(start, end).filter((x) => x > safe && x <= yesterdayIso());
  if (onlyMissing) dates = await missingDates(dates, kinds);
  Object.assign(job, { running: true, total: dates.length * kinds.length, done: 0, log: [], cancel: false });
  if (cut.length) job.log.push(`예약 시각 전이라 ${cut.join(', ')} 는 아직 받지 않습니다 (예약 시각 이후 자동 수집)`);
  const s = await getSettings();
  const d00 = await S.load(); const reportOnly = kinds.includes('ads') && !s.adsUrl.includes('{date}') && isoRange(start, end).some((x) => x <= safe && x !== yesterdayIso() && spentNoReport(d00, x));
  if (!dates.length && !reportOnly) { job.log.push('가져올 날짜가 없습니다 (이미 모두 저장됨)'); job.running = false; return { ok: true }; }
  // 광고 관리 화면은 어제만 열 수 있다 → 지난 날 중 광고 값도 광고 보고서도 없는 날은 그 구간의 키워드 보고서를 먼저 받아 둔다 (아래에서 보고서 합으로 채움)
  if (kinds.includes('ads') && !s.adsUrl.includes('{date}')) {
    try {
      const d0 = await S.load();
      const all = isoRange(start, end).filter((x) => x <= safe && x !== yesterdayIso());
      const need = all.filter((x) => (dates.includes(x) && !Object.keys(d0.ads[x] || {}).length && !(d0.adrows || {})[x]) || spentNoReport(d0, x));
      if (need.length) {
        job.log.push(`${need.map((x) => x.slice(5)).join(', ')} 광고 보고서를 받습니다 (지난 날 광고 값과 캠페인 분석은 보고서로 채워서)…`);
        const add = (iso, n) => { const dd = new Date(iso + 'T00:00:00'); dd.setDate(dd.getDate() + n); return `${dd.getFullYear()}-${String(dd.getMonth() + 1).padStart(2, '0')}-${String(dd.getDate()).padStart(2, '0')}`; };
        // 필요한 날만 덮는 구간(최대 31일)으로 나눈다 — 멀리 떨어진 두 날 사이를 통째로 받지 않게
        const spans = []; for (const x of need) { const last = spans[spans.length - 1]; if (last && x <= add(last.from, 30)) last.to = x; else spans.push({ from: x, to: x }); }
        job.total += spans.length;
        for (const { from: cur, to } of spans) {
          try { const r = await collectReport(null, { from: cur, to }); job.log.push(`${cur}${to !== cur ? `~${to}` : ''} 광고 보고서: ${r.empty ? '데이터 0줄 (쿠팡이 아직 집계 전)' : `${r.saved}행 저장`}`); }
          catch (e) { job.log.push(`${cur}${to !== cur ? `~${to}` : ''} 광고 보고서: 실패 — ${e.message}`); await log(`[기간 수집] ${cur}${to !== cur ? `~${to}` : ''} 광고 보고서 실패: ${String(e.message).slice(0, 400)}`); }
          job.done++; if (job.cancel) break;
        }
      }
    } catch (e) { job.log.push(`광고 보고서 받기 실패 — ${e.message}`); }
  }
  for (const date of dates) {
    for (const kind of kinds) {
      if (job.cancel) break;
      const d = await S.load();
      if (onlyMissing && ((kind === 'sales' && Object.keys(d.sales[date] || {}).length) || (kind === 'ads' && Object.keys(d.ads[date] || {}).length))) { job.done++; continue; }
      if (kind === 'ads' && !s.adsUrl.includes('{date}') && date !== yesterdayIso()) {
        // 광고 관리 화면은 어제만 열 수 있다 → 지난 날은 광고 보고서(키워드별 일별) 합으로 채운다
        const dd = await S.load();
        // '이미 있는 날은 건너뛰기' 를 끄고 받으면, 그 날 저장돼 있던 광고 값도 보고서 합으로 다시 채운다 (목표효율·예산·메모는 남김) — 잘못 저장된 날 바로잡기
        if (!onlyMissing && (dd.adrows || {})[date]?.length && dd.ads[date]) {
          const inReport = new Set(dd.adrows[date].map((r) => r.campaign));
          for (const [c, a] of Object.entries(dd.ads[date])) { if (inReport.has(c)) a.source = 'report'; else if (!a.source || a.source !== 'report') { a.spend = 0; a.ad_revenue = 0; a.impressions = 0; a.clicks = 0; a.ad_orders = 0; a.ctr = 0; a.conversion = 0; a.source = 'report'; } }   // 보고서에 없는 캠페인 = 그 날 광고비 없음
        }
        const k = S.fillAdsFromReport(dd, [date]);
        if (k) { await S.save(dd); job.log.push(`${date} 광고: 광고 보고서 합으로 ${k}개 캠페인 채움 (광고 관리 화면은 어제만 열 수 있어서)`); }
        else job.log.push(`${date} 광고: 광고 관리 화면은 어제만 열 수 있고, 이 날 광고 보고서도 없습니다 → 위의 '이 기간 광고 보고서 받기'로 먼저 받으면 채워집니다`);
        job.done++; continue;
      }
      try { const r = await collectKind(kind, date); job.log.push(`${date} ${kind === 'sales' ? '판매' : '광고'}: ${r.saved}건 저장`); }
      catch (e) { job.log.push(`${date} ${kind === 'sales' ? '판매' : '광고'}: 실패 — ${e.message}`); await log(`[기간 수집] ${date} ${kind === 'sales' ? '판매' : '광고'} 실패: ${String(e.message).slice(0, 400)}`); }
      job.done++;
    }
    if (job.cancel) { job.log.push('중단됨'); break; }
  }
  job.running = false;
  const okN = job.log.filter((l) => l.includes('저장')).length, failN = job.log.filter((l) => l.includes('실패')).length;
  await log(`[기간 수집] ${start}~${end} ${job.total === 0 ? '빠진 날 없음' : `완료: ${okN}건 저장${failN ? `, ${failN}건 실패` : ''}`}`);
  return { ok: true };
}

// 쿠팡 화면은 가끔 덜 그려진 채 열린다 → 실패하면 창을 닫고 새로 열어 한 번 더 (총 2번)
async function collectWithRetry(kind, dateOverride, tries = 3) {
  let lastErr = null;
  for (let i = 1; i <= tries; i++) {
    try { return kind === 'report' ? await collectReport(dateOverride) : await collectKind(kind, dateOverride, { lastTry: i === tries }); }
    catch (e) { lastErr = e; if (i < tries) { await log(`[자동] ${KIND_NAME[kind]} ${i}번째 실패, 창을 새로 열어 다시 시도: ${e.message}`); await sleep(8000); } }
  }
  throw lastErr;
}
const RETRY_MAX = 3;
const KIND_NAME = { sales: '판매', ads: '광고', report: '광고 보고서' };
let autoRunning = false;
// ---- 로켓그로스 재고: 윙 재고 화면(설정의 주소)을 열어 표를 읽고 오늘 날짜 재고로 저장 → 품절이 가까운 옵션 알림 ----
// 화면에 옵션ID 가 없을 때 옵션명으로 찾기: 판매 기록의 옵션명(상품명, 옵션값)
function invNames(d) {   // 판매 기록의 옵션명이 '1개 블루'처럼 옵션값만이면 상품명을 앞에 붙인 이름도 함께
  const f = S.optionFacts(d);
  return Object.entries(f).map(([id, x]) => ({ option_id: id, name: [x.option_name, x.product && !String(x.option_name).startsWith(x.product) ? `${x.product} ${x.option_name}` : ''].filter(Boolean) })).filter((x) => x.name.length);
}
async function collectInventory() {
  const s = await getSettings(); if (!s.invUrl) throw new Error("재고 화면 주소가 비어 있습니다 (재고 화면 → '윙 재고 화면 주소' 에 넣기)");
  const { tab, close } = await openWorkTab(s.invUrl, s);
  try {
    await sleep(Math.min(s.waitSeconds, 8) * 1000);
    const bad = await ensureInjectable(tab.id, s); if (bad) throw new Error(`재고 화면을 열지 못했습니다: ${bad}`);
    const li = await ensureLoggedIn(tab.id, s.invUrl, s); if (li.needed && !li.ok) throw new Error(li.reason);
    await chrome.tabs.sendMessage(tab.id, { type: 'closePopups' }).catch(() => null);
    let r = await readWithRetry(tab.id, 'inventory', Date.now() + s.waitSeconds * 1000 + 30000);
    let rows = [];
    let full = null; if (r) { full = await readFromTab(tab.id, 'inventory', 'readAll'); if (full?.records?.length > r.records.length) r = full; rows = INV.normalizeInventory(r.records, { names: invNames(await S.load()) }); if (!rows.length && r.records.length) await log(`[재고] 표 ${r.records.length}줄을 읽었지만 옵션을 알아보지 못했습니다. 첫 줄: ${Object.entries(r.records[0]).map(([k, v]) => `${k}=${String(v).slice(0, 200)}`).join(' | ').slice(0, 1200)}`); }
    // 화면이 서버에서 받은 재고 데이터: 화면에 100줄씩만 보여도, 화면이 쓰는 요청을 쪽 번호만 바꿔 끝까지 다시 불러 전부 읽는다
    let apiInfo = null;
    try {
      const [x] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: async () => {
        if (!window.__ccInvReplay) return { none: true };
        let rep = null; try { rep = await window.__ccInvReplay(); } catch (e) { rep = { ok: false, reason: String(e && e.message || e) }; }
        return { rep, items: window.__ccInvItems(), calls: window.__ccInvCalls() };
      } });
      apiInfo = x?.result || null;
    } catch (e) { apiInfo = { error: e.message }; }
    if (apiInfo?.items?.length) {
      const m = INV.apiInventoryRows(apiInfo.items, rows);
      if (m?.rows?.length) {
        const unmatched = rows.unmatched; const by = Object.fromEntries(m.rows.map((x) => [x.option_id, x]));
        for (const x of rows) by[x.option_id] = { ...(by[x.option_id] || {}), ...x, product_id: x.product_id || by[x.option_id]?.product_id || '', product_name: x.product_name || by[x.option_id]?.product_name || '' };
        const before = rows.length; rows = Object.values(by); rows.unmatched = unmatched;
        await log(`[재고] 화면이 받은 재고 데이터로 ${m.rows.length}개 옵션 읽음 (재고 칸 '${m.stockKey}' — ${m.stockHow}${m.inboundKey ? `, 입고 칸 '${m.inboundKey}'` : ''}) → 화면 ${before}개와 합쳐 ${rows.length}개${apiInfo.rep?.ok ? ` · 다시 부르기 ${apiInfo.rep.requests}번(${apiInfo.rep.mode}, 한 번에 ${apiInfo.rep.per}개, ${apiInfo.rep.added}개 더, 멈춘 이유: ${apiInfo.rep.stopWhy || apiInfo.rep.error || '-'}${apiInfo.rep.apiTotal ? `, 서버 전체 ${apiInfo.rep.apiTotal}개` : ''})` : apiInfo.rep?.reason ? ` · 다시 부르기 안 됨: ${apiInfo.rep.reason}` : ''}${apiInfo.rep?.error ? ` (${apiInfo.rep.error})` : ''} · 요청 ${apiInfo.rep?.path || ''} 칸: ${(apiInfo.rep?.keys || []).join(',').slice(0, 200)} · 응답 칸: ${(apiInfo.rep?.topKeys || []).join(',')}`);
      } else await log(`[재고] 화면이 받은 데이터 ${apiInfo.items.length}줄에서 재고 칸을 못 정함 · 칸: ${Object.keys(apiInfo.items[0] || {}).slice(0, 30).join(', ').slice(0, 500)}`);
    } else await log(`[재고] 화면이 받은 재고 데이터 없음 (${apiInfo?.none ? '수집 스크립트 없음 — 재고 화면 주소가 /tenants/rfm… 이 아님?' : apiInfo?.error || `요청 ${apiInfo?.calls?.length ?? 0}개${apiInfo?.rep?.reason ? ', ' + apiInfo.rep.reason : ''}`})`);
    if (!rows.length) {
      // 화면 표로 못 읽으면: '엑셀 다운로드' 로 재고 파일을 받아 읽는다 (받은 파일은 재고 표로 알아보고 저장된다)
      const heads = await chrome.tabs.sendMessage(tab.id, { type: 'tableHeads' }).catch(() => null);
      const headTxt = (heads?.tables || []).map((t) => `[${t.kind} ${t.rows}줄] ${t.headers.join(' | ')}${t.first?.length ? ` / 첫 줄: ${t.first.join(' | ')}` : ''}`).join(' ;; ').slice(0, 1500);
      await log(`[재고] 화면 표로 못 읽어 엑셀 다운로드로 받아 봅니다. 화면의 표: ${headTxt || '없음'}`);
      await installHook(tab.id); expectUntil = Date.now() + 150000; expectDate = null; lastHookedUrl = null;
      const waiting = waitForReport(90000);
      const c = await chrome.tabs.sendMessage(tab.id, { type: 'clickAnyDownload', items: ['엑셀', 'Excel', 'xlsx', '전체', '다운로드'] }).catch(() => null);
      if (!c?.ok) { settle(null); throw new Error(`재고 표를 찾지 못했고 엑셀 다운로드 버튼도 누르지 못했습니다 — 화면의 표: ${headTxt || '없음'}`); }
      const res = await waiting;
      if (res?.ok && res.kind === 'inventory') { await log(`[재고] 엑셀로 로켓그로스 재고 ${res.saved}개 옵션 저장 (${c.clicked})`); return { ok: true, saved: res.saved }; }
      throw new Error(`재고 표를 찾지 못했고, 엑셀 다운로드(${c.clicked})로도 재고 파일을 받지 못했습니다 (${res?.kind ? `받은 파일 종류: ${res.kind}` : res?.error || '파일 없음'}) — 화면의 표: ${headTxt || '없음'}`);
    }
    if (rows.unmatched?.length) await log(`[재고] 화면 ${(r?.records || []).length}줄 중 ${rows.unmatched.length}줄은 옵션을 찾지 못해 뺐습니다 (화면에 옵션ID가 없고, 판매 기록의 옵션명과도 안 맞음). 예: ${rows.unmatched.slice(0, 6).join(' / ')}`);
    const d = await S.load(); const date = RT.todayIso(); S.setInventory(d, date, rows, { merge: true });
    d.inventoryMeta = { date, at: Date.now(), screenRows: (r?.records || []).length, saved: rows.length, pages: full?.pages || 1, notes: full?.notes || [],
      api: { items: apiInfo?.items?.length || 0, total: apiInfo?.rep?.apiTotal ?? null, requests: apiInfo?.rep?.requests ?? 0, added: apiInfo?.rep?.added ?? 0, mode: apiInfo?.rep?.mode || '', stop: apiInfo?.rep?.stopWhy || '', err: apiInfo?.rep?.error || '', reason: apiInfo?.rep?.reason || '', keys: (apiInfo?.rep?.keys || []).join(','), topKeys: (apiInfo?.rep?.topKeys || []).join(','), path: apiInfo?.rep?.path || '',
        why: apiInfo?.items?.length ? '' : (apiInfo?.none ? '수집 스크립트 없음' : apiInfo?.error || apiInfo?.rep?.reason || '요청 못 봄') } }; await S.save(d);
    await log(`[재고] 로켓그로스 재고 ${rows.length}개 옵션 저장 (${date}, 화면 ${(r?.records || []).length}줄 · ${full?.pages || 1}쪽 읽음${full?.notes?.length ? ' · ' + full.notes.join(', ') : ''})`);
    // 판매 기록엔 있는데 재고 화면에서 못 읽은 로켓그로스 옵션이 많으면: 화면 아래 버튼 모양을 남기고, 엑셀 다운로드로 전체 재고를 받아 더한다
    const mineL = S.brandCheckerLoose(d); const miss = INV.inventoryForecast(d, date, { showMissing: true }).rows.filter((x) => (x.missing || x.outGuess) && mineL(x.option_name, x.product_name, x.group_name));
    if (miss.length >= 3) {
      const pg = await chrome.tabs.sendMessage(tab.id, { type: 'pagerDiag' }).catch(() => null);
      await log(`[재고] 판매 기록엔 있는데 재고 화면에서 못 읽은 옵션 ${miss.length}개 (예: ${miss.slice(0, 4).map((x) => x.option_id).join(', ')}) → 엑셀 다운로드로 전체 재고를 받아 더해 봅니다. 쪽 넘김 관련 버튼: ${(pg?.items || []).join(' / ').slice(0, 400) || '못 찾음'} · 전체 개수 글자: ${(pg?.totals || []).join(' / ') || '없음'} · 스크롤 칸 ${pg?.scrollers ?? '?'}개`);
      try {
        await installHook(tab.id); expectUntil = Date.now() + 150000; expectDate = null; lastHookedUrl = null;
        const waiting = waitForReport(120000);
        const c = await chrome.tabs.sendMessage(tab.id, { type: 'clickAnyDownload', items: ['엑셀', 'Excel', 'xlsx', '전체', '다운로드'] }).catch(() => null);
        if (!c?.ok) { settle(null); await log('[재고] 엑셀 다운로드 버튼을 찾지 못했습니다 (화면에서 읽은 것만 저장)'); }
        else {
          await sleep(2500); const dg = await chrome.tabs.sendMessage(tab.id, { type: 'confirmDialog' }).catch(() => null);
          if (dg?.text) await log(`[재고] 다운로드 뒤 뜬 창: "${dg.text}" · 버튼: ${(dg.buttons || []).join(' / ')}${dg.clicked ? ` → '${dg.clicked}' 누름` : ''}`);
          const res = await waiting;
          if (res?.ok && res.kind === 'inventory') {
            const d2 = await S.load(); const n = Object.keys(d2.inventory?.[date] || {}).length; d2.inventoryMeta = { ...(d2.inventoryMeta || {}), excel: res.saved }; await S.save(d2);
            const left = INV.inventoryForecast(d2, date, { showMissing: true }).rows.filter((x) => (x.missing || x.outGuess) && mineL(x.option_name, x.product_name, x.group_name)).length;
            await log(`[재고] 엑셀로 ${res.saved}개 옵션을 더 받아 합쳤습니다 (오늘 재고 ${n}개 옵션, 아직 못 찾은 옵션 ${left}개)`);
          } else await log(`[재고] 엑셀 다운로드(${c.clicked})로 재고 파일을 받지 못했습니다 (${res?.kind ? `받은 파일 종류: ${res.kind}` : res?.error || '파일 없음'})`);
        }
      } catch (e) { await log(`[재고] 엑셀로 더 받기 실패: ${e.message}`); }
    }
    return { ok: true, saved: rows.length };
  } finally { await close(); }
}
// ---- 쿠팡 Open API (공식 판매자 API): 키가 있으면 재고는 윙 화면 대신 API 로 읽는다 ----
async function cpCreds() { const { cpApi } = await chrome.storage.local.get('cpApi'); return CP.credsOk(cpApi) ? { vendorId: cpApi.vendorId.trim(), accessKey: cpApi.accessKey.trim(), secretKey: cpApi.secretKey.trim() } : null; }
async function cpReady() { const c = await cpCreds(); if (!c) return null; const ok = await chrome.permissions.contains({ origins: [CP.CP_ORIGIN] }).catch(() => false); return ok ? c : null; }
async function cpNote(ok, what, err = '') { const { cpApiLast = {} } = await chrome.storage.local.get('cpApiLast'); await chrome.storage.local.set({ cpApiLast: { ...cpApiLast, at: Date.now(), ok, what, err: String(err).slice(0, 400), ...(ok ? { okAt: Date.now() } : {}) } }); }
function cpNames(d) {   // 옵션ID → 이름 (판매 기록 → 예전 재고 줄)
  const out = {}; for (const day of Object.keys(d.inventory || {}).sort()) for (const [oid, x] of Object.entries(d.inventory[day] || {})) out[oid] = { product_name: x.product_name || out[oid]?.product_name || '', option_name: x.option_name || out[oid]?.option_name || '', product_id: x.product_id || out[oid]?.product_id || '' };
  for (const [oid, x] of Object.entries(S.optionFacts(d))) out[oid] = { product_name: x.product || out[oid]?.product_name || '', option_name: x.option_name || out[oid]?.option_name || '', product_id: x.product_id || out[oid]?.product_id || '' };
  return out;
}
async function collectInventoryApi(creds) {
  const t0 = Date.now(); const r = await CP.rgInventoryAll(creds);
  // 내가 등록한 로켓그로스 옵션 목록 (반품·중고 재판매 옵션은 등록 목록에 없음 → 재고에서 뺀다)
  let reg = null, regPages = 0, regErr = '';
  try { const pr = await CP.rgProductsAll(creds); reg = CP.rgItemsFromProducts(pr.products); regPages = pr.pages; } catch (e) { regErr = e.message; }
  const d = await S.load();
  if ((!reg || !Object.keys(reg).length) && d.rgItems?.items && Object.keys(d.rgItems.items).length) reg = d.rgItems.items; const all = CP.inventoryRowsFromApi(r.items, cpNames(d)); const date = RT.todayIso();
  if (!all.length) throw new Error(`Open API 재고가 0개입니다 (${r.pages}쪽)`);
  const { keep: kept, resale } = CP.splitResale(all, reg, d.invResaleKeep);
  const zero = CP.registeredZeroRows(reg, kept.map((x) => x.option_id)).map((x) => { const n = cpNames(d)[x.option_id]; return n ? { ...x, product_name: n.product_name || x.product_name, option_name: n.option_name || x.option_name, product_id: n.product_id || x.product_id } : x; });
  const rows = [...kept, ...zero];
  if (!rows.length) throw new Error(`Open API 재고 ${all.length}개가 모두 등록 상품 목록(${Object.keys(reg || {}).length}개 옵션)에 없습니다`);
  const date0 = date; if (d.inventory?.[date0]) for (const x of resale) delete d.inventory[date0][x.option_id];   // 같은 날 먼저 들어간 반품·중고 줄은 지운다
  S.setInventory(d, date, rows, { merge: true });
  if (reg) d.invResale = { at: date, ids: resale.map((x) => x.option_id).slice(0, 5000), stock: resale.reduce((a, x) => a + (x.stock || 0), 0), items: resale.slice(0, 1000) };
  d.inventoryMeta = { date, at: Date.now(), source: 'api', saved: rows.length, resale: resale.length, regOptions: reg ? Object.keys(reg).length : null, pages: r.pages, screenRows: 0, notes: [] }; await S.save(d);
  await log(`[재고] Open API 로 로켓그로스 재고 ${rows.length}개 옵션 저장 (${date}, 재고 ${r.pages}번 + 상품 목록 ${regPages}번 호출, ${Math.round((Date.now() - t0) / 1000)}초 · 재고 0인 옵션 ${rows.filter((x) => !x.stock).length}개${zero.length ? `, 그중 창고 목록에 아예 없던 등록 옵션 ${zero.length}개` : ''})${reg ? ` · 등록 상품에 없는 옵션(반품·중고 재판매 등) ${resale.length}개 뺌${resale.length ? ` (재고 ${d.invResale.stock}개, 예: ${resale.slice(0, 5).map((x) => `${x.option_id}${x.option_name ? ' ' + x.option_name : ''}`).join(', ')})` : ''}` : ` · 등록 상품 목록을 못 받아 반품·중고를 가리지 못함: ${regErr}`}`);
  await cpNote(true, 'inventory');
  return { ok: true, saved: rows.length };
}
// 로켓그로스 주문 API → 장부 판매(어제까지, 최근 N일). 판매분석 엑셀로 받은 날은 그대로 둔다
async function cpOrdersSync({ days = 7 } = {}) {
  const c = await cpReady(); if (!c) return { ok: false, error: '쿠팡 Open API 키가 없습니다 (데이터 · 설정 → 쿠팡 Open API)' };
  const to = yesterdayIso(); const from = CP.addDaysIso(to, -(Math.max(1, Math.min(90, days)) - 1));
  try {
    const r = await CP.rgOrders(c, from, CP.addDaysIso(to, 1));   // 끝 날짜를 포함하지 않는 방식일 수 있어 하루 더 (salesFromOrders 가 from~to 만 씀)
    // 반품·취소 (완료된 것만). 고객 이름·전화·주소는 받자마자 버리고 주문번호·옵션ID·수량만 쓴다
    let rt = { returns: [], pages: 0 }, rtErr = '';
    try { rt = await CP.returnsRange(c, from, RT.todayIso()); } catch (e) { rtErr = e.message; }
    const net = CP.netOrdersByDay(r.orders, rt.returns);
    const d = await S.load(); const res = CP.salesFromOrders(d, net.byDay, { from, to, names: cpNames(d) });
    let rows = 0; for (const [day, m] of Object.entries(res.days)) { d.sales[day] = m; rows += Object.keys(m).length; }
    const nRet = rt.returns.filter((x) => x.type === 'RETURN').reduce((a, x) => a + x.qty, 0), nCan = rt.returns.filter((x) => x.type === 'CANCEL').reduce((a, x) => a + x.qty, 0);
    d.apiSalesMeta = { at: new Date().toISOString().slice(0, 16), from, to, rows, orders: r.orders.length, kept: res.kept, returns: { ret: nRet, cancel: nCan, matched: net.matched, unmatched: net.unmatched, error: rtErr } };
    await S.save(d); await cpNote(true, 'orders');
    await log(`[주문 API] ${from} ~ ${to} 로켓그로스 주문 ${r.orders.length}건 → 판매 ${rows}줄 저장 (${r.pages}번 호출)${res.kept.length ? ` · 판매분석 엑셀로 받은 ${res.kept.length}일은 그대로 둠` : ''}`);
    await log(rtErr ? `[반품 API] 실패 (판매에서 반품을 빼지 못함): ${rtErr}` : `[반품 API] 완료된 반품 ${nRet}개 · 취소 ${nCan}개 (${rt.pages}번 호출) → 이 기간 주문과 맞춘 ${net.matched}건을 판매에서 뺌${net.unmatched ? ` · 기간 밖이거나 로켓그로스 주문이 아닌 ${net.unmatched}건은 건너뜀` : ''}`);
    return { ok: true, rows, orders: r.orders.length, from, to, kept: res.kept.length, returns: nRet, cancels: nCan, matched: net.matched, unmatched: net.unmatched, returnsError: rtErr };
  } catch (e) { await cpNote(false, 'orders', e.message); await log(`[주문 API] 실패: ${e.message}`); return { ok: false, error: e.message }; }
}
// 판매가 확인: 등록한 로켓그로스 상품마다 상품 조회 API → 옵션 판매가. 바뀐 옵션은 옵션·마진 화면에 알림 (마진은 사장님이 확인 후 바꿈)
async function cpPriceSync() {
  const c = await cpReady(); if (!c) return { ok: false, error: '쿠팡 Open API 키가 없습니다 (데이터 · 설정 → 쿠팡 Open API)' };
  try {
    const t0 = Date.now(); const pr = await CP.rgProductsAll(c);
    const ids = [...new Set(pr.products.filter((p) => !/삭제/.test(p.statusName || '')).map((p) => String(p.sellerProductId ?? '')).filter(Boolean))];
    const pp = await CP.productPrices(c, ids);
    if (!pp.prices.length) throw new Error(pp.errors[0] || `판매가를 하나도 받지 못했습니다 (상품 ${ids.length}개)`);
    const d = await S.load(); const today = RT.todayIso(); const first = !d.prices || !Object.keys(d.prices).length;
    const { prices, changes } = CP.priceChanges(d.prices, pp.prices, today); d.prices = prices;
    if (Object.keys(pp.items).length) d.rgItems = { at: today, items: pp.items };
    const open = (d.priceChanges || []).filter((x) => !changes.some((y) => y.option_id === x.option_id));   // 같은 옵션의 예전 알림은 새 알림으로 바꿈
    d.priceChanges = [...changes.map((x) => ({ ...x, state: 'open' })), ...open].slice(0, 500);
    d.priceMeta = { at: new Date().toISOString().slice(0, 16), products: ids.length, options: pp.prices.length, changed: changes.length, errors: pp.errors.length };
    await S.save(d); await cpNote(true, 'prices');
    await log(`[판매가 API] 상품 ${ids.length}개 · 옵션 ${pp.prices.length}개 판매가 확인 (${pp.calls + pr.pages}번 호출, ${Math.round((Date.now() - t0) / 1000)}초)${first ? ' · 처음이라 지금 가격을 기준으로 기록' : changes.length ? ` · 판매가 바뀐 옵션 ${changes.length}개: ${changes.slice(0, 5).map((x) => `${x.option_id} ${x.from.toLocaleString()}→${x.to.toLocaleString()}원`).join(', ')}` : ' · 바뀐 판매가 없음'}${pp.errors.length ? ` · 실패 ${pp.errors.length}개 (예: ${pp.errors[0]})` : ''}`);
    return { ok: true, products: ids.length, options: pp.prices.length, changed: changes.length, first };
  } catch (e) { await cpNote(false, 'prices', e.message); await log(`[판매가 API] 실패: ${e.message}`); return { ok: false, error: e.message }; }
}
async function inventoryRun(manual = false) {
  const s = await getSettings(); const api = await cpReady();
  if (!api && !s.invUrl) return manual ? { ok: false, error: "재고 화면 주소가 비어 있습니다 (또는 데이터·설정에서 쿠팡 Open API 키를 넣으세요)" } : null;
  let viaApi = false;
  if (api) { try { await collectInventoryApi(api); viaApi = true; } catch (e) { await cpNote(false, 'inventory', e.message); await log(`[재고] Open API 로 못 읽음: ${e.message}${s.invUrl && s.invApiFallback ? ' → 윙 화면으로 읽습니다' : ''}`); if (!(s.invUrl && s.invApiFallback)) return { ok: false, error: e.message }; } }
  if (!viaApi) try { await collectInventory(); } catch (e) { await log(`[재고] 실패: ${e.message}`); return { ok: false, error: e.message }; }
  try {
    const d = await S.load(); const mine = S.brandCheckerLoose(d); const f = INV.inventoryForecast(d, RT.todayIso());
    const low = f.rows.filter((x) => ['out', 'danger', 'warn'].includes(x.level) && mine(x.option_name, x.product_name));
    if (low.length) {
      const top = low.slice(0, 3).map((x) => `${String(x.option_name || x.product_name).slice(0, 20)}(${x.level === 'out' ? '품절' : `${Math.floor(x.daysLeft)}일 남음`})`).join(', ');
      notify(`재고 부족 ${low.length}개 옵션: ${top}${low.length > 3 ? ' 등' : ''} — 광고계산기 재고 화면에서 발주 추천 수량을 보세요`);
      await log(`[재고] 부족·품절 ${low.length}개: ${low.slice(0, 10).map((x) => `${x.option_id}(${x.level === 'out' ? '품절' : Math.floor(x.daysLeft) + '일'}, 추천 ${x.reorder}개)`).join(', ')}`);
    }
  } catch (e) { await log(`[재고] 계산 실패: ${e.message}`); }
  return { ok: true };
}
// ---- 실시간(오늘) ROAS: 매 정시(설정한 시간대) 광고센터 '오늘' + 판매분석 '오늘' 판매 리포트 → 캠페인별 등록상품 매출 합 ÷ 광고비 ----
let rtRunning = false;
// 매 정시 실시간이 다른 수집(13시 매일 수집·재시도 등)과 겹치거나 실패하면 그 시각 안에서 다시 시도한다 (5~10분 뒤, 50분까지)
async function rtNote(h, ok, why) {
  const at = Date.now(); const day = RT.todayIso(); const w = String(why || '').slice(0, 300);
  const { ccrealtimeNotes = {} } = await chrome.storage.local.get('ccrealtimeNotes');   // 시각별로 성공·실패 이유를 남겨 화면에서 '빠진 시각' 을 보여 준다
  const notes = { ...ccrealtimeNotes, [day]: { ...(ccrealtimeNotes[day] || {}), [h]: { ok, why: w, at } } }; for (const k of Object.keys(notes).sort().slice(0, -14)) delete notes[k];
  await chrome.storage.local.set({ ccrealtimeLast: { at, hour: h, ok, why: w }, ccrealtimeNotes: notes });
}
// 수집하는 동안(1~2분)에는 크롬이 백그라운드를 30초 만에 재우지 않게 20초마다 가벼운 크롬 기능을 부른다 (쉬는 중에는 부르지 않아 평소처럼 잠든다)
setInterval(() => { if (rtRunning || autoRunning || job.running || ipRunning || compRunning) chrome.runtime.getPlatformInfo().catch(() => {}); }, 20000);
// 15분마다: 실시간 ROAS 를 받을 시각인데 이번 시각 기록이 없으면(정시 알람을 놓쳤거나 실패) 지금 받는다
async function rtWatch() {
  try {
    if (apiOnlyOn(await getSettings())) return;
    const s = await getSettings(); const now = new Date(); const h = now.getHours();
    if (!s.realtimeEnabled || h < Number(s.realtimeFrom) || h > Number(s.realtimeTo) || now.getMinutes() < 5) return;
    if (rtRunning || autoRunning || job.running || await chrome.alarms.get('realtime-retry').catch(() => null)) return;
    const st = (await chrome.storage.local.get(RT.KEY_RT))[RT.KEY_RT] || {}; if ((st[RT.todayIso()] || []).some((x) => x.hour === h)) return;
    await log(`[실시간] ${h}시 기록이 아직 없어 지금 받습니다 (정시 알람을 놓쳤거나 앞선 시도가 실패)`);
    await realtimeRun(false, true);
  } catch (e) { await log(`[실시간] 점검 실패: ${e.message}`); }
}
async function rtRetryLater(h, minutes, why) {
  const now = new Date(); if (now.getMinutes() + minutes > 55) { await log(`[실시간] ${h}시: ${why} — 이번 시각 안에 다시 할 시간이 없어 다음 정시에 받습니다`); return; }
  const { rtRetry = {} } = await chrome.storage.local.get('rtRetry'); const key = `${RT.todayIso()}-${h}`; const n = (rtRetry.key === key ? rtRetry.n : 0) + 1;
  if (n > 4) { await log(`[실시간] ${h}시: ${why} — 이번 시각 다시 시도를 다 써서 다음 정시에 받습니다`); return; }
  await chrome.storage.local.set({ rtRetry: { key, n } }); await chrome.alarms.create('realtime-retry', { delayInMinutes: minutes });
  await log(`[실시간] ${h}시: ${why} — ${minutes}분 뒤 다시 시도합니다 (${n}/4)`);
}
// 오늘 로켓그로스 주문 (주문 API) → 실시간용 판매 줄. 끝 날짜를 포함하지 않는 방식일 수 있어 내일까지로 묻고 오늘 결제분만
async function apiTodayOrders(c, t) {
  const y = CP.addDaysIso(t, -1);   // 어제 주문도 같이 (어제 같은 시각 비교용)
  let r; try { r = await CP.rgOrders(c, y, CP.addDaysIso(t, 1)); } catch { r = await CP.rgOrders(c, y, t); }
  const names = cpNames(await S.load());
  const rowsFor = (orders, day) => Object.values(CP.ordersByDay(orders)[day] || {}).map((x) => { const n = names[x.option_id] || {}; return { date: t, option_id: x.option_id, product_name: n.product_name || x.product_name || '', option_name: n.option_name || x.product_name || '', product_id: n.product_id || '', revenue: x.revenue, quantity: x.quantity, orders: x.orders, sales_type: '로켓그로스', source: 'api' }; });
  const toRows = (orders) => rowsFor(orders, t);
  return { orders: r.orders, toRows, rowsFor };
}
// 오늘 실시간 기록 중 판매가 0으로 들어간 시각을 주문의 결제 시각으로 다시 채움 (쿠팡 화면은 열지 않음)
function backfillRtDay(d, list, orders, toRows, skipHour = null, rowsFor = null, store = null) {
  let fixed = 0;
  const out = (list || []).map((x) => { if (!x?.raw || (x.raw.sales || []).length || !(x.total?.spend > 0) || x.hour === skipHour) return x; const rows = toRows(orders.filter((o) => Number(o.paidAt) <= x.at)); if (!rows.length) return x; fixed++; const n = RT.computeSnapshot(d, rows, x.raw.ads, new Date(x.at)); if (rowsFor && store) { try { n.yday = RT.ydaySameTime(d, store, n, orders, rowsFor); } catch { /* 무시 */ } } return n; });
  return { list: out, fixed };
}
async function rtBackfill() {
  const c = await cpReady(); if (!c) return { ok: false, error: '쿠팡 Open API 키가 없습니다' };
  const t = RT.todayIso(); const store = (await chrome.storage.local.get(RT.KEY_RT))[RT.KEY_RT] || {}; if (!store[t]?.length) return { ok: false, error: '오늘 실시간 기록이 없습니다' };
  try {
    const { orders, toRows, rowsFor } = await apiTodayOrders(c, t); const today = toRows(orders);
    const d = await S.load(); const r = backfillRtDay(d, store[t], orders, toRows, null, rowsFor, store);
    if (r.fixed) { store[t] = r.list; await chrome.storage.local.set({ [RT.KEY_RT]: store }); }
    await log(`[실시간] 주문 API 로 매출 다시 채우기: 받은 주문 ${orders.length}건, 오늘 결제 ${today.reduce((a, x) => a + x.orders, 0)}건 → 고친 시각 ${r.fixed}개`);
    return { ok: true, fixed: r.fixed, todayOrders: today.reduce((a, x) => a + x.orders, 0), orders: orders.length };
  } catch (e) { await log(`[실시간] 매출 다시 채우기 실패: ${e.message}`); return { ok: false, error: e.message }; }
}
async function realtimeRun(manual = false, retry = false) {
  const s = await getSettings(); const h = new Date().getHours();
  if (apiOnlyOn(s)) return { ok: false, skipped: true, error: API_ONLY_MSG };
  if (!manual && (!s.realtimeEnabled || h < Number(s.realtimeFrom) || h > Number(s.realtimeTo))) return { ok: false, skipped: true };
  if (retry) { const st = (await chrome.storage.local.get(RT.KEY_RT))[RT.KEY_RT] || {}; if ((st[RT.todayIso()] || []).some((x) => x.hour === h)) return { ok: true, skipped: true }; }   // 이번 시각은 이미 받음
  if (rtRunning || autoRunning || job.running) {
    if (!manual) { await rtNote(h, false, '다른 수집(매일 자동 수집 등)과 겹침'); await rtRetryLater(h, 5, '다른 수집 중이라 잠시 미룸'); }
    return { ok: false, error: '다른 수집 중입니다. 끝난 뒤 다시 누르세요' };
  }
  rtRunning = true; const t = RT.todayIso(); const errs = []; let ads = null, sales = null;
  try {
    try {
      const r = await collectKind('ads', null, { realtime: true, lastTry: true });
      const periodToday = (r.period ? r.period.start === t && r.period.end === t : r.date === t);
      const got = RT.todayAdsRows(r.records || [], normalizeAds, t, periodToday);
      if (got.rows?.length) ads = got.rows;
      else errs.push(`광고: 캠페인 표에 '오늘 누적광고비' 칸이 없고 화면 기간도 오늘이 아닙니다 (표 제목: ${(got.headers || []).join(' | ').slice(0, 300)})`);
    } catch (e) { errs.push('광고: ' + e.message); }
    // 오늘 판매: Open API 키가 있으면 주문 API 로 (윙 판매 화면을 열지 않음). API 가 실패했을 때만 예전처럼 화면
    const cpc = await cpReady(); let salesVia = ''; let apiOrders = null; let toRows = null; let rowsFor = null;
    if (cpc) {
      try {
        // 끝 날짜를 '포함하지 않는' 방식일 수 있어 내일까지로 묻고 오늘 결제분만 쓴다 (내일 날짜를 거절하면 오늘까지로)
        const r = await apiTodayOrders(cpc, t); toRows = r.toRows; rowsFor = r.rowsFor;
        const rows = toRows(r.orders); apiOrders = r.orders;
        // 광고비는 나갔는데 주문이 0건이면 API 에 오늘 주문이 아직 안 잡힌 것 → 이번만 윙 판매 화면으로 (0원으로 기록하지 않게)
        if (!rows.length && (ads || []).some((a) => (a.spend || 0) > 0)) await log(`[실시간] 주문 API 에 오늘 결제 주문이 0건입니다 (받은 주문 ${r.orders.length}건) — 아직 안 잡힌 것으로 보고 이번만 윙 판매 화면으로 받습니다`);
        else { sales = rows; salesVia = `주문 API 오늘 ${rows.reduce((a, x) => a + x.orders, 0)}건`; }
      } catch (e) { errs.push('판매(주문 API): ' + e.message); }
    }
    if (!sales) {
      const t0 = Date.now();
      try { await collectKind('sales', t, { realtime: true }); } catch (e) { errs.push('판매: ' + e.message); }
      const got = (await chrome.storage.local.get(RT.KEY_RT_SALES))[RT.KEY_RT_SALES];
      if (got && got.date === t && got.at >= t0 - 1000) { sales = got.rows; salesVia = '윙 판매 화면'; } else if (!errs.some((x) => x.startsWith('판매:'))) errs.push('판매: 오늘 판매 리포트를 받지 못함');
    }
    if (!ads || !sales) {
      await log(`[실시간] ${h}시 실패 — ${errs.join(' / ').slice(0, 500)}`); await rtNote(h, false, errs[0] || '실패');
      if (manual) notify(`실시간 ROAS 를 받지 못했습니다: ${errs[0] || ''}`.slice(0, 200)); else await rtRetryLater(h, 10, '받지 못함');
      return { ok: false, error: errs.join(' / ') };
    }
    const d = await S.load(); const store = (await chrome.storage.local.get(RT.KEY_RT))[RT.KEY_RT] || {};
    // 오늘 앞 시각 기록 중 판매가 0으로 들어간 것(주문을 못 받았던 때)은 주문의 결제 시각으로 그 시각까지의 판매를 다시 채운다
    if (apiOrders && toRows && store[t]) {
      const bf = backfillRtDay(d, store[t], apiOrders, toRows, new Date().getHours(), rowsFor, store); store[t] = bf.list; const fixed = bf.fixed;
      if (fixed) await log(`[실시간] 판매가 0으로 들어갔던 앞 시각 기록 ${fixed}개를 주문의 결제 시각으로 다시 채웠습니다`);
    }
    const earlier = (store[t] || []).filter((x) => x.hour !== new Date().getHours());
    const snap = RT.carryForward(RT.computeSnapshot(d, sales, ads), earlier);   // 광고센터 표를 덜 읽어 누적 광고비가 줄어드는 일 방지
    if (snap.carried) await log(`[실시간] ${snap.hour}시: 광고센터에서 덜 읽힌 캠페인 ${snap.carried}개는 이전 시각 광고비로 채웠습니다 (누적은 줄 수 없음)`);
    const prev = earlier.slice(-1)[0] || null;
    if (apiOrders && rowsFor) { try { snap.yday = RT.ydaySameTime(d, store, snap, apiOrders, rowsFor); } catch (e) { await log(`[실시간] 어제 같은 시각 계산 실패: ${e.message}`); } }
    await chrome.storage.local.set({ [RT.KEY_RT]: RT.addSnapshot(store, snap) }); await rtNote(h, true, '');
    const text = RT.summaryText(snap, prev); await log(`[실시간] ${text} (판매: ${salesVia})`); notify(text.slice(0, 250));
    // 지금 할 일 (목표효율 올리기 · 예산 늘리기) + 광고센터에서 읽은 지금 목표효율을 기록 (따로 적지 않아도 되게)
    try {
      let tg = 0; for (const [c, x] of Object.entries(snap.camps || {})) if (x.target_roas && Math.abs((S.targetAt(d, c, t) || 0) - x.target_roas) > 0.005) { S.setTargetRoas(d, c, x.target_roas, t); tg++; }
      if (tg) { S.applyTargetLog(d); await S.save(d); await log(`[실시간] 광고센터의 지금 목표효율 ${tg}개 캠페인을 기록했습니다`); }
      const acts = S.rtActions(d, snap, t);
      await chrome.storage.local.set({ rtActions: { date: t, hour: snap.hour, items: acts } });
      if (acts.length) { for (const a of acts) await log(`[할 일] ${a.text}${a.why ? ` (${a.why})` : ''}`); notify(`지금 할 일 ${acts.length}건 — ${acts.slice(0, 2).map((a) => a.text).join(' / ')}`.slice(0, 250)); }
    } catch (e) { await log(`[할 일] 계산 실패: ${e.message}`); }
    return { ok: true, snap };
  } finally { rtRunning = false; }
}
const rtExtraHours = (s) => [...new Set(String(s?.rtExtraHours || '').split(/[,\s]+/).map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 23))];
async function scheduleRtExtra() {
  try {
    for (const a of await chrome.alarms.getAll()) if (a.name.startsWith('rt-extra-')) await chrome.alarms.clear(a.name);
    const s = await getSettings(); if (apiOnlyOn(s) || s.realtimeEnabled) return;
    for (const h of rtExtraHours(s)) { const t = new Date(); t.setHours(h, 2, 0, 0); if (t <= new Date()) t.setDate(t.getDate() + 1); await chrome.alarms.create(`rt-extra-${h}`, { when: t.getTime(), periodInMinutes: 1440 }); }
  } catch (e) { console.warn('rt-extra', e); }
}
// 추가 시각 실시간: 그 시각에 한 번 (이미 받았으면 안 함). 다른 수집과 겹치면 5분 뒤 한 번만 더
async function rtExtraRun(h, again = false) {
  const s = await getSettings(); if (apiOnlyOn(s) || s.realtimeEnabled || !rtExtraHours(s).includes(h) || new Date().getHours() !== h) return;
  const st = (await chrome.storage.local.get(RT.KEY_RT))[RT.KEY_RT] || {}; if ((st[RT.todayIso()] || []).some((x) => x.hour === h)) return;
  { const { ccrealtimeNotes = {} } = await chrome.storage.local.get('ccrealtimeNotes'); const n = ccrealtimeNotes[RT.todayIso()]?.[h]; if (n && !n.ok && !/겹/.test(n.why || '')) return; }   // 이 시각에 이미 시도했다가 실패했으면 다시 하지 않음
  if (rtRunning || autoRunning || job.running) { if (!again) { await rtNote(h, false, '다른 수집과 겹쳐 5분 뒤 다시'); await chrome.alarms.create(`rt-extra-again-${h}`, { delayInMinutes: 5 }); } else await rtNote(h, false, '다른 수집과 겹침'); return; }
  await log(`[실시간] 추가 시각 ${h}시 — 오늘 실시간 광고를 한 번 받습니다`); await realtimeRun(true);
}
async function scheduleRealtime() {
  await scheduleRtExtra();
  if (apiOnlyOn(await getSettings())) { for (const n of ['realtime', 'rt-watch', 'realtime-retry']) await chrome.alarms.clear(n).catch(() => {}); return; }
  const s = await getSettings(); await chrome.alarms.clear('realtime'); await chrome.alarms.clear('rt-watch');
  if (!s.realtimeEnabled) return;
  await chrome.alarms.create('rt-watch', { delayInMinutes: 15, periodInMinutes: 15 });
  const next = new Date(); next.setMinutes(2, 0, 0); if (next <= new Date()) next.setHours(next.getHours() + 1);   // 매 정시 2분
  await chrome.alarms.create('realtime', { when: next.getTime(), periodInMinutes: 60 });
}
async function beforeAutoTime(s) { const [hh, mm] = String(s.autoTime || '13:00').split(':').map(Number); const n = new Date(); return n.getHours() * 60 + n.getMinutes() < hh * 60 + mm; }
// API 전용 모드의 광고 보고서: 어제 하루 (예약 시각 전이면 받지 않음). 실패·0줄이면 10분 뒤 다시 (하루 3번). PC 가 꺼져 있던 지난 날도 보고서로 채움
async function reportInApiOnly(s, { retry = false } = {}) {
  if (!reportExempt(s)) return null;
  if (await beforeAutoTime(s)) { await log(`[자동] 예약 시각(${s.autoTime}) 전이라 어제 광고 보고서는 아직 받지 않습니다`); return { kind: 'report', ok: false, error: `예약 시각(${s.autoTime}) 전` }; }
  const y = yesterdayIso(); let r;
  try { r = { kind: 'report', ...(await collectWithRetry('report', undefined, 2)) }; } catch (e) { await log(`[자동] 광고 보고서 실패: ${e.message}`); r = { kind: 'report', ok: false, error: e.message }; }
  const { autoRetry = { count: 0, date: null } } = await chrome.storage.local.get('autoRetry'); const count = autoRetry.date === y ? autoRetry.count : 0;
  if ((!r.ok || r.empty) && count < RETRY_MAX) { await chrome.storage.local.set({ autoRetry: { count: count + 1, date: y, kinds: ['report'] } }); await chrome.alarms.create('retry-auto', { delayInMinutes: 10 }); await log(`[자동] 광고 보고서를 10분 뒤 다시 받습니다 (${count + 1}/${RETRY_MAX})`); }
  else if (r.ok && !r.empty && autoRetry.date === y) await chrome.storage.local.remove('autoRetry');
  if (r.ok && !retry && s.fillMissingDays > 0) {
    try {
      const start = CP.addDaysIso(y, -(s.fillMissingDays - 1)); const d = await S.load();
      const missing = isoRange(start, y).filter((x) => x < y && (!Object.keys(d.ads[x] || {}).length || spentNoReport(d, x)));
      if (missing.length) { await log(`[자동] 광고 값이나 광고 보고서가 없는 날 ${missing.join(', ')} → 광고 보고서로 채웁니다`); await collectReportRange(missing[0], missing[missing.length - 1]); }
    } catch (e) { await log(`[자동] 지난 날 광고 보고서 보충 실패: ${e.message}`); }
  }
  notify(r.ok ? (r.empty ? '어제 광고 보고서가 아직 0줄입니다. 10분 뒤 다시 받습니다.' : '어제 광고 보고서를 저장했습니다.') : '광고 보고서를 받지 못했습니다. 10분 뒤 다시 시도합니다.');
  return r;
}
async function runAuto(dateOverride, kinds = null) {
  const isDaily = !dateOverride && !kinds;   // 예약 시각의 매일 수집 (다시 시도·날짜 지정이 아님)
  const s0 = await getSettings();
  if (apiOnlyOn(s0)) {   // 화면 수집 대신: 공식 API(재고·주문) 와 백업만
    if (dateOverride) return [{ ok: false, error: API_ONLY_MSG }];
    if (autoRunning) return [{ ok: false, error: '이미 진행 중' }];
    autoRunning = true; const out = [];
    try {
      if (await cpReady()) { const r = await inventoryRun(); out.push({ kind: 'inventory', ok: !!r?.ok }); const o = await cpOrdersSync({ days: 30 }).catch((e) => ({ ok: false, error: e.message })); out.push({ kind: 'orders', ...o }); const p = await cpPriceSync().catch((e) => ({ ok: false, error: e.message })); out.push({ kind: 'prices', ...p }); }
      else await log('[API 전용] Open API 키가 없어 자동으로 받을 것이 없습니다 (데이터 · 설정 → 쿠팡 Open API)');
      const rep = await reportInApiOnly(s0); if (rep) out.push(rep);
      try { const d = await S.load(); const ap = S.applyMarginRules(d); if (ap.length) { await S.save(d); await log(`[마진] 기억해 둔 소싱계산기 이름으로 새 옵션 ${ap.length}개에 마진을 넣었습니다`); } } catch { /* 무시 */ }
      await autoBackup('API 수집 뒤');
      await chrome.storage.local.set({ lastAuto: { at: Date.now(), date: yesterdayIso(), ok: !rep || !!rep.ok, reportOk: rep ? !!rep.ok && !rep.empty : null, detail: `API 전용: ${out.map((r) => `${KIND_NAME[r.kind] || r.kind} ${r.ok ? (r.empty ? '0줄(집계 전)' : '성공') : '실패'}`).join(', ') || '받을 것 없음'}` } });
    } finally { autoRunning = false; }
    return out;
  }
  if (!kinds) kinds = s0.reportEnabled ? ['sales', 'ads', 'report'] : ['sales', 'ads'];
  // 예약 시각 전에는 어제 값을 받지 않는다 (오전엔 쿠팡 숫자가 덜 잡힘). 크롬이 꺼져 있다 켜지면 놓친 알람이 바로 울리는데 그때도 마찬가지
  if (!dateOverride && await beforeAutoTime(s0)) { await log(`[자동] 지금은 예약 시각(${s0.autoTime}) 전이라 어제(${yesterdayIso()}) 수집을 하지 않습니다. 예약 시각 이후 매시간 점검에서 실행됩니다`); return [{ ok: false, error: `예약 시각(${s0.autoTime}) 전` }]; }
  if (autoRunning) { await log('[자동] 이미 수집 중이라 건너뜀'); return [{ ok: false, error: '이미 수집 중' }]; }
  if (isDaily) { try { const hh = new Date().getHours(); const st = (await chrome.storage.local.get(RT.KEY_RT))[RT.KEY_RT] || {}; if (!(st[RT.todayIso()] || []).some((x) => x.hour === hh) && !(await getSettings()).realtimeEnabled) { await log('[실시간] 매일 수집 전에 오늘 실시간 광고를 먼저 받습니다 (매일 같은 시각 비교용)'); await realtimeRun(true); } } catch (e) { await log(`[실시간] 먼저 받기 실패: ${e.message}`); } }
  autoRunning = true;
  for (let i = 0; rtRunning && i < 60; i++) await sleep(5000);   // 실시간 ROAS 를 받는 중이면 끝날 때까지 (최대 5분)
  try { return await runAutoInner(dateOverride, kinds); } finally {
    autoRunning = false;
    try { const s1 = await getSettings(); const hh = new Date().getHours(); const st = (await chrome.storage.local.get(RT.KEY_RT))[RT.KEY_RT] || {};
      if (s1.realtimeEnabled && hh >= Number(s1.realtimeFrom) && hh <= Number(s1.realtimeTo) && !(st[RT.todayIso()] || []).some((x) => x.hour === hh)) chrome.alarms.create('realtime-retry', { delayInMinutes: 1 });
      // 매시간 실시간을 꺼 두었어도, 매일 수집 때 한 번은 오늘 실시간 광고(지금까지)를 받는다 — 같은 시각에 한 번에 (쿠팡 화면은 하루 이때만)
      else if (isDaily && !apiOnlyOn(s1) && !(st[RT.todayIso()] || []).some((x) => x.hour === hh)) { await log('[실시간] 매일 수집에 이어 오늘 실시간 광고를 한 번 받습니다'); await realtimeRun(true); }
    } catch { /* 무시 */ }
  }
}
// 서비스 워커에서 큰 파일 내려받기: 내용을 IndexedDB 에 두고 숨은 문서(offscreen)가 blob: 주소를 만들어 주면 chrome.downloads 로 받는다 (data: 주소는 2MB 제한이라 못 쓴다)
async function ensureOffscreen() {
  if (!chrome.offscreen) throw new Error('이 크롬은 offscreen 문서를 지원하지 않습니다 (크롬 109 이상 필요)');
  const has = await chrome.offscreen.hasDocument?.().catch(() => false);
  if (!has) await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['BLOBS'], justification: '백업·엑셀 파일을 다운로드 폴더에 저장하려고 blob 주소를 만든다' }).catch((e) => { if (!/single offscreen|already exists/i.test(e.message)) throw e; });
}
const ASCII_WORDS = [['쿠팡광고계산기_백업', 'coupang-ad-calc-backup'], ['자동백업', 'auto-backup'], ['채움', 'filled'], ['요일', ''], ['일', 'sun'], ['월', 'mon'], ['화', 'tue'], ['수', 'wed'], ['목', 'thu'], ['금', 'fri'], ['토', 'sat']];
function asciiName(filename) {
  let out = filename; for (const [k, v] of ASCII_WORDS) out = out.split(k).join(v);
  out = out.replace(/[^\x20-\x7e/]/g, '').replace(/\/+/g, '/');
  return out.split('/').map((p, i, arr) => p || (i === arr.length - 1 ? 'file' : 'folder')).join('/');
}
async function downloadBytes(bytes, filename, { conflictAction = 'overwrite', mime = 'application/octet-stream' } = {}) {
  const key = `dl-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await putFile(key, { bytes });
  await ensureOffscreen();
  let r = null;
  for (let i = 0; i < 5 && !r?.ok; i++) { r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'blobUrl', key, mime }).catch((e) => ({ ok: false, error: e.message })); if (!r?.ok) await sleep(500); }
  if (!r?.ok) throw new Error(`blob 주소를 만들지 못했습니다: ${r?.error || '응답 없음'}`);
  const start = async (fn) => { await rememberName(r.url, fn, conflictAction); return start0(fn); };
  const start0 = (fn) => new Promise((res, rej) => chrome.downloads.download({ url: r.url, filename: fn, conflictAction, saveAs: false }, (id) => { const e = chrome.runtime.lastError; if (e || id == null) rej(new Error(e?.message || '다운로드를 시작하지 못했습니다')); else res(id); }));
  let id;
  try { id = await start(filename); }
  catch (e) {
    // 드물게 한글 이름을 못 받는 환경(영문 로캘 리눅스 등) → 영문 이름으로 한 번 더
    const ascii = asciiName(filename);
    if (!/Invalid filename/i.test(e.message) || ascii === filename) throw e;
    await log(`[다운로드] '${filename}' 이름을 받아 주지 않아 '${ascii}' 로 저장합니다`); id = await start(ascii);
  }
  // 다 받을 때까지 blob 주소를 살려 둔다 (최대 2분)
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) { const [it] = await chrome.downloads.search({ id }); if (!it || it.state !== 'in_progress') break; await sleep(1000); }
  chrome.runtime.sendMessage({ target: 'offscreen', type: 'revoke', url: r.url }).catch(() => {});
  const [it] = await chrome.downloads.search({ id }).catch(() => []);
  const want = filename.split('/').pop(), got = String(it?.filename || '').split(/[\\/]/).pop();
  if (got && got !== want && got !== asciiName(filename).split('/').pop()) {
    let sus = []; try { sus = (await chrome.management.getAll()).filter((x) => x.enabled && x.id !== chrome.runtime.id && x.type === 'extension' && (x.permissions || []).includes('downloads')).map((x) => x.name); } catch { /* 무시 */ }
    await log(`[다운로드] 크롬이 '${want}' 를 '${got}' 이름으로 바꿔 저장했습니다 — 다운로드 이름을 바꾸는 다른 확장 프로그램 때문입니다${sus.length ? ` (의심: ${sus.join(', ')})` : ''}. 그 확장을 끄면 정상 이름으로 저장됩니다`);
  }
  return { id, filename: it?.filename ? it.filename.replace(/\\/g, '/').split('/').slice(-2).join('/') : filename };
}
// 매일 자동 수집 뒤 다운로드\쿠팡광고계산기_백업\ 에 요일별 백업 파일을 남긴다 (7개를 돌려 씀). 확장이 지워져도 '복원' 으로 되살릴 수 있게
async function autoBackup(reason = '') {
  try {
    const d = await S.load(); const settings = await chrome.storage.sync.get(null).catch(() => ({}));
    // 광고 보고서(키워드) 행이 많아 JSON 이 수십 MB → 날짜 조각으로 나눠 쓰며 gzip (한꺼번에 만들면 메모리가 넘쳐 확장이 멈출 수 있음). 복원은 그대로 이 파일을 올리면 된다
    const { bytes, rawLen } = await gzipJsonStream({ ...d, __settings: settings, __backupAt: new Date().toISOString() }, ['sales', 'ads', 'adrows', 'legacy']);
    const raw = { length: rawLen };
    const day = ['일', '월', '화', '수', '목', '금', '토'][new Date().getDay()];
    const filename = `쿠팡광고계산기_백업/자동백업_${day}요일.json.gz`;
    const saved = await downloadBytes(bytes, filename, { mime: 'application/gzip' });
    await chrome.storage.local.set({ lastBackup: { at: Date.now(), file: saved.filename, size: bytes.length } });
    await log(`[백업] 자동 백업 저장: 다운로드 폴더\\${saved.filename.replace('/', '\\')} (${Math.round(bytes.length / 1024)}KB, 압축 전 ${Math.round(raw.length / 1024)}KB${reason ? `, ${reason}` : ''})`);
  } catch (e) { await log(`[백업] 자동 백업 실패: ${e.message}`); }
}
// ---- 엑셀 마진계산기 자동 채우기: 매달 1·11·21일(지난 말일·10일·20일까지의 데이터)에 마지막으로 올려 둔/만든 통합문서에 이어 붙여 다운로드 폴더에 저장 ----
async function excelFill({ to = null, reason = '' } = {}) {
  const tpl = await loadTemplate(); if (!tpl?.bytes) throw new Error('올려 둔 엑셀 마진계산기 파일이 없습니다 (데이터 · 설정 → 엑셀 마진계산기 채우기에서 파일을 올려 두세요)');
  const d = await S.load(); to = to || await S.safeEndIso();
  const bytes = tpl.bytes instanceof Uint8Array ? tpl.bytes : new Uint8Array(tpl.bytes);
  const { bytes: out, report } = await fillWorkbook(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), d, { to, marginOf: S.marginLookup(d), campaignStatus: S.campaignStatus(d) });
  const n = report.ads + report.sales + report.options + report.campaigns.length;
  if (!n) { await log(`[엑셀] ${report.from}~${report.to}: 새로 넣을 데이터가 없습니다 (엑셀 마지막 날짜 ${report.excelLast})`); return { ok: true, report, saved: false }; }
  const base = (tpl.name || '마진계산기.xlsx').replace(/(_채움_\d{4}-\d{2}-\d{2})?\.xlsx$/i, '');
  const filename = `쿠팡광고계산기_백업/${base}_채움_${report.to}.xlsx`;
  const saved = await downloadBytes(out, filename, { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  await saveTemplate(out, { name: `${base}.xlsx`, lastDate: report.to, source: 'auto' });
  await chrome.storage.local.set({ lastExcelFill: { at: Date.now(), file: saved.filename, from: report.from, to: report.to, report } });
  await log(`[엑셀] ${report.from}~${report.to} 채워 저장: 다운로드 폴더\\${saved.filename.replace('/', '\\')} (광고 ${report.ads}줄·매출 ${report.sales}줄·옵션 ${report.options}개·새 캠페인 ${report.campaigns.length}개${reason ? `, ${reason}` : ''})`);
  return { ok: true, report, saved: true, filename: saved.filename };
}
async function excelAutoCheck() {
  try {
    const s = await getSettings(); if (!s.excelAuto) return;
    const now = new Date(); const dom = now.getDate(); if (![1, 11, 21].includes(dom)) return;
    const [hh, mm] = String(s.autoTime || '13:00').split(':').map(Number);
    if (now.getHours() * 60 + now.getMinutes() < hh * 60 + mm + 60) return;   // 자동 수집(예약 시각)이 끝난 뒤 1시간 지나서
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(dom).padStart(2, '0')}`;
    const { excelAutoLast } = await chrome.storage.local.get('excelAutoLast'); if (excelAutoLast === today) return;
    await chrome.storage.local.set({ excelAutoLast: today });
    await excelFill({ reason: '자동(1·11·21일)' });
  } catch (e) { await log(`[엑셀] 자동 채우기 실패: ${e.message}`); }
}
async function runAutoInner(dateOverride, kinds) {
  await fixUrls();
  const results = [];
  for (const kind of kinds) {
    try { results.push({ kind, ...(await collectWithRetry(kind, dateOverride, 1)) }); }
    catch (e) { await log(`[자동] ${KIND_NAME[kind]} 실패: ${e.message}`); results.push({ kind, ok: false, error: e.message }); }
  }
  const okAll = results.filter((r) => r.kind !== 'report').every((r) => r.ok);
  await chrome.storage.local.set({ lastAuto: { at: Date.now(), date: dateOverride || yesterdayIso(), ok: okAll, reportOk: results.find((r) => r.kind === 'report')?.ok ?? null, detail: results.map((r) => (r.ok ? (r.empty ? `${r.date} 보고서 0줄(집계 전)` : `${r.date} ${r.saved}건`) : r.error)).join(' / ') } });
  // 쿠팡 화면은 하루 한 번만 연다: 실패해도 다시 시도하지 않고 로그만 (빠진 날은 다음 날 수집의 '빠진 날 보충'이나 파일로)
  if (!dateOverride) {
    const failed = results.filter((r) => !r.ok || r.empty).map((r) => r.kind);
    if (failed.length) await log(`[자동] ${failed.map((k) => KIND_NAME[k]).join('·')} 실패 — 쿠팡 화면은 하루 한 번만 열기로 해서 다시 시도하지 않습니다. 빠진 날은 내일 수집 때 채우거나 파일로 올려 주세요`);
    await chrome.storage.local.remove('autoRetry');
  }
  notify(okAll ? '어제 판매·광고 데이터를 저장했습니다.' : '일부 수집이 실패했습니다 (하루 한 번만 수집 — 다시 시도하지 않음). 로그를 확인해 주세요.');
  // 쿠팡 화면은 어제 하루만 읽는다 (최소화). 최근 N일 중 빠진 날은 자동으로 채우지 않고 알려만 준다 → 사장님이 데이터 화면에서 직접 가져오기
  // 캠페인 옵션 목록 읽기도 매일 하지 않음 (캠페인 · 옵션 화면에서 직접)
  const s = await getSettings();
  if (!dateOverride && s.fillMissingDays > 0) {
    try {
      const y = yesterdayIso(); const start = CP.addDaysIso(y, -(Math.max(s.fillMissingDays, 7) - 1)); const d = await S.load();
      const miss = isoRange(start, y).filter((x) => x < y && (!Object.keys(d.sales[x] || {}).length || !Object.keys(d.ads[x] || {}).length || spentNoReport(d, x)));
      if (miss.length) { await log(`[자동] 빠진 날 ${miss.map((x) => x.slice(5)).join(', ')} — 자동으로 채우지 않습니다. 데이터 → 📅 날짜를 정해 가져오기에서 직접 가져오세요`); notify(`빠진 날 ${miss.map((x) => x.slice(5)).join(', ')} 이 있습니다. 데이터 → 날짜를 정해 가져오기에서 직접 가져오세요.`); }
    } catch (e) { await log(`[자동] 빠진 날 확인 실패: ${e.message}`); }
  }
  if (!dateOverride) { try { const d = await S.load(); const ap = S.applyMarginRules(d); if (ap.length) { await S.save(d); await log(`[마진] 기억해 둔 소싱계산기 이름으로 새 옵션 ${ap.length}개에 마진을 넣었습니다: ${ap.slice(0, 6).map((x) => `${x.name} ${x.margin}원`).join(', ')}${ap.length > 6 ? ' …' : ''}`); } } catch (e) { await log(`[마진] 이름 규칙 적용 실패: ${e.message}`); } }
  if (!dateOverride) await inventoryRun();   // 로켓그로스 재고 (주소를 넣어 둔 경우)
  // Open API 키가 있으면 화면 수집을 켜 둔 때에도: 주문(화면으로 못 받은 날만 채움, 반품·취소 빼기) · 판매가 바뀜 확인
  if (!dateOverride && await cpReady()) { await cpOrdersSync({ days: 30 }).catch(() => {}); await cpPriceSync().catch(() => {}); }
  if (!dateOverride) await autoBackup('자동 수집 뒤');
  return results;
}

// 설정한 주소가 쓸 만한지 확인만 한다 (저장하지 않음)
async function testUrl(kind) {
  const s = await getSettings();
  const baseUrl = kind === 'sales' ? s.salesUrl : s.adsUrl;
  const hint = urlHint(kind, baseUrl);
  const target = yesterdayIso();
  const url = baseUrl.replace(/\{date\}/g, target);
  const { tab, close } = await openWorkTab(url, s);
  try {
    const deadline = Date.now() + s.waitSeconds * 1000 + 30000;
    await sleep(Math.min(s.waitSeconds, 8) * 1000);
    const bad = await ensureInjectable(tab.id, s); if (bad) return { ok: false, rows: 0, headers: [], date: null, url, hint: `화면을 열지 못했습니다: ${bad}`, page: null, download: null };
    const li = await ensureLoggedIn(tab.id, url, s);
    if (li.needed && !li.ok) return { ok: false, rows: 0, headers: [], date: null, url, hint: li.reason, page: null, download: null };
    if (!url.includes(target)) { try { await chrome.tabs.sendMessage(tab.id, { type: 'clickYesterday' }); await sleep(4000); } catch { /* 무시 */ } }
    const r = await readWithRetry(tab.id, kind, deadline);
    let download = null;
    if (!r && kind === 'sales') { await inject(tab.id); download = await chrome.tabs.sendMessage(tab.id, { type: 'clickDownloadReport', dryRun: true }).catch(() => null); }
    const page = (!r && !download?.ok) ? await describePage(tab.id) : null;
    const acc = await ensureAccount(tab.id, kind, s);
    return { ok: (!!r || !!download?.ok) && acc.ok, rows: r?.records?.length || 0, headers: r?.headers?.slice(0, 8) || [], date: r?.date || null, url, hint: hint || (acc.ok ? null : acc.reason), page, download: download?.ok ? '엑셀 다운로드 버튼을 찾았습니다' : null, account: acc.seen.filter(Boolean).slice(0, 8) };
  } finally { await close(); }
}

async function scheduleAlarm() {
  const s = await getSettings();
  await chrome.alarms.clear('daily');
  if (!await chrome.alarms.get('hourly').catch(() => null)) await chrome.alarms.create('hourly', { periodInMinutes: 60 });   // 자동 수집이 꺼져 있어도 매시간 점검(이른 값 정리·엑셀 자동 채우기)은 돈다
  if (!s.autoEnabled) { await log('[자동] 매일 자동 수집이 꺼져 있습니다 (데이터 · 설정 → 매일 자동 수집 → 자동 수집 켜기)'); return; }
  const [hh, mm] = s.autoTime.split(':').map(Number);
  const next = new Date(); next.setHours(hh, mm, 0, 0);
  if (next <= new Date()) next.setDate(next.getDate() + 1);
  await chrome.alarms.create('daily', { when: next.getTime(), periodInMinutes: 24 * 60 });
  await log(`[자동] 매일 ${s.autoTime} 예약됨. 다음 실행 ${next.toLocaleString('ko-KR')}`);
}
// 매시간: 예약 시각이 지났는데 어제 것을 아직 못 받았으면 지금 한다 (PC 가 잠들었거나, 업데이트로 다시 켜지며 알람을 놓친 경우)
// 예약 시각 전에 받아 둔 '어제' 값(크롬이 켜지며 놓친 알람이 새벽에 울린 경우 등)은 덜 잡힌 숫자 → 지우고, 예약 시각 이후 자동 수집에서 다시 받는다
async function purgeEarlyYesterday() {
  try {
    const s = await getSettings(); const { lastAuto } = await chrome.storage.local.get('lastAuto');
    if (!lastAuto?.at || !/^\d{4}-\d{2}-\d{2}$/.test(lastAuto.date || '')) return;
    const [hh, mm] = String(s.autoTime || '13:00').split(':').map(Number);
    const okFrom = new Date(lastAuto.date + 'T00:00:00'); okFrom.setDate(okFrom.getDate() + 1); okFrom.setHours(hh, mm, 0, 0);   // 그 날짜 다음날 예약 시각
    if (lastAuto.at >= okFrom.getTime()) return;
    const date = lastAuto.date; const d = await S.load();
    const n = Object.keys(d.sales[date] || {}).length + Object.keys(d.ads[date] || {}).length + ((d.adrows || {})[date] || []).length;
    delete d.sales[date]; delete d.ads[date]; if (d.adrows && d.adrows[date]) { delete d.adrows[date]; S.bumpAdrows(d.adrows, [date]); }
    await S.save(d); await chrome.storage.local.remove('lastAuto');
    await log(`[자동] ${date} 판매·광고 값 ${n}건을 지웠습니다: 예약 시각(${s.autoTime}) 전인 ${new Date(lastAuto.at).toLocaleString('ko-KR')} 에 받은 덜 잡힌 숫자라서. 예약 시각 이후 자동 수집에서 다시 받습니다`);
  } catch (e) { await log(`[자동] 이른 수집 값 정리 실패: ${e.message}`); }
}
// 재고는 하루 한 번: 주소가 있는데 오늘 재고가 아직 없으면(13시 자동 수집이 꺼져 있거나, 주소를 그 뒤에 넣었거나, 실패) 매시간 점검에서 읽는다 (하루 3번까지)
async function inventoryCatchUp() {
  try {
    if (apiOnlyOn(await getSettings()) && !(await cpReady())) return;
    const s = await getSettings(); if (!s.invUrl && !(await cpReady())) return; const h = new Date().getHours(); if (h < 9 || h > 22) return;
    if (rtRunning || autoRunning || job.running) return;
    const t = RT.todayIso(); const d = await S.loadLight(); if ((d.inventory || {})[t]) return;
    const { invTry = {} } = await chrome.storage.local.get('invTry'); const n = invTry.date === t ? invTry.n : 0; if (n >= 3) return;
    await chrome.storage.local.set({ invTry: { date: t, n: n + 1 } });
    await log(`[재고] 오늘 재고를 아직 안 읽어서 지금 읽습니다 (${n + 1}/3)`);
    autoRunning = true; try { await inventoryRun(); } finally { autoRunning = false; }
  } catch (e) { await log(`[재고] 점검 실패: ${e.message}`); }
}
// ---- 경쟁사: 원할 때(버튼) 스토어의 전체 상품 리뷰 수·가격을 기록 (자동 수집 없음, 쪽 사이 쉬어 가며) ----
let compRunning = false;
async function collectCompetitor(c, s) {
  const { tab, close } = await openWorkTab(c.url, s);
  try {
    await sleep(Math.min(s.waitSeconds, 8) * 1000);
    const bad = await ensureInjectable(tab.id, s); if (bad) throw new Error(`화면을 열지 못했습니다: ${bad}`);
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'productCards', maxPages: 60 }).catch((e) => ({ ok: false, error: e.message }));
    // 다음 쪽이 새 주소로 열리는 화면: 그 주소로 이동해 이어 읽는다 (최대 60쪽, 쪽 사이 2~4초 쉼)
    const seenUrls = new Set([c.url]);
    for (let i = 0; r?.ok && r.nextHref && i < 59 && !seenUrls.has(r.nextHref); i++) {
      seenUrls.add(r.nextHref); await sleep(2000 + Math.random() * 2000);
      await chrome.tabs.update(tab.id, { url: r.nextHref }); await sleep(Math.min(s.waitSeconds, 8) * 1000);
      if (await ensureInjectable(tab.id, s)) break;
      const r2 = await chrome.tabs.sendMessage(tab.id, { type: 'productCards', maxPages: 60 }).catch(() => null);
      if (!r2?.cards?.length) break;
      const have = new Set(r.cards.map((x) => x.pid)); const fresh = r2.cards.filter((x) => !have.has(x.pid)); if (!fresh.length) break;
      r.cards.push(...fresh); r.pages += r2.pages; r.nextHref = r2.nextHref; if (r2.notes?.length) r.notes.push(...r2.notes);
    }
    if (!r?.ok || !r.cards?.length) throw new Error(`상품을 찾지 못했습니다 (${r?.error || `제목: ${r?.title || '?'}, 주소: ${String(r?.url || c.url).slice(0, 120)}`})`);
    const d = await S.load(); const date = RT.todayIso(); const n = COMP.setCompetitorSnapshot(d, c.id, date, r.cards); await S.save(d);
    const noRev = r.cards.filter((x) => x.reviews == null).length, noPrice = r.cards.filter((x) => x.price == null).length;
    await log(`[경쟁사] ${c.name}: 상품 ${n}개 기록 (${r.pages}쪽${r.notes?.length ? ' · ' + r.notes.join(', ') : ''}${noRev ? ` · 리뷰 수 못 읽음 ${noRev}개` : ''}${noPrice ? ` · 가격 못 읽음 ${noPrice}개` : ''})${noRev > n / 2 ? ` — 예: ${(r.sample || []).join(' / ')}` : ''}`);
    return { ok: true, saved: n };
  } finally { await close(); }
}
async function competitorRun(manual = false, onlyId = null) {
  if (apiOnlyOn(await getSettings())) return { ok: false, error: API_ONLY_MSG };
  if (compRunning) return { ok: false, error: '경쟁사를 읽는 중입니다' };
  compRunning = true;
  try {
    const s = await getSettings(); const d = await S.loadLight(); const today = RT.todayIso(); let done = 0, saved = 0; const errs = [];
    for (const c of d.competitors || []) {
      if (onlyId && c.id !== onlyId) continue;
      if (!manual && d.compSnaps?.[c.id]?.[today]) continue;
      if (done) await sleep(5000 + Math.random() * 10000);   // 스토어 사이 5~15초 쉼
      try { const x = await collectCompetitor(c, s); saved += x.saved || 0; done++; } catch (e) { errs.push(`${c.name}: ${e.message}`); await log(`[경쟁사] ${c.name} 실패: ${e.message}`); }
    }
    return { ok: !errs.length, done, saved, error: errs.join(' / ') };
  } finally { compRunning = false; }
}
// ---- 지식재산권 신고: 쿠팡 판매자 지원센터 웹폼 읽기·채우기·제출 (사용자 브라우저에서, 로그인된 상태 그대로) ----
// 웹폼 안에서 돌 함수들 (그 페이지에 넣어 실행)
function ipReadFormInPage() {
  return (async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const findForm = () => document.querySelector('form#new_request') || document.querySelector('form.request-form') || [...document.querySelectorAll('form')].find((f) => /requests/.test(f.getAttribute('action') || ''));
    let form = null; for (let i = 0; i < 20 && !(form = findForm()); i++) await sleep(500);
    const login = !!document.querySelector('input[type="password"]') || /signin|sign_in|login|access\//i.test(location.href);
    if (!form) return { ok: false, login, url: location.href, title: document.title };
    const clean = (t) => String(t || '').replace(/\s+/g, ' ').replace(/\s*\*\s*$/, '').trim();
    const wrapOf = (el) => el.closest('.form-field, [data-garden-id="forms.field"], .field, fieldset');
    const labelOf = (el) => { const w = wrapOf(el); const l = (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)) || w?.querySelector('label, legend'); return clean(l?.innerText || el.getAttribute('aria-label') || ''); };
    const flatTagger = (arr, pre = '') => { const out = []; for (const x of arr || []) { const lab = (pre ? pre + ' :: ' : '') + clean(x.label); if (x.options) out.push(...flatTagger(x.options, lab)); else if (x.value) out.push({ value: x.value, label: lab }); } return out; };
    const fields = []; const seen = new Set();
    for (const el of form.querySelectorAll('input, textarea, select')) {
      const name = el.name || ''; if (!name || seen.has(name) || /authenticity_token|^utf8$/.test(name) || /^(submit|button|reset|image|file)$/.test(el.type)) continue;
      if (el.type === 'hidden' && (/ticket_form_id/.test(name) || form.querySelector(`[name="${CSS.escape(name)}"]:not([type="hidden"])`))) continue;   // 체크 칸 옆 같은 이름의 숨은 칸(값 0)은 건너뜀
      seen.add(name);
      const w = wrapOf(el); let type = el.tagName === 'TEXTAREA' ? 'textarea' : el.tagName === 'SELECT' ? 'select' : (el.type || 'text'); let options = [];
      if (type === 'select') options = [...el.options].filter((o) => o.value).map((o) => ({ value: o.value, label: clean(o.textContent) }));
      if (type === 'hidden') {
        const tg = el.getAttribute('data-tagger'); if (tg) { try { options = flatTagger(JSON.parse(tg)); } catch { /* 무시 */ } }
        if (w?.querySelector('a.nesty-input')) type = 'nesty'; else if (w?.querySelector('[role="combobox"]')) type = 'combobox'; else if (!options.length) continue;
      }
      if (type === 'combobox' && !options.length) { const cb = w.querySelector('[role="combobox"]'); try { cb.click(); await sleep(400); options = [...document.querySelectorAll('[role="option"]')].map((o) => ({ value: clean(o.getAttribute('data-value') || o.innerText), label: clean(o.innerText) })).filter((o) => o.label); cb.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); document.body.click(); await sleep(200); } catch { /* 무시 */ } }
      fields.push({ key: name, name, label: labelOf(el) || name, type, required: !!(w?.classList.contains('required') || el.required || el.getAttribute('aria-required') === 'true' || /\*\s*$/.test(w?.querySelector('label')?.innerText || '')), options, hidden: w ? getComputedStyle(w).display === 'none' : false, hint: clean(w?.querySelector('.hint, [id$="_hint"], small, p')?.innerText || '').slice(0, 200) });
    }
    if (form.querySelector('input[type="file"]')) fields.push({ key: '__attach', name: '__attach', label: '첨부 파일', type: 'file', required: false, options: [] });
    return { ok: true, url: location.href, title: document.title, fields };
  })();
}
function ipFillFormInPage(values, files, submit) {
  return (async () => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const findForm = () => document.querySelector('form#new_request') || document.querySelector('form.request-form') || [...document.querySelectorAll('form')].find((f) => /requests/.test(f.getAttribute('action') || ''));
    let form = null; for (let i = 0; i < 20 && !(form = findForm()); i++) await sleep(500);
    if (!form) return { ok: false, error: /signin|login|access\//i.test(location.href) || document.querySelector('input[type="password"]') ? '쿠팡 판매자 지원센터에 로그인이 필요합니다' : '웹폼을 찾지 못했습니다' };
    const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
    const setVal = (el, v) => { const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v); for (const t of ['input', 'change', 'blur']) el.dispatchEvent(new Event(t, { bubbles: true })); };
    const done = [], errs = [];
    for (const f of values) {
      const el = (f.type === 'checkbox' && form.querySelector(`input[type="checkbox"][name="${CSS.escape(f.name)}"]`)) || form.querySelector(`[name="${CSS.escape(f.name)}"]:not([type="hidden"])`) || form.querySelector(`[name="${CSS.escape(f.name)}"]`); if (!el) { errs.push(`${f.label}: 칸이 없음`); continue; }
      const w = el.closest('.form-field, [data-garden-id="forms.field"], .field, fieldset');
      const opt = (f.options || []).find((o) => o.label === f.value || o.value === f.value) || (f.options || []).find((o) => o.label.split('::').pop().trim() === String(f.value).trim());
      try {
        if (f.type === 'select') setVal(el, opt ? opt.value : f.value);
        else if (f.type === 'nesty') {
          const a = w?.querySelector('a.nesty-input'); const want = clean(opt ? opt.label.split('::').pop() : f.value); let ok = false;
          if (a) { a.click(); await sleep(350); const li = [...document.querySelectorAll('.nesty-panel li, #nesty-panel li, .nesty-panel [role="option"]')].find((x) => clean(x.innerText) === want); if (li) { li.click(); ok = true; } else document.body.click(); }
          if (!ok) { setVal(el, opt ? opt.value : f.value); if (a && opt) a.textContent = want; }
        } else if (f.type === 'combobox') {
          const cb = w?.querySelector('[role="combobox"]'); const want = clean(opt ? opt.label : f.value); cb.click(); await sleep(400);
          const o = [...document.querySelectorAll('[role="option"]')].find((x) => clean(x.innerText) === want); if (o) o.click(); else { errs.push(`${f.label}: '${want}' 항목이 없음`); document.body.click(); }
        } else if (f.type === 'checkbox') { const want = /^(1|true|예|네|체크|동의|yes|on|v|o)$/i.test(String(f.value).trim()); if (el.checked !== want) el.click(); }
        else {
          setVal(el, f.value);
          const ed = w?.querySelector('[contenteditable="true"]'); if (ed) { ed.innerHTML = String(f.value).split('\n').map((l) => `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;') || '<br>'}</p>`).join(''); ed.dispatchEvent(new Event('input', { bubbles: true })); }
        }
        done.push(f.label);
      } catch (e) { errs.push(`${f.label}: ${e.message}`); }
      await sleep(300);   // 고른 값에 따라 아래 칸이 새로 나타나는 웹폼
    }
    if (files?.length) {
      const inp = form.querySelector('input[type="file"]');
      if (!inp) errs.push('첨부 칸이 없음');
      else for (const fl of files) {
        try { const b = await (await fetch(fl.dataUrl)).blob(); const dt = new DataTransfer(); dt.items.add(new File([b], fl.name, { type: fl.type || b.type })); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true })); }
        catch (e) { errs.push(`첨부 '${fl.name}': ${e.message}`); continue; }
        for (let i = 0; i < 40; i++) { await sleep(500); const busy = document.querySelector('.upload-item[aria-busy="true"], .upload-progress:not([hidden]), [data-upload-status="uploading"], .upload-pending'); if (!busy && i >= 2) break; }
        done.push(`첨부 ${fl.name}`);
      }
    }
    if (submit) {
      if (errs.length) return { ok: false, done, errs, submitted: false, error: '채우지 못한 칸이 있어 제출하지 않았습니다' };
      const btn = form.querySelector('input[type="submit"], button[type="submit"]'); if (!btn) return { ok: false, done, errs, submitted: false, error: '제출 버튼을 찾지 못했습니다' };
      setTimeout(() => btn.click(), 300); return { ok: true, done, errs, submitted: true };
    }
    return { ok: true, done, errs, submitted: false };
  })();
}
async function waitTabLoaded(tabId, ms = 30000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const t = await chrome.tabs.get(tabId).catch(() => null); if (!t) return false; if (t.status === 'complete') return true; await sleep(400); } return false; }
async function ipReadForm() {
  if (apiOnlyOn(await getSettings())) return { ok: false, error: API_ONLY_MSG + ' — 웹폼에 직접 붙여 넣을 글은 미리보기에서 복사하세요' };
  if (!(await chrome.permissions.contains({ origins: [IPR.IP_ORIGIN] }))) return { ok: false, error: '판매자 지원센터 사이트 접근 허용이 필요합니다', needPermission: true };
  const tab = await chrome.tabs.create({ url: IPR.IP_FORM_URL, active: false });
  try {
    await waitTabLoaded(tab.id); await sleep(1500);
    const [x] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: ipReadFormInPage }).catch((e) => { throw new Error(/error page/i.test(e.message) ? '판매자 지원센터 사이트를 열지 못했습니다 (인터넷 연결을 확인하세요)' : e.message); });
    const r = x?.result; if (!r?.ok) return { ok: false, error: r?.login ? '쿠팡 판매자 지원센터에 로그인이 필요합니다 (그 사이트를 열어 로그인한 뒤 다시)' : `웹폼을 찾지 못했습니다 (${r?.title || ''} ${r?.url || ''})` };
    const d = await S.load(); d.ipForm = { url: IPR.IP_FORM_URL, readAt: new Date().toISOString().slice(0, 16), fields: r.fields }; await S.save(d);
    await log(`[지재권] 웹폼 칸 ${r.fields.length}개를 읽었습니다: ${r.fields.map((f) => `${f.label}(${f.type}${f.options?.length ? ' ' + f.options.length + '개 항목' : ''})`).join(', ').slice(0, 600)}`);
    return { ok: true, fields: r.fields.length };
  } catch (e) { return { ok: false, error: e.message }; } finally { chrome.tabs.remove(tab.id).catch(() => {}); }
}
let ipRunning = false;
// 신고: 대상마다 웹폼을 새 탭으로 열어 채우고(제출까지 또는 채우기만), 기록을 남긴다
async function ipFile({ templateId, targets, submit, force = false }) {
  if (apiOnlyOn(await getSettings())) return { ok: false, error: API_ONLY_MSG + ' — 웹폼에 직접 붙여 넣을 글은 미리보기에서 복사하세요' };
  if (ipRunning) return { ok: false, error: '신고를 진행 중입니다' };
  if (!(await chrome.permissions.contains({ origins: [IPR.IP_ORIGIN] }))) return { ok: false, error: '판매자 지원센터 사이트 접근 허용이 필요합니다', needPermission: true };
  ipRunning = true; const results = [];
  try {
    const d0 = await S.load(); const tpl = (d0.ipTemplates || []).find((t) => t.id === templateId); if (!tpl) return { ok: false, error: '템플릿이 없습니다' };
    if (!d0.ipForm?.fields?.length) return { ok: false, error: "먼저 '웹폼 칸 읽기' 를 해 주세요" };
    const store = await chrome.storage.local.get((tpl.files || []).map((f) => 'ipfile:' + f.id)); const files = (tpl.files || []).map((f) => store['ipfile:' + f.id]).filter(Boolean);
    for (const [i, target] of targets.entries()) {
      const dup = IPR.alreadyReported(d0.ipHistory, templateId, target); if (dup && !force) { results.push({ target, status: 'skipped', note: `이미 ${dup.at.slice(0, 10)} 신고함` }); continue; }
      if (i) await sleep(5000 + Math.random() * 5000);   // 신고 사이 5~10초
      const values = IPR.formValues(d0.ipForm, tpl, target, RT.todayIso());
      const tab = await chrome.tabs.create({ url: IPR.IP_FORM_URL, active: true }); let rec = { at: new Date().toISOString(), templateId, templateName: tpl.name, target, status: 'error', ticket: '', error: '' };
      try {
        await waitTabLoaded(tab.id); await sleep(1500);
        const [x] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: 'MAIN', func: ipFillFormInPage, args: [values, files, !!submit] }).catch((e) => { throw new Error(/error page/i.test(e.message) ? '판매자 지원센터 사이트를 열지 못했습니다' : e.message); });
        const r = x?.result || { ok: false, error: '웹폼에서 결과를 받지 못했습니다' };
        if (!r.ok) { rec.error = [r.error, ...(r.errs || [])].filter(Boolean).join(' / '); }
        else if (!submit) { rec.status = 'filled'; rec.error = (r.errs || []).join(' / '); }
        else {
          // 제출 뒤 접수 번호 (주소가 /requests/12345 로 바뀜)
          let ticket = ''; for (let k = 0; k < 60 && !ticket; k++) { await sleep(500); const t = await chrome.tabs.get(tab.id).catch(() => null); const m = t?.url?.match(/\/requests\/(\d+)/); if (m) ticket = m[1]; }
          rec.status = ticket ? 'submitted' : 'unknown'; rec.ticket = ticket; if (!ticket) rec.error = '제출을 눌렀지만 접수 번호를 확인하지 못했습니다 (탭을 확인하세요)';
        }
      } catch (e) { rec.error = e.message; }
      if (rec.status === 'submitted') chrome.tabs.remove(tab.id).catch(() => {});
      const d = await S.load(); d.ipHistory = [...(d.ipHistory || []), rec].slice(-2000); await S.save(d); d0.ipHistory = d.ipHistory;
      await log(`[지재권] ${tpl.name} · ${target.url} → ${rec.status === 'submitted' ? `접수 ${rec.ticket}` : rec.status === 'filled' ? '채움(제출은 직접)' : rec.status}${rec.error ? ' · ' + rec.error : ''}`);
      results.push({ target, status: rec.status, ticket: rec.ticket, note: rec.error });
      if (rec.status === 'error' || rec.status === 'unknown') break;   // 하나라도 안 되면 멈춤 (같은 문제로 여러 건 잘못 나가지 않게)
    }
    return { ok: true, results };
  } finally { ipRunning = false; }
}
async function hourlyCheck() {
  try { const s0 = await getSettings(); if (s0.realtimeEnabled && (!await chrome.alarms.get('realtime').catch(() => null) || !await chrome.alarms.get('rt-watch').catch(() => null))) { await scheduleRealtime(); await log('[실시간] 매 정시 알람이 없어져 있어 다시 만들었습니다'); } } catch { /* 무시 */ }
  await purgeEarlyYesterday();
  await excelAutoCheck();
  const s = await getSettings();
  // 실시간 광고 추가 시각 (예: '21' 또는 '20,23'): 매시간 실시간을 꺼 두었어도 그 시각에 한 번만 오늘 광고를 받는다
  try {
    const hrs = String(s.rtExtraHours || '').split(/[,\s]+/).map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 23); const h = new Date().getHours();
    if (hrs.includes(h) && new Date().getMinutes() >= 10) await rtExtraRun(h, true);   // 그 시각 알람을 놓쳤을 때(PC 잠자기 등)만 대신
    if (hrs.length && !(await chrome.alarms.getAll()).some((a) => a.name.startsWith('rt-extra-'))) await scheduleRtExtra();
  } catch (e) { await log(`[실시간] 추가 시각 실패: ${e.message}`); }
  if (!s.autoEnabled) return;
  const { lastAuto } = await chrome.storage.local.get('lastAuto');
  const y = yesterdayIso();
  const [hh, mm] = s.autoTime.split(':').map(Number); const now = new Date();
  const past = now.getHours() * 60 + now.getMinutes() >= hh * 60 + mm;
  // 오늘 아직 한 번도 안 돌았을 때만 (PC 가 13시에 꺼져 있던 날). 돌았다가 실패한 날은 다시 하지 않는다 — 하루 한 번
  if (past && !(lastAuto && lastAuto.date >= y) && !autoRunning) {
    await log(`[자동] 매시간 점검: ${s.autoTime} 예약 실행이 안 되어 있어 지금 실행합니다`);
    await runAuto();
    return;
  }
  // 로그인 미리 확인은 하지 않는다 (쿠팡 화면은 하루 한 번, 예약 시각 수집 때만 연다)
}
let lastLoginWarnAt = 0;
async function checkLogin(s) {
  if (apiOnlyOn(s)) return;
  for (const [kind, url0] of [['sales', s.salesUrl], ['ads', s.adsUrl]]) {
    const url = url0.replace(/\{date\}/g, yesterdayIso());
    let tab = null;
    try {
      tab = await chrome.tabs.create({ url, active: false });
      await sleep(10000); await inject(tab.id);
      let p = await chrome.tabs.sendMessage(tab.id, { type: 'pageInfo' }).catch(() => null);
      if (p?.hasLogin) { const li = await ensureLoggedIn(tab.id, url, s); if (li.ok) { p = { hasLogin: false }; await log(`[로그인] ${kind === 'sales' ? '판매자센터' : '광고센터'} 세션이 풀려 있어 미리 로그인했습니다`); } }
      if (p?.hasLogin && Date.now() - lastLoginWarnAt > 6 * 3600 * 1000) {
        lastLoginWarnAt = Date.now();
        await log(`[로그인] ${kind === 'sales' ? '판매자센터' : '광고센터'} 로그인이 풀려 있습니다. ${s.autoTime} 전에 로그인해 주세요`);
        notify(`쿠팡 ${kind === 'sales' ? '판매자센터' : '광고센터'} 로그인이 풀려 있습니다. ${s.autoTime} 자동 수집 전에 로그인해 주세요.`);
      }
    } catch { /* 무시 */ } finally { if (tab) await chrome.tabs.remove(tab.id).catch(() => {}); }
  }
}

// 주소가 도메인만 저장돼 있으면(예: https://advertising.coupang.com/) 기본 주소로 되돌린다
async function fixUrls() {
  const s = await getSettings(); const out = {};
  const bare = (u) => /^https?:\/\/[^/]+\/?$/.test(String(u || '').trim());
  if (bare(s.adsUrl) || !s.adsUrl) out.adsUrl = DEFAULTS.adsUrl;
  if (bare(s.salesUrl) || !s.salesUrl) out.salesUrl = DEFAULTS.salesUrl;
  if (Object.keys(out).length) { await chrome.storage.sync.set(out); await log(`[설정] 주소가 도메인만 있어 기본값으로 되돌렸습니다: ${Object.entries(out).map(([k, v]) => `${k}=${v}`).join(', ')}`); }
}

chrome.runtime.onInstalled.addListener((d) => { tick(d.reason === 'install' ? 'install' : 'update'); if (d.reason === 'install') chrome.storage.local.set({ installedAt: Date.now() }); fixUrls(); scheduleAlarm(); scheduleRealtime(); scheduleUpdateAlarms(); purgeEarlyYesterday(); if (d.reason === 'install') chrome.tabs.create({ url: chrome.runtime.getURL('app.html') }); if (d.reason === 'update') { chrome.storage.local.set({ justUpdatedTo: chrome.runtime.getManifest().version }); chrome.storage.local.get('reopenAppAfterUpdate').then((r) => { if (r.reopenAppAfterUpdate) { chrome.storage.local.remove('reopenAppAfterUpdate'); chrome.tabs.create({ url: chrome.runtime.getURL('app.html' + r.reopenAppAfterUpdate) }); } }); } });
async function scheduleUpdateAlarms() {
  await chrome.alarms.create('update-remote', { periodInMinutes: 60 });    // 새 버전 있는지
  await chrome.alarms.create('update-disk', { periodInMinutes: 1 });       // 업데이트.bat 이 파일을 바꿨는지
  checkRemote(true);
}
// 앱 안 업데이트가 잠깐 꺼 둔 다른 확장을 다시 켠다 (업데이트 도중 새로고침돼 앱이 못 켠 경우 대비)
async function resumePausedExts() {
  try {
    const { pausedForUpdate } = await chrome.storage.local.get('pausedForUpdate'); if (!pausedForUpdate) return;
    if (Date.now() - (pausedForUpdate.at || 0) < 180000) return;   // 앱이 지금 업데이트 중이면(3분 안) 건드리지 않는다 — 앱이 끝나면 직접 켠다
    for (const id of pausedForUpdate.ids || []) { try { await chrome.management.setEnabled(id, true); } catch { /* 무시 */ } }
    await chrome.storage.local.remove('pausedForUpdate'); await log(`[업데이트] 잠깐 꺼 두었던 확장 ${(pausedForUpdate.ids || []).length}개를 다시 켰습니다`);
  } catch { /* 무시 */ }
}
setTimeout(resumePausedExts, 5000);
chrome.runtime.onStartup.addListener(() => { tick('startup'); fixUrls(); scheduleAlarm(); scheduleRealtime(); scheduleUpdateAlarms(); purgeEarlyYesterday(); flushQueue(); chrome.alarms.create('catchup', { delayInMinutes: 2 }); });

// 크롬이 꺼져 있어서 정해진 시각을 놓쳤으면, 켜진 뒤 한 번 따라잡는다.
async function catchUp() {
  if (apiOnlyOn(await getSettings())) return;
  const s = await getSettings();
  if (!s.autoEnabled) return;
  const { lastAuto } = await chrome.storage.local.get('lastAuto');
  const y = yesterdayIso();
  if (lastAuto && lastAuto.date >= y) return;          // 이미 어제 것을 받았다
  const [hh, mm] = s.autoTime.split(':').map(Number);
  const now = new Date();
  if (now.getHours() * 60 + now.getMinutes() < hh * 60 + mm) return;   // 아직 그 시각 전이면 알람에 맡긴다
  await log(`[자동] 놓친 ${y} 수집을 지금 따라잡습니다`);
  await runAuto();
}
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'sync' && ch.apiOnly) { scheduleRealtime(); syncContentScripts(); } if (area === 'sync' && (ch.autoEnabled || ch.autoTime)) scheduleAlarm(); if (area === 'sync' && (ch.realtimeEnabled || ch.realtimeFrom || ch.realtimeTo || ch.rtExtraHours)) scheduleRealtime(); });
async function retryAuto() {
  const s = await getSettings(); const { autoRetry } = await chrome.storage.local.get('autoRetry');
  if (apiOnlyOn(s)) {   // API 전용 모드: 광고 보고서만 다시
    if (!reportExempt(s) || !autoRetry || autoRetry.date !== yesterdayIso() || !(autoRetry.kinds || []).includes('report') || autoRunning) return;
    await log(`[자동] 광고 보고서 다시 받기 (${autoRetry.count}/${RETRY_MAX})`); autoRunning = true;
    try { const r = await reportInApiOnly(s, { retry: true }); const { lastAuto } = await chrome.storage.local.get('lastAuto'); if (lastAuto && r) await chrome.storage.local.set({ lastAuto: { ...lastAuto, reportOk: !!r.ok && !r.empty } }); } finally { autoRunning = false; }
    return;
  }
  if (!autoRetry || autoRetry.date !== yesterdayIso()) return;
  await log(`[자동] 다시 시도 (${autoRetry.count}/${RETRY_MAX}): ${autoRetry.kinds.map((k) => KIND_NAME[k]).join('·')}`);
  await runAuto(undefined, autoRetry.kinds);
}
// 확장이 깨어 있던 시각 기록 (최근 3일치). '13시에 왜 안 했나' 를 가리는 근거: 그 시각 전후로 기록이 없으면 크롬이 꺼져 있었거나 PC 가 잠들어 있던 것
async function tick(kind) {
  try {
    const { ticks = [] } = await chrome.storage.local.get('ticks'); const now = Date.now();
    ticks.push([now, kind]); const keep = ticks.filter(([t]) => now - t < 3 * 86400000).slice(-200);
    await chrome.storage.local.set({ ticks: keep });
  } catch { /* 무시 */ }
}
chrome.alarms.onAlarm.addListener((a) => { tick(a.name); resumePausedExts(); });
chrome.alarms.onAlarm.addListener((a) => { if (a.name.startsWith('rt-extra-')) { rtExtraRun(Number(a.name.split('-').pop()), a.name.startsWith('rt-extra-again-')); return; } if (a.name === 'daily') { log('[자동] 예약 시각이 되어 수집을 시작합니다').then(() => runAuto()); } else if (a.name === 'hourly') hourlyCheck().finally(() => inventoryCatchUp()); else if (a.name === 'retry-auto') retryAuto(); else if (a.name === 'catchup') catchUp(); else if (a.name === 'update-remote') checkRemote(true); else if (a.name === 'update-disk') reloadIfFilesChanged(); else if (a.name === 'realtime') realtimeRun(false); else if (a.name === 'realtime-retry') realtimeRun(false, true); else if (a.name === 'rt-watch') rtWatch(); });
// ---- 판매 리포트 다운로드 감지: 팝업 ① 이 다운로드를 누른 뒤(또는 사용자가 직접 받은 뒤) 파일을 다시 받아 저장한다.
const handled = new Set();
const looksLikeReport = (item) => /(판매|sales|report|리포트)/i.test(item.filename || '') || /(report|sales|excel|download)/i.test(item.finalUrl || item.url || '');
chrome.downloads.onChanged.addListener(async (delta) => {
  if (delta.state?.current !== 'complete' || handled.has(delta.id)) return;
  const [item] = await chrome.downloads.search({ id: delta.id }); if (!item) return;
  let ext = (item.filename || '').toLowerCase().match(/\.(xlsx|xls|csv)$/)?.[1];
  const fromCoupang = /coupang\.com/.test(item.finalUrl || item.url || '') || /coupang\.com/.test(item.referrer || '');
  const expected = Date.now() < expectUntil; // ① 을 누른 직후 2분 안의 엑셀은 이름과 상관없이 리포트로 본다
  // 다른 확장이 다운로드 이름을 바꿔(무작위 글자, 확장자 없음) 저장해도, 기다리던 쿠팡 파일이면 내용을 보고 판단한다
  if (!ext && expected && fromCoupang && !/\.[a-z0-9]{2,5}$/i.test(item.filename || '')) ext = 'unknown';
  if (!ext || !(expected || (fromCoupang && looksLikeReport(item)))) return;
  handled.add(delta.id);
  if (!expected && apiOnlyOn(await getSettings())) {   // 사장님이 직접 받은 파일: 쿠팡에 다시 접속해 읽지 않는다 → 데이터 화면에서 올리도록 안내만
    await log(`[다운로드] 쿠팡 파일을 받으셨습니다 (${(item.filename || '').split(/[\\/]/).pop()}). API 전용 모드라 자동으로 읽지 않습니다 → 데이터 → 판매 리포트 / 광고 보고서 파일 올리기로 넣어 주세요`);
    notify('받은 쿠팡 파일은 광고계산기 데이터 화면의 "파일 올리기"로 넣어 주세요 (API 전용 모드라 자동으로 읽지 않습니다).');
    return;
  }
  const url = item.finalUrl || item.url;
  if (!/^https?:/.test(url)) {
    // 훅이 blob 내용을 이미 받아 처리 중이거나 방금 저장했으면 여기서는 아무것도 하지 않는다
    await sleep(2500);
    if (blobPending || Date.now() - lastReportSavedAt < 60000) return;
    await log(`[다운로드] 파일을 자동으로 읽을 수 없는 방식(blob)입니다. 장부 보기 → 리포트 파일 올리기 로 올려 주세요: ${item.filename}`); notify('리포트를 자동으로 읽지 못했습니다. 장부 보기 → 리포트 파일 올리기 로 방금 받은 파일을 올려 주세요.'); settle({ ok: false, error: 'blob 다운로드는 자동으로 읽을 수 없습니다. 파일을 직접 올려 주세요' }); return; }
  try {
    const r = await fetch(url, { credentials: 'include' }); if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const buf = await r.arrayBuffer(); let name = item.filename.split(/[\\/]/).pop();
    if (ext === 'unknown') { const b = new Uint8Array(buf.slice(0, 2)); name = `report_${expectDate || ''}.${b[0] === 0x50 && b[1] === 0x4b ? 'xlsx' : 'csv'}`; }
    // 사장님이 직접 받은 파일(자동 수집이 기다리던 파일이 아님): 날짜는 받은 화면 주소에서만, 모르면 저장하지 않음 ('어제' 로 짐작하면 엉뚱한 날에 들어감)
    const hint = expected ? expectDate : dateFromUrl(item.referrer || '') || dateFromUrl(url);
    const res = await importAnyFile(buf, name, hint, { strict: !expected });
    expectDate = null;
    const label = res.kind === 'ads' ? '광고' : '판매';
    await log(`[다운로드] ${name} → ${res.date} ${label} ${res.saved}건 ${res.realtime ? '읽음 (오늘 실시간 ROAS 용 — 장부에는 넣지 않음)' : '저장'}`);
    if (!reportWaiter) notify(`${res.date} ${label} 데이터 ${res.saved}건 저장 완료` + (res.unmapped ? ` · 캠페인/마진 미입력 옵션 ${res.unmapped}개` : ''));
    settle({ ok: true, saved: res.saved, date: res.date, kind: res.kind });
  } catch (e) {
    await log(`[다운로드] 자동 저장 실패: ${e.message}`);
    if (!reportWaiter) notify('리포트 자동 저장에 실패했습니다. 장부 보기 → 리포트 파일 올리기 로 방금 받은 파일을 올려 주세요.');
    settle({ ok: false, error: e.message });
  }
});
// 알림 실패(아이콘을 못 읽음 — 업데이트로 파일을 바꾸는 중이거나 폴더를 옮긴 때 등)는 무시한다. 프로미스 거절이 '오류' 로 쌓이지 않게 catch
// (예전에 다운로드 이름을 다시 제안하던 onDeterminingFilename 은 뺐다: 다른 확장(CocoCut 등)이 이기면 소용이 없고,
//  크롬이 확장 카드에 '파일 이름을 지정하지 못했습니다' 경고를 띄워 고장으로 보였다. 앱 안 업데이트는 그 확장들을 잠깐 끄고 받는다)
function notify(message) { try { const p = chrome.notifications.create({ type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon128.png'), title: '쿠팡 광고계산기', message }); if (p && p.catch) p.catch(() => {}); } catch { /* 무시 */ } }

const SCREEN_JOBS = new Set(['collectRange', 'collectDate', 'collectReport', 'collectReportRange', 'campaignOptions', 'registerExcludes', 'testUrl', 'competitorNow', 'realtimeNow']);
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    if (SCREEN_JOBS.has(msg.type) && apiOnlyOn(await getSettings()) && !(['collectReport', 'collectReportRange'].includes(msg.type) && reportExempt(await getSettings()))) { sendResponse(msg.type === 'collectRange' ? { ok: false, error: API_ONLY_MSG } : { ok: false, error: API_ONLY_MSG, results: {} }); return; }
    if (msg.type === 'downloadBlob') {
      sendResponse({ ok: true });
      const key = `${msg.size || 0}|${String(msg.data || '').slice(0, 64)}`;
      if (Date.now() < expectUntil && msg.data) {
        if (recentBlobs.has(key) && Date.now() - recentBlobs.get(key) < 90000) return;   // 같은 파일이 createObjectURL 과 클릭에서 두 번 오면 한 번만
        recentBlobs.set(key, Date.now()); blobPending = true;
        try {
          const bin = atob(msg.data); const buf = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
          const isZip = buf[0] === 0x50 && buf[1] === 0x4b;
          if (!isZip && !/csv|text/.test(msg.type || '') && !/\.csv$/i.test(msg.name || '')) { blobPending = false; return; }   // 엑셀/CSV 가 아니면 무시
          let name = msg.name || `report_${expectDate || ''}.${isZip ? 'xlsx' : 'csv'}`; if (!/\.(xlsx|xls|csv)$/i.test(name)) name += isZip ? '.xlsx' : '.csv';
          const res = await importAnyFile(buf.buffer, name, expectDate); expectDate = null;
          if (res.empty) { await log(`[다운로드] ${name} 은 제목 줄만 있고 데이터가 0줄입니다 (쿠팡이 아직 그 날을 집계하기 전이거나 광고가 없던 기간)`); settle({ ok: true, saved: 0, empty: true, date: res.date, kind: res.kind }); return; }
          await log(`[다운로드] ${msg.how} 로 받은 ${name} (${Math.round(buf.length / 1024)}KB) → ${res.date} ${res.kind === 'ads' ? '광고' : res.kind === 'adreport' ? '광고 보고서' : '판매'} ${res.saved}${res.kind === 'adreport' ? '행' : '건'} 저장`);
          lastReportSavedAt = Date.now(); settle({ ok: true, saved: res.saved, date: res.date, kind: res.kind });
        } catch (e) {
          let peek = '';
          try { const { parseXlsx } = await import('./lib/xlsx.js'); const sheets = await parseXlsx(buf.buffer); peek = sheets.slice(0, 2).map((sh) => `${sh.name}(${sh.rows.length}행): ${sh.rows.slice(0, 3).map((r) => r.slice(0, 8).map((v) => String(v ?? '').slice(0, 14)).join(' | ')).join(' ‖ ')}`).join(' // '); } catch (e2) { peek = `엑셀로 못 읽음: ${e2.message}`; }
          await log(`[다운로드] blob 파일 저장 실패: ${e.message} — 파일 ${msg.name || ''} ${Math.round((msg.size || 0) / 1024)}KB 내용: ${peek.slice(0, 500)}`); settle({ ok: false, error: e.message });
        }
        finally { blobPending = false; }
      } else if (msg.data && msg.how !== 'createObjectURL') await log(`[다운로드] 기다리는 중이 아닐 때 blob 파일이 잡혔습니다 (무시): ${msg.name || ''} ${Math.round((msg.size || 0) / 1024)}KB`);
    }
    else if (msg.type === 'downloadUrl') { sendResponse({ ok: true }); if (msg.url && Date.now() < expectUntil) await fetchAndImport(msg.url, msg.how || '', sender?.tab?.url || sender?.url); else await log(`[다운로드] 기다리는 중이 아닐 때 새 창 주소가 잡혔습니다 (무시): ${String(msg.url || '').slice(0, 100)}`); }
    else if (msg.type === 'expectReport') { expectUntil = Date.now() + 120000; expectDate = msg.date || null; sendResponse({ ok: true }); }
    else if (msg.type === 'inventoryNow') { if (rtRunning || autoRunning || job.running) sendResponse({ ok: false, error: '다른 수집 중입니다. 끝난 뒤 다시 누르세요' }); else { autoRunning = true; try { sendResponse(await inventoryRun(true)); } finally { autoRunning = false; } } }
    else if (msg.type === 'rtBackfill') { sendResponse(await rtBackfill()); }
    else if (msg.type === 'realtimeNow') { sendResponse(await realtimeRun(true)); }
    else if (msg.type === 'cpApiSave') { const { cpApi: cur = {} } = await chrome.storage.local.get('cpApi'); const nx = { vendorId: String(msg.vendorId || '').trim().toUpperCase(), accessKey: String(msg.accessKey || '').trim() || cur.accessKey || '', secretKey: String(msg.secretKey || '').trim() || cur.secretKey || '' }; await chrome.storage.local.set({ cpApi: nx }); await log(`[Open API] 키 저장 (업체코드 ${nx.vendorId}, Access Key …${nx.accessKey.slice(-4)})`); sendResponse({ ok: CP.credsOk(nx) }); }
    else if (msg.type === 'cpOrdersSync') { sendResponse(await cpOrdersSync({ days: msg.days || 30 })); }
    else if (msg.type === 'cpPriceSync') { sendResponse(await cpPriceSync()); }
    else if (msg.type === 'cpApiClear') { await chrome.storage.local.remove(['cpApi', 'cpApiLast']); await log('[Open API] 저장된 키를 지웠습니다'); sendResponse({ ok: true }); }
    else if (msg.type === 'cpApiStatus') { const { cpApi = {}, cpApiLast = null } = await chrome.storage.local.get(['cpApi', 'cpApiLast']); sendResponse({ vendorId: cpApi.vendorId || '', accessTail: cpApi.accessKey ? cpApi.accessKey.slice(-4) : '', hasSecret: !!cpApi.secretKey, ok: CP.credsOk(cpApi), perm: await chrome.permissions.contains({ origins: [CP.CP_ORIGIN] }).catch(() => false), last: cpApiLast }); }
    else if (msg.type === 'cpApiTest') {
      const c = await cpCreds(); if (!c) sendResponse({ ok: false, error: '업체코드(A로 시작) · Access Key · Secret Key 를 모두 넣어 주세요' });
      else if (!(await chrome.permissions.contains({ origins: [CP.CP_ORIGIN] }).catch(() => false))) sendResponse({ ok: false, error: '쿠팡 API 주소 접근이 허용되지 않았습니다' });
      else { try { const j = await CP.cpGet(c, CP.RG_INVENTORY(c.vendorId), {}); const n = (j.data || []).length; await cpNote(true, 'test'); await log(`[Open API] 연결 확인 성공 — 로켓창고 재고 첫 쪽 ${n}개${j.nextToken ? ' (다음 쪽 있음)' : ''}`); sendResponse({ ok: true, first: n, more: !!j.nextToken }); } catch (e) {
        // 어디까지 막혔는지: 일반 상품 API(판매자 API)도 막히면 키 전체(IP 등록 미반영), 상품 API 만 되면 로켓그로스 API 만 막힌 것
        let other = '';
        try { await CP.cpGet(c, CP.SELLER_PRODUCTS, { vendorId: c.vendorId.trim(), maxPerPage: 1 }); other = ' · 진단: 일반 상품 API 는 됩니다 → 키·IP 는 맞고 로켓그로스(RG) API 만 막혀 있습니다'; }
        catch (e2) { other = ` · 진단: 일반 상품 API 도 막힘 (${String(e2.message).slice(0, 80)}) → 윙에 넣은 IP 가 아직 반영되지 않았거나 다른 키입니다`; }
        await cpNote(false, 'test', e.message + other); await log(`[Open API] 연결 확인 실패: ${e.message}${other}`); sendResponse({ ok: false, error: e.message + other }); } }
    }
    else if (msg.type === 'ipReadForm') { sendResponse(await ipReadForm()); }
    else if (msg.type === 'ipFile') { sendResponse(await ipFile(msg)); }
    else if (msg.type === 'competitorNow') { if (rtRunning || autoRunning || job.running) sendResponse({ ok: false, error: '다른 수집 중입니다. 끝난 뒤 다시 누르세요' }); else sendResponse(await competitorRun(true, msg.id || null)); }
    else if (msg.type === 'collectRange') { collectRange(msg.start, msg.end, msg.kinds, msg.onlyMissing); sendResponse({ ok: true }); }
    else if (msg.type === 'jobStatus') sendResponse(job);
    else if (msg.type === 'checkUpdate') { sendResponse({ latest: await checkRemote(true), reloaded: await reloadIfFilesChanged() }); }
    else if (msg.type === 'cancelJob') { job.cancel = true; sendResponse({ ok: true }); }
    else if (msg.type === 'collectDate') { try { const safe = await S.safeEndIso(); if ((msg.date || yesterdayIso()) > safe) throw new Error(`예약 시각 전이라 어제 데이터는 아직 받지 않습니다 (숫자가 덜 잡혀 있음). 예약 시각 이후에 자동으로 받습니다`); sendResponse(await collectKind(msg.kind, msg.date)); } catch (e) { sendResponse({ ok: false, error: e.message }); } }
    else if (msg.type === 'runAuto') { const safe = await S.safeEndIso(); if ((msg.date || yesterdayIso()) > safe) sendResponse([{ ok: false, error: `예약 시각 전이라 어제 데이터는 아직 받지 않습니다 (숫자가 덜 잡혀 있음). 예약 시각 이후에 자동으로 받습니다` }]); else sendResponse(await runAuto(msg.date)); }
    else if (msg.type === 'saveLogin') { const enc = msg.pw ? btoa(unescape(encodeURIComponent(msg.pw))) : ''; await chrome.storage.local.set({ loginId: String(msg.id || '').trim(), loginPw: enc, autoLogin: !!msg.enabled }); await log(`[로그인] 자동 로그인 ${msg.enabled ? '켬' : '끔'}${msg.id ? ` (${String(msg.id).slice(0, 3)}***)` : ''}`); sendResponse({ ok: true }); }
    else if (msg.type === 'clearLogin') { await chrome.storage.local.remove(['loginId', 'loginPw', 'autoLogin']); await log('[로그인] 저장된 로그인 정보를 지웠습니다'); sendResponse({ ok: true }); }
    else if (msg.type === 'loginStatus') { const { loginId = '', loginPw = '', autoLogin = false } = await chrome.storage.local.get(['loginId', 'loginPw', 'autoLogin']); sendResponse({ id: loginId, hasPw: !!loginPw, enabled: autoLogin }); }
    else if (msg.type === 'campaignOptions') { try { sendResponse(await fetchCampaignOptions(msg.campaigns || [])); } catch (e) { sendResponse({ ok: false, error: e.message }); } }
    else if (msg.type === 'registerExcludes') { sendResponse(await registerExcludes(msg.campaign, msg.keywords || [], !!msg.dryRun)); }
    else if (msg.type === 'excelFill') { try { sendResponse(await excelFill({ to: msg.to || null, reason: '직접 누름' })); } catch (e) { sendResponse({ ok: false, error: e.message }); } }
    else if (msg.type === 'autoBackup') { await autoBackup('직접 누름'); const { lastBackup = null } = await chrome.storage.local.get('lastBackup'); sendResponse({ ok: !!lastBackup, lastBackup }); }
    else if (msg.type === 'collectReportRange') { try { sendResponse(await collectReportRange(msg.from, msg.to)); } catch (e) { sendResponse({ ok: false, error: e.message }); } }
    else if (msg.type === 'collectReport') { try { const safe = await S.safeEndIso(); if ((msg.date || yesterdayIso()) > safe) throw new Error(`예약 시각 전이라 어제 보고서는 아직 받지 않습니다. 예약 시각 이후에 자동으로 받습니다`); sendResponse(await collectReport(msg.date)); } catch (e) { sendResponse({ ok: false, error: e.message }); } }
    else if (msg.type === 'testUrl') { try { sendResponse(await testUrl(msg.kind)); } catch (e) { sendResponse({ ok: false, error: e.message }); } }
    else if (msg.type === 'nudgeAuto') { sendResponse({ ok: true }); tick('app'); if (!autoRunning) hourlyCheck(); }
    else if (msg.type === 'autoStatus') {
      const s = await getSettings(); const al = await chrome.alarms.get('daily').catch(() => null);
      const { lastAuto = null } = await chrome.storage.local.get('lastAuto');
      const y = yesterdayIso(); const doneToday = !!(lastAuto && lastAuto.date >= y && lastAuto.ok);
      const { ticks = [], installedAt = null, autoRetry = null } = await chrome.storage.local.get(['ticks', 'installedAt', 'autoRetry']);
      sendResponse({ hostAccess: await hostAccess(), enabled: s.autoEnabled, time: s.autoTime, nextAt: al?.scheduledTime || null, lastAuto, doneToday, yesterday: y, running: autoRunning, ticks: ticks.slice(-80), installedAt, autoRetry });
    }
    else if (msg.type === 'syncServer') { await syncServer(msg.kind, msg.date, msg.records); sendResponse({ ok: true }); }
    else { console.log('[cc] unknown message', JSON.stringify(msg)); sendResponse({ ok: false }); }
  })().catch((e) => { console.log('[cc] handler error', String(e && e.stack || e)); try { sendResponse({ ok: false, error: e.message }); } catch { /* 무시 */ } });
  return true;
});
