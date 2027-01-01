// ============================================================================
// MediVault (ملفي الطبي) — Main Application Controller v2.0
// ============================================================================

import {
  dict, SPECIALTY_PRESETS, VITAL_PRESETS, RELATION_OPTIONS, RECORD_TYPES, MED_SLOTS
} from './i18n.js';
import {
  escapeHtml, normalizeSearch, todayLocal, daysUntil, calcAge, calcBMI,
  formatDateDisplay, getMonthShort, uid, sha256, compressImageAdaptive,
  readPdfAsDataUrl, downloadDataOrText, generateICS, parseVitalNumber,
  classifyVitalStatus, renderSparklineSVG, avatarColorClass, shareOrCopy
} from './utils.js';
import { MediVaultStore } from './store.js';

const store = new MediVaultStore();

// UI State
let lang = localStorage.getItem('mv_lang') || 'ar';
let themePref = localStorage.getItem('mv_theme') || 'system';
let fontPref = localStorage.getItem('mv_font') || 'normal';
let activeNav = 'family'; // family | timeline | meds | appts | settings
let currentMemberId = null;
let currentMemberTab = 'records';
let timelineMemberFilter = 'all';
let timelineTypeFilter = 'all';
let memberRecordFilter = 'all';
let medFilter = 'active';
let expandedVitalGroups = new Set();
let deferredInstallPrompt = null;

// Record attachment staging
let pendingAttachments = []; // [{ id, dataUrl, mimeType, sizeKB, name }]
let existingAttachments = []; // loaded on edit [{ id, dataUrl, mimeType, sizeKB, name }]
let removedExistingIds = new Set();

// Viewer state
let viewerItems = [];
let viewerIndex = 0;
let viewerTitle = '';
let imgScale = 1, imgRot = 0, imgTx = 0, imgTy = 0, imgEnhanced = false;
let pinchStartDist = 0, pinchStartScale = 1, dragStart = null, lastTap = 0, swipeStartX = null;

// PIN state
let pinMode = 'unlock'; // unlock | set1 | set2 | remove
let pinBuffer = '';
let pinFirst = '';
let pinUnlocked = false;

// Doctor view state
let currentDoctorMemberId = null;
let doctorShowAll = false;

// Confirm dialog callback
let confirmResolve = null;

// Helpers
const $ = (id) => document.getElementById(id);
const t = (k) => (dict[lang] && dict[lang][k]) || dict.ar[k] || k;
const getMember = (id) => store.data.members.find((m) => m.id === id);
const getTypeMeta = (val) => RECORD_TYPES.find((r) => r.value === val) || RECORD_TYPES[0];
const getRelationLabel = (val) => {
  const found = RELATION_OPTIONS.find((r) => r.value === val);
  return found ? found[lang] : '';
};
const getSlotMeta = (val) => MED_SLOTS.find((s) => s.value === val) || MED_SLOTS[0];
const getFoodLabel = (val) => ({
  any: t('foodAny'), before: t('foodBefore'), after: t('foodAfter'), with: t('foodWith')
}[val] || '');

// ============================================================================
// TOAST & CONFIRM
// ============================================================================
let toastTimer = null;
function showToast(msg, type = 'default', duration = 2400) {
  const wrap = $('toastContainer');
  if (toastTimer) clearTimeout(toastTimer);
  wrap.innerHTML = '';
  const el = document.createElement('div');
  el.className = `toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : type === 'warning' ? 'toast-warning' : ''}`;
  el.textContent = msg;
  wrap.appendChild(el);
  toastTimer = setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.22s';
    setTimeout(() => { if (el.parentNode) el.remove(); }, 240);
  }, duration);
}

function askConfirm(message, title = t('deleteConfirmTitle'), okLabel = t('confirmBtn'), danger = true) {
  return new Promise((resolve) => {
    confirmResolve = resolve;
    $('confirmTitle').textContent = title;
    $('confirmMessage').textContent = message;
    const okBtn = $('confirmOkBtn');
    okBtn.textContent = okLabel;
    okBtn.className = `btn ${danger ? 'btn-danger-solid' : 'btn-primary'}`;
    okBtn.style.flex = '1';
    $('confirmModal').classList.remove('hidden');
  });
}

function resolveConfirm(val) {
  $('confirmModal').classList.add('hidden');
  if (confirmResolve) {
    const fn = confirmResolve;
    confirmResolve = null;
    fn(val);
  }
}

// ============================================================================
// THEME, FONT, LANGUAGE & STATUS
// ============================================================================
function applyTheme() {
  let actual = themePref;
  if (actual === 'system') {
    actual = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  document.documentElement.setAttribute('data-theme', actual);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) metaTheme.setAttribute('content', actual === 'dark' ? '#0B1413' : '#0F766E');
  document.querySelectorAll('#themeSeg .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeVal === themePref);
  });
}

function applyFont() {
  document.documentElement.setAttribute('data-font', fontPref);
  document.querySelectorAll('#fontSeg .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.fontVal === fontPref);
  });
}

function applyLang() {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  document.title = t('appBrandFull');
  document.querySelectorAll('[data-action="toggle-lang"]').forEach((el) => {
    el.textContent = lang === 'ar' ? 'EN' : 'عربي';
  });
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  const backIcon = $('backIcon');
  if (backIcon) backIcon.style.transform = lang === 'ar' ? 'rotate(0deg)' : 'rotate(180deg)';
  populateSelectOptions();
  updateStatusBar();
  renderAll();
}

function populateSelectOptions() {
  const relSel = $('mRelation');
  if (relSel) {
    const prev = relSel.value;
    relSel.innerHTML = `<option value="">--</option>` +
      RELATION_OPTIONS.map((r) => `<option value="${r.value}">${escapeHtml(r[lang])}</option>`).join('');
    if (prev) relSel.value = prev;
  }
  const typeSel = $('rType');
  if (typeSel) {
    const prev = typeSel.value;
    typeSel.innerHTML = RECORD_TYPES.map((r) => `<option value="${r.value}">${r.icon} ${escapeHtml(r[lang])}</option>`).join('');
    if (prev) typeSel.value = prev;
  }
}

function populateMemberSelects(selectedId = '') {
  const opts = store.data.members.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`).join('');
  ['rMember', 'medMember', 'aMember'].forEach((id) => {
    const sel = $(id);
    if (!sel) return;
    sel.innerHTML = opts;
    if (selectedId && store.data.members.some((m) => m.id === selectedId)) {
      sel.value = selectedId;
    }
  });
}

function updateStatusBar() {
  const dot = $('statusDot');
  const text = $('statusText');
  if (store.mode === 'local') {
    dot.className = 'status-dot local';
    text.textContent = t('localMode');
  } else if (store.syncError) {
    dot.className = 'status-dot offline';
    text.textContent = t('syncError');
  } else if (!navigator.onLine) {
    dot.className = 'status-dot offline';
    text.textContent = t('offline');
  } else {
    dot.className = 'status-dot';
    text.textContent = t('online');
  }
}

// ============================================================================
// NAVIGATION & BACK BUTTON MANAGEMENT
// ============================================================================
function showModal(id) {
  $(id).classList.remove('hidden');
  try { history.pushState({ modal: id }, ''); } catch {}
}

function closeModal(id) {
  const el = $(id);
  if (!el || el.classList.contains('hidden')) return;
  el.classList.add('hidden');
}

function openViewer(items, startIdx = 0, title = '') {
  viewerItems = items;
  viewerIndex = Math.max(0, Math.min(items.length - 1, startIdx));
  viewerTitle = title;
  imgEnhanced = false;
  $('vEnhance').classList.remove('active');
  $('viewerModal').classList.remove('hidden');
  renderViewerItem();
  try { history.pushState({ viewer: true }, ''); } catch {}
}

function closeViewer() {
  $('viewerModal').classList.add('hidden');
  viewerItems = [];
}

function getOpenModalIds() {
  const ids = ['confirmModal', 'doctorModal', 'memberModal', 'recordModal', 'medModal', 'vitalModal', 'apptModal', 'resetPwModal', 'joinFamilyModal', 'iosGuideModal'];
  return ids.filter((id) => !$(id).classList.contains('hidden'));
}

// Exposed for Android APK hardware Back button
window.__mvHandleBack = () => {
  if (!$('viewerModal').classList.contains('hidden')) {
    closeViewer();
    return true;
  }
  const openModals = getOpenModalIds();
  if (openModals.length) {
    if (openModals[0] === 'confirmModal') resolveConfirm(false);
    else closeModal(openModals[0]);
    return true;
  }
  if (currentMemberId) {
    goBackFromMember();
    return true;
  }
  if (activeNav !== 'family') {
    switchNav('family');
    return true;
  }
  return false;
};

window.addEventListener('popstate', () => {
  if (!$('viewerModal').classList.contains('hidden')) {
    closeViewer();
    return;
  }
  const openModals = getOpenModalIds();
  if (openModals.length) {
    if (openModals[0] === 'confirmModal') resolveConfirm(false);
    else closeModal(openModals[0]);
    return;
  }
  if (currentMemberId) {
    goBackFromMember();
  }
});

function switchNav(nav) {
  activeNav = nav;
  currentMemberId = null;
  updateViewVisibility();
  renderAll();
  window.scrollTo({ top: 0 });
}

function openMember(id, tab = 'records', highlightRecId = null) {
  if (!getMember(id)) return;
  currentMemberId = id;
  currentMemberTab = tab;
  memberRecordFilter = 'all';
  updateViewVisibility();
  renderMemberView();
  window.scrollTo({ top: 0 });
  try { history.pushState({ member: id }, ''); } catch {}
  if (highlightRecId) {
    setTimeout(() => {
      const card = document.querySelector(`[data-rec-card="${CSS.escape(highlightRecId)}"]`);
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.classList.add('record-highlight');
      }
    }, 120);
  }
}

function goBackFromMember() {
  currentMemberId = null;
  updateViewVisibility();
  renderAll();
}

function updateViewVisibility() {
  const views = ['family', 'timeline', 'meds', 'appts', 'settings', 'member'];
  views.forEach((v) => {
    const el = $(`view-${v}`);
    if (!el) return;
    if (currentMemberId) el.classList.toggle('hidden', v !== 'member');
    else el.classList.toggle('hidden', v !== activeNav);
  });

  document.querySelectorAll('#bottomNav .nav-item').forEach((btn) => {
    btn.classList.toggle('active', !currentMemberId && btn.dataset.nav === activeNav);
  });

  const backBtn = $('backBtn');
  const brandBadge = $('brandBadge');
  const fab = $('fabBtn');
  const headerTitle = $('headerTitle');

  if (currentMemberId) {
    const m = getMember(currentMemberId);
    backBtn.classList.remove('hidden');
    brandBadge.classList.add('hidden');
    headerTitle.textContent = m ? m.name : t('appTitle');
    fab.classList.remove('hidden');
  } else {
    backBtn.classList.add('hidden');
    brandBadge.classList.remove('hidden');
    const titleMap = {
      family: t('appTitle'),
      timeline: t('navTimeline'),
      meds: t('navMeds'),
      appts: t('navAppts'),
      settings: t('navSettings')
    };
    headerTitle.textContent = titleMap[activeNav] || t('appTitle');
    fab.classList.toggle('hidden', activeNav === 'settings');
  }
}

// ============================================================================
// RENDERING
// ============================================================================
function renderAll() {
  updateApptsBadge();
  updateSyncBanners();
  renderInstallBanner();
  if (currentMemberId) {
    renderMemberView();
  } else {
    if (activeNav === 'family') renderHome();
    else if (activeNav === 'timeline') renderTimeline();
    else if (activeNav === 'meds') renderAllMeds();
    else if (activeNav === 'appts') renderAppointments();
    else if (activeNav === 'settings') renderSettings();
  }
}

function updateApptsBadge() {
  const today = todayLocal();
  const count = store.data.appointments.filter((a) => !a.done && a.date >= today).length;
  const badge = $('navApptsBadge');
  if (count > 0) {
    badge.textContent = count > 9 ? '9+' : String(count);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

function updateSyncBanners() {
  const legacyBanner = $('legacyBanner');
  legacyBanner.classList.toggle('hidden', !(store.mode === 'cloud' && store.legacyCount > 0));

  const syncErr = $('syncErrorBanner');
  if (store.syncError === 'permission-denied') {
    syncErr.classList.remove('hidden');
    $('syncErrorText').textContent = lang === 'ar'
      ? 'تنبيه صلاحيات قاعدة البيانات (Firestore Rules): تأكد من تحديث قواعد الأمان للسماح بقراءة وكتابة ملفات العائلة.'
      : 'Firestore permission denied. Please check your Firestore security rules.';
  } else {
    syncErr.classList.add('hidden');
  }
}

function renderInstallBanner() {
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const dismissed = localStorage.getItem('mv_install_dismissed') === '1';
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  const banner = $('installBanner');
  if (isStandalone || dismissed || (!deferredInstallPrompt && !isIos)) {
    banner.classList.add('hidden');
    return;
  }
  banner.classList.remove('hidden');
}

// ---------- VIEW 1: FAMILY HOME ----------
function renderHome() {
  const today = todayLocal();
  const activeMeds = store.data.medications.filter((m) => m.active !== false);
  const upcomingAppts = store.data.appointments.filter((a) => !a.done && a.date >= today);

  $('homeStats').innerHTML = `
    <div class="stat-box"><div class="stat-val tabular">${store.data.members.length}</div><div class="stat-lbl">${escapeHtml(t('statMembers'))}</div></div>
    <div class="stat-box"><div class="stat-val tabular">${store.data.records.length}</div><div class="stat-lbl">${escapeHtml(t('statRecords'))}</div></div>
    <div class="stat-box"><div class="stat-val tabular">${activeMeds.length}</div><div class="stat-lbl">${escapeHtml(t('statMeds'))}</div></div>
    <div class="stat-box"><div class="stat-val tabular">${upcomingAppts.length}</div><div class="stat-lbl">${escapeHtml(t('statAppts'))}</div></div>
  `;

  const rawQ = ($('globalSearch').value || '').trim();
  const q = normalizeSearch(rawQ);
  $('clearGlobalSearch').classList.toggle('hidden', !rawQ);
  const resBox = $('globalSearchResults');

  if (q) {
    const hits = [];
    store.data.members.forEach((m) => {
      if (normalizeSearch(`${m.name} ${m.allergies} ${m.chronic} ${m.surgeries}`).includes(q)) {
        hits.push({ kind: 'member', id: m.id, memberId: m.id, icon: '👤', title: m.name, sub: getRelationLabel(m.relation) || calcAge(m.birthDate, t) });
      }
    });
    store.data.records.forEach((r) => {
      if (normalizeSearch(`${r.specialty} ${r.doctor} ${r.diagnosis} ${r.notes}`).includes(q)) {
        const m = getMember(r.memberId);
        const tm = getTypeMeta(r.type);
        hits.push({
          kind: 'record', id: r.id, memberId: r.memberId, icon: tm.icon,
          title: `${m ? m.name + ' • ' : ''}${r.specialty || tm[lang]}`,
          sub: [r.date, r.doctor, r.diagnosis].filter(Boolean).join(' • ')
        });
      }
    });
    store.data.medications.forEach((med) => {
      if (normalizeSearch(`${med.name} ${med.dosage} ${med.doctor} ${med.notes}`).includes(q)) {
        const m = getMember(med.memberId);
        hits.push({
          kind: 'med', id: med.id, memberId: med.memberId, icon: '💊',
          title: med.name, sub: [m ? m.name : '', med.dosage].filter(Boolean).join(' • ')
        });
      }
    });
    store.data.vitals.forEach((v) => {
      if (normalizeSearch(`${v.name} ${v.value} ${v.notes}`).includes(q)) {
        const m = getMember(v.memberId);
        hits.push({
          kind: 'vital', id: v.id, memberId: v.memberId, icon: '📊',
          title: `${v.name}: ${v.value} ${v.unit || ''}`, sub: [m ? m.name : '', v.date].filter(Boolean).join(' • ')
        });
      }
    });
    store.data.appointments.forEach((a) => {
      if (normalizeSearch(`${a.title} ${a.location} ${a.notes}`).includes(q)) {
        const m = getMember(a.memberId);
        hits.push({
          kind: 'appt', id: a.id, memberId: a.memberId, icon: '📅',
          title: a.title, sub: [m ? m.name : '', a.date, a.time].filter(Boolean).join(' • ')
        });
      }
    });

    resBox.classList.remove('hidden');
    if (!hits.length) {
      resBox.innerHTML = `<div class="form-hint" style="text-align:center;padding:8px;">${escapeHtml(t('searchNoResults'))}</div>`;
    } else {
      resBox.innerHTML = hits.slice(0, 10).map((h) => `
        <button type="button" class="search-hit" data-action="search-jump" data-kind="${h.kind}" data-member="${escapeHtml(h.memberId)}" data-id="${escapeHtml(h.id)}">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;text-align:start;">
            <span style="font-size:1.15rem;">${h.icon}</span>
            <div style="min-width:0;">
              <div class="search-hit-title truncate">${escapeHtml(h.title)}</div>
              <div class="search-hit-sub truncate">${escapeHtml(h.sub)}</div>
            </div>
          </div>
          <span class="form-hint">↩</span>
        </button>
      `).join('');
    }
  } else {
    resBox.classList.add('hidden');
  }

  const list = $('membersList');
  if (!store.data.members.length) {
    list.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">👨‍👩‍👧‍👦</div>
        <h3 class="empty-title">${escapeHtml(t('noMembersTitle'))}</h3>
        <p class="empty-sub">${escapeHtml(t('noMembersSub'))}</p>
        <div class="row-wrap" style="justify-content:center;">
          <button type="button" class="btn btn-primary btn-sm" data-action="open-member-modal">+ ${escapeHtml(t('addMember'))}</button>
          <button type="button" class="btn btn-secondary btn-sm" data-action="load-sample">✨ ${escapeHtml(t('loadSampleData'))}</button>
        </div>
      </div>
    `;
    return;
  }

  list.innerHTML = store.data.members.map((m) => {
    const age = calcAge(m.birthDate, t);
    const rel = getRelationLabel(m.relation);
    const recCount = store.data.records.filter((r) => r.memberId === m.id).length;
    const medCount = store.data.medications.filter((x) => x.memberId === m.id && x.active !== false).length;
    const nextAppt = store.data.appointments.find((a) => a.memberId === m.id && !a.done && a.date >= today);
    const initial = escapeHtml((m.name || '?').trim().charAt(0).toUpperCase());

    return `
      <div class="card card-interactive" data-action="open-member" data-id="${escapeHtml(m.id)}">
        <div class="row-between" style="align-items:flex-start;">
          <div class="row" style="gap:12px;min-width:0;">
            <div class="avatar ${avatarColorClass(m.id || m.name)}">${initial}</div>
            <div style="min-width:0;">
              <div class="row-wrap" style="gap:6px;">
                <h3 style="margin:0;font-size:1rem;font-weight:800;">${escapeHtml(m.name)}</h3>
                ${rel ? `<span class="badge badge-muted">${escapeHtml(rel)}</span>` : ''}
              </div>
              <p class="form-hint" style="margin:3px 0 0;">${escapeHtml([age, `${recCount} ${t('recordsShort')}`, medCount ? `${medCount} ${t('medsShort')}` : ''].filter(Boolean).join(' • '))}</p>
            </div>
          </div>
          <div class="row" style="gap:6px;flex-shrink:0;">
            ${m.bloodType ? `<span class="blood-badge">${escapeHtml(m.bloodType)}</span>` : ''}
            <button type="button" class="icon-btn icon-btn-sm icon-btn-brand" title="${escapeHtml(t('doctorView'))}" data-action="open-doctor" data-id="${escapeHtml(m.id)}">🩺</button>
          </div>
        </div>
        ${m.allergies ? `<div class="alert-strip" style="margin-top:10px;"><span>⚠️</span><span>${escapeHtml(t('allergyLabel'))} ${escapeHtml(m.allergies)}</span></div>` : ''}
        <div class="row-wrap" style="margin-top:8px;">
          ${m.chronic ? `<span class="badge badge-amber">${escapeHtml(t('chronicLabel'))} ${escapeHtml(m.chronic)}</span>` : ''}
          ${nextAppt ? `<span class="badge badge-blue">📅 ${escapeHtml(formatDateDisplay(nextAppt.date, lang))}</span>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

// ---------- VIEW 2: GLOBAL TIMELINE ----------
function renderTimeline() {
  const mFilterEl = $('timelineMemberFilter');
  mFilterEl.innerHTML = [
    `<button type="button" class="chip ${timelineMemberFilter === 'all' ? 'active' : ''}" data-action="tl-member" data-id="all">${escapeHtml(t('allMembers'))}</button>`,
    ...store.data.members.map((m) => `<button type="button" class="chip ${timelineMemberFilter === m.id ? 'active' : ''}" data-action="tl-member" data-id="${escapeHtml(m.id)}">${escapeHtml(m.name)}</button>`)
  ].join('');

  const tFilterEl = $('timelineTypeFilter');
  tFilterEl.innerHTML = [
    `<button type="button" class="chip chip-sm ${timelineTypeFilter === 'all' ? 'active' : ''}" data-action="tl-type" data-id="all">${escapeHtml(t('all'))}</button>`,
    ...RECORD_TYPES.map((r) => `<button type="button" class="chip chip-sm ${timelineTypeFilter === r.value ? 'active' : ''}" data-action="tl-type" data-id="${r.value}">${r.icon} ${escapeHtml(r[lang])}</button>`)
  ].join('');

  const q = normalizeSearch($('timelineSearch').value || '');
  const list = store.data.records
    .filter((r) => timelineMemberFilter === 'all' || r.memberId === timelineMemberFilter)
    .filter((r) => timelineTypeFilter === 'all' || r.type === timelineTypeFilter)
    .filter((r) => !q || normalizeSearch(`${r.specialty} ${r.doctor} ${r.diagnosis} ${r.notes} ${(getMember(r.memberId)?.name) || ''}`).includes(q));

  renderRecordCards($('timelineList'), list, true);
}

function renderRecordCards(container, list, showMemberBadge = false) {
  if (!list.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🗂️</div>
        <h3 class="empty-title">${escapeHtml(t('noRecordsTitle'))}</h3>
        <p class="empty-sub">${escapeHtml(t('noRecordsSub'))}</p>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-record-modal">+ ${escapeHtml(t('addRecord'))}</button>
      </div>
    `;
    return;
  }

  container.innerHTML = list.map((r) => {
    const tm = getTypeMeta(r.type);
    const m = getMember(r.memberId);
    const attCount = Array.isArray(r.attachmentIds) && r.attachmentIds.length ? r.attachmentIds.length : (r.hasAttachment ? 1 : 0);
    return `
      <article class="card record-card" data-rec-card="${escapeHtml(r.id)}">
        <div class="row-between">
          <div class="row-wrap">
            <span class="badge ${tm.badge}">${tm.icon} ${escapeHtml(tm[lang])}</span>
            ${showMemberBadge && m ? `<button type="button" class="badge badge-muted" data-action="open-member" data-id="${escapeHtml(m.id)}">${escapeHtml(m.name)}</button>` : ''}
          </div>
          <span class="form-hint tabular" style="font-weight:700;">${escapeHtml(formatDateDisplay(r.date, lang))}</span>
        </div>
        <div>
          <div class="record-title">${escapeHtml(r.specialty || tm[lang])} ${r.doctor ? `<span class="record-doctor">• ${escapeHtml(r.doctor)}</span>` : ''}</div>
          ${r.diagnosis ? `<div class="record-diag" style="margin-top:3px;">${escapeHtml(r.diagnosis)}</div>` : ''}
        </div>
        ${r.notes ? `<div class="record-notes">${escapeHtml(r.notes)}</div>` : ''}
        <div class="record-footer">
          <div class="row-wrap">
            ${attCount > 0 ? `<button type="button" class="btn btn-soft btn-xs" data-action="view-record-att" data-id="${escapeHtml(r.id)}">🖼️ ${escapeHtml(t('viewImage'))}${attCount > 1 ? ` (${attCount})` : ''}</button>` : ''}
            ${r.cost ? `<span class="badge badge-muted tabular">${escapeHtml(r.cost)}</span>` : ''}
          </div>
          <div class="row" style="gap:6px;">
            <button type="button" class="icon-btn icon-btn-sm" title="${escapeHtml(t('edit'))}" data-action="edit-record" data-id="${escapeHtml(r.id)}">✏️</button>
            <button type="button" class="icon-btn icon-btn-sm icon-btn-danger" title="${escapeHtml(t('delete'))}" data-action="delete-record" data-id="${escapeHtml(r.id)}">🗑️</button>
          </div>
        </div>
      </article>
    `;
  }).join('');
}

// ---------- VIEW 3: MEDICATIONS ----------
function renderAllMeds() {
  const filterRow = $('medFilterRow');
  filterRow.innerHTML = [
    ['active', t('filterActive')],
    ['stopped', t('medStopped')],
    ['all', t('all')]
  ].map(([k, lbl]) => `<button type="button" class="chip chip-sm ${medFilter === k ? 'active' : ''}" data-action="med-filter" data-val="${k}">${escapeHtml(lbl)}</button>`).join('');

  const today = todayLocal();
  const activeMeds = store.data.medications.filter((m) => m.active !== false);
  let totalDoses = 0, takenDoses = 0;
  activeMeds.forEach((med) => {
    const slots = Array.isArray(med.slots) && med.slots.length ? med.slots : ['morning'];
    slots.forEach((s) => {
      totalDoses++;
      if (store.isMedTaken(med.id, s, today)) takenDoses++;
    });
  });

  const progCard = $('medProgressCard');
  if (totalDoses > 0) {
    const pct = Math.round((takenDoses / totalDoses) * 100);
    progCard.classList.remove('hidden');
    progCard.innerHTML = `
      <div style="flex:1;">
        <div class="row-between">
          <strong style="font-size:0.88rem;">${escapeHtml(t('todayProgress'))}</strong>
          <span class="badge badge-green tabular">${takenDoses} / ${totalDoses}</span>
        </div>
        <div class="progress-bar-bg"><div class="progress-bar-fill" style="width:${pct}%;"></div></div>
      </div>
      <div style="font-size:1.35rem;font-weight:800;color:var(--brand-700);" class="tabular">${pct}%</div>
    `;
  } else {
    progCard.classList.add('hidden');
  }

  const filtered = store.data.medications.filter((m) => {
    if (medFilter === 'active') return m.active !== false;
    if (medFilter === 'stopped') return m.active === false;
    return true;
  });
  renderMedCards($('allMedsList'), filtered, true);
}

function renderMedCards(container, list, showMember = false) {
  if (!list.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">💊</div>
        <h3 class="empty-title">${escapeHtml(t('noMedsTitle'))}</h3>
        <p class="empty-sub">${escapeHtml(t('noMedsSub'))}</p>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-med-modal">+ ${escapeHtml(t('addMed'))}</button>
      </div>
    `;
    return;
  }

  const today = todayLocal();
  container.innerHTML = list.map((med) => {
    const isActive = med.active !== false;
    const m = getMember(med.memberId);
    const slots = Array.isArray(med.slots) && med.slots.length ? med.slots : ['morning'];
    const refillDays = med.refillDate ? daysUntil(med.refillDate) : null;
    const refillBadge = refillDays !== null && isActive
      ? (refillDays <= 0 ? `<span class="badge badge-red">⚠️ ${escapeHtml(t('refillDue'))}</span>`
        : refillDays <= 7 ? `<span class="badge badge-amber">⏳ ${escapeHtml(t('refillSoon'))} (${refillDays})</span>` : '')
      : '';

    return `
      <div class="card med-card ${isActive ? '' : 'stopped'}">
        <div class="row-between" style="align-items:flex-start;">
          <div style="min-width:0;">
            <div class="row-wrap">
              <span class="med-name">${escapeHtml(med.name)}</span>
              ${showMember && m ? `<span class="badge badge-muted">${escapeHtml(m.name)}</span>` : ''}
              ${refillBadge}
            </div>
            <div class="med-sub">
              ${escapeHtml([med.dosage, med.foodTiming && med.foodTiming !== 'any' ? getFoodLabel(med.foodTiming) : '', med.doctor].filter(Boolean).join(' • '))}
            </div>
            ${med.notes ? `<div class="form-hint" style="margin-top:4px;">${escapeHtml(med.notes)}</div>` : ''}
          </div>
          <div class="row" style="gap:5px;flex-shrink:0;">
            <button type="button" class="btn btn-xs ${isActive ? 'btn-soft' : 'btn-secondary'}" data-action="toggle-med" data-id="${escapeHtml(med.id)}" data-active="${isActive ? '0' : '1'}">${escapeHtml(isActive ? t('medActive') : t('medStopped'))}</button>
            <button type="button" class="icon-btn icon-btn-sm" data-action="edit-med" data-id="${escapeHtml(med.id)}">✏️</button>
            <button type="button" class="icon-btn icon-btn-sm icon-btn-danger" data-action="delete-med" data-id="${escapeHtml(med.id)}">🗑️</button>
          </div>
        </div>
        ${isActive ? `
          <div class="row-wrap" style="margin-top:10px;padding-top:9px;border-top:1px solid var(--border);gap:7px;">
            ${slots.map((s) => {
              const sm = getSlotMeta(s);
              const checked = store.isMedTaken(med.id, s, today);
              return `
                <button type="button" class="btn btn-xs ${checked ? 'btn-primary' : 'btn-secondary'}" data-action="check-med-slot" data-id="${escapeHtml(med.id)}" data-slot="${s}">
                  <span>${checked ? '✓' : sm.icon}</span>
                  <span>${escapeHtml(sm[lang])}</span>
                </button>
              `;
            }).join('')}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

// ---------- VIEW 4: APPOINTMENTS ----------
function renderAppointments() {
  const today = todayLocal();
  const upcoming = store.data.appointments.filter((a) => !a.done && a.date >= today);
  const past = store.data.appointments.filter((a) => a.done || a.date < today).reverse();

  renderApptList($('upcomingApptsList'), upcoming, true, true);
  $('pastApptsHeading').classList.toggle('hidden', past.length === 0);
  renderApptList($('pastApptsList'), past, true, false);
}

function renderApptList(container, list, showMember = false, showEmpty = true) {
  if (!list.length) {
    if (!showEmpty) { container.innerHTML = ''; return; }
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📅</div>
        <h3 class="empty-title">${escapeHtml(t('noApptsTitle'))}</h3>
        <p class="empty-sub">${escapeHtml(t('noApptsSub'))}</p>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-appt-modal">+ ${escapeHtml(t('addAppt'))}</button>
      </div>
    `;
    return;
  }

  const today = todayLocal();
  container.innerHTML = list.map((a) => {
    const m = getMember(a.memberId);
    const dayNum = a.date ? a.date.slice(8, 10) : '--';
    const mon = a.date ? getMonthShort(a.date, lang) : '';
    const dLeft = daysUntil(a.date);
    const isPast = a.done || (dLeft !== null && dLeft < 0);
    const relTag = a.done
      ? `<span class="badge badge-green">✓ ${escapeHtml(t('apptDone'))}</span>`
      : dLeft === 0 ? `<span class="badge badge-red">${escapeHtml(t('todayLabel'))}</span>`
        : dLeft === 1 ? `<span class="badge badge-amber">${escapeHtml(t('tomorrowLabel'))}</span>` : '';

    return `
      <div class="card appt-card">
        <div class="appt-date-box ${isPast ? 'past' : ''}">
          <span class="appt-date-day tabular">${escapeHtml(dayNum)}</span>
          <span class="appt-date-mon">${escapeHtml(mon)}</span>
        </div>
        <div style="flex:1;min-width:0;">
          <div class="row-wrap" style="justify-content:space-between;">
            <strong style="font-size:0.92rem;${a.done ? 'text-decoration:line-through;color:var(--text-muted);' : ''}">${escapeHtml(a.title)}</strong>
            ${relTag}
          </div>
          <div class="form-hint" style="margin-top:2px;">
            ${escapeHtml([showMember && m ? m.name : '', a.time, a.location].filter(Boolean).join(' • '))}
          </div>
          ${a.notes ? `<div class="form-hint" style="margin-top:4px;color:var(--text-secondary);">${escapeHtml(a.notes)}</div>` : ''}
          <div class="row-wrap" style="margin-top:9px;">
            <button type="button" class="btn btn-xs ${a.done ? 'btn-secondary' : 'btn-soft'}" data-action="toggle-appt" data-id="${escapeHtml(a.id)}">${a.done ? '↩' : '✓'} ${escapeHtml(a.done ? t('apptPending') : t('apptDone'))}</button>
            <button type="button" class="btn btn-xs btn-secondary" data-action="ics-appt" data-id="${escapeHtml(a.id)}">📆 ${escapeHtml(t('addToCalendar'))}</button>
            <button type="button" class="btn btn-xs btn-secondary" data-action="convert-appt" data-id="${escapeHtml(a.id)}">📄 ${escapeHtml(t('convertToRecord'))}</button>
            <button type="button" class="icon-btn icon-btn-sm" data-action="edit-appt" data-id="${escapeHtml(a.id)}">✏️</button>
            <button type="button" class="icon-btn icon-btn-sm icon-btn-danger" data-action="delete-appt" data-id="${escapeHtml(a.id)}">🗑️</button>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

// ---------- VIEW 5: SETTINGS ----------
function renderSettings() {
  const isLocal = store.mode === 'local';
  $('settingsUserLabel').textContent = isLocal
    ? t('localUser')
    : (store.user ? (store.user.displayName ? `${store.user.displayName} (${store.user.email})` : store.user.email) : '--');
  $('settingsModeBadge').textContent = isLocal ? 'Offline IDB' : 'Cloud Sync';
  $('settingsModeBadge').className = `badge ${isLocal ? 'badge-blue' : 'badge-green'}`;

  $('familySpaceBlock').classList.toggle('hidden', isLocal);
  if (!isLocal && store.familyId) {
    $('familyCodeDisplay').textContent = store.familyId;
    const isJoinedOther = store.user && store.familyId !== store.user.uid;
    $('resetOwnFamilyBtn').classList.toggle('hidden', !isJoinedOther);
  }

  const hasPin = Boolean(localStorage.getItem('mv_pin_hash'));
  $('pinStatusLabel').textContent = hasPin ? t('pinLockEnabled') : t('pinLockDisabled');
  $('togglePinBtn').textContent = hasPin ? t('removePin') : t('setPin');
  $('togglePinBtn').className = `btn btn-sm ${hasPin ? 'btn-danger' : 'btn-soft'}`;
}

// ---------- VIEW 6: MEMBER PROFILE ----------
function renderMemberView() {
  const m = getMember(currentMemberId);
  if (!m) { goBackFromMember(); return; }
  $('headerTitle').textContent = m.name;

  const age = calcAge(m.birthDate, t);
  const rel = getRelationLabel(m.relation);
  const bmi = calcBMI(m.weightKg, m.heightCm);
  const initial = escapeHtml((m.name || '?').trim().charAt(0).toUpperCase());

  $('memberSummaryCard').innerHTML = `
    <div class="row-between" style="align-items:flex-start;">
      <div class="row" style="gap:12px;min-width:0;">
        <div class="avatar avatar-lg ${avatarColorClass(m.id || m.name)}">${initial}</div>
        <div style="min-width:0;">
          <div class="row-wrap" style="gap:6px;">
            <h2 style="margin:0;font-size:1.1rem;font-weight:800;">${escapeHtml(m.name)}</h2>
            ${m.bloodType ? `<span class="blood-badge">${escapeHtml(m.bloodType)}</span>` : ''}
          </div>
          <p class="form-hint" style="margin:3px 0 0;">${escapeHtml([rel, age].filter(Boolean).join(' • '))}</p>
        </div>
      </div>
      <div class="row" style="gap:5px;flex-shrink:0;">
        <button type="button" class="icon-btn icon-btn-sm" data-action="edit-member" data-id="${escapeHtml(m.id)}">✏️</button>
        <button type="button" class="icon-btn icon-btn-sm icon-btn-danger" data-action="delete-member" data-id="${escapeHtml(m.id)}">🗑️</button>
      </div>
    </div>

    ${m.allergies ? `<div class="alert-strip" style="margin-top:11px;"><span>⚠️</span><span>${escapeHtml(t('allergyLabel'))} ${escapeHtml(m.allergies)}</span></div>` : ''}

    <div class="member-meta-grid">
      ${m.weightKg ? `<span class="badge badge-muted tabular">${escapeHtml(m.weightKg)} kg</span>` : ''}
      ${m.heightCm ? `<span class="badge badge-muted tabular">${escapeHtml(m.heightCm)} cm</span>` : ''}
      ${bmi ? `<span class="badge badge-teal tabular">${escapeHtml(t('bmiLabel'))}: ${bmi}</span>` : ''}
      ${m.chronic ? `<span class="badge badge-amber">${escapeHtml(t('chronicLabel'))} ${escapeHtml(m.chronic)}</span>` : ''}
    </div>

    ${m.surgeries ? `<div class="form-hint" style="margin-top:8px;"><strong>${escapeHtml(t('surgeriesLabel'))}</strong> ${escapeHtml(m.surgeries)}</div>` : ''}

    <div class="row-wrap" style="margin-top:12px;">
      <button type="button" class="btn btn-primary btn-sm" style="flex:1;" data-action="open-doctor" data-id="${escapeHtml(m.id)}">🩺 ${escapeHtml(t('doctorView'))}</button>
      ${m.emergencyPhone ? `<a href="tel:${encodeURIComponent(m.emergencyPhone)}" class="emergency-call">📞 ${escapeHtml(m.emergencyName || t('call'))}</a>` : ''}
    </div>
  `;

  document.querySelectorAll('#memberTabs .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mtab === currentMemberTab);
  });
  ['records', 'meds', 'vitals', 'appts'].forEach((k) => {
    $(`mpanel-${k}`).classList.toggle('hidden', k !== currentMemberTab);
  });

  // Render active subpanel
  const filtersEl = $('memberRecordFilters');
  filtersEl.innerHTML = [
    `<button type="button" class="chip chip-sm ${memberRecordFilter === 'all' ? 'active' : ''}" data-action="mr-filter" data-val="all">${escapeHtml(t('all'))}</button>`,
    ...RECORD_TYPES.map((r) => `<button type="button" class="chip chip-sm ${memberRecordFilter === r.value ? 'active' : ''}" data-action="mr-filter" data-val="${r.value}">${r.icon} ${escapeHtml(r[lang])}</button>`)
  ].join('');

  const q = normalizeSearch($('memberRecordSearch').value || '');
  const mRecs = store.data.records
    .filter((r) => r.memberId === currentMemberId)
    .filter((r) => memberRecordFilter === 'all' || r.type === memberRecordFilter)
    .filter((r) => !q || normalizeSearch(`${r.specialty} ${r.doctor} ${r.diagnosis} ${r.notes}`).includes(q));
  renderRecordCards($('memberRecordsList'), mRecs, false);

  const mMeds = store.data.medications.filter((x) => x.memberId === currentMemberId);
  renderMedCards($('memberMedsList'), mMeds, false);

  renderMemberVitals();

  const mAppts = store.data.appointments.filter((a) => a.memberId === currentMemberId);
  renderApptList($('memberApptsList'), mAppts, false, true);
}

function renderMemberVitals() {
  const container = $('memberVitalsList');
  const list = store.data.vitals.filter((v) => v.memberId === currentMemberId);
  if (!list.length) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">📈</div>
        <h3 class="empty-title">${escapeHtml(t('noVitalsTitle'))}</h3>
        <p class="empty-sub">${escapeHtml(t('noVitalsSub'))}</p>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-vital-modal">+ ${escapeHtml(t('addVital'))}</button>
      </div>
    `;
    return;
  }

  // Group by normalized metric name
  const groups = new Map();
  list.forEach((v) => {
    const key = normalizeSearch(v.name);
    if (!groups.has(key)) groups.set(key, { key, name: v.name, unit: v.unit || '', items: [] });
    groups.get(key).items.push(v);
  });

  container.innerHTML = Array.from(groups.values()).map((g) => {
    const sortedDesc = [...g.items].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    const sortedAsc = [...sortedDesc].reverse();
    const latest = sortedDesc[0];
    const status = classifyVitalStatus(latest.name, latest.value);
    const statusBadge = status === 'high' ? `<span class="badge badge-red">${escapeHtml(t('statusHigh'))}</span>`
      : status === 'low' ? `<span class="badge badge-amber">${escapeHtml(t('statusLow'))}</span>`
        : status === 'normal' ? `<span class="badge badge-green">${escapeHtml(t('statusNormal'))}</span>` : '';

    const pts = sortedAsc
      .map((item) => ({ value: parseVitalNumber(item.value), label: `${item.date} (${item.value})` }))
      .filter((p) => p.value !== null);
    const svg = pts.length >= 2 ? `<div class="vital-chart-wrap">${renderSparklineSVG(pts)}</div>` : '';
    const expanded = expandedVitalGroups.has(g.key);

    return `
      <div class="card">
        <div class="row-between" style="align-items:flex-start;">
          <div>
            <div class="row-wrap" style="gap:6px;">
              <strong style="font-size:0.95rem;">${escapeHtml(g.name)}</strong>
              ${statusBadge}
            </div>
            <div class="form-hint" style="margin-top:2px;">${escapeHtml(formatDateDisplay(latest.date, lang))} • ${sortedDesc.length} ${escapeHtml(t('readingsCount'))}</div>
          </div>
          <div style="text-align:end;">
            <div class="vital-latest tabular">${escapeHtml(latest.value)} <span style="font-size:0.75rem;color:var(--text-muted);font-weight:700;">${escapeHtml(latest.unit || g.unit || '')}</span></div>
          </div>
        </div>
        ${svg}
        <div class="row-between" style="margin-top:8px;">
          <button type="button" class="btn btn-ghost btn-xs" data-action="toggle-vital-group" data-key="${escapeHtml(g.key)}">
            ${expanded ? '▲ ' + escapeHtml(t('hideHistory')) : '▼ ' + escapeHtml(t('showHistory'))} (${sortedDesc.length})
          </button>
          <button type="button" class="btn btn-soft btn-xs" data-action="quick-add-vital" data-name="${escapeHtml(g.name)}" data-unit="${escapeHtml(latest.unit || g.unit || '')}">+ ${escapeHtml(t('addVital'))}</button>
        </div>
        ${expanded ? `
          <div style="margin-top:8px;">
            ${sortedDesc.map((v) => `
              <div class="vital-history-row">
                <div>
                  <strong class="tabular" style="direction:ltr;unicode-bidi:isolate;">${escapeHtml(v.value)} ${escapeHtml(v.unit || '')}</strong>
                  <div class="form-hint">${escapeHtml(formatDateDisplay(v.date, lang))}${v.notes ? ' • ' + escapeHtml(v.notes) : ''}</div>
                </div>
                <div class="row" style="gap:5px;">
                  <button type="button" class="icon-btn icon-btn-sm" data-action="edit-vital" data-id="${escapeHtml(v.id)}">✏️</button>
                  <button type="button" class="icon-btn icon-btn-sm icon-btn-danger" data-action="delete-vital" data-id="${escapeHtml(v.id)}">🗑️</button>
                </div>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

// ============================================================================
// MODALS: CRUD FORMS
// ============================================================================
function openMemberModal(id = null) {
  $('memberForm').reset();
  $('mId').value = id || '';
  $('memberModalTitle').textContent = id ? t('editMember') : t('addMember');
  if (id) {
    const m = getMember(id);
    if (m) {
      $('mName').value = m.name || '';
      $('mRelation').value = m.relation || '';
      $('mBirth').value = m.birthDate || '';
      $('mBlood').value = m.bloodType || '';
      $('mWeight').value = m.weightKg || '';
      $('mHeight').value = m.heightCm || '';
      $('mAllergies').value = m.allergies || '';
      $('mChronic').value = m.chronic || '';
      $('mSurgeries').value = m.surgeries || '';
      $('mEmergName').value = m.emergencyName || '';
      $('mEmergPhone').value = m.emergencyPhone || '';
    }
  }
  showModal('memberModal');
}

async function openRecordModal(id = null, prefill = null) {
  if (!store.data.members.length) {
    showToast(t('noMembersTitle'), 'warning');
    openMemberModal();
    return;
  }
  $('recordForm').reset();
  pendingAttachments = [];
  existingAttachments = [];
  removedExistingIds = new Set();
  renderAttachmentPreviews();

  populateMemberSelects(currentMemberId || store.data.members[0].id);
  $('rId').value = id || '';
  $('rDate').value = todayLocal();
  $('recordModalTitle').textContent = id ? t('editRecord') : t('addRecord');
  $('rFollowUpWrap').classList.toggle('hidden', Boolean(id));

  // Specialty quick chips
  $('specialtyChips').innerHTML = SPECIALTY_PRESETS[lang].map((sp) =>
    `<button type="button" class="chip chip-sm" data-action="pick-specialty" data-val="${escapeHtml(sp)}">${escapeHtml(sp)}</button>`
  ).join('');

  if (prefill) {
    if (prefill.memberId) $('rMember').value = prefill.memberId;
    if (prefill.date) $('rDate').value = prefill.date;
    if (prefill.diagnosis) $('rDiagnosis').value = prefill.diagnosis;
    if (prefill.doctor) $('rDoctor').value = prefill.doctor;
    if (prefill.notes) $('rNotes').value = prefill.notes;
    if (prefill.type) $('rType').value = prefill.type;
  }

  if (id) {
    const r = store.data.records.find((x) => x.id === id);
    if (r) {
      $('rMember').value = r.memberId;
      $('rType').value = r.type || 'prescription';
      $('rDate').value = r.date || todayLocal();
      $('rSpecialty').value = r.specialty || '';
      $('rDoctor').value = r.doctor || '';
      $('rCost').value = r.cost || '';
      $('rDiagnosis').value = r.diagnosis || '';
      $('rNotes').value = r.notes || '';
      if (r.hasAttachment || (Array.isArray(r.attachmentIds) && r.attachmentIds.length)) {
        existingAttachments = await store.getAttachmentsForRecord(r);
        renderAttachmentPreviews();
      }
    }
  }
  showModal('recordModal');
}

function renderAttachmentPreviews() {
  const activeExisting = existingAttachments.filter((a) => !removedExistingIds.has(a.id));
  $('rExistingWrap').classList.toggle('hidden', activeExisting.length === 0);
  $('rExistingGrid').innerHTML = activeExisting.map((a) => `
    <div class="preview-item">
      ${a.mimeType === 'application/pdf'
        ? `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;font-size:0.7rem;padding:4px;text-align:center;">📄<br>${escapeHtml(a.name || 'PDF')}</div>`
        : `<img src="${a.dataUrl}" alt="" />`}
      <button type="button" class="preview-remove" data-action="rm-existing-att" data-id="${escapeHtml(a.id)}">✕</button>
    </div>
  `).join('');

  $('rPendingWrap').classList.toggle('hidden', pendingAttachments.length === 0);
  $('rPendingGrid').innerHTML = pendingAttachments.map((a, idx) => `
    <div class="preview-item">
      ${a.mimeType === 'application/pdf'
        ? `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;font-size:0.7rem;padding:4px;text-align:center;">📄<br>${escapeHtml(a.name || 'PDF')}</div>`
        : `<img src="${a.dataUrl}" alt="" />`}
      <span class="preview-badge">${a.sizeKB} KB</span>
      <button type="button" class="preview-remove" data-action="rm-pending-att" data-idx="${idx}">✕</button>
    </div>
  `).join('');
}

async function handleImageFiles(files) {
  const remaining = 6 - (existingAttachments.length - removedExistingIds.size + pendingAttachments.length);
  const picked = Array.from(files || []).slice(0, Math.max(0, remaining));
  if (!picked.length) return;
  showToast(t('compressingImages'), 'default', 1600);
  for (const file of picked) {
    try {
      const compressed = await compressImageAdaptive(file, 600);
      pendingAttachments.push({ id: uid('att'), ...compressed });
    } catch {
      showToast(t('opError'), 'error');
    }
  }
  renderAttachmentPreviews();
}

function openMedModal(id = null) {
  if (!store.data.members.length) {
    showToast(t('noMembersTitle'), 'warning');
    openMemberModal();
    return;
  }
  $('medForm').reset();
  populateMemberSelects(currentMemberId || store.data.members[0].id);
  $('medId').value = id || '';
  $('medModalTitle').textContent = id ? t('editMed') : t('addMed');
  let selectedSlots = ['morning'];

  if (id) {
    const med = store.data.medications.find((x) => x.id === id);
    if (med) {
      $('medMember').value = med.memberId;
      $('medName').value = med.name || '';
      $('medDosage').value = med.dosage || '';
      $('medFood').value = med.foodTiming || 'any';
      $('medDoctor').value = med.doctor || '';
      $('medRefill').value = med.refillDate || '';
      $('medNotes').value = med.notes || '';
      if (Array.isArray(med.slots) && med.slots.length) selectedSlots = [...med.slots];
    }
  }

  $('medSlotChips').innerHTML = MED_SLOTS.map((s) => `
    <button type="button" class="chip ${selectedSlots.includes(s.value) ? 'active' : ''}" data-slot-chip="${s.value}">
      ${s.icon} ${escapeHtml(s[lang])}
    </button>
  `).join('');
  showModal('medModal');
}

function openVitalModal(id = null, presetName = '', presetUnit = '') {
  if (!store.data.members.length) {
    showToast(t('noMembersTitle'), 'warning');
    openMemberModal();
    return;
  }
  $('vitalForm').reset();
  $('vId').value = id || '';
  $('vDate').value = todayLocal();
  $('vName').value = presetName;
  $('vUnit').value = presetUnit;
  $('vitalModalTitle').textContent = id ? t('editVital') : t('addVital');

  $('vitalPresets').innerHTML = VITAL_PRESETS.map((p) =>
    `<button type="button" class="chip chip-sm" data-action="pick-vital-preset" data-name="${escapeHtml(p[lang])}" data-unit="${escapeHtml(p.unit)}" data-ph="${escapeHtml(p.ph)}">${escapeHtml(p[lang])}</button>`
  ).join('');

  if (id) {
    const v = store.data.vitals.find((x) => x.id === id);
    if (v) {
      $('vName').value = v.name || '';
      $('vValue').value = v.value || '';
      $('vUnit').value = v.unit || '';
      $('vDate').value = v.date || todayLocal();
      $('vNotes').value = v.notes || '';
    }
  }
  showModal('vitalModal');
}

function openApptModal(id = null) {
  if (!store.data.members.length) {
    showToast(t('noMembersTitle'), 'warning');
    openMemberModal();
    return;
  }
  $('apptForm').reset();
  populateMemberSelects(currentMemberId || store.data.members[0].id);
  $('aId').value = id || '';
  $('aDate').value = todayLocal();
  $('apptModalTitle').textContent = id ? t('editAppt') : t('addAppt');
  if (id) {
    const a = store.data.appointments.find((x) => x.id === id);
    if (a) {
      $('aMember').value = a.memberId;
      $('aTitle').value = a.title || '';
      $('aDate').value = a.date || todayLocal();
      $('aTime').value = a.time || '';
      $('aLocation').value = a.location || '';
      $('aNotes').value = a.notes || '';
    }
  }
  showModal('apptModal');
}

// ============================================================================
// DOCTOR / EMERGENCY VIEW & PRINT REPORTS
// ============================================================================
function buildDoctorSummaryText(m) {
  const activeMeds = store.data.medications.filter((x) => x.memberId === m.id && x.active !== false);
  const recs = store.data.records.filter((r) => r.memberId === m.id).slice(0, doctorShowAll ? 100 : 5);
  const latestVitalsMap = new Map();
  store.data.vitals.filter((v) => v.memberId === m.id).forEach((v) => {
    const k = normalizeSearch(v.name);
    if (!latestVitalsMap.has(k)) latestVitalsMap.set(k, v);
  });

  const lines = [];
  lines.push(`🩺 *${t('doctorView')} — ${m.name}*`);
  const age = calcAge(m.birthDate, t);
  if (age || m.bloodType) lines.push([age, m.bloodType ? `${t('bloodType')}: ${m.bloodType}` : ''].filter(Boolean).join(' | '));
  if (m.allergies) lines.push(`⚠️ ${t('allergyLabel')} ${m.allergies}`);
  if (m.chronic) lines.push(`• ${t('chronicLabel')} ${m.chronic}`);
  if (m.surgeries) lines.push(`• ${t('surgeriesLabel')} ${m.surgeries}`);
  if (m.emergencyPhone) lines.push(`📞 ${t('emergencyLabel')} ${m.emergencyName || ''} ${m.emergencyPhone}`);

  if (activeMeds.length) {
    lines.push(`\n💊 *${t('activeMedsTitle')}:*`);
    activeMeds.forEach((x) => lines.push(`- ${x.name}${x.dosage ? ' (' + x.dosage + ')' : ''}`));
  }
  if (latestVitalsMap.size) {
    lines.push(`\n📊 *${t('latestVitals')}:*`);
    latestVitalsMap.forEach((v) => lines.push(`- ${v.name}: ${v.value} ${v.unit || ''} (${v.date})`));
  }
  if (recs.length) {
    lines.push(`\n📄 *${t('latestVisits')}:*`);
    recs.forEach((r) => lines.push(`- ${r.date}: ${r.specialty}${r.diagnosis ? ' — ' + r.diagnosis : ''}${r.doctor ? ' (' + r.doctor + ')' : ''}`));
  }
  lines.push(`\n— ${t('generatedBy')}`);
  return lines.join('\n');
}

function openDoctorView(memberId) {
  const m = getMember(memberId);
  if (!m) return;
  currentDoctorMemberId = memberId;
  doctorShowAll = false;
  renderDoctorViewContent();
  showModal('doctorModal');
}

function renderDoctorViewContent() {
  const m = getMember(currentDoctorMemberId);
  if (!m) return;
  const age = calcAge(m.birthDate, t);
  const bmi = calcBMI(m.weightKg, m.heightCm);
  const activeMeds = store.data.medications.filter((x) => x.memberId === m.id && x.active !== false);
  const allRecs = store.data.records.filter((r) => r.memberId === m.id);
  const shownRecs = doctorShowAll ? allRecs : allRecs.slice(0, 5);
  const latestVitals = new Map();
  store.data.vitals.filter((v) => v.memberId === m.id).forEach((v) => {
    const k = normalizeSearch(v.name);
    if (!latestVitals.has(k)) latestVitals.set(k, v);
  });

  $('doctorViewContent').innerHTML = `
    <div class="row-between" style="align-items:flex-start;">
      <div>
        <h3 style="margin:0;font-size:1.25rem;font-weight:800;">${escapeHtml(m.name)}</h3>
        <div class="form-hint">${[
          age ? escapeHtml(age) : '',
          m.weightKg ? `<span dir="ltr" style="unicode-bidi:isolate;">${escapeHtml(m.weightKg)} kg</span>` : '',
          bmi ? `<span dir="ltr" style="unicode-bidi:isolate;">BMI ${bmi}</span>` : ''
        ].filter(Boolean).join(' • ')}</div>
      </div>
      ${m.bloodType ? `<span class="blood-badge blood-badge-solid">${escapeHtml(m.bloodType)}</span>` : ''}
    </div>

    ${m.allergies ? `<div class="alert-strip" style="font-size:0.9rem;"><span>⚠️</span><span>${escapeHtml(t('allergyLabel'))} ${escapeHtml(m.allergies)}</span></div>` : ''}
    ${m.chronic ? `<div class="card" style="padding:10px 12px;background:var(--surface-muted);box-shadow:none;font-size:0.84rem;"><strong>${escapeHtml(t('chronicLabel'))}</strong> ${escapeHtml(m.chronic)}</div>` : ''}
    ${m.surgeries ? `<div class="form-hint"><strong>${escapeHtml(t('surgeriesLabel'))}</strong> ${escapeHtml(m.surgeries)}</div>` : ''}
    ${m.emergencyPhone ? `<a href="tel:${encodeURIComponent(m.emergencyPhone)}" class="emergency-call" style="justify-content:center;">📞 ${escapeHtml(t('emergencyLabel'))} ${escapeHtml(m.emergencyName || '')} — <span dir="ltr">${escapeHtml(m.emergencyPhone)}</span></a>` : ''}

    <div>
      <h4 class="doctor-section-title">💊 ${escapeHtml(t('activeMedsTitle'))} (${activeMeds.length})</h4>
      ${activeMeds.length
        ? activeMeds.map((x) => `<div class="doctor-item-row"><strong>${escapeHtml(x.name)}</strong> ${x.dosage ? `<span class="form-hint">— ${escapeHtml(x.dosage)}</span>` : ''}</div>`).join('')
        : `<div class="form-hint">${escapeHtml(t('noMedsTitle'))}</div>`}
    </div>

    ${latestVitals.size ? `
      <div>
        <h4 class="doctor-section-title">📊 ${escapeHtml(t('latestVitals'))}</h4>
        <div class="row-wrap">
          ${Array.from(latestVitals.values()).map((v) => `
            <span class="badge badge-teal tabular" style="font-size:0.78rem;padding:5px 10px;">
              ${escapeHtml(v.name)}: ${escapeHtml(v.value)} ${escapeHtml(v.unit || '')}
            </span>
          `).join('')}
        </div>
      </div>
    ` : ''}

    <div>
      <div class="row-between" style="margin-bottom:4px;">
        <h4 class="doctor-section-title" style="border:none;margin:0;padding:0;">📄 ${escapeHtml(t('latestVisits'))} (${allRecs.length})</h4>
        ${allRecs.length > 5 ? `<button type="button" class="btn btn-ghost btn-xs" id="docToggleVisitsBtn">${escapeHtml(doctorShowAll ? t('includeRecentVisits') : t('includeAllVisits'))}</button>` : ''}
      </div>
      ${shownRecs.length
        ? shownRecs.map((r) => `<div class="doctor-item-row"><strong class="tabular">${escapeHtml(r.date)}</strong> • ${escapeHtml(r.specialty)} ${r.diagnosis ? `<span class="form-hint">(${escapeHtml(r.diagnosis)})</span>` : ''}</div>`).join('')
        : `<div class="form-hint">${escapeHtml(t('noRecordsTitle'))}</div>`}
    </div>
  `;

  const toggleBtn = $('docToggleVisitsBtn');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      doctorShowAll = !doctorShowAll;
      renderDoctorViewContent();
    });
  }
}

function buildPrintableMemberHtml(m) {
  const activeMeds = store.data.medications.filter((x) => x.memberId === m.id && x.active !== false);
  const recs = store.data.records.filter((r) => r.memberId === m.id);
  const vits = store.data.vitals.filter((v) => v.memberId === m.id);
  return `
    <div style="page-break-after:always;">
      <div class="print-header">
        <div>
          <h1 style="margin:0;font-size:18pt;color:#0F766E;">${escapeHtml(m.name)}</h1>
          <div style="font-size:10pt;color:#475569;">${escapeHtml([getRelationLabel(m.relation), calcAge(m.birthDate, t), m.bloodType ? t('bloodType') + ': ' + m.bloodType : '', m.emergencyPhone ? t('emergencyLabel') + ' ' + m.emergencyPhone : ''].filter(Boolean).join(' • '))}</div>
        </div>
        <div style="font-size:9pt;color:#64748b;text-align:end;">MediVault<br>${escapeHtml(todayLocal())}</div>
      </div>
      ${m.allergies ? `<div class="print-alert">⚠️ ${escapeHtml(t('allergyLabel'))} ${escapeHtml(m.allergies)}</div>` : ''}
      ${m.chronic ? `<p><strong>${escapeHtml(t('chronicLabel'))}</strong> ${escapeHtml(m.chronic)}</p>` : ''}
      ${m.surgeries ? `<p><strong>${escapeHtml(t('surgeriesLabel'))}</strong> ${escapeHtml(m.surgeries)}</p>` : ''}
      <div class="print-section">
        <h3>${escapeHtml(t('activeMedsTitle'))}</h3>
        ${activeMeds.length
          ? `<table class="print-table"><tr><th>${escapeHtml(t('medName'))}</th><th>${escapeHtml(t('medDosage'))}</th><th>${escapeHtml(t('medFood'))}</th></tr>${activeMeds.map((x) => `<tr><td>${escapeHtml(x.name)}</td><td>${escapeHtml(x.dosage || '-')}</td><td>${escapeHtml(getFoodLabel(x.foodTiming))}</td></tr>`).join('')}</table>`
          : `<p>-</p>`}
      </div>
      ${vits.length ? `
        <div class="print-section">
          <h3>${escapeHtml(t('latestVitals'))}</h3>
          <table class="print-table"><tr><th>${escapeHtml(t('vitalName'))}</th><th>${escapeHtml(t('vitalValue'))}</th><th>${escapeHtml(t('date'))}</th></tr>${vits.slice(0, 15).map((v) => `<tr><td>${escapeHtml(v.name)}</td><td>${escapeHtml(v.value)} ${escapeHtml(v.unit || '')}</td><td>${escapeHtml(v.date)}</td></tr>`).join('')}</table>
        </div>
      ` : ''}
      <div class="print-section">
        <h3>${escapeHtml(t('tabRecords'))}</h3>
        ${recs.length
          ? `<table class="print-table"><tr><th>${escapeHtml(t('date'))}</th><th>${escapeHtml(t('recordType'))}</th><th>${escapeHtml(t('specialty'))}</th><th>${escapeHtml(t('doctor'))}</th><th>${escapeHtml(t('diagnosis'))}</th></tr>${recs.map((r) => `<tr><td>${escapeHtml(r.date)}</td><td>${escapeHtml(getTypeMeta(r.type)[lang])}</td><td>${escapeHtml(r.specialty)}</td><td>${escapeHtml(r.doctor || '-')}</td><td>${escapeHtml(r.diagnosis || r.notes || '-')}</td></tr>`).join('')}</table>`
          : `<p>-</p>`}
      </div>
    </div>
  `;
}

// ============================================================================
// FULLSCREEN VIEWER (PINCH ZOOM, PAN, SWIPE, ENHANCE)
// ============================================================================
function applyViewerTransform() {
  const img = $('viewerImg');
  img.style.transform = `translate(${imgTx}px, ${imgTy}px) scale(${imgScale}) rotate(${imgRot}deg)`;
  img.classList.toggle('enhanced', imgEnhanced);
}

function renderViewerItem() {
  if (!viewerItems.length) return;
  const item = viewerItems[viewerIndex];
  imgScale = 1; imgRot = 0; imgTx = 0; imgTy = 0;
  const isPdf = item.mimeType === 'application/pdf';
  $('viewerImg').classList.toggle('hidden', isPdf);
  $('viewerPdfBox').classList.toggle('hidden', !isPdf);
  if (isPdf) {
    $('viewerPdfName').textContent = item.name || 'document.pdf';
  } else {
    $('viewerImg').src = item.dataUrl;
    applyViewerTransform();
  }
  $('viewerCaption').textContent = viewerTitle || item.name || '';
  $('viewerCounter').textContent = viewerItems.length > 1 ? `${viewerIndex + 1} / ${viewerItems.length}` : '';
  $('vPrev').classList.toggle('hidden', viewerItems.length <= 1);
  $('vNext').classList.toggle('hidden', viewerItems.length <= 1);
}

function setupViewerGestures() {
  const stage = $('viewerStage');
  stage.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      pinchStartDist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      pinchStartScale = imgScale;
    } else if (e.touches.length === 1) {
      const now = Date.now();
      if (now - lastTap < 280) {
        imgScale = imgScale > 1.2 ? 1 : 2.3;
        imgTx = 0; imgTy = 0;
        applyViewerTransform();
      }
      lastTap = now;
      if (imgScale > 1.05) {
        dragStart = { x: e.touches[0].clientX - imgTx, y: e.touches[0].clientY - imgTy };
        swipeStartX = null;
      } else {
        swipeStartX = e.touches[0].clientX;
        dragStart = null;
      }
    }
  }, { passive: true });

  stage.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2 && pinchStartDist > 0) {
      e.preventDefault();
      const dist = Math.hypot(
        e.touches[0].clientX - e.touches[1].clientX,
        e.touches[0].clientY - e.touches[1].clientY
      );
      imgScale = Math.max(0.7, Math.min(5, pinchStartScale * (dist / pinchStartDist)));
      applyViewerTransform();
    } else if (e.touches.length === 1 && dragStart && imgScale > 1.05) {
      e.preventDefault();
      imgTx = e.touches[0].clientX - dragStart.x;
      imgTy = e.touches[0].clientY - dragStart.y;
      applyViewerTransform();
    }
  }, { passive: false });

  stage.addEventListener('touchend', (e) => {
    if (swipeStartX !== null && e.changedTouches.length === 1 && viewerItems.length > 1) {
      const dx = e.changedTouches[0].clientX - swipeStartX;
      if (Math.abs(dx) > 60) {
        viewerIndex = (viewerIndex + (dx < 0 ? 1 : -1) + viewerItems.length) % viewerItems.length;
        renderViewerItem();
      }
    }
    pinchStartDist = 0; dragStart = null; swipeStartX = null;
  }, { passive: true });
}

// ============================================================================
// PIN LOCK
// ============================================================================
function openPinScreen(mode) {
  pinMode = mode;
  pinBuffer = '';
  pinFirst = '';
  $('pinError').textContent = '';
  updatePinDots();
  $('pinCancelBtn').classList.toggle('hidden', mode === 'unlock');
  $('pinTitle').textContent = mode === 'set1' ? t('enterNewPin')
    : mode === 'set2' ? t('confirmNewPin')
      : t('enterPinUnlock');
  $('pinScreen').classList.remove('hidden');
}

function updatePinDots(isError = false) {
  document.querySelectorAll('#pinDots .pin-dot').forEach((dot, idx) => {
    dot.classList.toggle('filled', !isError && idx < pinBuffer.length);
    dot.classList.toggle('error', isError);
  });
}

async function handlePinDigit(digit) {
  if (pinBuffer.length >= 4) return;
  pinBuffer += digit;
  $('pinError').textContent = '';
  updatePinDots();
  if (pinBuffer.length < 4) return;

  const hash = await sha256(`mv_pin_v2:${pinBuffer}`);
  const stored = localStorage.getItem('mv_pin_hash');

  if (pinMode === 'unlock') {
    if (hash === stored) {
      pinUnlocked = true;
      $('pinScreen').classList.add('hidden');
    } else {
      $('pinError').textContent = t('pinWrong');
      updatePinDots(true);
      setTimeout(() => { pinBuffer = ''; updatePinDots(); }, 550);
    }
  } else if (pinMode === 'set1') {
    pinFirst = pinBuffer;
    pinMode = 'set2';
    pinBuffer = '';
    $('pinTitle').textContent = t('confirmNewPin');
    updatePinDots();
  } else if (pinMode === 'set2') {
    if (pinBuffer === pinFirst) {
      localStorage.setItem('mv_pin_hash', hash);
      pinUnlocked = true;
      $('pinScreen').classList.add('hidden');
      showToast(t('pinSaved'), 'success');
      renderSettings();
    } else {
      $('pinError').textContent = t('pinMismatch');
      pinMode = 'set1';
      pinFirst = '';
      pinBuffer = '';
      $('pinTitle').textContent = t('enterNewPin');
      updatePinDots(true);
      setTimeout(() => updatePinDots(), 550);
    }
  } else if (pinMode === 'remove') {
    if (hash === stored) {
      localStorage.removeItem('mv_pin_hash');
      $('pinScreen').classList.add('hidden');
      showToast(t('pinRemoved'), 'success');
      renderSettings();
    } else {
      $('pinError').textContent = t('pinWrong');
      updatePinDots(true);
      setTimeout(() => { pinBuffer = ''; updatePinDots(); }, 550);
    }
  }
}

// ============================================================================
// EVENT WIRING
// ============================================================================
function wireEvents() {
  // Language & Theme
  document.addEventListener('click', async (e) => {
    const langBtn = e.target.closest('[data-action="toggle-lang"]');
    if (langBtn) {
      lang = lang === 'ar' ? 'en' : 'ar';
      localStorage.setItem('mv_lang', lang);
      applyLang();
      return;
    }

    const closeBtn = e.target.closest('[data-close]');
    if (closeBtn) {
      closeModal(closeBtn.dataset.close);
      return;
    }

    const backdrop = e.target.matches('[data-backdrop-close]') ? e.target : null;
    if (backdrop) {
      closeModal(backdrop.dataset.backdropClose);
      return;
    }

    const navBtn = e.target.closest('#bottomNav .nav-item');
    if (navBtn) {
      switchNav(navBtn.dataset.nav);
      return;
    }

    const mtabBtn = e.target.closest('#memberTabs .seg-btn');
    if (mtabBtn) {
      currentMemberTab = mtabBtn.dataset.mtab;
      renderMemberView();
      return;
    }

    const pwToggle = e.target.closest('[data-pw-target]');
    if (pwToggle) {
      const input = $(pwToggle.dataset.pwTarget);
      if (input) input.type = input.type === 'password' ? 'text' : 'password';
      return;
    }

    const slotChip = e.target.closest('[data-slot-chip]');
    if (slotChip) {
      slotChip.classList.toggle('active');
      return;
    }

    const actEl = e.target.closest('[data-action]');
    if (!actEl) return;
    const action = actEl.dataset.action;
    const id = actEl.dataset.id;

    switch (action) {
      case 'open-member-modal': openMemberModal(); break;
      case 'edit-member': e.stopPropagation(); openMemberModal(id); break;
      case 'delete-member': {
        e.stopPropagation();
        if (await askConfirm(t('confirmDeleteMember'))) {
          try {
            await store.deleteMemberCascade(id);
            goBackFromMember();
            showToast(t('recordDeleted'), 'success');
          } catch { showToast(t('opError'), 'error'); }
        }
        break;
      }
      case 'open-member': openMember(id); break;
      case 'open-doctor': e.stopPropagation(); openDoctorView(id); break;
      case 'load-sample': {
        try {
          await store.loadSampleData(lang);
          showToast(t('sampleLoaded'), 'success');
        } catch { showToast(t('opError'), 'error'); }
        break;
      }
      case 'search-jump': {
        const kind = actEl.dataset.kind;
        const mId = actEl.dataset.member;
        $('globalSearch').value = '';
        $('clearGlobalSearch').classList.add('hidden');
        $('globalSearchResults').classList.add('hidden');
        if (kind === 'record') openMember(mId, 'records', id);
        else if (kind === 'med') openMember(mId, 'meds');
        else if (kind === 'vital') openMember(mId, 'vitals');
        else if (kind === 'appt') openMember(mId, 'appts');
        else openMember(mId, 'records');
        break;
      }
      case 'tl-member': timelineMemberFilter = id; renderTimeline(); break;
      case 'tl-type': timelineTypeFilter = id; renderTimeline(); break;
      case 'mr-filter': memberRecordFilter = actEl.dataset.val; renderMemberView(); break;
      case 'med-filter': medFilter = actEl.dataset.val; renderAllMeds(); break;
      case 'open-record-modal': openRecordModal(); break;
      case 'edit-record': openRecordModal(id); break;
      case 'delete-record': {
        const rec = store.data.records.find((r) => r.id === id);
        if (rec && await askConfirm(t('confirmDeleteGeneric'))) {
          try {
            await store.deleteRecordCascade(rec);
            showToast(t('recordDeleted'), 'success');
          } catch { showToast(t('opError'), 'error'); }
        }
        break;
      }
      case 'view-record-att': {
        const rec = store.data.records.find((r) => r.id === id);
        if (!rec) break;
        showToast(t('loadingAttachment'), 'default', 1500);
        const atts = await store.getAttachmentsForRecord(rec);
        if (!atts.length) { showToast(t('attachmentMissing'), 'warning'); break; }
        openViewer(atts, 0, `${rec.specialty || ''} • ${rec.date || ''}`);
        break;
      }
      case 'pick-specialty': $('rSpecialty').value = actEl.dataset.val; break;
      case 'rm-existing-att': removedExistingIds.add(id); renderAttachmentPreviews(); break;
      case 'rm-pending-att': pendingAttachments.splice(Number(actEl.dataset.idx), 1); renderAttachmentPreviews(); break;
      case 'open-med-modal': openMedModal(); break;
      case 'edit-med': openMedModal(id); break;
      case 'toggle-med': {
        const med = store.data.medications.find((x) => x.id === id);
        if (med) {
          try { await store.saveItem('medications', id, { ...med, active: actEl.dataset.active === '1' }); }
          catch { showToast(t('opError'), 'error'); }
        }
        break;
      }
      case 'check-med-slot': {
        await store.toggleMedLog(id, actEl.dataset.slot);
        break;
      }
      case 'delete-med': {
        if (await askConfirm(t('confirmDeleteGeneric'))) {
          try { await store.deleteItem('medications', id); showToast(t('medDeleted'), 'success'); }
          catch { showToast(t('opError'), 'error'); }
        }
        break;
      }
      case 'open-vital-modal': openVitalModal(); break;
      case 'quick-add-vital': openVitalModal(null, actEl.dataset.name, actEl.dataset.unit); break;
      case 'edit-vital': openVitalModal(id); break;
      case 'delete-vital': {
        if (await askConfirm(t('confirmDeleteGeneric'))) {
          try { await store.deleteItem('vitals', id); showToast(t('vitalDeleted'), 'success'); }
          catch { showToast(t('opError'), 'error'); }
        }
        break;
      }
      case 'pick-vital-preset':
        $('vName').value = actEl.dataset.name;
        $('vUnit').value = actEl.dataset.unit;
        $('vValue').placeholder = actEl.dataset.ph;
        break;
      case 'toggle-vital-group': {
        const k = actEl.dataset.key;
        if (expandedVitalGroups.has(k)) expandedVitalGroups.delete(k);
        else expandedVitalGroups.add(k);
        renderMemberVitals();
        break;
      }
      case 'open-appt-modal': openApptModal(); break;
      case 'edit-appt': openApptModal(id); break;
      case 'toggle-appt': {
        const a = store.data.appointments.find((x) => x.id === id);
        if (a) {
          try { await store.saveItem('appointments', id, { ...a, done: !a.done }); }
          catch { showToast(t('opError'), 'error'); }
        }
        break;
      }
      case 'ics-appt': {
        const a = store.data.appointments.find((x) => x.id === id);
        if (a) {
          const m = getMember(a.memberId);
          const ics = generateICS({
            title: `${a.title}${m ? ' - ' + m.name : ''}`,
            date: a.date, time: a.time, location: a.location, description: a.notes
          });
          downloadDataOrText(ics, `medivault-visit-${a.date}.ics`, 'text/calendar;charset=utf-8');
          showToast(t('downloadStarted'), 'success');
        }
        break;
      }
      case 'convert-appt': {
        const a = store.data.appointments.find((x) => x.id === id);
        if (a) {
          openRecordModal(null, {
            memberId: a.memberId, date: a.date, type: 'visit',
            diagnosis: a.title, doctor: a.location, notes: a.notes
          });
        }
        break;
      }
      case 'delete-appt': {
        if (await askConfirm(t('confirmDeleteGeneric'))) {
          try { await store.deleteItem('appointments', id); showToast(t('apptDeleted'), 'success'); }
          catch { showToast(t('opError'), 'error'); }
        }
        break;
      }
      default: break;
    }
  });

  // Back button & Quick theme toggles
  $('backBtn').addEventListener('click', () => window.__mvHandleBack());
  const toggleThemeQuick = () => {
    const cur = document.documentElement.getAttribute('data-theme');
    themePref = cur === 'dark' ? 'light' : 'dark';
    localStorage.setItem('mv_theme', themePref);
    applyTheme();
  };
  $('authThemeBtn').addEventListener('click', toggleThemeQuick);
  $('headerThemeBtn').addEventListener('click', toggleThemeQuick);

  // FAB contextual action
  $('fabBtn').addEventListener('click', () => {
    if (currentMemberId) {
      if (currentMemberTab === 'meds') openMedModal();
      else if (currentMemberTab === 'vitals') openVitalModal();
      else if (currentMemberTab === 'appts') openApptModal();
      else openRecordModal();
    } else if (activeNav === 'meds') openMedModal();
    else if (activeNav === 'appts') openApptModal();
    else if (activeNav === 'timeline') openRecordModal();
    else openMemberModal();
  });

  // Search inputs
  $('globalSearch').addEventListener('input', renderHome);
  $('clearGlobalSearch').addEventListener('click', () => {
    $('globalSearch').value = '';
    renderHome();
  });
  $('timelineSearch').addEventListener('input', renderTimeline);
  $('memberRecordSearch').addEventListener('input', () => { if (currentMemberId) renderMemberView(); });

  // Auth tabs & forms
  $('authTabLogin').addEventListener('click', () => {
    $('authTabLogin').classList.add('active');
    $('authTabSignup').classList.remove('active');
    $('loginForm').classList.remove('hidden');
    $('signupForm').classList.add('hidden');
    $('loginError').classList.add('hidden');
  });
  $('authTabSignup').addEventListener('click', () => {
    $('authTabSignup').classList.add('active');
    $('authTabLogin').classList.remove('active');
    $('signupForm').classList.remove('hidden');
    $('loginForm').classList.add('hidden');
    $('signupError').classList.add('hidden');
  });

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('loginError');
    const btn = $('loginBtn');
    errEl.classList.add('hidden');
    btn.disabled = true;
    try {
      await store.signIn($('loginEmail').value, $('loginPassword').value);
    } catch (err) {
      const code = err?.code || '';
      errEl.textContent = code === 'auth/network-request-failed' ? t('errNetwork') : t('errBadLogin');
      errEl.classList.remove('hidden');
    } finally { btn.disabled = false; }
  });

  $('signupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('signupError');
    const btn = $('signupBtn');
    errEl.classList.add('hidden');
    const name = $('signupName').value.trim();
    const rawUser = $('signupUsername').value.trim();
    const pass = $('signupPassword').value;
    const confirmPass = $('signupConfirm').value;

    if (pass !== confirmPass) { errEl.textContent = t('errPwMismatch'); errEl.classList.remove('hidden'); return; }
    if (pass.length < 6) { errEl.textContent = t('errPwShort'); errEl.classList.remove('hidden'); return; }
    if (!rawUser.includes('@') && !/^[a-zA-Z0-9._-]+$/.test(rawUser)) {
      errEl.textContent = t('errUsernameChars'); errEl.classList.remove('hidden'); return;
    }

    btn.disabled = true;
    try {
      await store.signUp(name, rawUser, pass);
    } catch (err) {
      const code = err?.code || '';
      if (code === 'auth/email-already-in-use') errEl.textContent = t('errEmailInUse');
      else if (code === 'auth/invalid-email') errEl.textContent = t('errInvalidEmail');
      else if (code === 'auth/network-request-failed') errEl.textContent = t('errNetwork');
      else errEl.textContent = t('errGenericAuth');
      errEl.classList.remove('hidden');
    } finally { btn.disabled = false; }
  });

  $('forgotPwBtn').addEventListener('click', () => {
    $('resetPwMsg').classList.add('hidden');
    showModal('resetPwModal');
  });
  $('resetPwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('resetPwMsg');
    try {
      await store.resetPassword($('resetPwEmail').value);
      msg.style.background = 'var(--success-bg)';
      msg.style.borderColor = 'var(--success-border)';
      msg.style.color = 'var(--success-text)';
      msg.textContent = t('resetSent');
      msg.classList.remove('hidden');
    } catch {
      msg.style.background = 'var(--danger-bg)';
      msg.style.borderColor = 'var(--danger-border)';
      msg.style.color = 'var(--danger-text)';
      msg.textContent = t('errInvalidEmail');
      msg.classList.remove('hidden');
    }
  });

  $('localModeBtn').addEventListener('click', async () => {
    await store.enterLocalMode();
    if (!store.data.members.length) {
      showToast(t('tryLocalHint'), 'default', 3000);
    }
  });

  // Member form submit
  $('memberForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('saveMemberBtn');
    btn.disabled = true;
    try {
      const id = $('mId').value;
      const payload = {
        name: $('mName').value.trim(),
        relation: $('mRelation').value,
        birthDate: $('mBirth').value,
        bloodType: $('mBlood').value,
        weightKg: $('mWeight').value.trim(),
        heightCm: $('mHeight').value.trim(),
        allergies: $('mAllergies').value.trim(),
        chronic: $('mChronic').value.trim(),
        surgeries: $('mSurgeries').value.trim(),
        emergencyName: $('mEmergName').value.trim(),
        emergencyPhone: $('mEmergPhone').value.trim()
      };
      await store.saveItem('members', id || null, payload, !id);
      closeModal('memberModal');
      showToast(t('save') + ' ✓', 'success');
    } catch { showToast(t('opError'), 'error'); }
    finally { btn.disabled = false; }
  });

  // Record attachment inputs
  $('rCameraFile').addEventListener('change', (e) => { handleImageFiles(e.target.files); e.target.value = ''; });
  $('rGalleryFile').addEventListener('change', (e) => { handleImageFiles(e.target.files); e.target.value = ''; });
  $('rPdfFile').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const pdf = await readPdfAsDataUrl(file, 650);
      pendingAttachments.push({ id: uid('att'), ...pdf });
      renderAttachmentPreviews();
    } catch (err) {
      showToast(err?.message === 'pdf_too_large' ? t('pdfTooLarge') : t('opError'), 'warning', 4500);
    }
  });

  // Record form submit
  $('recordForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('saveRecordBtn');
    btn.disabled = true;
    btn.textContent = t('saving');
    try {
      const id = $('rId').value;
      const memberId = $('rMember').value;
      const recId = id || uid('rec');

      // Handle removed existing attachments
      for (const rmId of removedExistingIds) {
        await store.deleteAttachment(rmId);
      }
      const keptIds = existingAttachments.filter((a) => !removedExistingIds.has(a.id)).map((a) => a.id);

      // Save new attachments
      const newIds = [];
      for (const att of pendingAttachments) {
        await store.saveAttachment(att.id, {
          recordId: recId,
          memberId,
          dataUrl: att.dataUrl,
          mimeType: att.mimeType,
          name: att.name,
          sizeKB: att.sizeKB
        });
        newIds.push(att.id);
      }
      const finalAttIds = [...keptIds, ...newIds];

      const payload = {
        memberId,
        type: $('rType').value,
        date: $('rDate').value,
        specialty: $('rSpecialty').value.trim(),
        doctor: $('rDoctor').value.trim(),
        cost: $('rCost').value.trim(),
        diagnosis: $('rDiagnosis').value.trim(),
        notes: $('rNotes').value.trim(),
        hasAttachment: finalAttIds.length > 0,
        attachmentIds: finalAttIds
      };
      await store.saveItem('records', recId, payload, !id);

      // Optional auto follow-up appointment
      const followUp = $('rFollowUp').value;
      if (!id && followUp) {
        await store.saveItem('appointments', null, {
          memberId,
          title: `${payload.specialty}${payload.diagnosis ? ' — ' + payload.diagnosis : ''}`,
          date: followUp,
          time: '',
          location: payload.doctor,
          notes: payload.notes,
          done: false
        }, true);
      }

      closeModal('recordModal');
      showToast(t('recordSaved'), 'success');
    } catch { showToast(t('opError'), 'error'); }
    finally { btn.disabled = false; btn.textContent = t('save'); }
  });

  // Med form submit
  $('medForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('saveMedBtn');
    btn.disabled = true;
    try {
      const id = $('medId').value;
      const existing = id ? store.data.medications.find((x) => x.id === id) : null;
      const slots = Array.from(document.querySelectorAll('#medSlotChips .chip.active')).map((el) => el.dataset.slotChip);
      await store.saveItem('medications', id || null, {
        memberId: $('medMember').value,
        name: $('medName').value.trim(),
        dosage: $('medDosage').value.trim(),
        foodTiming: $('medFood').value,
        slots: slots.length ? slots : ['morning'],
        doctor: $('medDoctor').value.trim(),
        refillDate: $('medRefill').value,
        notes: $('medNotes').value.trim(),
        active: existing ? existing.active !== false : true
      }, !id);
      closeModal('medModal');
      showToast(t('medSaved'), 'success');
    } catch { showToast(t('opError'), 'error'); }
    finally { btn.disabled = false; }
  });

  // Vital form submit
  $('vitalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('saveVitalBtn');
    btn.disabled = true;
    try {
      const id = $('vId').value;
      await store.saveItem('vitals', id || null, {
        memberId: currentMemberId || (store.data.members[0] && store.data.members[0].id),
        name: $('vName').value.trim(),
        value: $('vValue').value.trim(),
        unit: $('vUnit').value.trim(),
        date: $('vDate').value,
        notes: $('vNotes').value.trim()
      }, !id);
      closeModal('vitalModal');
      showToast(t('vitalSaved'), 'success');
    } catch { showToast(t('opError'), 'error'); }
    finally { btn.disabled = false; }
  });

  // Appointment form submit
  $('apptForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('saveApptBtn');
    btn.disabled = true;
    try {
      const id = $('aId').value;
      const existing = id ? store.data.appointments.find((x) => x.id === id) : null;
      await store.saveItem('appointments', id || null, {
        memberId: $('aMember').value,
        title: $('aTitle').value.trim(),
        date: $('aDate').value,
        time: $('aTime').value,
        location: $('aLocation').value.trim(),
        notes: $('aNotes').value.trim(),
        done: existing ? Boolean(existing.done) : false
      }, !id);
      closeModal('apptModal');
      showToast(t('apptSaved'), 'success');
    } catch { showToast(t('opError'), 'error'); }
    finally { btn.disabled = false; }
  });

  // Doctor view actions
  $('docShareBtn').addEventListener('click', async () => {
    const m = getMember(currentDoctorMemberId);
    if (!m) return;
    const res = await shareOrCopy(m.name, buildDoctorSummaryText(m));
    if (res === 'copied') showToast(t('copied'), 'success');
  });
  $('docCopyBtn').addEventListener('click', async () => {
    const m = getMember(currentDoctorMemberId);
    if (!m) return;
    await navigator.clipboard?.writeText(buildDoctorSummaryText(m)).catch(() => {});
    showToast(t('copied'), 'success');
  });
  $('docWhatsappBtn').addEventListener('click', () => {
    const m = getMember(currentDoctorMemberId);
    if (!m) return;
    const url = `https://wa.me/?text=${encodeURIComponent(buildDoctorSummaryText(m))}`;
    window.open(url, '_blank', 'noopener');
  });
  $('docPrintBtn').addEventListener('click', () => {
    const m = getMember(currentDoctorMemberId);
    if (!m) return;
    $('printArea').innerHTML = buildPrintableMemberHtml(m);
    if (window.MediVaultNative && typeof window.MediVaultNative.printPage === 'function') {
      window.MediVaultNative.printPage(`MediVault-${m.name}`);
    } else {
      window.print();
    }
  });

  // Settings actions
  document.querySelectorAll('#themeSeg .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      themePref = btn.dataset.themeVal;
      localStorage.setItem('mv_theme', themePref);
      applyTheme();
    });
  });
  document.querySelectorAll('#fontSeg .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      fontPref = btn.dataset.fontVal;
      localStorage.setItem('mv_font', fontPref);
      applyFont();
    });
  });

  $('copyFamilyCodeBtn').addEventListener('click', async () => {
    if (!store.familyId) return;
    await navigator.clipboard?.writeText(store.familyId).catch(() => {});
    showToast(t('copied'), 'success');
  });
  $('openJoinFamilyBtn').addEventListener('click', () => showModal('joinFamilyModal'));
  $('joinFamilyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await store.joinFamilySpace($('joinFamilyInput').value);
      closeModal('joinFamilyModal');
      showToast(t('familyJoined'), 'success');
      renderSettings();
    } catch { showToast(t('opError'), 'error'); }
  });
  $('resetOwnFamilyBtn').addEventListener('click', async () => {
    await store.resetToOwnFamilySpace();
    showToast(t('familyReset'), 'success');
    renderSettings();
  });

  $('claimLegacyBtn').addEventListener('click', async () => {
    try {
      await store.claimLegacyData();
      showToast(t('legacyClaimed'), 'success');
    } catch { showToast(t('opError'), 'error'); }
  });
  $('dismissLegacyBtn').addEventListener('click', () => {
    sessionStorage.setItem('mv_legacy_dismissed', '1');
    $('legacyBanner').classList.add('hidden');
  });

  $('togglePinBtn').addEventListener('click', () => {
    openPinScreen(localStorage.getItem('mv_pin_hash') ? 'remove' : 'set1');
  });
  $('pinPad').addEventListener('click', (e) => {
    const k = e.target.closest('[data-digit]');
    if (k) handlePinDigit(k.dataset.digit);
  });
  $('pinBackspaceBtn').addEventListener('click', () => {
    pinBuffer = pinBuffer.slice(0, -1);
    updatePinDots();
  });
  $('pinCancelBtn').addEventListener('click', () => {
    $('pinScreen').classList.add('hidden');
  });

  $('exportJsonBtn').addEventListener('click', async () => {
    try {
      const data = await store.exportFullBackup();
      downloadDataOrText(JSON.stringify(data, null, 2), `MediVault-Backup-${todayLocal()}.json`, 'application/json');
      showToast(t('exportDone'), 'success');
    } catch { showToast(t('opError'), 'error'); }
  });
  $('importJsonInput').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!(await askConfirm(t('importConfirm'), t('importJsonTitle'), t('save'), false))) return;
    try {
      const txt = await file.text();
      const obj = JSON.parse(txt);
      await store.importFullBackup(obj);
      showToast(t('importDone'), 'success');
    } catch { showToast(t('importError'), 'error'); }
  });
  $('printFamilyBtn').addEventListener('click', () => {
    if (!store.data.members.length) { showToast(t('noMembersTitle'), 'warning'); return; }
    $('printArea').innerHTML = store.data.members.map(buildPrintableMemberHtml).join('');
    if (window.MediVaultNative && typeof window.MediVaultNative.printPage === 'function') {
      window.MediVaultNative.printPage(`MediVault-Family-${todayLocal()}`);
    } else {
      window.print();
    }
  });

  $('openIosGuideBtn').addEventListener('click', () => showModal('iosGuideModal'));
  $('installNowBtn').addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice.catch(() => {});
      deferredInstallPrompt = null;
      $('installBanner').classList.add('hidden');
    } else {
      showModal('iosGuideModal');
    }
  });
  $('installCloseBtn').addEventListener('click', () => {
    localStorage.setItem('mv_install_dismissed', '1');
    $('installBanner').classList.add('hidden');
  });

  $('logoutBtn').addEventListener('click', async () => {
    if (await askConfirm(t('logoutConfirm'), t('logout'), t('logout'), true)) {
      await store.signOut();
      pinUnlocked = false;
    }
  });

  $('confirmCancelBtn').addEventListener('click', () => resolveConfirm(false));
  $('confirmOkBtn').addEventListener('click', () => resolveConfirm(true));

  // Viewer controls
  $('vClose').addEventListener('click', closeViewer);
  $('vZoomIn').addEventListener('click', () => { imgScale = Math.min(5, imgScale + 0.35); applyViewerTransform(); });
  $('vZoomOut').addEventListener('click', () => { imgScale = Math.max(0.6, imgScale - 0.35); if (imgScale <= 1) { imgTx = 0; imgTy = 0; } applyViewerTransform(); });
  $('vRotate').addEventListener('click', () => { imgRot = (imgRot + 90) % 360; applyViewerTransform(); });
  $('vReset').addEventListener('click', () => { imgScale = 1; imgRot = 0; imgTx = 0; imgTy = 0; imgEnhanced = false; $('vEnhance').classList.remove('active'); applyViewerTransform(); });
  $('vEnhance').addEventListener('click', () => { imgEnhanced = !imgEnhanced; $('vEnhance').classList.toggle('active', imgEnhanced); applyViewerTransform(); });
  $('vPrev').addEventListener('click', () => { viewerIndex = (viewerIndex - 1 + viewerItems.length) % viewerItems.length; renderViewerItem(); });
  $('vNext').addEventListener('click', () => { viewerIndex = (viewerIndex + 1) % viewerItems.length; renderViewerItem(); });
  const dlCurrent = () => {
    const it = viewerItems[viewerIndex];
    if (!it) return;
    downloadDataOrText(it.dataUrl, it.name || `medivault-${Date.now()}.${it.mimeType === 'application/pdf' ? 'pdf' : 'jpg'}`, it.mimeType || 'image/jpeg');
    showToast(t('downloadStarted'), 'success');
  };
  $('vDownload').addEventListener('click', dlCurrent);
  $('viewerPdfDownload').addEventListener('click', dlCurrent);
  setupViewerGestures();

  // Online / Offline listeners
  window.addEventListener('online', updateStatusBar);
  window.addEventListener('offline', updateStatusBar);

  // PWA install event
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    renderInstallBanner();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    $('installBanner').classList.add('hidden');
  });

  // React to system theme changes
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (themePref === 'system') applyTheme();
    });
  }
}

// ============================================================================
// BOOT
// ============================================================================
applyTheme();
applyFont();
wireEvents();
applyLang();

store.onChange = () => {
  updateStatusBar();
  renderAll();
};

store.subscribeAuth(({ mode, user, firebaseUnavailable }) => {
  $('loadingScreen').classList.add('hidden');
  if (mode === 'cloud' || mode === 'local') {
    $('authScreen').classList.add('hidden');
    $('appShell').classList.remove('hidden');
    updateStatusBar();
    updateViewVisibility();
    renderAll();
    if (localStorage.getItem('mv_pin_hash') && !pinUnlocked) {
      openPinScreen('unlock');
    }
  } else {
    $('appShell').classList.add('hidden');
    $('authScreen').classList.remove('hidden');
    if (firebaseUnavailable) {
      showToast(t('errFirebaseOffline'), 'warning', 5000);
    }
  }
});
