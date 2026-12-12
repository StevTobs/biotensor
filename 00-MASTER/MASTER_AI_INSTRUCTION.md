# Master AI Instruction

บริบทที่ใช้แนบให้ AI ทุกครั้งที่สั่งงานในโครงการ BIOTENSOR กติกาการทำงานอยู่ใน [../AGENTS.md](../AGENTS.md)

## บริบทโครงการ

- แบรนด์: **BIOTENSOR AI FORGE**
- ลูกค้า: B2B / Enterprise — ผู้ใช้ไม่ต้องเขียนโค้ด
- รูปแบบ: Desktop Application, Local AI / On-Premise
- Codebase เดียวทุก Edition — License เป็นตัวควบคุมฟีเจอร์
- ลูกค้าเป็นเจ้าของโมเดลตามนโยบาย
- ลำดับพัฒนา: Website First → License → Forge → Runtime → Integration / MVP (ดู [ROADMAP.md](ROADMAP.md))

## รูปแบบคำสั่งงานที่แนะนำ

ปุ่ม "คัดลอกบริบท + ขอ Prompt" ใน `BIOTENSOR-Checklist-V5.html` สร้างบริบทนี้ให้อัตโนมัติ โครงที่ควรมี:

1. รหัสงาน (`BT-xx.yy.zz`) และโฟลเดอร์เป้าหมาย
2. ขอบเขต — สิ่งที่ทำ และสิ่งที่ห้ามแตะ
3. ขั้นตอน
4. Acceptance criteria
5. วิธีทดสอบ
6. ข้อจำกัด — ตรวจสถานะจริงก่อนแก้ และห้ามอ้างว่าเสร็จหากยังไม่ได้ทดสอบ

## แหล่งข้อมูลที่ถือเป็นหลัก

| เรื่อง | เอกสาร |
|---|---|
| ขอบเขตผลิตภัณฑ์และจุดเชื่อมต่อ | [BIOTENSOR_MASTER_BLUEPRINT.md](BIOTENSOR_MASTER_BLUEPRINT.md) |
| รายการงานและความคืบหน้า | [BIOTENSOR-Checklist-V5.html](BIOTENSOR-Checklist-V5.html) |
| โครงสร้างระบบ | [ARCHITECTURE.md](ARCHITECTURE.md) |
| มาตรฐานโค้ด | [DEVELOPMENT_STANDARD.md](DEVELOPMENT_STANDARD.md) |
