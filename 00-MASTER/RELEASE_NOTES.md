# Release Notes (BT-06.04.15)

บันทึกการเปลี่ยนแปลงที่ผู้ใช้และทีมขายอ่านได้ · รายละเอียดทางเทคนิคอยู่ใน git log และเอกสารของแต่ละงาน · **ยังไม่มีรุ่นที่ออกให้ลูกค้าทั่วไป** รุ่นด้านล่างเป็นรุ่นทดสอบภายใน

กติกา: ทุกรุ่นที่เผยแพร่ผ่าน Update Server (`/admin/releases`) ต้องมีหัวข้อในไฟล์นี้ และใส่ข้อความสั้นฉบับเดียวกันใน `release_notes` ของรุ่นนั้น (แสดงในหน้า Home ของแอปตอนมีอัปเดต) · ไม่ใส่ราคา

## Vision Forge 0.1.0 — Internal Alpha (ยังไม่เผยแพร่)

**ใหม่**

- Project: สร้าง เปิด ล่าสุด ตั้งค่า สำรอง นำเข้า/ส่งออก บันทึกอัตโนมัติ กู้คืนหลังโปรแกรมปิดไม่ปกติ Undo / Redo
- Dataset: นำเข้าภาพ วิดีโอ และ Annotation (YOLO / COCO / VOC / โฟลเดอร์ต่อ class) ตรวจคุณภาพภาพ หาภาพซ้ำ แบ่ง train / val / test เวอร์ชัน Dataset
- Annotation: Classification, Detection, Instance Segmentation พร้อม Auto Label และตัวช่วยวาด Segment
- Training: GPU / CPU, หยุดและทำต่อ, ลด batch อัตโนมัติเมื่อหน่วยความจำ GPU หรือ RAM ไม่พอ
- Evaluation และทดสอบโมเดล: Confusion Matrix, Precision–Recall, เปรียบเทียบรุ่น, รายงาน PDF, ทดสอบกับภาพ วิดีโอ กล้อง และวัดความเร็ว
- Export: โมเดลแบบ Native ของ BIOTENSOR พร้อมตรวจความสอดคล้องของผลหลัง Export · ONNX / OpenVINO / TensorRT / Deployment Package อยู่ระหว่างพัฒนา (BT-05) ยังไม่อยู่ในรุ่นนี้
- Workflow Designer: Input → Model → Output (Lite ใช้ AI Node ได้ 2 ตัว)
- ตัวติดตั้ง Windows แบบไม่ต้องใช้สิทธิ์ Administrator ติดตั้ง AI Engine (CUDA หรือ CPU) จากหน้า Home
- ตรวจอัปเดตที่ลงลายเซ็นจากหน้า Home และตรวจ checksum ของไฟล์ติดตั้งก่อนเริ่ม
- Project จากรุ่นเก่าจะถูกอัปเกรดตอนเปิด โดยเก็บสำเนาไว้ใน `upgrade-backups/`
- ตัวอย่าง Dataset / Project / Workflow (ภาพรูปทรงที่วาดขึ้น ไม่ใช่ข้อมูลจริง)

**ข้อจำกัดที่ทราบ**

- ตัวติดตั้งยังไม่มี Code Signing: Windows SmartScreen จะเตือนตอนติดตั้งครั้งแรก
- อัปเดตต้องดาวน์โหลดไฟล์จากหน้าเว็บเอง ยังไม่มีการย้อนกลับรุ่น (Rollback) อัตโนมัติ
- ติดตั้ง AI Engine ต้องใช้อินเทอร์เน็ต (ยังไม่มี Offline Installer)
- Telemetry แบบยินยอมมีฝั่ง server แล้ว แต่ยังไม่มีปุ่มเปิด/ปิดในแอป (ตอนนี้จึงไม่ส่งอะไร)

**ความปลอดภัยและความเป็นส่วนตัว**

- ภาพ Dataset และ Project อยู่ในเครื่องเท่านั้น ไม่มีการอัปโหลดขึ้น Cloud (ตรวจใน CI)
- อัปเดต Pillow เป็น 13.0.0 ตามประกาศช่องโหว่ของรุ่น 12.3.0

## License Manager / Business Console 0.1.0 — Internal (ยังไม่เผยแพร่)

- จัดการลูกค้า องค์กร ผู้ใช้ บทบาท staff (RBAC) และ License ใน Admin Dashboard
- สถิติดาวน์โหลด, จัดการเวอร์ชันแอปและ Update Server ที่ลงลายเซ็น, Support Ticket, Audit Log พร้อมส่งออก CSV
- หน้าสถานะระบบ, healthcheck, สำรอง / กู้คืนฐานข้อมูลแบบเข้ารหัส และคู่มือ Disaster Recovery (ซ้อมกู้คืนแล้ว 22 วินาที)
- รับ Telemetry แบบยินยอม (เก็บเฉพาะตัวเลขรวมรายวัน)
- ไม่มี endpoint รับไฟล์หรือภาพ

## Vision Runtime

ยังไม่มีรุ่นใน main (อยู่ระหว่างพัฒนาใน BT-05)
