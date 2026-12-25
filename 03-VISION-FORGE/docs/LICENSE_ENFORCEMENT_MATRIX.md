# B-08 / L-1 — ตารางสิทธิ์ตามจุดตรวจ (Host / Electron main)

**วันที่:** 2026-12-26 · **นโยบายอ้างอิง:** `02-LICENSE-MANAGER/server/src/bt_license_server/catalog/entitlements.v1.json` (มาจาก `00-MASTER/FEATURE_MATRIX.md` v0.1) — ไม่ได้เพิ่ม / เปลี่ยนสิทธิ์ของ Edition ใด
**กติกาการตัดสิน:** ใช้ `LicenseStatus.has()` ของ SDK เท่านั้น (สิทธิ์ต้องใช้งานได้ = ACTIVE / GRACE และมีฟีเจอร์นั้น) · ไม่มี License ใน build = ปฏิเสธ
**Security Gate:** BLOCKED (เอกสารนี้ไม่เปลี่ยนสถานะ)

## 1. ตาราง (✔ = ผ่านการตรวจสิทธิ์, ✖ = ปฏิเสธที่ Host / main ด้วย BT-ENG-2006 หรือ 2005)

| RPC / การกระทำ | ฟีเจอร์ | จุดตรวจ | Lite | Pro | Enterprise | Education | หมดอายุ / ยังไม่ Activate / Invalid / Revoked / Clock / Device |
|---|---|---|---|---|---|---|---|
| `project.create` / `project.update` (task) | `forge.task.*` | Host (เดิม) | Cls / Det ✔ · Seg ✖ | ✔ | ✔ | ✔ | ✖ |
| `train.start` / `train.resume` | `forge.task.<task>` | Host (เดิม) | ตาม task | ✔ | ✔ | ✔ | ✖ |
| `train.start` + คิว | `forge.training.queue` | Host (เดิม) | ✖ | ✔ | ✔ | ✔ | ✖ |
| `train.start` + batch / lr / image size / device / optimizer / augment | `forge.training.advanced_mode` | **Host (ใหม่)** | ✖ | ✔ | ✔ | ✔ | ✖ |
| `train.start` + `version_id` | `forge.dataset.versioning` | **Host (ใหม่)** | ✖ | ✔ | ✔ | ✔ | ✖ |
| `dataset.quality` (เขียน) | `forge.dataset.quality_analysis` | **Host (ใหม่)** | ✖ | ✔ | ✔ | ✔ | ✖ |
| `dataset.qualityReport`, `dataset.analysis` (อ่าน) | `forge.dataset.quality_analysis` | **Host (ใหม่)** | ✖ | ✔ | ✔ | ✔ | ✖ |
| `dataset.versions` (อ่าน), `dataset.freeze` (เขียน) | `forge.dataset.versioning` | **Host (ใหม่)** | ✖ | ✔ | ✔ | ✔ | ✖ |
| `annotation.autoLabel`, `annotation.segmentAssist` | `forge.annotation.ai_assist` | Host (เดิม) | ✖ | ✔ | ✔ | ✔ | ✖ |
| `export.run` (native) | `forge.export.native` | Host (เดิม) | ✔ | ✔ | ✔ | ✔ | ✖ |
| `export.package` (แพ็กเกจ Vision Runtime, ONNX FP32) | `forge.export.onnx` | **Host (B-03)** + ปุ่มซ่อนใน UI | ✔ | ✔ | ✔ | ✔ (2026-12-26 Task 2: เขียน `created_by.edition = "education"` + `commercial_use: false` · package format 1.2 · ไม่ map เป็น Professional) | ✖ |
| `export.predict` จากกล้องสด (`camera: true` ที่ main ใส่) | `forge.eval.live_camera` | **Host (ใหม่)** | ✖ | ✔ | ✔ | ✔ | ✖ |
| สิทธิ์ใช้กล้อง (`getUserMedia`) | `forge.eval.live_camera` | **Electron main (ใหม่)** permission handler | ✖ | ✔ | ✔ | ✔ | ✖ |
| รายงาน PDF (`workReportPdf`) | `forge.eval.pdf_report` | **Electron main (ใหม่)** | ✖ | ✔ | ✔ | ✔ | ✖ |
| `workflow.save` / `workflow.run` | `forge.workflow.enabled` + `max_ai_nodes` | Host (เดิม) | ✔ (≤ 2 AI nodes) | ✔ | ✔ | ✔ | ✖ |
| `workflow` debug / versioning | `forge.workflow.debug` / `.versioning` | Host (เดิม) | ✖ | ✔ | ✔ | ✔ | ✖ |
| แก้ข้อมูล Project ทั่วไป (import / label / shapes / class) | — (ต้องมีสิทธิ์ที่ใช้งานได้) | Host `require_writable` (เดิม) | ✔ | ✔ | ✔ | ✔ | ✖ (อ่านอย่างเดียว D-03) |
| อ่านข้อมูล Project (list / shapes / runs / export list) | — | — | ✔ | ✔ | ✔ | ✔ | ✔ (อ่านอย่างเดียว) |
| `job.list` ทั้งหมด (Background Job Manager: งานทุกงาน + ประวัติ) | `forge.app.background_jobs` | **Host (Task 3)** + แผงงานแสดงเฉพาะงานที่กำลังทำ | ✖ BT-ENG-2006 | ✔ | ✔ | ✔ | ✖ BT-ENG-2007 |
| `job.list {active: true}`, `job.get`, `job.cancel` (ตาม id) | — (ติดตาม / หยุดงานที่ตัวเองเริ่ม — ตอนเริ่มงานตรวจสิทธิ์ของงานนั้นแล้ว) | — | ✔ | ✔ | ✔ | ✔ | ✔ (ต้องหยุดงานที่ค้างได้เสมอ) |

ทดสอบ: `host/tests/test_license_enforcement_b08.py` (สร้างสิทธิ์จาก catalog จริงทั้ง 4 Edition + 6 สถานะที่ใช้ไม่ได้ + ไม่มี License · 11 ใน 15 เทสต์ล้มกับโค้ดก่อนแก้) · E2E `desktop/tests/e2e/license-features.e2e.ts` ในแอปจริง: Lite trial ถูกปฏิเสธครบ 8 การเรียกตรง + กล้อง `NotAllowedError` · Professional ผ่านการตรวจสิทธิ์ทุกข้อและใช้กล้องได้

## 2. ข้อที่กำกวม — คงนโยบายเดิม ไม่ให้สิทธิ์เพิ่ม

| เรื่อง | สถานะ | เหตุผล |
|---|---|---|
| `forge.app.background_jobs` ("Background Job Manager หลายงานพร้อมกัน", Lite —) | **บังคับบางส่วน (Task 3)** | Host ตรวจรายการงานทั้งหมด (`job.list` ที่ไม่ใช่ `active`) · **ยังไม่จำกัดจำนวนงานพร้อมกันของ Lite** เพราะยังไม่มีนิยามว่า "งาน" ใดนับ (Train ทำทีละ 1 อยู่แล้ว · คิวตรวจด้วย `training.queue`) และการจำกัดรวมจะบล็อกงานหลัก (เช่น ติดตั้ง AI ระหว่าง import) — ต้องให้เจ้าของนิยาม · ทดสอบ `host/tests/test_job_permissions_t3.py` (catalog จริง 4 Edition + 6 สถานะ + ไม่มี License + handler จริง) |
| `forge.eval.compare_models` | ตรวจใน UI เท่านั้น | การเปรียบเทียบแสดงข้อมูลของรอบที่ผู้ใช้เปิดดูทีละรอบได้อยู่แล้ว (`train.run`) ไม่มีความสามารถที่ Host ต้องปกป้อง |
| "Annotation Review / Quality Check / Batch Annotation" (Lite — ใน FEATURE_MATRIX) | **ไม่ได้บังคับ** | catalog ไม่มี feature key · ไม่สร้างสิทธิ์ใหม่เอง — ต้องเพิ่ม key ใน catalog ก่อน (ข้ามระบบ 02-LICENSE-MANAGER) |
| `forge.export.onnx` สำหรับ Education | **ปิดแล้ว (Task 2, 2026-12-26)** | เพิ่ม `education` ใน `model-package.schema.json` ทั้ง 2 สำเนา (format 1.2) · แพ็กเกจ Education เท่านั้นที่เป็น 1.2 Runtime ที่อ่านได้แค่ 1.1 จะปฏิเสธแพ็กเกจ Education (แพ็กเกจอื่นยังเป็น 1.1) · `commercial_use: false` มาจาก catalog ("not for commercial use", เจ้าของ 2026-12-16) |
| `forge.export.tensorrt / openvino / tflite / quantization / hailo / code_examples` | ไม่มี RPC | รุ่นนี้ทำเฉพาะ ONNX FP32 ตามที่อนุมัติ |
| เรียก `export.predict` ด้วยไฟล์รูปจากกล้องโดยไม่ส่ง `camera` | ยอมรับได้ | เทียบเท่าการทดสอบรูปภาพ (ฟีเจอร์ของ Lite) · การเข้าถึงกล้องเองถูกปิดที่ main |

## 3. ผลต่อผู้ใช้

- Lite ไม่เห็นปุ่มตรวจคุณภาพ / Class balance / Dataset Version ในหน้า Dataset อีก (เดิมเห็นและใช้ได้ทั้งที่ไม่อยู่ในสิทธิ์) แสดงข้อความ "สิทธิ์ใช้งานของคุณไม่รวม …" แทน
- สิทธิ์หมดอายุ: ดูรายงานคุณภาพ / เวอร์ชัน Dataset ไม่ได้ (เหมือนฟีเจอร์ Pro อื่น ๆ ที่ `has()` ตอบ false เมื่อหมดอายุ)
- Project ที่เปิดแบบอ่านอย่างเดียว (เปิดอยู่อีกหน้าต่าง) ยังอ่านรายงานได้ถ้าสิทธิ์รวมฟีเจอร์นั้น
