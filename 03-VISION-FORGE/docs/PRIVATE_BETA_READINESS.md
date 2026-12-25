# Vision Forge — ความพร้อม Private Beta (ตรวจตัวติดตั้งและ License)

**วันที่:** 2026-12-25 · **ปรับล่าสุด:** 2026-12-26 (FINAL PRIVATE BETA PREPARATION, ฐาน `39099aa`) · **ประเภท:** ตรวจจากโค้ดและเทสต์ที่มี + E2E ในแอปจริงตามที่ระบุ (ไม่ได้ติดตั้งจริงบนเครื่องสะอาด ไม่ติดต่อ Activation Server จริง)
**Security Gate:** BLOCKED (ไม่เปลี่ยนสถานะ)

> **ผลรวม: Private Beta = NOT READY** — ดู §4 · Security Gate คง BLOCKED

## 1. ตัวติดตั้ง (BT-06.03)

| # | ระดับ | เรื่อง | หลักฐาน | สิ่งที่ต้องตัดสินใจ / ทำ |
|---|---|---|---|---|
| I-1 | **HIGH** | อัปเดตแอปแล้ว **AI Engine ที่ติดตั้งไว้ไม่ถูกอัปเดต**: ตรวจแค่ไฟล์ `bt-ready` + Python พื้นฐาน · เวอร์ชัน engine คงที่ `0.1.0.dev0` → ผู้ใช้เดิมไม่ได้รับการแก้ใน Engine (เช่น Dice / Confusion Matrix คืนนี้) | `host/src/bt_forge_host/ai_setup.py:223-225` (ตรวจซ้ำแล้ว) | ใส่เวอร์ชัน engine จริงใน wheel + ตรวจเวอร์ชันตอนเปิดแอป แล้วติดตั้ง wheel ใหม่แบบ offline จากชุดที่มากับแอป · **แก้แล้ว (B-17, 2026-12-26)**: ตอนเปิดแอปเทียบ SHA-256 ของ wheel ที่มากับแอปกับ `bt-engine.json` + ตรวจไฟล์ตาม RECORD แล้วติดตั้งใหม่แบบ offline · ยังไม่ได้ทดสอบกับ installer จริงบนเครื่องสะอาด |
| I-2 | HIGH (สำหรับ Beta) | ไม่มี Authenticode signing → SmartScreen เตือน "Unknown publisher" | config ของ electron-builder | ซื้อ / ใช้ Code Signing Certificate (เจ้าของ) |
| I-3 | MED | ตัวติดตั้ง 0.1.6 ใน `release/` ไม่ตรงกับ `main` ปัจจุบัน | วันที่ไฟล์ / commit | สร้างใหม่ตอนออกรุ่น (ต้องอนุมัติ) |
| I-4 | MED | ตอนปิดแอป timer ที่ฆ่า engine ถูก `unref` และโปรเซส `uv` ระหว่างติดตั้ง AI ไม่ถูกติดตาม | `desktop/electron/main/engine.ts:250-266` | E2E `app-shutdown` ในแอปจริง: ปิดได้ใน 0.19–0.40 s ไม่มีโปรเซสค้าง ทั้งตอนว่าง / เปิด Project / ทดสอบกล้อง / Train (`CORE_FUNCTION_AUDIT.md`) · ช่วงติดตั้ง AI ยังไม่ได้ทดสอบ |
| I-5 | MED | Offline pack ไม่ลงลายเซ็น (ตรวจแค่ SHA-256 ในตัว) | `ai_setup.py` | ตัดสินใจว่าจะเซ็นหรือไม่ |
| I-6 | MED | Uninstall ลบโฟลเดอร์ติดตั้งที่ผู้ใช้เลือกแบบ recursive | สคริปต์ NSIS | จำกัดให้ลบเฉพาะไฟล์ที่ติดตั้ง หรือเตือน |
| I-7 | MED | เส้นทางอัปเดตจริงผ่าน GitHub ยังไม่เคยทดสอบครบวงจร | — | ทดสอบบนเครื่องสะอาดก่อน Beta |
| I-8 | LOW | Weights อยู่ใน Roaming `%APPDATA%` (sync ข้ามเครื่องในโดเมนได้) · ไม่มี crashReporter / `uncaughtException` handler · `whenReady` ไม่มี catch · คำแนะนำ BT-ENG-0001 ไม่ตรงเมื่อชุด Python เสีย | — | งานเล็ก รวมในรอบ stabilization |

ผ่านในการตรวจแบบออกแบบ: การแพ็ก Python, การตรวจลายเซ็นไฟล์ update (`forge-update.json`)

## 2. License (BT-02 client ใน Forge)

| # | ระดับ | เรื่อง | หลักฐาน | สิ่งที่ต้องตัดสินใจ |
|---|---|---|---|---|
| L-1 | **HIGH** | `forge.dataset.quality_analysis`, `forge.dataset.versioning` ไม่ถูกตรวจที่ใดเลย (Lite trial ใช้ได้) · `advanced_mode`, `pdf_report`, `compare_models`, `live_camera` ตรวจแค่ใน UI | grep ใน host / renderer | ขยาย B-08: ตรวจที่ Host ทุกฟีเจอร์ใน catalog (ต้องผ่าน Security Gate review) · **แก้แล้ว (B-08, 2026-12-26)**: Host ตรวจทุกฟีเจอร์ที่มี RPC (`LICENSE_ENFORCEMENT_MATRIX.md`) · `background_jobs` ตรวจที่ Host แล้วบางส่วน (Task 3, `910c32c`) |
| L-2 | **HIGH** | `license.dat` เสีย / ถอดรหัสไม่ได้ (เช่น ย้ายเครื่อง, DPAPI เปลี่ยน) → **ผู้ใช้ Activate ใหม่ไม่ได้** เพราะการ Activate อ่านไฟล์เดิมก่อนแล้วล้มด้วย StoreError | `host/.../license/client.py:146-147`, `store.py:104-105` (ตรวจซ้ำแล้ว) | **แก้แล้ว 2026-12-26 (B-18)** — เจ้าของอนุมัติ · ถ้าที่นั่งเต็มต้องให้ผู้ดูแลรีเซ็ตเครื่อง |
| L-3 | MED | UI บอกทดลองใช้ 90 วัน แต่ Server ออก 7 วัน | เจ้าของตัดสิน 7 วัน (catalog `trial_days: 7`) | **แก้แล้ว (Task 1, `f1a1268`)**: ไม่มีตัวเลขในหน้า Activate / ข้อความ / คู่มือ 2 ภาษา + FAQ / QUICK_START / INSTALLATION_MANUAL · หน้าหลักและตั้งค่าแสดง `license_expires_at` ตามที่ Server ออก (เหลือ N วัน / วันนี้ / หมดอายุแล้ว) · ไม่มี lease = "ยังไม่มีวันหมดอายุจาก License Server" (ไม่บอกว่าไม่มีวันหมดอายุ) · ออฟไลน์แสดง "ใช้งานออฟไลน์ได้ถึง" · ไม่คำนวณระยะทดลองในเครื่อง · renderer 47 เทสต์ · E2E `license-features` r4 ในแอปจริง: หน้าหลักแสดง "License หมดอายุ 2 มกราคม 2570 (อีก 7 วัน)" ตามที่ Server ทดสอบออก |
| L-4 | MED | ออฟไลน์ client ต้องการ fingerprint ตรงทุกส่วน แต่ server ยอม 2 ใน 4 → เปลี่ยนการ์ดเครือข่าย / ดิสก์แล้วใช้ออฟไลน์ไม่ได้จนกว่าจะออนไลน์ | client vs server | ทำให้กฎตรงกัน |
| L-5 | MED | `forge.config.json` (กุญแจสาธารณะที่ pin) แก้ได้โดยผู้ใช้เมื่อติดตั้งแบบ per-user | ตำแหน่งติดตั้ง | ฝังกุญแจในตัวแอป / ตรวจ integrity |
| L-6/7 | LOW | รายละเอียดข้อความ / log | — | — |

ผ่าน (ตามเทสต์ที่มี): Activate, เก็บแบบ DPAPI + Ed25519 ผูกเครื่อง, ออฟไลน์ 30 + 14 วัน, หมดอายุ → อ่านอย่างเดียว, ไม่มี License, ย้อนเวลาเครื่อง (มีขอบเขต)
เทสต์ที่รัน: host license 46 passed · SDK 35 passed · enforcement 28 passed · renderer license 51 passed

## 3. ความเข้ากันได้ของแพ็กเกจ (Forge → Vision Runtime)

| เรื่อง | ผล | หลักฐาน |
|---|---|---|
| ONNX FP32 ทั้ง 3 Task | PASS | host `test_export_package_b03.py` 7 passed (2026-12-26, engine + Runtime จริง: Cls score ≤ 1.5e-6 · Det 380 objects box ≤ 0.1 px · Seg 65 objects IoU 1.0) · E2E `runtime-package` r3 PASS |
| Education | PASS (Task 2, `ff9be8c`) | schema 1.2 มี `education` ทั้ง 2 สำเนา (validate_contracts OK) · Host เขียน `edition = "education"`, `commercial_use: false` ไม่ map เป็น Professional · Runtime เปิดได้ผลตรงกัน (เทสต์ host ใหม่) · SDK 32 passed |
| Runtime รุ่นเก่า | ข้อจำกัด | Runtime ที่อ่าน schema 1.1 ปฏิเสธแพ็กเกจ Education (แพ็กเกจอื่นยังเป็น 1.1 เปิดได้เหมือนเดิม) |
| ลายเซ็นแพ็กเกจ | DESIGN ONLY | `PACKAGE_SIGNING_DESIGN.md` · แพ็กเกจทุกอันยัง `unsigned` · ไม่บังคับจนกว่าเจ้าของอนุมัติ Migration |
| FP16 / INT8 / TensorRT / OpenVINO / TFLite | NOT IN SCOPE | รุ่นนี้ทำเฉพาะ ONNX FP32 ตามที่อนุมัติ |

## 4. สรุปความพร้อม Private Beta — **NOT READY**

| ด้าน | ผล | เหตุผล |
|---|---|---|
| Functional | PASS (ขอบเขตที่อนุมัติ) | 3 Task ครบวงจรในแอปจริง (Train → Evaluate → Export → ทดสอบรูป / วิดีโอ → แพ็กเกจ Runtime) · Education ทำแพ็กเกจได้แล้ว |
| Installer | PARTIAL | I-1 แก้แล้ว (B-17 ระดับ host + uv จริง) · **I-2 ไม่มี Authenticode** · I-6 Uninstall ลบ recursive · I-7 เส้นทางอัปเดตจริงยังไม่ทดสอบ · ยังไม่ทดสอบบนเครื่องสะอาด (NOT VERIFIED) · I-3 ต้องสร้างตัวติดตั้งใหม่ (ต้องอนุมัติ) |
| License | PARTIAL | L-1 / L-2 / L-3 แก้แล้ว · Job Manager ตรวจที่ Host แล้ว · **L-4** (กฎ fingerprint ออฟไลน์ไม่ตรง server) และ **L-5** (`forge.config.json` แก้ได้) ยังเปิด · การจำกัดจำนวนงานพร้อมกันของ Lite ยังไม่มีนิยาม |
| Package compatibility | PASS (ONNX FP32) | §3 · ลายเซ็นยังเป็น design |
| Data Integrity | PARTIAL | BUG-02 / B-13 / B-16 ผ่าน E2E ในแอปจริง · B-09 ประวัติงานรอด restart · ยังไม่มี Crash Recovery ของ Annotation ค้าง (P1 ยังไม่เริ่ม) |
| Security | **BLOCKED** | Security Gate ยังไม่ผ่าน review · ไม่เปลี่ยนสถานะอัตโนมัติ |
| Human QA | **NOT EXECUTED** | ดูข้างล่าง |

### Blocker ที่เหลือ (ต้องปิดก่อน Beta)

1. **Security Gate review** (BLOCKED) — รวมตาราง `LICENSE_ENFORCEMENT_MATRIX.md`, B-17 ติดตั้ง engine, การเก็บ `license.dat`
2. **I-2 Code Signing Certificate** (เจ้าของจัดหา) — ไม่มีแล้ว SmartScreen เตือน
3. **ทดสอบบนเครื่องสะอาด**: ติดตั้ง → Activate (server ทดสอบ) → ติดตั้ง AI → Train → Export → อัปเดตแอป (I-7, B-17) → Uninstall (I-6)
4. **Human QA** อย่างน้อย BUG-02 (Annotation Auto Save — เจ้าของเลื่อนไว้), workflow 3 Task, ข้อความ License / Trial ใหม่ (L-3), แผงงานของ Lite (Task 3)
5. L-4 / L-5 — ตัดสินใจว่าจะแก้ก่อน Beta หรือรับความเสี่ยงไว้

### Human QA ที่ยังไม่ได้ทำ

| เรื่อง | สถานะ |
|---|---|
| BUG-02 Annotation Auto Save | TESTING / MONITORED — Human QA เลื่อนโดยเจ้าของ (2026-12-22) |
| Workflow 3 Task บนเครื่องผู้ใช้จริง | NOT EXECUTED (มีแต่ E2E อัตโนมัติ) |
| ข้อความ Trial / วันหมดอายุ (L-3) | NOT EXECUTED โดยคน (มี E2E อัตโนมัติ `license-features` r4 PASS) |
| Lite: แผงงานเบื้องหลังแสดงเฉพาะงานที่กำลังทำ | NOT EXECUTED โดยคน (E2E `license-features` r4: Host ปฏิเสธ BT-ENG-2006 + ภาพหน้าจอ) |
| ตัวติดตั้ง / อัปเดต / Uninstall บนเครื่องสะอาด | NOT EXECUTED |

### เรื่องที่เจ้าของต้องตัดสิน

- นิยาม "หลายงานพร้อมกัน" ของ `forge.app.background_jobs` สำหรับ Lite
- `PACKAGE_SIGNING_DESIGN.md` §10 (ระดับ A / B, Edition ที่ได้ feature ลายเซ็น, นโยบาย Migration)
- I-2 certificate · I-5 ลงลายเซ็น offline pack · L-4 / L-5

### ผลทดสอบรอบนี้ (2026-12-26)

| ชุด | ผล |
|---|---|
| host ทั้งหมด | 596 passed, 1 skipped (ต้องใช้ COCO weights) |
| renderer ทั้งหมด (หลัง Task 1–3) | 538 passed · tsc / eslint / prettier ผ่าน |
| host B-03 + Education (engine + Runtime จริง) | 7 passed |
| shared SDK btpkg / validate_contracts / license contracts | 32 passed / OK / 4 passed |
| engine `test_package.py` | 9 passed, 1 failed — `test_cli_verify` ปัญหาเดิม (subprocess ไม่มี `biotensor_package` ใน venv) |
| Runtime | 76 passed, 1 failed — `test_host_process_speaks_json_rpc` ปัญหาเดิมแบบเดียวกัน (ตั้ง PYTHONPATH เป็น `src` อย่างเดียว) |
| E2E `license-features` r3 / r4 (แอปจริง, Profile ทดสอบ, License Server ทดสอบ) | PASS · หลักฐาน `qa-runs/core-audit-20261222/runs/license-features-r4/evidence/` + `SHA256SUMS.txt` |

