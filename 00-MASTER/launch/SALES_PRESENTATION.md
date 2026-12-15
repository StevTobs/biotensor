# Sales Presentation — โครงสไลด์และ Speaker Notes

**รหัสงาน:** BT-06.05.10 Sales Presentation
**สถานะ:** ร่าง — ยังไม่ผ่านการอนุมัติของเจ้าของโปรเจกต์

ความยาวเป้าหมาย 20–25 นาที + Demo ([PRODUCT_DEMO_SCRIPT.md](PRODUCT_DEMO_SCRIPT.md)) · สีและโลโก้ตาม [Brand Guideline](../../07-SHARED/brand-assets/BRAND_GUIDELINE.md) (Deep Ink `#070E19`, Mint `#39E6B0`)

**กติกาสำหรับผู้นำเสนอ**
- ไม่พูดหรือแสดงราคา — "ติดต่อฝ่ายขาย (Contact Sales) เพื่อรับใบเสนอราคา"
- สิ่งที่อยู่ระหว่างพัฒนาต้องพูดว่า "อยู่ระหว่างพัฒนา" ทุกครั้ง ไม่ให้วันส่งมอบที่ไม่ได้รับอนุมัติ
- ไม่มีโลโก้ลูกค้า คำรับรอง หรือตัวเลขความแม่นยำ ภาพหน้าจอที่ใช้ข้อมูลตัวอย่างต้องมีป้าย "ข้อมูลตัวอย่าง"

---

### สไลด์ 1 — ชื่อเรื่อง
**เนื้อหา:** BIOTENSOR AI FORGE — Computer Vision ที่ทำงานในองค์กรของคุณ · ชื่อผู้นำเสนอ · วันที่
**Speaker notes:** แนะนำตัวและวัตถุประสงค์: ให้เห็นว่าทีมของลูกค้าสร้างโมเดล Vision จากข้อมูลของตนเองได้ในเครื่องของตนเอง

### สไลด์ 2 — ปัญหา
**เนื้อหา:**
- งานตรวจด้วยสายตาใช้คนมาก ผลไม่สม่ำเสมอ
- เครื่องมือ AI ส่วนใหญ่ต้องส่งภาพขึ้น Cloud — ข้อมูลการผลิต / ฟาร์มเป็นความลับ
- จ้างทำโมเดลรายครั้ง แก้ไขเองไม่ได้ ไม่เป็นเจ้าของโมเดล
**Speaker notes:** ถามลูกค้าว่าปัจจุบันตรวจอย่างไรและข้อมูลภาพอยู่ที่ไหน จดคำตอบไว้ใช้ตอน Next Steps อย่าอ้างสถิติอุตสาหกรรมที่ไม่มีแหล่งอ้างอิง

### สไลด์ 3 — แนวทาง: Local AI / On-Premise
**เนื้อหา:**
- เตรียมข้อมูล ติดป้าย Train ประเมิน และ Export ทำในเครื่องของลูกค้า
- ใช้งานออฟไลน์ได้หลังเปิดใช้งานสิทธิ์ครั้งแรก (ตรวจสิทธิ์รายเดือนเมื่อมีเน็ต)
- ลูกค้าเป็นเจ้าของข้อมูลและโมเดลที่ Train (Commercial License Agreement ข้อ 6)
**Speaker notes:** เน้นว่าการเปิดใช้งานครั้งแรกและการติดตั้ง AI Engine ต้องใช้อินเทอร์เน็ต (มีชุดออฟไลน์สำหรับ AI Engine แต่การเปิดใช้งานสิทธิ์ยังต้องต่อ License Server) ถ้าลูกค้าเป็นระบบ Air-gapped ทั้งหมด ให้บอกว่ายังรอตัดสินใจ (D-07) และรับเป็นความต้องการ

### สไลด์ 4 — Product Lineup และสถานะจริง
**เนื้อหา:**

| ผลิตภัณฑ์ | ทำอะไร | สถานะ |
|---|---|---|
| Vision Forge (Windows) | เตรียมข้อมูล Train ประเมิน Export | v0.1.0 — Classification ครบเส้นทาง · Detection / Segmentation อยู่ระหว่างพัฒนา |
| Vision Runtime | รันโมเดลในหน้างาน รวมออฟไลน์ | อยู่ระหว่างพัฒนา |
| License Manager / Business Console | จัดการสิทธิ์ ผู้ใช้ อัปเดต | ใช้งานภายใน |
| TGTS | ติดตามการเติบโตของปลาทับทิมจากภาพ | ผลิตภัณฑ์แยก (มีหน้าแนะนำบนเว็บ) |
| Enterprise Services | โซลูชันรายลูกค้า อบรม | Contact Sales |

**Speaker notes:** อ่านคอลัมน์สถานะตรงๆ ความน่าเชื่อถือสำคัญกว่าการขายเกิน ถ้าลูกค้าถาม Export ONNX / OpenVINO / TensorRT: "อยู่ระหว่างพัฒนา รุ่นนี้ Export แบบ Native ของ BIOTENSOR และทดสอบโมเดลในโปรแกรมได้"

### สไลด์ 5 — Workflow
**เนื้อหา:** นำเข้าภาพ → ติดป้าย → Train (GPU / CPU) → Evaluation (Confusion Matrix, ผลราย Class) → Export (Native) → ทดสอบกับภาพใหม่ · Workflow Designer: Input → Model → Output พร้อมผลเชิงตัวเลข (จำนวน, พื้นที่, ความมั่นใจเฉลี่ย, CSV)
**Speaker notes:** โปรแกรมแบ่ง Train / Validation / Test 70/15/15 และตั้งค่าตามเครื่องให้อัตโนมัติ Advanced Mode มีใน Professional ต่อด้วย Demo ได้เลย

### สไลด์ 6 — ความทนทานในการใช้งานจริง
**เนื้อหา:** บันทึกอัตโนมัติ · กู้คืนหลังโปรแกรมปิดไม่ปกติ · Train ต่อหลังถูกขัดจังหวะ · ลด Batch เองเมื่อหน่วยความจำ GPU / RAM ไม่พอ · สำรอง / ย้าย Project · ติดตั้งไม่ต้องใช้สิทธิ์ Administrator และติดตั้งแบบ Silent ได้
**Speaker notes:** ทั้งหมดมี test อัตโนมัติใน [BT-06.02_SECURITY_QA.md](../qa/BT-06.02_SECURITY_QA.md) §2 · ยังไม่ได้ทดสอบถอดปลั๊กเครื่องจริง อย่าพูดเกินว่า "ทดสอบไฟดับจริงแล้ว"

### สไลด์ 7 — Security และ Privacy
**เนื้อหา:**
- ภาพ / Dataset / โมเดลไม่ถูกส่งขึ้น Cloud — License Server ไม่มีช่องทางรับไฟล์ (ตรวจใน CI)
- Telemetry แบบยินยอม ปิดเป็นค่าเริ่มต้น ไม่มีภาพหรือชื่อไฟล์
- อัปเดตตรวจลายเซ็นดิจิทัล (Ed25519) และ checksum ก่อนติดตั้ง
- ข้อมูลสิทธิ์ในเครื่องเข้ารหัส (Windows DPAPI) · Admin Console ใช้ 2FA
**Speaker notes:** ข้อจำกัดที่ต้องบอก: ตัวติดตั้งยังไม่มี Code Signing (Windows SmartScreen จะเตือน) และ Privacy Review / Security Review อย่างเป็นทางการยังไม่ลงนาม อ้างอิง [NO_CLOUD_UPLOAD.md](../architecture/NO_CLOUD_UPLOAD.md)

### สไลด์ 8 — Editions
**เนื้อหา:**

| | Lite | Professional | Enterprise |
|---|---|---|---|
| ประเภทสิทธิ์ | ทดลองใช้ฟรี (ระยะเวลาตามที่ระบุในสิทธิ์ใช้งาน / ฝ่ายขายแจ้ง) | รายปี | Lifetime ตามสัญญา |
| AI Node ใน Workflow | สูงสุด 2 | ไม่จำกัด | ไม่จำกัด |
| Advanced Mode / Live Camera / AI ช่วยติดป้าย | — | ● | ● |
| Support | เอกสาร / FAQ | ข้อเสนอ: Email | ตาม Support Agreement |
| ราคา | — | Contact Sales | Contact Sales |

**Speaker notes:** ใช้เฉพาะแถวที่ยืนยันได้ใน [FAQ.md](../../03-VISION-FORGE/docs/user/FAQ.md) ข้อ 12 ห้ามบอกจำนวนวันทดลอง (ยังขัดกันระหว่างแอปกับ server) ฟีเจอร์ของ License ดูได้ที่หน้าหลัก ส่วน "สิทธิ์ของคุณ"

### สไลด์ 9 — ความต้องการของเครื่อง
**เนื้อหา:** Windows 10/11 x64 · แนะนำ RAM 8 GB+ · GPU NVIDIA (Compute Capability 7.5+, VRAM 4 GB+) ไม่บังคับ — ใช้ CPU ได้แต่ช้ากว่า · พื้นที่ AI Engine GPU ~7 GB ว่าง / CPU ~2 GB ว่าง
**Speaker notes:** จาก [HARDWARE_REQUIREMENTS.md](../../03-VISION-FORGE/docs/user/HARDWARE_REQUIREMENTS.md) ทดสอบจริงบนเครื่องเดียว (Windows 11 + RTX 5050) ยังไม่มีผลบน Windows 10 — เสนอให้ลูกค้าลองใน Pilot

### สไลด์ 10 — Roadmap (อยู่ระหว่างพัฒนา)
**เนื้อหา:** Detection / Segmentation ครบเส้นทาง · Export ONNX / OpenVINO / TensorRT · Model Package `.btpkg` · Vision Runtime (Windows x64 → Ubuntu → Jetson / Hailo ตามข้อเสนอ) · Code Signing
**Speaker notes:** ไม่ให้วันที่ เว้นแต่เจ้าของโปรเจกต์อนุมัติ บอกว่าเป็นข้อเสนอที่อาจเปลี่ยน

### สไลด์ 11 — การเริ่มต้นกับเรา
**เนื้อหา:** 1) คุยโจทย์และตัวอย่างงาน 2) Demo บนเครื่องลูกค้าด้วยข้อมูลตัวอย่าง 3) Customer Pilot พร้อมเกณฑ์ตรวจรับที่ตกลงร่วมกัน 4) ใบเสนอราคา + อบรม (Enterprise Training Package)
**Speaker notes:** Pilot ใช้ข้อมูลลูกค้าบนเครื่องลูกค้าเท่านั้น ([ALPHA_BETA_PILOT_PLAN.md](ALPHA_BETA_PILOT_PLAN.md) §7) ความแม่นยำขึ้นกับข้อมูลและการติดป้าย — ไม่รับประกันตัวเลขล่วงหน้า

### สไลด์ 12 — Next Steps / ติดต่อ
**เนื้อหา:** ติดต่อฝ่ายขาย (Contact Sales) ที่ https://biotensor.tech · `[อีเมล / โทรศัพท์ฝ่ายขาย]`
**Speaker notes:** สรุปสิ่งที่ลูกค้าเล่าในสไลด์ 2 นัดวัน Pilot หรือส่งแบบสอบถามโจทย์

---

## ยังต้องทำก่อนใช้จริง
- [ ] เจ้าของโปรเจกต์อนุมัติข้อความทุกสไลด์
- [ ] ภาพหน้าจอจาก v0.1.0 ด้วยข้อมูลตัวอย่าง (มีภาพใน `03-VISION-FORGE/docs/evidence/BT-04-CORE/`) ติดป้าย "ข้อมูลตัวอย่าง"
- [ ] ข้อมูลติดต่อฝ่ายขาย
- [ ] ทำเป็นไฟล์สไลด์จริง
