/* ============================================================================
 * FHS Inspection — Service Worker (PWA / offline / fast page switches)
 * ----------------------------------------------------------------------------
 * กลยุทธ์ (Dec 2026, v2.2): "app shell" แบบ cache-first
 *   • หน้า .html และไฟล์ของเราเอง (src/*, รูป, manifest) เสิร์ฟจาก cache ทันที
 *     → สลับหน้า/เปิดเมนูไม่ต้องรอเน็ต แล้วค่อยเช็กของใหม่เบื้องหลัง
 *   • ไฟล์ CDN (เวอร์ชันตายตัว) อยู่ใน CDN_CACHE แยก ไม่ถูกล้างตอนอัปเดตแอป
 *     (เดิมทุกครั้งที่ bump เวอร์ชัน ฟอนต์ไทย/Leaflet/QR ต้องโหลดใหม่หมด)
 *   • Firestore / Cloudinary ต่อเน็ตตรงเสมอ (ข้อมูลจริงไม่ผ่าน SW)
 *
 * อัปเดตแอป: แก้ไฟล์ใน CORE → รัน `npm run bump-sw` (เพิ่มเลข CACHE + core-hash)
 *   scripts/check.mjs จะ fail ถ้าไฟล์ใน CORE เปลี่ยนแต่ core-hash ไม่ตรง
 *   เครื่องผู้ใช้จะติดตั้ง SW ใหม่เบื้องหลัง แล้วได้เวอร์ชันใหม่ตั้งแต่การเปิดหน้าครั้งถัดไป
 *   (HTML กับ src มาจาก cache ชุดเดียวกันเสมอ → ไม่มีหน้าใหม่ที่ไป import ไฟล์เก่า)
 * ตาข่ายกันลืม bump: ทุกครั้งที่เปิดหน้า SW จะโหลด HTML จากเน็ตเบื้องหลังมาเทียบ
 *   ถ้าต่างจากที่ cache ไว้ จะดาวน์โหลดไฟล์ของเราใน CORE ใหม่ทั้งชุดก่อน แล้วค่อยเขียนลง cache
 *   (ดาวน์โหลดไม่ครบ = ไม่เขียนเลย; Cache API ไม่มี transaction จึงไม่การันตีระดับการเขียน)
 * ==========================================================================*/

const CACHE = "fhs-v21";
const CDN_CACHE = "fhs-cdn-v1";       // URL ของ CDN มีเลขเวอร์ชันในตัว → เก็บข้ามการอัปเดตได้
// core-hash: 67f6b51d8476 (scripts/check.mjs ตรวจว่าตรงกับไฟล์ใน CORE; แก้ด้วย `npm run bump-sw`)

const CORE = [
  // หน้าเว็บทั้งหมด
  "index.html",
  "dashboard.html",
  "admin.html",
  "report.html",
  "manual-inspector.html",
  "404.html",
  // โมดูลที่ใช้ร่วมกัน (ต้องมี ไม่งั้นหน้าจะพังตอนออฟไลน์)
  "src/config.js",
  "src/shared.js",
  "src/i18n.js",
  "src/liquid-nav.css",
  "src/liquid-nav.js",
  // PWA / ไอคอน
  "manifest.json",
  "favicon.svg",
  "icon-192.png",
  "icon-512.png",
  "icon-maskable-512.png",
  "favicon-32.png",
  "apple-touch-icon.png",
  "bevchain-logo.png",
  // ไลบรารีภายนอก (เวอร์ชันตายตัว → cache ได้ปลอดภัย)
  "https://fonts.googleapis.com/css2?family=Bai+Jamjuree:wght@500;600;700&family=IBM+Plex+Mono:wght@500;600&family=IBM+Plex+Sans+Thai:wght@400;500;600;700&display=swap",
  "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Thai:wght@400;500;600;700&display=swap",
  "https://unpkg.com/html5-qrcode@2.3.8/html5-qrcode.min.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js",
  "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js",
];

const isRemote = (u) => /^https?:/.test(u);
const SHELL = CORE.filter((u) => !isRemote(u));   // ไฟล์ของเราเอง
const CDN_CORE = CORE.filter(isRemote);
const SHELL_URLS = new Set(SHELL.map((u) => new URL(u, self.registration.scope).href));

/* host ที่ต้องต่อเน็ตเสมอ ห้าม cache
 * จับจาก "hostname" เท่านั้น — ถ้าใช้ substring จะไปโดนไฟล์
 * firebase-firestore.js บน gstatic ด้วย แล้วโหลดออฟไลน์พัง (บั๊กที่เคยเจอ) */
const API_HOSTS = /(^|\.)((firestore|identitytoolkit)\.googleapis\.com|firebaseio\.com|cloudinary\.com)$/;

/* host ที่ cache-first ได้ (ไฟล์เวอร์ชันตายตัว) */
const CDN_HOSTS = /(^|\.)(fonts\.googleapis\.com|fonts\.gstatic\.com|unpkg\.com|cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|www\.gstatic\.com)$/;

const isSameOrigin = (url) => url.origin === self.location.origin;

/* ------------------------------------------------------------------ install */
self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    (async () => {
      const shell = await caches.open(CACHE);
      const cdn = await caches.open(CDN_CACHE);
      await Promise.all([
        ...SHELL.map((u) => shell.add(new Request(u, { cache: "reload" })).catch(() => {})),
        // CDN: โหลดเฉพาะที่ยังไม่มี (มีแล้วไม่ต้องโหลดซ้ำทุกเวอร์ชัน)
        ...CDN_CORE.map(async (u) => { if (!(await cdn.match(u))) await cdn.add(u).catch(() => {}); }),
      ]);
    })()
  );
});

/* ----------------------------------------------------------------- activate */
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = [CACHE, CDN_CACHE];
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !keep.includes(k)).map((k) => caches.delete(k)));
      if (self.registration.navigationPreload) {
        await self.registration.navigationPreload.enable().catch(() => {});
      }
      await self.clients.claim();
    })()
  );
});

/* ------------------------------------------------------------------ message */
self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
  if (event.data === "VERSION") event.source?.postMessage({ type: "VERSION", cache: CACHE });
});

/** key ของหน้าใน cache: ตัด ?query ออก และ "/" → index.html */
function pageKey(url) {
  const u = new URL(url);
  const p = u.pathname.endsWith("/") ? u.pathname + "index.html" : u.pathname;
  return u.origin + p;
}

/** โหลด HTML จากเน็ตเบื้องหลัง ถ้าต่างจากที่ cache ไว้ → refresh ไฟล์ของเราทั้งชุดพร้อมกัน */
async function revalidateShell(key, cached, netP) {
  try {
    const fresh = await netP;
    if (!fresh || !fresh.ok || fresh.type !== "basic") return;
    const [a, b] = await Promise.all([cached.text(), fresh.clone().text()]);
    if (a === b) return;
    const got = await Promise.all(
      SHELL.map((u) => fetch(new Request(u, { cache: "reload" })).then((r) => (r.ok ? [u, r] : null)).catch(() => null))
    );
    if (got.some((x) => !x)) return;                    // ได้ไม่ครบ → ไม่แตะ cache (กัน HTML ใหม่คู่กับ src เก่า)
    const cache = await caches.open(CACHE);
    await Promise.all(got.map(([u, r]) => cache.put(u, r)));
    await cache.put(key, fresh);
  } catch { /* เน็ตไม่มี/ช้า — ใช้ของเดิมต่อ */ }
}

/* -------------------------------------------------------------------- fetch */
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;                      // mutation ผ่านเลย

  const url = new URL(req.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") return;
  if (API_HOSTS.test(url.hostname)) return;               // Firestore/Cloudinary ต่อตรงเสมอ

  /* ---- 1. การเปิดหน้าเว็บ (navigation) → cache-first + เช็กของใหม่เบื้องหลัง ----
   * ยังไม่เคยมีใน cache: ใช้เน็ต; ออฟไลน์และไม่มี cache: index.html หรือ 404.html */
  if (req.mode === "navigate" && isSameOrigin(url)) {
    const key = pageKey(req.url);
    const netP = (async () => (await event.preloadResponse) || fetch(req))();
    netP.catch(() => {});                                 // กัน unhandled rejection ตอนออฟไลน์
    event.respondWith(
      (async () => {
        const cached = await caches.match(key, { cacheName: CACHE });
        if (cached) {
          event.waitUntil(revalidateShell(key, cached.clone(), netP));   // clone ก่อน — ตัวจริงถูกส่งให้หน้าเว็บอ่าน
          return cached;
        }
        try {
          const fresh = await netP;
          if (fresh && fresh.ok && fresh.type === "basic") {
            const copy = fresh.clone();
            event.waitUntil(caches.open(CACHE).then((c) => c.put(key, copy)).catch(() => {}));
          }
          return fresh;
        } catch {
          const idx = await caches.match(pageKey(new URL("index.html", self.registration.scope)));
          const notFound = await caches.match(pageKey(new URL("404.html", self.registration.scope)));
          if (idx && /(^|\/)(index\.html)?$/.test(url.pathname)) return idx;
          return notFound || idx || Response.error();
        }
      })()
    );
    return;
  }

  /* ---- 2. ไฟล์จาก CDN (เวอร์ชันตายตัว) → cache-first, เก็บใน CDN_CACHE ---- */
  if (!isSameOrigin(url) && CDN_HOSTS.test(url.hostname)) {
    event.respondWith(
      (async () => {
        const hit = await caches.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res && (res.status === 200 || res.type === "opaque")) {
          const copy = res.clone();
          event.waitUntil(caches.open(CDN_CACHE).then((c) => c.put(req, copy)).catch(() => {}));
        }
        return res;
      })()
    );
    return;
  }

  /* ---- 3. ไฟล์ของเราเองที่อยู่ใน CORE → cache-first จากชุดเดียวกับ HTML ---- */
  if (isSameOrigin(url) && SHELL_URLS.has(url.origin + url.pathname)) {
    event.respondWith(
      (async () => {
        const hit = await caches.match(url.origin + url.pathname, { cacheName: CACHE });
        if (hit) return hit;
        try {
          const res = await fetch(req);
          if (res && res.status === 200 && res.type === "basic") {
            const copy = res.clone();
            event.waitUntil(caches.open(CACHE).then((c) => c.put(url.origin + url.pathname, copy)).catch(() => {}));
          }
          return res;
        } catch {
          return Response.error();
        }
      })()
    );
    return;
  }

  /* ---- 4. ไฟล์ของเราเองอื่น ๆ (นอก CORE) → network-first, cache สำรองตอนออฟไลน์ ---- */
  if (isSameOrigin(url)) {
    event.respondWith(
      (async () => {
        try {
          const res = await fetch(req);
          if (res && res.status === 200 && res.type === "basic") {
            const copy = res.clone();
            event.waitUntil(caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {}));
          }
          return res;
        } catch {
          const any = await caches.match(req, { ignoreSearch: true });
          return any || Response.error();
        }
      })()
    );
  }
});
