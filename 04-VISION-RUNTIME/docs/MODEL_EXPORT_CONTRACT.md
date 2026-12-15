# Model Export Contract (Native)

**รหัสงาน:** BT-05.01.01 · **ฉบับ:** 0.1 (2026-12-13) · Python API ของ `biotensor_engine.export`

## 1. Input: Training Checkpoint

BT-04.05 เขียน `runs/<n>/best.pt` เป็น dict ที่มี `format: "biotensor-checkpoint"` และ `model_state` (tensor บน CPU) ซึ่งตรงกับรูปแบบด้านล่าง ทดสอบร่วมกันแล้วเมื่อ 2026-12-15 (`tests/test_forge_integration.py`)

| รูปแบบ | การตรวจ |
|---|---|
| PyTorch zip (`torch.save`) ที่เป็น `state_dict` ตรงๆ หรือ dict ที่มี `model_state` | อ่านด้วย `torch.load(weights_only=True)` · key อื่นที่อ่านได้: `format`, `framework`, `framework_version`, `epoch` |
| safetensors | อ่านด้วย `safetensors.torch.load_file` |
| pickle ดิบ (ไม่ใช่ zip) | **ปฏิเสธ** |

ข้อกำหนดสำหรับ Training Pipeline: ค่าใน checkpoint ต้องเป็น tensor, dict, list, str, int, float เท่านั้น (เช่น ต้องเก็บ `str(torch.__version__)` ไม่ใช่ `torch.__version__` ซึ่งเป็น object) ไม่เช่นนั้นจะถูกปฏิเสธด้วย `BT-ENG-4003`

## 2. API

```python
from biotensor_engine.export import ExportRequest, ExportOptions, export_native, load_native

result = export_native(
    ExportRequest(
        checkpoint=Path("..."), output_dir=Path("..."), name="defect-v1",
        framework="pytorch", task="detection",
        architecture="<registry name>", architecture_config={"num_classes": 3, ...},
        input={...},            # เหมือน `input` ใน model-package.schema.json
        classes=[{"id": 0, "name": "good"}, ...],
        device="cpu",           # หรือ "cuda", "cuda:0"
    ),
    registry,                   # ArchitectureRegistry (Production registry = BT-04)
    ExportOptions(),            # ค่าเริ่มต้นตามตารางด้านล่าง
)
result.artifact_dir, result.report

native = load_native(result.artifact_dir, registry, device="cpu")   # native.model (eval), native.descriptor
```

| ExportOptions | ค่าเริ่มต้น | หมายเหตุ |
|---|---|---|
| `max_checkpoint_bytes` / `max_artifact_bytes` | 4 GiB | ป้องกันการใช้ RAM / ดิสก์เกิน |
| `reference_inputs` | `None` → ภาพสุ่ม uint8 (seed 0) ผ่าน normalize ของโมเดล | ส่ง tensor ที่ preprocess แล้วเองได้ |
| `reference_batch`, `seed` | 2, 0 | |
| `score_threshold` | 0.25 | ใช้คัด detection ก่อนเปรียบเทียบ |
| `tolerance` | `Tolerance()` | ดู Spec §5 |

**Model output contract** (`forward()` ต้องคืน dict):

| Task | Key |
|---|---|
| classification | `logits` [B, C] |
| detection | `pred_logits` [B, Q, C+1] (ตัวสุดท้าย = no-object), `pred_boxes` [B, Q, 4] cxcywh normalized |
| instance-segmentation | detection + `pred_masks` [B, Q, H, W] (logit) |

## 3. Output

- สำเร็จ: คืน `ExportResult` หลัง reload และเปรียบเทียบผ่านแล้วเท่านั้น
- ล้มเหลว: raise `EngineError` (`code`, `message` ที่ไม่มี path เต็ม) · กรณีผลไม่ตรง (`4017`) มี `error.report` ให้ดู · ไม่มีไฟล์ค้าง

## 4. Error Codes

| รหัส | ความหมาย |
|---|---|
| BT-ENG-4001 | ไม่พบ checkpoint |
| BT-ENG-4002 | checkpoint เสีย ว่าง ไม่ครบ หรือไม่ใช่รูปแบบที่รองรับ |
| BT-ENG-4003 | checkpoint มีข้อมูลที่ไม่ใช่ tensor ล้วน (อาจเป็นอันตราย) — ไม่โหลด |
| BT-ENG-4004 | framework / รูปแบบ artifact ไม่รองรับ |
| BT-ENG-4005 | architecture ไม่อยู่ใน registry หรือ output ไม่ตรงกับ task |
| BT-ENG-4006 | task ไม่รองรับ หรือไม่ตรงกับ architecture |
| BT-ENG-4007 | weights ไม่ตรงกับ architecture หรือมี NaN / Inf |
| BT-ENG-4008 | config ไม่ครบ / ไม่ถูกต้อง (input, classes, num_classes, device) |
| BT-ENG-4009 | ไฟล์ใหญ่เกินขีดจำกัด |
| BT-ENG-4010 | รุ่น format หรือ PyTorch ไม่เข้ากัน |
| BT-ENG-4011 | โฟลเดอร์ปลายทางหรือชื่อไม่ถูกต้อง |
| BT-ENG-4012 | มีชื่อนี้อยู่แล้ว (ไม่เขียนทับ) |
| BT-ENG-4013 | พื้นที่ดิสก์ไม่พอ |
| BT-ENG-4014 | ไม่มีสิทธิ์เขียน |
| BT-ENG-4015 | เขียนไฟล์ล้มเหลว |
| BT-ENG-4016 | โหลด artifact กลับไม่ได้ |
| BT-ENG-4017 | ผลก่อน / หลัง export ไม่ตรงกัน |
| BT-ENG-4018 | device ที่ขอไม่มีในเครื่อง |
| BT-ENG-4019 | artifact เสียหาย / ถูกแก้ (hash ไม่ตรง, JSON เสีย, ชื่อไฟล์ผิด) |

ยังไม่ได้ลงทะเบียนใน `07-SHARED/api-contracts/error-codes.json` (ไฟล์ยังไม่มี)

## 5. สำหรับ BT-05.01.02 (ONNX) และ Runtime

- ONNX export ควรรับ Native artifact (`load_native`) เป็นต้นทาง และใช้ `compare_outputs` ตัวเดียวกันตรวจผล
- Runtime decoder (softmax / detr-boxes / detr-boxes-masks) ต้องใช้นิยามเดียวกับ `consistency.postprocess`
