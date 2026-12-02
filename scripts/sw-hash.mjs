/* core-hash ของ service worker: sha256 (12 ตัวแรก) ของไฟล์ของเราเองทุกไฟล์ใน CORE ของ sw.js
 * ใช้ร่วมกันโดย scripts/check.mjs (ตรวจ) และ scripts/bump-sw.mjs (อัปเดต) */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export function coreFiles(swSource) {
  const block = swSource.match(/const CORE\s*=\s*\[([\s\S]*?)\]/);
  if (!block) return [];
  return [...block[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]).filter((u) => !/^https?:/.test(u));
}

export function coreHash(root, swSource) {
  const h = crypto.createHash("sha256");
  for (const f of coreFiles(swSource)) {
    h.update(f + "\0");
    const p = path.join(root, f);
    h.update(fs.existsSync(p) ? fs.readFileSync(p) : Buffer.from("(missing)"));
    h.update("\0");
  }
  return h.digest("hex").slice(0, 12);
}

export const HASH_RE = /\/\/ core-hash: (\S+)/;
