# Enterprise Training Package — Vision Forge (BT-06.04.13)

> สถานะ: **ร่าง** โครงหลักสูตรสำหรับทีมขายและทีมสอน ยังไม่ได้ทดลองสอนจริง
> ระยะเวลา ราคา และเงื่อนไขการให้บริการ ให้ทีมขายกำหนดผ่าน Contact Sales (เอกสารนี้ไม่ระบุราคา)

## กลุ่มเป้าหมาย

| กลุ่ม | สิ่งที่ต้องทำได้หลังอบรม |
|---|---|
| ผู้ใช้งานหน้างาน (Operator / Engineer) | สร้าง Project, นำเข้าและติดป้ายภาพ, Train, ทดสอบ และ Export โมเดล |
| ผู้ดูแลระบบของลูกค้า (IT) | ติดตั้งแบบ Silent / Offline, เปิดใช้ License, ตรวจ Hardware, สำรองและกู้คืน Project |
| หัวหน้าโครงการ | วางแผนเก็บข้อมูล อ่านผลประเมินโมเดล และตัดสินใจนำโมเดลไปใช้ |

## โครงหลักสูตร (แนะนำ 2 วัน ปรับได้ตามลูกค้า)

### วันที่ 1 — พื้นฐานและข้อมูล

1. ภาพรวม BIOTENSOR และ Vision Forge · การทำงานแบบ Local / On-Premise (ข้อมูลไม่ออกนอกเครื่อง ดู `00-MASTER/architecture/NO_CLOUD_UPLOAD.md`)
2. ติดตั้งและเปิดใช้ License — [INSTALLATION_MANUAL.md](INSTALLATION_MANUAL.md), [HARDWARE_REQUIREMENTS.md](HARDWARE_REQUIREMENTS.md)
3. สร้าง Project และนำเข้าภาพ — [USER_MANUAL_TH.md](USER_MANUAL_TH.md)
4. การเก็บและติดป้ายข้อมูลให้มีคุณภาพ · ตรวจคุณภาพ Dataset · Dataset Version
5. Workshop: ใช้ Sample Dataset (`03-VISION-FORGE/samples/`, ข้อมูลตัวอย่าง) ทำ Classification ตั้งแต่ต้นจนจบ

### วันที่ 2 — Train, ประเมิน และนำไปใช้

1. ตั้งค่า Training (Simple / Advanced Mode), GPU / CPU และการจัดการหน่วยความจำ
2. อ่านผลประเมิน: Accuracy, Confusion Matrix, ภาพที่ทำนายผิด
3. ทดสอบโมเดลกับภาพและกล้อง (Model Test)
4. Export โมเดลแบบ Native และตรวจความสอดคล้องหลัง Export (ONNX / OpenVINO / TensorRT อยู่ระหว่างพัฒนา)
5. สำรอง กู้คืน และอัปเกรด Project · อัปเดตโปรแกรม
6. แก้ปัญหาที่พบบ่อย — [TROUBLESHOOTING.md](TROUBLESHOOTING.md), [FAQ.md](FAQ.md)
7. Workshop: ลูกค้านำข้อมูลของตนเอง (ใช้บนเครื่องลูกค้าเท่านั้น ห้ามนำออกไปนอกสถานที่โดยไม่ได้รับอนุญาตเป็นลายลักษณ์อักษร)

## ชุดเอกสารที่ส่งมอบ

- Quick Start, Installation Manual, User Manual (TH / EN), Hardware Requirements, Troubleshooting, FAQ ในโฟลเดอร์นี้
- Sample Dataset / Sample Project / Sample Workflow (`03-VISION-FORGE/samples/`, ติดป้ายว่าเป็นข้อมูลตัวอย่าง)
- Release Notes (`00-MASTER/RELEASE_NOTES.md`)
- แบบประเมินหลังอบรม (ทีมสอนจัดทำ)

## การเตรียมก่อนอบรม (Checklist ฝั่งลูกค้า)

- [ ] เครื่องตาม [HARDWARE_REQUIREMENTS.md](HARDWARE_REQUIREMENTS.md) ต่อคนหรือต่อกลุ่ม
- [ ] ติดตั้งโปรแกรมไว้ก่อน (ติดตั้งรายผู้ใช้ ไม่ต้องใช้สิทธิ์ Administrator) และ AI Engine (ถ้าไม่มีอินเทอร์เน็ตใช้ชุดออฟไลน์ ดู INSTALLATION_MANUAL ข้อ 5.1)
- [ ] License สำหรับการอบรม (ออกโดยทีมขาย)
- [ ] ตัวอย่างภาพจากงานจริงของลูกค้า 1 ชุด (ถ้าต้องการ Workshop วันที่ 2)

## ยังต้องให้เจ้าของโปรเจกต์ / ทีมขายตัดสินใจ

- ระยะเวลาและรูปแบบ (Onsite / Online) และจำนวนผู้เรียนต่อรอบ
- ผู้สอนและใบรับรองการอบรม
- วิดีโอประกอบ (BT-06.04.11) และหลักสูตร Data Station (BT-06.04.12) ยังไม่ได้จัดทำ
