import * as S from './lib/store.js';
import { normalizeSales, normalizeAds, yesterdayIso } from './lib/parse.js';
import { updateStatus, reloadIfFilesChanged } from './lib/update.js';
const SALES_URL = 'https://wing.coupang.com/tenants/business-insight/sales-analysis?start_date={date}&end_date={date}';

const $ = (s) => document.querySelector(s);
const msg = (t, cls = '') => { $('#msg').textContent = t; $('#msg').className = 'msg ' + cls; };

async function activeTab() { const forced = new URLSearchParams(location.search).get('tab'); if (forced) return chrome.tabs.get(Number(forced)); const [t] = await chrome.tabs.query({ active: true, currentWindow: true }); return t; }

// 확장 프로그램을 새로고침하면 이미 열려 있던 탭에는 읽기 스크립트가 없다 → 응답이 없으면 직접 주입한다.
async function ensureContentScript(tab) {
  try { const r = await chrome.tabs.sendMessage(tab.id, { type: 'pageInfo' }); if (r) return true; } catch { /* 주입 필요 */ }
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ['content.js'] });
    await new Promise((r) => setTimeout(r, 300));
    const r = await chrome.tabs.sendMessage(tab.id, { type: 'pageInfo' }); return !!r;
  } catch (e) { console.warn('content script inject failed', e); return false; }
}
function dateFromUrl(url) {
  try { const q = new URL(url).searchParams; const s = q.get('start_date') || q.get('startDate'), e = q.get('end_date') || q.get('endDate');
    if (s && /^20\d{2}-\d{2}-\d{2}$/.test(s) && (!e || s === e)) return s; } catch { /* 무시 */ }
  return null;
}

async function readActive(kind) {
  const tab = await activeTab();
  let ids = [0];
  try { const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id }); if (frames) ids = frames.map((f) => f.frameId); } catch { /* 권한 없음 */ }
  let best = null, tables = [];
  for (const frameId of ids) {
    try {
      const r = await chrome.tabs.sendMessage(tab.id, { type: kind === 'ads' ? 'readAll' : 'read', kind }, { frameId });
      if (r) { tables = tables.concat(r.tables || []); if (r.error) tables.push({ kind: 'error', headers: [r.error.slice(0, 200)], rows: 0 }); for (const e of r.errors || []) tables.push({ kind: 'reader-error', headers: [e.slice(0, 200)], rows: 0 }); if (r.ok && (!best || r.records.length > best.records.length)) best = r; }
    } catch { /* 이 프레임엔 content script 가 없음 */ }
  }
  return { best, tables, tab };
}

async function saveKind(kind) {
  try { await saveKindInner(kind); }
  catch (e) { console.error(e); msg(`저장 중 오류: ${e && e.message ? e.message : e}. 아래 '진단 정보 복사'를 눌러 내용을 보내 주세요.`, 'err'); $('#detail').textContent = (e && e.stack ? e.stack : String(e)) + '\n\n' + $('#detail').textContent; }
}
async function saveKindInner(kind) {
  const label = kind === 'sales' ? '판매' : '광고';
  msg('표를 읽는 중…');
  const tab0 = await activeTab();
  if (!tab0?.url?.includes('coupang.com')) { msg('쿠팡 판매자센터/광고센터 화면에서 눌러 주세요. (현재: ' + (tab0?.url || '') + ')', 'err'); return; }
  if (!(await ensureContentScript(tab0))) { msg('이 탭을 새로고침(F5)한 뒤 다시 눌러 주세요.', 'err'); return; }
  const { best, tables, tab } = await readActive(kind);
  $('#detail').textContent = tables.length ? tables.map((t) => `[${t.kind}] ${t.rows}행: ${t.headers.join(' | ')}`).join('\n') : '표를 찾지 못했습니다. 쿠팡 페이지에서 눌러 주세요.\n' + (tab?.url || '');
  if (!tab?.url?.includes('coupang.com')) { msg('쿠팡 판매자센터/광고센터 화면에서 눌러 주세요.', 'err'); return; }
  if (!best && kind === 'sales') {
    // 판매분석 옵션목록은 표가 아니라 카드 형태 → '엑셀 다운로드 → 상품별 판매 리포트' 를 대신 눌러 준다.
    let info = null; try { info = await chrome.tabs.sendMessage(tab.id, { type: 'pageInfo' }); } catch { /* 무시 */ }
    if (info?.hasExcelDownload) {
      msg('엑셀 다운로드 → 상품별 판매 리포트 를 누르는 중…');
      await chrome.runtime.sendMessage({ type: 'expectReport', date: $('#date').value || dateFromUrl(tab.url) || null });
      let r = null; try { r = await chrome.tabs.sendMessage(tab.id, { type: 'clickDownloadReport' }); } catch { /* 무시 */ }
      if (r?.ok) { msg('리포트를 다운로드했습니다. 잠시 후 자동으로 저장됩니다. 자동 저장 알림이 안 오면 "📂 리포트 파일 올리기" 로 방금 받은 파일을 올려 주세요.', 'ok'); }
      else {
        msg((r?.reason || '다운로드 버튼을 찾지 못했습니다') + '. 지금 화면에서 직접 엑셀 다운로드 → 상품별 판매 리포트 를 눌러 주세요. 2분 안에 받으면 자동으로 저장됩니다. (안 되면 📂 리포트 파일 올리기)', 'err');
        if (r?.diag?.length) $('#detail').textContent = '화면에서 보인 항목:\n' + r.diag.join('\n') + '\n\n' + $('#detail').textContent;
      }
      return;
    }
  }
  if (!best && kind === 'ads') {
    let info = null; try { info = await chrome.tabs.sendMessage(tab.id, { type: 'pageInfo' }); } catch { /* 무시 */ }
    $('#detail').textContent = `페이지 정보: ${JSON.stringify(info)}\n` + $('#detail').textContent;
    if (info?.hasAnyDownload) {
      msg('캠페인 표를 못 읽어 다운로드 버튼을 눌러 봅니다…');
      await chrome.runtime.sendMessage({ type: 'expectReport', date: $('#date').value || dateFromUrl(tab.url) || null });
      let r = null; try { r = await chrome.tabs.sendMessage(tab.id, { type: 'clickAnyDownload' }); } catch { /* 무시 */ }
      if (r?.ok) { msg(`다운로드를 눌렀습니다 (${r.clicked}). 엑셀이 받아지면 자동 저장됩니다. 안 되면 "장부 보기 → 붙여넣기로 저장" 을 써 주세요.`, 'ok'); return; }
    }
    msg('광고 캠페인 표를 못 읽었습니다. 대안 1) 광고센터 왼쪽 메뉴 "광고보고서" 에서 어제 기간의 캠페인 보고서를 엑셀로 받으면 자동 저장됩니다. 대안 2) 캠페인 표를 드래그 복사해 "장부 보기 → 광고 입력 → 붙여넣기로 저장". 아래 "진단 정보 복사" 를 보내 주시면 화면에 맞춰 드립니다.', 'err');
    await chrome.runtime.sendMessage({ type: 'expectReport', date: $('#date').value || dateFromUrl(tab.url) || null });
    return;
  }
  if (!best) { msg(`${label} 표를 찾지 못했습니다. 표가 보이는 화면인지 확인하세요. (아래 '찾은 표 보기')`, 'err'); return; }
  const date = $('#date').value || best.date || dateFromUrl(tab.url) || yesterdayIso();
  const rows = kind === 'sales' ? normalizeSales(best.records, date) : normalizeAds(best.records, date);
  if (!rows.length && kind === 'sales') {
    // 판매분석은 카드 목록이라 표로 못 읽는다 → 리포트 다운로드로
    let info = null; try { info = await chrome.tabs.sendMessage(tab.id, { type: 'pageInfo' }); } catch { /* 무시 */ }
    if (info?.hasExcelDownload) {
      msg('엑셀 다운로드 → 상품별 판매 리포트 를 누르는 중…');
      await chrome.runtime.sendMessage({ type: 'expectReport', date });
      let r = null; try { r = await chrome.tabs.sendMessage(tab.id, { type: 'clickDownloadReport' }); } catch { /* 무시 */ }
      if (r?.ok) msg(`${date} 리포트를 다운로드했습니다. 잠시 후 자동으로 저장됩니다 (알림 확인). 안 되면 "📂 리포트 파일 올리기".`, 'ok');
      else msg((r?.reason || '다운로드 버튼을 찾지 못했습니다') + '. 직접 엑셀 다운로드 → 상품별 판매 리포트 를 눌러 주세요. 2분 안에 받으면 자동 저장됩니다.', 'err');
      return;
    }
  }
  if (!rows.length) { msg(`${label} 표는 찾았지만 인식된 행이 없습니다. 아래 '찾은 표 보기' 의 헤더를 알려주세요.`, 'err'); return; }
  const d = await S.load();
  const n = kind === 'sales' ? S.upsertSales(d, rows) : S.upsertAds(d, rows);
  await S.save(d);
  const missing = kind === 'sales' ? S.unmappedOptionIds(d).length : 0;
  const legacyDates = Object.keys(d.legacy || {}).filter((x) => Object.keys(d.legacy[x] || {}).length).sort(); const cutoff = legacyDates[legacyDates.length - 1];
  const cutoffNote = cutoff && date <= cutoff ? ` · 주의: ${cutoff} 까지는 엑셀 확정 구간이라 장부에는 엑셀 값이 표시됩니다 (저장은 됐음)` : '';
  const pageNote = best.pages > 1 ? ` (${best.pages}페이지 합침)` : ''; const extra = (best.notes?.length ? ` · ${best.notes.join(', ')}` : '') + cutoffNote;
  const zero = kind === 'ads' ? rows.filter((r) => !r.impressions && !r.clicks).length : 0;
  msg(`${date} ${label} 데이터 ${n}건 저장 완료${pageNote}` + (missing ? ` · 캠페인/마진이 비어 있는 옵션 ${missing}개 → '장부 보기' 에서 채워 주세요` : '') + (zero === rows.length && rows.length ? ' · 노출수·클릭수가 비어 있습니다. 광고센터 "지표 설정" 에서 노출수/클릭수/클릭률/전환율/판매수를 켜 주세요' : '') + extra, 'ok');
  $('#detail').textContent = `읽은 머리글: ${(best.headers || []).join(' | ')}\n` + $('#detail').textContent;
  if (kind === 'sales' && rows.some((r) => r.date === date)) chrome.runtime.sendMessage({ type: 'syncServer', kind, date, records: best.records }).catch(() => {});
  if (kind === 'ads') chrome.runtime.sendMessage({ type: 'syncServer', kind, date, records: best.records }).catch(() => {});
}

$('#diag').onclick = async () => {
  const lines = [`version ${chrome.runtime.getManifest().version}`, `time ${new Date().toISOString()}`];
  try {
    const tab = await activeTab(); lines.push(`tab ${tab?.id} ${tab?.url}`);
    let info = null; try { info = await chrome.tabs.sendMessage(tab.id, { type: 'pageInfo' }); } catch (e) { lines.push('content script: 응답 없음 (' + e.message + ')'); }
    if (info) lines.push('pageInfo ' + JSON.stringify(info));
    try { const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id }); for (const f of frames || []) { let ok = false; try { ok = !!(await chrome.tabs.sendMessage(tab.id, { type: 'pageInfo' }, { frameId: f.frameId })); } catch { /* 없음 */ } lines.push(`frame ${f.frameId} ${ok ? 'script OK' : 'script 없음'} ${(f.url || '').slice(0, 140)}`); } } catch (e) { lines.push('frames: ' + e.message); }
    try { const st = await chrome.tabs.sendMessage(tab.id, { type: 'structure' }); lines.push('structure ' + JSON.stringify(st)); } catch (e) { lines.push('structure: ' + e.message); }
    try { const r = await chrome.tabs.sendMessage(tab.id, { type: 'read', kind: 'ads' }); lines.push('tables ' + JSON.stringify((r?.tables || []).slice(0, 8))); lines.push('date ' + r?.date); } catch (e) { lines.push('read: ' + e.message); }
  } catch (e) { lines.push('tab: ' + e.message); }
  try { const d = await S.loadLight(); const ds = S.dates(d); lines.push(`data ${ds[0]} ~ ${ds[ds.length - 1]} days=${ds.length} options=${d.options.length} salesDays=${Object.keys(d.sales).length} adsDays=${Object.keys(d.ads).length} legacyDays=${Object.keys(d.legacy || {}).length} expenses=${(d.expenses || []).length}`); lines.push(`storage bytes ${await new Promise((r) => chrome.storage.local.getBytesInUse(null, r))}`); } catch (e) { lines.push('storage: ' + e.message); }
  try { const { logs = [] } = await chrome.storage.local.get('logs'); lines.push('logs:\n' + logs.slice(-8).join('\n')); } catch { /* 무시 */ }
  const text = lines.join('\n'); $('#detail').textContent = text;
  try { await navigator.clipboard.writeText(text); msg('진단 정보를 복사했습니다. 붙여넣기(Ctrl+V)로 보내 주세요.', 'ok'); } catch { msg('아래 진단 정보를 캡처해서 보내 주세요.', 'ok'); }
  document.querySelector('details').open = true;
};
$('#send-sales').onclick = () => saveKind('sales');
$('#send-ads').onclick = () => saveKind('ads');
chrome.storage.sync.get({ apiOnly: true }).then(({ apiOnly }) => {
  if (apiOnly === false) return;
  for (const id of ['#send-sales', '#send-ads']) { const b = $(id); b.disabled = true; b.style.opacity = '0.45'; b.title = 'API 전용 모드라 쿠팡 화면을 읽지 않습니다'; }
  const n = document.createElement('div'); n.className = 'hint'; n.style.cssText = 'background:#eef6ff;border:1px solid #c7dbf7;border-radius:8px;padding:6px 8px;color:#1c4f8f'; n.textContent = '🛡 API 전용 모드: 쿠팡 화면을 읽지 않습니다. 쿠팡에서 직접 받은 파일은 아래 "리포트 파일 올리기"로 넣어 주세요.'; $('#send-sales').before(n);
}).catch(() => {});
// 광고계산기 화면은 데이터가 커서 탭 하나가 수백 MB 를 쓴다 → 이미 열린 탭이 있으면 그 탭으로 가고, 남는 탭은 닫는다 (여러 개 쌓이면 크롬이 확장을 멈춘다)
async function openApp(hash = '') {
  const base = chrome.runtime.getURL('app.html'); const url = base + hash;
  const tabs = await chrome.tabs.query({ url: base + '*' }).catch(() => []);
  if (tabs.length) {
    const [keep, ...extra] = tabs; if (extra.length) await chrome.tabs.remove(extra.map((t) => t.id)).catch(() => {});
    await chrome.tabs.update(keep.id, { active: true, ...(hash ? { url } : {}) }); await chrome.windows.update(keep.windowId, { focused: true }).catch(() => {});
  } else await chrome.tabs.create({ url });
  window.close();
}
$('#open-app').onclick = () => openApp();
$('#open-import').onclick = () => openApp('#import');

$('#date-yday').onclick = () => { $('#date').value = yesterdayIso(); };
$('#goto-sales').onclick = async (e) => {
  e.preventDefault(); const date = $('#date').value || yesterdayIso();
  const { salesUrl } = await chrome.storage.sync.get({ salesUrl: SALES_URL });
  const url = (salesUrl.includes('{date}') ? salesUrl : SALES_URL).replace(/\{date\}/g, date);
  const tab = await activeTab();
  if (tab?.url?.includes('coupang.com')) chrome.tabs.update(tab.id, { url }); else chrome.tabs.create({ url });
  msg(`${date} 판매분석 화면을 여는 중… 화면이 뜨면 ① 을 누르세요.`);
};
$('#open-range').onclick = () => openApp('#range');

async function showUpdate() {
  if (await reloadIfFilesChanged()) return;
  const u = await updateStatus();
  if (!u.hasUpdate) return;
  $('#upd').style.display = 'block';
  $('#upd').innerHTML = `🆕 새 버전 <b>v${u.latest}</b> 이 있습니다 (지금 v${u.current}).<br>저장소 폴더의 <b>업데이트.bat</b> 을 더블클릭하면 받아지고, 확장 프로그램은 스스로 새로고침됩니다. <a href="#" id="upd-how">자세히</a>`;
  $('#upd-how').onclick = (e) => { e.preventDefault(); openApp('#update'); };
}
(async () => {
  $('#ver').textContent = 'v' + chrome.runtime.getManifest().version;
  showUpdate();
  const tab = await activeTab(); $('#date').value = dateFromUrl(tab?.url || '') || yesterdayIso();
  const d = await S.loadLight(); const ds = S.dates(d);   // 광고 보고서 줄은 읽지 않는다 (팝업을 열 때마다 수백 MB 를 읽어 확장이 멈추던 원인)
  if (!ds.length) msg('아직 저장된 데이터가 없습니다. ①, ② 를 눌러 시작하세요.');
  else msg(`저장된 데이터: ${ds[0]} ~ ${ds[ds.length - 1]} (${ds.length}일)`);
})();
