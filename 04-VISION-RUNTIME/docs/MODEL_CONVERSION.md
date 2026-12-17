# Model Conversion — ONNX / TensorRT / OpenVINO / TFLite / Hailo

**รหัสงาน:** BT-05.01.02–BT-05.01.11 · **วันที่:** 2026-12-16 · **โค้ด:** `03-VISION-FORGE/engine/biotensor_engine/export/` (Forge Engine ตาม Architecture เดียวกับ BT-05.01.01)

## 1. ภาพรวม

```text
Native export (BT-05.01.01, safetensors)
  → load_native (ตรวจ sha256)
  → trace เป็น ONNX FP32 (opset 17, TorchScript tracer)
  → backend: ONNX / OpenVINO / TensorRT / TFLite / Hailo  ×  FP32 / FP16 / INT8
  → ตรวจ: compatibility · เทียบกับ native · รันซ้ำ · weights ต้นฉบับไม่เปลี่ยน · ความแม่นยำหลังแปลง
  → ผ่านทุกข้อ: <native>/converted/<target>-<precision>[-<gpu>]/ (model + convert.json + convert_report.json)
    ไม่ผ่าน: ไม่เขียนอะไรเลย + error BT-ENG-41xx พร้อมรายงานว่าข้อไหนไม่ผ่าน
```

- ทำงานในเครื่องลูกค้าทั้งหมด ไม่มีการส่งโมเดลหรือภาพออกนอกเครื่อง (TFLite: ปิดการดาวน์โหลดของ onnx2tf ดู §6)
- เขียนลงโฟลเดอร์ staging ซ่อน แล้ว rename ทีเดียว ไม่เขียนทับของเดิม (`BT-ENG-4012`)
- เรียกจาก Vision Forge ผ่าน worker command `python -m biotensor_engine.cli targets | convert --request <json>`

## 2. รูปแบบที่รองรับ (ผลจริงบนเครื่องทดสอบ 2026-12-16)

โมเดลจริงจาก BT-04 (MobileNetV3 classification, Faster R-CNN detection, Mask R-CNN segmentation) ที่ train บนภาพสังเคราะห์ (**ข้อมูลตัวอย่าง ไม่ใช่ข้อมูลลูกค้า**) · ความแม่นยำวัดบน test split 12 ภาพ

| Target | Classification | Detection | Instance Segmentation | หมายเหตุ |
|---|---|---|---|---|
| ONNX (BT-05.01.02) | FP32 ✅ FP16 ✅ INT8 ✅ | FP32 ✅ FP16 ✅ INT8 ✅ | FP32 ✅ FP16 ✅ INT8 ⛔ ความแม่นยำตก 0.25 | รูปแบบกลางของ Runtime |
| OpenVINO (BT-05.01.04) | FP32 ✅ FP16 ✅ INT8 ✅ | FP32 ✅ FP16 ✅ INT8 ⛔ ตก 0.025 | FP32 ✅ FP16 ✅ INT8 ⛔ ตก 0.28 | OpenVINO 2026.5.1 · CPU plugin |
| TensorRT (BT-05.01.03) | FP32 ✅ FP16 ✅ INT8 ✅ (engine file) | FP32 ✅ FP16 ✅ ผ่าน TensorRT EP · INT8 ใช้ ONNX | FP32 ✅ FP16 ✅ ผ่าน TensorRT EP · INT8 ใช้ ONNX | Classification: engine TensorRT 11.5 · RTX 5050 (sm120) · R-CNN: ONNX Runtime TensorRT EP (TensorRT 10) ดู §5 |
| TFLite (BT-05.01.05) | FP32 ✅ FP16 ✅ INT8 ✅ | ⛔ onnx2tf แปลงไม่ได้ | ⛔ onnx2tf แปลงไม่ได้ | onnx2tf 1.28.8 · TensorFlow 2.22 |
| Hailo HEF (BT-05.01.06) | ⛔ BLOCKED | ⛔ BLOCKED | ⛔ BLOCKED | Hailo DFC มีเฉพาะ Linux + ต้องมีบัญชี Hailo · ใบอนุญาต L-02 ยังไม่ชัด |

⛔ ที่เป็น "ความแม่นยำตก" คือระบบ **ปฏิเสธถูกต้อง** (`BT-ENG-4107`) ไม่ใช่ bug: โมเดลนั้นไม่ควรใช้ INT8

## 3. Precision (BT-05.01.07) และ Quantization (BT-05.01.09)

| Precision | วิธี | เกณฑ์ผ่าน |
|---|---|---|
| FP32 | trace ตรง | ผลตัดสินใจตรงกับ native (§4) |
| FP16 | R-CNN: trace ส่วน backbone/heads เป็น half (`ExportableDetector(half=True)`) เพราะ float16 converter ของ ORT ทำให้ subgraph ของ `If` เสีย · โมเดลอื่น: ORT float16 converter (input/output ยังเป็น FP32) · OpenVINO: compress weights เป็น FP16 · TensorRT: strongly-typed network จาก ONNX FP16 | ความแม่นยำหลังแปลง (§4.2) |
| INT8 | ONNX Runtime static quantization แบบ QDQ, weights INT8 per-channel, MinMax calibration บนภาพ calibration ≥ 8 ภาพ · R-CNN: quantize เฉพาะ backbone (RPN/heads เสียความแม่นยำมากเกินไป — วัดแล้ว) · TensorRT: activation INT8 แบบ symmetric และ bias ไม่ quantize (TensorRT ไม่รับ uint8 / int32 bias) · TFLite: full-integer PTQ ด้วย representative dataset | ความแม่นยำหลังแปลง (§4.2) |

FP16 / INT8 **ต้องมีภาพทดสอบที่มี label** (`accuracy` ใน request) ไม่งั้นปฏิเสธ (`BT-ENG-4105`) เพราะวัดแล้วว่า FP16 ทำให้ detection ที่ score ต่ำสลับกันได้ (score ต่าง p95 = 0.28 ที่ proposal ต่ำ) จึงตัดสินที่ความแม่นยำ ไม่ใช่ความใกล้กับ FP32

## 4. การตรวจ

### 4.1 Export Compatibility Check (BT-05.01.10) — ชื่อ check ขึ้นต้น `compat.`

| Target | Checks |
|---|---|
| ONNX | ขนาด < 2 GiB protobuf · `onnx.checker` full_check · ไม่มี external data · ใช้เฉพาะ operator มาตรฐาน · opset · shape ของ input · โหลดได้บน ORT CPU provider |
| OpenVINO | shape ของ input · ชื่อ output ครบ · weights FP16 (อ่านจากไฟล์ IR) · มี FakeQuantize (INT8) · compile บน CPU plugin ได้ |
| TensorRT | deserialize ได้ · ชื่อ output ครบ · บันทึก compute capability (engine ใช้ได้เฉพาะ GPU รุ่นเดียวกัน + TensorRT major เดียวกัน) |
| TFLite | โหลดใน LiteRT interpreter ได้ · shape ของ input (NHWC) |

### 4.2 ความสอดคล้อง และ ความแม่นยำหลังแปลง (BT-05.01.11)

- **เทียบกับ native** บนภาพสุ่ม 4 ภาพ (seed 7 ต่างจากภาพที่ใช้ trace เพื่อจับกราฟที่แช่ค่าคงที่ไว้) + ภาพจริงถ้าส่งมา: classification = class ตรงกัน + probability ต่าง ≤ 1e-4 · detection = จับคู่ผลแบบหนึ่งต่อหนึ่ง (class + box ≤ 1e-5 normalized + score) และ mask IoU ≥ 0.99 · FP16/INT8 บันทึกค่าเหล่านี้เป็น `informational`
- **ค่า tolerance** มาจากการวัดบนโมเดล BT-04 ที่ train แล้ว: FP32 ONNX score ต่าง ≤ 6.4e-6, box ≤ 2.4e-6 → ตั้ง 1e-4 / 1e-5 เผื่อ hardware อื่น
- **รันซ้ำ** ต้องได้ผลเท่าเดิม (`repeat.*`)
- **weights ต้นฉบับไม่เปลี่ยน** (`native_weights_unchanged`)
- **ความแม่นยำหลังแปลง** (`accuracy_within_limit`): top-1 accuracy / mAP@0.5 / mask mAP@0.5 ของ native เทียบกับ converted บน test split ด้วยโค้ดประเมินผลของ Forge (`train/metrics.py`) · ตกได้ไม่เกิน `max_drop` = 0.01 (absolute) · ภาพต้องอยู่ในโฟลเดอร์โปรเจกต์

### 4.3 TF32

ทั้ง cuDNN (BT-05.01.01) และ TensorRT คำนวณ FP32 เป็น TF32 โดยปริยาย ซึ่งวัดได้ว่าทำให้ logits ต่าง 1.3e-3 และ mask เพี้ยน · engine FP32 ของ TensorRT จึงปิด TF32 (`BuilderFlag.TF32`)

## 5. Model Optimization (BT-05.01.08)

1. **Graph optimization (ONNX FP32):** ONNX Runtime ระดับ *basic* (constant folding, ตัด node ซ้ำ) บันทึกลงไฟล์ **เฉพาะเมื่อกราฟเล็กลง** และลบ opset ที่ไม่มี node ใช้ ผลจริง: Faster R-CNN 1597 → 559 nodes, Mask R-CNN 1971 → 764 nodes · MobileNetV3 ไม่ใช้ (ORT แตก HardSwish เป็น HardSigmoid+Mul ทำให้ node เพิ่ม) · FP16 ไม่ทำ (ORT CPU แทรก Cast 142 → 290 nodes ซึ่งทำให้ GPU ช้าลง) · ระดับ extended/all ผูกกับ hardware จึงให้ Runtime ทำตอนโหลด
2. **ตัวเลือกตาม target:** TensorRT builder (kernel tuning ต่อ GPU), OpenVINO compile ต่อ device
3. **วัดความเร็ว:** ทุก conversion บันทึก `performance` = median ของ 10 รอบ (batch 1) native PyTorch (CPU) เทียบกับ converted เป็นข้อมูลประกอบ ไม่ใช่เกณฑ์ผ่าน · ค่าบนเครื่องลูกค้าอาจต่างกัน

ตัวอย่างที่วัดได้ (ms ต่อภาพ, รันทีละงาน):

| โมเดล | Native PyTorch CPU | ONNX CPU | OpenVINO CPU | TensorRT GPU |
|---|---|---|---|---|
| MobileNetV3 FP32 | 22.0 | 1.45 | 3.02 | 2.10 (TFLite CPU 18.9) |
| MobileNetV3 FP16 | — | 1.76 | 3.58 | 1.45 |
| Faster R-CNN FP32 | 71.3 | 83.4 | 29.3 | 14.5 (TensorRT EP, 320×320) |
| Mask R-CNN FP32 | 156.6 | 156.7 | 141.1 | 21.5 (TensorRT EP, 320×320) |

### TensorRT กับ R-CNN: ใช้ TensorRT Execution Provider (2026-12-17)

ไฟล์ engine ของ TensorRT สร้างจาก R-CNN ไม่ได้ (ข้อ 1–2 ด้านล่าง) จึงใช้ทางเลือกที่ระบุไว้: **ONNX Runtime + TensorRT Execution Provider**

1. **Forge (engine):** `convert --target tensorrt` ของ detection / instance-segmentation ได้ variant `tensorrt-<fp32|fp16>-ep` เป็นไฟล์ `model.onnx` (graph เดียวกับ ONNX target) พร้อม `execution` ใน `convert.json`
   - ตรวจความถูกต้องของ graph กับ ONNX Runtime บน CPU (checker, operator, ผลตรงกับ native)
   - INT8 ของ R-CNN ให้ใช้ ONNX
   - Package: `format: tensorrt`, `target: ep`, path `models/tensorrt-fp32-ep.onnx`
2. **Runtime:** เลือกไฟล์นี้ก่อนเมื่อ TensorRT EP เริ่มได้จริงบนเครื่อง
   - ONNX Runtime สร้าง TensorRT engine สำหรับ GPU ของเครื่องนั้นตอนเปิดโมเดลครั้งแรก แล้วเก็บ cache ที่ `%LOCALAPPDATA%\BIOTENSOR\Vision Runtime\tensorrt-cache` (หรือ `BT_RUNTIME_TRT_CACHE`)
   - `RoiAlign`, `NonMaxSuppression` และ `NonZero` รันบน CUDA ภายใน session เดียวกัน (`trt_op_types_to_exclude`) จึงไม่ต้องใช้ plugin `nvinfer_vc_plugin`
   - ถ้า TensorRT เริ่มไม่ได้ จะตกไปใช้ไฟล์ ONNX ใน package อัตโนมัติ
3. **ต้องมี:** onnxruntime-gpu 1.32 + TensorRT 10 (`tensorrt-cu13-libs==10.16.1.11` จาก pypi.nvidia.com) ซึ่ง GPU pack ของ Runtime Player ติดตั้งให้ (ไม่บังคับ: ดาวน์โหลดไม่ได้หรือเริ่มไม่ได้ GPU pack ยังใช้ CUDA ได้)
4. **ผลจริง (RTX 5050, โมเดลน้ำหนักสุ่ม = ข้อมูลตัวอย่าง, ภาพ 640×480, export → package → Runtime):**

| | CPU (ONNX) | TensorRT EP | เปิดครั้งแรก (สร้าง engine) | เปิดครั้งถัดไป (cache) |
|---|---|---|---|---|
| Faster R-CNN | 2,460 ms | 35–40 ms | ~2.5 นาที | 5–8 วินาที |
| Mask R-CNN | 9,431 ms | 49–70 ms | ~3 นาที | ~8 วินาที |

Runtime Player ให้เวลาเปิดโมเดล 15 นาที และ Runtime สร้าง engine ให้เสร็จตั้งแต่ตอนเปิด ภาพแรกจึงไม่ต้องรอ

### ประวัติ: TensorRT engine ไฟล์กับ R-CNN (BLOCKED)

1. ONNX parser ของ TensorRT 11.5 นำเข้า `RoiAlign` ผ่าน `nvinfer_vc_plugin_11.dll` ซึ่ง**ไม่มีใน pip package** (`tensorrt-cu13`) ต้องใช้ TensorRT SDK เต็มจาก NVIDIA (ต้องมีบัญชี NVIDIA)
2. ทดลองเขียน RoiAlign ด้วย GridSample + AveragePool (ผลตรงกับ torchvision < 1e-4) parser ผ่าน แต่ builder ปฏิเสธต่อ: *"Data-dependent shapes are only allowed in the top-level scope"* — post-processing ของ torchvision R-CNN มี shape ที่ขึ้นกับข้อมูลอยู่ใน subgraph ของ `If` ต้องเขียน post-processing ใหม่ทั้งชุด จึงถอยการแก้ข้อ 1 ออก (ไม่เก็บโค้ดที่ใช้ไม่ได้)

ทางที่เลือก: TensorRT Execution Provider (หัวข้อด้านบน)

## 6. TFLite กับ onnx2tf — การป้องกันที่เพิ่ม

onnx2tf ดาวน์โหลดไฟล์ภาพตัวอย่าง (NumPy pickle) จาก GitHub ระหว่างแปลง และก่อนหน้านั้นจะเปิดไฟล์ชื่อเดียวกันจากโฟลเดอร์ปัจจุบันถ้ามี · engine แทนฟังก์ชันนั้นด้วยภาพสุ่มในเครื่อง และ**ปิด `requests` ระหว่างแปลง** (`_NoNetwork`) จึงไม่มีการออกเน็ตและไม่โหลด pickle

## 7. ไฟล์ผลลัพธ์

`<native>/converted/<variant>/`: ไฟล์โมเดล (`model.onnx` / `model.xml`+`model.bin` / `model.engine` / `model.tflite`) · `convert.json` (target, precision, hardware, files + sha256, input, input_name, outputs, batch, classes, source_native, toolchain, optimization, quantization) · `convert_report.json` (checks, accuracy, performance, environment)

## 8. Error codes

| Code | ความหมาย |
|---|---|
| BT-ENG-4101 | target / precision ไม่รองรับ |
| BT-ENG-4102 | ไม่ได้ติดตั้ง toolchain (บอกคำสั่งติดตั้ง) |
| BT-ENG-4103 | แปลงไม่สำเร็จ / รันโมเดลที่แปลงไม่ได้ |
| BT-ENG-4104 | toolchain ไม่รับโมเดลนี้ / compatibility ไม่ผ่าน |
| BT-ENG-4105 | ภาพ calibration / ภาพทดสอบไม่ครบหรือไม่ถูกต้อง |
| BT-ENG-4106 | ผลไม่สอดคล้องกับ native |
| BT-ENG-4107 | ความแม่นยำตกเกิน `max_drop` |
| BT-ENG-4108 / 4109 | package ไม่ถูกต้อง / ลายเซ็นไม่ถูกต้อง (ดู [MODEL_PACKAGE.md](MODEL_PACKAGE.md)) |
