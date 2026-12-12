# Native Model Export — Test Report

**รหัสงาน:** BT-05.01.01 · **วันที่:** 2026-12-13 · **สถานะ:** INTEGRATION PENDING

## 1. สภาพแวดล้อม

| | |
|---|---|
| OS / CPU | Windows 11 · Intel64 Family 6 Model 183 · 10 threads |
| GPU | NVIDIA GeForce RTX 5050 Laptop 8 GB (driver 610.47) — **ไม่ได้ใช้** เพราะ torch ที่ติดตั้งเป็นแบบ CPU และดิสก์ C: เหลือ 5.3 GB ไม่พอสำหรับ torch แบบ CUDA |
| Python / packages | 3.14.6 (venv ที่ใช้ torch ของระบบ ตามที่เจ้าของโครงการเลือก) · torch 2.14.0+cpu · safetensors 0.7.0 · pytest 9.1.1 · ruff 0.14.0 |
| ข้อจำกัด | มาตรฐานกำหนด Python 3.11 แต่ยังไม่ได้รันบน 3.11 |

## 2. คำสั่งที่รัน

```text
03-VISION-FORGE/engine> .venv\Scripts\python.exe -m pytest -rs      → 85 passed, 6 skipped (91 tests)
03-VISION-FORGE/engine> .venv\Scripts\python.exe -m ruff check .     → All checks passed
03-VISION-FORGE/engine> .venv\Scripts\python.exe tests\run_reference_export.py
py -3.14 07-SHARED/api-contracts/tools/validate_contracts.py           → OK: 0 problem(s)
py -3.14 00-MASTER/architecture/sql/test_forge_project.py              → OK: 0 problem(s)
01-WEBSITE> npm run build                                              → 4 page(s) built, Complete
```

## 3. Reference Inference (โมเดลสังเคราะห์ — ไม่ใช่โมเดลของผลิตภัณฑ์)

ภาพสุ่ม uint8 2 ภาพ (seed 0) 32×32 RGB · โมเดลมี BatchNorm + Dropout และผ่านการ train 40 steps บนข้อมูลสุ่ม

| Task | Checks | ผล | Weights (bytes / tensors) | ต่างสูงสุด | Detection / ภาพ | Mask IoU ต่ำสุด |
|---|---|---|---|---|---|---|
| Classification | 14 | ผ่านทั้งหมด | 4,908 / 16 | 0.0 | — | — |
| Detection | 26 | ผ่านทั้งหมด | 14,064 / 19 | 0.0 | 5 (จาก 6 queries) | — |
| Instance Segmentation | 40 | ผ่านทั้งหมด | 15,312 / 21 | 0.0 | 5 | 1.0 |

weights หลัง reload ตรงกับ checkpoint ทุกบิตในทั้ง 3 task

## 4. ผลตาม Scenario

| # | Scenario | ผล | หมายเหตุ / test |
|---|---|---|---|
| 1–3 | Export Classification / Detection / Segmentation | PASSED | `test_s01_s03_*` |
| 4 | Reload Exported Model | PASSED | `test_s04_s05_*` |
| 5 | Reference Inference | PASSED | ใช้ input ชุดใหม่ (seed 123) ที่ไม่ได้ใช้ตอน export |
| 6 | Export หลายครั้งไม่ทำลายไฟล์เดิม | PASSED | ชื่อซ้ำถูกปฏิเสธ ไฟล์เดิม hash ไม่เปลี่ยน |
| 7 | Checkpoint ต้นฉบับไม่ถูกแก้ | PASSED | sha256 + mtime |
| 8 | โหลดหลัง Restart Process | PASSED | process ใหม่ (`reload_worker.py`) |
| 9 | Classification Output Comparison | PASSED | ตัวเปรียบเทียบจับ logits ที่เลื่อน / สลับ class ได้ |
| 10 | Detection Box Comparison | PASSED | ต่าง 1e-3 ถูกจับ · 1e-7 ผ่าน |
| 11 | Detection Confidence Comparison | PASSED | score และจำนวน detection |
| 12 | Segmentation Mask Comparison | PASSED | mask กลับด้านถูกจับ |
| 13 | Output Shape Consistency | PASSED | shape / key ไม่ตรงถูกจับ |
| 14 | Repeated Inference Consistency | PASSED | 3 รอบ |
| — | ผลไม่ตรงต้องไม่ publish | PASSED | `test_consistency_failure_blocks_publish` |
| 15 | Missing Checkpoint | PASSED | 4001 |
| 16 | Corrupted Checkpoint | PASSED | ตัดครึ่ง, สุ่ม, ว่าง, ไบต์เสียใน zip (4002/4003), safetensors เสีย |
| 17 | Unsupported Framework | PASSED | request และ metadata ใน checkpoint |
| 18 | Unsupported Architecture | PASSED | ไม่อยู่ใน registry, task ไม่ตรง, weights คนละ architecture / ขนาด |
| 19 | Missing Required Configuration | PASSED | 10 กรณี + NaN weights |
| 20 | Invalid Output Path | PASSED | ไม่มีโฟลเดอร์ / เป็นไฟล์ |
| 21 | Insufficient Disk Space | PASSED (จำลอง) | `disk_usage` เหลือ 1 KiB และ ENOSPC ระหว่างเขียน |
| 22 | File Permission Denied | PASSED (จำลอง) | Windows read-only ไม่กันการเขียนในโฟลเดอร์ จึงจำลอง PermissionError |
| 23 | Interrupted Export | PASSED (จำลอง) | KeyboardInterrupt / OSError หลังเขียนไฟล์ครึ่งเดียว · ไม่ได้ทดสอบ kill process จริง |
| 24 | Incompatible Framework Version | PASSED | PyTorch major ต่าง, format 2.0 · minor ใหม่กว่า (1.7) ยอมรับ |
| 25 | Unsafe Serialized Object | PASSED | payload ใน zip checkpoint, pickle ดิบ, pickle ปลอมเป็น safetensors, ชื่อ architecture เป็นโค้ด |
| 26 | Path Traversal | PASSED | 11 ชื่อ + path ใน `native.json` |
| 27 | Unauthorized File Overwrite | PASSED | รวมกรณีโฟลเดอร์ถูกสร้างระหว่าง export |
| 28 | Oversized Artifact | PASSED | checkpoint, artifact, `native.json`, safetensors header |
| 29 | Temporary File Cleanup | PASSED | |
| 30 | Sensitive Data in Logs | PASSED | ไม่มี path เต็มใน error / log / artifact |
| 31 | CPU Export and Reload | PASSED | |
| 32 | GPU Export and Reload | NOT RUN | torch ไม่มี CUDA (test มีแล้ว จะรันเองเมื่อมี CUDA) |
| 33 | GPU-trained Model Reload on CPU | NOT RUN | เหตุผลเดียวกัน |
| — | ขอ `cuda` บนเครื่องที่ไม่มี CUDA | PASSED | 4018 ไม่ fallback |
| 34 | Vision Forge Training Output Integration | BLOCKED | ยังไม่มี Training Engine (BT-04) |
| 35 | Vision Runtime Model Loading Integration | NOT RUN | ยังไม่มี Runtime และตาม Architecture Runtime ไม่โหลด Native Model (โหลด ONNX หลัง BT-05.01.02) |
| 36 | Existing Model Loading Behavior | NOT RUN | ไม่มีโค้ดโหลดโมเดลเดิมใน repository |
| 37 | Existing Automated Tests | PASSED | contract validator + Forge project schema test |
| 38 | Existing Application Build | PASSED | Website build |

**สรุป:** 91 tests · 85 passed · 0 failed · 6 skipped (GPU) · Scenario: 33 PASSED (3 แบบจำลอง), 0 FAILED, 4 NOT RUN, 1 BLOCKED

## 5. แยกสถานะ

| สถานะ | |
|---|---|
| Component Test | ✅ Passed |
| Native Model Export Test (โมเดลสังเคราะห์) | ✅ Passed |
| Vision Forge Integration | ⏳ Pending (BT-04) |
| Production Validation (โมเดลจริง, GPU, Python 3.11) | ⏳ Pending |
