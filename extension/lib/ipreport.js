// 지식재산권 신고: 쿠팡 판매자 지원센터 웹폼(지재권 침해 신고)을 사유별 템플릿으로 채우고 제출한다.
// d.ipForm = { url, readAt, fields: [{ key, label, type, name, required, options: [{ value, label }] }] }   (확장이 웹폼을 읽어 만든 칸 목록)
// d.ipTemplates = [{ id, name, values: { 칸key: 글 또는 고를 항목 }, files: [{ id, name, type, size }] }]   (첨부 파일 내용은 chrome.storage.local 'ipfile:<id>')
// d.ipHistory = [{ at, templateId, templateName, target: { url, productId, seller, product, note }, status, ticket, error }]
export const IP_FORM_URL = 'https://sellersupport-help.coupangcorp.com/hc/ko/requests/new?ticket_form_id=900000083223';
export const IP_ORIGIN = 'https://sellersupport-help.coupangcorp.com/*';
export const PLACEHOLDERS = [['상품URL', '침해 상품 주소'], ['상품ID', '주소 속 상품 번호'], ['상품명', '침해 상품 이름'], ['판매자', '침해 판매자 이름'], ['메모', '이번 신고만의 메모'], ['날짜', '오늘 날짜']];

export const productIdOf = (url) => (String(url || '').match(/products\/(\d{5,})/) || String(url || '').match(/^\s*(\d{6,})(?:\s*-\s*\d+)?\s*$/) || [])[1] || '';
// 템플릿 글의 {상품URL} 같은 빈칸을 이번 신고 내용으로 바꾼다 (모르는 빈칸은 그대로)
export function fillText(text, target = {}, today = new Date().toISOString().slice(0, 10)) {
  const v = { 상품URL: target.url || '', 상품ID: target.productId || productIdOf(target.url), 상품명: target.product || '', 판매자: target.seller || '', 메모: target.note || '', 날짜: today };
  return String(text ?? '').replace(/\{([^{}]+)\}/g, (m, k) => (k.trim() in v ? v[k.trim()] : m));
}
// 신고 대상 여러 줄: '주소 [탭/| 판매자 [| 상품명]]' — 한 줄에 하나
export function parseTargets(text) {
  return String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const [first, seller = '', product = '', note = ''] = l.split(/\t|\s*\|\s*/).map((x) => x.trim()); const pid = productIdOf(first);
    const url = /^https?:\/\//i.test(first) || !pid ? first : `https://www.coupang.com/vp/products/${pid}`;   // 상품번호만 넣어도 됨
    return { url, productId: pid, seller, product, note };
  }).filter((t) => t.url);
}
// 같은 사유로 같은 상품을 이미 제출했는지 (최근 90일)
export function alreadyReported(history, templateId, target, days = 90) {
  const since = Date.now() - days * 86400000; const pid = target.productId || productIdOf(target.url);
  return (history || []).find((h) => h.templateId === templateId && h.status === 'submitted' && new Date(h.at).getTime() >= since && ((pid && (h.target?.productId || productIdOf(h.target?.url)) === pid) || h.target?.url === target.url)) || null;
}
// 웹폼의 '설명' 칸과 '제목' 칸 (템플릿 묶음의 본문·제목이 들어갈 곳)
export function mainFields(form) {
  const fs = form?.fields || [];
  const desc = fs.find((f) => /description/.test(f.name)) || fs.find((f) => f.type === 'textarea' && /설명|내용|상세/.test(f.label)) || fs.find((f) => f.type === 'textarea');
  const subj = fs.find((f) => /\[subject\]|^subject$/.test(f.name)) || fs.find((f) => /제목/.test(f.label) && f.type !== 'textarea');
  return { desc: desc?.key || null, subj: subj?.key || null };
}
// 칸 이름으로 찾기: '1) 권리자(신고인)명' ↔ '권리자(신고인)명' (번호·띄어쓰기 무시, 가장 길게 맞는 것)
export const labelKey = (s) => String(s || '').replace(/^\s*(\d+(\s*[-.)]\s*\d*)*\s*[.)]?\s*)+/, '').replace(/\s+/g, '').replace(/\*/g, '').toLowerCase();
export function byLabelValue(template, label) {
  const L = labelKey(label); let best = null;
  for (const [k, v] of Object.entries(template?.byLabel || {})) { const kk = labelKey(k); if (kk && L.includes(kk) && (!best || kk.length > best[0].length)) best = [kk, v]; }
  return best ? best[1] : null;
}
const isOptional = (label) => /선택/.test(String(label || ''));
// 칸에 넣을 템플릿 값: 직접 넣은 값 → 칸 이름으로 정한 값 → 묶음의 본문/제목 → (체크 칸) '선택' 이 아니면 체크
export function templateValue(form, template, key) {
  if (template?.values && key in template.values && template.values[key] != null) return template.values[key];   // 템플릿 저장 때 정한 값 (빈 값·체크 해제 포함)
  const f = (form?.fields || []).find((x) => x.key === key);
  if (f) { const bl = byLabelValue(template, f.label); if (bl != null && bl !== '') return bl; }
  if (f?.type === 'checkbox' && template?.checkRequired) return isOptional(f.label) ? '' : '예';
  const m = mainFields(form); if (key && key === m.desc && template?.body) return template.body; if (key && key === m.subj && template?.subject) return template.subject;
  return template?.values?.[key] ?? '';
}
// 템플릿 묶음 파일(.json): { kind: 'cc-ip-templates', templates: [{ name, subject, body, files: [{ name, type, dataUrl }] }] }
export function parseTemplatePack(text) {
  let j; try { j = JSON.parse(text); } catch { throw new Error('템플릿 묶음 파일이 아닙니다 (JSON 아님)'); }
  if (j?.kind !== 'cc-ip-templates' || !Array.isArray(j.templates)) throw new Error('템플릿 묶음 파일이 아닙니다');
  return j.templates.filter((t) => t && t.name).map((t) => ({ name: String(t.name), subject: String(t.subject || ''), body: String(t.body || ''), values: t.values && typeof t.values === 'object' ? t.values : {}, byLabel: t.byLabel && typeof t.byLabel === 'object' ? t.byLabel : {}, checkRequired: !!t.checkRequired, files: (t.files || []).filter((f) => f && f.name && /^data:/.test(f.dataUrl || '')) }));
}
// 템플릿 → 웹폼에 넣을 값 목록 (칸 순서대로, 빈 값은 뺌). 고르는 칸은 항목 글자 또는 값
export function formValues(form, template, target, today) {
  const out = [];
  for (const f of form?.fields || []) {
    if (f.type === 'file') continue; const raw = templateValue(form, template, f.key); if (raw == null || raw === '') continue;
    const val = f.options?.length ? raw : fillText(raw, target, today);
    out.push({ key: f.key, name: f.name, type: f.type, label: f.label, value: val, options: f.options || [] });
  }
  return out;
}
// 템플릿에서 아직 안 채운 필수 칸
export function missingRequired(form, template) {
  return (form?.fields || []).filter((f) => f.required && f.type !== 'file' && f.type !== 'hidden' && !String(templateValue(form, template, f.key) ?? '').trim()).map((f) => f.label || f.name);
}

// ---- 저작권 폴더: 등록번호(C-2026-001047)로 등록증·복제물 사본·작업 녹화본을 짝지어 상품별 저작권 템플릿 ----
export const CR_KEY_RE = /C-\d{4}-\d{5,7}/i;
export function classifyCopyrightFile(path) {
  const p = String(path || ''); const name = p.split('/').pop();
  if (/\.(mp4|mov|webm|avi|mkv|wmv)$/i.test(name) || /녹화|영상|레이어|screen/i.test(p)) return 'rec';
  if (/복제물|사본/.test(p)) return 'copy';
  if (/등록증/.test(p)) return 'cert';
  return 'other';
}
export function copyrightTitle(name, key) {
  let t = String(name || '').replace(/\.[a-z0-9]{2,5}$/i, ''); const i = t.toUpperCase().indexOf(String(key).toUpperCase());
  if (i >= 0) t = t.slice(i + key.length);
  return t.replace(/^[\s_\-–]+/, '').replace(/\s*(의\s*)?상세\s*페이지\s*$/, '').replace(/\s+/g, ' ').trim();
}
export const fileSig = (f) => `${f.name}|${f.size}|${f.lastModified || 0}`;
// entries: [{ path, name, size, lastModified }] → [{ key, title, cert, copy, recs }]
export function groupCopyrightFiles(entries) {
  const g = {};
  for (const e of entries || []) {
    const m = String(e.name || '').match(CR_KEY_RE); if (!m) continue;
    const key = m[0].toUpperCase(); const kind = classifyCopyrightFile(e.path || e.name); if (kind === 'other') continue;
    const x = (g[key] ||= { key, title: '', cert: null, copy: null, recs: [] });
    if (kind === 'rec') x.recs.push(e);
    else if (!x[kind] || (e.lastModified || 0) > (x[kind].lastModified || 0)) x[kind] = e;   // 같은 번호 파일이 여럿이면 최신
  }
  for (const x of Object.values(g)) x.title = copyrightTitle((x.copy || x.cert || x.recs[0]).name, x.key) || x.key;
  return Object.values(g).sort((a, b) => a.key.localeCompare(b.key));
}
// 저작권 기본 템플릿: 폴더에서 만든 것이 아니고, 권리가 '저작권' 이거나 이름이 '저작권' 으로 시작
export function copyrightBase(templates) {
  const ts = (templates || []).filter((t) => !t.copyright);
  return ts.find((t) => t.name === '저작권 – 상세페이지 도용') || ts.find((t) => Object.entries(t.byLabel || {}).some(([k, v]) => /권리/.test(k) && v === '저작권')) || ts.find((t) => /^저작권/.test(t.name)) || null;
}
// 그룹마다 할 일: new(새 템플릿) / update(파일이 바뀜) / same(그대로) — 등록증·복제물 사본이 없으면 missing
export function copyrightPlan(groups, templates) {
  return (groups || []).map((x) => {
    const t = (templates || []).find((y) => y.copyright?.key === x.key);
    const sigs = { cert: x.cert ? fileSig(x.cert) : '', copy: x.copy ? fileSig(x.copy) : '', recs: x.recs.map(fileSig).sort() };
    const missing = [!x.cert && '저작권등록증', !x.copy && '복제물 사본'].filter(Boolean);
    const same = t && t.copyright.sigs && t.copyright.sigs.cert === sigs.cert && t.copyright.sigs.copy === sigs.copy && JSON.stringify(t.copyright.sigs.recs || []) === JSON.stringify(sigs.recs);
    return { key: x.key, title: x.title, group: x, tplId: t?.id || null, action: !t ? 'new' : same ? 'same' : 'update', missing, sigs };
  });
}
// 여러 템플릿이 같이 쓰는 첨부 파일: 지울 때 다른 템플릿이 쓰는 파일은 남긴다
export function unusedFileIds(templates, ids) { const used = new Set((templates || []).flatMap((t) => (t.files || []).map((f) => f.id))); return (ids || []).filter((id) => !used.has(id)); }
