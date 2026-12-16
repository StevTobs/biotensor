# Performance Benchmark

**รหัสงาน:** BT-06.05.07 Performance Benchmark
**สถานะ:** ร่าง — ยังไม่ผ่านการอนุมัติของเจ้าของโปรเจกต์

> ตัวเลขทั้งหมดมาจาก **เครื่องพัฒนา (dev) เครื่องเดียว ไม่ใช่ production และไม่ใช่เครื่องลูกค้า** ใช้เป็นข้อมูลภายในเท่านั้น **ห้ามใช้อ้างประสิทธิภาพหรือความแม่นยำกับลูกค้า** จนกว่าจะวัดซ้ำบนเครื่องอ้างอิงที่อนุมัติ ([HARDWARE_REQUIREMENTS.md](../../03-VISION-FORGE/docs/user/HARDWARE_REQUIREMENTS.md) หมายเหตุ)

## 1. ตัวเลขที่มีใน repository

### 1.1 License Server (load / stress / memory)

เงื่อนไข: Windows 11 laptop, Python 3.12, SQLite, uvicorn 1 worker, rate limit ปิด, คำขอผสม `/readyz`, `/v1/keys`, `/v1/updates`, `POST /v1/telemetry`
ที่มา: [BT-06.02_SECURITY_QA.md](../qa/BT-06.02_SECURITY_QA.md) §1 (06.02.05–08) และ §5 · เครื่องมือ `deployment/scripts/loadtest.py`, `tests/e2e/test_performance.py` (marker `perf`)

| การทดสอบ | ผล |
|---|---|
| 2,000 คำขอ concurrency 10 | 248 req/s · p50 4.2 ms · p95 49 ms · p99 1.09 s · error 0 |
| Stress 3,000 คำขอ ที่ 100 connection พร้อมกัน | ไม่มี 5xx, `/readyz` ปกติหลังจบ |
| Soak 60 วินาที concurrency 5 (11,800 คำขอ) | 196 req/s · p95 118 ms · p99 255 ms · memory 93.8 → 94.8 MB · error 0 |
| Memory หลัง warm-up + 4,000 คำขอ | +2.2 MB (เกณฑ์ < 40 MB) |

หมายเหตุจากที่มา: p99 ช่วงแรก ≈1 s เกิดจาก SQLite lock ตอนเขียน telemetry พร้อมกัน · production ใช้ PostgreSQL ต้องวัดซ้ำบน staging

### 1.2 License Server — Disaster Recovery

| การทดสอบ | ผล | ที่มา |
|---|---|---|
| ซ้อมกู้ stack จาก backup | 22 วินาที (ไม่รวมเตรียมเครื่อง / DNS) · เป้า RTO ≤ 4 ชั่วโมง | `02-LICENSE-MANAGER/docs/DISASTER_RECOVERY.md` |

### 1.3 Vision Forge — ติดตั้ง

เงื่อนไข: Windows 11, NVIDIA GeForce RTX 5050 (เครื่องพัฒนา 1 เครื่อง) · เวลาดาวน์โหลดขึ้นกับอินเทอร์เน็ต (ไม่ได้บันทึกความเร็วเน็ต)
ที่มา: [BT-06.03-FORGE_INSTALLER.md](../../03-VISION-FORGE/docs/BT-06.03-FORGE_INSTALLER.md), [INSTALLATION_MANUAL.md](../../03-VISION-FORGE/docs/user/INSTALLATION_MANUAL.md), [HARDWARE_REQUIREMENTS.md](../../03-VISION-FORGE/docs/user/HARDWARE_REQUIREMENTS.md) §3

| รายการ | ผล |
|---|---|
| ขนาดตัวติดตั้ง `.exe` | ประมาณ 170 MB |
| ขนาดหลังติดตั้ง | ประมาณ 530 MB |
| ติดตั้ง AI Engine แบบ CUDA (ออนไลน์) | 452 วินาที · `torch 2.14.0+cu130` · ดาวน์โหลด ~2.5 GB ใช้พื้นที่ ~6 GB |
| ติดตั้ง AI Engine แบบ CPU (ออนไลน์) | 90 วินาที · `torch 2.14.0+cpu` · ดาวน์โหลด ~300 MB |
| ติดตั้ง AI Engine จากชุดออฟไลน์ CPU (ตัดทางออกเน็ตด้วย proxy ปลอม) | 77 วินาที · ชุด 16 ไฟล์ 215 MB (ทดสอบ 2026-12-16) |
| ชุดออฟไลน์ CUDA | ยังไม่ได้สร้างจริง (ประมาณ 2.5–3 GB) |

### 1.4 Vision Forge — Train / ความแม่นยำ

**ยังไม่มีตัวเลขเวลา Train หรือความแม่นยำที่อ้างได้** สิ่งที่มีใน repository:

- Integration test train 1 epoch บนภาพสังเคราะห์ 8 ภาพ 64×64 (CPU และ CUDA) ผ่าน 6/6 — ยืนยันความถูกต้องของ pipeline เท่านั้น ไม่ได้วัดความแม่นยำหรือเวลา (`04-VISION-RUNTIME/docs/NATIVE_MODEL_TEST_REPORT.md`)
- ผลทดสอบความแม่นยำใช้รูปสังเคราะห์ (วงกลม / สี่เหลี่ยม) เท่านั้น ห้ามอ้างตัวเลข ([BT-04-CORE-PIPELINE.md](../../03-VISION-FORGE/docs/BT-04-CORE-PIPELINE.md))
- ปุ่ม **เริ่ม Benchmark** ในหน้า Hardware ประมาณเวลา Train / FPS บนเครื่องผู้ใช้ (ค่าประมาณ ไม่ใช่ผลวัดอ้างอิง)

### 1.5 Vision Runtime

ยังไม่มีโค้ด Runtime ใน main จึงไม่มีตัวเลข FPS / latency

## 2. ยังต้องวัด

| # | รายการ | เงื่อนไขที่ต้องบันทึก | หมายเหตุ |
|---|---|---|---|
| 1 | License Server load / soak บน staging + PostgreSQL | สเปกเครื่อง, จำนวน worker, rate limit | Baseline จริงก่อน release |
| 2 | Soak 24 ชั่วโมง (`loadtest.py --duration 86400 --pid <pid>`) | staging | BT-06.02.08 ยังไม่ได้รัน |
| 3 | เวลา Train Classification ต่อ epoch / ทั้งงาน | Dataset อ้างอิง (จำนวนภาพ ขนาด Class), โมเดล (MobileNetV3 Large / ResNet-18), GPU / CPU, Batch | ใช้ Sample Dataset เป็นชุดอ้างอิงภายในได้ แต่ต้องติดป้ายข้อมูลตัวอย่าง |
| 4 | ความแม่นยำบน Dataset จริงที่มีสิทธิ์ใช้ | ชุด Test แยก, จำนวนภาพ, รุ่นโมเดล | ห้ามใช้ข้อมูลลูกค้าโดยไม่ได้รับอนุญาต |
| 5 | Inference speed ของโมเดล Native บน GPU / CPU | ขนาดภาพ, batch, warm-up | |
| 6 | เวลานำเข้ารูป / ตรวจภาพซ้ำ ตามจำนวนภาพ | 1k / 10k / 100k ภาพ | |
| 7 | หน่วยความจำ Engine / Forge ระหว่าง Train ยาว | 24 ชั่วโมง | BT-06.02.07 วัดเฉพาะ License Server |
| 8 | เครื่องอื่น: Windows 10, เครื่องไม่มี GPU จริง, GPU VRAM 4 GB | | ยังไม่เคยทดสอบ |
| 9 | ชุดออฟไลน์ CUDA | ขนาดและเวลา | ยังไม่ได้สร้าง |
| 10 | Vision Runtime FPS / latency / ความแม่นยำหลังแปลง ONNX / OpenVINO / TensorRT | แพลตฟอร์มเป้าหมาย | รอ BT-05 |

## 3. ที่เจ้าของโปรเจกต์ต้องตัดสินใจ

- [ ] เครื่องอ้างอิงสำหรับตัวเลขที่ใช้กับลูกค้า (สเปก CPU / GPU / RAM)
- [ ] Dataset อ้างอิงสาธารณะที่ License อนุญาตให้ใช้เชิงพาณิชย์ (ต้องผ่าน BT-01.01.14)
- [ ] รูปแบบการเผยแพร่ตัวเลข (ช่วงค่า + เงื่อนไข ไม่ใช่ตัวเลขเดียว)
