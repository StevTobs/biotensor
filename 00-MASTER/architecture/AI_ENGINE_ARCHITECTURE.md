# AI Engine Architecture

**รหัสงาน:** BT-01.03.11 · **ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** ร่าง รออนุมัติ
**อ้างอิง:** [TECH_STACK.md](TECH_STACK.md), [AI_LICENSE_REVIEW.md](../AI_LICENSE_REVIEW.md)

## 1. โครงสร้าง

```text
Forge UI (Electron) ──spawn──▶ biotensor-engine (Python process)
        ▲   stdin/stdout: JSON-RPC 2.0 (1 ข้อความต่อบรรทัด)      stderr: log (JSON lines)
        │
biotensor_engine/
├── rpc/            # dispatcher, schema ของ request, การยกเลิกงาน
├── jobs/           # Job queue (1 GPU job พร้อมกัน), checkpoint, resume
├── hardware/       # ตรวจ CPU / RAM / GPU / VRAM / CUDA, แนะนำ batch / image size
├── data/           # import, ตรวจภาพเสีย / ซ้ำ, แบ่งชุดตาม session, augmentation, ตัวแปลง YOLO / COCO / VOC
├── models/         # Model Registry + adapter ต่อสถาปัตยกรรม (classification / detection / segmentation)
├── train/          # training loop (PyTorch), early stopping, OOM handling
├── evaluate/       # metric, confusion matrix, PR curve, รายงาน
├── export/         # ONNX → OpenVINO / TensorRT / TFLite, ตรวจความแม่นยำหลังแปลง, สร้าง .btpkg
├── licensing/      # อ่าน Lease (ตรวจลายเซ็นด้วย shared-sdk) → entitlements
└── project/        # SQLite + ไฟล์ (ดู DATABASE_SCHEMA.md)
```

## 2. Model Registry และ Adapter

- โมเดลที่ใช้ได้ทั้งหมดอยู่ใน registry (ไฟล์ JSON ที่ build มากับแอป) ระบุ: ชื่อ, งาน, ขนาด, ใบอนุญาต, แหล่งน้ำหนัก, sha256, Edition ที่เปิดใช้
- **โมเดลที่ไม่มีใน registry หรือใบอนุญาตไม่ผ่าน (🔴) ใช้ไม่ได้** ชุดเริ่มต้นตามข้อสรุปใน AI License Review: torchvision / timm (เฉพาะที่ตรวจแล้ว), RF-DETR (N–L), D-FINE / RT-DETR, RF-DETR Seg, SAM 2 (AI-assisted annotation)
- Adapter มี interface เดียว: `build(config)`, `train_step`, `predict`, `export_onnx`, `decoder` เพื่อให้ UI, Evaluation และ Export ไม่ขึ้นกับสถาปัตยกรรมโมเดล
- ไฟล์น้ำหนักตั้งต้นติดมากับตัวติดตั้ง หรือดาวน์โหลดจาก Server ของ BIOTENSOR พร้อมตรวจ sha256 (ไม่ดึงจาก hub ภายนอกตอนใช้งาน)

## 3. RPC Methods (รุ่นแรก)

| Method | ประเภท | หมายเหตุ |
|---|---|---|
| `engine.hello` | request | รุ่น Engine, รุ่น protocol, ผลตรวจ hardware |
| `license.status` | request | สถานะ Lease + entitlements |
| `project.create` / `open` / `close` | request | |
| `dataset.import` | job | ภาพ / โฟลเดอร์ / วิดีโอ / annotation |
| `dataset.stats`, `dataset.split` | request / job | |
| `annotate.suggest` | request | AI-assisted (ตรวจ `forge.annotation.ai_assist`) |
| `train.start` / `pause` / `resume` / `stop` | job | |
| `evaluate.run`, `evaluate.report_pdf` | job | |
| `export.run` | job | ตรวจ entitlement ของรูปแบบที่เลือก |
| `workflow.validate` / `run` | request / job | ตรวจจำนวน AI node กับ `forge.workflow.max_ai_nodes` |
| `job.list` / `cancel` | request | |
| `$/progress`, `$/log`, `$/jobChanged` | notification | Engine → UI |

Request ที่เริ่ม job ตอบ `job_id` ทันที ความคืบหน้าส่งเป็น notification · ข้อผิดพลาดใช้ JSON-RPC error พร้อม `data.code = "BT-ENG-xxxx"`

## 4. ความทนทาน

| ปัญหา | การรับมือ |
|---|---|
| GPU memory เต็ม | จับ OOM → ลด batch ครึ่งหนึ่ง → ลองใหม่สูงสุด 3 ครั้ง → แจ้งผู้ใช้ (`BT-ENG-0301`) |
| ไม่มี GPU / CUDA ไม่เข้ากัน | ใช้ CPU และแจ้งเวลาโดยประมาณ |
| Engine ล้ม | UI ตรวจ exit code → เริ่ม Engine ใหม่ → เสนอ resume จาก checkpoint |
| Disk เต็ม | ตรวจพื้นที่ก่อนเริ่ม job ใหญ่ · เขียนไฟล์แบบ temp + rename |
| Dataset ผิดรูปแบบ | ข้ามไฟล์ที่เสีย บันทึกรายการ ไม่หยุดทั้ง import |

## 5. Reproducibility และ Evaluation

- ทุก run บันทึก: dataset_version + `manifest_sha256`, config + seed, รุ่น Engine / PyTorch / CUDA, hardware
- Metric ที่แสดงต่อผู้ใช้วัดบน **ชุด test ที่ไม่ใช้ในการ train / เลือกโมเดล** เท่านั้น และระบุจำนวนภาพเสมอ
- ห้ามแสดงตัวเลขความแม่นยำที่ไม่ได้มาจากการวัดจริงในหน้าจอหรือเอกสาร
