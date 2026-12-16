# Runtime Player + Windows Installer — ผลทดสอบ

วันที่ทดสอบ: 2026-12-16 · เครื่อง: Windows 11 Home (10.0.26300) x64, NVIDIA GPU, ผู้ใช้ทั่วไป (ไม่ใช้สิทธิ์ admin)
คู่มือ: [RUNTIME_PLAYER.md](RUNTIME_PLAYER.md)

## ตัวติดตั้งที่ทดสอบ

| รายการ | ค่า |
|---|---|
| ไฟล์ | `BIOTENSOR-Vision-Runtime-Setup-0.1.0.exe` |
| Version | 0.1.0 |
| ขนาด | 227,753,809 byte |
| SHA-256 | `31c4cc4c723c5b4a66d50fd454fcb84eeb3a67ad4ba05444264308fd181a5ff6` |
| onnxruntime ที่รวมมา | 1.32.0 (CPU) · providers: Azure, CPU · ไม่มี `onnxruntime-gpu` |
| Code signing | **ไม่ได้เซ็น** — Windows SmartScreen จะเตือน |

## 1. Automated tests

| ชุด | คำสั่ง | ผล |
|---|---|---|
| Runtime (Python) | `uv run pytest` ใน `runtime/` | **65 passed** (เดิม 33 + `test_player_host.py` 32) |
| Runtime lint | `ruff check .` / `ruff format --check .` | ผ่าน |
| Player unit (Vitest) | `npx vitest run` ใน `player/` | **23 passed** |
| Player typecheck / ESLint / Prettier | `npm run typecheck`, `npx eslint .`, `npx prettier --check .` | ผ่าน |
| Player build | `npm run build` | ผ่าน |

กรณีผิดปกติที่ครอบคลุมใน unit test: package เสีย/ลายเซ็นไม่ตรง (BT-RUN-02xx), โมเดลไม่เข้ากับ Runtime, เลือก GPU แต่ใช้ไม่ได้ (BT-RUN-0301 ไม่ตกไป CPU เงียบ ๆ), RTSP หลุด → reconnecting, License Server ติดต่อไม่ได้ (BT-RUN-0401), License หมดอายุ/ระงับ (รหัส BT-LIC-*), D-10 เปิด → ต้อง activate ก่อนโหลดโมเดล, URL กล้องไม่ถูก log, renderer ส่ง path เองไม่ได้, host ล่มแล้ว restart ได้จำกัดครั้ง

## 2. E2E ตัวติดตั้งจริง (ติดตั้ง → ใช้งาน → ถอนการติดตั้ง)

สคริปต์ติดตั้งแบบ silent ลงโฟลเดอร์ชั่วคราว ขับ host ที่ติดตั้งแล้วด้วย JSON-RPC แบบเดียวกับ UI เปิด GUI แล้วถอนการติดตั้ง

ผลรอบสุดท้าย: **45/45 PASSED** (ติดตั้ง 73 วินาที, ใช้พื้นที่ 791 MB)

| กลุ่ม | ผล |
|---|---|
| ติดตั้ง silent ไม่ใช้ admin (HKCU), Desktop + Start Menu shortcut | PASSED |
| bundle มีเฉพาะ onnxruntime CPU และโหลดจากโฟลเดอร์ที่ติดตั้ง | PASSED |
| Runtime Free ใช้ได้โดยไม่ activate · ค่า D-10 มีและปิดอยู่ | PASSED |
| package ทดสอบ classification / detection / instance-segmentation ได้คำตอบที่รู้ล่วงหน้า + มี mask | PASSED |
| package จาก Vision Forge จริง 3 งาน เปิดและ inference ได้ (10 / 104 / 174 ms) | PASSED |
| โฟลเดอร์ภาพ, วิดีโอ (OpenCV ที่รวมมา), ส่ง frame พร้อม FPS | PASSED |
| Export CSV / JSON, บันทึกภาพผล | PASSED |
| package เสีย → BT-RUN-0205 · เลือก GPU แต่ไม่มี GPU pack → BT-RUN-0301 (ไม่ตกไป CPU เงียบ ๆ) | PASSED |
| RTSP ติดต่อไม่ได้ → reconnecting · รหัสผ่านกล้องไม่อยู่ใน log | PASSED |
| เครื่องมี NVIDIA → เสนอ GPU pack · refresh License ตอนยังไม่ activate → BT-LIC-0404 (Free ใช้ต่อได้) | PASSED |
| เปิดโปรแกรมที่ติดตั้งแล้ว → หน้าโปรแกรมเริ่ม host ได้ | PASSED |
| ถอนการติดตั้ง: ลบโปรแกรม, shortcut, รายการ uninstall, GPU pack · เก็บโฟลเดอร์ License ไว้ | PASSED |

**ข้อสังเกต (known issue):** ใน 2 จาก 3 รอบที่สั่งถอนการติดตั้งเพียง ~3 วินาทีหลังบังคับปิดโปรแกรม (`taskkill /F`) ไฟล์ `BIOTENSOR Vision Runtime.exe` ค้างอยู่ 1 ไฟล์ (ไฟล์อื่นถูกลบหมด, ลบเองได้ภายหลัง) รอบสุดท้ายรอให้ไฟล์ว่างก่อนถอนการติดตั้งแล้วผ่าน — ผู้ใช้ทั่วไปปิดโปรแกรมก่อนถอนจึงไม่น่าพบ แต่ควรตรวจเพิ่ม

หมายเหตุสคริปต์ทดสอบ: รอบแรก ๆ สคริปต์ค้างเพราะไม่ได้อ่าน stderr ของ host (ปัญหาของสคริปต์ทดสอบ โปรแกรมจริงอ่าน stderr อยู่แล้ว — `electron/main/host.ts`) แก้แล้ว

หมายเหตุ: build แรก (227,753,755 byte) **ใช้ไม่ได้** — preload แบบ sandbox `require` ไฟล์อื่น ทำให้ GUI ไม่เริ่ม host (E2E 41/43) แก้แล้วและเพิ่ม test กันซ้ำ ห้ามเผยแพร่ไฟล์นั้น

## 3. GPU pack (onnxruntime-gpu แยกติดตั้งภายหลัง)

ทดสอบด้วยสคริปต์ (ไม่ผ่าน UI): ติดตั้ง 208 วินาที → ตรวจ CUDA EP ด้วยโมเดล Identity ผ่าน → process ใหม่โหลด onnxruntime จาก pack ได้ providers [TensorRT, CUDA, CPU] → ลบ pack แล้วโฟลเดอร์ว่าง — **PASSED**

## 4. ยังไม่ได้ทดสอบ

| รายการ | สถานะ | เหตุผล |
|---|---|---|
| Webcam จริง | NOT RUN | ไม่มีกล้องต่อเครื่องทดสอบ (ทดสอบเฉพาะ camera.list / unit) |
| กล้อง RTSP จริง | NOT RUN | ไม่มีกล้อง · ทดสอบเฉพาะกรณีติดต่อไม่ได้ → reconnecting |
| Runtime Pro activate กับ License Server จริง | NOT RUN | ไม่มีบัญชี/License Pro สำหรับทดสอบ · ทดสอบด้วย fake client |
| ติดตั้ง GPU pack ผ่านหน้า UI ของโปรแกรมที่ติดตั้งแล้ว | NOT RUN | ทดสอบตรรกะเดียวกันด้วยสคริปต์เท่านั้น |
| เครื่องอื่น / Windows 10 / เครื่องไม่มี NVIDIA | NOT RUN | มีเครื่องเดียว |
| ตรวจหน้าตา UI ด้วยสายตา | NOT RUN | ทดสอบ UI ด้วย Vitest + ตรวจว่า GUI เริ่ม host ได้ |
| SmartScreen บนเครื่องที่ดาวน์โหลดจากเว็บ | NOT RUN | ยังไม่ได้อัปโหลด |
| Load Workflow, Linux / Raspberry Pi / Hailo | ไม่อยู่ในรอบนี้ | |
