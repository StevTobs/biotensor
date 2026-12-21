# BUG-02 P1 — Crash-Safe Annotation Draft Recovery (Technical Design)

**สถานะ:** DESIGN ONLY · ยังไม่ Implement · งานต่อจาก BUG-02 P0 Close Guard (BT-04.04)
**เกี่ยวข้อง:** [BT-04.01.10-11 Auto Save / Crash Recovery](BT-04.01.10-11-AUTOSAVE_RECOVERY.md)

## 1. ปัญหาที่เหลือหลัง P0

P0 (Close Guard) ป้องกันการปิดโปรแกรม**ตามปกติ**ขณะมีการแก้ไขที่ Engine Host ยังไม่ยืนยัน แต่การแก้ไขยังอยู่ใน RAM ของ Renderer เท่านั้น (`unsavedByProject` ใน `ShapeEditor.tsx`) จึงยังหายได้เมื่อ:

| เหตุการณ์ | P0 ช่วยได้ไหม |
|---|---|
| Renderer crash / ถูก reload (`render-process-gone`) | ไม่ได้: หน่วยความจำหายทันที |
| Electron ถูก kill (Task Manager, `taskkill /F`), โปรแกรม crash | ไม่ได้ |
| ไฟดับ / Windows shutdown / logoff ทันที | ไม่ได้ |
| Engine Host ตาย หรือค้างนานกว่าที่ผู้ใช้รอ แล้วเลือก "ออกโดยไม่บันทึก" | ผู้ใช้เลือกเอง แต่ควรกู้คืนได้ภายหลัง |
| รูปที่บันทึกไม่ได้ถาวร (เช่น BUG-01 polygon ใน Detection) | งานติดค้าง ปิดโปรแกรมได้เฉพาะแบบทิ้งงาน |

เป้าหมายของ P1 คือการแก้ไขทุกครั้งต้องลงดิสก์ภายในเวลาสั้น ๆ (เป้าหมาย ≤ 300 ms) ในที่ที่ไม่ขึ้นกับ Renderer หรือ Engine Host และกู้คืนได้เมื่อเปิด Project ครั้งถัดไป โดยไม่เขียนทับข้อมูลใน `project.db` แบบเงียบ ๆ

## 2. ทางเลือกที่พิจารณา

| ทางเลือก | ข้อดี | ข้อเสีย | ผล |
|---|---|---|---|
| A. ตาราง `annotation_drafts` ใน `project.db` (Host เขียน) | atomic ด้วย SQLite WAL, ตามไปกับ Project | ใช้ไม่ได้ตอน Host ตาย/ค้าง ซึ่งเป็นกรณีหลักที่ต้องการ, Project อ่านอย่างเดียวเขียนไม่ได้, draft ติดไปกับ Backup/Export โดยไม่ตั้งใจ | ไม่เลือก |
| B. IndexedDB / localStorage ใน Renderer | ง่าย, ไม่ต้องมี IPC ใหม่ | ไม่รับประกันการ flush ลงดิสก์ตอนไฟดับ, ตรวจหรือลบยาก, origin ของ dev กับ production ต่างกัน | ไม่เลือก |
| **C. Main process เขียนไฟล์ draft ใน Profile ของผู้ใช้** | ไม่ขึ้นกับ Renderer หรือ Host, ควบคุม atomic write / fsync ได้, Project อ่านอย่างเดียวก็เก็บได้ | ต้องมี IPC ใหม่และตรวจ input เข้ม | **เลือก** |

## 3. Storage Location

```
<userData>\drafts\annotations\v1\<project_id>\<image_id>.json
```

- `<userData>` คือ Profile ของแอป (production คือ `%APPDATA%\BIOTENSOR Vision Forge`; เทสต์ใช้ `BT_FORGE_USER_DATA_DIR`)
- `project_id` คือ UUID จาก meta ของ Project (ไม่ใช่ Path จึงไม่เปลี่ยนเมื่อย้ายโฟลเดอร์ Project)
- `image_id` คือเลขจำนวนเต็มของรูปใน `project.db`
- ไม่เก็บใน Project folder เพื่อไม่ให้ติดไปกับ Backup, Export หรือการส่ง Project ให้คนอื่น

## 4. Atomic Writes

ขั้นตอนเขียนของ Main process ต่อ 1 รูป:

1. Serialize เป็น JSON และคำนวณ `sha256` ของฟิลด์ `shapes`
2. เขียนลง `<image_id>.json.tmp-<pid>-<seq>` ในโฟลเดอร์เดียวกัน
3. `fsync` ไฟล์ แล้ว `close`
4. `rename` ทับ `<image_id>.json` (บน Windows คือ `MoveFileExW` + `MOVEFILE_REPLACE_EXISTING`, atomic เมื่ออยู่ volume เดียวกัน)
5. ถ้า rename ล้มเหลว (ไฟล์ถูก lock โดย antivirus) ให้ retry 3 ครั้ง (50/150/400 ms) แล้วรายงาน `draft_write_failed` ให้ Renderer แสดงสถานะ "บันทึกสำรองไม่สำเร็จ"

กติกาอื่น:
- เขียนทีละไฟล์ต่อรูปผ่านคิวเดียวใน Main (ไม่ซ้อนกัน) และไม่บล็อก Event Loop (ใช้ `fs.promises`)
- `requestSingleInstanceLock` ที่มีอยู่แล้วทำให้มีผู้เขียนแค่ process เดียวต่อ Profile
- ตอนอ่าน ให้ข้าม `*.tmp-*` และลบไฟล์ tmp ที่เก่ากว่า 1 ชั่วโมง
- ถ้า JSON เสีย, schema ไม่ตรง หรือ checksum ไม่ตรง ให้ย้ายเป็น `<image_id>.json.corrupt-<time>` แล้วแจ้งผู้ใช้ ห้ามลบเอง

## 5. Draft Format และ Versioning

```json
{
  "format": "bt-annotation-draft",
  "version": 1,
  "project_id": "7a3c2f4e-…",
  "image_id": 42,
  "image_fingerprint": { "name": "sample-1.png", "size": 123456, "sha256": "…" },
  "base_revision": 17,
  "seq": 1093,
  "app_version": "0.1.7",
  "created_at": "2026-12-21T08:00:00Z",
  "updated_at": "2026-12-21T08:03:12Z",
  "shapes_sha256": "…",
  "shapes": [ { "kind": "box", "class_id": 1, "box": [10, 10, 30, 30] } ]
}
```

- `version` คือรูปแบบไฟล์ ถ้าเปลี่ยน schema ให้เพิ่มเลขและเขียนตัวแปลงแบบอ่านอย่างเดียวจาก version เก่า ส่วนโฟลเดอร์ `v1` แยกตาม major
- `seq` เพิ่มขึ้นเรื่อย ๆ ต่อ session ของ Editor โดย Main ไม่ยอมเขียนทับด้วย `seq` ที่ต่ำกว่า เพื่อกันคำตอบที่มาช้าสลับลำดับ
- `base_revision` คือ revision ของ annotation ของรูปนั้นตอนที่ Editor โหลดมา **ต้องเพิ่มใน Host** ด้วยตัวนับต่อรูปที่เพิ่มทุกครั้งที่ `annotation.saveShapes`, Auto Label หรือ review ยืนยันผล และส่งกลับใน `annotation.shapes` / `annotation.saveShapes`
- Mask (brush/eraser) อาจใหญ่ จึงตั้งเพดาน 8 MB ต่อไฟล์ ถ้าเกินให้เก็บเฉพาะ vector shapes แล้วแจ้งว่า mask ของรูปนี้ไม่ได้สำรอง

## 6. Project / Image Identity

กู้คืน draft ได้ก็ต่อเมื่อครบทุกข้อ:

1. Project ที่ Host เปิดอยู่มี `project_id` ตรงกับ draft (ใช้หลักเดียวกับ P0: ห้ามส่ง draft ของ Project หนึ่งไปอีก Project เพราะ `image_id` เป็นของแต่ละ Project)
2. มี `image_id` นี้ใน Project
3. `image_fingerprint` ตรงกับรูปปัจจุบัน (ชื่อ + ขนาด และ `sha256` ถ้า Host มี) ถ้าไม่ตรงแปลว่ารูปถูกแทนที่ จึงไม่กู้อัตโนมัติ

## 7. Restore Flow

1. หลังเปิด Project (ProjectProvider ได้ `current`) Renderer เรียก `forge.drafts.list(project_id)` เพื่อขอรายการ draft ที่ผ่านการตรวจ พร้อมสถานะของแต่ละรายการ: `restorable` / `conflict` / `orphan` / `corrupt`
2. ถ้ามีรายการ แสดง Dialog: "พบการแก้ไขที่ยังไม่ได้บันทึกจากครั้งก่อน N รูป" มีปุ่ม:
   - **กู้คืนทั้งหมด**: ใส่ draft ที่ `restorable` เข้า `unsavedByProject` แล้วเรียก save round ตามปกติ ไฟล์ draft ถูกลบเมื่อ Host ยืนยันรายการนั้นตรงตัวเท่านั้น (กติกาเดียวกับ BUG-02)
   - **ตรวจทีละรูป**: เปิดรูปนั้นใน Editor พร้อมแสดง draft ทับผลที่บันทึกไว้ (ภาพเทียบ) และให้เลือกต่อรูป
   - **ทิ้งการแก้ไข**: ต้องยืนยันซ้ำ (เหมือน P0) แล้วลบไฟล์ draft
   - **ไว้ทีหลัง**: ปิด Dialog โดยไม่แตะ draft และแสดงตัวบอกบนแถบสถานะ
3. Project แบบอ่านอย่างเดียวแสดงรายการได้แต่กู้คืนไม่ได้ และ draft ถูกเก็บไว้
4. ระหว่างทำงานปกติ Renderer ส่ง `forge.drafts.put` หลัง `commit()` ทุกครั้ง (debounce 250 ms ซึ่งเร็วกว่า auto save 700 ms) และ Main ลบ draft เมื่อ save round ยืนยันรายการนั้น

## 8. Conflict Resolution

- ถ้า `base_revision` ของ draft เท่ากับ revision ปัจจุบัน แปลว่าไม่มีใครเปลี่ยนรูปนี้หลังจากนั้น สถานะเป็น `restorable`
- ถ้า revision ปัจจุบันมากกว่า แปลว่ามีการบันทึกอื่นหลัง draft (Auto Label, review, เครื่องอื่นที่เปิด Project เดียวกันภายหลัง) สถานะเป็น `conflict`:
  - **ไม่ merge อัตโนมัติ** และไม่เลือกให้เอง
  - แสดง 2 ฝั่ง (ผลที่บันทึกไว้ กับ draft) ให้ผู้ใช้เลือก: ใช้ draft (เขียนทับ), ใช้ผลที่บันทึก (ลบ draft), หรือคัดลอก shape บางชิ้นจาก draft มาวางแล้วบันทึกใหม่
- ถ้า fingerprint ไม่ตรงหรือรูปถูกลบ สถานะเป็น `orphan` ให้เก็บไว้และแสดงในหน้าจัดการ (ข้อ 9)

## 9. Cleanup Policy

| เหตุการณ์ | การจัดการ |
|---|---|
| Host ยืนยันรายการนั้นตรงตัว | ลบไฟล์ draft ของรูปนั้น |
| ผู้ใช้ยืนยัน "ทิ้งการแก้ไข" (P1 dialog หรือ P0 "ออกโดยไม่บันทึก") | ลบตามที่ยืนยัน และบันทึก log `draft_discarded` พร้อมจำนวนรูป |
| orphan / conflict / corrupt | **ไม่ลบอัตโนมัติ** เก็บไว้อย่างน้อย 30 วัน หลังจากนั้นแสดงใน Settings → "การแก้ไขที่ยังไม่ได้บันทึก" ให้ผู้ใช้ลบเอง |
| ขนาดรวมเกิน 200 MB | เตือนผู้ใช้ ไม่ลบเอง |
| ถอนการติดตั้ง | ตามนโยบาย Profile เดิม (NSIS ไม่ลบ Profile) |

## 10. Security Considerations

- Draft คือข้อมูลลูกค้า (พิกัด annotation และ class) จึงเก็บใน Profile ของผู้ใช้ภายใต้ ACL ของ Windows **ไม่ส่งขึ้น Cloud** ไม่ใส่ในการ export log และไม่ใส่ใน Backup/Export ของ Project
- IPC ใหม่ (`forge:drafts:put|list|clear|discard`) ต้องผ่าน `isTrustedSender` เหมือนช่องอื่น
- Main ตรวจ input เข้ม:
  - `project_id` ต้องเป็น UUID ตาม regex
  - `image_id` ต้องเป็น safe integer ที่มากกว่า 0
  - `shapes` ผ่าน sanitizer เดียวกับ `annotation.saveShapes` (`work-params.ts`)
  - ขนาดไม่เกินเพดาน
  - Path ประกอบเองจากค่าที่ตรวจแล้วเท่านั้น จึงไม่มี path traversal
- ไม่เก็บ Path ของรูปหรือ Project ใน draft (ใช้ fingerprint แทน) เพื่อลดข้อมูลอ่อนไหว
- ทางเลือกเสริม: เข้ารหัสด้วย Electron `safeStorage` (DPAPI) ถ้าเจ้าของโครงการต้องการ แลกกับการกู้ข้ามบัญชี Windows ไม่ได้
- ไฟล์ corrupt ถูกอ่านแบบ JSON อย่างเดียว ไม่ eval และไม่โหลดเป็นโค้ด

## 11. Tests Required

**Main (unit):**
- atomic write: จำลอง crash ระหว่างขั้น 2–4 แล้วต้องได้ไฟล์เก่าหรือไฟล์ใหม่ทั้งไฟล์เท่านั้น
- ข้าม tmp และลบ tmp เก่า
- quarantine ไฟล์ corrupt / checksum ผิด
- ไม่เขียนทับด้วย `seq` ที่ต่ำกว่า
- ปฏิเสธ `project_id` / `image_id` ที่ผิดรูปและ path traversal
- เพดานขนาด
- retry เมื่อ rename ถูก lock

**Renderer (unit):**
- put หลัง commit ภายใน 250 ms
- ลบ draft เมื่อ Host ยืนยันเท่านั้น (ไม่ลบเมื่อบันทึกล้มเหลว)
- Restore dialog ครบทุกปุ่ม
- conflict ไม่ merge เอง
- ทิ้งการแก้ไขต้องยืนยัน
- Project อ่านอย่างเดียวกู้คืนไม่ได้
- draft ของ Project อื่นไม่ถูกส่ง

**Host:**
- `revision` ต่อรูปเพิ่มทุกการบันทึก (saveShapes, Auto Label, review)
- ส่งกลับใน `annotation.shapes`

**E2E (Isolated QA เท่านั้น):**
- `webContents.forcefullyCrashRenderer()` หลังวาด → เปิดใหม่ → ระบบเสนอกู้คืน → กู้คืน → SQLite ตรง
- `taskkill /F` Electron ระหว่างที่บันทึกล้มเหลว (inject) → เปิดใหม่ → กู้คืนได้
- kill ระหว่างเขียน draft (ไฟล์ต้องไม่เสีย)
- conflict: Auto Label หรือ saveShapes จาก session อื่นหลัง draft → ต้องเห็นหน้าจอเลือก
- รูปถูกลบหรือถูกแทน → orphan
- Project ถูกย้ายโฟลเดอร์ → ยังกู้ได้ด้วย `project_id`

**Manual QA:** ปิด Windows ระหว่างทำงาน และถอดปลั๊กเครื่องจริง (ทำใน Automated ไม่ได้)

## 12. ขอบเขตงานโดยประมาณ

- Main draft store + IPC + sanitizer: ~1 วัน
- Host revision: ~0.5 วัน (ต้องเพิ่ม migration ของ schema และอัปเดต `07-SHARED` contract ถ้ามี)
- Renderer put/clear + Restore dialog + conflict view: ~2 วัน
- Tests + E2E: ~1.5 วัน
