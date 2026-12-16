# BT-06.05 Commercial Launch — ดัชนีเอกสาร

**รหัสงาน:** BT-06.05.01–BT-06.05.17 · **ฉบับ:** 0.1 (2026-12-16)
**สถานะ:** ร่าง — ยังไม่ผ่านการอนุมัติของเจ้าของโปรเจกต์

เอกสารในโฟลเดอร์นี้เป็น **ร่าง** สำหรับเตรียมขายเชิงพาณิชย์ ข้อมูลผลิตภัณฑ์อ้างจากเอกสารใน repository เท่านั้น ไม่มีราคา (ใช้ Contact Sales) ไม่มีลูกค้า คำรับรอง หรือผลอ้างอิงที่แต่งขึ้น

## สถานะผลิตภัณฑ์ที่ใช้อ้างในทุกเอกสาร

| ผลิตภัณฑ์ | สถานะจริง (อ้างอิง) |
|---|---|
| Vision Forge desktop v0.1.0 (Windows 10/11 x64) | Internal Alpha ยังไม่เผยแพร่ให้ลูกค้าทั่วไป ([RELEASE_NOTES.md](../RELEASE_NOTES.md)) |
| Classification (นำเข้า → ติดป้าย → Train → Evaluate → Export Native) | เส้นทางที่ทดสอบครบที่สุด ([QUICK_START.md](../../03-VISION-FORGE/docs/user/QUICK_START.md)) |
| Detection / Instance Segmentation | สร้าง Project ได้ แต่หน้า Dataset รุ่นนี้แจ้งว่าการติดป้ายและ Train รองรับเฉพาะ Classification ([FAQ.md](../../03-VISION-FORGE/docs/user/FAQ.md) ข้อ 18) |
| Export | Native เท่านั้น · ONNX / OpenVINO / TensorRT / TFLite / `.btpkg` อยู่ระหว่างพัฒนา |
| Vision Runtime | อยู่ระหว่างพัฒนา ยังไม่มีรุ่นใน main |
| License Manager / Admin Console | 0.1.0 Internal |
| Website | ใช้งานอยู่ (https://biotensor.tech) |
| TGTS | โปรเจกต์แยก — เอกสารนี้ไม่แก้หรืออ้างผลของ TGTS |
| จำนวนวันทดลอง Lite | **ยังขัดกัน** (แอป 90 วัน / เว็บและ server 7 วัน) — ในเอกสารขายให้เขียน "ตามที่ระบุในสิทธิ์ใช้งาน / ฝ่ายขายแจ้ง" |

## ดัชนี

| รหัส | เอกสาร | ไฟล์ | สถานะ | เจ้าของโปรเจกต์ต้องตัดสินใจ / ทำ |
|---|---|---|---|---|
| BT-06.05.01 | Internal Alpha Test | [ALPHA_BETA_PILOT_PLAN.md](ALPHA_BETA_PILOT_PLAN.md) §2 | ร่างแผน · ยังไม่เริ่มทดสอบ | กำหนดผู้ทดสอบ ระยะเวลา และวันเริ่ม |
| BT-06.05.02 | Closed Beta Test | [ALPHA_BETA_PILOT_PLAN.md](ALPHA_BETA_PILOT_PLAN.md) §3 | ร่างแผน · ยังไม่เริ่ม | เลือกผู้ทดสอบภายนอก เงื่อนไขสิทธิ์ Beta ข้อตกลงรักษาความลับ |
| BT-06.05.03 | Customer Pilot | [ALPHA_BETA_PILOT_PLAN.md](ALPHA_BETA_PILOT_PLAN.md) §4 | ร่างแผน · ยังไม่มีลูกค้า Pilot | เลือกลูกค้า Pilot เกณฑ์ตรวจรับ และสัญญา Pilot (ผ่านฝ่ายกฎหมาย) |
| BT-06.05.04 | TGTS Reference Case | [REFERENCE_CASE_TEMPLATE.md](REFERENCE_CASE_TEMPLATE.md) | แม่แบบเท่านั้น | ใช้เมื่อ TGTS Pilot มีผลวัดจริงและได้รับอนุญาตจากฟาร์ม |
| BT-06.05.05 | Manufacturing Reference Case | [REFERENCE_CASE_TEMPLATE.md](REFERENCE_CASE_TEMPLATE.md) | แม่แบบเท่านั้น | ใช้เมื่อมีลูกค้าโรงงานที่ยินยอมเปิดเผย |
| BT-06.05.06 | Customer Feedback | [CUSTOMER_FEEDBACK_FORM.md](CUSTOMER_FEEDBACK_FORM.md) | ร่างแบบฟอร์ม | อนุมัติคำถาม ผู้รับผิดชอบเก็บแบบฟอร์ม ระยะเวลาเก็บข้อมูล |
| BT-06.05.07 | Performance Benchmark | [PERFORMANCE_BENCHMARK.md](PERFORMANCE_BENCHMARK.md) | มีตัวเลขจากเครื่อง dev บางส่วน | อนุมัติเครื่องทดสอบอ้างอิงและรายการที่ต้องวัดเพิ่ม |
| BT-06.05.08 | Commercial License Review | [COMMERCIAL_LICENSE_REVIEW.md](COMMERCIAL_LICENSE_REVIEW.md) | รายการคำถาม | ตอบ D-02–D-07 ชื่อนิติบุคคล และส่งนักกฎหมาย |
| BT-06.05.09 | Pricing Strategy | [PRICING_STRATEGY.md](PRICING_STRATEGY.md) | รายการคำถาม (ไม่มีตัวเลข) | กำหนดโมเดลราคาและนโยบายส่วนลด (เก็บนอก Git) |
| BT-06.05.10 | Sales Presentation | [SALES_PRESENTATION.md](SALES_PRESENTATION.md) | โครงสไลด์ + speaker notes | อนุมัติข้อความ เลือกภาพหน้าจอ และทำสไลด์จริง |
| BT-06.05.11 | Product Demo | [PRODUCT_DEMO_SCRIPT.md](PRODUCT_DEMO_SCRIPT.md) | สคริปต์ (ข้อมูลตัวอย่าง) | ซ้อม Demo บนเครื่องที่จะใช้จริงและยืนยันเวลา |
| BT-06.05.12 | Quotation Template | [QUOTATION_TEMPLATE.md](QUOTATION_TEMPLATE.md) | แม่แบบ ช่องราคาว่าง | ชื่อนิติบุคคล เลขผู้เสียภาษี เงื่อนไขชำระเงิน |
| BT-06.05.13 | Support Agreement | [SUPPORT_AGREEMENT_DRAFT.md](SUPPORT_AGREEMENT_DRAFT.md) | ร่าง ต้องผ่านฝ่ายกฎหมาย | ระดับบริการ เวลาตอบสนอง ช่องทาง |
| BT-06.05.14 | Maintenance Agreement | [MAINTENANCE_AGREEMENT_DRAFT.md](MAINTENANCE_AGREEMENT_DRAFT.md) | ร่าง ต้องผ่านฝ่ายกฎหมาย | Enterprise Lifetime ครอบคลุมอัปเดตหรือไม่ ระยะรองรับรุ่นเก่า |
| BT-06.05.15 | Production Release v1.0.0 | [PRODUCTION_RELEASE_CHECKLIST.md](PRODUCTION_RELEASE_CHECKLIST.md) | Gate checklist · ยังมี blocker | ซื้อ Code Signing, กำหนดผู้ review อิสระ, ลงนาม Privacy / Security Review |
| BT-06.05.16 | Shrimp hepatopancreas demo (ภาพ/วิดีโอ → ผลเชิงตัวเลข) | [SHRIMP_DEMO_PLAN.md](SHRIMP_DEMO_PLAN.md) | แผน · **ยังไม่ได้ทำ** | หาข้อมูลภาพจริงและผู้เชี่ยวชาญติดป้าย นิยามตัวเลขที่ต้องการ |
| BT-06.05.17 | แยก Functional MVP ออกจาก Production Release | [MVP_VS_PRODUCTION.md](MVP_VS_PRODUCTION.md) | ร่างตารางแยก | อนุมัติเกณฑ์ MVP และ v1.0.0 |

## กติกาที่ใช้กับทุกเอกสาร

- ไม่ใส่ราคา ใช้ "Contact Sales" ([AGENTS.md](../../AGENTS.md))
- ข้อมูล ภาพ และ Dataset ของลูกค้าอยู่ที่ไซต์ลูกค้าเท่านั้น ([NO_CLOUD_UPLOAD.md](../architecture/NO_CLOUD_UPLOAD.md))
- ภาพหรือข้อมูลที่ไม่ใช่ของจริงต้องติดป้าย "ตัวอย่าง"
- สัญญาทุกฉบับเป็นร่าง ต้องผ่านฝ่ายกฎหมาย และต้องไม่ขัดกับ [COMMERCIAL_LICENSE_AGREEMENT.md](../COMMERCIAL_LICENSE_AGREEMENT.md)
- ห้ามอ้างความสามารถที่ "อยู่ระหว่างพัฒนา" ว่าใช้ได้แล้ว
