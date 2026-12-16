# Pricing Strategy — รายการตัดสินใจ

**รหัสงาน:** BT-06.05.09 Pricing Strategy
**สถานะ:** ร่าง — ยังไม่ผ่านการอนุมัติของเจ้าของโปรเจกต์

> เอกสารนี้ **ไม่มีตัวเลขราคา** และต้องไม่มีตลอดไป ราคาจริงและส่วนลดเก็บนอก Git (กติกา: ไม่แสดงราคาบนเว็บไซต์ ใช้ Contact Sales) ใช้เอกสารนี้เป็นรายการคำถามให้เจ้าของโปรเจกต์ตัดสิน

## 1. สิ่งที่ตกลงแล้ว (ใช้เป็นกรอบ)

| เรื่อง | ค่า | ที่มา |
|---|---|---|
| Vision Forge Lite | ทดลองใช้ฟรี (จำนวนวันตามที่ระบุในสิทธิ์ใช้งาน / ฝ่ายขายแจ้ง — ยังขัดกันระหว่างแอปกับ server) | [FEATURE_MATRIX.md](../FEATURE_MATRIX.md), [FAQ.md](../../03-VISION-FORGE/docs/user/FAQ.md) |
| Vision Forge Professional | รายปี · 1 Active Device ต่อ Seat | FEATURE_MATRIX §1 |
| Vision Forge Enterprise | Lifetime · ตามสัญญา | FEATURE_MATRIX §1 |
| Vision Runtime Free / Pro | Free: single-model ไม่จำกัดเครื่อง · Pro: multi-model + API (ยังไม่มีผลิตภัณฑ์) | FEATURE_MATRIX §3 |
| การแสดงราคา | ไม่แสดงบนเว็บและในโปรแกรม · Contact Sales | AGENTS.md, FAQ ข้อ 11 |

## 2. คำถามให้เจ้าของโปรเจกต์ตัดสิน

### โครงสร้างราคา
- [ ] Professional คิดต่อ Seat ต่อปีอย่างเดียว หรือมีแพ็กหลาย Seat
- [ ] Enterprise Lifetime: ค่าสิทธิ์ครั้งเดียว + Maintenance รายปีแยก หรือรวม (ผูกกับคำถาม "Lifetime ครอบคลุมอัปเดตหรือไม่" ใน [COMMERCIAL_LICENSE_REVIEW.md](COMMERCIAL_LICENSE_REVIEW.md))
- [ ] ขายแยกหรือรวม: Training Package, Support Agreement, Maintenance Agreement, งานติดตั้งที่ไซต์, งาน Pilot
- [ ] Vision Runtime Pro: ขายเมื่อพร้อมเท่านั้น หรือรับจองล่วงหน้า (ถ้ารับจองต้องระบุว่ายังไม่พร้อมส่งมอบ)
- [ ] Customer Pilot คิดค่าบริการหรือไม่ และหักเป็นส่วนลดเมื่อซื้อจริงหรือไม่

### กลุ่มลูกค้าและส่วนลด
- [ ] ราคาสำหรับสถาบันการศึกษา / หน่วยงานวิจัย / หน่วยงานรัฐ
- [ ] ส่วนลดตามจำนวน Seat และสัญญาหลายปี
- [ ] ผู้มีอำนาจอนุมัติส่วนลด และเพดานส่วนลดที่ฝ่ายขายให้ได้เอง
- [ ] ราคาสำหรับ Beta Tester ที่ซื้อต่อ

### เงื่อนไขการค้า
- [ ] สกุลเงิน และราคารวม / ไม่รวม VAT
- [ ] เงื่อนไขชำระเงิน (งวด, เครดิต) และอายุใบเสนอราคา
- [ ] นโยบายต่ออายุ: แจ้งล่วงหน้ากี่วัน ราคาเปลี่ยนได้หรือไม่
- [ ] นโยบายคืนเงิน (ถ้ามี) — ต้องสอดคล้องกับข้อ 12 ของสัญญา

### ข้อมูลที่ต้องมีก่อนตั้งราคา
- [ ] ต้นทุน: Support ต่อลูกค้า, Code Signing, เซิร์ฟเวอร์ License / Update, ค่า License ของ AI Framework ถ้ามี (L-01 Ultralytics Enterprise License — [AI_LICENSE_REVIEW.md](../AI_LICENSE_REVIEW.md))
- [ ] ผลจาก Closed Beta / Pilot เรื่องมูลค่าที่ลูกค้าได้รับ (จาก [CUSTOMER_FEEDBACK_FORM.md](CUSTOMER_FEEDBACK_FORM.md))
- [ ] การเปรียบเทียบตลาด (ทำนอก Git)

## 3. ข้อห้าม

- ห้ามใส่ตัวเลขราคาในไฟล์ใดของ repository รวมถึงตัวอย่างใบเสนอราคา
- ห้ามตั้งราคาหรือสัญญาส่งมอบฟีเจอร์ที่อยู่ระหว่างพัฒนา (ONNX / OpenVINO / TensorRT / `.btpkg` / Vision Runtime / Detection และ Segmentation แบบครบเส้นทาง) โดยไม่ระบุว่าเป็น Roadmap
