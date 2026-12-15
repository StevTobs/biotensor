# Native Model Export — Specification

**รหัสงาน:** BT-05.01.01 · **ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** READY FOR REVIEW (ปรับปรุง 2026-12-15)
**โค้ด:** [`03-VISION-FORGE/engine/biotensor_engine/export/`](../../03-VISION-FORGE/engine/biotensor_engine/export/)

## 1. ขอบเขตความรับผิดชอบ (Architecture Impact)

| เรื่อง | ข้อสรุป | ที่มา |
|---|---|---|
| ตำแหน่งโค้ด | **Forge AI Engine** (`biotensor_engine/export/`) ไม่ใช่ Runtime | [AI_ENGINE_ARCHITECTURE.md](../../00-MASTER/architecture/AI_ENGINE_ARCHITECTURE.md) §1 กำหนด `export/` ไว้ใน Engine · เจ้าของโครงการอนุมัติ 2026-12-13 |
| Runtime | ไม่โหลด Native Model และไม่มี PyTorch · โหลดเฉพาะ ONNX / engine formats ใน `.btpkg` | [THREAT_MODEL.md](../../00-MASTER/architecture/THREAT_MODEL.md) T3, [RUNTIME_ARCHITECTURE.md](../../00-MASTER/architecture/RUNTIME_ARCHITECTURE.md) |
| Export Engine ซ้ำ | ไม่มี · BT-05.01.02–06 (ONNX ฯลฯ) ต้องใช้โมดูลนี้เป็นต้นทาง | |
| เอกสาร | อยู่ใน `04-VISION-RUNTIME/docs/` ตามรหัสงานใน Checklist (หมวด Model Deployment อยู่ใต้ BT-05) | |

ผลกระทบ: ไม่ได้แก้ระบบอื่น · ไม่แก้ `07-SHARED` (Native artifact ไม่ใช่ส่วนหนึ่งของ `.btpkg` เพราะ `models[].format` ไม่มี native ตั้งใจไว้เช่นนั้น)

## 2. Framework และรูปแบบไฟล์

- **Framework:** PyTorch (ตาม AI Engine Architecture) · ทดสอบกับ torch 2.14.0+cpu
- **Native artifact:** `safetensors` (Apache-2.0) เก็บเฉพาะ tensor ไม่มี pickle จึงไม่มีทางรันโค้ดตอนโหลด · เลือกแทน `torch.save` เพราะ artifact จะถูกส่งต่อออกนอกเครื่อง Training (เจ้าของโครงการอนุมัติ 2026-12-13)
- ไม่ใช้ Ultralytics / TensorFlow / Keras

## 3. โครงสร้าง Artifact (`biotensor-native` 1.0)

```text
<name>/
├── model.safetensors    # state_dict ของโมเดล (parameters + buffers เช่น BatchNorm running stats) dtype เดิม
├── native.json          # ข้อมูลขั้นต่ำสำหรับโหลดกลับ
└── export_report.json   # Export Validation Report
```

`native.json`:

| ฟิลด์ | ความหมาย |
|---|---|
| `format` = `biotensor-native`, `format_version` = `1.0` | major ไม่ตรง = ปฏิเสธ (`BT-ENG-4010`), minor ใหม่กว่า = ยอมรับ |
| `framework` = `pytorch`, `framework_version` | major ของ PyTorch ไม่ตรงกับที่ติดตั้ง = ปฏิเสธ |
| `task` | `classification` / `detection` / `instance-segmentation` (ชื่อเดียวกับ model-package schema) |
| `architecture.name`, `architecture.config` | ชื่อใน Architecture Registry + ค่า JSON ล้วน (ต้องมี `num_classes`) |
| `input` | กฎเดียวกับ `input` ใน model-package schema (ขนาด, ช่องสี, layout, resize, normalize) |
| `classes` | `[{id, name}]` id ต้องเป็น 0..n-1 ตรงกับ index ผลลัพธ์ของโมเดล |
| `weights` | `file` (ต้องเป็น `model.safetensors`), `sha256`, `bytes`, `tensors` |
| `created_at`, `created_by` | เวลา UTC และรุ่น Engine |

ยังไม่ใช่ Model Metadata / Class Mapping / Deployment Package ฉบับเต็ม (BT-05.01.13–15)

## 4. Pipeline

```text
ตรวจ request (framework, architecture, task, classes, input, device, ชื่อ, โฟลเดอร์ปลายทาง)
→ อ่าน checkpoint แบบ weights-only (เลือกตัวอ่านจาก magic bytes ไม่ใช่นามสกุล)
→ สร้างโมเดลจาก Registry + load_state_dict(strict) + eval()
→ ตรวจขนาดและพื้นที่ดิสก์ → inference อ้างอิงบนโมเดลต้นฉบับ
→ เขียนลงโฟลเดอร์ staging ซ่อน (.<name>.export-*) ในโฟลเดอร์ปลายทาง
→ load_native() จากดิสก์ → ตรวจ weights ตรงกับ checkpoint ทุกบิต
→ inference ซ้ำ 2 รอบ → เปรียบเทียบกับต้นฉบับ และรอบ 1 กับรอบ 2
→ ตรวจ checkpoint ไม่เปลี่ยน → เขียน report → rename เป็น <name> (ครั้งเดียว)
```

ล้มเหลวที่ขั้นใดก็ตาม (รวม KeyboardInterrupt) โฟลเดอร์ staging ถูกลบ และไม่มี `<name>` เกิดขึ้น

## 5. Inference Consistency และ Tolerance

| สิ่งที่เทียบ | เกณฑ์ |
|---|---|
| Weights หลัง reload กับ checkpoint | เท่ากันทุกบิต และ dtype เดียวกัน |
| ชุด key และ shape ของ output | ตรงกันทุกตัว |
| Raw output, probability, confidence, score | `allclose(rtol=1e-5, atol=1e-6)` |
| Class ที่ทำนาย, จำนวน detection, class ของ detection | ตรงกันทุกตัว |
| Bounding box (normalized) | `atol=1e-5` |
| Mask (sigmoid > 0.5) | IoU ต่ำสุด ≥ 0.999 และ mask probability `allclose` |

**เหตุผล:** weights ตรงกันทุกบิต ความต่างที่เหลือมาจากลำดับการคำนวณของ kernel (จำนวน thread / อุปกรณ์) เท่านั้น ซึ่งสำหรับ float32 อยู่ในระดับไม่กี่ ULP (eps ≈ 1.2e-7) เกณฑ์ที่ตั้งกว้างกว่านั้นราว 100 เท่า แต่ยังแคบเกินกว่าจะเปลี่ยนการตัดสินใจของโมเดล (box 1e-5 = 0.0064 px ที่ 640 px) ผลวัดจริงบน CPU: ต่างกัน **0.0** ทุกค่า Mask IoU **1.0** · การเทียบข้ามอุปกรณ์ (GPU → CPU) ใช้เกณฑ์เดียวกันในโหมด FP32 วัดได้ต่างสูงสุด 5.9e-7 ถ้าเปิด TF32 (ค่าเริ่มต้นของ cuDNN) ค่าดิบจะต่างได้ถึง 3.8e-4 จึงไม่ใช้ TF32 ในการเทียบ (ดู Test Report §3.1)

การทดสอบนี้ยืนยันว่า Native Model ทำงานเหมือนต้นฉบับ ไม่ได้รับรองความแม่นยำของโมเดลกับข้อมูลจริง

## 6. Hardware

- ระบุ device ชัดเจน: `cpu`, `cuda`, `cuda:<n>` · ขอ GPU แต่ไม่มี = error `BT-ENG-4018` ไม่ fallback เงียบ
- Artifact เก็บ tensor บน CPU เสมอ จึงไม่ผูกกับ GPU ที่ใช้ Training
- ทดสอบแล้ว: CPU (Intel, Windows 11) · GPU: NVIDIA RTX 5050 Laptop, CUDA 13.0 (export / reload บน GPU และ GPU → CPU) · ยังไม่ได้ทดสอบ: Linux, GPU รุ่นอื่น

## 7. License และ Data Ownership

- Native Export เปิดทุก Edition (FEATURE_MATRIX §2.7) และไม่มี entitlement key แยก จึงไม่ตรวจ License ในโมดูลนี้ การตรวจสิทธิ์ / สถานะหมดอายุ (D-03) ทำที่ RPC `export.run` ใน BT-04
- ไม่มี DRM / encryption · ทำงานในเครื่องทั้งหมด ไม่มีโค้ดเครือข่าย
- โมเดลทดสอบสร้างขึ้นเอง ไม่ใช้น้ำหนัก pretrained ของบุคคลที่สาม
