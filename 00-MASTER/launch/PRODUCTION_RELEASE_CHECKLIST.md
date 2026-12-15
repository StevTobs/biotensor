# Production Release v1.0.0 — Gate Checklist

**รหัสงาน:** BT-06.05.15 Production Release v1.0.0
**สถานะ:** ร่าง — ยังไม่ผ่านการอนุมัติของเจ้าของโปรเจกต์ · **ยังไม่พร้อม release — มี blocker เปิดอยู่**

ใช้คู่กับ [MVP_VS_PRODUCTION.md](MVP_VS_PRODUCTION.md) · สถานะอ้างจาก [BT-06.02_SECURITY_QA.md](../qa/BT-06.02_SECURITY_QA.md) (ฉบับ 2026-12-16), [RELEASE_NOTES.md](../RELEASE_NOTES.md), [BT-06.03-FORGE_INSTALLER.md](../../03-VISION-FORGE/docs/BT-06.03-FORGE_INSTALLER.md), [NO_CLOUD_UPLOAD.md](../architecture/NO_CLOUD_UPLOAD.md) · ต้องตรวจสถานะซ้ำกับ repository จริงก่อนลงนาม

สัญลักษณ์: ⛔ blocker (ต้องปิดก่อน v1.0.0) · ⚠️ ต้องตัดสินใจว่าเป็น blocker หรือข้อจำกัดที่ประกาศ · ✅ มีหลักฐานแล้ว

## 1. Blocker ที่ต้องใช้คน / เจ้าของโปรเจกต์

| # | รายการ | สถานะปัจจุบัน | ปิดเมื่อ | ที่มา |
|---|---|---|---|---|
| 1 | ⛔ Code Signing Certificate | ยังไม่มี SmartScreen เตือนตอนติดตั้ง | ซื้อใบรับรอง ยืนยันตัวตนบริษัท ลงนามตัวติดตั้ง และทดสอบบนเครื่องสะอาด | 06.02.31 |
| 2 | ⛔ Independent Code Review | ยังไม่มีผู้ review อิสระและ CODEOWNERS | กำหนดผู้ review และมีรายงานลงนาม | 06.02.10 |
| 3 | ⛔ Privacy Review sign-off (PDPA) | ร่างพร้อม รอเจ้าของ / ที่ปรึกษากฎหมายรับรอง | มีผู้ลงนามรับรอง | 06.02.32 |
| 4 | ⛔ Security Review ก่อน Release | มีของ License Manager และ Runtime (เอกสาร) · **ยังไม่มีของ Vision Forge desktop / host** และไม่มี release gate ที่มีผู้ลงนาม | เขียน Security Review ของ Forge + ผู้ลงนาม | 06.02.33 |
| 5 | ⛔ จำนวนวันทดลอง Lite ขัดกัน | แอป 90 วัน · server / เว็บ 7 วัน | เลือกค่าเดียวและแก้แอป server เว็บ และเอกสาร | QUICK_START / FAQ หมายเหตุ |
| 6 | ⛔ Commercial License Agreement / EULA ผ่านนักกฎหมาย | สัญญาเป็นร่าง 0.1 · D-03–D-07 ยังเปิด · ชื่อนิติบุคคลยังไม่มี | นักกฎหมายรับรอง ([COMMERCIAL_LICENSE_REVIEW.md](COMMERCIAL_LICENSE_REVIEW.md)) | BT-01.01.13 |
| 7 | ⛔ AI License L-03 (น้ำหนักจาก ImageNet) | อนุญาตชั่วคราว ให้นักกฎหมายประเมินก่อน Production Release | ผลประเมินจากนักกฎหมาย | [AI_LICENSE_REVIEW.md](../AI_LICENSE_REVIEW.md) |

## 2. Blocker ด้านการทดสอบ

| # | รายการ | สถานะปัจจุบัน | ปิดเมื่อ | ที่มา |
|---|---|---|---|---|
| 8 | ⛔ Soak 24 ชั่วโมง License Server | รันแค่ 60 วินาที | `loadtest.py --duration 86400` บน staging ผ่าน | 06.02.08 |
| 9 | ⛔ Performance baseline บน staging + PostgreSQL | มีเฉพาะ laptop + SQLite | วัดซ้ำและบันทึกใน [PERFORMANCE_BENCHMARK.md](PERFORMANCE_BENCHMARK.md) | 06.02.05 |
| 10 | ⛔ ทดสอบบนเครื่องอื่น | ทดสอบจริงเครื่องเดียว (Windows 11 + RTX 5050) · ยังไม่มี Windows 10 / เครื่องไม่มี GPU จริง | ผ่านบนเครื่องที่กำหนดใน Alpha / Beta | HARDWARE_REQUIREMENTS §1 |
| 11 | ⛔ Internal Alpha และ Closed Beta ผ่านเกณฑ์ออก | ยังไม่เริ่ม | ตาม [ALPHA_BETA_PILOT_PLAN.md](ALPHA_BETA_PILOT_PLAN.md) | BT-06.05.01–02 |
| 12 | ⚠️ NSIS ล้มเหลวกลางทาง | ยังไม่ได้ทดสอบ | ทดสอบและบันทึกผล | 06.02.21 |
| 13 | ⚠️ ถอดปลั๊กเครื่องจริงระหว่าง Train | ทดสอบด้วยการ kill process แล้ว ยังไม่ถอดปลั๊กจริง | ทดสอบจริง 1 รอบ | FAQ ข้อ 21 |
| 14 | ⚠️ จับ traffic เครือข่ายของแอปที่ติดตั้งจริง | ยังไม่มี (มีแค่ตรวจโค้ดแบบ regex + test server) | บันทึก traffic ระหว่างใช้ Forge ครบเส้นทาง ไม่มีการส่ง Customer Data | NO_CLOUD_UPLOAD §3 |
| 15 | ⚠️ Memory ของ Engine / Forge ระยะยาว | วัดเฉพาะ License Server | Train ต่อเนื่องระยะยาวไม่มีหน่วยความจำรั่ว | 06.02.07 |

## 3. ขอบเขตผลิตภัณฑ์ที่ต้องตัดสินว่าอยู่ใน v1.0.0 หรือไม่

| # | รายการ | สถานะ | ตัดสินใจ |
|---|---|---|---|
| 16 | ⚠️ Vision Runtime | ไม่มีโค้ดใน main | [ ] อยู่ใน v1.0.0 (blocker) · [ ] แยกเป็นรุ่นภายหลัง |
| 17 | ⚠️ Export ONNX / OpenVINO / TensorRT / `.btpkg` | อยู่ระหว่างพัฒนา (BT-05) | [ ] blocker · [ ] ประกาศเป็นข้อจำกัด |
| 18 | ⚠️ Detection / Segmentation ครบเส้นทาง | หน้า Dataset รุ่นนี้รองรับเฉพาะ Classification | [ ] blocker · [ ] v1.0.0 = Classification เท่านั้น |
| 19 | ⚠️ Air-gapped Activation (D-07) | การเปิดใช้งานครั้งแรกต้องต่อ License Server | [ ] blocker · [ ] ไม่รองรับในรุ่นแรก |
| 20 | ⚠️ ปุ่มเปิด / ปิด Telemetry ในแอป | ยังไม่มี (จึงไม่ส่งอะไร) | [ ] ทำก่อน · [ ] ไม่ใช้ Telemetry ใน v1.0.0 |
| 21 | ⚠️ ดาวน์โหลดอัปเดตอัตโนมัติ / Rollback รุ่นโปรแกรมอัตโนมัติ | ยังไม่มี (ทำเองได้ด้วยมือ) | [ ] ยอมรับเป็นข้อจำกัด |
| 22 | ⚠️ ลงลายเซ็นชุดออฟไลน์ AI Engine | `offline-pack.json` ยังไม่ลงลายเซ็น · ชุด CUDA ยังไม่ได้สร้างจริง | [ ] ลงลายเซ็นด้วยกุญแจ Update · [ ] รอ Code Signing |
| 23 | ⚠️ Dependency audit ของ Website (4 รายการ moderate ผ่าน astro) | รอ astro ออกรุ่นแก้ · ใช้ตอน build เท่านั้น | [ ] ยอมรับความเสี่ยงพร้อมเหตุผล |

## 4. สิ่งที่มีหลักฐานแล้ว (ตรวจซ้ำก่อนลงนาม)

- ✅ Unit / Integration / E2E / Regression รันใน CI ทุก PR (06.02.01–04)
- ✅ Failure scenarios: เน็ตหลุด, License Server ล่ม, ดับกลาง Train (kill process), GPU / RAM / Disk เต็ม, Dataset / Model เสีย, App crash, Project recovery (06.02.11–22 ยกเว้นข้อที่ "บางส่วน")
- ✅ Authentication, Encryption, Secret Management, Dependency Audit, SBOM, Input Validation, Secure Model Loading, Secure Update (06.02.23–30)
- ✅ ไม่มี endpoint รับไฟล์ / ภาพ และตรวจโค้ดส่งข้อมูลออกใน CI (BT-06.01.15)
- ✅ Disaster Recovery drill (กู้ได้ 22 วินาที ไม่รวมเตรียมเครื่อง / DNS)

## 5. งานเอกสารและการปล่อยรุ่น

- [ ] [RELEASE_NOTES.md](../RELEASE_NOTES.md) มีหัวข้อ v1.0.0 พร้อมข้อจำกัดที่ทราบทั้งหมด และ `release_notes` ใน Update Server ตรงกัน
- [ ] คู่มือผู้ใช้ทุกฉบับอัปเดตเป็น v1.0.0 (Quick Start, Installation, User Manual TH / EN, Hardware, Troubleshooting, FAQ)
- [ ] Feature Matrix แยกฟีเจอร์ที่ส่งมอบออกจาก Roadmap
- [ ] ตัวติดตั้งสร้างจาก tag ที่ระบุได้ และ SHA-256 ใน manifest ที่ลงลายเซ็น
- [ ] หน้า Download และหน้าผลิตภัณฑ์บนเว็บตรงกับ v1.0.0 (ไม่มีราคา)
- [ ] Support / Maintenance Agreement ผ่านนักกฎหมาย และทีม Support พร้อม
- [ ] แผน Rollback (ติดตั้งรุ่นก่อนหน้าทับ) ทดสอบแล้วกับตัวติดตั้งที่ลงนาม

## 6. ลงนามอนุมัติ Release

| บทบาท | ชื่อ | วันที่ | ผล |
|---|---|---|---|
| เจ้าของโปรเจกต์ | | | |
| QA / Release Engineer | | | |
| ผู้ review อิสระ | | | |
| Security Review | | | |
| Privacy / กฎหมาย | | | |
