# B-03 — แผนเชื่อมผล Export ของ Vision Forge กับ Vision Runtime

**วันที่:** 2026-12-25 · **สถานะ:** 2026-12-26 Implement ขอบเขตที่อนุมัติแล้ว (ONNX FP32 + Forge → Vision Runtime ในเครื่อง) — ดู `CORE_DEVELOPMENT_BACKLOG.md` B-03 / B-19 · §10.3 (Education) ทำแล้ว 2026-12-26 (schema 1.2, เขียน `education` ตรง ๆ) · §10.4 (ลายเซ็น) ดู `PACKAGE_SIGNING_DESIGN.md` — ยังไม่บังคับ
**ขอบเขตรอบนี้:** สำรวจแบบอ่านอย่างเดียว + ทดสอบความเข้ากันได้ด้วยไฟล์ทดสอบ ไม่แก้โค้ดของ Forge Host / UI, Runtime หรือ License
**หลักฐาน:** `qa-runs/b03-compat-20261225/` (README, สคริปต์, ผล, SHA-256)

## 1. สถาปัตยกรรมปัจจุบัน

| ส่วน | ตอนนี้ | หลักฐาน |
|---|---|---|
| Forge UI → Host | ปุ่ม Export เรียก `export.run {model_id}` อย่างเดียว ได้ `biotensor-native` | `desktop/renderer/src/views/ExportView.tsx:62`, `host/src/bt_forge_host/training.py:732-765` |
| Native export | โฟลเดอร์ `model.safetensors` + `native.json` (task, architecture, input/normalize, classes, SHA-256 ของ weights) + `export_report.json` · โหลดกลับมาตรวจผลเทียบก่อนเผยแพร่ · SHA-256 ใช้ตรวจไฟล์เสีย ไม่ใช่ลายเซ็น | `engine/biotensor_engine/export/native.py:9-12, 419-420, 578-620` |
| Engine (มีแล้ว แต่ Host ไม่เรียก) | `convert`: native → ONNX (opset 17) → OpenVINO / TensorRT / TFLite / Hailo, FP32 / FP16 / INT8 พร้อมตรวจผลเทียบ native และตรวจความแม่นยำ · `package`: สร้าง `.btpkg` ลงลายเซ็น Ed25519 ได้ (ไม่บังคับ) · `verify`: ตรวจแบบเดียวกับ Runtime | `engine/biotensor_engine/export/convert.py`, `package.py:113-238`, `cli.py:119-199` |
| Vision Runtime | รับเฉพาะ `.btpkg` · backend ONNX Runtime (CUDA / DirectML / CPU), OpenVINO, TensorRT, TFLite · ตรวจ zip, SHA-256 ต่อไฟล์, schema, `runtime.min_version`, ลายเซ็น (trusted / untrusted / unsigned; ตั้งให้รับเฉพาะ trusted ได้) · ถอดผล softmax / detr-boxes / detr-boxes-masks | `04-VISION-RUNTIME/player/electron/main/params.ts:88`, `runtime/src/biotensor_runtime/loader.py:30, 233-238, 344-362`, `pipeline.py:35-133` |
| สัญญากลาง | `07-SHARED/api-contracts/model-package.schema.json` ตรงกับสำเนาใน SDK `biotensor_package` ที่ทั้ง Forge engine และ Runtime ใช้ | `07-SHARED/shared-sdk/btpkg/` |

## 2. ความสามารถที่มีอยู่แล้ว (ทดสอบจริงรอบนี้)

ทดสอบด้วยโมเดลทดสอบ (Train 2 epoch, 96 px, ข้อมูลสังเคราะห์) ผ่าน Host `TrainingService` จริง → Export native → Engine CLI → Runtime (ซอร์สเดิม ไม่แก้):

| ขั้น | Segmentation | Detection |
|---|---|---|
| `convert` ONNX FP32 (ตรวจผลเทียบ native ในตัว) | **ผ่าน** ทุกการตรวจ | **ไม่ผ่าน** BT-ENG-4106: 1 ใน 8 อินพุต มี 1 ใน 3 วัตถุจับคู่ไม่ได้ (ที่จับคู่ได้ต่างกัน ≤ 1e-6) ไม่บันทึกไฟล์ |
| `package` (.btpkg ไม่ลงลายเซ็น) + `verify` | **ผ่าน** | ไม่ได้ทำ (ไม่มีไฟล์ ONNX) |
| Runtime `load_package` + `infer` เทียบ Forge `predict` บน native (4 รูป) | **ผล ตรงกัน**: รูปที่มี / ไม่มีวัตถุตรงกัน, score ตรง 5 ตำแหน่ง, กรอบต่าง ≤ 0.1 px, Mask RLE ตรงกัน | — |

สรุป: **ทางเทคนิคมีครบแล้วในระดับ Engine** สำหรับ Segmentation (และน่าจะ Classification — ยังไม่ได้ทดสอบรอบนี้) สิ่งที่ขาดคือการเชื่อมเข้าผลิตภัณฑ์

## 3. ที่ยังขาด

1. **Host RPC / UI**: ไม่มีคำสั่ง convert / package ใน Host (`training.py:1023-1026`) และไม่มีปุ่มใน Export · ผู้ใช้จึงได้แค่ native ที่ Runtime เปิดไม่ได้ (`loader.py:30`)
2. **Detection convert ไม่ผ่านการตรวจของตัวเอง** กับโมเดลที่ Train น้อย (น่าจะเป็นลำดับ NMS เมื่อคะแนนเท่ากันเกือบพอดี แต่ **ยังไม่ได้พิสูจน์**) ต้องหาสาเหตุด้วยโมเดลที่ Train จริงก่อน
3. **License ของรูปแบบ Export**: catalog มี `forge.export.onnx / tensorrt / openvino / tflite / quantization / hailo / code_examples` แต่ไม่มีจุดตรวจ (ไม่มี RPC) · ต้องตรวจที่ Host เมื่อเพิ่ม
4. **Edition ใน manifest**: catalog มี `education` แต่ schema `created_by.edition` รับแค่ lite / professional / enterprise (`model-package.schema.json:25`) — ถ้าส่ง edition ตรง ๆ แพ็กเกจของ education จะไม่ผ่าน schema
5. **การลงลายเซ็น**: ไม่มีที่เก็บ / จัดการกุญแจลงลายเซ็นของ Forge · ไม่ลงลายเซ็นก็เปิดได้ เว้นแต่ไซต์ตั้ง `require_trusted_packages`
6. **Dev environment**: venv ของ engine ไม่มี `biotensor_package` ทั้งที่ `pyproject.toml` ระบุ (ตัวติดตั้งส่ง wheel ไปด้วย) — ต้อง sync ก่อนเทสต์ข้ามผลิตภัณฑ์
7. **ไม่มีเทสต์ข้ามผลิตภัณฑ์**: เทสต์ของ Runtime ใช้ ONNX ที่สร้างด้วยมือ ไม่ใช่ผล Export ของ Forge

## 4. ข้อกำหนดความเข้ากันได้

- `.btpkg` ตาม `model-package.schema.json` (ตัวเดียวกับ SDK) · `runtime.min_version` 0.1.0 (Runtime ปัจจุบัน 0.1.1)
- ชื่อ output ของ ONNX ต้องตรงกับ decoder ของ Runtime (`models/registry.py:24-28` ↔ `pipeline.py:100-123`) — ตรงอยู่แล้ว
- `input` (ขนาด, resize, normalize, layout, color order) คัดลอกจาก native — Runtime ใช้ตามนี้ ผลตรงกันในเทสต์
- Class id 0..n-1 และชื่อ Class (รวมภาษาไทย) ผ่านถึง Runtime ถูกต้องในเทสต์
- ต้องคง native เป็นแหล่งจริง (source of truth) และสร้างแพ็กเกจจาก native ที่ผ่านการตรวจเท่านั้น

## 5. การเปลี่ยนแปลงที่ต้องทำ (เมื่ออนุมัติ)

| # | งาน | ระบบ |
|---|---|---|
| 1 | Host RPC `export.convert` (job, ยกเลิกได้, รายงานผลตรวจ) และ `export.package` (ไฟล์ `.btpkg` ใน `exports/`) พร้อมตรวจ License รายรูปแบบ | 03 Host |
| 2 | Allowlist ใน Electron main (`work-params.ts`) + ปุ่ม "สร้างแพ็กเกจสำหรับ Vision Runtime" ในหน้า Export แสดงผลตรวจ / ความแม่นยำที่ลดลง | 03 Desktop |
| 3 | หาสาเหตุและแก้ Detection convert (BT-ENG-4106) หรือปรับเกณฑ์จับคู่เมื่อคะแนนเท่ากัน **โดยมีหลักฐาน** | 03 Engine |
| 4 | แก้ schema ให้รองรับ `education` หรือ map edition ก่อนเขียน manifest (ตัดสินใจโดยเจ้าของ) | 07 Shared + 02 License (ถ้าเปลี่ยน schema ต้องอัปเดตทุกฝั่ง) |
| 5 | (ทางเลือก) การลงลายเซ็นแพ็กเกจ: ที่เก็บกุญแจต่อองค์กร, การแจกกุญแจสาธารณะให้ Runtime | 03 + 04 |
| 6 | Sync venv ของ engine ให้มี `biotensor_package` | dev env |

## 6. ผลด้านความปลอดภัย

- แพ็กเกจไม่เข้ารหัส: ใครได้ไฟล์ก็ดึงโมเดลออกได้ (ระบุไว้ใน `package.py:12`) — ต้องแจ้งลูกค้า
- ถ้าไม่ลงลายเซ็น Runtime รับได้เมื่อไม่ได้ตั้ง `require_trusted_packages` — แนะนำให้ไซต์ผลิตตั้งค่านี้เมื่อมีระบบกุญแจ
- กุญแจลงลายเซ็นห้ามอยู่ใน repository หรือในตัวติดตั้ง ต้องอยู่ในที่เก็บของลูกค้า / องค์กร
- ตรวจ License ของรูปแบบ Export ที่ Host (ไม่ใช่แค่ UI) — สอดคล้องกับ B-08
- Runtime ตรวจ zip-slip / ขนาด / อัตราการบีบอัดอยู่แล้ว (`archive.py:99-117`) ไม่ต้องลดการตรวจใด ๆ

## 7. แผนทดสอบ

1. Engine: Detection convert ผ่านกับโมเดลที่ Train จริง (หลายชุด, หลาย seed); กรณี tie ใน NMS
2. Host: `export.convert` / `export.package` — สำเร็จ, ยกเลิก, ดิสก์เต็ม, License ไม่มีฟีเจอร์ (ปฏิเสธที่ Host), native เสีย
3. **เทสต์ข้ามผลิตภัณฑ์อัตโนมัติ** (ใหม่): Forge Train → native → convert → package → Runtime `load_package` → ผลตรงกับ Forge `predict` ทั้ง 3 Task (แบบสคริปต์ใน `qa-runs/b03-compat-20261225/` เป็นต้นแบบ)
4. E2E ในแอปจริง: กดสร้างแพ็กเกจจากหน้า Export → เปิดใน Vision Runtime Player
5. Security: แพ็กเกจถูกแก้ไข / ลายเซ็นไม่ตรง / unsigned เมื่อบังคับ trusted → Runtime ปฏิเสธ

## 8. เกณฑ์ยอมรับ

- ผู้ใช้สร้าง `.btpkg` จากหน้า Export ได้ใน Classification, Detection, Segmentation โดยผลตรวจ convert ผ่าน
- Vision Runtime เปิดแพ็กเกจนั้นได้และผลตรงกับ Forge (score ±1e-4, กรอบ ±1 px, Mask IoU ≥ 0.99) บนชุดทดสอบ
- License ของรูปแบบ Export ตรวจที่ Host และมีเทสต์ปฏิเสธ
- เทสต์ข้ามผลิตภัณฑ์อยู่ในชุดอัตโนมัติ
- ไม่มีการเปลี่ยนโค้ด Runtime โดยไม่จำเป็น และถ้าเปลี่ยน schema ต้องอัปเดตทุกฝั่งพร้อมกัน

## 9. ประมาณการ

| งาน | ประมาณ |
|---|---|
| Host RPC convert / package + License + เทสต์ | 1.5–2 วัน |
| UI หน้า Export + E2E | 1–1.5 วัน |
| Detection convert (หาสาเหตุ + แก้ + เทสต์) | 0.5–2 วัน (ขึ้นกับสาเหตุ) |
| เทสต์ข้ามผลิตภัณฑ์อัตโนมัติ | 1 วัน |
| Schema edition / การลงลายเซ็น | 0.5 วัน / 2–3 วัน (ถ้าทำ) |
| **รวม (ไม่รวมการลงลายเซ็น)** | **ประมาณ 4–6.5 วันทำงาน** |

## 10. สิ่งที่ต้องได้รับอนุมัติจากเจ้าของโครงการ

1. เริ่ม B-03 (เพิ่มความสามารถใหม่ใน UI และ Host)
2. รูปแบบที่จะเปิดให้ใช้ในรุ่นแรก (แนะนำ: ONNX FP32 เท่านั้น) และ License รายรูปแบบตาม catalog
3. การจัดการ `education` ใน schema (แก้ schema ข้ามระบบ หรือ map edition)
4. ต้องลงลายเซ็นแพ็กเกจในรุ่นแรกหรือไม่ และที่เก็บกุญแจ
5. การแก้โค้ด Vision Runtime (ถ้าจำเป็น — จากเทสต์รอบนี้ **ยังไม่จำเป็น**)

**B-03 คงสถานะ BLOCKED / รออนุมัติ — ไม่ได้ทำเครื่องหมาย DONE**
