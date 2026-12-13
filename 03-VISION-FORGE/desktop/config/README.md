# Vision Forge: config ตาม environment (BT-04.01.02)

เก็บเฉพาะค่าสาธารณะ: URL ของ License Server และ **public key** สำหรับตรวจลายเซ็น Lease ห้ามมี private key หรือ secret

| ไฟล์                            | ใช้เมื่อ                                                                       | commit          |
| ------------------------------ | --------------------------------------------------------------------------- | --------------- |
| `forge.config.production.json` | ค่าเริ่มต้นตอนพัฒนา และต้นแบบของรุ่นติดตั้ง                                            | ✓               |
| `forge.config.local.json`      | ทดสอบกับ License Server ในเครื่อง (คัดลอกจาก `forge.config.local.example.json`) | ✗ (git-ignored) |
| ไฟล์ใดก็ได้ผ่าน `BT_FORGE_CONFIG`  | E2E / environment อื่น (เฉพาะตอนพัฒนา ไม่มีผลในรุ่นติดตั้ง)                           | –               |

- `pinned_keys` ของ production **ว่างไว้โดยตั้งใจ** จนกว่าจะติดตั้ง server จริงและรัน `bt-license-admin keys init` ห้ามใส่ค่าปลอม: ถ้าว่าง โปรแกรมจะแจ้งว่า "ยังไม่ได้ตั้งค่าการตรวจสอบสิทธิ์" และเปิดใช้งานไม่ได้
- `base_url` ต้องเป็น `https://` ยกเว้น `http://127.0.0.1` / `localhost` สำหรับ server ทดสอบในเครื่อง
- รุ่นติดตั้งอ่าน `resources/forge.config.json` ที่สร้างตอน build (BT-04.01.18)
