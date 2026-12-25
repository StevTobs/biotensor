# Vision Forge — ความพร้อม Private Beta (ตรวจตัวติดตั้งและ License)

**วันที่:** 2026-12-25 · **ฐาน:** `main` หลัง `8f39f54` · **ประเภท:** ตรวจจากโค้ดและเทสต์ที่มี (ไม่ได้ติดตั้งจริงบนเครื่องสะอาด ไม่ติดต่อ Activation Server จริง)
**Security Gate:** BLOCKED (ไม่เปลี่ยนสถานะ)

> รอบนี้ **ไม่ได้แก้** ข้อใดในเอกสารนี้: ทุกข้อเป็นนโยบาย / ข้ามระบบ / ต้องให้เจ้าของตัดสินใจ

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
| L-1 | **HIGH** | `forge.dataset.quality_analysis`, `forge.dataset.versioning` ไม่ถูกตรวจที่ใดเลย (Lite trial ใช้ได้) · `advanced_mode`, `pdf_report`, `compare_models`, `live_camera` ตรวจแค่ใน UI | grep ใน host / renderer | ขยาย B-08: ตรวจที่ Host ทุกฟีเจอร์ใน catalog (ต้องผ่าน Security Gate review) |
| L-2 | **HIGH** | `license.dat` เสีย / ถอดรหัสไม่ได้ (เช่น ย้ายเครื่อง, DPAPI เปลี่ยน) → **ผู้ใช้ Activate ใหม่ไม่ได้** เพราะการ Activate อ่านไฟล์เดิมก่อนแล้วล้มด้วย StoreError | `host/.../license/client.py:146-147`, `store.py:104-105` (ตรวจซ้ำแล้ว) | **แก้แล้ว 2026-12-26 (B-18)** — เจ้าของอนุมัติ · ถ้าที่นั่งเต็มต้องให้ผู้ดูแลรีเซ็ตเครื่อง |
| L-3 | MED | UI บอกทดลองใช้ 90 วัน แต่ Server ออก 7 วัน | ข้อความ UI ↔ ค่าของ server · ตรวจ 2026-12-26: เจ้าของตัดสิน **7 วัน** แล้ว (2026-12-13 / 14: catalog `trial_days: 7`, server, เว็บ, 00-MASTER, F-2 ปรับ production) — ที่ยังเขียน 90: `desktop/renderer/src/license/ActivationScreen.tsx:271, 276-277`, `license/messages.ts:59-60`, `docs/user/USER_MANUAL_TH.md` / `_EN.md:146` (+ หมายเหตุใน FAQ / QUICK_START / INSTALLATION_MANUAL) | **ข้อเสนอ (ยังไม่แก้ — รออนุมัติ):** แก้ข้อความในแอปให้ไม่ใส่ตัวเลขตายตัว ("เริ่มทดลองใช้ Vision Forge Lite" + "ระยะทดลองเริ่มนับตั้งแต่เปิดใช้งานครั้งแรก") และแสดงวันหมดอายุจริงจาก License หลังเปิดใช้งาน (มีอยู่แล้ว) แล้วแก้คู่มือ 2 ภาษาให้ตรง · ไม่เปลี่ยนระยะทดลองหรือสิทธิ์ใด ๆ |
| L-4 | MED | ออฟไลน์ client ต้องการ fingerprint ตรงทุกส่วน แต่ server ยอม 2 ใน 4 → เปลี่ยนการ์ดเครือข่าย / ดิสก์แล้วใช้ออฟไลน์ไม่ได้จนกว่าจะออนไลน์ | client vs server | ทำให้กฎตรงกัน |
| L-5 | MED | `forge.config.json` (กุญแจสาธารณะที่ pin) แก้ได้โดยผู้ใช้เมื่อติดตั้งแบบ per-user | ตำแหน่งติดตั้ง | ฝังกุญแจในตัวแอป / ตรวจ integrity |
| L-6/7 | LOW | รายละเอียดข้อความ / log | — | — |

ผ่าน (ตามเทสต์ที่มี): Activate, เก็บแบบ DPAPI + Ed25519 ผูกเครื่อง, ออฟไลน์ 30 + 14 วัน, หมดอายุ → อ่านอย่างเดียว, ไม่มี License, ย้อนเวลาเครื่อง (มีขอบเขต)
เทสต์ที่รัน: host license 46 passed · SDK 35 passed · enforcement 28 passed · renderer license 51 passed

## 3. สรุปความพร้อม Private Beta

| ด้าน | ผล | เหตุผล |
|---|---|---|
| Functional | PARTIAL | 3 Task ครบวงจรในแอปจริง (Train → Evaluate → Export → ทดสอบรูป / วิดีโอ) · แพ็กเกจ Vision Runtime (ONNX FP32) จากหน้า Export ได้แล้ว 3 Task (B-03) · Education ยังสร้างแพ็กเกจไม่ได้ (รอตัดสิน schema) · แพ็กเกจไม่ลงลายเซ็น |
| Installer | PARTIAL | I-1 แก้แล้ว (B-17 ทดสอบระดับ host + uv จริง) · I-2 (ไม่ลงลายเซ็น) ยังค้าง · ยังไม่ทดสอบบนเครื่องสะอาด (NOT VERIFIED) |
| License | PARTIAL | กลไกหลักผ่านเทสต์ · L-1 / L-2 ยังเปิด |
| Data Integrity | PARTIAL | BUG-02 / B-13 / B-16 ผ่าน E2E ในแอปจริง · BUG-02 Human QA ถูกเลื่อน (TESTING / MONITORED) · ยังไม่มี Crash Recovery ของงานค้าง (P1 ยังไม่เริ่ม) |
| Security | NOT VERIFIED | Security Gate BLOCKED |
