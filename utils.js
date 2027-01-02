// ============================================================================
// MediVault (ملفي الطبي) — Utilities: Security, Search, Media, Charts, Export
// ============================================================================

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Strict validation for stored/imported base64 data URLs (blocks javascript:/svg XSS)
export function isSafeDataUrl(url) {
  if (typeof url !== 'string') return false;
  return /^data:(image\/(jpeg|jpg|png|webp|gif)|application\/pdf);base64,[A-Za-z0-9+/=\s]+$/i.test(url.trim());
}

// Prevent prototype pollution when importing untrusted JSON backups
export function stripUnsafeKeys(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(stripUnsafeKeys);
  const out = {};
  for (const key of Object.keys(obj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    out[key] = stripUnsafeKeys(obj[key]);
  }
  return out;
}

export function sanitizeImportedBackup(raw) {
  const clean = stripUnsafeKeys(raw);
  if (!clean || typeof clean !== 'object') throw new Error('invalid_backup');
  if (!Array.isArray(clean.members) && !Array.isArray(clean.records)) {
    throw new Error('invalid_backup');
  }
  const safeStr = (v, max = 4000) => (v === null || v === undefined ? '' : String(v).slice(0, max));
  const safeId = (v) => String(v || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);

  const members = (clean.members || []).filter((x) => x && x.id && x.name).map((m) => ({
    id: safeId(m.id),
    name: safeStr(m.name, 140),
    relation: safeStr(m.relation, 40),
    birthDate: safeStr(m.birthDate, 20),
    bloodType: safeStr(m.bloodType, 10),
    weightKg: safeStr(m.weightKg, 12),
    heightCm: safeStr(m.heightCm, 12),
    allergies: safeStr(m.allergies, 400),
    chronic: safeStr(m.chronic, 600),
    surgeries: safeStr(m.surgeries, 800),
    emergencyName: safeStr(m.emergencyName, 140),
    emergencyPhone: safeStr(m.emergencyPhone, 40)
  })).filter((m) => m.id);

  const records = (clean.records || []).filter((x) => x && x.id).map((r) => ({
    id: safeId(r.id),
    memberId: safeId(r.memberId),
    type: safeStr(r.type || 'prescription', 30),
    date: safeStr(r.date, 20),
    specialty: safeStr(r.specialty, 120),
    doctor: safeStr(r.doctor, 140),
    cost: safeStr(r.cost, 24),
    diagnosis: safeStr(r.diagnosis, 500),
    notes: safeStr(r.notes, 3000),
    hasAttachment: Boolean(r.hasAttachment),
    attachmentIds: Array.isArray(r.attachmentIds) ? r.attachmentIds.map(safeId).filter(Boolean).slice(0, 6) : []
  })).filter((r) => r.id);

  const medications = (clean.medications || []).filter((x) => x && x.id && x.name).map((m) => ({
    id: safeId(m.id),
    memberId: safeId(m.memberId),
    name: safeStr(m.name, 200),
    dosage: safeStr(m.dosage, 200),
    foodTiming: safeStr(m.foodTiming || 'any', 20),
    slots: Array.isArray(m.slots) ? m.slots.map((s) => safeStr(s, 20)).slice(0, 6) : [],
    times: Array.isArray(m.times) ? m.times.filter((s) => /^\d{2}:\d{2}$/.test(String(s))).slice(0, 6) : [],
    daysOfWeek: Array.isArray(m.daysOfWeek) ? m.daysOfWeek.map(Number).filter((d) => d >= 0 && d <= 6) : [],
    startDate: safeStr(m.startDate, 20),
    endDate: safeStr(m.endDate, 20),
    pillsRemaining: m.pillsRemaining !== undefined && m.pillsRemaining !== '' && m.pillsRemaining !== null ? Math.max(0, Math.min(9999, Number(m.pillsRemaining) || 0)) : '',
    alarmSound: ['bell', 'chime', 'alarm'].includes(m.alarmSound) ? m.alarmSound : 'bell',
    reminderEnabled: m.reminderEnabled !== false,
    doctor: safeStr(m.doctor, 140),
    refillDate: safeStr(m.refillDate, 20),
    notes: safeStr(m.notes, 1000),
    active: m.active !== false
  })).filter((m) => m.id);

  const vitals = (clean.vitals || []).filter((x) => x && x.id && x.name).map((v) => ({
    id: safeId(v.id),
    memberId: safeId(v.memberId),
    name: safeStr(v.name, 120),
    value: safeStr(v.value, 60),
    unit: safeStr(v.unit, 30),
    date: safeStr(v.date, 20),
    notes: safeStr(v.notes, 400)
  })).filter((v) => v.id);

  const appointments = (clean.appointments || []).filter((x) => x && x.id && x.title).map((a) => ({
    id: safeId(a.id),
    memberId: safeId(a.memberId),
    title: safeStr(a.title, 200),
    date: safeStr(a.date, 20),
    time: safeStr(a.time, 10),
    location: safeStr(a.location, 200),
    notes: safeStr(a.notes, 1000),
    remindEnabled: a.remindEnabled !== false,
    remindLeadMins: Math.max(0, Math.min(2880, Number(a.remindLeadMins ?? 120) || 120)),
    done: Boolean(a.done)
  })).filter((a) => a.id);

  const attachments = (clean.attachments || []).filter((x) => x && x.id && isSafeDataUrl(x.dataUrl)).map((att) => ({
    id: safeId(att.id),
    recordId: safeId(att.recordId),
    memberId: safeId(att.memberId),
    dataUrl: String(att.dataUrl).trim(),
    mimeType: att.mimeType === 'application/pdf' ? 'application/pdf' : 'image/jpeg',
    name: safeStr(att.name || 'attachment', 140),
    sizeKB: Math.max(0, Number(att.sizeKB) || 0)
  })).filter((a) => a.id);

  return { members, records, medications, vitals, appointments, attachments };
}

// Cryptographically random unguessable token (for Family ID & Invite Codes)
export function generateSecureToken(length = 22) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789abcdefghijkmnopqrstuvwxyz';
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

export function passwordStrength(pw) {
  const s = String(pw || '');
  if (!s) return { score: 0, labelKey: '' };
  let score = 0;
  if (s.length >= 6) score++;
  if (s.length >= 10) score++;
  if (/[A-Z]/.test(s) && /[a-z]/.test(s)) score++;
  if (/\d/.test(s)) score++;
  if (/[^A-Za-z0-9]/.test(s)) score++;
  if (score <= 1) return { score: 1, level: 'weak' };
  if (score <= 3) return { score: 2, level: 'medium' };
  return { score: 3, level: 'strong' };
}

// Normalizes Arabic & Latin text for forgiving mobile search
export function normalizeSearch(str) {
  if (!str) return '';
  return String(str)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .trim();
}

export function todayLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDaysLocal(baseDateStr, days) {
  const d = baseDateStr ? new Date(baseDateStr + 'T12:00:00') : new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function daysUntil(dateStr) {
  if (!dateStr) return null;
  const now = new Date(todayLocal() + 'T00:00:00').getTime();
  const target = new Date(dateStr + 'T00:00:00').getTime();
  if (Number.isNaN(target)) return null;
  return Math.round((target - now) / 86400000);
}

export function calcAge(birthStr, t) {
  if (!birthStr) return '';
  const birth = new Date(birthStr + 'T00:00:00');
  if (Number.isNaN(birth.getTime())) return '';
  const now = new Date();
  let years = now.getFullYear() - birth.getFullYear();
  let months = now.getMonth() - birth.getMonth();
  if (now.getDate() < birth.getDate()) months--;
  if (months < 0) { years--; months += 12; }
  if (years < 0) return '';
  if (years === 0 && months === 0) return t('infantNewborn');
  if (years < 2) {
    if (years === 0) return `${months} ${t('months')}`;
    if (months === 0) return `${years} ${t('yrs')}`;
    return `${years} ${t('yrs')} ${t('andWord')} ${months} ${t('months')}`;
  }
  return `${years} ${t('yrs')}`;
}

export function calcBMI(weightKg, heightCm) {
  const w = parseFloat(weightKg);
  const h = parseFloat(heightCm);
  if (!w || !h || w <= 0 || h <= 0) return null;
  const hm = h / 100;
  return (w / (hm * hm)).toFixed(1);
}

export function formatDateDisplay(dateStr, lang = 'ar') {
  if (!dateStr) return '';
  const d = new Date(dateStr + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return dateStr;
  try {
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', {
      day: 'numeric', month: 'short', year: 'numeric'
    }).format(d);
  } catch { return dateStr; }
}

export function formatTime12h(timeStr, lang = 'ar') {
  if (!timeStr || !/^\d{2}:\d{2}/.test(timeStr)) return timeStr || '';
  const h = parseInt(timeStr.slice(0, 2), 10);
  const m = timeStr.slice(3, 5);
  const isPm = h >= 12;
  const h12 = h % 12 || 12;
  const suf = lang === 'ar' ? (isPm ? 'م' : 'ص') : (isPm ? 'PM' : 'AM');
  return `${h12}:${m} ${suf}`;
}

export function getMonthShort(dateStr, lang = 'ar') {
  const d = new Date(dateStr + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', { month: 'short' }).format(d);
  } catch { return dateStr.slice(5, 7); }
}

export function uid(prefix = 'id') {
  if (crypto && crypto.randomUUID) return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export async function sha256(text) {
  if (crypto && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h) ^ text.charCodeAt(i);
  return (h >>> 0).toString(16);
}

// PBKDF2-SHA256 salted hash for local PIN (10,000 iterations — slows offline guessing)
export async function hashPinPBKDF2(pin, existingSaltHex = '') {
  const saltHex = existingSaltHex || Array.from(crypto.getRandomValues(new Uint8Array(16))).map((b) => b.toString(16).padStart(2, '0')).join('');
  if (crypto && crypto.subtle) {
    try {
      const saltBytes = new Uint8Array(saltHex.match(/.{1,2}/g).map((x) => parseInt(x, 16)));
      const keyMat = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(pin)), 'PBKDF2', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: saltBytes, iterations: 10000, hash: 'SHA-256' }, keyMat, 256);
      const hashHex = Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, '0')).join('');
      return { salt: saltHex, hash: hashHex, algo: 'pbkdf2' };
    } catch {}
  }
  return { salt: saltHex, hash: await sha256(`${saltHex}:${pin}`), algo: 'sha256' };
}

export function dataUrlKB(dataUrl) {
  if (!dataUrl) return 0;
  const comma = dataUrl.indexOf(',');
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return Math.round((b64.length * 3) / 4 / 1024);
}

export function compressImageAdaptive(file, targetMaxKB = 600) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read_failed'));
    reader.onload = (ev) => {
      const img = new Image();
      img.onerror = () => reject(new Error('decode_failed'));
      img.onload = () => {
        let maxW = 1440;
        let quality = 0.78;
        let dataUrl = '';
        for (let attempt = 0; attempt < 7; attempt++) {
          let w = img.naturalWidth || img.width;
          let h = img.naturalHeight || img.height;
          if (w > maxW) { h = Math.round(h * (maxW / w)); w = maxW; }
          if (h > maxW * 1.45) { w = Math.round(w * ((maxW * 1.45) / h)); h = Math.round(maxW * 1.45); }
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, w);
          canvas.height = Math.max(1, h);
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          dataUrl = canvas.toDataURL('image/jpeg', quality);
          if (dataUrlKB(dataUrl) <= targetMaxKB) break;
          quality = Math.max(0.45, quality - 0.1);
          if (attempt >= 2) maxW = Math.round(maxW * 0.8);
        }
        resolve({ dataUrl, mimeType: 'image/jpeg', sizeKB: dataUrlKB(dataUrl), name: file.name || 'image.jpg' });
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

export function readPdfAsDataUrl(file, maxKB = 650) {
  return new Promise((resolve, reject) => {
    if (file.size / 1024 > maxKB) { reject(new Error('pdf_too_large')); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read_failed'));
    reader.onload = (ev) => {
      resolve({ dataUrl: ev.target.result, mimeType: 'application/pdf', sizeKB: Math.round(file.size / 1024), name: file.name || 'document.pdf' });
    };
    reader.readAsDataURL(file);
  });
}

export function downloadDataOrText(content, filename, mimeType = 'application/octet-stream') {
  if (window.MediVaultNative && typeof window.MediVaultNative.saveFile === 'function') {
    try {
      if (typeof content === 'string' && content.startsWith('data:')) {
        window.MediVaultNative.saveDataUrl(content, filename, mimeType);
        return;
      }
      window.MediVaultNative.saveFile(content, filename, mimeType);
      return;
    } catch {}
  }
  const a = document.createElement('a');
  if (typeof content === 'string' && content.startsWith('data:')) {
    a.href = content;
  } else {
    const blob = new Blob([content], { type: mimeType });
    a.href = URL.createObjectURL(blob);
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

const icsEsc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, '\\$&');
const ICS_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

export function generateICS({ title, date, time, location, description, leadMins = 120 }) {
  const cleanDate = (date || todayLocal()).replace(/-/g, '');
  let dtStart = `DTSTART;VALUE=DATE:${cleanDate}`;
  let dtEnd = `DTEND;VALUE=DATE:${addDaysLocal(date, 1).replace(/-/g, '')}`;
  if (time && /^\d{2}:\d{2}/.test(time)) {
    const hh = time.slice(0, 2);
    const mm = time.slice(3, 5);
    const endH = String((parseInt(hh, 10) + 1) % 24).padStart(2, '0');
    dtStart = `DTSTART:${cleanDate}T${hh}${mm}00`;
    dtEnd = `DTEND:${cleanDate}T${endH}${mm}00`;
  }
  const trigger = leadMins > 0 ? `-PT${leadMins}M` : 'PT0S';
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MediVault//Family Medical Archive//EN',
    'BEGIN:VEVENT',
    `UID:${uid('evt')}@medivault`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
    dtStart, dtEnd,
    `SUMMARY:${icsEsc(title)}`,
    location ? `LOCATION:${icsEsc(location)}` : '',
    description ? `DESCRIPTION:${icsEsc(description)}` : '',
    'BEGIN:VALARM', `TRIGGER:${trigger}`, 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc(title)}`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR'
  ].filter(Boolean).join('\r\n');
}

function medEventsICS(med, memberName, times) {
  const startDate = (med.startDate || todayLocal()).replace(/-/g, '');
  const endRule = med.endDate ? `;UNTIL=${med.endDate.replace(/-/g, '')}T235959Z` : '';
  const hasDays = Array.isArray(med.daysOfWeek) && med.daysOfWeek.length > 0 && med.daysOfWeek.length < 7;
  const rrule = hasDays
    ? `RRULE:FREQ=WEEKLY;BYDAY=${med.daysOfWeek.map((d) => ICS_DAYS[d]).join(',')}${endRule}`
    : `RRULE:FREQ=DAILY${endRule}`;
  const title = `💊 ${med.name}${memberName ? ' - ' + memberName : ''}`;
  const desc = [med.dosage, med.notes].filter(Boolean).join(' • ');

  return times.map((tm) => {
    const [hh, mm] = tm.split(':');
    const endM = (parseInt(mm, 10) + 15) % 60;
    const endH = (parseInt(hh, 10) + (parseInt(mm, 10) + 15 >= 60 ? 1 : 0)) % 24;
    return [
      'BEGIN:VEVENT',
      `UID:${uid('med')}@medivault`,
      `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
      `DTSTART:${startDate}T${hh}${mm}00`,
      `DTEND:${startDate}T${String(endH).padStart(2, '0')}${String(endM).padStart(2, '0')}00`,
      rrule,
      `SUMMARY:${icsEsc(title)}`,
      desc ? `DESCRIPTION:${icsEsc(desc)}` : '',
      'BEGIN:VALARM', 'TRIGGER:PT0S', 'ACTION:DISPLAY', `DESCRIPTION:${icsEsc(title)}`, 'END:VALARM',
      'END:VEVENT'
    ].filter(Boolean).join('\r\n');
  });
}

// Guaranteed background OS ringing alarms for iPhone Calendar & Google Calendar
export function generateAllMedsICS(meds, members, getTimesFn) {
  const mMap = new Map(members.map((m) => [m.id, m.name]));
  const events = [];
  meds.filter((m) => m.active !== false && m.reminderEnabled !== false).forEach((med) => {
    events.push(...medEventsICS(med, mMap.get(med.memberId) || '', getTimesFn(med)));
  });
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MediVault//Medication Alarms//EN', ...events, 'END:VCALENDAR'].join('\r\n');
}

export function generateSingleMedICS(med, memberName, times) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MediVault//Medication Alarm//EN', ...medEventsICS(med, memberName, times), 'END:VCALENDAR'].join('\r\n');
}

// CSV Export with UTF-8 BOM + CWE-1236 formula injection neutralization
function csvCell(val) {
  let s = String(val ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function recordsToCSV(records, members, lang = 'ar') {
  const mMap = new Map(members.map((m) => [m.id, m.name]));
  const header = lang === 'ar'
    ? ['التاريخ', 'الفرد', 'النوع', 'التخصص', 'الدكتور/المعمل', 'التشخيص', 'التكلفة', 'الملاحظات']
    : ['Date', 'Member', 'Type', 'Specialty', 'Doctor/Lab', 'Diagnosis', 'Cost', 'Notes'];
  const rows = records.map((r) => [
    r.date, mMap.get(r.memberId) || '', r.type, r.specialty, r.doctor, r.diagnosis, r.cost || '', r.notes || ''
  ].map(csvCell).join(','));
  return '\uFEFF' + [header.map(csvCell).join(','), ...rows].join('\r\n');
}

export function computeExpenseSummary(records) {
  const nowPrefix = todayLocal().slice(0, 7); // YYYY-MM
  let total = 0;
  let thisMonth = 0;
  const byMember = {};
  records.forEach((r) => {
    const raw = String(r.cost || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[^0-9.]/g, '');
    const n = parseFloat(raw);
    if (!n || Number.isNaN(n)) return;
    total += n;
    if ((r.date || '').startsWith(nowPrefix)) thisMonth += n;
    byMember[r.memberId] = (byMember[r.memberId] || 0) + n;
  });
  return { total: Math.round(total * 100) / 100, thisMonth: Math.round(thisMonth * 100) / 100, byMember };
}

export function parseVitalNumber(valStr) {
  if (!valStr) return null;
  const s = String(valStr).replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).trim();
  const match = s.match(/(\d+(?:\.\d+)?)/);
  return match ? parseFloat(match[1]) : null;
}

export function classifyVitalStatus(name, valueStr) {
  const n = normalizeSearch(name);
  const raw = String(valueStr || '').replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
  if (n.includes('ضغط') || n.includes('blood pressure') || n === 'bp') {
    const m = raw.match(/(\d+)\s*\/\s*(\d+)/);
    if (!m) return null;
    const sys = parseInt(m[1], 10), dia = parseInt(m[2], 10);
    if (sys >= 140 || dia >= 90) return 'high';
    if (sys < 90 || dia < 60) return 'low';
    return 'normal';
  }
  const v = parseVitalNumber(raw);
  if (v === null) return null;
  if (n.includes('تراكمي') || n.includes('hba1c') || n.includes('a1c')) {
    if (v >= 6.5) return 'high';
    if (v < 4.0) return 'low';
    return 'normal';
  }
  if (n.includes('صائم') || n.includes('fasting')) {
    if (v >= 126) return 'high';
    if (v < 70) return 'low';
    return 'normal';
  }
  if (n.includes('اكسجين') || n.includes('spo2') || n.includes('oxygen')) {
    if (v < 94) return 'low';
    return 'normal';
  }
  if (n.includes('حراره') || n.includes('temp')) {
    if (v >= 37.8) return 'high';
    if (v < 35.5) return 'low';
    return 'normal';
  }
  if (n.includes('نبض') || n.includes('heart rate') || n.includes('pulse')) {
    if (v > 100) return 'high';
    if (v < 60) return 'low';
    return 'normal';
  }
  return null;
}

export function renderSparklineSVG(points) {
  if (!points || points.length < 2) return '';
  const vals = points.map((p) => p.value);
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (min === max) { min -= 1; max += 1; }
  const W = 280, H = 62, padX = 8, padY = 10;
  const xStep = (W - padX * 2) / (points.length - 1);
  const coords = points.map((p, i) => ({
    x: padX + i * xStep,
    y: padY + (1 - (p.value - min) / (max - min)) * (H - padY * 2),
    ...p
  }));
  const line = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const area = `${coords[0].x.toFixed(1)},${H - 2} ${line} ${coords[coords.length - 1].x.toFixed(1)},${H - 2}`;
  const dots = coords.map((c, idx) =>
    `<circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${idx === coords.length - 1 ? 4 : 2.8}" fill="${idx === coords.length - 1 ? '#0F766E' : '#14B8A6'}" stroke="#FFFFFF" stroke-width="1.5"><title>${escapeHtml(c.label)}: ${c.value}</title></circle>`
  ).join('');
  return `
    <svg viewBox="0 0 ${W} ${H}" class="vital-svg" preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id="mvGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#14B8A6" stop-opacity="0.28"/>
          <stop offset="100%" stop-color="#14B8A6" stop-opacity="0.02"/>
        </linearGradient>
      </defs>
      <polygon points="${area}" fill="url(#mvGrad)" />
      <polyline points="${line}" fill="none" stroke="#0F766E" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
      ${dots}
    </svg>
  `;
}

export function avatarColorClass(idOrName) {
  let sum = 0;
  const s = String(idOrName || 'A');
  for (let i = 0; i < s.length; i++) sum += s.charCodeAt(i);
  return `avatar-c${sum % 6}`;
}

export async function shareOrCopy(title, text) {
  if (navigator.share) {
    try { await navigator.share({ title, text }); return 'shared'; }
    catch (e) { if (e && e.name === 'AbortError') return 'cancelled'; }
  }
  try {
    await navigator.clipboard.writeText(text);
    return 'copied';
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
    return 'copied';
  }
}

export function getSampleFamilyData(lang = 'ar') {
  const today = todayLocal();
  const m1 = uid('mem'), m2 = uid('mem'), m3 = uid('mem');
  const r1 = uid('rec'), r2 = uid('rec'), r3 = uid('rec');
  const isAr = lang === 'ar';
  return {
    members: [
      {
        id: m1, name: isAr ? 'أحمد ناصر' : 'Ahmed Nasser', relation: 'father',
        birthDate: '1988-05-14', bloodType: 'O+', weightKg: '82', heightCm: '178',
        allergies: isAr ? 'بنسلين (Penicillin)' : 'Penicillin',
        chronic: isAr ? 'ضغط دم خفيف' : 'Mild Hypertension', surgeries: '',
        emergencyName: isAr ? 'سارة' : 'Sara', emergencyPhone: '01000000000'
      },
      {
        id: m2, name: isAr ? 'والدتي (منى)' : 'Mom (Mona)', relation: 'mother',
        birthDate: '1962-11-03', bloodType: 'A+', weightKg: '68', heightCm: '160',
        allergies: '', chronic: isAr ? 'سكري نوع ثاني، خشونة ركبة' : 'Type 2 Diabetes, Knee Osteoarthritis',
        surgeries: isAr ? 'عملية مياه بيضاء 2023' : 'Cataract surgery 2023',
        emergencyName: isAr ? 'أحمد' : 'Ahmed', emergencyPhone: '01000000000'
      },
      {
        id: m3, name: isAr ? 'يوسف' : 'Youssef', relation: 'son',
        birthDate: addDaysLocal(today, -450), bloodType: 'O+', weightKg: '11', heightCm: '80',
        allergies: isAr ? 'حساسية لاكتوز خفيفة' : 'Mild lactose intolerance',
        chronic: '', surgeries: '', emergencyName: isAr ? 'سارة' : 'Sara', emergencyPhone: '01000000000'
      }
    ],
    records: [
      {
        id: r1, memberId: m2, type: 'lab', date: addDaysLocal(today, -12),
        specialty: isAr ? 'معمل تحاليل' : 'Lab Center', doctor: isAr ? 'معمل البرج' : 'Al Borg Lab',
        diagnosis: isAr ? 'متابعة سكر تراكمي ووظائف كلى' : 'HbA1c & Kidney function panel',
        notes: isAr ? 'النتيجة: HbA1c = 6.7% — تحسّن عن الشهر الماضي.' : 'Result: HbA1c = 6.7% — improved from last check.',
        cost: '450', hasAttachment: false, attachmentIds: []
      },
      {
        id: r2, memberId: m1, type: 'prescription', date: addDaysLocal(today, -28),
        specialty: isAr ? 'قلب وأوعية' : 'Cardiology', doctor: isAr ? 'د. خالد عبد الرحمن' : 'Dr. Khaled Abdelrahman',
        diagnosis: isAr ? 'متابعة الضغط الدوري' : 'Routine blood pressure review',
        notes: isAr ? 'الالتزام بالجرعة الصباحية وتقليل الملح.' : 'Continue morning dose and lower sodium intake.',
        cost: '350', hasAttachment: false, attachmentIds: []
      },
      {
        id: r3, memberId: m3, type: 'vaccine', date: addDaysLocal(today, -35),
        specialty: isAr ? 'أطفال' : 'Pediatrics', doctor: isAr ? 'د. نرمين شريف' : 'Dr. Nermine Sherif',
        diagnosis: isAr ? 'تطعيم عمر السنة' : '12-month immunization',
        notes: isAr ? 'MMR + جديري مائي. خافض حرارة عند اللزوم.' : 'MMR + Varicella. Antipyretic if needed.',
        cost: '250', hasAttachment: false, attachmentIds: []
      }
    ],
    medications: [
      {
        id: uid('med'), memberId: m1, name: isAr ? 'كونكور 5 مجم (Concor)' : 'Concor 5mg',
        dosage: isAr ? 'قرص واحد' : '1 tablet', slots: ['morning'], times: ['08:00'],
        daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startDate: today, endDate: '', pillsRemaining: 14,
        alarmSound: 'bell', reminderEnabled: true, foodTiming: 'after',
        doctor: isAr ? 'د. خالد' : 'Dr. Khaled', refillDate: addDaysLocal(today, 5), active: true, notes: ''
      },
      {
        id: uid('med'), memberId: m2, name: isAr ? 'جلوكوفاج 1000 (Glucophage)' : 'Glucophage 1000mg',
        dosage: isAr ? 'قرص صباحاً ومساءً' : '1 tablet twice daily', slots: ['morning', 'evening'], times: ['09:00', '21:00'],
        daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startDate: today, endDate: '', pillsRemaining: 28,
        alarmSound: 'alarm', reminderEnabled: true, foodTiming: 'after',
        doctor: isAr ? 'د. طارق' : 'Dr. Tarek', refillDate: addDaysLocal(today, 18), active: true, notes: ''
      },
      {
        id: uid('med'), memberId: m2, name: isAr ? 'فيتامين د3 5000' : 'Vitamin D3 5000 IU',
        dosage: isAr ? 'كبسولة بعد الغداء' : '1 capsule after lunch', slots: ['afternoon'], times: ['14:30'],
        daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startDate: today, endDate: '', pillsRemaining: 4,
        alarmSound: 'chime', reminderEnabled: true, foodTiming: 'after',
        doctor: '', refillDate: '', active: true, notes: ''
      }
    ],
    vitals: [
      { id: uid('vit'), memberId: m1, name: isAr ? 'ضغط الدم' : 'Blood Pressure', value: '122/78', unit: 'mmHg', date: today, notes: '' },
      { id: uid('vit'), memberId: m1, name: isAr ? 'ضغط الدم' : 'Blood Pressure', value: '128/82', unit: 'mmHg', date: addDaysLocal(today, -14), notes: '' },
      { id: uid('vit'), memberId: m1, name: isAr ? 'ضغط الدم' : 'Blood Pressure', value: '134/86', unit: 'mmHg', date: addDaysLocal(today, -30), notes: '' },
      { id: uid('vit'), memberId: m2, name: isAr ? 'السكر التراكمي' : 'HbA1c', value: '6.7', unit: '%', date: addDaysLocal(today, -12), notes: '' },
      { id: uid('vit'), memberId: m2, name: isAr ? 'السكر التراكمي' : 'HbA1c', value: '7.2', unit: '%', date: addDaysLocal(today, -100), notes: '' },
      { id: uid('vit'), memberId: m2, name: isAr ? 'السكر التراكمي' : 'HbA1c', value: '7.6', unit: '%', date: addDaysLocal(today, -190), notes: '' }
    ],
    appointments: [
      {
        id: uid('apt'), memberId: m2, title: isAr ? 'متابعة السكر التراكمي' : 'HbA1c Follow-up Visit',
        date: addDaysLocal(today, 4), time: '18:30',
        location: isAr ? 'عيادة د. طارق - المعادي' : 'Dr. Tarek Clinic - Maadi',
        notes: isAr ? 'أخذ آخر تحليل + قائمة الأدوية' : 'Bring latest lab report & meds list',
        remindEnabled: true, remindLeadMins: 120, done: false
      },
      {
        id: uid('apt'), memberId: m3, title: isAr ? 'متابعة تطعيم عمر السنة ونص' : '18-month Vaccination Check',
        date: addDaysLocal(today, 14), time: '13:00',
        location: isAr ? 'مركز الطفل الطبي' : 'Kids Medical Center',
        notes: '', remindEnabled: true, remindLeadMins: 120, done: false
      }
    ],
    medLogs: {},
    attachments: {}
  };
}
