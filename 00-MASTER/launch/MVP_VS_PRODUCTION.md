# แยก Functional MVP ออกจาก Production Release v1.0.0

**รหัสงาน:** BT-06.05.17 Separate Functional MVP from Production Release
**สถานะ:** ร่าง — ยังไม่ผ่านการอนุมัติของเจ้าของโปรเจกต์

ที่มา: MVP acceptance ใน [ROADMAP.md](../ROADMAP.md) — "Shrimp hepatopancreas demo — ภาพ / วิดีโอ → ผลเชิงตัวเลข โดยแยก Functional MVP ออกจาก Production Release v1.0.0"

## 1. นิยาม

| | Functional MVP | Production Release v1.0.0 |
|---|---|---|
| คำถามที่ตอบ | "ระบบทำงานครบหนึ่งเส้นทางและแสดงคุณค่าได้หรือไม่" | "ขายและส่งมอบให้ลูกค้าทั่วไปได้อย่างปลอดภัยและถูกต้องตามกฎหมายหรือไม่" |
| ผู้ใช้ | ทีมภายใน, ผู้ทดสอบ Beta, ลูกค้า Pilot ที่ลงนามข้อตกลง | ลูกค้าทั่วไปที่ซื้อผ่าน Order Form |
| ข้อตกลง | ข้อตกลง Beta / Pilot ระบุว่าเป็นซอฟต์แวร์ทดสอบ | Commercial License Agreement + EULA ที่ผ่านนักกฎหมาย |
| ข้อจำกัดที่ยอมรับได้ | มีได้ ถ้าประกาศใน Release Notes | เฉพาะที่เจ้าของโปรเจกต์อนุมัติว่าไม่ใช่ blocker |
| ผู้อนุมัติ | เจ้าของโปรเจกต์ | ผู้ลงนามทุกบทบาทใน [PRODUCTION_RELEASE_CHECKLIST.md](PRODUCTION_RELEASE_CHECKLIST.md) §6 |

## 2. ตารางแยกรายการ

สถานะปัจจุบันอ้างจาก [RELEASE_NOTES.md](../RELEASE_NOTES.md), [BT-06.02_SECURITY_QA.md](../qa/BT-06.02_SECURITY_QA.md) และคู่มือผู้ใช้ v0.1.0

| หมวด | Functional MVP ต้องมี | Production v1.0.0 ต้องมีเพิ่ม | สถานะปัจจุบัน |
|---|---|---|---|
| ติดตั้ง | ตัวติดตั้ง Windows ไม่ต้องใช้ Administrator · ติดตั้ง AI Engine | **ตัวติดตั้งลงนาม Code Signing** · ทดสอบบนเครื่องหลายสเปก / Windows 10 | MVP ✓ · Code Signing ✗ · หลายเครื่อง ✗ |
| สิทธิ์ใช้งาน | Activate ออนไลน์ · ใช้ออฟไลน์ · หมดอายุแล้วอ่านอย่างเดียว | ค่าที่ตัดสินแล้วและตรงกันทุกจุด (วันทดลอง, D-02–D-07) | MVP ✓ · วันทดลองขัดกัน ✗ · D-xx เปิด ✗ |
| เส้นทาง AI | Classification: นำเข้า → ติดป้าย → Train → Evaluate → Export Native → ทดสอบ | ตามขอบเขตที่เจ้าของตัดสินใน Checklist §3 (Detection / Segmentation / ONNX ฯลฯ) | Classification ✓ · Detection / Segmentation ✗ · ONNX / OpenVINO / TensorRT / `.btpkg` ✗ |
| ผลเชิงตัวเลข | Workflow สรุปจำนวน / พื้นที่ / ความมั่นใจ + CSV | — | ✓ (กับข้อมูลตัวอย่าง) |
| Shrimp hepatopancreas demo | ภาพ / วิดีโอกุ้ง → ตัวเลขที่นิยามร่วมกับผู้เชี่ยวชาญ เปรียบเทียบผลตามจริง | ไม่ใช่เงื่อนไขของ v1.0.0 (เป็นงาน Enterprise / Pilot) `[ยืนยัน]` | **ยังไม่ได้ทำ** ([SHRIMP_DEMO_PLAN.md](SHRIMP_DEMO_PLAN.md)) |
| Vision Runtime | ไม่จำเป็น (ทดสอบโมเดลใน Forge ได้) | `[ตัดสินใจ: รวมหรือแยกรุ่น]` | ไม่มีโค้ดใน main |
| การทดสอบอัตโนมัติ | Unit / Integration / E2E ใน CI | + Regression ทุก bug หลัง release | ✓ |
| Performance | ตัวเลขบนเครื่อง dev | Baseline บน staging + PostgreSQL · Soak 24 ชม. | dev ✓ · staging ✗ · 24 ชม. ✗ |
| Security | Auth, Encryption, Secure Update, Input Validation, SBOM | **Security Review ของ Forge ที่มีผู้ลงนาม** · Independent Code Review | อัตโนมัติ ✓ · ผู้ลงนาม ✗ · review อิสระ ✗ |
| Privacy | ไม่ส่ง Customer Data ขึ้น Cloud (บังคับใน CI) | **Privacy Review (PDPA) ลงนาม** · ตรวจ traffic ของแอปที่ติดตั้งจริง | CI ✓ · ลงนาม ✗ · traffic ✗ |
| กฎหมาย | ข้อตกลง Beta / Pilot | Commercial License Agreement, EULA, Support / Maintenance Agreement ผ่านนักกฎหมาย · AI License L-03 | ร่างทั้งหมด |
| อัปเดต | อัปเดตอัตโนมัติจาก manifest ลงลายเซ็น Ed25519 บน GitHub Releases · ดาวน์โหลดเบื้องหลังตรวจ SHA-256 · Rollback รุ่นโปรแกรมจากหน้า ตั้งค่า | ทดสอบตัวติดตั้งจริงครบวงจร (ติดตั้ง → อัปเดต → ย้อนกลับ) | โค้ด + unit test ✓ · ตัวติดตั้งจริง ✗ |
| เอกสาร | Quick Start, FAQ, Troubleshooting | ครบทุกฉบับและตรงกับ v1.0.0 · Release Notes v1.0.0 | v0.1.0 ✓ |
| ทดสอบกับผู้ใช้ | Internal Alpha | Closed Beta + Customer Pilot อย่างน้อย `[ ]` ราย | ยังไม่เริ่ม |
| Support | ทีมภายในตอบเอง | ระดับบริการตาม Support Agreement และผู้รับผิดชอบ | ร่าง |

## 3. ข้อสรุปที่เสนอ (รออนุมัติ)

1. **Functional MVP** = Vision Forge Classification ครบเส้นทาง + Workflow ผลเชิงตัวเลข + License ออนไลน์ / ออฟไลน์ + Shrimp hepatopancreas demo ที่ทำจริง — v0.1.0 ครบทุกข้อ **ยกเว้น Shrimp demo** ซึ่งยังไม่ได้ทำ
2. **Production v1.0.0** = MVP + ปิด blocker ⛔ ทั้งหมดใน [PRODUCTION_RELEASE_CHECKLIST.md](PRODUCTION_RELEASE_CHECKLIST.md) + ขอบเขตที่เจ้าของตัดสินในข้อ ⚠️
3. ห้ามเรียกรุ่นใดว่า "v1.0.0" หรือ "Production" ในเว็บไซต์ เอกสารขาย หรือใบเสนอราคา จนกว่าจะลงนามครบ

## 4. ที่เจ้าของโปรเจกต์ต้องตัดสินใจ

- [ ] ยืนยันนิยาม MVP ข้อ 3.1 (รวม Shrimp demo เป็นเงื่อนไข MVP ตาม ROADMAP หรือไม่)
- [ ] Vision Runtime / Export รูปแบบอื่น / Detection–Segmentation อยู่ใน v1.0.0 หรือไม่
- [ ] จำนวนลูกค้า Pilot ขั้นต่ำก่อน v1.0.0
