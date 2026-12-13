# Vision Forge: config ตาม environment (BT-04.01.02)

เก็บเฉพาะค่าสาธารณะ: URL ของ License Server และ **public key** สำหรับตรวจลายเซ็น Lease ห้ามมี private key หรือ secret

| ไฟล์                            | ใช้เมื่อ                                                                       | commit          |
| ------------------------------ | --------------------------------------------------------------------------- | --------------- |
| `forge.config.production.json` | ค่าเริ่มต้นตอนพัฒนา และต้นแบบของรุ่นติดตั้ง                                            | ✓               |
| `forge.config.local.json`      | ทดสอบกับ License Server ในเครื่อง (คัดลอกจาก `forge.config.local.example.json`) | ✗ (git-ignored) |
| ไฟล์ใดก็ได้ผ่าน `BT_FORGE_CONFIG`  | E2E / environment อื่น (เฉพาะตอนพัฒนา ไม่มีผลในรุ่นติดตั้ง)                           | –               |

- `pinned_keys` ของ production: public key ของ License Server จริง (`lease-20261213-003366`, ได้จาก BT-03 และตรงกับ `GET /v1/keys` ของ production เมื่อ 13 ธ.ค. 2026) เมื่อ server หมุน key ให้เพิ่ม key ใหม่ที่นี่ ห้ามใส่ค่าปลอม และถ้าไม่มี key โปรแกรมจะแจ้งว่า "ยังไม่ได้ตั้งค่าการตรวจสอบสิทธิ์"
- ตอนพัฒนา ถ้าไม่มี `forge.config.local.json` และไม่ได้ตั้ง `BT_FORGE_CONFIG` โปรแกรมจะคุยกับ **production** ส่วน test อัตโนมัติใช้ server ในเครื่องเสมอ
- `base_url` ต้องเป็น `https://` ยกเว้น `http://127.0.0.1` / `localhost` สำหรับ server ทดสอบในเครื่อง
- รุ่นติดตั้งอ่าน `resources/forge.config.json` ที่สร้างตอน build (BT-04.01.18)
