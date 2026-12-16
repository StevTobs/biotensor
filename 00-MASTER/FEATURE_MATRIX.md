# Feature Matrix — Vision Forge และ Vision Runtime

**รหัสงาน:** BT-01.01.12 · **สถานะ:** อนุมัติแล้ว 2026-12-13 (ข้อ 🟡 ใช้เป็นข้อกำหนดได้ · ข้อ ❓ D-01–D-10 ยังรอตัดสินใจ) · **ฉบับ:** 0.1

เอกสารนี้กำหนดว่าแต่ละ Edition เปิดใช้ฟีเจอร์ใด เพื่อใช้เป็นข้อมูลตั้งต้นของงานต่อไปนี้

- BT-01.01.13 Commercial License Agreement
- BT-03 Feature Entitlement ของ License Manager
- BT-04 การจำกัดฟีเจอร์ใน Vision Forge (Codebase เดียว ควบคุมด้วย License)
- BT-02.01.24 / BT-02.01.25 หน้าเว็บ Vision Forge และ Vision Runtime

ไม่มีราคาในเอกสารนี้ ราคาและ Commercial License ให้ติดต่อฝ่ายขาย (ราคาอยู่ในงาน BT-06.05 Pricing Strategy)

## สัญลักษณ์

| สัญลักษณ์ | ความหมาย |
|---|---|
| ✅ | **ตกลงแล้ว**: มาจาก Checklist V5 หรือ `PRODUCT_PORTFOLIO.md` |
| 🟡 | **ข้อเสนอ**: ร่างเพื่อพิจารณา ยังไม่มีผลจนกว่าจะอนุมัติ |
| ❓ | **ต้องตัดสินใจ**: ดูหัวข้อ "เรื่องที่ต้องตัดสินใจ" ท้ายเอกสาร |
| ● | เปิดใช้ |
| — | ไม่เปิดใช้ |

## 1. เงื่อนไขสิทธิ์ใช้งาน (Vision Forge)

| เงื่อนไข | Lite | Professional | Enterprise | ที่มา |
|---|---|---|---|---|
| ประเภทสิทธิ์ | ทดลองใช้ฟรี 7 วัน (bt_admin ขยายได้ เกิน 30 วันต้องระบุเหตุผล) | รายปี | Lifetime | ✅ (7 วัน: เจ้าของสั่ง 2026-12-13) |
| การเปิดใช้งาน | ออนไลน์ครั้งแรก แล้วใช้ Offline ได้ | เหมือน Lite | เหมือน Lite | ✅ |
| ตรวจสอบสิทธิ์ออนไลน์ | ทุกเดือน | ทุกเดือน | ทุกเดือน | ✅ (Enterprise ❓ D-07) |
| จำนวนเครื่องที่ใช้พร้อมกัน | 1 Active Device | 1 Active Device ต่อ Seat | 1 Active Device ต่อ Seat | ✅ |
| ย้ายเครื่อง | ได้ | ได้ | ได้ | ✅ (เงื่อนไขการย้าย ❓ D-05) |
| จำนวน Seat | 1 | 🟡 ซื้อหลาย Seat ได้ | 🟡 ซื้อหลาย Seat ได้ ตามสัญญา | 🟡 |
| วันเริ่มนับอายุสิทธิ์ | Activate ครั้งแรก | ❓ D-02 | — | ✅ Lite (D-02 ก) |
| Offline Grace Period | ❓ D-04 | ❓ D-04 | ❓ D-04 | ❓ |
| พฤติกรรมหลังหมดอายุ | ❓ D-03 | ❓ D-03 | — | ❓ |
| ใช้โมเดลที่ส่งออกเชิงพาณิชย์ | ❓ D-06 | 🟡 ได้ | 🟡 ได้ | ❓ / 🟡 |
| ความเป็นเจ้าของโมเดล | ลูกค้าเป็นเจ้าของตามนโยบาย | เหมือน Lite | เหมือน Lite | ✅ |
| ข้อมูลอยู่ในเครื่อง (Local AI / On-Premise) | ● | ● | ● | ✅ |

### 1.1 Education Edition (เจ้าของอนุมัติ 2026-12-16)

สำหรับผู้เรียนในคอร์สหรือการฝึกอบรม

| เงื่อนไข | Education |
|---|---|
| ฟีเจอร์ | เท่า Professional ทุกข้อในหัวข้อ 2 (Hailo ยังเป็นของ Enterprise เท่านั้น) |
| ประเภทสิทธิ์ | กำหนดวันสิ้นสุด (term `fixed`): เจ้าหน้าที่เลือกวันสิ้นสุดตอนออก License นับจากวันออก ไม่ใช่วัน Activate นานสุด 365 วัน |
| ผู้ออก / แก้วันสิ้นสุด | เจ้าหน้าที่ `bt_admin` และ `bt_sales` ผ่าน Admin Dashboard (บันทึกใน Audit Log) |
| จำนวน Seat | ตามที่เจ้าหน้าที่กำหนด 1 เครื่องต่อ Seat |
| การใช้งาน | ใช้เรียนและฝึกอบรมเท่านั้น ห้ามใช้เชิงพาณิชย์ แอปและหน้าบัญชีบนเว็บแสดงข้อความนี้ (แสดงผลเท่านั้น ไม่ได้ล็อกโมเดลหรือฟีเจอร์) |
| ความเป็นเจ้าของโมเดล | เหมือน Edition อื่น |
| Vision Runtime | ไม่มี Education ของ Runtime |


## 2. ฟีเจอร์ Vision Forge ตามหมวดใน Checklist (BT-04)

หลักที่ใช้ร่าง (🟡):

- **Lite** ต้องทำงานครบหนึ่งเส้นทาง คือ นำเข้า → Annotate → Train → Evaluate → Export เพื่อให้ผู้ทดลองเห็นคุณค่าของผลิตภัณฑ์ ข้อจำกัดหลักคืออายุ 7 วันและจำนวน 2 AI Nodes
- **Professional** เพิ่มฟีเจอร์ที่ช่วยเพิ่มผลผลิตและการนำไปใช้งานจริง
- **Enterprise** เพิ่มการจัดการระดับองค์กร การส่งออกไปฮาร์ดแวร์เฉพาะทาง และการสนับสนุนตามสัญญา

### 2.1 พื้นฐานแอปพลิเคชัน (BT-04.01, BT-04.02)

| ฟีเจอร์ | Lite | Professional | Enterprise | สถานะ |
|---|---|---|---|---|
| Project, Auto Save, Crash Recovery, Undo / Redo | ● | ● | ● | 🟡 |
| ภาษาไทย / English | ● | ● | ● | 🟡 |
| Hardware Detection และ CPU Fallback | ● | ● | ● | 🟡 |
| Import / Export Project | ● | ● | ● | 🟡 |
| Background Job Manager (หลายงานพร้อมกัน) | — | ● | ● | 🟡 |

### 2.2 Dataset Manager (BT-04.03)

| ฟีเจอร์ | Lite | Professional | Enterprise | สถานะ |
|---|---|---|---|---|
| นำเข้าภาพ / โฟลเดอร์ / วิดีโอ และแยกเฟรม | ● | ● | ● | 🟡 |
| นำเข้า Annotation แบบ YOLO / COCO / Pascal VOC | ● | ● | ● | 🟡 |
| Train / Validation / Test Split และป้องกัน Data Leakage | ● | ● | ● | 🟡 (ควรมีทุก Edition เพื่อคุณภาพของโมเดล) |
| Dataset Statistics, ตรวจภาพซ้ำ / ภาพเสีย | ● | ● | ● | 🟡 |
| Image Quality Assessment, Class Imbalance Analysis | — | ● | ● | 🟡 |
| Dataset Versioning | — | ● | ● | 🟡 |
| ขนาด Dataset สูงสุด | ❓ D-08 | ไม่จำกัด | ไม่จำกัด | ❓ |

### 2.3 Annotation Studio (BT-04.04)

| ฟีเจอร์ | Lite | Professional | Enterprise | สถานะ |
|---|---|---|---|---|
| Manual Annotation ทั้งหมด (Classification, Box, Polygon, Brush, Mask) | ● | ● | ● | 🟡 |
| AI-Assisted: Auto Label, Model-assisted Labeling | — | ● | ● | 🟡 |
| Interactive Segmentation | — | ● | ● | 🟡 (ต้องตรวจ License ของโมเดลใน BT-01.01.14) |
| Annotation Review / Quality Check / Batch Annotation | — | ● | ● | 🟡 |

### 2.4 AI Training Engine (BT-04.05)

| ฟีเจอร์ | Lite | Professional | Enterprise | สถานะ |
|---|---|---|---|---|
| Image Classification | ● | ● | ● | 🟡 |
| Object Detection | ● | ● | ● | 🟡 |
| Instance Segmentation | ❓ D-09 | ● | ● | ❓ |
| Beginner Mode, Automatic Configuration | ● | ● | ● | 🟡 |
| Advanced Mode (ปรับ Hyperparameter เอง) | — | ● | ● | 🟡 |
| Pause / Resume, Checkpoint, Training Recovery | ● | ● | ● | 🟡 (ป้องกันงานหายเมื่อไฟดับ ควรมีทุก Edition) |
| Training Queue | — | ● | ● | 🟡 |
| Real-time Monitoring (Loss, Metrics, GPU / CPU) | ● | ● | ● | 🟡 |

### 2.5 Model Evaluation (BT-04.06)

| ฟีเจอร์ | Lite | Professional | Enterprise | สถานะ |
|---|---|---|---|---|
| Confusion Matrix, PR Curve, Per-class, IoU | ● | ● | ● | 🟡 |
| ทดสอบกับภาพ / วิดีโอ | ● | ● | ● | 🟡 |
| ทดสอบกับกล้อง Live | — | ● | ● | 🟡 |
| False Positive / Negative Analysis, Overfitting Detection | ● | ● | ● | 🟡 |
| Compare Models, Model Versioning | — | ● | ● | 🟡 |
| Export Evaluation Report PDF | — | ● | ● | 🟡 |
| Quantitative Image Analysis | ● | ● | ● | 🟡 (เป็นส่วนของ MVP workflow) |

### 2.6 Workflow Designer (BT-04.07)

| ฟีเจอร์ | Lite | Professional | Enterprise | สถานะ |
|---|---|---|---|---|
| จำนวน AI Nodes ต่อ Workflow | สูงสุด 2 (ไม่นับ Input / Output) | ไม่จำกัด | ไม่จำกัด | ✅ Lite · 🟡 Pro / Enterprise |
| Drag & Drop, Validation, Execution, Preview | ● | ● | ● | 🟡 |
| Debug Mode | — | ● | ● | 🟡 |
| Workflow Versioning | — | ● | ● | 🟡 |
| จำนวน Workflow ต่อ Project | ❓ D-08 | ไม่จำกัด | ไม่จำกัด | ❓ |

### 2.7 Model Deployment / Export (BT-05.01)

| ฟีเจอร์ | Lite | Professional | Enterprise | สถานะ |
|---|---|---|---|---|
| Export Native Model, ONNX | ● | ● | ● | 🟡 |
| Export TensorRT, OpenVINO, TFLite | — | ● | ● | 🟡 |
| FP16 / INT8 Quantization และทดสอบความแม่นยำหลังแปลง | — | ● | ● | 🟡 |
| Hailo HEF Conversion Pipeline | — | — | ● | 🟡 |
| Deployment Package พร้อม Metadata / Class Mapping | ● | ● | ● | 🟡 (ต้องใช้กับ Vision Runtime) |
| Python / REST API Example | — | ● | ● | 🟡 |
| Model Integrity Verification | ● | ● | ● | 🟡 (ด้านความปลอดภัย ควรมีทุก Edition) |

### 2.8 องค์กรและการสนับสนุน

| ฟีเจอร์ | Lite | Professional | Enterprise | สถานะ |
|---|---|---|---|---|
| Support | 🟡 เอกสาร / FAQ | 🟡 Email Support | 🟡 ตาม Support Agreement / SLA | 🟡 |
| จัดการหลาย User / Seat ผ่าน Business Console (BT-08) | — | 🟡 พื้นฐาน | ● | 🟡 |
| Offline Installer | ● | ● | ● | 🟡 |
| License Server ภายในองค์กร (Air-gapped) | — | — | ❓ D-07 | ❓ |
| Enterprise Training Package | — | — | ● | 🟡 |

## 3. Vision Runtime

| เงื่อนไข / ฟีเจอร์ | Free | Pro | สถานะ |
|---|---|---|---|
| Single-model inference | ● ไม่จำกัดเครื่อง | ● | ✅ |
| Multi-model automation | — | ● | ✅ |
| API | — | ● | ✅ |
| ต้อง Activate / ตรวจสิทธิ์ | ❓ D-10 | ❓ D-10 | ❓ |
| รันโมเดลจาก Forge Lite ได้หรือไม่ | ❓ D-06 | ❓ D-06 | ❓ |

## 4. เรื่องที่ต้องตัดสินใจ

| รหัส | เรื่อง | ตัวเลือกที่เสนอ | ผลกระทบ |
|---|---|---|---|
| D-01 | ชื่อ Edition: Checklist ใช้ทั้ง "Lite / Pro" (BT-04) และ "Lite / Professional / Enterprise" (BT-01.01.12) | ก) Forge ใช้ Lite / Professional / Enterprise ส่วน Runtime ใช้ Free / Pro · ข) ใช้ "Pro" ทั้งคู่ | ชื่อบนเว็บ, License key, สัญญา |
| D-02 | Lite เริ่มนับอายุทดลอง (7 วัน เดิม 90 วัน) จากวันใด — **ใช้ ก) ใน License Server แล้ว** (02-LICENSE-MANAGER/docs/DECISION_REQUIRED.md F) | ก) วัน Activate ครั้งแรก (แนะนำ: ยุติธรรมกับผู้ใช้ ตรวจได้ฝั่ง Server) · ข) วันลงทะเบียน Email | License Manager, ข้อความบนเว็บ |
| D-03 | พฤติกรรมหลังหมดอายุ | ก) อ่านอย่างเดียว: เปิด Project และ Export ที่มีอยู่ได้ แต่ Train / Export ใหม่ไม่ได้ (แนะนำ: ไม่ทำให้ข้อมูลลูกค้าติดอยู่ในโปรแกรม) · ข) ล็อกทั้งโปรแกรม | สัมพันธ์กับ Checklist BT-03 "สิทธิ์เข้าถึง Project และ Export เดิมหลังหมดอายุ" |
| D-04 | Offline Grace Period หลังพลาดการตรวจรายเดือน | ก) 14 วัน · ข) 30 วัน · ค) กำหนดตามสัญญา (Enterprise) | การใช้งานในพื้นที่ที่เน็ตไม่เสถียร เช่น ฟาร์ม |
| D-05 | เงื่อนไขการย้ายเครื่อง | ก) Deactivate เองได้ และจำกัดจำนวนครั้งต่อปี · ข) ต้องติดต่อ Support | Device Management, ภาระของ Support |
| D-06 | ใช้โมเดลจาก Lite เชิงพาณิชย์ได้หรือไม่ | ก) ใช้เพื่อประเมินเท่านั้น (ระบุใน EULA) · ข) ใช้ได้ | สัญญา BT-01.01.13 และอาจต้องติดตราใน Deployment Package |
| D-07 | Enterprise ที่ไม่มีอินเทอร์เน็ต (Air-gapped) | ก) Offline Activation ด้วยไฟล์ที่ลงลายเซ็น · ข) License Server ภายในองค์กร · ค) ยังไม่รองรับในรุ่นแรก | เพิ่มขอบเขตงาน BT-03 มาก ถ้าเลือก ข) |
| D-08 | Lite จำกัดขนาด Dataset หรือจำนวน Workflow เพิ่มหรือไม่ | ก) ไม่จำกัดเพิ่ม ใช้เพียง 7 วันและ 2 AI Nodes (แนะนำ: ง่ายต่อการพัฒนาและสื่อสาร) · ข) จำกัดจำนวนภาพ | ความซับซ้อนของ Entitlement |
| D-09 | Lite รองรับ Instance Segmentation หรือไม่ | ก) รองรับทั้ง 3 ประเภทงาน · ข) เฉพาะ Classification และ Detection | ความน่าสนใจของ Lite เทียบกับต้นทุนการสนับสนุน |
| D-10 | Runtime ต้องเปิดใช้งานด้วย License หรือไม่ | ก) Free ไม่ต้อง Activate, Pro ต้อง Activate · ข) ต้อง Activate ทั้งคู่ | กระทบเงื่อนไข "ไม่จำกัดเครื่อง" ของ Free |

## 5. หมายเหตุ

- ข้อ 🟡 ได้รับอนุมัติพร้อมเอกสารฉบับ 0.1 แล้ว ส่วนข้อ ❓ ให้อัปเดตเอกสารเมื่อมีการตัดสินใจแต่ละข้อ
- การเลือก AI Framework และ Pretrained Model สำหรับฟีเจอร์ใน Edition ใดก็ตาม ต้องผ่านการตรวจสิทธิ์เชิงพาณิชย์ใน BT-01.01.14 ก่อน
- เมื่ออนุมัติแล้ว ให้อัปเดต `PRODUCT_PORTFOLIO.md` (หัวข้อเงื่อนไขที่ตกลงแล้ว) และใช้เอกสารนี้เป็นข้อมูลของ License Manager Blueprint
