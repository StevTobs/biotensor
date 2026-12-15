# BT-04 Core Pipeline: นำเข้ารูป → Label → Train → Evaluate → Export (Vision Forge)

**สถานะ:** READY FOR REVIEW · branch `bt-04-core-pipeline` (ต่อจาก `bt-04.01.07-project-settings` + merge `origin/main`)

**การข้ามลำดับ Checklist:** เจ้าของโครงการอนุมัติให้ทำเส้นทางหลักก่อน BT-04.01.08–17 (2026-12-14)

## ขอบเขต

ทำเฉพาะงาน **Image Classification** ครบทั้งเส้นทาง Detection และ Segmentation ยังไม่ทำ หน้าจอแจ้งว่ากำลังพัฒนา

| Step Code (Checklist V5) | สิ่งที่ทำ |
|---|---|
| BT-04.03.01 Import Image · BT-04.03.02 Import Folder | เลือกไฟล์หรือทั้งโฟลเดอร์ (รวมโฟลเดอร์ย่อย) ผ่านหน้าต่างของระบบ · ทำงานเบื้องหลังพร้อมแถบความคืบหน้า |
| BT-04.03.09 Class Management | เพิ่ม / เปลี่ยนชื่อ / ลบ Class (ลบ = ลบ Label ของ Class นั้นด้วย) |
| BT-04.03.10 Dataset Statistics | จำนวนรูปทั้งหมด / ติดป้ายแล้ว / ยังไม่ติดป้าย / ราย Class |
| BT-04.03.11 Duplicate Detection | ตัดรูปซ้ำแบบไฟล์เหมือนกันทุกไบต์ (sha256) ยังไม่ตรวจรูปที่คล้ายกัน |
| BT-04.03.12 Corrupted Image Detection | ข้ามไฟล์เสีย / ใหญ่เกิน 200 MB / เกิน 100 ล้านพิกเซล และนับแจ้งผู้ใช้ |
| BT-04.03.15 Train / Validation / Test Split | 70 / 15 / 15 แบบ stratified ต่อ Class ด้วย seed คงที่ · ทุก Class ที่มี ≥ 3 รูปได้ทั้ง Val และ Test |
| BT-04.04.01 Image Classification · BT-04.04.08 Keyboard Shortcuts | ติด Label หลายรูปพร้อมกัน: คลิก, Shift, Ctrl+A แล้วกด 1–9 · 0 = ล้าง · Delete = นำออก · หน้า Annotation ติดทีละรูป |
| BT-04.05.01, .04–.12, .15–.17, .19, .22, .24–.28 | Train Classification: Beginner / Advanced (ตามสิทธิ์), เลือกโมเดล MobileNetV3 Large / ResNet-18, น้ำหนักตั้งต้น ImageNet + Transfer Learning, Epochs, Batch, LR, ขนาดภาพ, Early stopping, ตั้งค่าอัตโนมัติตาม GPU, เริ่ม / หยุด, เก็บโมเดลที่ดีที่สุด, หน่วยความจำ GPU ไม่พอลด batch เอง, ความคืบหน้าและกราฟ Loss / Accuracy ทุก Epoch |
| BT-04.06.01 Confusion Matrix · BT-04.06.04 Per-class Performance · BT-04.06.10 Test Image | วัดบนชุด Test ที่ไม่ได้ใช้ Train · ทดสอบโมเดลที่ Export แล้วกับรูปใหม่ (Top 3) |
| BT-05.01.01 Native Export (มีอยู่เดิม) | Export เป็น `model.safetensors` + `native.json` พร้อมตรวจผลก่อน / หลัง Export · เปิดโฟลเดอร์ |

**ยังไม่ทำ:** Detection / Segmentation (Train, Box, Polygon), วิดีโอ, นำเข้า Annotation เดิม, Dataset Versioning ให้ผู้ใช้เลือก, Augmentation แบบตั้งค่าเอง, Pause / Resume, Precision / Recall / F1 ระหว่าง Train (มีเฉพาะหลัง Train), PR curve, ONNX / TensorRT

## โครงสร้าง

```
Renderer (React)  --IPC-->  Electron main  --JSON-RPC (stdio)-->  Engine Host (bt_forge_host, Python)
                                                                     |  spawn ต่องาน
                                                                     v
                                                     AI Engine (biotensor_engine.cli, PyTorch)
                                                     probe | train | export | predict
```

- Host ไม่โหลด PyTorch เอง เปิด AI Engine เป็น process แยกต่องาน อ่านผลเป็น JSON ทีละบรรทัด ถ้า Engine ล้ม โปรแกรมยังทำงานต่อได้
- หน้าจอไม่เคยส่ง path ไฟล์: การเลือกรูปทำในหน้าต่างของระบบใน main · รูปแสดงผ่าน `bt-image://` ซึ่งเสิร์ฟได้เฉพาะไฟล์ภายใน Project
- ทุก request จากหน้าจอผ่านตัวกรองใน main (`work-params.ts`) ฟิลด์ที่ไม่รู้จักหรือค่าผิดช่วงถูกปฏิเสธ แล้ว Host ตรวจซ้ำอีกชั้น
- สิทธิ์: Train ต้องมี `forge.task.classification` · Export ต้องมี `forge.export.native` · ตั้งค่าขั้นสูงต้องมี `forge.training.advanced_mode` · ตรวจด้วย `has()` เท่านั้น สิทธิ์หมดอายุ = อ่านอย่างเดียว
- ไม่มีข้อมูลรูปหรือ Dataset ส่งออกนอกเครื่อง

## ไฟล์ใน Project (schema ไม่เปลี่ยน)

| ตำแหน่ง | เนื้อหา |
|---|---|
| `images/<sha[:2]>/<sha>.<ext>` | รูปที่นำเข้า (copy ผ่านไฟล์ `.part` แล้ว rename) |
| `thumbs/<sha>.jpg` | รูปย่อ 256 px |
| `runs/<id>/` | `manifest.json`, `classes.json`, `best.pt`, `evaluation.json`, `input.json` |
| `exports/<ชื่อ>/` | `native.json`, `model.safetensors`, `export_report.json` |

ตาราง `export` ใน schema ยังไม่รองรับรูปแบบ `native` ผลการ Export จึงอ่านจากโฟลเดอร์ `exports/` แทนการบันทึกลงฐานข้อมูล (เสนอแก้ schema ภายหลัง ต้องได้รับอนุมัติ)

## ติดตั้ง AI Engine (เครื่องนักพัฒนา)

```powershell
cd 03-VISION-FORGE\engine
uv venv --python 3.11
uv pip install --index-url https://download.pytorch.org/whl/cu130 torch torchvision   # GPU NVIDIA
uv pip install safetensors pillow pytest ruff
.venv\Scripts\python devtools\fetch_weights.py --dest "$env:APPDATA\BIOTENSOR Vision Forge\weights"   # ตรวจขนาดและ sha256
```

- โปรแกรม (โหมดนักพัฒนา) หา `engine\.venv` เอง หรือกำหนดด้วย `BT_FORGE_AI_PYTHON`
- น้ำหนักตั้งต้นเก็บที่ `%APPDATA%\BIOTENSOR Vision Forge\weights`
- เครื่องที่ไม่มี Engine: หน้า Training แจ้งว่า "AI Engine ยังไม่พร้อมบนเครื่องนี้"
- ใช้พื้นที่ประมาณ 4–5 GB (PyTorch + CUDA)

## Error code ใหม่

| ช่วง | รหัส |
|---|---|
| Host 21xx (Dataset) | 2101 ชื่อ Class ใช้ไม่ได้ · 2102 Class ซ้ำ · 2103 ไม่พบ Class · 2104 ประเภทงานนี้ยังไม่รองรับ · 2105 ไม่พบรูป · 2106 กำลังนำเข้าอยู่ · 2107 ไม่มีรูปให้นำเข้า |
| Host 22xx (Training) | 2201 Engine ไม่พร้อม · 2202 Dataset ยังไม่พร้อม (เหตุผล: classes / per_class / import_running / task) · 2203 กำลัง Train อยู่ · 2204 ไม่พบโมเดล · 2205 Engine ทำงานไม่สำเร็จ · 2206 ไม่พบงาน |
| Engine 30xx (Training) | 3001 config ผิด · 3002 Dataset เล็กเกิน · 3003 อ่านรูปไม่ได้ · 3004 ไม่มีน้ำหนักตั้งต้น · 3005 น้ำหนักตั้งต้นไม่ถูกต้อง · 3006 หน่วยความจำไม่พอ · 3007 ไม่มีอุปกรณ์ · 3008 เขียนไฟล์ไม่ได้ · 3009 ยกเลิก · 3010 ผิดพลาดภายใน |

## ผลทดสอบ

ดูในรายงานผลของ commit (ส่วนท้ายเอกสารนี้อัปเดตเมื่อรันครบ)

## ข้อจำกัดและความเสี่ยง

- **License ของน้ำหนักตั้งต้น:** MobileNetV3 / ResNet-18 จาก torchvision (BSD-3-Clause) แต่ train บน ImageNet ซึ่งมีเงื่อนไขการใช้งานของตัวเอง ใช้ได้ชั่วคราวตามการตัดสินใจ L-03 ต้องตรวจกฎหมายก่อนขายจริง
- **ความแม่นยำ:** ผลทดสอบใช้รูปสังเคราะห์ (วงกลม / สี่เหลี่ยม) เท่านั้น ยังไม่ได้วัดกับข้อมูลจริงของลูกค้า ห้ามอ้างตัวเลขความแม่นยำจากผลนี้
- **ตัวติดตั้ง:** ยังไม่รวม AI Engine ใน `.exe` (ขนาดราว 3 GB ต้องออกแบบการติดตั้งแยก)
- **รูป TIFF:** นำเข้าได้แต่หน้าจอแสดงรูปย่อแทนรูปเต็ม
