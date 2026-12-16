# BT-05 Vision Runtime — Development Progress

| รหัส | งาน | สถานะ | หมายเหตุ |
|---|---|---|---|
| BT-05.01.01 | Export Native Model | ✅ ติ๊กแล้ว (เจ้าของโครงการอนุมัติ 2026-12-15) | โค้ดอยู่ใน Forge Engine ([spec](NATIVE_MODEL_EXPORT_SPEC.md), [ผลทดสอบ](NATIVE_MODEL_TEST_REPORT.md)) · ทดสอบร่วมกับ BT-04 และ GPU แล้ว |
| BT-05.01.02 | Export ONNX | ✅ | 3 task × FP32/FP16/INT8 |
| BT-05.01.03 | Export TensorRT | 🟡 บางส่วน | classification ผ่าน · R-CNN BLOCKED |
| BT-05.01.04 | Export OpenVINO | ✅ | 3 task |
| BT-05.01.05 | Export TFLite | 🟡 บางส่วน | classification ผ่าน · R-CNN onnx2tf แปลงไม่ได้ |
| BT-05.01.06 | Hailo HEF | ⛔ BLOCKED | DFC Linux-only · L-02 |
| BT-05.01.07 | FP32/FP16/INT8 | ✅ |  |
| BT-05.01.08 | Model Optimization | ✅ |  |
| BT-05.01.09 | Quantization | ✅ | INT8 ที่ความแม่นยำตกถูกปฏิเสธ |
| BT-05.01.10 | Export Compatibility Check | ✅ |  |
| BT-05.01.11 | ทดสอบความแม่นยำหลังแปลง | ✅ |  |
| BT-05.01.12 | Model Metadata | ✅ | [MODEL_PACKAGE.md](MODEL_PACKAGE.md) |
| BT-05.01.13 | Class Mapping | ✅ |  |
| BT-05.01.14 | Deployment Package | ✅ |  |
| BT-05.01.15 | Python Example | ✅ |  |
| BT-05.01.16 | REST API Example | ✅ |  |
| BT-05.01.17 | Model Integrity Verification | ✅ | Ed25519 + sha256 |
| BT-05.01.18 | Runtime Free | ✅ | [VISION_RUNTIME.md](VISION_RUNTIME.md) |
| BT-05.01.19 | Runtime Pro | ✅ |  |

## งานค้างจาก BT-05.01.01

1. ~~ทดสอบกับ checkpoint จาก Training Engine จริง (BT-04)~~ เสร็จ 2026-12-15
2. ~~ทดสอบบน GPU (scenario 32–33)~~ เสร็จ 2026-12-15
3. รันบน Python 3.11 ตามมาตรฐาน และเพิ่ม CI job ของ engine (`.github/workflows/ci.yml`)
4. ลงทะเบียน `BT-ENG-40xx` ใน `07-SHARED/api-contracts/error-codes.json`
5. BT-04 Crash Recovery: ลบโฟลเดอร์ `.<name>.export-*` ที่ค้างจาก process ที่ถูก kill

## งานค้างจาก BT-05.01.02–19 ([ผลทดสอบ](CONVERSION_TEST_REPORT.md))

1. TensorRT สำหรับ R-CNN: ต้องตัดสินใจ — ใช้ ONNX Runtime TensorRT/CUDA EP ใน Runtime หรือเปลี่ยนสถาปัตยกรรม detection (BT-04)
2. TFLite สำหรับ R-CNN: onnx2tf ไม่รองรับ · ต้องเลือกสถาปัตยกรรมที่เหมาะกับ edge
3. Hailo HEF: ต้องมีเครื่อง Linux + Hailo DFC และเคลียร์ใบอนุญาต L-02
4. ลงทะเบียน `BT-ENG-41xx` และ `BT-RUN-*` ใน `07-SHARED/api-contracts/error-codes.json` — ไฟล์นี้ตอนนี้ผูกกับ License Server แบบเท่ากันทุกตัว (`test_contracts.py`) ต้องแยกโครงสร้างก่อน
5. Runtime venv มีทั้ง `onnxruntime` และ `onnxruntime-gpu` (ชื่อ module ชน) — ตัวติดตั้ง (BT-06) ต้องเลือกอย่างใดอย่างหนึ่ง
6. ทดสอบ Runtime กับ package OpenVINO / TensorRT / TFLite จริง และบน Linux / Raspberry Pi
7. `provenance` เริ่มต้นระบุ torchvision ทุกสถาปัตยกรรม — ต้องดึงจาก catalog เมื่อมีสถาปัตยกรรมอื่น
8. D-06 (commercial use) / D-10 ยังไม่ตัดสิน
