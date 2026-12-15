# Native Model Export — Test Report

**รหัสงาน:** BT-05.01.01 · **วันที่:** 2026-12-13 · ปรับปรุง 2026-12-15 (ทดสอบร่วมกับ BT-04 และ GPU) · **สถานะ:** READY FOR REVIEW

## 1. สภาพแวดล้อม

| | |
|---|---|
| OS / CPU | Windows 11 · Intel64 Family 6 Model 183 · 10 threads |
| GPU | NVIDIA GeForce RTX 5050 Laptop 8 GB · 2026-12-13: ไม่ได้ใช้ (torch แบบ CPU) · **2026-12-15: ทดสอบแล้ว** ด้วย torch 2.14.0+cu130 (CUDA 13.0) |
| Python / packages | 3.14.6 (venv ที่ใช้ torch ของระบบ ตามที่เจ้าของโครงการเลือก) · 2026-12-13: torch 2.14.0+cpu · 2026-12-15: torch 2.14.0+cu130, torchvision 0.29.0+cu130 · safetensors 0.7.0 · pytest 9.1.1 · ruff 0.14.0 |
| ข้อจำกัด | มาตรฐานกำหนด Python 3.11 แต่ยังไม่ได้รันบน 3.11 |

## 2. คำสั่งที่รัน

```text
03-VISION-FORGE/engine> .venv\Scripts\python.exe -m pytest -rs      → 85 passed, 6 skipped (91 tests)   [2026-12-13, CPU]
03-VISION-FORGE/engine> .venv\Scripts\python.exe -m pytest -rs      → 119 passed, 1 skipped (120 tests)  [2026-12-15, CUDA, branch รวม BT-04]
03-VISION-FORGE/engine> .venv\Scripts\python.exe -m pytest tests\test_forge_integration.py → 6 passed (CPU + CUDA)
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

### 3.1 GPU (2026-12-15)

การรันบน GPU ครั้งแรกพบว่า S33 (GPU → CPU) ไม่ผ่านสำหรับ Detection และ Segmentation ส่วน Classification ผ่าน ตรวจแล้วพบว่าสาเหตุคือ cuDNN ใช้ TF32 กับ convolution เป็นค่าเริ่มต้น (`torch.backends.cudnn.allow_tf32 = True`) ไม่ได้เกิดจาก artifact เพราะ weights ตรงกันทุกบิต

| Task | ต่างสูงสุด GPU (TF32) vs CPU | ต่างสูงสุด GPU (FP32) vs CPU |
|---|---|---|
| Classification | logits 2.4e-7 | 2.4e-7 |
| Detection | pred_logits 7.5e-5 · boxes 5.7e-6 | 4.8e-7 · 6.0e-8 |
| Instance Segmentation | pred_logits 6.6e-5 · masks 3.8e-4 | 4.8e-7 · 5.9e-7 |

S33 จึงเปลี่ยนมาเทียบในโหมด FP32 (ปิด TF32 เฉพาะตอนเทียบ) ด้วย tolerance ปกติ (`rtol=1e-5, atol=1e-6`) แทนเกณฑ์ `1e-4` เดิมที่ตั้งไว้โดยยังไม่มีหลักฐาน และผ่านทั้ง 3 task ส่วน S32 (export และ reload บน GPU เครื่องเดียวกัน) ผ่านตั้งแต่ครั้งแรก การเปิด TF32 ตอนใช้งานจริงเป็นการตั้งค่าของ Runtime ที่ทำให้ค่าดิบต่างได้ราว 1e-4 ไม่ได้เป็นปัญหาของ Native Model

### 3.2 โมเดลที่ train จาก Vision Forge (2026-12-15)

`tests/test_forge_integration.py` เรียก worker ตัวเดียวกับที่ Forge host ใช้ (`python -m biotensor_engine.cli train → export → predict` แยก process) กับ catalog จริง ได้แก่ `mobilenet_v3_large`, `fasterrcnn_mobilenet_v3_large_fpn` และ `maskrcnn_mobilenet_v3_large_fpn` (`pretrained: false`) ใช้ภาพสังเคราะห์ 8 ภาพขนาด 64×64 แบ่งเป็น 2 class และ train 1 epoch ทั้งบน CPU และ CUDA ผลคือ export report ผ่านทุก check, `best.pt` ไม่ถูกแก้ (sha256 เดิม) และ process ใหม่โหลดและ predict ได้ **6/6 PASSED** การทดสอบนี้ยืนยันความถูกต้องของ pipeline เท่านั้น ไม่ได้วัดความแม่นยำของโมเดล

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
| 32 | GPU Export and Reload | PASSED | RTX 5050 · CUDA 13.0 · 3 task (2026-12-15) |
| 33 | GPU-trained Model Reload on CPU | PASSED | เทียบแบบ FP32 (§3.1) + โมเดล Forge ที่ train บน CUDA แล้ว predict บน CPU (§3.2) |
| — | ขอ `cuda` บนเครื่องที่ไม่มี CUDA | PASSED (2026-12-13) | 4018 ไม่ fallback · บนเครื่องที่มี CUDA กรณีนี้ถูกข้าม |
| 34 | Vision Forge Training Output Integration | PASSED | `test_forge_integration.py` · `best.pt` จาก BT-04.05 ตรงกับ Checkpoint Contract (§3.2) |
| 35 | Vision Runtime Model Loading Integration | NOT RUN | ยังไม่มีโค้ด Runtime และตาม Architecture Runtime ไม่โหลด Native Model (โหลด ONNX หลัง BT-05.01.02) · การโหลดใน process ใหม่ของ Forge worker (`predict`) ผ่านแล้วใน §3.2 |
| 36 | Existing Model Loading Behavior | PASSED | คำสั่ง `predict` / `label` / `speed` ของ BT-04 โหลดผ่าน `load_native` · engine suite 119 passed |
| 37 | Existing Automated Tests | PASSED | contract validator + Forge project schema test |
| 38 | Existing Application Build | PASSED | Website build |

**สรุป (2026-12-15):** 120 tests · 119 passed · 0 failed · 1 skipped (กรณีไม่มี CUDA) · Scenario: 37 PASSED (3 แบบจำลอง), 0 FAILED, 1 NOT RUN (35), 0 BLOCKED

## 5. แยกสถานะ

| สถานะ | |
|---|---|
| Component Test | ✅ Passed |
| Native Model Export Test (โมเดลสังเคราะห์) | ✅ Passed |
| Vision Forge Integration | ✅ Passed (catalog จริง, ภาพสังเคราะห์, CPU + CUDA) |
| Production Validation | ⏳ Pending: ข้อมูลลูกค้าจริง, Python 3.11, CI job ของ engine |
