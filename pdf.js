// ============================================================================
// Doctor House — Pure Offline Vector-Canvas Direct PDF Generator (PDF 1.4)
// Renders perfectly shaped Arabic RTL & English LTR text using browser Canvas
// (no garbled fonts!), auto-paginates A4 pages, embeds optional prescription
// images, and outputs a real binary `.pdf` file without any external CDN/lib.
// ============================================================================

import { calcAge, calcBMI, formatDateDisplay, formatTime12h, todayLocal, isSafeDataUrl } from './utils.js';

const ltr = (s) => `\u2066${s}\u2069`;
const cleanLbl = (s) => String(s || '').replace(/\s*\*\s*$/, '');

const PAGE_W = 1240; // A4 @ 150 DPI
const PAGE_H = 1754;
const MARGIN = 68;
const CONTENT_W = PAGE_W - MARGIN * 2;
const FONT_AR = "'Cairo', 'Segoe UI', Tahoma, 'Noto Sans Arabic', sans-serif";
const FONT_EN = "'Inter', 'Segoe UI', Arial, sans-serif";

function b64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// Wraps an array of JPEG byte arrays ({ bytes, w, h }) into a real PDF 1.4 Blob
function assemblePdfFromJpegs(pages) {
  const encoder = new TextEncoder();
  const chunks = [];
  let offset = 0;
  const offsets = [0]; // obj 0 placeholder

  const pushBytes = (u8) => { chunks.push(u8); offset += u8.length; };
  const pushStr = (s) => pushBytes(encoder.encode(s));

  pushStr('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');

  // Object numbering:
  // 1 = Catalog, 2 = Pages
  // For each page i (0..n-1): img = 3+i*3, content = 4+i*3, page = 5+i*3
  const pageIds = pages.map((_, i) => 5 + i * 3);

  const startObj = (id) => {
    offsets[id] = offset;
    pushStr(`${id} 0 obj\n`);
  };

  startObj(1);
  pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  startObj(2);
  pushStr(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`);

  // A4 in PDF points: 595.28 x 841.89
  const PW = 595.28;
  const PH = 841.89;

  pages.forEach((pg, i) => {
    const imgId = 3 + i * 3;
    const cntId = 4 + i * 3;
    const pageId = 5 + i * 3;

    startObj(imgId);
    pushStr(`<< /Type /XObject /Subtype /Image /Width ${pg.w} /Height ${pg.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.bytes.length} >>\nstream\n`);
    pushBytes(pg.bytes);
    pushStr('\nendstream\nendobj\n');

    const streamStr = `q\n${PW.toFixed(2)} 0 0 ${PH.toFixed(2)} 0 0 cm\n/Im${i} Do\nQ\n`;
    const streamBytes = encoder.encode(streamStr);
    startObj(cntId);
    pushStr(`<< /Length ${streamBytes.length} >>\nstream\n`);
    pushBytes(streamBytes);
    pushStr('endstream\nendobj\n');

    startObj(pageId);
    pushStr(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW.toFixed(2)} ${PH.toFixed(2)}] /Resources << /XObject << /Im${i} ${imgId} 0 R >> >> /Contents ${cntId} 0 R >>\nendobj\n`);
  });

  const xrefStart = offset;
  const totalObjs = 2 + pages.length * 3;
  pushStr(`xref\n0 ${totalObjs + 1}\n`);
  pushStr('0000000000 65535 f \n');
  for (let id = 1; id <= totalObjs; id++) {
    pushStr(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  pushStr(`trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

  const totalLen = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out;
}

function uint8ToDataUrl(u8, mime = 'application/pdf') {
  let bin = '';
  const step = 8192;
  for (let i = 0; i < u8.length; i += step) {
    bin += String.fromCharCode(...u8.subarray(i, i + step));
  }
  return `data:${mime};base64,${btoa(bin)}`;
}

function loadImage(src) {
  return new Promise((resolve) => {
    if (!isSafeDataUrl(src) || !src.startsWith('data:image/')) { resolve(null); return; }
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

// Paginated A4 canvas writer supporting Arabic RTL & English LTR seamlessly
class ReportCanvasBuilder {
  constructor(lang = 'ar', title = 'Doctor House', subtitle = '') {
    this.lang = lang;
    this.isAr = lang === 'ar';
    this.fontFamily = this.isAr ? FONT_AR : FONT_EN;
    this.title = title;
    this.subtitle = subtitle;
    this.pages = [];
    this.canvas = null;
    this.ctx = null;
    this.y = MARGIN;
    this._newPage(true);
  }

  _newPage(isFirst = false) {
    if (this.canvas) this._finalizePage();
    this.canvas = document.createElement('canvas');
    this.canvas.width = PAGE_W;
    this.canvas.height = PAGE_H;
    this.ctx = this.canvas.getContext('2d');
    this.ctx.fillStyle = '#FFFFFF';
    this.ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    this.ctx.direction = this.isAr ? 'rtl' : 'ltr';
    this.ctx.textAlign = this.isAr ? 'right' : 'left';
    this.ctx.textBaseline = 'top';
    this.y = MARGIN;

    if (isFirst) {
      // Crisp Doctor House header band
      this.ctx.fillStyle = '#0F766E';
      this._roundRect(MARGIN, this.y, CONTENT_W, 118, 18, true, false);
      this.ctx.fillStyle = '#FFFFFF';
      this.ctx.font = `800 36px ${this.fontFamily}`;
      this._drawText(this.title, 28, this.y + 22, CONTENT_W - 56);
      this.ctx.fillStyle = 'rgba(255,255,255,0.88)';
      this.ctx.font = `600 20px ${this.fontFamily}`;
      this._drawText(this.subtitle || `${todayLocal()} • Doctor House Medical Report`, 28, this.y + 74, CONTENT_W - 56);
      this.y += 148;
    } else {
      // Slim running header on continuation pages
      this.ctx.fillStyle = '#0F766E';
      this.ctx.font = `700 18px ${this.fontFamily}`;
      this._drawText(`${this.title} — ${this.subtitle}`, 0, this.y, CONTENT_W);
      this.ctx.fillStyle = '#CBD8D5';
      this.ctx.fillRect(MARGIN, this.y + 30, CONTENT_W, 2);
      this.y += 52;
    }
  }

  _finalizePage() {
    const pageNum = this.pages.length + 1;
    this.ctx.fillStyle = '#E2ECEA';
    this.ctx.fillRect(MARGIN, PAGE_H - MARGIN - 28, CONTENT_W, 1.5);
    this.ctx.fillStyle = '#6C807D';
    this.ctx.font = `600 17px ${FONT_EN}`;
    this.ctx.direction = 'ltr';
    this.ctx.textAlign = 'left';
    this.ctx.fillText(`Doctor House Medical Report • ${todayLocal()}`, MARGIN, PAGE_H - MARGIN - 16);
    this.ctx.textAlign = 'right';
    this.ctx.fillText(`Page ${pageNum}`, PAGE_W - MARGIN, PAGE_H - MARGIN - 16);

    const dataUrl = this.canvas.toDataURL('image/jpeg', 0.86);
    const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    this.pages.push({ bytes: b64ToBytes(b64), w: PAGE_W, h: PAGE_H });
  }

  _ensureSpace(neededPx) {
    if (this.y + neededPx > PAGE_H - MARGIN - 48) {
      this._newPage(false);
    }
  }

  _roundRect(x, y, w, h, r, fill, stroke) {
    const ctx = this.ctx;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
    if (fill) ctx.fill();
    if (stroke) ctx.stroke();
  }

  _drawText(text, insetX, y, _maxW) {
    const x = this.isAr ? (PAGE_W - MARGIN - insetX) : (MARGIN + insetX);
    this.ctx.direction = this.isAr ? 'rtl' : 'ltr';
    this.ctx.textAlign = this.isAr ? 'right' : 'left';
    this.ctx.fillText(String(text || ''), x, y);
  }

  _wrapLines(text, maxW, fontStr) {
    this.ctx.font = fontStr;
    const words = String(text || '').split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const lines = [];
    let cur = words[0];
    for (let i = 1; i < words.length; i++) {
      const test = cur + ' ' + words[i];
      if (this.ctx.measureText(test).width <= maxW) cur = test;
      else { lines.push(cur); cur = words[i]; }
    }
    lines.push(cur);
    return lines;
  }

  addAlertBox(text, bg = '#FEF2F2', border = '#DC2626', color = '#991B1B') {
    const font = `700 22px ${this.fontFamily}`;
    const lines = this._wrapLines(text, CONTENT_W - 44, font);
    const boxH = Math.max(54, lines.length * 32 + 24);
    this._ensureSpace(boxH + 14);
    this.ctx.fillStyle = bg;
    this.ctx.strokeStyle = border;
    this.ctx.lineWidth = 2.5;
    this._roundRect(MARGIN, this.y, CONTENT_W, boxH, 12, true, true);
    this.ctx.fillStyle = color;
    this.ctx.font = font;
    lines.forEach((ln, idx) => this._drawText(ln, 22, this.y + 14 + idx * 32, CONTENT_W - 44));
    this.y += boxH + 18;
  }

  addSectionTitle(text) {
    this._ensureSpace(64);
    this.y += 10;
    this.ctx.fillStyle = '#0F766E';
    this.ctx.font = `800 25px ${this.fontFamily}`;
    this._drawText(text, 0, this.y, CONTENT_W);
    this.ctx.fillStyle = '#0F766E';
    this.ctx.fillRect(MARGIN, this.y + 38, CONTENT_W, 2.5);
    this.y += 52;
  }

  addParagraph(text, color = '#1E293B', bold = false, size = 20) {
    const font = `${bold ? '700' : '500'} ${size}px ${this.fontFamily}`;
    const lines = this._wrapLines(text, CONTENT_W - 10, font);
    const lineH = Math.round(size * 1.48);
    this._ensureSpace(lines.length * lineH + 10);
    this.ctx.fillStyle = color;
    this.ctx.font = font;
    lines.forEach((ln) => {
      this._ensureSpace(lineH + 4);
      this._drawText(ln, 4, this.y, CONTENT_W - 8);
      this.y += lineH;
    });
    this.y += 8;
  }

  addKeyValueGrid(pairs) {
    const clean = pairs.filter((p) => p && p.value);
    if (!clean.length) return;
    const cols = 2;
    const gap = 16;
    const boxW = (CONTENT_W - gap) / cols;
    const boxH = 66;
    for (let i = 0; i < clean.length; i += cols) {
      this._ensureSpace(boxH + 12);
      for (let c = 0; c < cols; c++) {
        const item = clean[i + c];
        if (!item) continue;
        const x = this.isAr ? (MARGIN + (cols - 1 - c) * (boxW + gap)) : (MARGIN + c * (boxW + gap));
        this.ctx.fillStyle = '#F3F7F6';
        this.ctx.strokeStyle = '#DCE8E5';
        this.ctx.lineWidth = 1.5;
        this._roundRect(x, this.y, boxW, boxH, 10, true, true);
        this.ctx.fillStyle = '#6C807D';
        this.ctx.font = `700 15px ${this.fontFamily}`;
        this.ctx.direction = this.isAr ? 'rtl' : 'ltr';
        this.ctx.textAlign = this.isAr ? 'right' : 'left';
        this.ctx.fillText(String(item.label), this.isAr ? x + boxW - 14 : x + 14, this.y + 10);
        this.ctx.fillStyle = item.accent || '#0F1F1D';
        this.ctx.font = `800 20px ${this.fontFamily}`;
        this.ctx.fillText(String(item.value), this.isAr ? x + boxW - 14 : x + 14, this.y + 33);
      }
      this.y += boxH + 12;
    }
    this.y += 6;
  }

  addTable(headers, rows, colWeights) {
    if (!rows.length) return;
    const totalW = colWeights.reduce((a, b) => a + b, 0);
    const colWidths = colWeights.map((w) => (w / totalW) * CONTENT_W);
    const drawRow = (cells, isHeader = false) => {
      const font = `${isHeader ? '800' : '600'} ${isHeader ? 18 : 17}px ${this.fontFamily}`;
      const wrapped = cells.map((c, idx) => this._wrapLines(String(c ?? '-'), colWidths[idx] - 18, font));
      const maxLines = Math.max(1, ...wrapped.map((w) => w.length));
      const rowH = maxLines * 24 + 18;
      this._ensureSpace(rowH + 4);

      this.ctx.fillStyle = isHeader ? '#0F766E' : '#FFFFFF';
      this.ctx.fillRect(MARGIN, this.y, CONTENT_W, rowH);
      this.ctx.strokeStyle = '#CBD8D5';
      this.ctx.lineWidth = 1;
      this.ctx.strokeRect(MARGIN, this.y, CONTENT_W, rowH);

      let cursorX = this.isAr ? PAGE_W - MARGIN : MARGIN;
      cells.forEach((_, idx) => {
        const cw = colWidths[idx];
        const cellRight = this.isAr ? cursorX : cursorX + cw;
        const cellLeft = this.isAr ? cursorX - cw : cursorX;
        if (idx > 0) {
          this.ctx.beginPath();
          this.ctx.moveTo(this.isAr ? cellRight : cellLeft, this.y);
          this.ctx.lineTo(this.isAr ? cellRight : cellLeft, this.y + rowH);
          this.ctx.stroke();
        }
        this.ctx.fillStyle = isHeader ? '#FFFFFF' : '#0F1F1D';
        this.ctx.font = font;
        this.ctx.direction = this.isAr ? 'rtl' : 'ltr';
        this.ctx.textAlign = this.isAr ? 'right' : 'left';
        wrapped[idx].forEach((ln, li) => {
          this.ctx.fillText(ln, this.isAr ? cellRight - 10 : cellLeft + 10, this.y + 10 + li * 24);
        });
        cursorX = this.isAr ? cursorX - cw : cursorX + cw;
      });
      this.y += rowH;
    };

    drawRow(headers.map(cleanLbl), true);
    rows.forEach((r) => drawRow(r, false));
    this.y += 18;
  }

  async addImage(dataUrl, caption = '') {
    const img = await loadImage(dataUrl);
    if (!img) return;
    const maxW = CONTENT_W;
    const maxH = 680;
    const scale = Math.min(maxW / img.width, maxH / img.height, 1.5);
    const dw = Math.round(img.width * scale);
    const dh = Math.round(img.height * scale);
    this._ensureSpace(dh + 44);
    if (caption) this.addParagraph(caption, '#475C59', true, 18);
    const x = MARGIN + Math.round((CONTENT_W - dw) / 2);
    this.ctx.strokeStyle = '#CBD8D5';
    this.ctx.lineWidth = 2;
    this.ctx.drawImage(img, x, this.y, dw, dh);
    this.ctx.strokeRect(x, this.y, dw, dh);
    this.y += dh + 22;
  }

  toPdfDataUrl() {
    this._finalizePage();
    const bytes = assemblePdfFromJpegs(this.pages);
    return uint8ToDataUrl(bytes, 'application/pdf');
  }
}

export function generateMemberPdfDataUrl({ member, medications, vitals, records, lang, t, getTypeLabel, getRelationLabel, getFoodLabel }) {
  const isAr = lang === 'ar';
  const b = new ReportCanvasBuilder(
    lang,
    `${t('appTitle')} — ${member.name}`,
    `${getRelationLabel(member.relation) || ''} ${calcAge(member.birthDate, t) ? '• ' + calcAge(member.birthDate, t) : ''} • ${todayLocal()}`.trim()
  );

  const bmi = calcBMI(member.weightKg, member.heightCm);
  b.addKeyValueGrid([
    { label: t('bloodType'), value: member.bloodType ? ltr(member.bloodType) : '--', accent: member.bloodType ? '#DC2626' : '#6C807D' },
    { label: t('birthDate'), value: member.birthDate ? formatDateDisplay(member.birthDate, lang) : '--' },
    { label: t('weightKg') + ' / ' + t('heightCm'), value: [member.weightKg ? ltr(`${member.weightKg} kg`) : '', member.heightCm ? ltr(`${member.heightCm} cm`) : ''].filter(Boolean).join(' • ') || '--' },
    { label: t('bmiLabel'), value: bmi || '--' },
    { label: t('emergencyContact'), value: [member.emergencyName, member.emergencyPhone].filter(Boolean).join(' — ') || '--' },
    { label: t('chronic'), value: member.chronic || (isAr ? 'لا يوجد' : 'None') }
  ]);

  if (member.allergies) b.addAlertBox(`⚠️ ${t('allergyLabel')} ${member.allergies}`);
  if (member.surgeries) b.addParagraph(`${t('surgeriesLabel')} ${member.surgeries}`, '#334155', false, 19);

  const activeMeds = medications.filter((x) => x.memberId === member.id && x.active !== false);
  b.addSectionTitle(`${t('activeMedsTitle')} (${activeMeds.length})`);
  if (activeMeds.length) {
    b.addTable(
      [t('medName'), t('medDosage'), t('medFood'), isAr ? 'المواعيد' : 'Times'],
      activeMeds.map((x) => [
        x.name,
        x.dosage || '-',
        getFoodLabel(x.foodTiming) || '-',
        (Array.isArray(x.times) ? x.times.map((tm) => formatTime12h(tm, lang)).join(' / ') : '-')
      ]),
      [3, 2.2, 1.5, 2.2]
    );
  } else {
    b.addParagraph(t('noMedsTitle'), '#6C807D');
  }

  const mVitals = vitals.filter((v) => v.memberId === member.id).slice(0, 20);
  if (mVitals.length) {
    b.addSectionTitle(`${t('latestVitals')} (${mVitals.length})`);
    b.addTable(
      [t('vitalName'), t('vitalValue'), t('date'), t('vitalNotes')],
      mVitals.map((v) => [v.name, ltr(`${v.value} ${v.unit || ''}`.trim()), ltr(v.date || '-'), v.notes || '-']),
      [2.5, 1.8, 1.8, 2.5]
    );
  }

  const mRecs = records.filter((r) => r.memberId === member.id);
  b.addSectionTitle(`${t('tabRecords')} (${mRecs.length})`);
  if (mRecs.length) {
    b.addTable(
      [t('date'), t('recordType'), t('specialty'), t('doctor'), t('diagnosis')],
      mRecs.map((r) => [ltr(r.date || '-'), getTypeLabel(r.type), r.specialty || '-', r.doctor || '-', r.diagnosis || r.notes || '-']),
      [1.6, 1.3, 1.8, 1.9, 3.0]
    );
  } else {
    b.addParagraph(t('noRecordsTitle'), '#6C807D');
  }

  return b.toPdfDataUrl();
}

export function generateFamilyPdfDataUrl({ members, medications, vitals, records, lang, t, getTypeLabel, getRelationLabel, getFoodLabel }) {
  const b = new ReportCanvasBuilder(
    lang,
    t('appTitle'),
    `${t('familyMembers')} (${members.length}) • ${todayLocal()}`
  );
  members.forEach((member, idx) => {
    if (idx > 0) b._newPage(false);
    b.addSectionTitle(`${member.name} ${getRelationLabel(member.relation) ? '(' + getRelationLabel(member.relation) + ')' : ''}`);
    if (member.allergies) b.addAlertBox(`⚠️ ${t('allergyLabel')} ${member.allergies}`);
    b.addKeyValueGrid([
      { label: t('bloodType'), value: member.bloodType ? ltr(member.bloodType) : '--', accent: member.bloodType ? '#DC2626' : '#6C807D' },
      { label: t('birthDate'), value: member.birthDate ? `${formatDateDisplay(member.birthDate, lang)} (${calcAge(member.birthDate, t)})` : '--' },
      { label: t('chronic'), value: member.chronic || '--' },
      { label: t('emergencyContact'), value: [member.emergencyName, member.emergencyPhone].filter(Boolean).join(' — ') || '--' }
    ]);
    const activeMeds = medications.filter((x) => x.memberId === member.id && x.active !== false);
    if (activeMeds.length) {
      b.addParagraph(t('activeMedsTitle'), '#0F766E', true, 20);
      b.addTable(
        [t('medName'), t('medDosage'), t('medFood')],
        activeMeds.map((x) => [x.name, x.dosage || '-', getFoodLabel(x.foodTiming) || '-']),
        [3.2, 2.6, 2]
      );
    }
    const mRecs = records.filter((r) => r.memberId === member.id).slice(0, 10);
    if (mRecs.length) {
      b.addParagraph(t('latestVisits'), '#0F766E', true, 20);
      b.addTable(
        [t('date'), t('recordType'), t('specialty'), t('diagnosis')],
        mRecs.map((r) => [r.date || '-', getTypeLabel(r.type), r.specialty || '-', r.diagnosis || r.notes || '-']),
        [1.8, 1.5, 2.2, 3.5]
      );
    }
  });
  return b.toPdfDataUrl();
}

export async function generateSingleRecordPdfDataUrl({ record, member, attachments, lang, t, getTypeLabel }) {
  const b = new ReportCanvasBuilder(
    lang,
    `${t('appTitle')} — ${getTypeLabel(record.type)}`,
    `${member ? member.name + ' • ' : ''}${record.date || todayLocal()}`
  );
  b.addKeyValueGrid([
    { label: t('member'), value: member ? member.name : '--' },
    { label: t('date'), value: record.date || '--' },
    { label: t('specialty'), value: record.specialty || '--' },
    { label: t('doctor'), value: record.doctor || '--' },
    { label: t('cost'), value: record.cost || '--' },
    { label: t('recordType'), value: getTypeLabel(record.type) }
  ]);
  if (record.diagnosis) {
    b.addSectionTitle(t('diagnosis'));
    b.addParagraph(record.diagnosis, '#0F1F1D', true, 21);
  }
  if (record.notes) {
    b.addSectionTitle(t('notes'));
    b.addParagraph(record.notes, '#334155', false, 20);
  }
  if (Array.isArray(attachments) && attachments.length) {
    b.addSectionTitle(`${t('existingAttachments')} (${attachments.length})`);
    for (let i = 0; i < attachments.length; i++) {
      const a = attachments[i];
      if (a.mimeType && a.mimeType.startsWith('image/')) {
        await b.addImage(a.dataUrl, `${i + 1}. ${a.name || 'Attachment'}`);
      }
    }
  }
  return b.toPdfDataUrl();
}

export function generateTimelinePdfDataUrl({ records, members, lang, t, getTypeLabel }) {
  const mMap = new Map(members.map((m) => [m.id, m.name]));
  const b = new ReportCanvasBuilder(
    lang,
    `${t('appTitle')} — ${t('navTimeline')}`,
    `${records.length} ${t('recordsShort')} • ${todayLocal()}`
  );
  if (records.length) {
    b.addTable(
      [t('date'), t('member'), t('recordType'), t('specialty'), t('doctor'), t('diagnosis'), t('cost')],
      records.map((r) => [
        r.date || '-', mMap.get(r.memberId) || '-', getTypeLabel(r.type),
        r.specialty || '-', r.doctor || '-', r.diagnosis || r.notes || '-', r.cost || '-'
      ]),
      [1.4, 1.5, 1.2, 1.6, 1.6, 2.5, 0.9]
    );
  } else {
    b.addParagraph(t('noRecordsTitle'), '#6C807D');
  }
  return b.toPdfDataUrl();
}
