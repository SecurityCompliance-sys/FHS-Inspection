/* ============================================================================
 * FHS Inspection — ฟังก์ชันที่ใช้ร่วมกันทุกหน้า
 * ----------------------------------------------------------------------------
 * เดิมโค้ดเหล่านี้ถูกคัดลอกไว้ในทุกไฟล์ HTML (esc / sha256 / cld / tsDate …)
 * รวมมาไว้ที่เดียวเพื่อให้แก้บั๊กครั้งเดียวมีผลทั้งระบบ
 * ==========================================================================*/

import { doc, getDoc, getDocs, getDocsFromCache, getFirestore, initializeFirestore, updateDoc, Timestamp, runTransaction,
         persistentLocalCache, persistentMultipleTabManager, terminate, clearIndexedDbPersistence,
         waitForPendingWrites } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { RULES } from "./config.js";

/* ---------------------------------------------------------------------------
 * 1) esc — escape สำหรับ HTML ทั้ง text node และ attribute
 *
 * ⚠️ ของเดิมใช้ `div.textContent = s; return div.innerHTML` ซึ่ง **ไม่ escape
 *    เครื่องหมายคำพูด** ( " และ ' ) แต่ค่าจาก Firestore ถูก interpolate ลงใน
 *    attribute หลายจุด เช่น  class="${esc(x)}" , title="…" , data-full="${esc(u)}"
 *    → ถ้าค่ามี " ก็หลุดออกจาก attribute แล้ว inject HTML/JS ได้ (XSS)
 *    ตัวนี้ escape ครบ 5 ตัว (& < > " ') จึงปลอดภัยทั้งสองบริบท
 *    หมายเหตุ: เบราว์เซอร์จะ decode &#39; กลับเป็น ' เมื่อแสดงผล หน้าตาไม่เปลี่ยน
 * -------------------------------------------------------------------------*/
const ESC_MAP = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ESC_MAP[c]);

/** เหมือน esc แต่กันไว้ใช้กับค่าใน CSS/URL — ตัดอักขระที่ทำให้หลุดบริบท */
export const escUrl = (u) => {
  const s = String(u == null ? "" : u).trim();
  return /^(https?:|\/|\.\/|data:image\/)/i.test(s) ? esc(s) : "";
};

/* ---------------------------------------------------------------------------
 * 2) cld — ขอรูปย่อจาก Cloudinary แทนรูปเต็ม (ลด bandwidth มหาศาล)
 *    cld(url, 300)                                  → w_300,q_auto,f_auto
 *    cld(url, 'c_fill,w_300,h_300,q_auto,f_auto')   → ตามที่ระบุ
 *    cld(url, {w:300,h:300,crop:'fill'})            → สร้าง transform ให้
 *    URL ที่ไม่ใช่ Cloudinary → คืนค่าเดิม ไม่แตะ
 * -------------------------------------------------------------------------*/
export function cld(url, transform) {
  if (!url || typeof url !== "string") return url || "";
  const m = url.match(/^(https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\/)(.*)$/);
  if (!m) return url;

  const [, prefix, rest] = m;
  // แยกส่วนที่เป็น transform เดิมออก (ถ้ามี) เพื่อ "แทนที่" ไม่ใช่ซ้อนกัน
  // transform ของ Cloudinary ไม่มี "." แต่ public id มี → ใช้แยกได้
  const parts = rest.split("/");
  const hasExistingTransform = parts.length > 1 && !parts[0].includes(".") && /[,]|_[a-z]/.test(parts[0]);
  const tail = hasExistingTransform ? parts.slice(1).join("/") : rest;

  let tx;
  if (typeof transform === "number") tx = `w_${transform},q_auto,f_auto`;
  else if (typeof transform === "string" && transform) tx = `q_auto,f_auto,${transform}`.replace("q_auto,f_auto,q_auto,f_auto", "q_auto,f_auto");
  else if (transform && typeof transform === "object") {
    const { w, h, crop = "fill" } = transform;
    tx = [w && `w_${w}`, h && `h_${h}`, (w || h) && `c_${crop}`, "q_auto", "f_auto"].filter(Boolean).join(",");
  } else tx = "q_auto,f_auto";

  return `${prefix}${tx}/${tail}`;
}

/** รูปสี่เหลี่ยมจัตุรัสสำหรับ thumbnail */
export const thumb = (url, size) => cld(url, { w: size, h: size, crop: "fill" });

/* ---------------------------------------------------------------------------
 * 3) sha256 — ตรงกับที่ admin สร้างตอนตั้งรหัสผ่าน: SHA-256(salt + password)
 * -------------------------------------------------------------------------*/
export async function sha256(str) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/* ---------------------------------------------------------------------------
 * 4) เวลา / ตัวเลข — รองรับ th/en
 *    tsDate รับได้ทั้ง Firestore Timestamp, Date, ISO string, epoch number
 * -------------------------------------------------------------------------*/
export function tsDate(ts) {
  if (ts == null) return null;
  if (typeof ts === "object" && typeof ts.toDate === "function") return ts.toDate();
  if (ts instanceof Date) return Number.isNaN(ts.getTime()) ? null : ts;
  if (typeof ts === "object" && typeof ts.seconds === "number") return new Date(ts.seconds * 1000);
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? null : d;
}

const locale = (lang) => (lang === "en" ? "en-GB" : "th-TH");

export const fmt = (d, lang) =>
  d ? d.toLocaleString(locale(lang), { day: "2-digit", month: "short", year: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";

export const fmtD = (d, lang) =>
  d ? d.toLocaleDateString(locale(lang), { day: "2-digit", month: "short", year: "2-digit" }) : "—";

export const fmtTime = (d, lang) =>
  d ? d.toLocaleTimeString(locale(lang), { hour: "2-digit", minute: "2-digit" }) : "—";

export const fmtStamp = (d, lang) =>
  d ? d.toLocaleString(locale(lang)) : "—";

/** จำนวนวันเต็มที่ผ่านมา (สำหรับ "เกินกำหนด X วัน") */
export const daysAgo = (d) => (d ? Math.floor((Date.now() - d.getTime()) / 86400000) : null);

/** ป้ายวัน ISO สำหรับชื่อไฟล์ export */
export const isoDay = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);

/* ---------------------------------------------------------------------------
 * 4b) กะการตรวจ — ทุกสถานีต้องตรวจ 2 ครั้ง/วัน: กะกลางวัน + กะกลางคืน
 *   กลางวัน = [RULES.shiftDayStart, RULES.shiftDayEnd)  กลางคืน = นอกนั้น
 *   กะกลางคืนหลังเที่ยงคืนนับเป็นของ "วันก่อนหน้า" (กะคืนวันที่ 1 = 19:00 วันที่ 1 – 07:00 วันที่ 2)
 * shiftOf(t)        → { shift:'day'|'night', date:'YYYY-MM-DD', key:'YYYY-MM-DD:day', start, end }
 * prevShift(s)      → กะก่อนหน้ากะ s
 * shiftKeyOf(insp)  → กะของผลตรวจ (ใช้ shiftKey ที่ผู้ตรวจเลือก ถ้าไม่มีคำนวณจากเวลาที่บันทึก)
 * stationShiftStatus(station, now)
 *   'done'    ตรวจแล้วในกะนี้
 *   'due'     ยังไม่ตรวจกะนี้ แต่กะก่อนตรวจแล้ว
 *   'overdue' พลาดกะก่อน (และยังไม่ตรวจกะนี้)
 *   'never'   ยังไม่เคยตรวจ
 * -------------------------------------------------------------------------*/
export function shiftOf(t = new Date()) {
  const d = new Date(t);
  const S = RULES.shiftDayStart, E = RULES.shiftDayEnd;
  const h = d.getHours() + d.getMinutes() / 60;
  const base = new Date(d); base.setHours(0, 0, 0, 0);
  let shift = "day";
  if (h < S || h >= E) { shift = "night"; if (h < S) base.setDate(base.getDate() - 1); }
  const start = new Date(base); start.setHours(shift === "day" ? S : E, 0, 0, 0);
  const end = new Date(start); end.setHours(end.getHours() + (shift === "day" ? E - S : 24 - (E - S)));
  const date = isoDay(base);
  return { shift, date, key: `${date}:${shift}`, start, end };
}
export const prevShift = (s) => shiftOf(new Date(s.start.getTime() - 1));
export function shiftKeyOf(insp) {
  if (insp && insp.shiftKey) return insp.shiftKey;
  const t = tsDate(insp?.createdAt) || tsDate(insp?.serverTimestamp) || (insp?.clientTime ? new Date(insp.clientTime) : null);
  return t ? shiftOf(t).key : null;
}
export function stationShiftStatus(st, now = new Date()) {
  const cur = shiftOf(now), prev = prevShift(cur);
  const last = tsDate(st?.lastInspectionAt);
  // กะของการตรวจครั้งล่าสุด: ใช้ที่ผู้ตรวจเลือก (lastShiftKey) ก่อน ไม่มีค่อยคำนวณจากเวลา
  const key = st?.lastShiftKey || (last ? shiftOf(last).key : null);
  if (!key) return "never";
  if (key === cur.key) return "done";
  if (key >= prev.key) return "due";      // key เรียงตามเวลาได้ ('YYYY-MM-DD:day' < 'YYYY-MM-DD:night')
  return "overdue";
}
/** สถานีนี้ต้องตรวจในกะ sh หรือไม่ — สถานีที่เพิ่มเข้าระบบหลังกะนั้นจบ ไม่นับว่าพลาด
 * (สถานีเก่าที่ไม่มี createdAt นับทุกกะ) */
export const stationExpectedIn = (st, sh) => { const c = tsDate(st?.createdAt); return !c || c < sh.end; };
export const SHIFT_LABEL = { day: ["Day shift", "กะกลางวัน"], night: ["Night shift", "กะกลางคืน"] };

/* ---------------------------------------------------------------------------
 * 5) haversine — ระยะทางจริงระหว่างพิกัดสองจุด หน่วยเป็นเมตร
 * -------------------------------------------------------------------------*/
export function haversine(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h)));
}

/* ---------------------------------------------------------------------------
 * 6) localStorage / sessionStorage แบบกันพัง
 *    (Safari โหมดส่วนตัว / iframe บางตัว โยน exception ตอนเรียก storage)
 * -------------------------------------------------------------------------*/
export const store = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  },
  del(key) { try { localStorage.removeItem(key); } catch { /* ignore */ } },
  getS(key, fallback = null) {
    try {
      const raw = sessionStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
  },
  setS(key, value) {
    try { sessionStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
  },
  delS(key) { try { sessionStorage.removeItem(key); } catch { /* ignore */ } },
};

/* ---------------------------------------------------------------------------
 * 7) session ของผู้ดูแล (dashboard / admin / report)
 *
 * ⚠️ ช่องโหว่ที่แก้: ของเดิม `sessionStorage.fhs_admin` ถูกเชื่อทันทีตอนบูต
 *    → ถ้า admin ลดสิทธิ์/ระงับบัญชีผู้ใช้คนนั้น ผู้ใช้ที่ยังเปิดแท็บค้างอยู่
 *      ยังเข้า Command Center ได้ต่อไปจนกว่าจะกดออกเอง
 *    ตัวนี้ตรวจกับ Firestore ซ้ำทุกครั้งที่บูต และล้าง session ถ้าไม่ผ่าน
 * -------------------------------------------------------------------------*/
export const ADMIN_ROLES = ["admin", "viewer"];

/** อ่าน session ที่เก็บไว้ (ยังไม่ตรวจสิทธิ์) */
export function readAdminSession() {
  const s = store.getS("fhs_admin");
  return s && s.id ? s : null;
}

export function writeAdminSession(admin) {
  store.setS("fhs_admin", { id: admin.id, name: admin.name || admin.id, role: admin.role });
}

export function clearAdminSession() {
  store.delS("fhs_admin");
}

/**
 * ตรวจ session กับ Firestore แล้วคืนค่า admin ที่ยังใช้ได้ (หรือ null)
 * @param {object} db          Firestore instance ของหน้านั้น
 * @param {(id:string)=>Promise<object|null>} fetchUser  ฟังก์ชันอ่าน users/{id}
 */
export async function verifyAdminSession(db, fetchUser) {
  const s = readAdminSession();
  if (!s) return null;

  const load = fetchUser || (async (id) => {
    const snap = await getDoc(doc(db, "users", id));
    return snap.exists() ? snap.data() : null;
  });

  try {
    const u = await load(s.id);
    if (u && ADMIN_ROLES.includes(u.role) && u.active !== false) {
      const admin = { id: s.id, name: u.name || s.id, role: u.role };
      writeAdminSession(admin);
      return admin;
    }
    clearAdminSession();          // บัญชีถูกระงับ/ลดสิทธิ์ → ตัดทันที
    return null;
  } catch {
    // ออฟไลน์/เน็ตล่ม: เชื่อ session เดิมชั่วคราว แต่ไม่ต่ออายุ
    return ADMIN_ROLES.includes(s.role) ? s : null;
  }
}

/* ---------------------------------------------------------------------------
 * 8) signIn — การล็อกอินของ "ทุกหน้า" (ผู้ตรวจ, Command Center, รายงาน, Admin)
 *
 * ตรวจครบในที่เดียว เพื่อไม่ให้หน้าไหนหลุด:
 *   • บัญชีถูกระงับ (active === false)            → เข้าไม่ได้
 *   • ล็อกชั่วคราว (lockedUntil ยังไม่หมดเวลา)     → เข้าไม่ได้
 *   • รหัสผ่าน SHA-256(salt + password) ผิด        → นับ failedAttempts
 *     ครบ RULES.maxLoginFails ครั้ง → ล็อก RULES.lockMinutes นาที
 *   • role ไม่อยู่ใน roles ที่หน้านั้นอนุญาต          → เข้าไม่ได้
 *     (ตรวจหลังรหัสผ่าน — คนที่ไม่รู้รหัสจะไม่รู้ว่าบัญชีมี role อะไร)
 * udb ต้องเป็น privateDb(app) — เอกสาร users มี passwordHash ห้าม cache ลงเครื่อง
 * TL(en, th): ตัวแปลข้อความของหน้านั้น (หน้าที่มีแต่ภาษาไทยส่ง (en, th) => th)
 * คืน { id, name, role, site } หรือโยน Error ที่มีข้อความพร้อมแสดง
 * -------------------------------------------------------------------------*/
export async function signIn(udb, id, pw, roles, TL = (en, th) => th) {
  const ref = doc(udb, "users", id);
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error(TL("Employee ID not found", "ไม่พบรหัสพนักงานนี้ในระบบ"));
  const u = snap.data();
  if (u.active === false) throw new Error(TL("This account is disabled", "บัญชีนี้ถูกระงับการใช้งาน"));

  const lockedUntil = tsDate(u.lockedUntil);
  if (lockedUntil && lockedUntil.getTime() > Date.now()) {
    const mins = Math.ceil((lockedUntil.getTime() - Date.now()) / 60000);
    throw new Error(TL(`Account temporarily locked — try again in ${mins} min`, `บัญชีถูกล็อกชั่วคราว ลองใหม่ใน ${mins} นาที`));
  }

  if ((await sha256((u.salt || "") + pw)) !== u.passwordHash) {
    const max = RULES.maxLoginFails, lockMin = RULES.lockMinutes;
    // นับใน transaction — กดพร้อมกันหลายเครื่อง/หลายแท็บก็นับครบ ไม่เขียนทับกัน
    let fails = 0, locked = false;
    try {
      await runTransaction(udb, async (tx) => {
        const cur = (await tx.get(ref)).data() || {};
        const lu = tsDate(cur.lockedUntil);
        if (lu && lu.getTime() > Date.now()) { locked = true; return; }   // ล็อกอยู่แล้ว — ไม่นับซ้ำ/ไม่ต่อเวลาล็อก
        fails = (cur.failedAttempts || 0) + 1;
        locked = fails >= max;
        tx.update(ref, locked
          ? { failedAttempts: 0, lockedUntil: Timestamp.fromMillis(Date.now() + lockMin * 60000) }
          : { failedAttempts: fails });
      });
    } catch {
      // นับไม่สำเร็จ = ไม่ยอมให้เดาต่อแบบไม่ถูกนับ (fail closed)
      throw new Error(TL("Could not record the failed attempt — check your connection and try again",
                         "บันทึกการกรอกรหัสผิดไม่สำเร็จ — ตรวจสอบสัญญาณแล้วลองใหม่"));
    }
    throw new Error(locked
      ? TL(`Too many wrong passwords — account locked for ${lockMin} min`, `รหัสผ่านผิดเกินกำหนด บัญชีถูกล็อก ${lockMin} นาที`)
      : TL(`Wrong password (${max - fails} attempts left)`, `รหัสผ่านไม่ถูกต้อง (เหลือ ${max - fails} ครั้ง)`));
  }

  const role = u.role || "inspector";
  if (!roles.includes(role)) throw new Error(TL("This account has no access to this page", "บัญชีนี้ไม่มีสิทธิ์เข้าหน้านี้"));
  if (u.failedAttempts || u.lockedUntil) await updateDoc(ref, { failedAttempts: 0, lockedUntil: null }).catch(() => {});
  return { id, name: u.name || id, role, site: u.site || "" };
}

/* ---------------------------------------------------------------------------
 * 9) toast — แจ้งเตือนลอย มุมล่าง พร้อม aria-live สำหรับ screen reader
 * -------------------------------------------------------------------------*/
let toastEl = null;
let toastTimer = null;
export function toast(msg, isError = false, ms = 4200) {
  if (!toastEl) {
    toastEl = document.createElement("div");
    toastEl.id = "fhsToast";
    toastEl.setAttribute("role", "status");
    toastEl.setAttribute("aria-live", "polite");
    toastEl.style.cssText =
      "position:fixed;left:50%;bottom:22px;transform:translateX(-50%);max-width:92vw;padding:11px 16px;" +
      "border-radius:11px;color:#fff;font-size:13px;font-weight:600;z-index:9999;box-shadow:0 8px 24px rgba(0,0,0,.25);" +
      "transition:opacity .3s,top .3s;text-align:center;pointer-events:none;opacity:0";
    document.body.appendChild(toastEl);
  }
  toastEl.style.background = isError ? "#E0383E" : "#142235";
  toastEl.textContent = msg;
  toastEl.style.opacity = "1";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.style.opacity = "0"; }, ms);
}

/* ---------------------------------------------------------------------------
 * 10) misc
 * -------------------------------------------------------------------------*/
export const $ = (id) => document.getElementById(id);

/* ---------------------------------------------------------------------------
 * 11) modal dialogs — เปิด/ปิดผ่านสองฟังก์ชันนี้เท่านั้น
 *   - เก็บ element ที่โฟกัสอยู่ก่อนเปิด แล้วคืนโฟกัสตอนปิด
 *   - กัก Tab ไว้ใน modal ที่อยู่บนสุด, Esc ปิด, คลิกฉากหลังปิด (ปิดได้ด้วย data-backdrop="off")
 *   - ปุ่มที่มี data-close ปิด modal ที่ครอบอยู่
 * modal = element ใดก็ได้ที่แสดงด้วย class "on" (เช่น .modal, #camModal)
 * -------------------------------------------------------------------------*/
const FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
/** ปุ่ม/ช่องที่โฟกัสได้และมองเห็นอยู่จริง (ข้ามตัวที่ display:none เช่นปุ่มไฟฉายบนเครื่องที่ไม่มีไฟ) */
const focusables = (m) => [...m.querySelectorAll(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
const modalStack = [];
const asEl = (x) => (typeof x === "string" ? document.getElementById(x) : x);

/** @param {string|Element} target  @param {{focus?:string, onClose?:()=>void}} [opts] */
export function openModal(target, opts = {}) {
  const m = asEl(target); if (!m) return;
  wireModals();
  if (!modalStack.some((x) => x.m === m)) modalStack.push({ m, back: document.activeElement, onClose: opts.onClose });
  m.classList.add("on");
  m.setAttribute("aria-hidden", "false");
  setTimeout(() => { const f = (opts.focus && m.querySelector(opts.focus)) || focusables(m)[0]; if (f) f.focus(); }, 30);
}

export function closeModal(target) {
  const m = asEl(target); if (!m) return;
  m.classList.remove("on");
  m.setAttribute("aria-hidden", "true");
  const i = modalStack.findIndex((x) => x.m === m);
  if (i < 0) return;
  const [{ back, onClose }] = modalStack.splice(i, 1);
  if (typeof onClose === "function") onClose();
  if (back && back.focus && document.contains(back)) back.focus();
}

let modalsWired = false;
function wireModals() {
  if (modalsWired) return; modalsWired = true;
  const top = () => modalStack[modalStack.length - 1];
  document.addEventListener("click", (e) => {
    const x = e.target.closest && e.target.closest("[data-close]");
    if (x) { const m = x.closest('.modal,[role="dialog"]'); if (m) closeModal(m); return; }
    const t = top();
    if (t && e.target === t.m && t.m.dataset.backdrop !== "off") closeModal(t.m);
  });
  document.addEventListener("keydown", (e) => {
    const t = top(); if (!t) return;
    if (e.key === "Escape") { e.preventDefault(); closeModal(t.m); return; }
    if (e.key !== "Tab") return;
    // วน Tab / Shift+Tab อยู่ภายใน modal
    const list = focusables(t.m); if (!list.length) { e.preventDefault(); return; }
    const first = list[0], last = list[list.length - 1], a = document.activeElement;
    if (e.shiftKey && (a === first || !t.m.contains(a))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (a === last || !t.m.contains(a))) { e.preventDefault(); first.focus(); }
  });
  document.addEventListener("focusin", (e) => {
    const t = top();
    if (t && !t.m.contains(e.target)) { const f = focusables(t.m)[0]; if (f) f.focus(); }
  });
}

/* ---------------------------------------------------------------------------
 * 12) back-office: session ถูกยกเลิกระหว่างเปิดหน้า → reload แล้วบอกเหตุผลที่หน้า login
 * -------------------------------------------------------------------------*/
const REVOKED_KEY = "fhs_revoked";
export function markRevoked() { try { sessionStorage.setItem(REVOKED_KEY, "1"); } catch (e) {} }
/** true ถ้ารอบก่อนถูกยกเลิก session (อ่านครั้งเดียวแล้วล้าง) */
export function takeRevoked() {
  try { const v = sessionStorage.getItem(REVOKED_KEY); sessionStorage.removeItem(REVOKED_KEY); return !!v; } catch (e) { return false; }
}

export function debounce(fn, ms = 300) {
  let t = null;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export const prefersReducedMotion = () =>
  !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

export const isOnline = () => navigator.onLine !== false;

/** ปี พ.ศ. สำหรับเอกสารไทย (2026 → 2569) */
export const thaiYear = (d = new Date()) => d.getFullYear() + 543;

/* ---------------------------------------------------------------------------
 * 12) Firestore + cache ในเครื่อง — เปิดหน้า/สลับเมนูแล้วเห็นข้อมูลทันที
 *
 * openDb(app): Firestore ที่เก็บ cache ลง IndexedDB และใช้ร่วมกันได้หลายแท็บ
 *   (แทน enableIndexedDbPersistence เดิมที่ล็อกได้แท็บเดียว — เปิดหน้าตรวจกับ
 *   Dashboard พร้อมกันจะชนกัน) ถ้าเครื่อง/เบราว์เซอร์ไม่รองรับ IndexedDB
 *   (บาง in-app browser, private mode) Firestore จะถอยไปใช้ cache ในหน่วยความจำเอง
 *   งานที่บันทึกตอนออฟไลน์ยังเข้าคิวและส่งเมื่อกลับมาออนไลน์เหมือนเดิม
 * -------------------------------------------------------------------------*/
export function openDb(app) {
  try {
    return initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
    });
  } catch (e) {
    console.warn("FHS: Firestore cache ในเครื่องใช้ไม่ได้ — ใช้แบบไม่ cache แทน", e);
    return getFirestore(app);
  }
}

/* privateDb(app): Firestore แยกอีกตัวที่ "ไม่" เก็บอะไรลงเครื่อง (cache ในหน่วยความจำเท่านั้น)
 * ใช้กับ collection `users` ทุกครั้ง — เอกสารผู้ใช้มี passwordHash + salt จึงห้ามไปค้างใน IndexedDB */
export function privateDb(app) {
  const name = "fhs-private";
  const a = getApps().find((x) => x.name === name) || initializeApp(app.options, name);
  return getFirestore(a);
}

/* wipeLocalData(db): ตอนออกจากระบบ ล้าง cache Firestore ในเครื่อง (เครื่องใช้ร่วมกัน)
 * ⚠️ ถ้ายังมีงานที่บันทึกตอนออฟไลน์แต่ยังส่งไม่ขึ้น จะ "ไม่ล้าง" — ไม่งั้นผลตรวจหาย
 * คืน true ถ้าล้างแล้ว */
export async function wipeLocalData(db, waitMs = 1500) {
  try {
    const synced = await Promise.race([
      waitForPendingWrites(db).then(() => true),
      new Promise((r) => setTimeout(() => r(false), waitMs)),
    ]);
    if (!synced) return false;
    await terminate(db);
    await clearIndexedDbPersistence(db);   // ล้มเหลวได้ถ้ายังเปิดแอปอีกแท็บอยู่ — ไม่เป็นไร
    return true;
  } catch (e) {
    console.warn("FHS: ล้าง cache ในเครื่องไม่สำเร็จ", e);
    return false;
  }
}

/* cacheFirst(queries, apply, gate, needed)
 *   1. เริ่มดึงจากเซิร์ฟเวอร์ทันที (ขนานกัน)
 *   2. ระหว่างรอ: อ่านชุดล่าสุดจาก cache ในเครื่อง → apply(snaps, true)
 *      เฉพาะเมื่อ query ที่ระบุใน needed (index) มีข้อมูลครบ — กันวาดหน้าจากข้อมูลครึ่ง ๆ กลาง ๆ
 *   3. เซิร์ฟเวอร์ตอบ + gate ผ่าน (เช่น ตรวจสิทธิ์ผู้ใช้เสร็จ) → apply(snaps, false)
 * gate: Promise<boolean> — ข้อมูลใหม่จากเซิร์ฟเวอร์จะแสดงหลังยืนยันสิทธิ์แล้วเท่านั้น
 *   (ข้อมูลจาก cache คือข้อมูลที่เครื่องนี้มีอยู่แล้ว จึงแสดงก่อนได้)
 * คืนค่า true ถ้าได้ข้อมูลจากเซิร์ฟเวอร์ / false ถ้า gate ไม่ผ่าน หรือเซิร์ฟเวอร์ล้มเหลวแต่แสดงจาก cache แล้ว
 * โยน error เมื่อเซิร์ฟเวอร์ล้มเหลวและยังไม่มีอะไรแสดง */
export async function cacheFirst(queries, apply, gate = Promise.resolve(true), needed = [0]) {
  const fresh = Promise.all(queries.map((q) => getDocs(q)));
  fresh.catch(() => {});                       // กัน unhandled rejection ระหว่างแสดง cache
  let cached = null;
  try {
    cached = await Promise.all(queries.map((q) => getDocsFromCache(q)));
  } catch { /* ไม่มี cache ในเครื่อง — รอเซิร์ฟเวอร์อย่างเดียว */ }
  const shown = !!cached && needed.every((i) => cached[i] && !cached[i].empty);
  if (shown) apply(cached, true);
  if (!(await gate)) return false;
  let snaps;
  try {
    snaps = await fresh;
  } catch (e) {
    if (!shown) throw e;
    console.warn("FHS: โหลดข้อมูลล่าสุดไม่สำเร็จ — แสดงชุดที่มีในเครื่อง", e);
    return false;
  }
  apply(snaps, false);
  return true;
}

/* registerServiceWorker(): ทุกหน้าต้องลงทะเบียน SW เอง — เดิมมีแค่หน้าตรวจ (index.html)
 * คนที่ใช้แต่ Dashboard/รายงาน/Admin จึงไม่เคยได้ cache เลย ทุกครั้งที่เปิดหน้าต้องโหลดใหม่หมด */
export function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  const go = () => navigator.serviceWorker.register("sw.js").catch(() => {});
  if (document.readyState === "complete") go();
  else window.addEventListener("load", go, { once: true });
}
