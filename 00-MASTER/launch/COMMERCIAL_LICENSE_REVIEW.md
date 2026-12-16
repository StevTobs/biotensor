# Commercial License Review — รายการตัดสินใจ

**รหัสงาน:** BT-06.05.08 Commercial License Review
**สถานะ:** ร่าง — ยังไม่ผ่านการอนุมัติของเจ้าของโปรเจกต์

ทบทวน [COMMERCIAL_LICENSE_AGREEMENT.md](../COMMERCIAL_LICENSE_AGREEMENT.md) (BT-01.01.13 ฉบับ 0.1 ร่าง) กับสิ่งที่ระบบทำจริงใน v0.1.0 ก่อนส่งนักกฎหมาย เอกสารนี้ไม่แก้สัญญา เป็นรายการคำถามให้เจ้าของโปรเจกต์ตอบ

## 1. เรื่องที่สัญญายังเว้นว่าง (§15 ของสัญญา)

- [ ] ชื่อนิติบุคคลผู้ให้สิทธิ์ (ข้อ 1) — ยังไม่มีใน repo
- [ ] Enterprise Lifetime ครอบคลุมอัปเดตหรือไม่ (ข้อ 3) — กระทบ [MAINTENANCE_AGREEMENT_DRAFT.md](MAINTENANCE_AGREEMENT_DRAFT.md)
- [ ] ระยะเวลาสิทธิ์ Vision Runtime Pro (ข้อ 3) — Runtime ยังไม่มีรุ่นใน main อาจเลื่อนไปสัญญาฉบับหลัง
- [ ] ระยะรับประกัน (ข้อ 9.1) และเพดานความรับผิด (ข้อ 10.1)
- [ ] กฎหมายที่ใช้บังคับ และฉบับภาษาอังกฤษ (ข้อ 14)
- [ ] ผลตรวจ License ของ AI Framework / Pretrained Model L-01–L-03 ([AI_LICENSE_REVIEW.md](../AI_LICENSE_REVIEW.md)) — โมเดลใน v0.1.0 ใช้น้ำหนักตั้งต้น ImageNet (L-03)

## 2. ข้อตัดสินใจ D-xx ที่ยังเปิด เทียบกับพฤติกรรมของ v0.1.0

ระบบ v0.1.0 ใช้ค่าบางข้อไปแล้ว แต่ [FEATURE_MATRIX.md](../FEATURE_MATRIX.md) §4 ยังระบุว่ารอตัดสินใจ ต้องยืนยันหรือแก้ให้ตรงกันก่อนลงนามกับลูกค้า

| รหัส | เรื่อง | สิ่งที่ v0.1.0 ทำ (จากคู่มือผู้ใช้) | ต้องตัดสินใจ |
|---|---|---|---|
| — | จำนวนวันทดลอง Lite | แอปเขียน 90 วัน · server / เว็บใช้ 7 วัน ([FAQ.md](../../03-VISION-FORGE/docs/user/FAQ.md) หมายเหตุ) | [ ] เลือกค่าเดียวและแก้ทุกจุด (แอป, server `TRIAL_DAYS`, เว็บ, Feature Matrix, Product Portfolio) |
| D-02 | วันเริ่มนับ | เริ่มนับวันที่เปิดใช้งาน (QUICK_START §3) | [ ] ยืนยัน |
| D-03 | หลังหมดอายุ | อ่านอย่างเดียว เปิด Project / Export เดิม และสำรองได้ (FAQ ข้อ 8) | [ ] ยืนยันให้ตรงกับข้อ 12.1 ของสัญญา |
| D-04 | Offline Grace Period | พลาดรอบตรวจรายเดือนใช้ต่อได้ 14 วัน (FAQ ข้อ 6) | [ ] ยืนยัน 14 วัน หรือกำหนดต่างกันสำหรับ Enterprise |
| D-05 | ย้ายเครื่อง | ย้ายเองได้ สูงสุด 3 ครั้งต่อ 365 วัน (FAQ ข้อ 9) | [ ] ยืนยัน |
| D-06 | ใช้โมเดลจาก Lite เชิงพาณิชย์ | ยังไม่กำหนด FAQ ให้ติดต่อฝ่ายขาย | [ ] เลือกตัวเลือก ก หรือ ข ของข้อ 6.4 |
| D-07 | Air-gapped | Activate ครั้งแรกยังต้องต่อ License Server · มีชุดออฟไลน์เฉพาะ AI Engine | [ ] เลือก ก / ข / ค · ถ้า "ยังไม่รองรับ" ต้องเขียนในใบเสนอราคาและ Sales Presentation |
| D-08 | จำกัด Dataset / Workflow ของ Lite | — | [ ] ยืนยัน |
| D-09 | Lite รองรับ Segmentation | รุ่นนี้ติดป้าย / Train ได้เฉพาะ Classification ทุก Edition | [ ] ตัดสินพร้อมแผน Detection / Segmentation |
| D-10 | Runtime ต้อง Activate | Runtime ยังไม่มี | [ ] เลื่อนได้จนกว่า Runtime พร้อม |
| D-01 | ชื่อ Edition | Forge: Lite / Professional / Enterprise | [ ] ยืนยันชื่อที่ใช้ใน License key และสัญญา |

## 3. ความสอดคล้องกับระบบจริง

- [ ] ข้อ 4.5 (ข้อมูลที่ส่งเพื่อตรวจสิทธิ์) — FAQ ข้อ 2 ระบุว่าส่งอีเมล รหัสผ่าน License ที่เลือก และ**ชื่อคอมพิวเตอร์** ให้ตรวจว่าสัญญาครอบคลุมชื่อคอมพิวเตอร์และอีเมลแล้ว (สัญญาเขียน "Hardware Fingerprint")
- [ ] ข้อ 8.2 Telemetry แบบ Opt-in — ตรงกับระบบ (ปิดเป็นค่าเริ่มต้น และ v0.1.0 ยังไม่มีปุ่มเปิด)
- [ ] ข้อ 7.2 Third-party Notices / SBOM — มี SBOM CycloneDX ใน CI แล้ว (BT-06.02.27) ต้องตัดสินว่าส่งมอบให้ลูกค้าในรูปแบบใด
- [ ] ข้อ 11 อัปเดตผ่านช่องทางลงลายเซ็น — manifest ลงลายเซ็น Ed25519 แล้ว แต่ตัวติดตั้งยังไม่มี Code Signing
- [ ] ข้อ 2.2 / Order Form อ้าง Feature Matrix ฉบับใด — ฉบับ 0.1 มีข้อ 🟡 หลายรายการที่ยังไม่มีในซอฟต์แวร์ (เช่น ONNX, TensorRT, Hailo) ต้องแยก "ฟีเจอร์ที่ส่งมอบ" ออกจาก "Roadmap" ในเอกสารแนบ
- [ ] ข้อ 9.2 ไม่รับประกันความแม่นยำ — ใช้ข้อความเดียวกันใน Pilot Agreement และ Sales Presentation
- [ ] EULA (BT-02.01.18) ต้องไม่ขัดกับสัญญานี้ — ตรวจคู่กัน
- [ ] Privacy Review (BT-06.02.32) ยังรอรับรอง — ต้องเสร็จก่อนใช้ข้อ 8 กับลูกค้า

## 4. เอกสารที่ส่งนักกฎหมายพร้อมกัน

- [ ] [COMMERCIAL_LICENSE_AGREEMENT.md](../COMMERCIAL_LICENSE_AGREEMENT.md)
- [ ] EULA, Privacy Policy, Terms of Service (BT-02.01.16–18)
- [ ] [SUPPORT_AGREEMENT_DRAFT.md](SUPPORT_AGREEMENT_DRAFT.md), [MAINTENANCE_AGREEMENT_DRAFT.md](MAINTENANCE_AGREEMENT_DRAFT.md)
- [ ] [QUOTATION_TEMPLATE.md](QUOTATION_TEMPLATE.md) (เงื่อนไขท้ายใบเสนอราคา)
- [ ] ข้อตกลง Beta / Pilot (ยังไม่ได้ร่าง — [ALPHA_BETA_PILOT_PLAN.md](ALPHA_BETA_PILOT_PLAN.md))
- [ ] หนังสือยินยอมเผยแพร่ Reference Case (ยังไม่ได้ร่าง)

## 5. ผู้ลงนามทบทวน

| บทบาท | ชื่อ | วันที่ | ผล |
|---|---|---|---|
| เจ้าของโปรเจกต์ | | | |
| ที่ปรึกษากฎหมาย | | | |
