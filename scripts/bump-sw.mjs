#!/usr/bin/env node
/* npm run bump-sw — หลังแก้ไฟล์ใดก็ตามใน CORE ของ sw.js
 * เพิ่มเลข CACHE (fhs-vN → fhs-vN+1) และเขียน core-hash ใหม่ เพื่อให้เครื่องผู้ใช้ได้ไฟล์ใหม่ */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { coreHash, HASH_RE } from "./sw-hash.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = path.join(ROOT, "sw.js");
let sw = fs.readFileSync(file, "utf8");
const hash = coreHash(ROOT, sw);
const old = sw.match(HASH_RE)?.[1];
if (old === hash) { console.log(`sw.js: core-hash ${hash} ตรงอยู่แล้ว — ไม่ต้อง bump`); process.exit(0); }
let next = "";
sw = sw.replace(/const CACHE\s*=\s*(["'])fhs-v(\d+)\1/, (_, q, n) => { next = `fhs-v${+n + 1}`; return `const CACHE = ${q}${next}${q}`; });
if (!next) { console.error('sw.js: ไม่พบ const CACHE = "fhs-vN" — bump ไม่ได้'); process.exit(1); }
if (!HASH_RE.test(sw)) { console.error("sw.js: ไม่พบบรรทัด // core-hash: — bump ไม่ได้"); process.exit(1); }
sw = sw.replace(HASH_RE, `// core-hash: ${hash}`);
fs.writeFileSync(file, sw);
console.log(`sw.js: CACHE → ${next}, core-hash → ${hash}`);
