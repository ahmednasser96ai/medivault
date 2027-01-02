// ============================================================================
// MediVault (ملفي الطبي) — Dual-Mode Data Store (Firebase Cloud + Local IDB)
// Preserves full compatibility with `medivalut-family` Firestore schema.
// ============================================================================

import { uid, todayLocal, addDaysLocal, getSampleFamilyData, sanitizeImportedBackup, generateSecureToken } from './utils.js';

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
    this.inviteCode = localStorage.getItem(`mv_inv_${user.uid}`) || '';
    this.familyAdminUid = user.uid;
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

      // Ensure hardened /families/{familyId} & /invites/{inviteCode} exist
      const fRef = fsMod.doc(db, 'families', this.familyId);
      const fSnap = await fsMod.getDoc(fRef);
      if (fSnap.exists()) {
        const fd = fSnap.data();
        this.familyAdminUid = fd.adminUid || this.familyId;
        this.inviteCode = fd.inviteCode || this.inviteCode;
      } else if (this.familyId === user.uid) {
        const newCode = generateSecureToken(20);
        await fsMod.setDoc(fRef, {
          adminUid: user.uid,
          memberUids: [user.uid],
          inviteCode: newCode,
          createdAt: new Date().toISOString()
        });
        await fsMod.setDoc(fsMod.doc(db, 'invites', newCode), {
          familyId: this.familyId,
          createdBy: user.uid,
          createdAt: new Date().toISOString()
        });
        this.inviteCode = newCode;
      }
      if (this.inviteCode) localStorage.setItem(`mv_inv_${user.uid}`, this.inviteCode);
    } catch (err) {
      console.warn('family/users setup fallback:', err?.code || err?.message);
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
          this.syncError = (err && err.code === 'permission-denied') ? 'permission-denied' : (err?.code || 'sync-error');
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
      () => {}
    ));

    // Fetch prior 6 days for 7-day adherence view
    for (let i = 1; i <= 6; i++) {
      const ds = addDaysLocal(today, -i);
      fsMod.getDoc(fsMod.doc(db, 'medLogs', `${fid}_${ds}`))
        .then((snap) => {
          if (snap.exists()) {
            this.data.medLogs[ds] = snap.data().checks || {};
            this.onChange();
          }
        })
        .catch(() => {});
    }
  }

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
      } catch {}
    }
    await Promise.all(batchOps);
    this.legacyCount = 0;
    this.legacyCache = null;
    this.onChange();
    return total;
  }

  async regenerateInviteCode() {
    if (this.mode !== 'cloud' || !this.fb || !this.user) return '';
    const { db, fsMod } = this.fb;
    const oldCode = this.inviteCode;
    const newCode = generateSecureToken(20);
    await fsMod.setDoc(fsMod.doc(db, 'invites', newCode), {
      familyId: this.familyId,
      createdBy: this.user.uid,
      createdAt: new Date().toISOString()
    });
    await fsMod.setDoc(fsMod.doc(db, 'families', this.familyId), {
      inviteCode: newCode,
      updatedAt: new Date().toISOString()
    }, { merge: true });
    if (oldCode) {
      try { await fsMod.deleteDoc(fsMod.doc(db, 'invites', oldCode)); } catch {}
    }
    this.inviteCode = newCode;
    localStorage.setItem(`mv_inv_${this.user.uid}`, newCode);
    this.onChange();
    return newCode;
  }

  async joinFamilySpace(code) {
    const clean = String(code || '').trim();
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(clean)) throw new Error('invalid_code');
    if (this.mode !== 'cloud' || !this.fb || !this.user) throw new Error('not_cloud');
    const { db, fsMod } = this.fb;
    let targetFamilyId = clean;
    let usedInvite = '';

    // Preferred secure lookup via secret /invites/{code}
    try {
      const invSnap = await fsMod.getDoc(fsMod.doc(db, 'invites', clean));
      if (invSnap.exists() && invSnap.data().familyId) {
        targetFamilyId = invSnap.data().familyId;
        usedInvite = clean;
        const fRef = fsMod.doc(db, 'families', targetFamilyId);
        const fSnap = await fsMod.getDoc(fRef);
        if (fSnap.exists()) {
          const existing = Array.isArray(fSnap.data().memberUids) ? fSnap.data().memberUids : [];
          if (!existing.includes(this.user.uid)) {
            await fsMod.setDoc(fRef, {
              memberUids: [...existing, this.user.uid],
              lastInviteCode: usedInvite
            }, { merge: true });
          }
        }
      }
    } catch {}

    this.familyId = targetFamilyId;
    localStorage.setItem(`mv_fid_${this.user.uid}`, targetFamilyId);
    try {
      await fsMod.setDoc(fsMod.doc(db, 'users', this.user.uid), {
        familyId: targetFamilyId,
        joinInviteCode: usedInvite,
        updatedAt: new Date().toISOString()
      }, { merge: true });
    } catch {}
    this._startCloudListeners();
    this.onChange();
  }

  async resetToOwnFamilySpace() {
    if (!this.user) return;
    const { db, fsMod } = this.fb;
    this.familyId = this.user.uid;
    localStorage.setItem(`mv_fid_${this.user.uid}`, this.user.uid);
    try {
      await fsMod.setDoc(fsMod.doc(db, 'users', this.user.uid), {
        familyId: this.user.uid,
        updatedAt: new Date().toISOString()
      }, { merge: true });
    } catch {}
    this._startCloudListeners();
    this.onChange();
  }

  // AUTH & ACCOUNT MANAGEMENT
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
    if (name) await fb.authMod.updateProfile(cred.user, { displayName: name });
    return cred;
  }

  async updateDisplayName(name) {
    if (this.mode !== 'cloud' || !this.fb || !this.user) return;
    await this.fb.authMod.updateProfile(this.user, { displayName: name });
    try {
      await this.fb.fsMod.setDoc(this.fb.fsMod.doc(this.fb.db, 'users', this.user.uid), {
        displayName: name,
        updatedAt: new Date().toISOString()
      }, { merge: true });
    } catch {}
    this.onChange();
  }

  async changePassword(currentPw, newPw) {
    if (this.mode !== 'cloud' || !this.fb || !this.user) throw new Error('not_cloud');
    const { authMod } = this.fb;
    const cred = authMod.EmailAuthProvider.credential(this.user.email, currentPw);
    await authMod.reauthenticateWithCredential(this.user, cred);
    await authMod.updatePassword(this.user, newPw);
  }

  async deleteCurrentAccount(currentPw) {
    if (this.mode !== 'cloud' || !this.fb || !this.user) throw new Error('not_cloud');
    const { authMod, fsMod, db } = this.fb;
    const cred = authMod.EmailAuthProvider.credential(this.user.email, currentPw);
    await authMod.reauthenticateWithCredential(this.user, cred);
    try { await fsMod.deleteDoc(fsMod.doc(db, 'users', this.user.uid)); } catch {}
    await authMod.deleteUser(this.user);
    localStorage.removeItem('mv_mode');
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
    if (this.fb) await this.fb.authMod.signOut(this.fb.auth);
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

  async clearAllLocalData() {
    if (this.mode !== 'local') return;
    const db = await openIDB();
    await Promise.all(IDB_STORES.map((s) => new Promise((res) => {
      const tx = db.transaction(s, 'readwrite');
      tx.objectStore(s).clear();
      tx.oncomplete = () => res();
      tx.onerror = () => res();
    })));
    await this._reloadLocal();
  }

  async _reloadLocal() {
    const [members, records, medications, vitals, appointments, meta] = await Promise.all([
      idbGetAll('members'), idbGetAll('records'), idbGetAll('medications'),
      idbGetAll('vitals'), idbGetAll('appointments'), idbGet('meta', 'medLogs')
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

  // GENERIC CRUD (preserves original ownerId on update for strict Firestore rules)
  async saveItem(colName, id, payload, isNew = false) {
    const now = new Date().toISOString();
    const docId = id || uid(colName.slice(0, 3));
    const existingList = this.data[colName] || [];
    const existing = (!isNew && id) ? existingList.find((x) => x.id === id) : null;
    const ownerId = (existing && existing.ownerId) || (this.user ? this.user.uid : 'local_device');
    const familyId = (existing && existing.familyId) || this.familyId;

    const full = { ...payload, updatedAt: now, familyId, ownerId };
    if (isNew || !id) full.createdAt = payload.createdAt || now;

    if (this.mode === 'local') {
      await idbPut(colName, { id: docId, ...full });
      await this._reloadLocal();
      return docId;
    }

    const { db, fsMod } = this.fb;
    const ref = fsMod.doc(db, colName, docId);
    if (isNew || !id) await fsMod.setDoc(ref, full);
    else await fsMod.setDoc(ref, full, { merge: true });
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

  // ATTACHMENTS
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
        } catch {}
      }
    }
    return results;
  }

  async deleteAttachment(attId) {
    try { await this.deleteItem('attachments', attId); } catch {}
  }

  async deleteRecordCascade(record) {
    const ids = new Set(Array.isArray(record.attachmentIds) ? record.attachmentIds : []);
    if (record.hasAttachment) ids.add(record.id);
    for (const attId of ids) await this.deleteAttachment(attId);
    await this.deleteItem('records', record.id);
  }

  async deleteMemberCascade(memberId) {
    for (const r of this.data.records.filter((x) => x.memberId === memberId)) await this.deleteRecordCascade(r);
    for (const m of this.data.medications.filter((x) => x.memberId === memberId)) await this.deleteItem('medications', m.id);
    for (const v of this.data.vitals.filter((x) => x.memberId === memberId)) await this.deleteItem('vitals', v.id);
    for (const a of this.data.appointments.filter((x) => x.memberId === memberId)) await this.deleteItem('appointments', a.id);
    await this.deleteItem('members', memberId);
  }

  // DAILY MEDICATION CHECK-OFF + OPTIONAL PILL COUNT AUTO-DECREMENT
  async toggleMedLog(medId, slot, dateStr = todayLocal(), forceVal = null) {
    const key = `${medId}_${slot}`;
    if (!this.data.medLogs[dateStr]) this.data.medLogs[dateStr] = {};
    const prev = Boolean(this.data.medLogs[dateStr][key]);
    const next = forceVal === null ? !prev : Boolean(forceVal);
    if (prev === next) return next;

    if (next) this.data.medLogs[dateStr][key] = true;
    else delete this.data.medLogs[dateStr][key];
    this.onChange();

    // Update remaining pills count automatically if user tracks it
    const med = this.data.medications.find((x) => x.id === medId);
    if (med && med.pillsRemaining !== undefined && med.pillsRemaining !== '' && med.pillsRemaining !== null) {
      const cur = Number(med.pillsRemaining);
      if (!Number.isNaN(cur)) {
        const nextCount = Math.max(0, cur + (next ? -1 : 1));
        try { await this.saveItem('medications', med.id, { ...med, pillsRemaining: nextCount }, false); } catch {}
      }
    }

    if (this.mode === 'local') {
      await idbPut('meta', { id: 'medLogs', logs: this.data.medLogs });
      return next;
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
      localStorage.setItem(`mv_medlogs_${dateStr}`, JSON.stringify(this.data.medLogs[dateStr]));
    }
    return next;
  }

  isMedTaken(medId, slot, dateStr = todayLocal()) {
    if (this.data.medLogs[dateStr] && this.data.medLogs[dateStr][`${medId}_${slot}`]) return true;
    try {
      const raw = JSON.parse(localStorage.getItem(`mv_medlogs_${dateStr}`) || '{}');
      return Boolean(raw[`${medId}_${slot}`]);
    } catch { return false; }
  }

  // FULL JSON BACKUP & RESTORE (SANITIZED)
  async exportFullBackup() {
    const attachments = [];
    for (const r of this.data.records) {
      const atts = await this.getAttachmentsForRecord(r);
      atts.forEach((a) => attachments.push(a));
    }
    return {
      app: 'Doctor House',
      version: 3.0,
      exportedAt: new Date().toISOString(),
      members: this.data.members,
      records: this.data.records,
      medications: this.data.medications,
      vitals: this.data.vitals,
      appointments: this.data.appointments,
      attachments
    };
  }

  async importFullBackup(rawBackupObj) {
    const clean = sanitizeImportedBackup(rawBackupObj);
    const saveList = async (colName, items) => {
      for (const item of items) {
        const { id, ...rest } = item;
        await this.saveItem(colName, id, rest, false);
      }
    };
    await saveList('members', clean.members);
    await saveList('records', clean.records);
    await saveList('medications', clean.medications);
    await saveList('vitals', clean.vitals);
    await saveList('appointments', clean.appointments);
    for (const att of clean.attachments) {
      const { id, ...rest } = att;
      await this.saveAttachment(id, rest);
    }
    return clean;
  }
}
