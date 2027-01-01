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

// Normalizes Arabic & Latin text for forgiving mobile search
export function normalizeSearch(str) {
  if (!str) return '';
  return String(str)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // remove tashkeel & tatweel
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .trim();
}

export function todayLocal() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function addDaysLocal(baseDateStr, days) {
  const d = baseDateStr ? new Date(baseDateStr + 'T12:00:00') : new Date();
  d.setDate(d.getDate() + days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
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
  } catch {
    return dateStr;
  }
}

export function getMonthShort(dateStr, lang = 'ar') {
  const d = new Date(dateStr + 'T12:00:00');
  if (Number.isNaN(d.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', { month: 'short' }).format(d);
  } catch {
    return dateStr.slice(5, 7);
  }
}

export function uid(prefix = 'id') {
  if (crypto && crypto.randomUUID) return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

// SHA-256 hash helper for local PIN lock (never stores plain PIN)
export async function sha256(text) {
  if (crypto && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
  }
  // Minimal deterministic fallback for non-secure contexts
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h) ^ text.charCodeAt(i);
  return (h >>> 0).toString(16);
}

// Estimate decoded binary KB from base64 dataURL
export function dataUrlKB(dataUrl) {
  if (!dataUrl) return 0;
  const comma = dataUrl.indexOf(',');
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return Math.round((b64.length * 3) / 4 / 1024);
}

// Adaptive JPEG compression guaranteed to stay safely below Firestore 1 MiB doc limit
export function compressImageAdaptive(file, targetMaxKB = 620) {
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
        resolve({
          dataUrl,
          mimeType: 'image/jpeg',
          sizeKB: dataUrlKB(dataUrl),
          name: file.name || 'image.jpg'
        });
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  });
}

export function readPdfAsDataUrl(file, maxKB = 650) {
  return new Promise((resolve, reject) => {
    if (file.size / 1024 > maxKB) {
      reject(new Error('pdf_too_large'));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read_failed'));
    reader.onload = (ev) => {
      resolve({
        dataUrl: ev.target.result,
        mimeType: 'application/pdf',
        sizeKB: Math.round(file.size / 1024),
        name: file.name || 'document.pdf'
      });
    };
    reader.readAsDataURL(file);
  });
}

export function downloadDataOrText(content, filename, mimeType = 'application/octet-stream') {
  // Android WebView native bridge support when available
  if (window.MediVaultNative && typeof window.MediVaultNative.saveFile === 'function') {
    try {
      if (typeof content === 'string' && content.startsWith('data:')) {
        window.MediVaultNative.saveDataUrl(content, filename, mimeType);
        return;
      }
      window.MediVaultNative.saveFile(content, filename, mimeType);
      return;
    } catch { /* fall through to browser download */ }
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

export function generateICS({ title, date, time, location, description }) {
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
  const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/[,;]/g, '\\$&');
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MediVault//Family Medical Archive//EN',
    'BEGIN:VEVENT',
    `UID:${uid('evt')}@medivault`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`,
    dtStart,
    dtEnd,
    `SUMMARY:${esc(title)}`,
    location ? `LOCATION:${esc(location)}` : '',
    description ? `DESCRIPTION:${esc(description)}` : '',
    'BEGIN:VALARM',
    'TRIGGER:-PT2H',
    'ACTION:DISPLAY',
    `DESCRIPTION:${esc(title)}`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR'
  ].filter(Boolean).join('\r\n');
}

// Parse primary numeric value from vitals (supports "120/80" -> systolic 120)
export function parseVitalNumber(valStr) {
  if (!valStr) return null;
  const s = String(valStr).replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).trim();
  const match = s.match(/(\d+(?:\.\d+)?)/);
  return match ? parseFloat(match[1]) : null;
}

export function classifyVitalStatus(name, valueStr) {
  const n = normalizeSearch(name);
  const raw = String(valueStr || '').replace(/[٠-٩]/g, d => '٠١٢٣٤٥٦٧٨٩'.indexOf(d));
  // Blood pressure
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
  // points: array of { value: number, label: string } in chronological order
  if (!points || points.length < 2) return '';
  const vals = points.map(p => p.value);
  let min = Math.min(...vals);
  let max = Math.max(...vals);
  if (min === max) { min -= 1; max += 1; }
  const W = 280, H = 62, padX = 8, padY = 10;
  const xStep = (W - padX * 2) / (points.length - 1);
  const coords = points.map((p, i) => {
    const x = padX + i * xStep;
    const y = padY + (1 - (p.value - min) / (max - min)) * (H - padY * 2);
    return { x, y, ...p };
  });
  const line = coords.map(c => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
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
    try {
      await navigator.share({ title, text });
      return 'shared';
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancelled';
    }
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
        id: m1,
        name: isAr ? 'أحمد ناصر' : 'Ahmed Nasser',
        relation: 'father',
        birthDate: '1988-05-14',
        bloodType: 'O+',
        weightKg: '82',
        heightCm: '178',
        allergies: isAr ? 'بنسلين (Penicillin)' : 'Penicillin',
        chronic: isAr ? 'ضغط دم خفيف' : 'Mild Hypertension',
        surgeries: '',
        emergencyName: isAr ? 'سارة' : 'Sara',
        emergencyPhone: '01000000000'
      },
      {
        id: m2,
        name: isAr ? 'والدتي (منى)' : 'Mom (Mona)',
        relation: 'mother',
        birthDate: '1962-11-03',
        bloodType: 'A+',
        weightKg: '68',
        heightCm: '160',
        allergies: '',
        chronic: isAr ? 'سكري نوع ثاني، خشونة ركبة' : 'Type 2 Diabetes, Knee Osteoarthritis',
        surgeries: isAr ? 'عملية مياه بيضاء 2023' : 'Cataract surgery 2023',
        emergencyName: isAr ? 'أحمد' : 'Ahmed',
        emergencyPhone: '01000000000'
      },
      {
        id: m3,
        name: isAr ? 'يوسف' : 'Youssef',
        relation: 'son',
        birthDate: addDaysLocal(today, -450),
        bloodType: 'O+',
        weightKg: '11',
        heightCm: '80',
        allergies: isAr ? 'حساسية لاكتوز خفيفة' : 'Mild lactose intolerance',
        chronic: '',
        surgeries: '',
        emergencyName: isAr ? 'سارة' : 'Sara',
        emergencyPhone: '01000000000'
      }
    ],
    records: [
      {
        id: r1, memberId: m2, type: 'lab', date: addDaysLocal(today, -12),
        specialty: isAr ? 'معمل تحاليل' : 'Lab Center',
        doctor: isAr ? 'معمل البرج' : 'Al Borg Lab',
        diagnosis: isAr ? 'متابعة سكر تراكمي ووظائف كلى' : 'HbA1c & Kidney function panel',
        notes: isAr ? 'النتيجة: HbA1c = 6.7% — تحسّن عن الشهر الماضي.' : 'Result: HbA1c = 6.7% — improved from last check.',
        cost: '450', hasAttachment: false, attachmentIds: []
      },
      {
        id: r2, memberId: m1, type: 'prescription', date: addDaysLocal(today, -28),
        specialty: isAr ? 'قلب وأوعية' : 'Cardiology',
        doctor: isAr ? 'د. خالد عبد الرحمن' : 'Dr. Khaled Abdelrahman',
        diagnosis: isAr ? 'متابعة الضغط الدوري' : 'Routine blood pressure review',
        notes: isAr ? 'الالتزام بالجرعة الصباحية وتقليل الملح.' : 'Continue morning dose and lower sodium intake.',
        cost: '350', hasAttachment: false, attachmentIds: []
      },
      {
        id: r3, memberId: m3, type: 'vaccine', date: addDaysLocal(today, -35),
        specialty: isAr ? 'أطفال' : 'Pediatrics',
        doctor: isAr ? 'د. نرمين شريف' : 'Dr. Nermine Sherif',
        diagnosis: isAr ? 'تطعيم عمر السنة' : '12-month immunization',
        notes: isAr ? 'MMR + جديري مائي. خافض حرارة عند اللزوم.' : 'MMR + Varicella. Antipyretic if needed.',
        cost: '', hasAttachment: false, attachmentIds: []
      }
    ],
    medications: [
      {
        id: uid('med'), memberId: m1, name: isAr ? 'كونكور 5 مجم (Concor)' : 'Concor 5mg',
        dosage: isAr ? 'قرص واحد' : '1 tablet', slots: ['morning'], foodTiming: 'after',
        doctor: isAr ? 'د. خالد' : 'Dr. Khaled', refillDate: addDaysLocal(today, 5), active: true, notes: ''
      },
      {
        id: uid('med'), memberId: m2, name: isAr ? 'جلوكوفاج 1000 (Glucophage)' : 'Glucophage 1000mg',
        dosage: isAr ? 'قرص صباحاً ومساءً' : '1 tablet twice daily', slots: ['morning', 'evening'], foodTiming: 'after',
        doctor: isAr ? 'د. طارق' : 'Dr. Tarek', refillDate: addDaysLocal(today, 18), active: true, notes: ''
      },
      {
        id: uid('med'), memberId: m2, name: isAr ? 'فيتامين د3 5000' : 'Vitamin D3 5000 IU',
        dosage: isAr ? 'كبسولة بعد الغداء' : '1 capsule after lunch', slots: ['afternoon'], foodTiming: 'after',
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
        id: uid('apt'), memberId: m2,
        title: isAr ? 'متابعة السكر التراكمي' : 'HbA1c Follow-up Visit',
        date: addDaysLocal(today, 4), time: '18:30',
        location: isAr ? 'عيادة د. طارق - المعادي' : 'Dr. Tarek Clinic - Maadi',
        notes: isAr ? 'أخذ آخر تحليل + قائمة الأدوية' : 'Bring latest lab report & meds list',
        done: false
      },
      {
        id: uid('apt'), memberId: m3,
        title: isAr ? 'متابعة تطعيم عمر السنة ونص' : '18-month Vaccination Check',
        date: addDaysLocal(today, 14), time: '13:00',
        location: isAr ? 'مركز الطفل الطبي' : 'Kids Medical Center',
        notes: '', done: false
      }
    ],
    medLogs: {},
    attachments: {}
  };
}
