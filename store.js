// ============================================================================
// MediVault (ملفي الطبي) — Dual-Mode Data Store (Firebase Cloud + Local IDB)
// Preserves full compatibility with `medivalut-family` Firestore schema.
// ============================================================================

import { uid, todayLocal, getSampleFamilyData } from './utils.js';

const FIREBASE_VERSION = '10.12.2';
const FIREBASE_BASE = `https://www.gstatic.com/firebasejs/${FIREBASE_VERSION}`;

export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyDJBbw99CBzsR4tLYDKJWQVPXZoJoAYeX8",
  authDomain: "medivalut-family.firebaseapp.com",
  projectId: "medivalut-family",
  storageBucket: "medivalut-family.firebasestorage.app",
  messagingSenderId: "170444924478",
  appId: "1:170444924478:web:c9b5665d9e40497f36d36f",
  measurementId: "G-NC4GTL40B9"
};

const IDB_NAME = 'medivault_local_v2';
const IDB_VERSION = 1;
const IDB_STORES = ['members', 'records', 'medications', 'vitals', 'appointments', 'attachments', 'meta'];

const COLLECTIONS = ['members', 'records', 'medications', 'vitals', 'appointments'];

function openIDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = (ev) => {
      const db = ev.target.result;
      IDB_STORES.forEach((name) => {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name, { keyPath: 'id' });
        }
      });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAll(storeName) {
  const db = await openIDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(storeName, id) {
  const db = await openIDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(storeName, item) {
  const db = await openIDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(item);
    tx.oncomplete = () => resolve(item);
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(storeName, id) {
  const db = await openIDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function normalizeAuthIdentifier(raw) {
  const val = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
  if (val.includes('@')) return val;
  return `${val}@medivault.app`;
}

export class MediVaultStore {
  constructor() {
    this.mode = 'none'; // 'cloud' | 'local' | 'none'
    this.fb = null;     // dynamically loaded firebase SDK functions + handles
    this.user = null;
    this.familyId = null;
    this.unsubs = [];
    this.data = {
      members: [],
      records: [],
      medications: [],
      vitals: [],
      appointments: [],
      medLogs: {} // { [dateStr]: { [medId_slot]: true } }
    };
    this.legacyCount = 0;
    this.legacyCache = null;
    this.syncError = null;
    this.onChange = () => {};
    this.onAuthChange = () => {};
  }

  async initFirebase() {
    if (this.fb) return this.fb;
    const [appMod, authMod, fsMod] = await Promise.all([
      import(`${FIREBASE_BASE}/firebase-app.js`),
      import(`${FIREBASE_BASE}/firebase-auth.js`),
      import(`${FIREBASE_BASE}/firebase-firestore.js`)
    ]);
    const app = appMod.initializeApp(FIREBASE_CONFIG);
    const auth = authMod.getAuth(app);
    let db;
    try {
      db = fsMod.initializeFirestore(app, {
        localCache: fsMod.persistentLocalCache({ tabManager: fsMod.persistentMultipleTabManager() })
      });
    } catch {
      db = fsMod.getFirestore(app);
    }
    this.fb = { app, auth, db, authMod, fsMod };
    return this.fb;
  }

  subscribeAuth(callback) {
    this.onAuthChange = callback;
    const preferLocal = localStorage.getItem('mv_mode') === 'local';
    if (preferLocal) {
      this.enterLocalMode().catch(() => callback({ mode: 'none', user: null }));
      return;
    }
    this.initFirebase()
      .then((fb) => {
        fb.authMod.onAuthStateChanged(fb.auth, async (user) => {
          this._clearListeners();
          if (user) {
            this.mode = 'cloud';
            this.user = user;
            localStorage.setItem('mv_mode', 'cloud');
            await this._resolveFamilySpace(user);
            this._startCloudListeners();
            this._checkLegacyData();
            callback({ mode: 'cloud', user });
          } else {
            this.mode = 'none';
            this.user = null;
            this.familyId = null;
            this._resetData();
            callback({ mode: 'none', user: null });
          }
        });
      })
      .catch((err) => {
        console.warn('Firebase init failed (offline?):', err);
        callback({ mode: 'none', user: null, firebaseUnavailable: true });
      });
  }

  _resetData() {
    this.data = { members: [], records: [], medications: [], vitals: [], appointments: [], medLogs: {} };
    this.legacyCount = 0;
    this.legacyCache = null;
    this.syncError = null;
  }

  _clearListeners() {
    this.unsubs.forEach((fn) => { try { fn(); } catch {} });
    this.unsubs = [];
  }

  async _resolveFamilySpace(user) {
    const cachedFid = localStorage.getItem(`mv_fid_${user.uid}`);
    this.familyId = cachedFid || user.uid;
    try {
      const { db, fsMod } = this.fb;
      const uRef = fsMod.doc(db, 'users', user.uid);
      const snap = await fsMod.getDoc(uRef);
      if (snap.exists() && snap.data().familyId) {
        this.familyId = snap.data().familyId;
      } else {
        await fsMod.setDoc(uRef, {
          uid: user.uid,
          email: user.email || '',
          displayName: user.displayName || '',
          familyId: this.familyId,
          updatedAt: new Date().toISOString()
        }, { merge: true });
      }
      localStorage.setItem(`mv_fid_${user.uid}`, this.familyId);
    } catch (err) {
      // If users collection isn't permitted by custom rules yet, fall back safely to user.uid
      console.warn('users doc fallback:', err?.code || err?.message);
    }
  }

  _startCloudListeners() {
    this._clearListeners();
    const { db, fsMod } = this.fb;
    const fid = this.familyId;
    this.syncError = null;

    const watch = (colName, assignFn) => {
      const q = fsMod.query(fsMod.collection(db, colName), fsMod.where('familyId', '==', fid));
      const unsub = fsMod.onSnapshot(
        q,
        (snap) => {
          this.syncError = null;
          assignFn(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
          this.onChange();
        },
        (err) => {
          console.warn(`Listener error on ${colName}:`, err);
          if (err && err.code === 'permission-denied') {
            this.syncError = 'permission-denied';
          } else {
            this.syncError = err?.code || 'sync-error';
          }
          this.onChange();
        }
      );
      this.unsubs.push(unsub);
    };

    watch('members', (rows) => {
      this.data.members = rows.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));
    });
    watch('records', (rows) => {
      this.data.records = rows.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    });
    watch('medications', (rows) => {
      this.data.medications = rows.sort((a, b) => Number(b.active !== false) - Number(a.active !== false) || (a.name || '').localeCompare(b.name || '', 'ar'));
    });
    watch('vitals', (rows) => {
      this.data.vitals = rows.sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || '').localeCompare(a.createdAt || ''));
    });
    watch('appointments', (rows) => {
      this.data.appointments = rows.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.time || '').localeCompare(b.time || ''));
    });

    // Listen to today's med logs
    const today = todayLocal();
    const logRef = fsMod.doc(db, 'medLogs', `${fid}_${today}`);
    this.unsubs.push(fsMod.onSnapshot(
      logRef,
      (snap) => {
        if (snap.exists()) {
          this.data.medLogs[today] = snap.data().checks || {};
          this.onChange();
        }
      },
      () => { /* optional collection */ }
    ));
  }

  // Safely checks if legacy v1 docs (without familyId/ownerId) exist so zero old data is lost
  async _checkLegacyData() {
    if (!this.fb || !this.user) return;
    const { db, fsMod } = this.fb;
    try {
      const snap = await fsMod.getDocs(fsMod.collection(db, 'members'));
      const legacyMembers = snap.docs.filter((d) => !d.data().familyId && !d.data().ownerId);
      if (legacyMembers.length > 0 && !sessionStorage.getItem('mv_legacy_dismissed')) {
        this.legacyCount = legacyMembers.length;
        this.legacyCache = { memberIds: legacyMembers.map((d) => d.id) };
        this.onChange();
      } else {
        this.legacyCount = 0;
        this.legacyCache = null;
      }
    } catch {
      // Rules already isolate per-family — great! Nothing to claim.
      this.legacyCount = 0;
    }
  }

  async claimLegacyData() {
    if (this.mode !== 'cloud' || !this.fb || !this.user) return 0;
    const { db, fsMod } = this.fb;
    const fid = this.familyId;
    const owner = this.user.uid;
    let total = 0;
    const batchOps = [];
    for (const colName of ['members', 'records', 'medications', 'vitals', 'appointments', 'attachments']) {
      try {
        const snap = await fsMod.getDocs(fsMod.collection(db, colName));
        snap.docs.forEach((d) => {
          const data = d.data();
          if (!data.familyId && !data.ownerId) {
            batchOps.push(fsMod.updateDoc(fsMod.doc(db, colName, d.id), {
              familyId: fid,
              ownerId: owner,
              updatedAt: new Date().toISOString()
            }));
            total++;
          }
        });
      } catch { /* collection may not exist or be blocked */ }
    }
    await Promise.all(batchOps);
    this.legacyCount = 0;
    this.legacyCache = null;
    this.onChange();
    return total;
  }

  async joinFamilySpace(code) {
    const clean = String(code || '').trim();
    if (!clean) throw new Error('empty_code');
    if (this.mode !== 'cloud' || !this.fb || !this.user) throw new Error('not_cloud');
    this.familyId = clean;
    localStorage.setItem(`mv_fid_${this.user.uid}`, clean);
    try {
      await this.fb.fsMod.setDoc(this.fb.fsMod.doc(this.fb.db, 'users', this.user.uid), {
        familyId: clean,
        updatedAt: new Date().toISOString()
      }, { merge: true });
    } catch { /* local override still applies if rules block users */ }
    this._startCloudListeners();
    this.onChange();
  }

  async resetToOwnFamilySpace() {
    if (!this.user) return;
    await this.joinFamilySpace(this.user.uid);
  }

  // AUTH ACTIONS
  async signIn(rawIdentifier, password) {
    const fb = await this.initFirebase();
    const email = normalizeAuthIdentifier(rawIdentifier);
    localStorage.setItem('mv_mode', 'cloud');
    return fb.authMod.signInWithEmailAndPassword(fb.auth, email, password);
  }

  async signUp(name, rawIdentifier, password) {
    const fb = await this.initFirebase();
    const email = normalizeAuthIdentifier(rawIdentifier);
    localStorage.setItem('mv_mode', 'cloud');
    const cred = await fb.authMod.createUserWithEmailAndPassword(fb.auth, email, password);
    if (name) {
      await fb.authMod.updateProfile(cred.user, { displayName: name });
    }
    return cred;
  }

  async resetPassword(email) {
    const fb = await this.initFirebase();
    return fb.authMod.sendPasswordResetEmail(fb.auth, String(email || '').trim());
  }

  async signOut() {
    this._clearListeners();
    if (this.mode === 'local') {
      localStorage.removeItem('mv_mode');
      this.mode = 'none';
      this.user = null;
      this.familyId = null;
      this._resetData();
      this.onAuthChange({ mode: 'none', user: null });
      return;
    }
    localStorage.removeItem('mv_mode');
    if (this.fb) {
      await this.fb.authMod.signOut(this.fb.auth);
    }
  }

  // LOCAL (DEVICE-ONLY) MODE
  async enterLocalMode() {
    this._clearListeners();
    this.mode = 'local';
    this.user = { uid: 'local_device', displayName: 'Local Vault', email: '' };
    this.familyId = 'local_device';
    localStorage.setItem('mv_mode', 'local');
    await this._reloadLocal();
    this.onAuthChange({ mode: 'local', user: this.user });
  }

  async _reloadLocal() {
    const [members, records, medications, vitals, appointments, meta] = await Promise.all([
      idbGetAll('members'),
      idbGetAll('records'),
      idbGetAll('medications'),
      idbGetAll('vitals'),
      idbGetAll('appointments'),
      idbGet('meta', 'medLogs')
    ]);
    this.data.members = members.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ar'));
    this.data.records = records.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    this.data.medications = medications.sort((a, b) => Number(b.active !== false) - Number(a.active !== false));
    this.data.vitals = vitals.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    this.data.appointments = appointments.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.time || '').localeCompare(b.time || ''));
    this.data.medLogs = (meta && meta.logs) || {};
    this.onChange();
  }

  async loadSampleData(lang = 'ar') {
    const sample = getSampleFamilyData(lang);
    for (const m of sample.members) await this.saveItem('members', m.id, m, true);
    for (const r of sample.records) await this.saveItem('records', r.id, r, true);
    for (const med of sample.medications) await this.saveItem('medications', med.id, med, true);
    for (const v of sample.vitals) await this.saveItem('vitals', v.id, v, true);
    for (const a of sample.appointments) await this.saveItem('appointments', a.id, a, true);
  }

  // GENERIC CRUD
  async saveItem(colName, id, payload, isNew = false) {
    const now = new Date().toISOString();
    const docId = id || uid(colName.slice(0, 3));
    const full = {
      ...payload,
      updatedAt: now,
      familyId: this.familyId,
      ownerId: this.user ? this.user.uid : 'local_device'
    };
    if (isNew || !id) full.createdAt = payload.createdAt || now;

    if (this.mode === 'local') {
      await idbPut(colName, { id: docId, ...full });
      await this._reloadLocal();
      return docId;
    }

    const { db, fsMod } = this.fb;
    const ref = fsMod.doc(db, colName, docId);
    if (isNew || !id) {
      await fsMod.setDoc(ref, full);
    } else {
      await fsMod.setDoc(ref, full, { merge: true });
    }
    return docId;
  }

  async deleteItem(colName, id) {
    if (this.mode === 'local') {
      await idbDelete(colName, id);
      await this._reloadLocal();
      return;
    }
    const { db, fsMod } = this.fb;
    await fsMod.deleteDoc(fsMod.doc(db, colName, id));
  }

  // ATTACHMENTS (multi-page + legacy single-doc compatible)
  async saveAttachment(attId, data) {
    const payload = {
      ...data,
      familyId: this.familyId,
      ownerId: this.user ? this.user.uid : 'local_device',
      createdAt: new Date().toISOString()
    };
    if (this.mode === 'local') {
      await idbPut('attachments', { id: attId, ...payload });
      return attId;
    }
    const { db, fsMod } = this.fb;
    await fsMod.setDoc(fsMod.doc(db, 'attachments', attId), payload);
    return attId;
  }

  async getAttachmentsForRecord(record) {
    if (!record) return [];
    const ids = Array.isArray(record.attachmentIds) && record.attachmentIds.length
      ? record.attachmentIds
      : (record.hasAttachment ? [record.id] : []);
    const results = [];
    for (const attId of ids) {
      if (this.mode === 'local') {
        const doc = await idbGet('attachments', attId);
        if (doc && doc.dataUrl) results.push(doc);
      } else {
        const { db, fsMod } = this.fb;
        try {
          const snap = await fsMod.getDoc(fsMod.doc(db, 'attachments', attId));
          if (snap.exists()) results.push({ id: snap.id, ...snap.data() });
        } catch { /* ignore missing */ }
      }
    }
    return results;
  }

  async deleteAttachment(attId) {
    try {
      await this.deleteItem('attachments', attId);
    } catch { /* ignore if missing */ }
  }

  // Delete record + all its attachments
  async deleteRecordCascade(record) {
    const ids = new Set(Array.isArray(record.attachmentIds) ? record.attachmentIds : []);
    if (record.hasAttachment) ids.add(record.id);
    for (const attId of ids) {
      await this.deleteAttachment(attId);
    }
    await this.deleteItem('records', record.id);
  }

  // Delete member + EVERY linked record, attachment, medication, vital & appointment
  async deleteMemberCascade(memberId) {
    const linkedRecs = this.data.records.filter((r) => r.memberId === memberId);
    for (const r of linkedRecs) await this.deleteRecordCascade(r);

    const linkedMeds = this.data.medications.filter((m) => m.memberId === memberId);
    for (const m of linkedMeds) await this.deleteItem('medications', m.id);

    const linkedVitals = this.data.vitals.filter((v) => v.memberId === memberId);
    for (const v of linkedVitals) await this.deleteItem('vitals', v.id);

    const linkedAppts = this.data.appointments.filter((a) => a.memberId === memberId);
    for (const a of linkedAppts) await this.deleteItem('appointments', a.id);

    await this.deleteItem('members', memberId);
  }

  // DAILY MEDICATION CHECK-OFF
  async toggleMedLog(medId, slot, dateStr = todayLocal()) {
    const key = `${medId}_${slot}`;
    if (!this.data.medLogs[dateStr]) this.data.medLogs[dateStr] = {};
    const next = !this.data.medLogs[dateStr][key];
    if (next) this.data.medLogs[dateStr][key] = true;
    else delete this.data.medLogs[dateStr][key];
    this.onChange();

    if (this.mode === 'local') {
      await idbPut('meta', { id: 'medLogs', logs: this.data.medLogs });
      return;
    }
    try {
      const { db, fsMod } = this.fb;
      const logRef = fsMod.doc(db, 'medLogs', `${this.familyId}_${dateStr}`);
      await fsMod.setDoc(logRef, {
        familyId: this.familyId,
        ownerId: this.user.uid,
        date: dateStr,
        checks: this.data.medLogs[dateStr],
        updatedAt: new Date().toISOString()
      }, { merge: true });
    } catch {
      // Fall back to localStorage silently if medLogs isn't permitted
      localStorage.setItem(`mv_medlogs_${dateStr}`, JSON.stringify(this.data.medLogs[dateStr]));
    }
  }

  isMedTaken(medId, slot, dateStr = todayLocal()) {
    if (this.data.medLogs[dateStr] && this.data.medLogs[dateStr][`${medId}_${slot}`]) return true;
    try {
      const raw = JSON.parse(localStorage.getItem(`mv_medlogs_${dateStr}`) || '{}');
      return Boolean(raw[`${medId}_${slot}`]);
    } catch {
      return false;
    }
  }

  // FULL JSON BACKUP & RESTORE
  async exportFullBackup() {
    const attachments = [];
    for (const r of this.data.records) {
      const atts = await this.getAttachmentsForRecord(r);
      atts.forEach((a) => attachments.push(a));
    }
    return {
      app: 'MediVault',
      version: 2,
      exportedAt: new Date().toISOString(),
      members: this.data.members,
      records: this.data.records,
      medications: this.data.medications,
      vitals: this.data.vitals,
      appointments: this.data.appointments,
      attachments
    };
  }

  async importFullBackup(backupObj) {
    if (!backupObj || typeof backupObj !== 'object') throw new Error('invalid_backup');
    if (!Array.isArray(backupObj.members) && !Array.isArray(backupObj.records)) {
      throw new Error('invalid_backup');
    }
    const saveList = async (colName, items) => {
      if (!Array.isArray(items)) return;
      for (const item of items) {
        if (!item || !item.id) continue;
        const { id, ...rest } = item;
        await this.saveItem(colName, id, rest, false);
      }
    };
    await saveList('members', backupObj.members);
    await saveList('records', backupObj.records);
    await saveList('medications', backupObj.medications);
    await saveList('vitals', backupObj.vitals);
    await saveList('appointments', backupObj.appointments);
    if (Array.isArray(backupObj.attachments)) {
      for (const att of backupObj.attachments) {
        if (att && att.id && att.dataUrl) {
          const { id, ...rest } = att;
          await this.saveAttachment(id, rest);
        }
      }
    }
  }
}
