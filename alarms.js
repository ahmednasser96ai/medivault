// ============================================================================
// MediVault (ملفي الطبي) — Medication & Appointment Alarm Engine + Bell Synth
// Works across Android APK (native AlarmManager), Web/PWA (Web Audio + SW
// Notifications), and iPhone/Calendar (.ics recurring daily alarms).
// ============================================================================

import { todayLocal } from './utils.js';

let audioCtx = null;
let ringTimer = null;
let activeSoundPlaying = false;

function getAudioContext() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) audioCtx = new Ctx();
  }
  if (audioCtx && audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

// Call on any user gesture so mobile browsers allow Web Audio ringing later
export function unlockAudio() {
  try { getAudioContext(); } catch {}
}

function playTone(ctx, freq, startOffset, duration, type = 'sine', peakGain = 0.28) {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(peakGain, now + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.03);
}

// Single burst of the selected alarm sound (zero external MP3 dependency)
export function playSoundOnce(soundType = 'bell') {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (soundType === 'chime') {
      playTone(ctx, 523.25, 0.00, 0.48, 'sine', 0.24); // C5
      playTone(ctx, 659.25, 0.16, 0.52, 'sine', 0.24); // E5
      playTone(ctx, 783.99, 0.34, 0.72, 'sine', 0.26); // G5
      playTone(ctx, 1046.5, 0.52, 0.90, 'sine', 0.18); // C6
    } else if (soundType === 'alarm') {
      for (let i = 0; i < 4; i++) {
        playTone(ctx, 980, i * 0.24, 0.13, 'square', 0.16);
        playTone(ctx, 1320, i * 0.24 + 0.08, 0.10, 'triangle', 0.14);
      }
    } else {
      // Classic metallic ringing bell (double ring-ring with harmonics)
      const hitBell = (t0) => {
        playTone(ctx, 1174.66, t0, 0.65, 'sine', 0.28);     // D6 fundamental
        playTone(ctx, 2349.32, t0, 0.42, 'sine', 0.13);     // 2nd harmonic
        playTone(ctx, 3520.00, t0, 0.25, 'triangle', 0.07); // shimmer
        playTone(ctx, 1760.00, t0, 0.35, 'sine', 0.06);     // bell fifth
      };
      hitBell(0.00);
      hitBell(0.18);
      hitBell(0.60);
      hitBell(0.78);
    }
  } catch {
    // Ignore autoplay errors silently
  }
}

function safeVibrate(pattern) {
  try {
    if (!navigator.vibrate) return;
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    navigator.vibrate(pattern);
  } catch {}
}

export function startRinging(soundType = 'bell', maxMs = 45000) {
  stopRinging();
  activeSoundPlaying = true;
  playSoundOnce(soundType);
  safeVibrate([450, 200, 450, 200, 650]);
  const intervalMs = soundType === 'alarm' ? 1600 : 2200;
  const startedAt = Date.now();
  ringTimer = setInterval(() => {
    if (!activeSoundPlaying || Date.now() - startedAt > maxMs) {
      stopRinging();
      return;
    }
    playSoundOnce(soundType);
    safeVibrate([380, 180, 380]);
  }, intervalMs);
}

export function stopRinging() {
  activeSoundPlaying = false;
  if (ringTimer) {
    clearInterval(ringTimer);
    ringTimer = null;
  }
  safeVibrate(0);
  if (window.MediVaultNative && typeof window.MediVaultNative.stopNativeBell === 'function') {
    try { window.MediVaultNative.stopNativeBell(); } catch {}
  }
}

// Compute default clock time for legacy slot names
export function slotToDefaultTime(slot) {
  return ({
    morning: '08:00',
    afternoon: '14:00',
    evening: '19:00',
    night: '22:00'
  }[slot] || '08:00');
}

export function timeToSlot(timeStr) {
  const h = parseInt(String(timeStr || '08:00').slice(0, 2), 10);
  if (Number.isNaN(h)) return 'morning';
  if (h >= 5 && h < 12) return 'morning';
  if (h >= 12 && h < 17) return 'afternoon';
  if (h >= 17 && h < 21) return 'evening';
  return 'night';
}

export function getMedTimes(med) {
  if (Array.isArray(med.times) && med.times.length) {
    return Array.from(new Set(med.times.filter((x) => /^\d{2}:\d{2}$/.test(x)))).sort();
  }
  if (Array.isArray(med.slots) && med.slots.length) {
    return Array.from(new Set(med.slots.map(slotToDefaultTime))).sort();
  }
  return ['08:00'];
}

export function isMedScheduledOnDate(med, dateStr = todayLocal()) {
  if (!med || med.active === false) return false;
  if (med.startDate && dateStr < med.startDate) return false;
  if (med.endDate && dateStr > med.endDate) return false;
  if (Array.isArray(med.daysOfWeek) && med.daysOfWeek.length > 0 && med.daysOfWeek.length < 7) {
    const d = new Date(dateStr + 'T12:00:00');
    if (!med.daysOfWeek.includes(d.getDay())) return false;
  }
  return true;
}

export function getNextDoseInfo(med) {
  if (!med || med.active === false) return null;
  const times = getMedTimes(med);
  const now = new Date();
  const nowHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const today = todayLocal();

  for (let dayOffset = 0; dayOffset < 8; dayOffset++) {
    const d = new Date(now);
    d.setDate(now.getDate() + dayOffset);
    const ds = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (!isMedScheduledOnDate(med, ds)) continue;
    for (const tm of times) {
      if (dayOffset === 0 && tm <= nowHHMM) continue;
      return { date: ds, time: tm, dayOffset };
    }
  }
  return null;
}

// ============================================================================
// FIRED / SNOOZE REGISTRY
// ============================================================================
const FIRED_KEY = 'mv_fired_alarms_v2';
const SNOOZE_KEY = 'mv_snoozed_alarms_v2';

function loadJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
}
function saveJson(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
}

export function markAlarmFired(key) {
  const fired = loadJson(FIRED_KEY, {});
  const today = todayLocal();
  // Prune old days
  Object.keys(fired).forEach((k) => { if (!k.startsWith(today)) delete fired[k]; });
  fired[key] = Date.now();
  saveJson(FIRED_KEY, fired);
}

export function wasAlarmFired(key) {
  const fired = loadJson(FIRED_KEY, {});
  return Boolean(fired[key]);
}

export function scheduleSnooze(payload, minutes = 10) {
  const snoozes = loadJson(SNOOZE_KEY, []);
  snoozes.push({
    ...payload,
    triggerAt: Date.now() + minutes * 60 * 1000
  });
  saveJson(SNOOZE_KEY, snoozes);
}

export function popDueSnoozes() {
  const snoozes = loadJson(SNOOZE_KEY, []);
  const now = Date.now();
  const due = [];
  const keep = [];
  snoozes.forEach((s) => {
    if (s.triggerAt <= now) due.push(s);
    else keep.push(s);
  });
  if (due.length) saveJson(SNOOZE_KEY, keep);
  return due;
}

export function clearAllAlarmState() {
  localStorage.removeItem(FIRED_KEY);
  localStorage.removeItem(SNOOZE_KEY);
  if (window.MediVaultNative && typeof window.MediVaultNative.clearAllAlarms === 'function') {
    try { window.MediVaultNative.clearAllAlarms(); } catch {}
  }
}

// ============================================================================
// PERMISSIONS & SYSTEM NOTIFICATIONS (Browser/PWA + Android Native Bridge)
// ============================================================================
export function isNativeAndroid() {
  return Boolean(window.MediVaultNative && typeof window.MediVaultNative.syncMedicationAlarms === 'function');
}

export function getNotificationPermissionState() {
  if (isNativeAndroid() && typeof window.MediVaultNative.getAlarmPermissionStatus === 'function') {
    try {
      const s = JSON.parse(window.MediVaultNative.getAlarmPermissionStatus());
      return { platform: 'android', notifications: Boolean(s.notifications), exactAlarm: Boolean(s.exactAlarm) };
    } catch {}
  }
  if (!('Notification' in window)) {
    return { platform: 'web', notifications: false, unsupported: true };
  }
  return { platform: 'web', notifications: Notification.permission === 'granted', permission: Notification.permission };
}

export async function requestAllAlarmPermissions() {
  unlockAudio();
  if (isNativeAndroid() && typeof window.MediVaultNative.requestAlarmPermissions === 'function') {
    window.MediVaultNative.requestAlarmPermissions();
    return { platform: 'android', requested: true };
  }
  if (!('Notification' in window)) return { platform: 'web', unsupported: true };
  const res = await Notification.requestPermission();
  return { platform: 'web', notifications: res === 'granted', permission: res };
}

export async function showWebNotification({ title, body, tag, data, lang = 'ar' }) {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && reg.showNotification) {
        await reg.showNotification(title, {
          body,
          tag,
          icon: './icon-192.png',
          badge: './icon-192.png',
          vibrate: [400, 200, 400, 200, 600],
          requireInteraction: true,
          renotify: true,
          data,
          actions: data && data.kind === 'med' ? [
            { action: 'taken', title: lang === 'ar' ? '✓ أخذت الجرعة' : '✓ Taken' },
            { action: 'snooze', title: lang === 'ar' ? '⏰ تأجيل 10 د' : '⏰ Snooze 10m' }
          ] : []
        });
        return;
      }
    }
    new Notification(title, { body, tag, icon: './icon-192.png' });
  } catch {}
}

// Push complete medication & appointment schedules to native Android AlarmManager
export function syncAlarmsToNativeAndroid({ medications, appointments, members, soundDefault, lang }) {
  if (!isNativeAndroid()) return;
  try {
    const memberMap = new Map(members.map((m) => [m.id, m.name]));
    const medPayload = medications
      .filter((m) => m.active !== false && m.reminderEnabled !== false)
      .map((m) => ({
        id: m.id,
        memberId: m.memberId || '',
        memberName: memberMap.get(m.memberId) || '',
        name: m.name || '',
        dosage: m.dosage || '',
        foodTiming: m.foodTiming || 'any',
        times: getMedTimes(m),
        daysOfWeek: Array.isArray(m.daysOfWeek) ? m.daysOfWeek : [],
        startDate: m.startDate || '',
        endDate: m.endDate || '',
        sound: m.alarmSound || soundDefault || 'bell',
        lang
      }));
    window.MediVaultNative.syncMedicationAlarms(JSON.stringify(medPayload));

    if (typeof window.MediVaultNative.syncAppointmentAlarms === 'function') {
      const apptPayload = appointments
        .filter((a) => !a.done && a.remindEnabled !== false && a.date)
        .map((a) => ({
          id: a.id,
          memberName: memberMap.get(a.memberId) || '',
          title: a.title || '',
          date: a.date,
          time: a.time || '09:00',
          location: a.location || '',
          leadMins: Number(a.remindLeadMins ?? 120),
          lang
        }));
      window.MediVaultNative.syncAppointmentAlarms(JSON.stringify(apptPayload));
    }
  } catch (err) {
    console.warn('Native alarm sync error:', err);
  }
}

export function consumeNativeTakenLogs() {
  if (!isNativeAndroid() || typeof window.MediVaultNative.consumePendingTakenLogs !== 'function') return [];
  try {
    const raw = window.MediVaultNative.consumePendingTakenLogs();
    const list = JSON.parse(raw || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function testAlarmBell(soundType = 'bell', lang = 'ar') {
  unlockAudio();
  playSoundOnce(soundType);
  if (isNativeAndroid() && typeof window.MediVaultNative.testNativeBell === 'function') {
    try { window.MediVaultNative.testNativeBell(soundType, lang); } catch {}
  } else {
    showWebNotification({
      title: lang === 'ar' ? '🔔 تجربة منبه Doctor House' : '🔔 Doctor House Alarm Test',
      body: lang === 'ar' ? 'التنبيهات الصوتية تعمل بنجاح!' : 'Medication alarm sound is working!',
      tag: 'mv_test_bell',
      data: { kind: 'test' },
      lang
    });
  }
  try { if (navigator.vibrate) navigator.vibrate([250, 120, 250]); } catch {}
}

// Check which medications / appointments / snoozes are due right now
export function findDueAlarms({ medications, appointments, isTakenFn }) {
  const due = [];
  const now = new Date();
  const today = todayLocal();
  const nowHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const nowTotalMins = now.getHours() * 60 + now.getMinutes();

  // 1. Snoozed alarms
  popDueSnoozes().forEach((s) => due.push({ ...s, isSnooze: true }));

  // 2. Medication alarms (fires if within current minute or up to 1 min late)
  medications.forEach((med) => {
    if (med.reminderEnabled === false || !isMedScheduledOnDate(med, today)) return;
    const times = getMedTimes(med);
    times.forEach((tm) => {
      const [h, m] = tm.split(':').map(Number);
      const tMins = h * 60 + m;
      const diff = nowTotalMins - tMins;
      if (diff >= 0 && diff <= 1) {
        const key = `${today}|med|${med.id}|${tm}`;
        const slot = timeToSlot(tm);
        if (!wasAlarmFired(key) && !isTakenFn(med.id, slot, today)) {
          markAlarmFired(key);
          due.push({ kind: 'med', medId: med.id, time: tm, slot, alarmKey: key });
        }
      }
    });
  });

  // 3. Appointment alarms (lead minutes before scheduled visit)
  appointments.forEach((a) => {
    if (a.done || a.remindEnabled === false || a.date !== today) return;
    const visitTime = a.time && /^\d{2}:\d{2}/.test(a.time) ? a.time : '09:00';
    const [vh, vm] = visitTime.split(':').map(Number);
    const lead = Number(a.remindLeadMins ?? 120);
    const triggerMins = vh * 60 + vm - lead;
    const diff = nowTotalMins - triggerMins;
    if (diff >= 0 && diff <= 2) {
      const key = `${today}|appt|${a.id}|${nowHHMM.slice(0, 2)}`;
      if (!wasAlarmFired(key)) {
        markAlarmFired(key);
        due.push({ kind: 'appt', apptId: a.id, time: visitTime, alarmKey: key });
      }
    }
  });

  return due;
}
