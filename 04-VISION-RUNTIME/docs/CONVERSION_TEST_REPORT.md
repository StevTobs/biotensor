# Test Report — Model Deployment (BT-05.01.02–BT-05.01.19)

**วันที่:** 2026-12-16 · **Branch:** `bt-05.01.02-export-onnx` · **ผู้ทดสอบ:** AI agent (รอคนตรวจทาน)

## 1. Environment

| | |
|---|---|
| OS | Windows 11 Home 10.0.26300 |
| GPU | NVIDIA GeForce RTX 5050 Laptop (sm120), CUDA 13.0 |
| Engine | Python 3.12 venv · torch 2.14.0+cu130 · onnx · onnxruntime 1.32 · openvino 2026.5.1 · tensorrt-cu13 11.5.0.63 · tensorflow 2.22.0 · onnx2tf 1.28.8 · ai-edge-litert 2.4.1 |
| Runtime | Python 3.11.9 · onnxruntime 1.32 · openvino 2026.5.1 · fastapi 0.141 · ไม่มี PyTorch |
| ข้อมูลทดสอบ | ภาพสังเคราะห์ที่สร้างในเทสต์ (**ข้อมูลตัวอย่าง ไม่ใช่ข้อมูลลูกค้า**) |

## 2. คำสั่งที่รัน

```powershell
# Engine (Vision Forge) — ทั้งชุด
cd 03-VISION-FORGE\engine;  .venv\Scripts\python.exe -m pytest -q          # 147 passed, 1 skipped (กรณี "ไม่มี CUDA" บนเครื่องที่มี GPU)
.venv\Scripts\python.exe -m ruff check .                                     # All checks passed
# Runtime
cd 04-VISION-RUNTIME\runtime; .venv\Scripts\python.exe -m pytest -q          # 33 passed
# Shared package SDK + contracts
cd 07-SHARED\shared-sdk\btpkg; python -m pytest -q tests                     # 29 passed
python 07-SHARED\api-contracts\tools\validate_contracts.py                   # OK: 0 problem(s)
# Forge host (ติดตั้ง wheel ของ engine + package SDK)
cd 03-VISION-FORGE\host; .venv\Scripts\python.exe -m pytest -q tests\test_ai_setup.py   # 15 passed
```

นอกจากนี้รันสคริปต์ทดสอบกับโมเดลจริงของ BT-04 (train → native export → convert ทุก target × precision บน test split 12 ภาพ) และ E2E (engine CLI `package` → runtime CLI `info` / `run`)

## 3. ผลการแปลงกับโมเดลจริงของ BT-04

ดูตารางเต็มใน [MODEL_CONVERSION.md §2](MODEL_CONVERSION.md) สรุป:

| Target | Classification (MobileNetV3) | Detection (Faster R-CNN) | Segmentation (Mask R-CNN) |
|---|---|---|---|
| ONNX | FP32 / FP16 / INT8 PASSED | FP32 / FP16 / INT8 PASSED (mAP50 0.598 → INT8 0.606) | FP32 / FP16 PASSED · INT8 ถูกปฏิเสธ 4107 (ตก 0.25) |
| OpenVINO | FP32 / FP16 / INT8 PASSED | FP32 / FP16 PASSED · INT8 ถูกปฏิเสธ 4107 (ตก 0.025) | FP32 / FP16 PASSED · INT8 ถูกปฏิเสธ 4107 (ตก 0.28) |
| TensorRT | FP32 / FP16 / INT8 PASSED | BLOCKED (RoiAlign plugin / data-dependent shapes) | BLOCKED |
| TFLite | FP32 / FP16 / INT8 PASSED (FP32 diff 3.2e-6) | FAILED 4103 (onnx2tf แปลงไม่ได้) | FAILED 4103 |
| Hailo HEF | BLOCKED (DFC Linux-only, L-02) | BLOCKED | BLOCKED |

**E2E Runtime:** ผลของ Runtime ตรงกับ `predict` ของ engine 12/12 ภาพทุก task · score ต่างสูงสุด 1.3e-5 (cls), 3.0e-6 (det), 9.5e-7 (seg) · box ≤ 0.1 px

## 4. Scenario

| # | Scenario | ผล | หลักฐาน |
|---|---|---|---|
| 1 | Export ONNX ทั้ง 3 task, FP32/FP16/INT8 | PASSED | `test_convert.py`, โมเดลจริง §3 |
| 2 | INT8 ที่ความแม่นยำตกเกินถูกปฏิเสธ ไม่สร้างไฟล์ | PASSED | `test_convert.py` (4107), โมเดลจริง |
| 3 | Compatibility check ก่อนแปลง (op, shape, ขนาด, toolchain) | PASSED | `test_convert.py` (`compat.*`) |
| 4 | Graph optimization ใช้เมื่อเล็กลงเท่านั้น และปิดได้ | PASSED | `test_optimization_can_be_turned_off` |
| 5 | Loop-free mask paste ตรงกับ torchvision | PASSED | `test_loop_free_mask_paste_matches_torchvision` (< 1e-4, 50 กรณี) |
| 6 | OpenVINO FP32/FP16/INT8 | PASSED | โมเดลจริง §3 |
| 7 | TensorRT classification FP32/FP16/INT8 | PASSED | โมเดลจริง §3 |
| 8 | TensorRT detection / segmentation | BLOCKED | ต้องใช้ TensorRT SDK เต็ม + เขียน post-processing ใหม่ |
| 9 | TFLite classification | PASSED | โมเดลจริง §3 |
| 10 | TFLite detection / segmentation | FAILED | onnx2tf ไม่รองรับ graph ของ R-CNN |
| 11 | onnx2tf ไม่ออกเน็ต / ไม่โหลด pickle | PASSED | `test_tflite_conversion_cannot_reach_the_network` + การแปลงจริง |
| 12 | Hailo HEF | BLOCKED | DFC มีเฉพาะ Linux, ใบอนุญาต L-02 |
| 13 | Package: สร้าง / เปิด / metadata / class mapping | PASSED | `test_package.py`, btpkg tests |
| 14 | Package: path traversal, zip bomb, ไฟล์เกิน, symlink, hash ผิด | PASSED | btpkg tests |
| 15 | ลายเซ็น Ed25519: ถูก / ผิด / key ไม่น่าเชื่อถือ / ไม่เซ็นแต่บังคับ | PASSED | btpkg tests, `test_package.py` (CLI verify) |
| 16 | Python example รันจาก package จริง | PASSED | `test_package.py`, E2E |
| 17 | REST example กับ Runtime Pro (มี / ไม่มี key) | PASSED | `test_api.py::test_rest_example_against_running_server`, `test_api_key_required` |
| 18 | Runtime Free: ไม่ต้อง activate, 1 โมเดล, input ภาพ/โฟลเดอร์/วิดีโอ | PASSED | `test_runtime.py` |
| 19 | Runtime Free ปฏิเสธ package ที่ต้องการ Pro | PASSED | `test_runtime.py` (0204) |
| 20 | Runtime Pro: หลายโมเดล, API, streams, API key | PASSED | `test_api.py` |
| 21 | License Server ล่ม → ตกเป็น Free | PASSED | `test_runtime.py` |
| 22 | Runtime เลือกไฟล์ตามเครื่อง และ fallback | PASSED | `test_runtime.py` |
| 23 | ปิดโมเดลแล้วไม่มีไฟล์ค้าง (ONNX / OpenVINO, Windows lock) | PASSED | `test_runtime.py` |
| 24 | Runtime OpenVINO / TensorRT กับ package จริงจาก engine | NOT RUN | ทดสอบใน engine แล้ว แต่ E2E ผ่าน Runtime ใช้ ONNX เท่านั้น |
| 25 | Runtime TFLite runner | NOT RUN | ไม่ได้ติดตั้ง LiteRT ใน runtime venv |
| 26 | Raspberry Pi / Linux / Hailo device | NOT RUN | ไม่มีฮาร์ดแวร์ |

## 5. สรุปตามรหัสงาน

| รหัส | ผล |
|---|---|
| 02 ONNX, 04 OpenVINO, 07 Precision, 08 Optimization, 09 Quantization, 10 Compatibility Check, 11 ความแม่นยำหลังแปลง, 12 Metadata, 13 Class Mapping, 14 Package, 15 Python Example, 16 REST Example, 17 Integrity, 18 Runtime Free, 19 Runtime Pro | PASSED |
| 03 TensorRT | **PARTIAL** — classification เท่านั้น |
| 05 TFLite | **PARTIAL** — classification เท่านั้น |
| 06 Hailo HEF | **BLOCKED** |
