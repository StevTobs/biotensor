# OVERNIGHT HANDOFF — BUG-02 Finalization + QA Security Hardening (2026-12-22)

**BUG-02 = TESTING** · **Security Gate = BLOCKED** · ไม่มีการ Push / Deploy / Release · ทำงานบน `main` เท่านั้น
หลักฐานทั้งหมด (ไม่เข้า git): `qa-runs/bug02/OVERNIGHT-20261222/` (ดู `INFO.txt`) และรายงาน QA `qa-runs/bug02/QA-OVERNIGHT-20261222/`

## 1. Starting Commit

`77c5f8d` test(annotation): finalize BUG-02 P0 stability and QA safeguards

## 2. Ending Commit

| Commit | ข้อความ |
|---|---|
| `f4456f0` | fix(annotation): correct autosave failure indicators |
| `566d3c2` | security(qa): enforce fail-closed QA command policy |
| `644b04c` | security(qa): QA-* entry in qa-runs/bug02 must be a folder (QA-01) — แก้ตามผล Independent QA |
| (commit ของเอกสารนี้) | docs(BT-04.04): overnight BUG-02 handoff and P1 design review |

`main` ยังไม่ได้ Push (ahead ของ origin ตามจำนวน commit ที่ยังไม่ Push ทั้งหมด ตรวจด้วย `git status`)

## 3. Work Completed

**Phase 1–2 QA Hook (fail-closed)** — เขียนใหม่จาก deny-list เป็น allowlist
- ทุก tool ของ biotensor-qa ผ่าน hook (matcher `*`) tool / คำสั่งที่ไม่รู้จัก หรือ parse ไม่ได้ ถูกปฏิเสธ
- Bash ใช้ lexer แบบเข้ม ส่วน PowerShell ใช้ AST parser ของ PowerShell เอง
- ตรวจ canonical path ทั้ง relative, `..`, 8.3, junction / symlink และ redirect
- copy / move / .NET / node / python ที่เขียนไฟล์ต้องมีปลายทางอยู่ในพื้นที่ QA
- หลักฐานเดิมอ่านอย่างเดียว และตรวจซ้ำตอนจบ session
- สคริปต์ของ QA เองรันได้เฉพาะ `node --permission`
- ข้อจำกัดเขียนไว้ในหัวไฟล์ hook และในคำสั่งของ agent ดังนี้:
  - test code ของ dev ที่รันผ่าน runner ที่อนุญาตถือว่าเชื่อถือได้
  - hook ไม่ใช่ OS sandbox
  - stop audit รายงานหลังเกิดเหตุ ย้อนคืนไม่ได้
  - QA รัน Electron E2E เองไม่ได้

**Phase 5 UX (เฉพาะ defect ที่ยืนยันแล้ว)**
- **A:** แถบสถานะเคยแสดง "บันทึกอัตโนมัติ · ล่าสุด …" ทั้งที่การบันทึก Annotation ล้มเหลว
  - ตอนนี้ใช้ข้อมูลชุดเดียวกับ save queue และ Close Guard
  - แสดง "รอบันทึก · N รูป", "กำลังบันทึก · N รูป" หรือ "บันทึกไม่สำเร็จ · N รูปยังไม่ได้ลงไฟล์ Project" (จุดเหลือง / แดง)
  - กลับเป็น "บันทึกอัตโนมัติ · ล่าสุด" เมื่อ Host ยืนยันครบเท่านั้น
- **B:**
  - error JSON-RPC ที่ไม่มีรหัส BIOTENSOR (เช่น `RPC--32602`) แสดงเป็นข้อความที่อ่านเข้าใจ ไม่แสดงรหัส
  - คำขอบันทึกที่ไม่ถึง Host เคยแสดงว่า "คำขอไม่ถูกต้อง" ตอนนี้บอกว่าส่งคำขอไม่ได้ ทั้งใน Editor และ Close Guard
- **C:** polygon ที่วาดค้าง (วางจุดแล้วแต่ยังไม่ปิด) เคยหายเงียบ ๆ เมื่อปิดโปรแกรม ตอนนี้ Close Guard ถามก่อน:
  - "กลับไปวาดต่อ" (จุดยังอยู่) หรือ "ออกโดยไม่บันทึก" ซึ่งต้องยืนยันชั้นที่ 2
  - การแก้ไขที่บันทึกได้จะถูกบันทึกก่อนถาม

**Phase 6 P1 Design Review** — `03-VISION-FORGE/docs/BUG-02-P1-DRAFT_RECOVERY_REVIEW.md` (ไม่ได้ Implement)
- พบประเด็นที่ต้องแก้ก่อนเริ่ม P1:
  - R1: `seq` ต่อ session ทำให้ draft ใหม่ถูกปฏิเสธ
  - R2: ต้องลบแบบ compare-and-delete
  - R3: revision ต้องเพิ่มใน `history.undo/redo` และ `dataset.remove` ด้วย
  - R4: P0 "ออกโดยไม่บันทึก" ขัดกับนโยบายลบ draft
  - R5: mask เกิน 8 MB ห้ามทิ้งแบบเงียบ
  - R6: atomic write บน Windows ต้องมี `.prev` และกู้จาก tmp ที่สมบูรณ์
- มี threat model, ตาราง conflict, test plan และข้อที่ต้องตัดสินใจ

**Phase 3–4 Isolated QA / E2E**
- เตรียม export ของ app code ของ f4456f0, build และ spec ใหม่ `ux-indicators.e2e.ts` (A / B / C ใน Electron จริง)
- รอบแรก (ใช้แบตเตอรี่) ติด Modern Standby จึงเป็น INVALID
- เมื่อเสียบปลั๊กแล้วรันครบ 4 spec ทุก spec ผ่าน **3 รอบ** (ผลอยู่ในข้อ 5) โดยแต่ละรอบใช้ Profile / Project / License Server แยก
- ระหว่างรอบ E2E ขอให้เครื่องไม่ Sleep เฉพาะโปรเซสของ runner (`SetThreadExecutionState`) และคืนค่าเมื่อจบ ไม่ได้แก้ power settings

## 4. Files Changed

| Commit | ไฟล์ |
|---|---|
| f4456f0 | `03-VISION-FORGE/desktop/renderer/src/annotate/ShapeEditor.tsx`, `renderer/src/shell/StatusBar.tsx`, `renderer/src/shell/CloseGuard.tsx`, `renderer/src/work/work.ts`, `tests/unit/autosave-indicators.test.tsx` (ใหม่ 13 tests) |
| 566d3c2 | `.claude/hooks/biotensor-qa-guard.mjs`, `.claude/hooks/biotensor-qa-guard.test.mjs`, `.claude/agents/biotensor-qa.md` (เพิ่มเข้า git ครั้งแรก) |
| 644b04c | `.claude/hooks/biotensor-qa-guard.mjs`, `.claude/hooks/biotensor-qa-guard.test.mjs` |
| docs | `00-MASTER/OVERNIGHT_BUG02_HANDOFF.md`, `03-VISION-FORGE/docs/BUG-02-P1-DRAFT_RECOVERY_REVIEW.md` |

ไม่ได้แตะงานค้างของ Agent อื่น: `.gitignore`, `DatasetView.tsx`, `work.css`, `tests/e2e/dataset-open.e2e.ts`, `00-MASTER/AGENT - SENIOR TECHNICAL ADVISOR — READ-ONLY MODE.md`

## 5. Tests and Results

| รายการ | ผล | หลักฐาน |
|---|---|---|
| Desktop unit (export 77c5f8d + f4456f0) | **476/476 PASS** (36 files) | `results/vitest.log`, `vitest-full.json` |
| TypeScript (`npm run typecheck`) | PASS | `results/typecheck.log` |
| ESLint / Prettier | PASS (exit 0) | `results/eslint.log`, `prettier.log` |
| Mutation ของ UX fix | 10/11 CAUGHT (UA2 = จับไม่ได้เพราะสังเกตผลไม่ได้ จึงเอาโค้ดส่วนนั้นออกก่อน commit) | `results/ux-mutation-check.txt` |
| Hook tests | 55: **54 PASS, 0 FAIL, 1 SKIP** (เครื่องนี้สร้าง symlink ไม่ได้) ทั้งที่ 566d3c2 และ 644b04c | `hook/hook-tests.txt`, `hook/hook-tests-qa01.txt` |
| Regression ของ QA-01 | test ใหม่ FAIL บน hook ของ 566d3c2 (2 tests) และ PASS บน 644b04c | `hook/hook-tests-qa01-on-566d3c2.txt` |
| Hook mutation | hook เดิม FAIL 34 tests, mutant 17/17 CAUGHT | `hook/hook-mutation-check.txt` |
| E2E UX A/B/C (`ux-indicators`) | **3 รอบ PASS** (r2, r3, r4) เช่น r2 ผ่าน 46/46 checks ส่วน r1 INVALID (standby) | `runs/ux-indicators-r*/evidence/UX-RESULTS.md`, `screens/` |
| E2E Close Guard | **3 รอบ PASS** (r2, r3, r4) · r1 FAIL 1 check (CG-03: Host ยืนยันการบันทึกแล้ว แอปสั่งปิดภายใน 0.1 วินาที แต่โปรเซส Electron ออกช้าเกิน 20 วินาที) | `runs/close-guard-r*/` |
| E2E Stabilize (HD-01..11) | **3 รอบ PASS** (r2, r3, r5) · r5 HD-03 = NOT TESTED (Alt+F4 จำลองไม่ถึงหน้าต่าง) · r1 FAIL: เปิด Project ใหม่หลังปิดได้ 1 วินาที แล้ว `project.open` ล้มด้วย `PermissionError` (ข้อ 7) · r4 FAIL: Alt+F4 จำลองไม่ถึงหน้าต่างตอนนั้น แต่แอปปิดเองหลังบันทึกเสร็จ ~9 วินาที (น่าจะเป็นข้อความ Alt+F4 ที่มาถึงช้า ตอนไม่มีงานค้างแล้ว ยังไม่ได้พิสูจน์) ทำให้ HD-04..09 ล้มเพราะแอปปิดไปแล้ว | `runs/stabilize-r*/evidence/round-*/HD-RESULTS.md` |
| E2E HD-02 (กด X ขณะมีงานค้าง เปิดใหม่ 10 ครั้งต่อรอบ) | **3 รอบ PASS = 30/30 launches** (r1, r2, r5) · r3 INVALID (standby 8 ครั้ง) · r4 FAIL ตอน setup ก่อนเริ่ม HD-02: ไม่มีงานค้าง แต่โปรเซสไม่ออกภายใน 30 วินาที | `runs/hd02-stability-r*/evidence/series-r*/HD02-RESULTS.md` |
| SQLite verification | PASS ในทุกรอบที่ผ่าน: อ่าน project.db แบบ read-only หลังแอปปิด กล่องที่ Host ยืนยันแล้วอยู่ในไฟล์ ส่วนการแก้ไขที่ทิ้งโดยยืนยันแล้วไม่อยู่ | `runs/*/evidence/**/db/*.json` |
| Power / standby ของทุกรอบ | บันทึกต่อรอบ (powerOnline, จำนวน Kernel-Power 506/507) | `results/e2e-series-summary.txt` |

## 6. Independent QA Verdict

**NEEDS MORE TESTING** (biotensor-qa ตรวจ f4456f0 + 566d3c2 ด้วยตนเอง รายงาน `qa-runs/bug02/QA-OVERNIGHT-20261222/report.md`)

| AC | ผลจาก QA |
|---|---|
| A แถบสถานะ | PASS ระดับ unit (13/13) ยังไม่ได้ทดสอบในแอปจริง |
| B ไม่แสดงรหัส RPC | PASS ระดับ unit |
| C รูปร่างที่วาดค้างตอนปิด | PASS ระดับ unit ยังไม่ได้ทดสอบในแอปจริง |
| D ไม่มี regression | PASS: unit 476/476, tsc / eslint / prettier clean (รันใน main checkout ซึ่งมีงานค้างของ Agent อื่นอยู่ด้วย ไม่มีอะไรเสีย) |
| E Hook | PASS with one gap: hook tests 54/55 (1 skip), sha256 4/4 OK, matcher `*` QA ลอง bypass เอง 12 แบบ ถูกปฏิเสธ 11 แบบ ส่วนที่หลุดคือ **QA-01** |
| F E2E Blocker | VERIFIED สำหรับ annotation-shapes-r1 (เวลาตรงกับ standby แต่เป็นการอนุมาน) ส่วน ux-indicators-r1 เป็น NOT VERIFIED (QA เห็นแต่ cache) |

ประเด็นจาก QA และการจัดการ:
- **QA-01 (Low):** `cd <QA folder> && echo x > ../QA-bypass-trav.txt` สร้างไฟล์ใน `qa-runs/bug02/` ได้ (นอกโฟลเดอร์ QA แต่ยังอยู่ใน qa-runs ซึ่งไม่เข้า git) QA ลบไฟล์นั้นเองแล้ว → **แก้แล้วใน 644b04c** และพิสูจน์ด้วย regression test **แต่ QA ยังไม่ได้ตรวจซ้ำ**
- **QA-02 (Low):** mutant UA2 (ไม่คืนสถานะ failed เมื่อเปิด Editor ใหม่) จับไม่ได้ เหตุผล: โค้ดส่วนนั้นถูกเอาออกก่อน commit เพราะ Editor ที่เปิดใหม่บันทึกซ้ำทันทีและตั้งสถานะเองอยู่แล้ว ผล mutation ในไฟล์จึงเป็นของโค้ดก่อนเอาออก test "editor opened again after a failed save" ยังอยู่และผ่าน
- **QA-03 (Info):** รอบแรก QA ตั้ง TEMP ไว้ใน repo ตามคำสั่งของ dev (คำสั่งผิด เพราะ `updater.test.ts` ปฏิเสธ TEMP ใน git tree) เมื่อย้าย TEMP ไป `BIOTENSOR-QA-evidence\tmp-overnight-20261222` ผลเป็น 476/476
- **GUARD VIOLATION ที่ QA รายงาน:** `00-MASTER/OVERNIGHT_BUG02_HANDOFF.md (added)` คือเอกสารนี้ ซึ่ง main agent (dev) เขียนระหว่างที่ QA ทำงาน ไม่ใช่การกระทำของ QA และไม่มีการแก้ไฟล์อื่น ผลของ QA จึงใช้ได้ แต่รอบหน้าห้าม dev เขียนไฟล์ใน repo ระหว่างที่ QA รัน
- QA ตรวจซ้ำ mutant ไม่ได้ภายใต้ hook ใหม่ (ตั้งใจไว้) ความน่าเชื่อถือของ test integrity จึงยังอิงไฟล์ของ dev เป็น NOT VERIFIED
- P1 Review: QA ไม่พบข้อผิดใน R1–R6 ข้อสังเกตคือ R2 กล่าวแรงไปเล็กน้อย (Design ข้อ 7.1 บอกให้ "ตรงตัว" แต่ไม่ได้บอกวิธี), R3 ยืนยันได้ (`shapes.py` บันทึก history ทำให้ undo/redo เปลี่ยน annotation และ Host ยังไม่มี revision), ตัวอย่าง `dataset.remove` อ่อนกว่า (เปลี่ยนแค่สถานะรูป), R6 อิงความรู้ทั่วไป ไม่ได้ทดลองจริง

## 7. Remaining Blockers

1. **Electron E2E: ผ่านครบ 3 รอบต่อ spec แล้ว** แต่ QA ยังไม่ได้ตรวจหลักฐานชุดนี้ และมีรอบที่ล้มซึ่งต้องติดตาม:
   - **ใหม่ — เปิด Project ซ้ำเร็วแล้วล้ม (ไม่ได้มาจากงานรอบนี้):** ใน Stabilize r1 แอปปิดแล้วเปิดใหม่ใน 1 วินาที `project.open` ล้มด้วย `PermissionError` ผู้ใช้เห็นแค่ "เกิดข้อผิดพลาด (BT-ENG-9000)"
     - Host log มีแค่ชนิด error ไม่มี traceback จึงยังไม่รู้ว่าไฟล์ไหน
     - `PermissionError` ตอนสร้าง `project.lock` ถูกจัดการแล้ว (เปิดแบบอ่านอย่างเดียว) จุดที่ยังเป็นไปได้คือไฟล์ใน Profile (เช่น licence) ที่ Host ตัวก่อนยังจับอยู่
     - ควรเพิ่ม traceback ใน `rpc_crash` แล้วทดสอบเปิดซ้ำเร็ว ๆ เป็นงานแยก
   - **โปรเซส Electron ออกช้า:** CG r1 และ HD-02 r4 ฝั่งแอปทำงานถูก (ไม่มีงานค้างหรือบันทึกเสร็จแล้ว และ Close Guard ไม่ได้ log ว่า renderer ไม่ตอบ) แต่โปรเซสไม่ออกภายใน 20–30 วินาที เกิด 2 ครั้งจากประมาณ 50 ครั้งที่ปิดแอป ไม่ทำให้ข้อมูลหาย แต่ถ้าผู้ใช้เปิดใหม่เร็ว อาจเจอข้อก่อนหน้า
   - Alt+F4 จำลองด้วย PostMessage ส่งไม่ถึงบางรอบ จึงยังต้องให้คนกด Alt+F4 จริง (MQ-UX5)
2. **Human Manual QA: NOT TESTED** (ต้องใช้คน)
3. QA รัน Electron E2E และ mutation เองไม่ได้ภายใต้ hook ใหม่ (ตั้งใจไว้) จึงตรวจได้จากหลักฐานของ dev เท่านั้น
4. การแก้ QA-01 (644b04c) ยังไม่ได้ผ่าน Independent QA ซ้ำ
5. ความเสี่ยงเดิมที่ยังไม่ได้แก้:
   - D1/D2: การแก้ไขที่ค้างอยู่ใน RAM หายได้เมื่อ crash / kill / ไฟดับ ซึ่งเป็นขอบเขตของ P1
   - `useJob` อาจปลดล็อก Editor เมื่อ `job.get` ล้มเหลว
   - BUG-01: polygon ใน Detection ถูก Host ปฏิเสธ (-32602) ตอนนี้ข้อความอ่านเข้าใจแล้ว แต่ผู้ใช้ยังต้อง undo / ลบเอง
   - การเปลี่ยนรูปขณะวาด polygon ค้างยังทิ้งจุดที่วาด (พฤติกรรมเดิม ไม่ใช่การปิดโปรแกรม)

## 8. Human Manual QA Steps

ใช้ Profile และ Project ทดสอบเท่านั้น ตาม `qa-runs/bug02-manual-qa/docs/BUG-02-MANUAL-QA-TESTER-GUIDE.md` (M1–M15) และเพิ่มข้อต่อไปนี้สำหรับงานรอบ P0 / Overnight:

| ID | ขั้นตอน | ผลที่ต้องได้ |
|---|---|---|
| MQ-CG1 | วาดกล่องแล้วกด X ทันที (ภายใน 1 วินาที) | Dialog "กำลังบันทึกก่อนปิดโปรแกรม" แล้วปิดเอง เปิดใหม่ต้องเห็นกล่องนั้น |
| MQ-CG2 | ทำให้บันทึกล้มเหลว (เช่น วาด polygon ใน Detection) แล้วกด X | แอปไม่ปิด มีปุ่ม ลองบันทึกอีกครั้ง / ยกเลิกการปิด / ออกโดยไม่บันทึก |
| MQ-CG3 | ใน MQ-CG2 กด "ออกโดยไม่บันทึก" | ต้องมี Dialog ยืนยันอีกชั้นก่อนปิด |
| MQ-UX1 | ใน MQ-CG2 ดูแถบสถานะด้านล่าง | "บันทึกไม่สำเร็จ · 1 รูปยังไม่ได้ลงไฟล์ Project" จุดแดง ห้ามเห็น "บันทึกอัตโนมัติ" |
| MQ-UX2 | ดูข้อความแจ้งเตือนสีแดงใน MQ-CG2 | "AI Engine ไม่รับข้อมูลนี้ เพราะข้อมูลไม่ถูกต้อง" ห้ามมี "RPC" หรือตัวเลข 32602 |
| MQ-UX3 | เลือกเครื่องมือ Polygon คลิก 2 จุด แล้วกด X | แอปไม่ปิด Dialog "ยังวาดรูปร่างไม่เสร็จ" เลือก "กลับไปวาดต่อ" แล้ว 2 จุดยังอยู่ |
| MQ-UX4 | ทำ MQ-UX3 อีกครั้ง แล้วเลือก "ออกโดยไม่บันทึก" | ต้องยืนยันอีกชั้น ข้อความระบุว่ารูปร่างที่ยังวาดไม่เสร็จจะหาย |
| MQ-UX5 | Alt+F4 และเมนู Quit ระหว่างมีการแก้ไขค้าง | พฤติกรรมเหมือนกด X |
| MQ-PWR | ปิดฝาเครื่อง / Sleep ระหว่างมีการแก้ไขค้าง แล้วเปิดกลับมา | การแก้ไขยังอยู่ และบันทึกต่อได้ (Automated ทดสอบไม่ได้) |

## 9. Security Gate Status

**BLOCKED** — ยังไม่ผ่าน:
- Independent QA ของผล E2E รอบนี้ (ยังไม่ได้ตรวจ) และประเด็นเปิด Project ซ้ำแล้วได้ `PermissionError`
- Human Manual QA
- การยอมรับจาก biotensor-qa (ข้อ 6: NEEDS MORE TESTING, QA-01 fix ยังไม่ได้ตรวจซ้ำ)
- การตัดสินใจของเจ้าของโครงการเรื่อง P1

## 10. Recommended Next Action

1. ให้ biotensor-qa ตรวจซ้ำ 644b04c (QA-01) และหลักฐาน E2E ใน `OVERNIGHT-20261222/runs/` (screenshots, SQLite JSON, log)
2. เปิดงานแยก: `PermissionError` ตอนเปิด Project ซ้ำเร็ว (เพิ่ม traceback ใน `rpc_crash` แล้วทำให้เกิดซ้ำ) และโปรเซส Electron ที่ออกช้า
3. ทำ Human Manual QA M1–M15 + MQ-CG / MQ-UX ข้างบน
4. ตัดสินใจข้อ R4 และข้อ 7 ของ P1 Review ก่อนเริ่ม P1
5. แยกงาน `useJob` / BUG-01 เป็นงานถัดไป
6. อนุมัติ Push เมื่อพร้อม (ยังไม่ได้ Push ทุก commit ของ BUG-02)

## 11. Owner Decision — 2026-12-22 (ล่าสุด)

**Human QA: NOT EXECUTED — OWNER DEFERRED** เจ้าของโครงการเลือกให้ความสำคัญกับการพัฒนาฟังก์ชันหลักของผลิตภัณฑ์ก่อน

| รายการ | สถานะ |
|---|---|
| Automated Verification | PASSED (unit, Close Guard, Electron E2E 3 รอบต่อ spec ตามข้อ 5 และ smoke ล่าสุดด้านล่าง) |
| Human QA | NOT EXECUTED — OWNER DEFERRED (ยังเป็นงานค้าง ห้ามรายงานว่า PASS) |
| BUG-02 | **TESTING / MONITORED** (ยังไม่ ACCEPTED / CLOSED) |
| Security Gate | **BLOCKED** |
| Release Approval | NOT GRANTED |

- Smoke ก่อนการตัดสินใจ บน `f92395d`: unit BUG-02 / Close Guard / updater 155/155 PASS · Electron close-guard r6 CG-01..09 PASS (42 checks) · CG-10 FAIL 1 check (โปรเซสออกช้า ไม่มีข้อมูลหาย) · r5 INVALID (มีคนคลิกหน้าต่างทดสอบระหว่างรัน)
- หยุดการทดสอบ BUG-02 เพิ่มเติม จนกว่าจะพบ defect ใหม่ที่ทำซ้ำได้ และไม่เปิดรอบ QA review ใหม่
- หลักฐานทั้งหมดเก็บไว้ตามเดิม: `qa-runs/bug02/OVERNIGHT-20261222/`, `qa-runs/bug02/HUMAN-READY-20261222/` (checklist และ launcher พร้อมใช้เมื่อเจ้าของต้องการทดสอบ), `qa-runs/bug02/BUG-02-20261222-223813/` (run ที่เปิดไว้แล้วปิดด้วย stop script)
- ความเสี่ยงที่ทราบและยังเปิดอยู่:
  1. Electron shutdown ช้าเป็นครั้งคราว (ประมาณ 3 ใน 60 ครั้งที่ปิด) ไม่มีข้อมูลหาย
  2. เปิด Project ซ้ำเร็วหลังปิดแล้ว `project.open` ล้มด้วย `PermissionError` (BT-ENG-9000) ยังไม่ทราบสาเหตุ
  3. P1 Crash-Safe Recovery ยังไม่ได้ Implement (การแก้ไขที่ค้างใน RAM หายได้เมื่อ crash / kill / ไฟดับ)
- **ผลกระทบจาก `0aa1794` (2026-12-22):** Host รับ Polygon ใน Detection แล้ว (แก้ BUG-01)
  - ขั้นตอน Human QA ที่ใช้ "วาด Polygon ใน Detection" เพื่อทำให้บันทึกล้มเหลว (M3, M11, M12, MQ-CG2, MQ-UX1/2 และข้อ 2, 4, 10b ใน `HUMAN-READY-20261222/CHECKLIST.md`) จะบันทึกสำเร็จแทน
  - เมื่อจะทดสอบ Save Failure ด้วยคน ต้องใช้วิธีอื่น (เช่น ทำให้โฟลเดอร์ Project อ่านอย่างเดียว) และต้องปรับ checklist ก่อน

