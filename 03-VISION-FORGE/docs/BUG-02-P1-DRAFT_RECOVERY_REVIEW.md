# BUG-02 P1 — Design Review: Crash-Safe Annotation Draft Recovery

**สถานะ:** REVIEW ONLY · ไม่มีการ Implement · ทบทวนเอกสาร [BUG-02-P1-DRAFT_RECOVERY_DESIGN.md](BUG-02-P1-DRAFT_RECOVERY_DESIGN.md) (commit 404edba)
**รอบงาน:** Overnight 2026-12-22 (BT-04.04, BUG-02 = TESTING, Security Gate = BLOCKED)

ผลสรุป: **แนวทางหลักใช้ได้** (Main process เขียนไฟล์ draft ใน Profile) แต่ต้องแก้ 6 จุดก่อนเริ่ม Implement (R1–R6) และเพิ่มข้อกำหนดอีกหลายข้อ ลำดับความสำคัญ: **ต้องแก้** = ถ้าไม่แก้จะทำให้ข้อมูลหายหรือกู้ผิด, **ควรแก้** = ลดความเสี่ยงหรือทำให้ทดสอบได้

## 1. Architecture Review

| หัวข้อ | ความเห็น |
|---|---|
| เลือกทางเลือก C (Main เขียนไฟล์) | เห็นด้วย ไม่ขึ้นกับ Renderer หรือ Host และเก็บได้แม้ Project อ่านอย่างเดียว |
| แหล่งความจริงเดียว | Draft ต้องเป็น **สำเนาสำรอง** ของ `unsavedByProject` เท่านั้น ห้ามใช้ตัดสินว่า "บันทึกแล้ว" แถบสถานะ (แก้ใน Overnight รอบนี้ ข้อ A) ต้องไม่เปลี่ยนเป็น "บันทึกอัตโนมัติ" เพียงเพราะเขียน draft สำเร็จ อาจเพิ่มคำว่า "สำรองไว้แล้ว" ต่อท้ายสถานะ "ยังไม่ได้ลงไฟล์ Project" |
| ช่วงเวลาที่ยังหายได้ | debounce 250 ms หมายความว่า crash ภายใน 250 ms หลังแก้ยังหายได้ ให้ระบุใน Acceptance Criteria ว่ายอมรับได้ ไม่ใช่ "ไม่หายเลย" |
| รูปร่างที่วาดค้าง | P1 ไม่ต้องสำรอง polygon ที่ยังไม่ปิด (ยังไม่ใช่ shape) เพราะ Close Guard ถามผู้ใช้แล้ว (Overnight ข้อ C) ให้เขียนเป็นข้อยกเว้นในเอกสาร |

### R1 (ต้องแก้) — `seq` ต่อ session ของ Editor ทำให้ draft ใหม่ถูกปฏิเสธ

ข้อ 5 ระบุว่า `seq` เริ่มใหม่ทุก session ของ Editor และ Main ไม่ยอมเขียนทับด้วย `seq` ที่ต่ำกว่า ผลคือหลังเปิดโปรแกรมใหม่ (`seq` = 1) Main จะ **ปฏิเสธการสำรองทุกครั้ง** ของรูปที่มี draft เก่า (`seq` = 1093) ทั้งที่การแก้ไขนั้นใหม่กว่า

**แนะนำ:** ให้ Main เป็นผู้กำหนดลำดับเอง ไม่เชื่อตัวเลขจาก Renderer
- คิวเดียวใน Main รับคำขอตามลำดับที่ IPC ส่งมา (IPC จาก renderer เดียวรักษาลำดับอยู่แล้ว)
- ถ้าต้องกันคำขอที่มาช้า ให้ใช้คู่ `(editor_session_id, seq)`: เปรียบเทียบ `seq` เฉพาะใน session เดียวกัน ส่วน session ใหม่เขียนทับได้เสมอ
- เก็บ `generation` ที่ Main เพิ่มเองในไฟล์ไว้สำหรับ debug

### R2 (ต้องแก้) — ลบ draft แบบมีเงื่อนไข (compare-and-delete)

ข้อ 7.4 ให้ "Main ลบ draft เมื่อ save round ยืนยันรายการนั้น" แต่ถ้าผู้ใช้แก้ต่อระหว่างที่ Host กำลังบันทึก draft บนดิสก์จะเป็นรายการใหม่ (Y) ขณะที่ Host ยืนยันรายการเก่า (X) การลบตรง ๆ จะ **ลบ Y ซึ่งยังไม่ได้บันทึก**

**แนะนำ:** `forge:drafts:clear` ต้องส่ง `shapes_sha256` ของรายการที่ Host ยืนยันมาด้วย และ Main ลบเฉพาะเมื่อ hash ของไฟล์บนดิสก์ตรงกัน (กติกาเดียวกับ `unsaved.get(id) === list` ใน `saveRound`) พร้อมเทสต์ "แก้ระหว่างบันทึก แล้ว draft ยังอยู่"

### R3 (ต้องแก้) — revision ต้องเพิ่มทุกทางที่เปลี่ยน annotation

ข้อ 5 และข้อ 11 ระบุให้ revision เพิ่มเมื่อ `saveShapes`, Auto Label และ review แต่ Host มีทางอื่นที่เปลี่ยน annotation ของรูปด้วย:
- `history.undo` / `history.redo` (`host/src/bt_forge_host/dataset.py`)
- การลบรูป (`dataset.remove`) หรือนำเข้าซ้ำ
- การ import annotation จากไฟล์ (ถ้ามี)

ถ้าไม่เพิ่ม revision ในทางเหล่านี้ draft เก่าจะถูกจัดเป็น `restorable` ทั้งที่ควรเป็น `conflict` แล้วเขียนทับผล undo ของผู้ใช้แบบเงียบ ๆ

**แนะนำ:** เพิ่ม revision ที่ชั้นเดียวที่เขียนตาราง shapes (เช่น trigger ของ SQLite หรือฟังก์ชันกลางฟังก์ชันเดียว) ไม่กระจายไปตามแต่ละ handler และเพิ่มเทสต์ต่อทุกทางที่เปลี่ยน shapes

### R4 (ต้องแก้) — "ออกโดยไม่บันทึก" ของ P0 กับการลบ draft ขัดกันเอง

ข้อ 1 บอกว่าการเลือก "ออกโดยไม่บันทึก" ควรกู้คืนได้ภายหลัง แต่ข้อ 9 ให้ลบ draft ทันทีเมื่อผู้ใช้เลือกแบบนั้น

**แนะนำ (ให้เจ้าของโครงการเลือก):**
- (ค่าเริ่มต้นที่แนะนำ) เก็บไว้และติดป้าย `discarded_at` ไม่เสนอกู้คืนอัตโนมัติ แต่แสดงใน Settings → "การแก้ไขที่ยังไม่ได้บันทึก" อีก 7 วัน แล้วค่อยลบ
- หรือลบทันทีตามที่เขียนไว้ แต่ต้องแก้ข้อความใน Dialog ยืนยันของ P0 ว่า "หายถาวร" ให้ตรงกัน (ตอนนี้เขียนว่าหายถาวรอยู่แล้ว)

### R5 (ต้องแก้) — เพดาน 8 MB ห้ามทิ้ง mask แบบเงียบ

ข้อ 5 ให้เก็บเฉพาะ vector shapes เมื่อเกิน 8 MB "แล้วแจ้ง" ต้องระบุว่าแจ้งอย่างไร โดยแถบสถานะต้องแสดงว่ามีรูปที่สำรองไม่ครบ (สถานะ `draft_partial`) และ Close Guard ต้องนับรูปนั้นเป็นรูปที่ยังเสี่ยง

### R6 (ต้องแก้) — Atomic write บน Windows

- `fs.rename` ของ Node บน Windows ใช้ `MoveFileExW(MOVEFILE_REPLACE_EXISTING)` ซึ่งไม่ได้รับประกันว่าทนไฟดับ (metadata อาจยังไม่ลงดิสก์) และ Windows `fsync` โฟลเดอร์ไม่ได้
- **แนะนำ:** ก่อน rename ให้เก็บไฟล์เดิมเป็น `<image_id>.json.prev` ตอนอ่าน ให้ลองตามลำดับ `.json` → `.prev` → `.tmp-*` ล่าสุดที่ checksum ถูก **อย่าข้ามไฟล์ tmp ที่สมบูรณ์** (ข้อ 4 ให้ข้าม ซึ่งอาจทิ้ง draft ล่าสุดที่ rename ไม่ทัน) ไฟล์ที่ checksum ผิดจึงย้ายไป quarantine
- Antivirus lock: retry 50/150/400 ms ใช้ได้ แต่ต้องไม่บล็อกคิวของรูปอื่น (retry ต่อรูป)

## 2. Threat Model

| ภัย | ผลกระทบ | การป้องกันที่ต้องมี |
|---|---|---|
| Junction / symlink ในโฟลเดอร์ drafts (process อื่นของผู้ใช้เดียวกันสร้างไว้) | Main เขียน JSON ออกนอก Profile หรือทับไฟล์อื่น | ตรวจทุกระดับโฟลเดอร์ด้วย `lstat` และปฏิเสธ reparse point ก่อนเขียน (เหมือน QA Hook รอบนี้) ไม่ follow link ตอนลบ |
| ไฟล์ draft ปลอมหรือถูกแก้ | shapes ปลอมเข้า Project | ผ่าน sanitizer เดียวกับ `annotation.saveShapes` และต้องให้ผู้ใช้กดกู้คืนเอง ไม่กู้อัตโนมัติ (ตามข้อ 7) checksum ใช้กันไฟล์เสีย ไม่ใช่กันการปลอม ให้เขียนไว้ชัดเจน |
| ไฟล์จำนวนมากหรือใหญ่มาก (DoS) | เปิด Project ช้าหรือ RAM เต็ม | จำกัดจำนวนไฟล์ต่อ Project ที่อ่าน (เช่น 10,000) ขนาดต่อไฟล์ และอ่านแบบ stream / lazy |
| ข้อมูลลูกค้าค้างบนเครื่อง | ข้อมูลรั่วเมื่อเครื่องถูกใช้ต่อ | ACL ของ Profile, ไม่ส่งขึ้น Cloud, ไม่ใส่ใน log export, เพิ่มปุ่ม "ลบข้อมูลสำรองทั้งหมด" ใน Settings และเขียนในคู่มือว่าถอนการติดตั้งแล้ว draft ยังอยู่ |
| ส่ง draft ข้าม Project | annotation ไปลงรูปผิด | ตรวจ `project_id` จาก Host ตอนกู้คืน (เหมือน `lookupOpenProject` ใน P0) ถ้าตรวจไม่ได้ ให้ไม่กู้ |
| Renderer ถูกโจมตี (XSS) ส่ง put / clear เอง | ลบ draft ของผู้ใช้ | `isTrustedSender` และต้องให้ `clear` ใช้ compare-and-delete (R2) จึงลบได้เฉพาะรายการที่ Host ยืนยันแล้ว ส่วน `discard` ต้องมาจาก Dialog ยืนยันเท่านั้น (ฝั่ง Main ตรวจได้จำกัด ให้บันทึก log) |
| เวลาเครื่องผิด | เรียงลำดับ draft ผิด | ห้ามใช้ `updated_at` ตัดสินลำดับ ใช้ revision และ generation เท่านั้น |

## 3. Atomic Writes — ข้อกำหนดเพิ่ม

1. เขียนลง tmp ในโฟลเดอร์เดียวกัน ใช้ `FileHandle.sync()` แล้วจึง close
2. เก็บไฟล์เดิมเป็น `.prev` แล้ว rename tmp ทับ `.json` (R6)
3. อ่านตามลำดับ `.json` → `.prev` → tmp ที่สมบูรณ์ล่าสุด (ตรวจ schema + checksum)
4. ลบ tmp เก่าได้ก็ต่อเมื่อมี `.json` ที่ใหม่กว่าและตรวจผ่านแล้ว ห้ามลบตามอายุอย่างเดียว
5. คิวต่อรูป ไม่ใช่คิวรวม เพื่อไม่ให้ retry ของรูปหนึ่งหน่วงทั้งหมด แต่ยังเรียงลำดับในรูปเดียวกัน

## 4. Draft Versioning — ข้อกำหนดเพิ่ม

- เพิ่ม `editor_session_id` (UUID ต่อการเปิดโปรแกรม) และ `generation` ที่ Main เป็นผู้กำหนด (R1)
- `version` ของไฟล์: ตัวอ่านต้องปฏิเสธ version ที่ **ใหม่กว่า** ที่รู้จัก (เช่น downgrade แอป) แล้วเก็บไฟล์ไว้ ไม่ quarantine เป็น corrupt
- `app_version` ใช้เพื่อ log เท่านั้น
- `base_revision` ต้องมาจาก Host (R3) ถ้า Host รุ่นเก่ายังไม่มี revision ให้ทุก draft เป็น `conflict` (ให้ผู้ใช้เลือกเอง) ไม่ใช่ `restorable`

## 5. Recovery Conflict Rules — ข้อเสนอเป็นตาราง

| สภาพตอนเปิด Project | สถานะ | การกระทำที่อนุญาต |
|---|---|---|
| `project_id` ตรง, รูปมีอยู่, fingerprint ตรง, revision เท่ากัน | `restorable` | กู้คืน (แล้ว save round ปกติ), ตรวจทีละรูป, ทิ้ง (ยืนยัน 2 ชั้น) |
| เหมือนบน แต่ revision ปัจจุบันมากกว่า | `conflict` | เลือก draft / ผลที่บันทึก / คัดลอกบาง shape ห้ามเลือกให้อัตโนมัติ |
| revision ปัจจุบัน **น้อยกว่า** draft (Project ถูกกู้จาก Backup เก่า) | `conflict` (ระบุเหตุว่า "Project เก่ากว่า draft") | เหมือน conflict |
| fingerprint ไม่ตรง หรือรูปถูกลบ | `orphan` | ดู/ส่งออกเป็น JSON/ลบ (ยืนยัน) ห้ามกู้เข้ารูปอื่น |
| อ่านไม่ได้ / checksum ผิด / schema ผิด | `corrupt` | quarantine เก็บไว้ แจ้งผู้ใช้ |
| version ของไฟล์ใหม่กว่าแอป | `unsupported` | เก็บไว้ บอกให้อัปเดตแอป |
| Project อ่านอย่างเดียว (สิทธิ์หมดอายุ / read-only) | สถานะตามตารางบน + ล็อก | แสดงได้ กู้คืนไม่ได้ เก็บไว้จนกลับมาเขียนได้ |
| Host ตรวจ `project_id` ไม่ได้ (ล้มเหลว / timeout) | ไม่ประเมิน | ไม่แสดง Dialog กู้คืน แสดงตัวบอกบนแถบสถานะ แล้วลองใหม่ภายหลัง |

กู้คืนแล้วต้องผ่าน save round ปกติ (`unsavedByProject`) จึงได้ Close Guard, แถบสถานะ และกติกาการลบเดียวกับ BUG-02 ทั้งหมด

## 6. Test Plan — เพิ่มจากข้อ 11 ของ Design

**Main (unit):**
- R1: draft เก่า `seq` สูงจาก session ก่อน แล้ว session ใหม่เขียนทับได้ ส่วนใน session เดียวกัน `seq` ต่ำกว่าถูกปฏิเสธ
- R2: clear ด้วย hash ที่ไม่ตรงต้องไม่ลบ
- R6: crash จำลองหลังเขียน tmp ก่อน rename ต้องอ่านได้ tmp ล่าสุดที่สมบูรณ์ และไฟล์ `.json` เสียต้อง fallback ไป `.prev`
- junction / symlink ที่ระดับ `drafts`, `annotations`, `v1`, `<project_id>` ต้องถูกปฏิเสธและไม่เขียนผ่าน
- ไฟล์ version ใหม่กว่าเป็น `unsupported` ไม่ใช่ corrupt
- จำกัดจำนวนไฟล์และขนาดตอนอ่าน
- retry ของรูปที่ถูก lock ไม่หน่วงรูปอื่น (เปิดไฟล์แบบ share-deny เพื่อจำลอง antivirus)

**Host:**
- R3: revision เพิ่มใน `history.undo`, `history.redo`, `dataset.remove`, Auto Label, review, saveShapes และไม่เพิ่มเมื่อบันทึกล้มเหลว
- migration ของ schema เปิด Project เดิมได้ (revision เริ่ม 0)

**Renderer:**
- แถบสถานะไม่แสดง "บันทึกอัตโนมัติ" เพียงเพราะมี draft
- R5: mask เกินเพดานต้องแสดงสถานะ `draft_partial`
- กู้คืนแล้วตามด้วยบันทึกล้มเหลว: draft ยังอยู่ และ Close Guard ยังถาม
- Host ตรวจ Project ไม่ได้ ต้องไม่แสดง Dialog กู้คืน

**E2E (Isolated QA Profile เท่านั้น):**
- kill Electron 200 ครั้งแบบสุ่มเวลาระหว่างแก้ไขต่อเนื่อง แล้วนับว่าไม่มีไฟล์ draft เสียเลย (ใช้ harness แบบ HD-02 ของ FINAL-20261221)
- `history.undo` บน Host หลังเกิด draft ต้องได้ `conflict`
- Project ที่กู้จาก Backup เก่าต้องได้ `conflict` (revision น้อยกว่า)

**Manual QA (ทำใน Automated ไม่ได้):** ปิด Windows ทันที (hold power) ถอดปลั๊ก และ logoff ระหว่างที่บันทึกล้มเหลว

## 7. สิ่งที่ต้องตัดสินใจก่อน Implement

1. R4: P0 "ออกโดยไม่บันทึก" เก็บ draft ไว้ 7 วัน หรือลบทันที
2. เข้ารหัส draft ด้วย `safeStorage` (DPAPI) หรือไม่ (กู้ข้ามบัญชี Windows ไม่ได้)
3. ยอมรับช่วงเสี่ยง 250 ms หลังการแก้ไขหรือไม่
4. revision ใน Host ต้องเปลี่ยน schema ของ `project.db` และอาจต้องเปลี่ยน contract ใน `07-SHARED` จึงต้องอัปเดตทุกฝั่งที่ใช้ตามกติกา AGENTS.md
