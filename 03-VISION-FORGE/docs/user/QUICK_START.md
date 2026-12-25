# Quick Start — BIOTENSOR Vision Forge

**รหัสงาน:** BT-06.04.01 · **ใช้กับ:** Vision Forge v0.1.0 (Windows 10/11 x64)

คู่มือนี้พาตั้งแต่ดาวน์โหลดจนได้โมเดลแรกและ Export ออกมาใช้ ใช้งาน **Image Classification** เป็นตัวอย่าง เพราะเป็นเส้นทางที่ทดสอบครบที่สุดในรุ่นนี้

> ชื่อปุ่มและเมนูในคู่มือนี้ตรงกับหน้าจอภาษาไทยของโปรแกรม (เปลี่ยนเป็น English ได้ที่เมนู **ตั้งค่า** → **ภาษา / Language**)

---

## 1. ก่อนเริ่ม

| ต้องมี | รายละเอียด |
|---|---|
| เครื่อง | Windows 10/11 64-bit ดู [HARDWARE_REQUIREMENTS.md](HARDWARE_REQUIREMENTS.md) |
| บัญชี BIOTENSOR | สมัครที่ https://biotensor.tech และ**ยืนยันอีเมล**ก่อน (ต้องใช้ทั้งตอนดาวน์โหลดและเปิดใช้งาน) |
| อินเทอร์เน็ต | ต้องใช้ตอนดาวน์โหลด เปิดใช้งานสิทธิ์ครั้งแรก และติดตั้ง AI Engine หลังจากนั้นใช้งานออฟไลน์ได้ |
| รูปภาพ | รูปของคุณอย่างน้อย 2 Class และ **Class ละอย่างน้อย 3 รูปที่ติดป้ายแล้ว** (รองรับ JPG, PNG, BMP, WEBP, TIFF) |

## 2. ดาวน์โหลดและติดตั้ง

1. เข้าสู่ระบบที่ https://biotensor.tech/download/ แล้วกด **ดาวน์โหลด** (ลิงก์ใช้ได้ครั้งเดียวและหมดอายุใน 10 นาที)
2. เปิดไฟล์ `BIOTENSOR-Vision-Forge-Setup-<version>.exe`
3. ถ้า Windows แสดง **"Windows protected your PC"** ให้กด **More info → Run anyway** (รุ่นนี้ยังไม่มี Code Signing)
4. ทำตามตัวติดตั้ง (ไม่ต้องใช้สิทธิ์ Administrator) โปรแกรมจะสร้าง shortcut ที่ Desktop และ Start Menu

รายละเอียดเพิ่มเติม: [INSTALLATION_MANUAL.md](INSTALLATION_MANUAL.md)

## 3. เปิดใช้งานสิทธิ์ (ครั้งแรกเท่านั้น)

1. เปิด **BIOTENSOR Vision Forge**
2. ใส่ **อีเมล** และ **รหัสผ่าน** แล้วกด **เข้าสู่ระบบ**
3. เลือกอย่างใดอย่างหนึ่ง
   - มี License แล้ว: เลือก License → กด **เปิดใช้งานบนเครื่องนี้**
   - ยังไม่มี: กด **เริ่มทดลองใช้ Vision Forge Lite** (ระยะทดลองเริ่มนับวันที่เปิดใช้งาน)
   - ต้องการ Professional / Enterprise: กด **ติดต่อฝ่ายขาย (Contact Sales)**

## 4. ติดตั้ง AI Engine (ครั้งแรกเท่านั้น)

AI Engine จำเป็นสำหรับ Train, Export และทดสอบโมเดล

1. ที่**หน้าหลัก** ดูส่วน **สถานะระบบ** → แถว **AI Engine (Train / Export)**
2. กด **ติดตั้ง AI Engine**
   - พบ GPU NVIDIA: ดาวน์โหลดประมาณ 2.5 GB ใช้พื้นที่ประมาณ 6 GB
   - ไม่พบ GPU NVIDIA: ติดตั้งแบบ CPU ดาวน์โหลดประมาณ 300 MB
3. รอจนขึ้น **ติดตั้งแล้ว** (ในการทดสอบของเราใช้เวลาราว 1.5 นาทีแบบ CPU และราว 7.5 นาทีแบบ GPU ขึ้นกับความเร็วอินเทอร์เน็ต)

แนะนำ: กด **ตรวจ Hardware** ในส่วนเดียวกันเพื่อดูค่าที่แนะนำสำหรับเครื่องของคุณ

## 5. สร้าง Project

1. หน้าหลัก → **สร้าง Project ใหม่**
2. ใส่ **ชื่อ Project** เลือก **ประเภทงาน** = Classification
3. **ตำแหน่งที่เก็บ**: ค่าเริ่มต้นคือ `Documents\BIOTENSOR Projects` หรือกด **เลือกโฟลเดอร์…**
4. กด **สร้าง Project** แล้วกด **ไปที่ Dataset**

## 6. นำเข้ารูปและติดป้าย

1. เมนู **Dataset** → **นำเข้ารูปภาพ** หรือ **นำเข้าทั้งโฟลเดอร์** (รวมโฟลเดอร์ย่อย) รูปซ้ำและไฟล์เสียจะถูกข้ามและแจ้งจำนวน
2. เพิ่ม Class: พิมพ์ในช่อง **ชื่อ Class ใหม่** แล้วกด **เพิ่ม Class** (ตัวอย่าง: `ปกติ`, `ชำรุด` — ชื่อสมมติ)
3. ติดป้าย: คลิกเลือกรูป (Shift+คลิก เลือกเป็นช่วง, Ctrl+A เลือกทั้งหน้า) แล้วกดเลข **1–9** ตามลำดับ Class · **0** = ล้างป้าย
   - หรือใช้เมนู **Annotation** เพื่อติดทีละรูป: กด 1–9 แล้วโปรแกรมเลื่อนไปรูปถัดไปเอง
4. ตรวจตัวเลข **รูปทั้งหมด / ติดป้ายแล้ว / ยังไม่ติดป้าย** ด้านบน

ทุกการเปลี่ยนแปลงบันทึกอัตโนมัติ (ดู "บันทึกอัตโนมัติ" ที่แถบสถานะด้านล่าง) ย้อนกลับได้ด้วย Ctrl+Z

## 7. Train โมเดล

1. เมนู **Training** → ส่วน **ตั้งค่าการ Train**
2. เลือก **โมเดล** และ **ความยาวการ Train**: **เร็ว** (10 รอบ) / **มาตรฐาน** (20 รอบ, แนะนำ) / **ละเอียด** (40 รอบ)
3. กด **เริ่ม Train** — ดูความคืบหน้าและกราฟ Loss / Accuracy ได้ระหว่าง Train
4. เมื่อขึ้น **Train เสร็จแล้ว** กด **ดูผลการวัด (Evaluation)** เพื่อดู Confusion Matrix และผลราย Class บนชุด Test

> โปรแกรมแบ่งข้อมูลเป็น Train / Validation / Test = 70 / 15 / 15 ให้อัตโนมัติ Batch size, Learning rate และขนาดภาพตั้งให้ตามเครื่อง (Advanced Mode มีใน Professional)

## 8. Export และทดสอบ

1. เมนู **Export** → ตาราง **โมเดลที่ Train แล้ว** → กด **Export (Native)**
2. โปรแกรมตรวจผลก่อน / หลัง Export ให้เอง เมื่อเสร็จจะอยู่ในส่วน **ไฟล์ที่ Export แล้ว**
3. กด **ทดสอบกับรูปภาพ** เพื่อลองกับรูปใหม่ หรือ **เปิดโฟลเดอร์** เพื่อดูไฟล์ (`model.safetensors`, `native.json`, `export_report.json` ในโฟลเดอร์ `exports/` ของ Project)

> **หมายเหตุ:** รุ่นนี้ Export ได้เฉพาะรูปแบบ Native ของ BIOTENSOR (PyTorch safetensors + `native.json`) เท่านั้น ส่วน ONNX / OpenVINO / TensorRT / TFLite, Model Package (`.btpkg`) และ Vision Runtime **อยู่ระหว่างพัฒนา**

## 9. ขั้นต่อไป

- สำรอง Project: เมนู **ตั้งค่า Project** → **สำรองข้อมูลตอนนี้**
- เจอปัญหา: [TROUBLESHOOTING.md](TROUBLESHOOTING.md) · คำถามทั่วไป: [FAQ.md](FAQ.md)

### หมายเหตุ

- Project แบบ Object Detection / Instance Segmentation: สร้างได้ตามสิทธิ์ แต่หน้า Dataset ของรุ่นนี้แจ้งว่าการติดป้ายและ Train ยังรองรับเฉพาะ Classification จึงไม่ได้เขียนขั้นตอนไว้ในคู่มือนี้
- ระยะเวลาติดตั้งและ Train ขึ้นกับเครื่องและอินเทอร์เน็ต ตัวเลขข้างบนมาจากเครื่องทดสอบเครื่องเดียว (Windows 11, RTX 5050)
- จำนวนวันทดลองของ Lite กำหนดโดย License Server ดูวันหมดอายุจริงและจำนวนวันที่เหลือในส่วน **สิทธิ์ของคุณ** ที่หน้าหลัก (โปรแกรมรุ่น v0.1.0 เคยเขียน "90 วัน" บนปุ่ม ซึ่งไม่ถูกต้อง)

---

## อ้างอิงภายใน

- `03-VISION-FORGE/docs/BT-06.03-FORGE_INSTALLER.md`
- `03-VISION-FORGE/docs/BT-04-CORE-PIPELINE.md`
- `03-VISION-FORGE/docs/BT-04.01.02-LOGIN_ACTIVATION.md`, `BT-04.01.04-CREATE_PROJECT.md`, `BT-04.01.10-11-AUTOSAVE_RECOVERY.md`
- `03-VISION-FORGE/desktop/renderer/src/views/HomeView.tsx`, `AiEngineSetup.tsx`, `DatasetView.tsx`, `AnnotationView.tsx`, `TrainingView.tsx`, `ExportView.tsx`
- `03-VISION-FORGE/desktop/renderer/src/license/ActivationScreen.tsx`, `project/CreateProjectDialog.tsx`, `work/work.ts`
- `01-WEBSITE/src/pages/download/index.astro`
- `02-LICENSE-MANAGER/server/src/bt_license_server/policy.py` (`TRIAL_DAYS`)
