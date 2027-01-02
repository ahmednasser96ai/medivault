// ============================================================================
// MediVault (ملفي الطبي) — Main Application Controller v2.1
// Complete offline-first PWA + Native Android AlarmManager integration
// ============================================================================

import {
  dict, SPECIALTY_PRESETS, VITAL_PRESETS, RELATION_OPTIONS, RECORD_TYPES,
  MED_SLOTS, ALARM_SOUNDS, WEEK_DAYS, VACCINE_PRESETS
} from './i18n.js';
import {
  escapeHtml, isSafeDataUrl, normalizeSearch, todayLocal, addDaysLocal,
  daysUntil, calcAge, calcBMI, formatDateDisplay, formatTime12h, getMonthShort,
  uid, sha256, hashPinPBKDF2, compressImageAdaptive, readPdfAsDataUrl, downloadDataOrText,
  generateICS, generateAllMedsICS, generateSingleMedICS, recordsToCSV,
  computeExpenseSummary, parseVitalNumber, classifyVitalStatus,
  renderSparklineSVG, avatarColorClass, shareOrCopy, passwordStrength
} from './utils.js';
import {
  unlockAudio, startRinging, stopRinging, slotToDefaultTime, timeToSlot,
  getMedTimes, isMedScheduledOnDate, getNextDoseInfo, scheduleSnooze,
  clearAllAlarmState, isNativeAndroid, getNotificationPermissionState,
  requestAllAlarmPermissions, showWebNotification, syncAlarmsToNativeAndroid,
  consumeNativeTakenLogs, testAlarmBell, findDueAlarms
} from './alarms.js';
import { generateMemberPdfDataUrl, generateFamilyPdfDataUrl, generateSingleRecordPdfDataUrl, generateTimelinePdfDataUrl } from './pdf.js';
import { MediVaultStore } from './store.js';

const store = new MediVaultStore();

// UI State
let lang = localStorage.getItem('mv_lang') || 'ar';
let themePref = localStorage.getItem('mv_theme') || 'system';
let fontPref = localStorage.getItem('mv_font') || 'normal';
let defaultAlarmSound = localStorage.getItem('mv_alarm_sound') || 'bell';
let activeNav = 'family';
let currentMemberId = null;
let currentMemberTab = 'records';
let timelineMemberFilter = 'all';
let timelineTypeFilter = 'all';
let memberRecordFilter = 'all';
let medFilter = 'active';
let expandedVitalGroups = new Set();
let deferredInstallPrompt = null;

// Record attachment staging
let pendingAttachments = [];
let existingAttachments = [];
let removedExistingIds = new Set();

// Med modal staged times & days
let medDraftTimes = ['08:00'];
let medDraftDays = [0, 1, 2, 3, 4, 5, 6];

// Viewer state
let viewerItems = [];
let viewerIndex = 0;
let viewerTitle = '';
let imgScale = 1, imgRot = 0, imgTx = 0, imgTy = 0, imgEnhanced = false;
let pinchStartDist = 0, pinchStartScale = 1, dragStart = null, lastTap = 0, swipeStartX = null;

// PIN state with brute-force cooldown & auto-relock
let pinMode = 'unlock'; // unlock | set1 | set2 | remove | change_verify
let pinBuffer = '';
let pinFirst = '';
let pinUnlocked = false;
let bgHiddenAt = 0;

// Alarm queue state
let alarmQueue = [];
let activeAlarm = null;
let alarmCheckInterval = null;

// Doctor view & confirm
let currentDoctorMemberId = null;
let doctorShowAll = false;
let confirmResolve = null;

const $ = (id) => document.getElementById(id);
const t = (k) => (dict[lang] && dict[lang][k]) || dict.ar[k] || k;
const getMember = (id) => store.data.members.find((m) => m.id === id);
const getTypeMeta = (val) => RECORD_TYPES.find((r) => r.value === val) || RECORD_TYPES[0];
const getRelationLabel = (val) => (RELATION_OPTIONS.find((r) => r.value === val) || {})[lang] || '';
const getSlotMeta = (val) => MED_SLOTS.find((s) => s.value === val) || MED_SLOTS[0];
const getFoodLabel = (val) => ({
  any: t('foodAny'), before: t('foodBefore'), after: t('foodAfter'), with: t('foodWith')
}[val] || '');

// ============================================================================
// TOAST & CONFIRM
// ============================================================================
let toastTimer = null;
function showToast(msg, type = 'default', duration = 2500) {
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
  const soundOpts = ALARM_SOUNDS.map((s) => `<option value="${s.value}">${escapeHtml(s[lang])}</option>`).join('');
  if ($('medSound')) {
    const prev = $('medSound').value || defaultAlarmSound;
    $('medSound').innerHTML = soundOpts;
    $('medSound').value = prev;
  }
  if ($('defaultSoundSelect')) {
    $('defaultSoundSelect').innerHTML = soundOpts;
    $('defaultSoundSelect').value = defaultAlarmSound;
  }
}

function populateMemberSelects(selectedId = '') {
  const opts = store.data.members.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`).join('');
  ['rMember', 'medMember', 'aMember'].forEach((id) => {
    const sel = $(id);
    if (!sel) return;
    sel.innerHTML = opts;
    if (selectedId && store.data.members.some((m) => m.id === selectedId)) sel.value = selectedId;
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
  if (el && !el.classList.contains('hidden')) el.classList.add('hidden');
}

function openViewer(items, startIdx = 0, title = '') {
  viewerItems = items.filter((it) => it && isSafeDataUrl(it.dataUrl));
  if (!viewerItems.length) { showToast(t('attachmentMissing'), 'warning'); return; }
  viewerIndex = Math.max(0, Math.min(viewerItems.length - 1, startIdx));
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
  const ids = [
    'confirmModal', 'doctorModal', 'memberModal', 'recordModal', 'medModal',
    'vitalModal', 'apptModal', 'resetPwModal', 'joinFamilyModal', 'iosGuideModal',
    'editNameModal', 'changePwModal', 'deleteAccModal'
  ];
  return ids.filter((id) => !$(id).classList.contains('hidden'));
}

window.__mvHandleBack = () => {
  if (!$('alarmRingModal').classList.contains('hidden')) {
    dismissActiveAlarm();
    return true;
  }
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
  if (currentMemberId) { goBackFromMember(); return true; }
  if (activeNav !== 'family') { switchNav('family'); return true; }
  return false;
};

window.addEventListener('popstate', () => {
  if (!$('viewerModal').classList.contains('hidden')) { closeViewer(); return; }
  const openModals = getOpenModalIds();
  if (openModals.length) {
    if (openModals[0] === 'confirmModal') resolveConfirm(false);
    else closeModal(openModals[0]);
    return;
  }
  if (currentMemberId) goBackFromMember();
});

function switchNav(nav) {
  activeNav = nav;
  currentMemberId = null;
  sessionStorage.setItem('mv_active_nav', nav);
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
  ['family', 'timeline', 'meds', 'appts', 'settings', 'member'].forEach((v) => {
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
    headerTitle.textContent = {
      family: t('appTitle'), timeline: t('navTimeline'), meds: t('navMeds'),
      appts: t('navAppts'), settings: t('navSettings')
    }[activeNav] || t('appTitle');
    fab.classList.toggle('hidden', activeNav === 'settings');
  }
}

// ============================================================================
// ALARM ENGINE: RINGING OVERLAY, SNOOZE, NATIVE SYNC
// ============================================================================
function startAlarmLoop() {
  if (alarmCheckInterval) clearInterval(alarmCheckInterval);
  const tick = () => {
    if (store.mode === 'none') return;
    const due = findDueAlarms({
      medications: store.data.medications,
      appointments: store.data.appointments,
      isTakenFn: (medId, slot, d) => store.isMedTaken(medId, slot, d)
    });
    if (due.length) {
      due.forEach((item) => alarmQueue.push(item));
      if (!activeAlarm) showNextAlarm();
    }
  };
  tick();
  alarmCheckInterval = setInterval(tick, 15000);
}

function showNextAlarm() {
  if (!alarmQueue.length) {
    activeAlarm = null;
    $('alarmRingModal').classList.add('hidden');
    stopRinging();
    return;
  }
  const item = alarmQueue.shift();
  activeAlarm = item;

  if (item.kind === 'med') {
    const med = store.data.medications.find((x) => x.id === item.medId);
    if (!med || med.active === false) { showNextAlarm(); return; }
    const m = getMember(med.memberId);
    const sound = med.alarmSound || defaultAlarmSound || 'bell';
    $('alarmRingTitle').textContent = t('alarmRingingTitle');
    $('alarmRingTime').textContent = formatTime12h(item.time, lang);
    $('alarmRingDetails').textContent = `${med.name}${m ? ' • ' + m.name : ''}`;
    $('alarmRingSub').textContent = [med.dosage, med.foodTiming && med.foodTiming !== 'any' ? getFoodLabel(med.foodTiming) : ''].filter(Boolean).join(' • ');
    $('alarmTakenBtn').classList.remove('hidden');
    $('alarmRingModal').classList.remove('hidden');

    startRinging(sound);
    showWebNotification({
      title: `🔔 ${t('alarmRingingTitle')} (${formatTime12h(item.time, lang)})`,
      body: `${med.name}${m ? ' — ' + m.name : ''}${med.dosage ? ' • ' + med.dosage : ''}`,
      tag: `mv_med_${med.id}_${item.time}`,
      data: { kind: 'med', medId: med.id, slot: item.slot, time: item.time },
      lang
    });
  } else if (item.kind === 'appt') {
    const a = store.data.appointments.find((x) => x.id === item.apptId);
    if (!a || a.done) { showNextAlarm(); return; }
    const m = getMember(a.memberId);
    $('alarmRingTitle').textContent = t('alarmApptTitle');
    $('alarmRingTime').textContent = formatTime12h(item.time, lang);
    $('alarmRingDetails').textContent = `${a.title}${m ? ' • ' + m.name : ''}`;
    $('alarmRingSub').textContent = [a.location, a.notes].filter(Boolean).join(' • ');
    $('alarmTakenBtn').classList.add('hidden');
    $('alarmRingModal').classList.remove('hidden');

    startRinging('chime', 18000);
    showWebNotification({
      title: `📅 ${t('alarmApptTitle')}`,
      body: `${a.title}${m ? ' — ' + m.name : ''} (${formatTime12h(item.time, lang)})`,
      tag: `mv_appt_${a.id}`,
      data: { kind: 'appt', apptId: a.id },
      lang
    });
  }
}

async function markActiveAlarmTaken() {
  const item = activeAlarm;
  stopRinging();
  if (item && item.kind === 'med') {
    await store.toggleMedLog(item.medId, item.slot, todayLocal(), true);
    showToast(`${t('markTaken')} ✓`, 'success');
  }
  showNextAlarm();
}

function snoozeActiveAlarm() {
  const item = activeAlarm;
  stopRinging();
  if (item) {
    scheduleSnooze(item, 10);
    showToast(t('alarmSnoozedToast'), 'warning');
  }
  showNextAlarm();
}

function dismissActiveAlarm() {
  stopRinging();
  showNextAlarm();
}

function syncNativeAlarms() {
  if (store.mode === 'none') return;
  syncAlarmsToNativeAndroid({
    medications: store.data.medications,
    appointments: store.data.appointments,
    members: store.data.members,
    soundDefault: defaultAlarmSound,
    lang
  });
}

async function applyPendingNativeTakenLogs() {
  const logs = consumeNativeTakenLogs();
  for (const entry of logs) {
    if (entry && entry.medId && entry.slot) {
      await store.toggleMedLog(entry.medId, entry.slot, entry.date || todayLocal(), true);
    }
  }
}

function handleQueryAlarmAction() {
  try {
    const params = new URLSearchParams(window.location.search);
    const act = params.get('alarmAction');
    const medId = params.get('medId');
    const slot = params.get('slot');
    if (act && medId && slot) {
      if (act === 'taken') store.toggleMedLog(medId, slot, todayLocal(), true);
      else if (act === 'snooze') scheduleSnooze({ kind: 'med', medId, slot, time: '' }, 10);
      history.replaceState({}, '', window.location.pathname);
    }
  } catch {}
}

// ============================================================================
// RENDERING
// ============================================================================
function renderAll() {
  updateApptsBadge();
  updateSyncBanners();
  renderInstallBanner();
  if (currentMemberId) renderMemberView();
  else if (activeNav === 'family') renderHome();
  else if (activeNav === 'timeline') renderTimeline();
  else if (activeNav === 'meds') renderAllMeds();
  else if (activeNav === 'appts') renderAppointments();
  else if (activeNav === 'settings') renderSettings();
}

function updateApptsBadge() {
  const today = todayLocal();
  const count = store.data.appointments.filter((a) => !a.done && a.date >= today).length;
  const badge = $('navApptsBadge');
  badge.textContent = count > 9 ? '9+' : String(count);
  badge.classList.toggle('hidden', count === 0);
}

function updateSyncBanners() {
  $('legacyBanner').classList.toggle('hidden', !(store.mode === 'cloud' && store.legacyCount > 0));
  const syncErr = $('syncErrorBanner');
  if (store.syncError === 'permission-denied') {
    syncErr.classList.remove('hidden');
    $('syncErrorText').textContent = lang === 'ar'
      ? 'تنبيه صلاحيات قاعدة البيانات (Firestore Rules): تأكد من تحديث قواعد الأمان للسماح بقراءة وكتابة ملفات العائلة.'
      : 'Firestore permission denied. Please publish the updated firestore.rules in Firebase Console.';
  } else {
    syncErr.classList.add('hidden');
  }
}

function renderInstallBanner() {
  const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  const dismissed = localStorage.getItem('mv_install_dismissed') === '1';
  const isIos = /iPad|iPhone|iPod/.test(navigator.userAgent) && !window.MSStream;
  const hide = isStandalone || dismissed || isNativeAndroid() || (!deferredInstallPrompt && !isIos);
  $('installBanner').classList.toggle('hidden', hide);
}


function renderSmartAlerts() {
  const box = $('smartAlertsBox');
  if (!box) return;
  const alerts = [];
  const today = todayLocal();

  store.data.medications.filter((m) => m.active !== false).forEach((med) => {
    const rDays = med.refillDate ? daysUntil(med.refillDate) : null;
    if (rDays !== null && rDays <= 7) {
      alerts.push({ kind: 'med', memberId: med.memberId, cls: rDays <= 0 ? 'badge-red' : 'badge-amber', text: `💊 ${med.name}: ${rDays <= 0 ? t('refillDue') : t('refillSoon')}` });
    }
    if (med.pillsRemaining !== undefined && med.pillsRemaining !== '' && med.pillsRemaining !== null && Number(med.pillsRemaining) <= 5) {
      alerts.push({ kind: 'med', memberId: med.memberId, cls: 'badge-red', text: `⚠️ ${med.name}: ${t('medPillsLeft')} ${med.pillsRemaining}` });
    }
  });

  store.data.appointments.filter((a) => !a.done).forEach((a) => {
    const d = daysUntil(a.date);
    if (d === 0 || d === 1) {
      alerts.push({ kind: 'appt', memberId: a.memberId, cls: d === 0 ? 'badge-red' : 'badge-blue', text: `📅 ${a.title} (${d === 0 ? t('todayLabel') : t('tomorrowLabel')})` });
    }
  });

  const seenVital = new Set();
  store.data.vitals.forEach((v) => {
    const k = `${v.memberId}|${normalizeSearch(v.name)}`;
    if (seenVital.has(k)) return;
    seenVital.add(k);
    const st = classifyVitalStatus(v.name, v.value);
    if (st === 'high' || st === 'low') {
      const m = getMember(v.memberId);
      alerts.push({ kind: 'vital', memberId: v.memberId, cls: st === 'high' ? 'badge-red' : 'badge-amber', text: `📊 ${m ? m.name + ': ' : ''}${v.name} ${v.value}` });
    }
  });

  if (!alerts.length) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  box.innerHTML = alerts.slice(0, 6).map((al) =>
    `<button type="button" class="badge ${al.cls}" style="cursor:pointer;padding:6px 10px;" data-action="search-jump" data-kind="${al.kind}" data-member="${escapeHtml(al.memberId)}" data-id="">${escapeHtml(al.text)}</button>`
  ).join('');
}

// ---------- VIEW 1: FAMILY HOME ----------
function renderHome() {
  const today = todayLocal();
  const activeMeds = store.data.medications.filter((m) => m.active !== false);
  const upcomingAppts = store.data.appointments.filter((a) => !a.done && a.date >= today);

  renderSmartAlerts();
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
        hits.push({ kind: 'record', id: r.id, memberId: r.memberId, icon: tm.icon, title: `${m ? m.name + ' • ' : ''}${r.specialty || tm[lang]}`, sub: [r.date, r.doctor, r.diagnosis].filter(Boolean).join(' • ') });
      }
    });
    store.data.medications.forEach((med) => {
      if (normalizeSearch(`${med.name} ${med.dosage} ${med.doctor} ${med.notes}`).includes(q)) {
        const m = getMember(med.memberId);
        hits.push({ kind: 'med', id: med.id, memberId: med.memberId, icon: '💊', title: med.name, sub: [m ? m.name : '', med.dosage].filter(Boolean).join(' • ') });
      }
    });
    store.data.vitals.forEach((v) => {
      if (normalizeSearch(`${v.name} ${v.value} ${v.notes}`).includes(q)) {
        const m = getMember(v.memberId);
        hits.push({ kind: 'vital', id: v.id, memberId: v.memberId, icon: '📊', title: `${v.name}: ${v.value} ${v.unit || ''}`, sub: [m ? m.name : '', v.date].filter(Boolean).join(' • ') });
      }
    });
    store.data.appointments.forEach((a) => {
      if (normalizeSearch(`${a.title} ${a.location} ${a.notes}`).includes(q)) {
        const m = getMember(a.memberId);
        hits.push({ kind: 'appt', id: a.id, memberId: a.memberId, icon: '📅', title: a.title, sub: [m ? m.name : '', a.date, a.time].filter(Boolean).join(' • ') });
      }
    });

    resBox.classList.remove('hidden');
    resBox.innerHTML = hits.length
      ? hits.slice(0, 10).map((h) => `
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
        `).join('')
      : `<div class="form-hint" style="text-align:center;padding:8px;">${escapeHtml(t('searchNoResults'))}</div>`;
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

// ---------- VIEW 2: TIMELINE + EXPENSES ----------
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

  const spend = computeExpenseSummary(list);
  const expEl = $('expenseSummary');
  if (spend.total > 0) {
    expEl.classList.remove('hidden');
    expEl.innerHTML = `
      <div class="expense-box"><span class="form-hint">${escapeHtml(t('monthlySpend'))}</span><strong class="expense-val tabular">${spend.thisMonth.toLocaleString()}</strong></div>
      <div class="expense-box"><span class="form-hint">${escapeHtml(t('totalSpend'))}</span><strong class="expense-val tabular">${spend.total.toLocaleString()}</strong></div>
    `;
  } else {
    expEl.classList.add('hidden');
  }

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
            <button type="button" class="btn btn-ghost btn-xs" title="PDF" data-action="pdf-record" data-id="${escapeHtml(r.id)}">📄 PDF</button>
            <button type="button" class="icon-btn icon-btn-sm" title="${escapeHtml(t('edit'))}" data-action="edit-record" data-id="${escapeHtml(r.id)}">✏️</button>
            <button type="button" class="icon-btn icon-btn-sm icon-btn-danger" title="${escapeHtml(t('delete'))}" data-action="delete-record" data-id="${escapeHtml(r.id)}">🗑️</button>
          </div>
        </div>
      </article>
    `;
  }).join('');
}

// ---------- VIEW 3: MEDICATIONS + ALARM CENTER + 7-DAY ADHERENCE ----------
function renderMedAlarmBanner() {
  const banner = $('medAlarmBanner');
  const perm = getNotificationPermissionState();
  const isOk = perm.platform === 'android' ? (perm.notifications && perm.exactAlarm) : perm.notifications;
  banner.className = `alarm-banner ${isOk ? '' : 'alarm-banner-warn'}`;

  const statusLine = perm.platform === 'android'
    ? (isOk ? t('alarmAndroidNativeOk') : (!perm.notifications ? t('alarmPermNeeded') : t('alarmExactWarn')))
    : (perm.notifications ? t('alarmPermEnabled') : t('alarmPermNeeded'));

  banner.innerHTML = `
    <div class="row-between" style="align-items:flex-start;">
      <div>
        <strong style="font-size:0.88rem;">🔔 ${escapeHtml(t('alarmSectionTitle'))}</strong>
        <div class="form-hint" style="margin-top:2px;color:${isOk ? 'var(--success-text)' : 'var(--warning-text)'};font-weight:700;">${escapeHtml(statusLine)}</div>
      </div>
      ${!isOk ? `<button type="button" class="btn btn-primary btn-xs" data-action="enable-alerts">${escapeHtml(t('enableAlertsBtn'))}</button>` : ''}
    </div>
    <div class="row-wrap">
      <button type="button" class="btn btn-soft btn-xs" data-action="test-bell">🔔 ${escapeHtml(t('testBellBtn'))}</button>
      <button type="button" class="btn btn-secondary btn-xs" data-action="export-all-meds-ics">📆 ${escapeHtml(t('exportAllMedsIcs'))}</button>
    </div>
  `;
}

function renderAllMeds() {
  renderMedAlarmBanner();

  const filterRow = $('medFilterRow');
  filterRow.innerHTML = [
    ['active', t('filterActive')], ['stopped', t('medStopped')], ['all', t('all')]
  ].map(([k, lbl]) => `<button type="button" class="chip chip-sm ${medFilter === k ? 'active' : ''}" data-action="med-filter" data-val="${k}">${escapeHtml(lbl)}</button>`).join('');

  const today = todayLocal();
  const activeMeds = store.data.medications.filter((m) => m.active !== false);
  let totalDoses = 0, takenDoses = 0;
  activeMeds.forEach((med) => {
    if (!isMedScheduledOnDate(med, today)) return;
    getMedTimes(med).forEach((tm) => {
      totalDoses++;
      if (store.isMedTaken(med.id, timeToSlot(tm), today)) takenDoses++;
    });
  });

  const progCard = $('medProgressCard');
  if (totalDoses > 0) {
    const pct = Math.round((takenDoses / totalDoses) * 100);
    // 7-day adherence strip
    const dayLabels = [];
    for (let i = 6; i >= 0; i--) {
      const ds = addDaysLocal(today, -i);
      const dObj = new Date(ds + 'T12:00:00');
      const wd = WEEK_DAYS.find((w) => w.val === dObj.getDay());
      let dTotal = 0, dTaken = 0;
      activeMeds.forEach((med) => {
        if (!isMedScheduledOnDate(med, ds)) return;
        getMedTimes(med).forEach((tm) => {
          dTotal++;
          if (store.isMedTaken(med.id, timeToSlot(tm), ds)) dTaken++;
        });
      });
      const cls = dTotal > 0 && dTaken >= dTotal ? 'full' : (dTaken > 0 ? 'partial' : '');
      dayLabels.push(`<div class="adh-day ${cls} ${i === 0 ? 'today' : ''}"><span>${escapeHtml(wd ? wd[lang] : '')}</span><span class="adh-dot"></span></div>`);
    }

    progCard.classList.remove('hidden');
    progCard.innerHTML = `
      <div class="row-between">
        <div>
          <strong style="font-size:0.9rem;">${escapeHtml(t('todayProgress'))}</strong>
          <div class="form-hint">${escapeHtml(t('adherence7d'))}</div>
        </div>
        <div class="row" style="gap:8px;">
          <span class="badge badge-green tabular">${takenDoses} / ${totalDoses}</span>
          <strong style="font-size:1.25rem;color:var(--brand-700);" class="tabular">${pct}%</strong>
        </div>
      </div>
      <div class="progress-bar-bg"><div class="progress-bar-fill" style="width:${pct}%;"></div></div>
      <div class="adherence-strip">${dayLabels.join('')}</div>
    `;
  } else {
    progCard.classList.add('hidden');
  }

  const filtered = store.data.medications.filter((m) =>
    medFilter === 'active' ? m.active !== false : medFilter === 'stopped' ? m.active === false : true
  );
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
    const times = getMedTimes(med);
    const refillDays = med.refillDate ? daysUntil(med.refillDate) : null;
    const refillBadge = refillDays !== null && isActive
      ? (refillDays <= 0 ? `<span class="badge badge-red">⚠️ ${escapeHtml(t('refillDue'))}</span>`
        : refillDays <= 7 ? `<span class="badge badge-amber">⏳ ${escapeHtml(t('refillSoon'))} (${refillDays})</span>` : '') : '';
    const hasPills = med.pillsRemaining !== undefined && med.pillsRemaining !== '' && med.pillsRemaining !== null;
    const pillsCount = hasPills ? Number(med.pillsRemaining) : null;
    const pillsBadge = hasPills && isActive
      ? `<span class="badge ${pillsCount <= 5 ? 'badge-red' : 'badge-muted'} tabular">${escapeHtml(t('medPillsLeft'))}: ${pillsCount}${pillsCount <= 5 ? ' • ' + escapeHtml(t('medPillsLow')) : ''}</span>` : '';
    const next = isActive ? getNextDoseInfo(med) : null;

    return `
      <div class="card med-card ${isActive ? '' : 'stopped'}">
        <div class="row-between" style="align-items:flex-start;">
          <div style="min-width:0;">
            <div class="row-wrap">
              <span class="med-name">${med.reminderEnabled !== false && isActive ? '🔔 ' : ''}${escapeHtml(med.name)}</span>
              ${showMember && m ? `<span class="badge badge-muted">${escapeHtml(m.name)}</span>` : ''}
              ${refillBadge}
              ${pillsBadge}
            </div>
            <div class="med-sub">
              ${escapeHtml([med.dosage, med.foodTiming && med.foodTiming !== 'any' ? getFoodLabel(med.foodTiming) : '', med.doctor].filter(Boolean).join(' • '))}
            </div>
            ${next ? `<div class="form-hint" style="margin-top:3px;color:var(--brand-700);font-weight:700;">⏰ ${escapeHtml(t('nextDoseLabel'))} <span>${escapeHtml(formatTime12h(next.time, lang))}</span>${next.dayOffset === 1 ? ' (' + escapeHtml(t('tomorrowLabel')) + ')' : ''}</div>` : ''}
            ${med.notes ? `<div class="form-hint" style="margin-top:3px;">${escapeHtml(med.notes)}</div>` : ''}
          </div>
          <div class="row" style="gap:5px;flex-shrink:0;">
            <button type="button" class="btn btn-xs ${isActive ? 'btn-soft' : 'btn-secondary'}" data-action="toggle-med" data-id="${escapeHtml(med.id)}" data-active="${isActive ? '0' : '1'}">${escapeHtml(isActive ? t('medActive') : t('medStopped'))}</button>
            <button type="button" class="icon-btn icon-btn-sm" data-action="edit-med" data-id="${escapeHtml(med.id)}">✏️</button>
            <button type="button" class="icon-btn icon-btn-sm icon-btn-danger" data-action="delete-med" data-id="${escapeHtml(med.id)}">🗑️</button>
          </div>
        </div>
        ${isActive ? `
          <div class="row-between" style="margin-top:10px;padding-top:9px;border-top:1px solid var(--border);flex-wrap:wrap;gap:6px;">
            <div class="row-wrap" style="gap:6px;">
              ${times.map((tm) => {
                const slot = timeToSlot(tm);
                const checked = store.isMedTaken(med.id, slot, today);
                return `
                  <button type="button" class="btn btn-xs ${checked ? 'btn-primary' : 'btn-secondary'}" data-action="check-med-slot" data-id="${escapeHtml(med.id)}" data-slot="${slot}">
                    <span>${checked ? '✓' : '⏰'}</span>
                    <span>${escapeHtml(formatTime12h(tm, lang))}</span>
                  </button>
                `;
              }).join('')}
            </div>
            <button type="button" class="btn btn-ghost btn-xs" data-action="export-med-ics" data-id="${escapeHtml(med.id)}" title="${escapeHtml(t('exportMedIcs'))}">📆 <span dir="ltr" style="unicode-bidi:isolate;">.ics</span></button>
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

  container.innerHTML = list.map((a) => {
    const m = getMember(a.memberId);
    const dayNum = a.date ? a.date.slice(8, 10) : '--';
    const mon = a.date ? getMonthShort(a.date, lang) : '';
    const dLeft = daysUntil(a.date);
    const isPast = a.done || (dLeft !== null && dLeft < 0);
    const relTag = a.done ? `<span class="badge badge-green">✓ ${escapeHtml(t('apptDone'))}</span>`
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
            <strong style="font-size:0.92rem;${a.done ? 'text-decoration:line-through;color:var(--text-muted);' : ''}">${a.remindEnabled !== false && !a.done ? '🔔 ' : ''}${escapeHtml(a.title)}</strong>
            ${relTag}
          </div>
          <div class="form-hint" style="margin-top:2px;">
            ${escapeHtml([showMember && m ? m.name : '', a.time ? formatTime12h(a.time, lang) : '', a.location].filter(Boolean).join(' • '))}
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

  $('cloudAccountActions').classList.toggle('hidden', isLocal);
  $('familySpaceBlock').classList.toggle('hidden', isLocal);
  $('clearLocalBtn').classList.toggle('hidden', !isLocal);
  $('deleteAccountBtn').classList.toggle('hidden', isLocal);

  if (!isLocal && store.familyId) {
    $('familyCodeDisplay').textContent = store.inviteCode || store.familyId;
    const isJoinedOther = store.user && store.familyId !== store.user.uid;
    $('resetOwnFamilyBtn').classList.toggle('hidden', !isJoinedOther);
    $('regenInviteBtn').classList.toggle('hidden', isJoinedOther);
  }

  const perm = getNotificationPermissionState();
  const isOk = perm.platform === 'android' ? (perm.notifications && perm.exactAlarm) : perm.notifications;
  $('settingsAlarmStatus').textContent = isOk ? t('alarmPermEnabled') : t('alarmPermNeeded');
  $('settingsAlarmSub').textContent = perm.platform === 'android'
    ? (perm.exactAlarm ? t('alarmExactOk') : t('alarmExactWarn'))
    : t('alarmIosHint');
  $('settingsEnableAlertsBtn').classList.toggle('hidden', isOk);
  if ($('defaultSoundSelect')) $('defaultSoundSelect').value = defaultAlarmSound;

  const hasPin = Boolean(localStorage.getItem('mv_pin_v3') || localStorage.getItem('mv_pin_hash'));
  const privRow = $('privacyScreenRow');
  if (privRow) {
    const isAnd = Boolean(window.MediVaultNative && typeof window.MediVaultNative.setPrivacyScreen === 'function');
    privRow.classList.toggle('hidden', !isAnd);
    $('privacyScreenToggle').checked = localStorage.getItem('mv_privacy_screen') === '1';
  }
  $('pinStatusLabel').textContent = hasPin ? t('pinLockEnabled') : t('pinLockDisabled');
  $('togglePinBtn').textContent = hasPin ? t('removePin') : t('setPin');
  $('togglePinBtn').className = `btn btn-sm ${hasPin ? 'btn-danger' : 'btn-soft'}`;
  $('changePinBtn').classList.toggle('hidden', !hasPin);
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
      ${m.weightKg ? `<span class="badge badge-muted tabular" dir="ltr" style="unicode-bidi:isolate;">${escapeHtml(m.weightKg)} kg</span>` : ''}
      ${m.heightCm ? `<span class="badge badge-muted tabular" dir="ltr" style="unicode-bidi:isolate;">${escapeHtml(m.heightCm)} cm</span>` : ''}
      ${bmi ? `<span class="badge badge-teal tabular">${escapeHtml(t('bmiLabel'))}: ${bmi}</span>` : ''}
      ${m.chronic ? `<span class="badge badge-amber">${escapeHtml(t('chronicLabel'))} ${escapeHtml(m.chronic)}</span>` : ''}
    </div>
    ${m.surgeries ? `<div class="form-hint" style="margin-top:8px;"><strong>${escapeHtml(t('surgeriesLabel'))}</strong> ${escapeHtml(m.surgeries)}</div>` : ''}
    <div class="row-wrap" style="margin-top:12px;">
      <button type="button" class="btn btn-primary btn-sm" style="flex:1;" data-action="open-doctor" data-id="${escapeHtml(m.id)}">🩺 ${escapeHtml(t('doctorView'))}</button>
      <button type="button" class="btn btn-soft btn-sm" data-action="pdf-member" data-id="${escapeHtml(m.id)}">📄 PDF</button>
      ${m.emergencyPhone ? `<a href="tel:${encodeURIComponent(m.emergencyPhone)}" class="emergency-call">📞 ${escapeHtml(m.emergencyName || t('call'))}</a>` : ''}
    </div>
  `;

  document.querySelectorAll('#memberTabs .seg-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mtab === currentMemberTab);
  });
  ['records', 'meds', 'vitals', 'appts'].forEach((k) => {
    $(`mpanel-${k}`).classList.toggle('hidden', k !== currentMemberTab);
  });

  $('memberRecordFilters').innerHTML = [
    `<button type="button" class="chip chip-sm ${memberRecordFilter === 'all' ? 'active' : ''}" data-action="mr-filter" data-val="all">${escapeHtml(t('all'))}</button>`,
    ...RECORD_TYPES.map((r) => `<button type="button" class="chip chip-sm ${memberRecordFilter === r.value ? 'active' : ''}" data-action="mr-filter" data-val="${r.value}">${r.icon} ${escapeHtml(r[lang])}</button>`)
  ].join('');

  const q = normalizeSearch($('memberRecordSearch').value || '');
  const mRecs = store.data.records
    .filter((r) => r.memberId === currentMemberId)
    .filter((r) => memberRecordFilter === 'all' || r.type === memberRecordFilter)
    .filter((r) => !q || normalizeSearch(`${r.specialty} ${r.doctor} ${r.diagnosis} ${r.notes}`).includes(q));
  renderRecordCards($('memberRecordsList'), mRecs, false);

  renderMedCards($('memberMedsList'), store.data.medications.filter((x) => x.memberId === currentMemberId), false);
  renderMemberVitals();
  renderApptList($('memberApptsList'), store.data.appointments.filter((a) => a.memberId === currentMemberId), false, true);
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
    const pts = sortedAsc.map((item) => ({ value: parseVitalNumber(item.value), label: `${item.date} (${item.value})` })).filter((p) => p.value !== null);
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
          <div class="vital-latest tabular">${escapeHtml(latest.value)}<span style="font-size:0.75rem;color:var(--text-muted);font-weight:700;">${escapeHtml(latest.unit || g.unit || '')}</span></div>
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
                  <strong class="tabular" dir="ltr" style="unicode-bidi:isolate;">${escapeHtml(v.value)} ${escapeHtml(v.unit || '')}</strong>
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
// MODALS & FORM BUILDERS
// ============================================================================
function openMemberModal(id = null) {
  $('memberForm').reset();
  $('mBirth').max = todayLocal();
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

function updateVaccineChipsVisibility() {
  const isVac = $('rType').value === 'vaccine';
  $('vaccineChipsWrap').classList.toggle('hidden', !isVac);
  if (isVac) {
    $('vaccineChips').innerHTML = VACCINE_PRESETS[lang].map((v) =>
      `<button type="button" class="chip chip-sm" data-action="pick-vaccine" data-val="${escapeHtml(v)}">💉 ${escapeHtml(v)}</button>`
    ).join('');
  }
}

async function openRecordModal(id = null, prefill = null) {
  if (!store.data.members.length) { showToast(t('noMembersTitle'), 'warning'); openMemberModal(); return; }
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
        existingAttachments = (await store.getAttachmentsForRecord(r)).filter((a) => isSafeDataUrl(a.dataUrl));
        renderAttachmentPreviews();
      }
    }
  }
  updateVaccineChipsVisibility();
  showModal('recordModal');
}

function renderAttachmentPreviews() {
  const activeExisting = existingAttachments.filter((a) => !removedExistingIds.has(a.id) && isSafeDataUrl(a.dataUrl));
  $('rExistingWrap').classList.toggle('hidden', activeExisting.length === 0);
  $('rExistingGrid').innerHTML = activeExisting.map((a) => `
    <div class="preview-item">
      ${a.mimeType === 'application/pdf'
        ? `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;font-size:0.7rem;padding:4px;text-align:center;">📄<br>${escapeHtml(a.name || 'PDF')}</div>`
        : `<img src="${escapeHtml(a.dataUrl)}" alt="" />`}
      <button type="button" class="preview-remove" data-action="rm-existing-att" data-id="${escapeHtml(a.id)}">✕</button>
    </div>
  `).join('');

  $('rPendingWrap').classList.toggle('hidden', pendingAttachments.length === 0);
  $('rPendingGrid').innerHTML = pendingAttachments.map((a, idx) => `
    <div class="preview-item">
      ${a.mimeType === 'application/pdf'
        ? `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;font-size:0.7rem;padding:4px;text-align:center;">📄<br>${escapeHtml(a.name || 'PDF')}</div>`
        : `<img src="${escapeHtml(a.dataUrl)}" alt="" />`}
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
      if (isSafeDataUrl(compressed.dataUrl)) pendingAttachments.push({ id: uid('att'), ...compressed });
    } catch { showToast(t('opError'), 'error'); }
  }
  renderAttachmentPreviews();
}

function renderMedDraftTimes() {
  $('medTimesList').innerHTML = medDraftTimes.map((tm, idx) => `
    <div class="time-row">
      <input type="time" class="input" data-med-time-idx="${idx}" value="${escapeHtml(tm)}" required />
      ${medDraftTimes.length > 1 ? `<button type="button" class="icon-btn icon-btn-sm icon-btn-danger" data-action="rm-med-time" data-idx="${idx}">✕</button>` : ''}
    </div>
  `).join('');
}

function renderMedDraftDays() {
  $('medDaysChips').innerHTML = WEEK_DAYS.map((d) =>
    `<button type="button" class="day-chip ${medDraftDays.includes(d.val) ? 'active' : ''}" data-day-val="${d.val}">${escapeHtml(d[lang])}</button>`
  ).join('');
}

function openMedModal(id = null) {
  if (!store.data.members.length) { showToast(t('noMembersTitle'), 'warning'); openMemberModal(); return; }
  $('medForm').reset();
  populateMemberSelects(currentMemberId || store.data.members[0].id);
  populateSelectOptions();
  $('medId').value = id || '';
  $('medModalTitle').textContent = id ? t('editMed') : t('addMed');
  $('medRemindEnabled').checked = true;
  $('medSound').value = defaultAlarmSound;
  $('medStartDate').value = todayLocal();
  medDraftTimes = ['08:00'];
  medDraftDays = [0, 1, 2, 3, 4, 5, 6];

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
      $('medStartDate').value = med.startDate || '';
      $('medEndDate').value = med.endDate || '';
      $('medPills').value = (med.pillsRemaining !== undefined && med.pillsRemaining !== null) ? med.pillsRemaining : '';
      $('medRemindEnabled').checked = med.reminderEnabled !== false;
      $('medSound').value = med.alarmSound || defaultAlarmSound;
      medDraftTimes = getMedTimes(med);
      medDraftDays = Array.isArray(med.daysOfWeek) && med.daysOfWeek.length ? [...med.daysOfWeek] : [0, 1, 2, 3, 4, 5, 6];
    }
  }

  $('medQuickSlots').innerHTML = MED_SLOTS.map((s) =>
    `<button type="button" class="chip chip-sm" data-action="quick-med-slot" data-time="${slotToDefaultTime(s.value)}">${s.icon} ${escapeHtml(s[lang])} (${slotToDefaultTime(s.value)})</button>`
  ).join('');
  renderMedDraftTimes();
  renderMedDraftDays();
  showModal('medModal');
}

function openVitalModal(id = null, presetName = '', presetUnit = '') {
  if (!store.data.members.length) { showToast(t('noMembersTitle'), 'warning'); openMemberModal(); return; }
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
  if (!store.data.members.length) { showToast(t('noMembersTitle'), 'warning'); openMemberModal(); return; }
  $('apptForm').reset();
  populateMemberSelects(currentMemberId || store.data.members[0].id);
  $('aId').value = id || '';
  $('aDate').value = todayLocal();
  $('aRemindEnabled').checked = true;
  $('aLeadMins').value = '120';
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
      $('aRemindEnabled').checked = a.remindEnabled !== false;
      $('aLeadMins').value = String(a.remindLeadMins ?? 120);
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
  const lines = [`🩺 *${t('doctorView')} — ${m.name}*`];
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
  if (!getMember(memberId)) return;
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
          ${Array.from(latestVitals.values()).map((v) => `<span class="badge badge-teal tabular" style="font-size:0.78rem;padding:5px 10px;">${escapeHtml(v.name)}: <span dir="ltr" style="unicode-bidi:isolate;">${escapeHtml(v.value)} ${escapeHtml(v.unit || '')}</span></span>`).join('')}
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
  if (toggleBtn) toggleBtn.addEventListener('click', () => { doctorShowAll = !doctorShowAll; renderDoctorViewContent(); });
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
        <div style="font-size:9pt;color:#64748b;text-align:end;">Doctor House<br>${escapeHtml(todayLocal())}</div>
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

function triggerPrint(jobName) {
  if (window.MediVaultNative && typeof window.MediVaultNative.printPage === 'function') {
    window.MediVaultNative.printPage(jobName);
  } else {
    window.print();
  }
}

// ============================================================================
// FULLSCREEN VIEWER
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
  if (isPdf) $('viewerPdfName').textContent = item.name || 'document.pdf';
  else { $('viewerImg').src = item.dataUrl; applyViewerTransform(); }
  $('viewerCaption').textContent = viewerTitle || item.name || '';
  $('viewerCounter').textContent = viewerItems.length > 1 ? `${viewerIndex + 1} / ${viewerItems.length}` : '';
  $('vPrev').classList.toggle('hidden', viewerItems.length <= 1);
  $('vNext').classList.toggle('hidden', viewerItems.length <= 1);
}

function setupViewerGestures() {
  const stage = $('viewerStage');
  stage.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      pinchStartDist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      pinchStartScale = imgScale;
    } else if (e.touches.length === 1) {
      const now = Date.now();
      if (now - lastTap < 280) { imgScale = imgScale > 1.2 ? 1 : 2.3; imgTx = 0; imgTy = 0; applyViewerTransform(); }
      lastTap = now;
      if (imgScale > 1.05) { dragStart = { x: e.touches[0].clientX - imgTx, y: e.touches[0].clientY - imgTy }; swipeStartX = null; }
      else { swipeStartX = e.touches[0].clientX; dragStart = null; }
    }
  }, { passive: true });
  stage.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2 && pinchStartDist > 0) {
      e.preventDefault();
      const dist = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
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
// PIN LOCK (with brute-force 30s lockout + auto-relock on background)
// ============================================================================
function isPinLockedOut() {
  return Date.now() < Number(localStorage.getItem('mv_pin_lockout_until') || 0);
}

function recordPinFailure() {
  const fails = Number(localStorage.getItem('mv_pin_fails') || 0) + 1;
  localStorage.setItem('mv_pin_fails', String(fails));
  if (fails >= 5) {
    localStorage.setItem('mv_pin_lockout_until', String(Date.now() + 30000));
    localStorage.setItem('mv_pin_fails', '0');
    return true;
  }
  return false;
}

function openPinScreen(mode) {
  pinMode = mode;
  pinBuffer = '';
  pinFirst = '';
  $('pinError').textContent = isPinLockedOut() ? t('pinLockedOut') : '';
  updatePinDots();
  $('pinCancelBtn').classList.toggle('hidden', mode === 'unlock');
  $('pinTitle').textContent = mode === 'set1' ? t('enterNewPin') : mode === 'set2' ? t('confirmNewPin') : t('enterPinUnlock');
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
  if (isPinLockedOut() && (pinMode === 'unlock' || pinMode === 'remove' || pinMode === 'change_verify')) {
    $('pinError').textContent = t('pinLockedOut');
    return;
  }
  pinBuffer += digit;
  $('pinError').textContent = '';
  updatePinDots();
  if (pinBuffer.length < 4) return;

  const verifyStoredPin = async (entered) => {
    const v3Raw = localStorage.getItem('mv_pin_v3');
    if (v3Raw) {
      try {
        const obj = JSON.parse(v3Raw);
        const res = await hashPinPBKDF2(entered, obj.salt);
        return res.hash === obj.hash;
      } catch {}
    }
    const legacy = localStorage.getItem('mv_pin_hash');
    if (legacy) {
      const lh = await sha256(`mv_pin_v2:${entered}`);
      if (lh === legacy) {
        // Silently upgrade legacy hash to salted PBKDF2
        const upgraded = await hashPinPBKDF2(entered);
        localStorage.setItem('mv_pin_v3', JSON.stringify(upgraded));
        localStorage.removeItem('mv_pin_hash');
        return true;
      }
    }
    return false;
  };
  const okCheck = (pinMode === 'unlock' || pinMode === 'change_verify' || pinMode === 'remove') ? await verifyStoredPin(pinBuffer) : false;

  if (pinMode === 'unlock') {
    if (okCheck) {
      localStorage.setItem('mv_pin_fails', '0');
      pinUnlocked = true;
      $('pinScreen').classList.add('hidden');
    } else {
      const locked = recordPinFailure();
      $('pinError').textContent = locked ? t('pinLockedOut') : t('pinWrong');
      updatePinDots(true);
      setTimeout(() => { pinBuffer = ''; updatePinDots(); }, 550);
    }
  } else if (pinMode === 'change_verify') {
    if (okCheck) {
      localStorage.setItem('mv_pin_fails', '0');
      pinMode = 'set1';
      pinBuffer = '';
      $('pinTitle').textContent = t('enterNewPin');
      updatePinDots();
    } else {
      const locked = recordPinFailure();
      $('pinError').textContent = locked ? t('pinLockedOut') : t('pinWrong');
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
      const rec = await hashPinPBKDF2(pinBuffer);
      localStorage.setItem('mv_pin_v3', JSON.stringify(rec));
      localStorage.removeItem('mv_pin_hash');
      localStorage.setItem('mv_pin_fails', '0');
      pinUnlocked = true;
      $('pinScreen').classList.add('hidden');
      showToast(t('pinSaved'), 'success');
      renderSettings();
    } else {
      $('pinError').textContent = t('pinMismatch');
      pinMode = 'set1'; pinFirst = ''; pinBuffer = '';
      $('pinTitle').textContent = t('enterNewPin');
      updatePinDots(true);
      setTimeout(() => updatePinDots(), 550);
    }
  } else if (pinMode === 'remove') {
    if (okCheck) {
      localStorage.removeItem('mv_pin_v3');
      localStorage.removeItem('mv_pin_hash');
      localStorage.setItem('mv_pin_fails', '0');
      $('pinScreen').classList.add('hidden');
      showToast(t('pinRemoved'), 'success');
      renderSettings();
    } else {
      const locked = recordPinFailure();
      $('pinError').textContent = locked ? t('pinLockedOut') : t('pinWrong');
      updatePinDots(true);
      setTimeout(() => { pinBuffer = ''; updatePinDots(); }, 550);
    }
  }
}

// ============================================================================
// EVENT WIRING
// ============================================================================
function wireEvents() {
  // Unlock Web Audio on first tap
  document.addEventListener('pointerdown', unlockAudio, { once: true, passive: true });

  document.addEventListener('click', async (e) => {
    const langBtn = e.target.closest('[data-action="toggle-lang"]');
    if (langBtn) { lang = lang === 'ar' ? 'en' : 'ar'; localStorage.setItem('mv_lang', lang); applyLang(); return; }

    const closeBtn = e.target.closest('[data-close]');
    if (closeBtn) { closeModal(closeBtn.dataset.close); return; }

    const backdrop = e.target.matches('[data-backdrop-close]') ? e.target : null;
    if (backdrop) { closeModal(backdrop.dataset.backdropClose); return; }

    const navBtn = e.target.closest('#bottomNav .nav-item');
    if (navBtn) { switchNav(navBtn.dataset.nav); return; }

    const mtabBtn = e.target.closest('#memberTabs .seg-btn');
    if (mtabBtn) { currentMemberTab = mtabBtn.dataset.mtab; renderMemberView(); return; }

    const pwToggle = e.target.closest('[data-pw-target]');
    if (pwToggle) {
      const inp = $(pwToggle.dataset.pwTarget);
      if (inp) inp.type = inp.type === 'password' ? 'text' : 'password';
      return;
    }

    const dayChip = e.target.closest('[data-day-val]');
    if (dayChip) {
      const v = Number(dayChip.dataset.dayVal);
      if (medDraftDays.includes(v)) {
        if (medDraftDays.length > 1) medDraftDays = medDraftDays.filter((x) => x !== v);
      } else {
        medDraftDays.push(v);
      }
      renderMedDraftDays();
      return;
    }

    const actEl = e.target.closest('[data-action]');
    if (!actEl) return;
    const action = actEl.dataset.action;
    const id = actEl.dataset.id;

    switch (action) {
      case 'open-member-modal': openMemberModal(); break;
      case 'edit-member': e.stopPropagation(); openMemberModal(id); break;
      case 'delete-member':
        e.stopPropagation();
        if (await askConfirm(t('confirmDeleteMember'))) {
          try { await store.deleteMemberCascade(id); goBackFromMember(); showToast(t('recordDeleted'), 'success'); }
          catch { showToast(t('opError'), 'error'); }
        }
        break;
      case 'open-member': openMember(id); break;
      case 'open-doctor': e.stopPropagation(); openDoctorView(id); break;
      case 'pdf-member': {
        e.stopPropagation();
        const m = getMember(id);
        if (!m) break;
        showToast(t('pdfGenerating'), 'default', 2200);
        try {
          const url = generateMemberPdfDataUrl({
            member: m, medications: store.data.medications, vitals: store.data.vitals,
            records: store.data.records, lang, t,
            getTypeLabel: (v) => getTypeMeta(v)[lang],
            getRelationLabel, getFoodLabel
          });
          downloadDataOrText(url, `Doctor-House-${m.name.replace(/\s+/g, '_')}-${todayLocal()}.pdf`, 'application/pdf');
          showToast(t('pdfReady'), 'success');
        } catch { showToast(t('opError'), 'error'); }
        break;
      }
      case 'pdf-record': {
        const rec = store.data.records.find((r) => r.id === id);
        if (!rec) break;
        showToast(t('pdfGenerating'), 'default', 2200);
        try {
          const m = getMember(rec.memberId);
          const atts = await store.getAttachmentsForRecord(rec);
          const url = await generateSingleRecordPdfDataUrl({
            record: rec, member: m, attachments: atts, lang, t,
            getTypeLabel: (v) => getTypeMeta(v)[lang]
          });
          downloadDataOrText(url, `Doctor-House-Record-${rec.date || todayLocal()}.pdf`, 'application/pdf');
          showToast(t('pdfReady'), 'success');
        } catch { showToast(t('opError'), 'error'); }
        break;
      }
      case 'load-sample':
        try { await store.loadSampleData(lang); showToast(t('sampleLoaded'), 'success'); }
        catch { showToast(t('opError'), 'error'); }
        break;
      case 'search-jump': {
        const kind = actEl.dataset.kind;
        const mId = actEl.dataset.member;
        $('globalSearch').value = '';
        $('clearGlobalSearch').classList.add('hidden');
        $('globalSearchResults').classList.add('hidden');
        openMember(mId, kind === 'med' ? 'meds' : kind === 'vital' ? 'vitals' : kind === 'appt' ? 'appts' : 'records', kind === 'record' ? id : null);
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
          try { await store.deleteRecordCascade(rec); showToast(t('recordDeleted'), 'success'); }
          catch { showToast(t('opError'), 'error'); }
        }
        break;
      }
      case 'view-record-att': {
        const rec = store.data.records.find((r) => r.id === id);
        if (!rec) break;
        showToast(t('loadingAttachment'), 'default', 1500);
        const atts = await store.getAttachmentsForRecord(rec);
        openViewer(atts, 0, `${rec.specialty || ''} • ${rec.date || ''}`);
        break;
      }
      case 'pick-specialty': $('rSpecialty').value = actEl.dataset.val; break;
      case 'pick-vaccine': $('rDiagnosis').value = actEl.dataset.val; break;
      case 'rm-existing-att': removedExistingIds.add(id); renderAttachmentPreviews(); break;
      case 'rm-pending-att': pendingAttachments.splice(Number(actEl.dataset.idx), 1); renderAttachmentPreviews(); break;
      case 'open-med-modal': openMedModal(); break;
      case 'edit-med': openMedModal(id); break;
      case 'quick-med-slot': {
        const tm = actEl.dataset.time;
        if (!medDraftTimes.includes(tm) && medDraftTimes.length < 6) {
          medDraftTimes.push(tm);
          medDraftTimes.sort();
          renderMedDraftTimes();
        }
        break;
      }
      case 'rm-med-time':
        medDraftTimes.splice(Number(actEl.dataset.idx), 1);
        renderMedDraftTimes();
        break;
      case 'toggle-med': {
        const med = store.data.medications.find((x) => x.id === id);
        if (med) {
          try { await store.saveItem('medications', id, { ...med, active: actEl.dataset.active === '1' }); }
          catch { showToast(t('opError'), 'error'); }
        }
        break;
      }
      case 'check-med-slot':
        await store.toggleMedLog(id, actEl.dataset.slot);
        break;
      case 'delete-med':
        if (await askConfirm(t('confirmDeleteGeneric'))) {
          try { await store.deleteItem('medications', id); showToast(t('medDeleted'), 'success'); }
          catch { showToast(t('opError'), 'error'); }
        }
        break;
      case 'enable-alerts':
        await requestAllAlarmPermissions();
        setTimeout(() => { renderAll(); syncNativeAlarms(); }, 600);
        break;
      case 'test-bell':
        testAlarmBell(defaultAlarmSound, lang);
        showToast(t('testBellSent'), 'success');
        break;
      case 'export-all-meds-ics': {
        const ics = generateAllMedsICS(store.data.medications, store.data.members, getMedTimes);
        downloadDataOrText(ics, `Doctor-House-Med-Alarms-${todayLocal()}.ics`, 'text/calendar;charset=utf-8');
        showToast(t('downloadStarted'), 'success');
        break;
      }
      case 'export-med-ics': {
        const med = store.data.medications.find((x) => x.id === id);
        if (med) {
          const m = getMember(med.memberId);
          const ics = generateSingleMedICS(med, m ? m.name : '', getMedTimes(med));
          downloadDataOrText(ics, `doctor-house-med-${med.id}.ics`, 'text/calendar;charset=utf-8');
          showToast(t('downloadStarted'), 'success');
        }
        break;
      }
      case 'open-vital-modal': openVitalModal(); break;
      case 'quick-add-vital': openVitalModal(null, actEl.dataset.name, actEl.dataset.unit); break;
      case 'edit-vital': openVitalModal(id); break;
      case 'delete-vital':
        if (await askConfirm(t('confirmDeleteGeneric'))) {
          try { await store.deleteItem('vitals', id); showToast(t('vitalDeleted'), 'success'); }
          catch { showToast(t('opError'), 'error'); }
        }
        break;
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
            date: a.date, time: a.time, location: a.location,
            description: a.notes, leadMins: Number(a.remindLeadMins ?? 120)
          });
          downloadDataOrText(ics, `doctor-house-visit-${a.date}.ics`, 'text/calendar;charset=utf-8');
          showToast(t('downloadStarted'), 'success');
        }
        break;
      }
      case 'convert-appt': {
        const a = store.data.appointments.find((x) => x.id === id);
        if (a) openRecordModal(null, { memberId: a.memberId, date: a.date, type: 'visit', diagnosis: a.title, doctor: a.location, notes: a.notes });
        break;
      }
      case 'delete-appt':
        if (await askConfirm(t('confirmDeleteGeneric'))) {
          try { await store.deleteItem('appointments', id); showToast(t('apptDeleted'), 'success'); }
          catch { showToast(t('opError'), 'error'); }
        }
        break;
      default: break;
    }
  });

  // Med time live edits
  $('medTimesList').addEventListener('change', (e) => {
    const idx = e.target.dataset.medTimeIdx;
    if (idx !== undefined) medDraftTimes[Number(idx)] = e.target.value;
  });
  $('addMedTimeBtn').addEventListener('click', () => {
    if (medDraftTimes.length >= 6) return;
    medDraftTimes.push('14:00');
    renderMedDraftTimes();
  });
  $('medTestBellBtn').addEventListener('click', () => {
    testAlarmBell($('medSound').value || defaultAlarmSound, lang);
  });

  $('rType').addEventListener('change', updateVaccineChipsVisibility);

  // Alarm Ring Overlay controls
  $('alarmTakenBtn').addEventListener('click', markActiveAlarmTaken);
  $('alarmSnoozeBtn').addEventListener('click', snoozeActiveAlarm);
  $('alarmDismissBtn').addEventListener('click', dismissActiveAlarm);

  $('backBtn').addEventListener('click', () => window.__mvHandleBack());
  const toggleThemeQuick = () => {
    themePref = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    localStorage.setItem('mv_theme', themePref);
    applyTheme();
  };
  $('authThemeBtn').addEventListener('click', toggleThemeQuick);
  $('headerThemeBtn').addEventListener('click', toggleThemeQuick);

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

  $('globalSearch').addEventListener('input', renderHome);
  $('clearGlobalSearch').addEventListener('click', () => { $('globalSearch').value = ''; renderHome(); });
  $('timelineSearch').addEventListener('input', renderTimeline);
  $('memberRecordSearch').addEventListener('input', () => { if (currentMemberId) renderMemberView(); });

  // Auth tabs & password strength meter
  $('authTabLogin').addEventListener('click', () => {
    $('authTabLogin').classList.add('active'); $('authTabSignup').classList.remove('active');
    $('loginForm').classList.remove('hidden'); $('signupForm').classList.add('hidden');
    $('loginError').classList.add('hidden');
  });
  $('authTabSignup').addEventListener('click', () => {
    $('authTabSignup').classList.add('active'); $('authTabLogin').classList.remove('active');
    $('signupForm').classList.remove('hidden'); $('loginForm').classList.add('hidden');
    $('signupError').classList.add('hidden');
  });
  $('signupPassword').addEventListener('input', (e) => {
    const val = e.target.value;
    const meter = $('pwMeter');
    if (!val) { meter.classList.add('hidden'); return; }
    const s = passwordStrength(val);
    meter.classList.remove('hidden');
    $('pwMeterFill').className = `pw-meter-fill ${s.level}`;
    const lblKey = s.level === 'strong' ? 'pwStrong' : s.level === 'medium' ? 'pwMedium' : 'pwWeak';
    $('pwMeterLabel').textContent = t(lblKey);
  });

  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('loginError'); const btn = $('loginBtn');
    errEl.classList.add('hidden'); btn.disabled = true;
    try { await store.signIn($('loginEmail').value, $('loginPassword').value); }
    catch (err) {
      errEl.textContent = (err?.code === 'auth/network-request-failed') ? t('errNetwork') : t('errBadLogin');
      errEl.classList.remove('hidden');
    } finally { btn.disabled = false; }
  });

  $('signupForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('signupError'); const btn = $('signupBtn');
    errEl.classList.add('hidden');
    const name = $('signupName').value.trim();
    const rawUser = $('signupUsername').value.trim();
    const pass = $('signupPassword').value;
    const confirmPass = $('signupConfirm').value;
    if (pass !== confirmPass) { errEl.textContent = t('errPwMismatch'); errEl.classList.remove('hidden'); return; }
    if (pass.length < 6) { errEl.textContent = t('errPwShort'); errEl.classList.remove('hidden'); return; }
    if (!rawUser.includes('@') && !/^[a-zA-Z0-9._-]+$/.test(rawUser)) { errEl.textContent = t('errUsernameChars'); errEl.classList.remove('hidden'); return; }
    btn.disabled = true;
    try { await store.signUp(name, rawUser, pass); }
    catch (err) {
      const code = err?.code || '';
      errEl.textContent = code === 'auth/email-already-in-use' ? t('errEmailInUse')
        : code === 'auth/invalid-email' ? t('errInvalidEmail')
          : code === 'auth/network-request-failed' ? t('errNetwork') : t('errGenericAuth');
      errEl.classList.remove('hidden');
    } finally { btn.disabled = false; }
  });

  $('forgotPwBtn').addEventListener('click', () => { $('resetPwMsg').classList.add('hidden'); showModal('resetPwModal'); });
  $('resetPwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('resetPwMsg');
    try {
      await store.resetPassword($('resetPwEmail').value);
      msg.style.background = 'var(--success-bg)'; msg.style.borderColor = 'var(--success-border)'; msg.style.color = 'var(--success-text)';
      msg.textContent = t('resetSent');
      msg.classList.remove('hidden');
    } catch {
      msg.style.background = 'var(--danger-bg)'; msg.style.borderColor = 'var(--danger-border)'; msg.style.color = 'var(--danger-text)';
      msg.textContent = t('errInvalidEmail');
      msg.classList.remove('hidden');
    }
  });

  $('localModeBtn').addEventListener('click', async () => {
    await store.enterLocalMode();
    if (!store.data.members.length) showToast(t('tryLocalHint'), 'default', 2800);
  });

  // Member save
  $('memberForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('saveMemberBtn'); btn.disabled = true;
    try {
      const id = $('mId').value;
      await store.saveItem('members', id || null, {
        name: $('mName').value.trim(), relation: $('mRelation').value,
        birthDate: $('mBirth').value, bloodType: $('mBlood').value,
        weightKg: $('mWeight').value.trim(), heightCm: $('mHeight').value.trim(),
        allergies: $('mAllergies').value.trim(), chronic: $('mChronic').value.trim(),
        surgeries: $('mSurgeries').value.trim(), emergencyName: $('mEmergName').value.trim(),
        emergencyPhone: $('mEmergPhone').value.trim()
      }, !id);
      closeModal('memberModal');
      showToast(t('save') + ' ✓', 'success');
    } catch { showToast(t('opError'), 'error'); }
    finally { btn.disabled = false; }
  });

  // Record attachments & save
  $('rCameraFile').addEventListener('change', (e) => { handleImageFiles(e.target.files); e.target.value = ''; });
  $('rGalleryFile').addEventListener('change', (e) => { handleImageFiles(e.target.files); e.target.value = ''; });
  $('rPdfFile').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    try {
      const pdf = await readPdfAsDataUrl(file, 650);
      if (isSafeDataUrl(pdf.dataUrl)) { pendingAttachments.push({ id: uid('att'), ...pdf }); renderAttachmentPreviews(); }
    } catch (err) { showToast(err?.message === 'pdf_too_large' ? t('pdfTooLarge') : t('opError'), 'warning', 4500); }
  });

  $('recordForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('saveRecordBtn'); btn.disabled = true; btn.textContent = t('saving');
    try {
      const id = $('rId').value;
      const memberId = $('rMember').value;
      const recId = id || uid('rec');
      for (const rmId of removedExistingIds) await store.deleteAttachment(rmId);
      const keptIds = existingAttachments.filter((a) => !removedExistingIds.has(a.id)).map((a) => a.id);
      const newIds = [];
      for (const att of pendingAttachments) {
        await store.saveAttachment(att.id, { recordId: recId, memberId, dataUrl: att.dataUrl, mimeType: att.mimeType, name: att.name, sizeKB: att.sizeKB });
        newIds.push(att.id);
      }
      const finalAttIds = [...keptIds, ...newIds];
      const payload = {
        memberId, type: $('rType').value, date: $('rDate').value,
        specialty: $('rSpecialty').value.trim(), doctor: $('rDoctor').value.trim(),
        cost: $('rCost').value.trim(), diagnosis: $('rDiagnosis').value.trim(),
        notes: $('rNotes').value.trim(), hasAttachment: finalAttIds.length > 0, attachmentIds: finalAttIds
      };
      await store.saveItem('records', recId, payload, !id);
      const followUp = $('rFollowUp').value;
      if (!id && followUp) {
        await store.saveItem('appointments', null, {
          memberId, title: `${payload.specialty}${payload.diagnosis ? ' — ' + payload.diagnosis : ''}`,
          date: followUp, time: '10:00', location: payload.doctor, notes: payload.notes,
          remindEnabled: true, remindLeadMins: 120, done: false
        }, true);
      }
      closeModal('recordModal');
      showToast(t('recordSaved'), 'success');
    } catch { showToast(t('opError'), 'error'); }
    finally { btn.disabled = false; btn.textContent = t('save'); }
  });

  // Medication save (with full alarm times, days, course, sound, pills)
  $('medForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('saveMedBtn'); btn.disabled = true;
    try {
      const id = $('medId').value;
      const existing = id ? store.data.medications.find((x) => x.id === id) : null;
      const cleanTimes = Array.from(new Set(medDraftTimes.filter((x) => /^\d{2}:\d{2}$/.test(x)))).sort();
      const slots = Array.from(new Set((cleanTimes.length ? cleanTimes : ['08:00']).map(timeToSlot)));
      const pillsRaw = $('medPills').value.trim();

      await store.saveItem('medications', id || null, {
        memberId: $('medMember').value,
        name: $('medName').value.trim(),
        dosage: $('medDosage').value.trim(),
        foodTiming: $('medFood').value,
        slots,
        times: cleanTimes.length ? cleanTimes : ['08:00'],
        daysOfWeek: medDraftDays.length ? [...medDraftDays] : [0, 1, 2, 3, 4, 5, 6],
        startDate: $('medStartDate').value,
        endDate: $('medEndDate').value,
        pillsRemaining: pillsRaw === '' ? '' : Math.max(0, Number(pillsRaw)),
        alarmSound: $('medSound').value || defaultAlarmSound,
        reminderEnabled: $('medRemindEnabled').checked,
        doctor: $('medDoctor').value.trim(),
        refillDate: $('medRefill').value,
        notes: $('medNotes').value.trim(),
        active: existing ? existing.active !== false : true
      }, !id);

      closeModal('medModal');
      showToast(t('medSaved'), 'success');
      if ($('medRemindEnabled').checked) {
        const perm = getNotificationPermissionState();
        if (!perm.notifications || (perm.platform === 'android' && !perm.exactAlarm)) {
          await requestAllAlarmPermissions();
        }
      }
      syncNativeAlarms();
    } catch { showToast(t('opError'), 'error'); }
    finally { btn.disabled = false; }
  });

  // Vital save
  $('vitalForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('saveVitalBtn'); btn.disabled = true;
    try {
      const id = $('vId').value;
      await store.saveItem('vitals', id || null, {
        memberId: currentMemberId || (store.data.members[0] && store.data.members[0].id),
        name: $('vName').value.trim(), value: $('vValue').value.trim(),
        unit: $('vUnit').value.trim(), date: $('vDate').value, notes: $('vNotes').value.trim()
      }, !id);
      closeModal('vitalModal');
      showToast(t('vitalSaved'), 'success');
    } catch { showToast(t('opError'), 'error'); }
    finally { btn.disabled = false; }
  });

  // Appointment save
  $('apptForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('saveApptBtn'); btn.disabled = true;
    try {
      const id = $('aId').value;
      const existing = id ? store.data.appointments.find((x) => x.id === id) : null;
      await store.saveItem('appointments', id || null, {
        memberId: $('aMember').value, title: $('aTitle').value.trim(),
        date: $('aDate').value, time: $('aTime').value,
        location: $('aLocation').value.trim(), notes: $('aNotes').value.trim(),
        remindEnabled: $('aRemindEnabled').checked,
        remindLeadMins: Number($('aLeadMins').value ?? 120),
        done: existing ? Boolean(existing.done) : false
      }, !id);
      closeModal('apptModal');
      showToast(t('apptSaved'), 'success');
      syncNativeAlarms();
    } catch { showToast(t('opError'), 'error'); }
    finally { btn.disabled = false; }
  });

  // Doctor view actions
  $('docShareBtn').addEventListener('click', async () => {
    const m = getMember(currentDoctorMemberId); if (!m) return;
    const res = await shareOrCopy(m.name, buildDoctorSummaryText(m));
    if (res === 'copied') showToast(t('copied'), 'success');
  });
  $('docCopyBtn').addEventListener('click', async () => {
    const m = getMember(currentDoctorMemberId); if (!m) return;
    await navigator.clipboard?.writeText(buildDoctorSummaryText(m)).catch(() => {});
    showToast(t('copied'), 'success');
  });
  $('docWhatsappBtn').addEventListener('click', () => {
    const m = getMember(currentDoctorMemberId); if (!m) return;
    window.open(`https://wa.me/?text=${encodeURIComponent(buildDoctorSummaryText(m))}`, '_blank', 'noopener,noreferrer');
  });
  $('docSavePdfBtn').addEventListener('click', () => {
    const m = getMember(currentDoctorMemberId); if (!m) return;
    showToast(t('pdfGenerating'), 'default', 2200);
    try {
      const url = generateMemberPdfDataUrl({
        member: m, medications: store.data.medications, vitals: store.data.vitals,
        records: store.data.records, lang, t,
        getTypeLabel: (v) => getTypeMeta(v)[lang],
        getRelationLabel, getFoodLabel
      });
      downloadDataOrText(url, `Doctor-House-${m.name.replace(/\s+/g, '_')}-${todayLocal()}.pdf`, 'application/pdf');
      showToast(t('pdfReady'), 'success');
    } catch { showToast(t('opError'), 'error'); }
  });
  $('exportTimelinePdfBtn').addEventListener('click', () => {
    const q = normalizeSearch($('timelineSearch').value || '');
    const list = store.data.records
      .filter((r) => timelineMemberFilter === 'all' || r.memberId === timelineMemberFilter)
      .filter((r) => timelineTypeFilter === 'all' || r.type === timelineTypeFilter)
      .filter((r) => !q || normalizeSearch(`${r.specialty} ${r.doctor} ${r.diagnosis} ${r.notes} ${(getMember(r.memberId)?.name) || ''}`).includes(q));
    showToast(t('pdfGenerating'), 'default', 2200);
    try {
      const url = generateTimelinePdfDataUrl({
        records: list, members: store.data.members, lang, t,
        getTypeLabel: (v) => getTypeMeta(v)[lang]
      });
      downloadDataOrText(url, `Doctor-House-Records-${todayLocal()}.pdf`, 'application/pdf');
      showToast(t('pdfReady'), 'success');
    } catch { showToast(t('opError'), 'error'); }
  });
  $('saveFamilyPdfBtn').addEventListener('click', () => {
    if (!store.data.members.length) { showToast(t('noMembersTitle'), 'warning'); return; }
    showToast(t('pdfGenerating'), 'default', 2200);
    try {
      const url = generateFamilyPdfDataUrl({
        members: store.data.members, medications: store.data.medications,
        vitals: store.data.vitals, records: store.data.records, lang, t,
        getTypeLabel: (v) => getTypeMeta(v)[lang],
        getRelationLabel, getFoodLabel
      });
      downloadDataOrText(url, `Doctor-House-Family-Report-${todayLocal()}.pdf`, 'application/pdf');
      showToast(t('pdfReady'), 'success');
    } catch { showToast(t('opError'), 'error'); }
  });
  $('docPrintBtn').addEventListener('click', () => {
    const m = getMember(currentDoctorMemberId); if (!m) return;
    $('printArea').innerHTML = buildPrintableMemberHtml(m);
    triggerPrint(`Doctor-House-${m.name}`);
  });

  // Settings actions
  document.querySelectorAll('#themeSeg .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => { themePref = btn.dataset.themeVal; localStorage.setItem('mv_theme', themePref); applyTheme(); });
  });
  document.querySelectorAll('#fontSeg .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => { fontPref = btn.dataset.fontVal; localStorage.setItem('mv_font', fontPref); applyFont(); });
  });

  $('settingsEnableAlertsBtn').addEventListener('click', async () => {
    await requestAllAlarmPermissions();
    setTimeout(() => { renderSettings(); syncNativeAlarms(); }, 600);
  });
  $('defaultSoundSelect').addEventListener('change', (e) => {
    defaultAlarmSound = e.target.value;
    localStorage.setItem('mv_alarm_sound', defaultAlarmSound);
    syncNativeAlarms();
  });
  $('settingsTestBellBtn').addEventListener('click', () => {
    testAlarmBell(defaultAlarmSound, lang);
    showToast(t('testBellSent'), 'success');
  });
  $('settingsExportAllIcsBtn').addEventListener('click', () => {
    const ics = generateAllMedsICS(store.data.medications, store.data.members, getMedTimes);
    downloadDataOrText(ics, `Doctor-House-Med-Alarms-${todayLocal()}.ics`, 'text/calendar;charset=utf-8');
    showToast(t('downloadStarted'), 'success');
  });

  $('copyFamilyCodeBtn').addEventListener('click', async () => {
    const code = store.inviteCode || store.familyId;
    if (!code) return;
    await navigator.clipboard?.writeText(code).catch(() => {});
    showToast(t('copied'), 'success');
  });
  $('regenInviteBtn').addEventListener('click', async () => {
    if (!(await askConfirm(t('regenInviteConfirm'), t('regenInviteBtn'), t('save'), false))) return;
    try { await store.regenerateInviteCode(); showToast(t('inviteUpdated'), 'success'); renderSettings(); }
    catch { showToast(t('opError'), 'error'); }
  });
  $('openJoinFamilyBtn').addEventListener('click', () => showModal('joinFamilyModal'));
  $('joinFamilyForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await store.joinFamilySpace($('joinFamilyInput').value); closeModal('joinFamilyModal'); showToast(t('familyJoined'), 'success'); renderSettings(); }
    catch { showToast(t('opError'), 'error'); }
  });
  $('resetOwnFamilyBtn').addEventListener('click', async () => {
    await store.resetToOwnFamilySpace(); showToast(t('familyReset'), 'success'); renderSettings();
  });

  $('editNameBtn').addEventListener('click', () => {
    $('enInput').value = (store.user && store.user.displayName) || '';
    showModal('editNameModal');
  });
  $('editNameForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const next = $('enInput').value.trim();
    if (!next) return;
    try {
      await store.updateDisplayName(next);
      closeModal('editNameModal');
      showToast(t('save') + ' ✓', 'success');
      renderSettings();
    } catch { showToast(t('opError'), 'error'); }
  });
  $('privacyScreenToggle').addEventListener('change', (e) => {
    const on = Boolean(e.target.checked);
    localStorage.setItem('mv_privacy_screen', on ? '1' : '0');
    if (window.MediVaultNative && typeof window.MediVaultNative.setPrivacyScreen === 'function') {
      try { window.MediVaultNative.setPrivacyScreen(on); } catch {}
    }
  });
  $('openChangePwBtn').addEventListener('click', () => { $('changePwForm').reset(); $('cpError').classList.add('hidden'); showModal('changePwModal'); });
  $('changePwForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('cpError').classList.add('hidden');
    try {
      await store.changePassword($('cpCurrent').value, $('cpNew').value);
      closeModal('changePwModal');
      showToast(t('passwordChanged'), 'success');
    } catch {
      $('cpError').textContent = t('errBadLogin');
      $('cpError').classList.remove('hidden');
    }
  });
  $('deleteAccountBtn').addEventListener('click', () => { $('deleteAccForm').reset(); $('daError').classList.add('hidden'); showModal('deleteAccModal'); });
  $('deleteAccForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('daError').classList.add('hidden');
    try {
      await store.deleteCurrentAccount($('daPassword').value);
      clearAllAlarmState();
      closeModal('deleteAccModal');
      showToast(t('accountDeleted'), 'success');
    } catch {
      $('daError').textContent = t('errBadLogin');
      $('daError').classList.remove('hidden');
    }
  });
  $('clearLocalBtn').addEventListener('click', async () => {
    if (await askConfirm(t('clearLocalConfirm'))) {
      await store.clearAllLocalData();
      clearAllAlarmState();
      showToast(t('localCleared'), 'success');
    }
  });

  $('claimLegacyBtn').addEventListener('click', async () => {
    try { await store.claimLegacyData(); showToast(t('legacyClaimed'), 'success'); }
    catch { showToast(t('opError'), 'error'); }
  });
  $('dismissLegacyBtn').addEventListener('click', () => { sessionStorage.setItem('mv_legacy_dismissed', '1'); $('legacyBanner').classList.add('hidden'); });

  $('togglePinBtn').addEventListener('click', () => openPinScreen((localStorage.getItem('mv_pin_v3') || localStorage.getItem('mv_pin_hash')) ? 'remove' : 'set1'));
  $('changePinBtn').addEventListener('click', () => openPinScreen('change_verify'));
  $('pinPad').addEventListener('click', (e) => { const k = e.target.closest('[data-digit]'); if (k) handlePinDigit(k.dataset.digit); });
  $('pinBackspaceBtn').addEventListener('click', () => { pinBuffer = pinBuffer.slice(0, -1); updatePinDots(); });
  $('pinCancelBtn').addEventListener('click', () => $('pinScreen').classList.add('hidden'));

  const doCsvExport = () => {
    const csv = recordsToCSV(store.data.records, store.data.members, lang);
    downloadDataOrText(csv, `Doctor-House-Records-${todayLocal()}.csv`, 'text/csv;charset=utf-8');
    showToast(t('downloadStarted'), 'success');
  };
  $('exportCsvQuickBtn').addEventListener('click', doCsvExport);
  $('exportCsvBtn').addEventListener('click', doCsvExport);

  $('exportJsonBtn').addEventListener('click', async () => {
    try {
      const data = await store.exportFullBackup();
      downloadDataOrText(JSON.stringify(data, null, 2), `Doctor-House-Backup-${todayLocal()}.json`, 'application/json');
      showToast(t('exportDone'), 'success');
    } catch { showToast(t('opError'), 'error'); }
  });
  $('importJsonInput').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    if (!(await askConfirm(t('importConfirm'), t('importJsonTitle'), t('save'), false))) return;
    try {
      const obj = JSON.parse(await file.text());
      await store.importFullBackup(obj);
      showToast(t('importDone'), 'success');
      syncNativeAlarms();
    } catch { showToast(t('importError'), 'error'); }
  });
  $('printFamilyBtn').addEventListener('click', () => {
    if (!store.data.members.length) { showToast(t('noMembersTitle'), 'warning'); return; }
    $('printArea').innerHTML = store.data.members.map(buildPrintableMemberHtml).join('');
    triggerPrint(`Doctor-House-Family-${todayLocal()}`);
  });

  $('openIosGuideBtn').addEventListener('click', () => showModal('iosGuideModal'));
  $('installNowBtn').addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice.catch(() => {});
      deferredInstallPrompt = null;
      $('installBanner').classList.add('hidden');
    } else showModal('iosGuideModal');
  });
  $('installCloseBtn').addEventListener('click', () => { localStorage.setItem('mv_install_dismissed', '1'); $('installBanner').classList.add('hidden'); });

  $('logoutBtn').addEventListener('click', async () => {
    if (await askConfirm(t('logoutConfirm'), t('logout'), t('logout'), true)) {
      clearAllAlarmState();
      await store.signOut();
      pinUnlocked = false;
    }
  });

  $('confirmCancelBtn').addEventListener('click', () => resolveConfirm(false));
  $('confirmOkBtn').addEventListener('click', () => resolveConfirm(true));

  // Viewer
  $('vClose').addEventListener('click', closeViewer);
  $('vZoomIn').addEventListener('click', () => { imgScale = Math.min(5, imgScale + 0.35); applyViewerTransform(); });
  $('vZoomOut').addEventListener('click', () => { imgScale = Math.max(0.6, imgScale - 0.35); if (imgScale <= 1) { imgTx = 0; imgTy = 0; } applyViewerTransform(); });
  $('vRotate').addEventListener('click', () => { imgRot = (imgRot + 90) % 360; applyViewerTransform(); });
  $('vReset').addEventListener('click', () => { imgScale = 1; imgRot = 0; imgTx = 0; imgTy = 0; imgEnhanced = false; $('vEnhance').classList.remove('active'); applyViewerTransform(); });
  $('vEnhance').addEventListener('click', () => { imgEnhanced = !imgEnhanced; $('vEnhance').classList.toggle('active', imgEnhanced); applyViewerTransform(); });
  $('vPrev').addEventListener('click', () => { viewerIndex = (viewerIndex - 1 + viewerItems.length) % viewerItems.length; renderViewerItem(); });
  $('vNext').addEventListener('click', () => { viewerIndex = (viewerIndex + 1) % viewerItems.length; renderViewerItem(); });
  const dlCurrent = () => {
    const it = viewerItems[viewerIndex]; if (!it) return;
    downloadDataOrText(it.dataUrl, it.name || `medivault-${Date.now()}.${it.mimeType === 'application/pdf' ? 'pdf' : 'jpg'}`, it.mimeType || 'image/jpeg');
    showToast(t('downloadStarted'), 'success');
  };
  $('vDownload').addEventListener('click', dlCurrent);
  $('viewerPdfDownload').addEventListener('click', dlCurrent);
  setupViewerGestures();

  window.addEventListener('online', updateStatusBar);
  window.addEventListener('offline', updateStatusBar);
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstallPrompt = e; renderInstallBanner(); });
  window.addEventListener('appinstalled', () => { deferredInstallPrompt = null; $('installBanner').classList.add('hidden'); });
  if (window.matchMedia) window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (themePref === 'system') applyTheme(); });

  // PIN auto-relock after 60s in background + sync native notification actions on resume
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      bgHiddenAt = Date.now();
    } else {
      if (bgHiddenAt && Date.now() - bgHiddenAt > 60000 && (localStorage.getItem('mv_pin_v3') || localStorage.getItem('mv_pin_hash')) && store.mode !== 'none') {
        pinUnlocked = false;
        openPinScreen('unlock');
      }
      if (store.mode !== 'none') applyPendingNativeTakenLogs();
    }
  });

  // Receive Taken / Snooze actions from Service Worker notification clicks
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (e) => {
      const msg = e.data;
      if (!msg || msg.type !== 'MV_ALARM_ACTION' || !msg.data) return;
      if (msg.data.kind === 'med' && msg.data.medId && msg.data.slot) {
        if (msg.action === 'taken') {
          store.toggleMedLog(msg.data.medId, msg.data.slot, todayLocal(), true);
          stopRinging();
          if (activeAlarm && activeAlarm.medId === msg.data.medId) showNextAlarm();
        } else if (msg.action === 'snooze') {
          scheduleSnooze({ kind: 'med', medId: msg.data.medId, slot: msg.data.slot, time: msg.data.time || '' }, 10);
          stopRinging();
          showToast(t('alarmSnoozedToast'), 'warning');
          if (activeAlarm && activeAlarm.medId === msg.data.medId) showNextAlarm();
        }
      }
    });
  }
}

// ============================================================================
// BOOT
// ============================================================================
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  });
}

applyTheme();
applyFont();
wireEvents();
applyLang();

store.onChange = () => {
  updateStatusBar();
  renderAll();
  syncNativeAlarms();
};

store.subscribeAuth(async ({ mode, firebaseUnavailable }) => {
  $('loadingScreen').classList.add('hidden');
  if (mode === 'cloud' || mode === 'local') {
    $('authScreen').classList.add('hidden');
    $('appShell').classList.remove('hidden');
    const savedNav = sessionStorage.getItem('mv_active_nav');
    if (savedNav && ['family', 'timeline', 'meds', 'appts', 'settings'].includes(savedNav)) activeNav = savedNav;
    updateStatusBar();
    updateViewVisibility();
    renderAll();
    handleQueryAlarmAction();
    await applyPendingNativeTakenLogs();
    syncNativeAlarms();
    if (localStorage.getItem('mv_privacy_screen') === '1' && window.MediVaultNative && typeof window.MediVaultNative.setPrivacyScreen === 'function') { try { window.MediVaultNative.setPrivacyScreen(true); } catch {} }
    startAlarmLoop();
    if ((localStorage.getItem('mv_pin_v3') || localStorage.getItem('mv_pin_hash')) && !pinUnlocked) openPinScreen('unlock');
  } else {
    $('appShell').classList.add('hidden');
    $('authScreen').classList.remove('hidden');
    if (alarmCheckInterval) { clearInterval(alarmCheckInterval); alarmCheckInterval = null; }
    stopRinging();
    if (firebaseUnavailable) showToast(t('errFirebaseOffline'), 'warning', 4500);
  }
});
