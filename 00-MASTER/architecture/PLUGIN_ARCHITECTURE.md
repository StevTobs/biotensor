# Plugin Architecture

**รหัสงาน:** BT-01.03.12 · **ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** ร่าง รออนุมัติ

## 1. ขอบเขต

Plugin ใช้เพิ่มความสามารถ **โดยไม่ต้องแก้ codebase หลัก** โดยเฉพาะงาน Enterprise รายลูกค้า (BT-11) ในรุ่นแรกรองรับ 4 จุดต่อ

| Extension point | ใช้ทำ | ตัวอย่าง |
|---|---|---|
| `workflow.node` | Node ใหม่ใน Workflow Designer / Runtime | วัดความยาวปลาจาก mask, นับวัตถุ, ส่งผลไป PLC |
| `dataset.format` | อ่าน / เขียนรูปแบบ annotation อื่น | รูปแบบของระบบลูกค้า |
| `runtime.source` | แหล่งภาพของ Runtime | กล้อง RTSP / GigE ยี่ห้อเฉพาะ |
| `runtime.sink` | ส่งผลลัพธ์ออก | MQTT, Modbus, ฐานข้อมูลลูกค้า |

**ไม่รองรับในรุ่นแรก:** Plugin ที่แก้ UI, เปลี่ยน training loop หรือเข้าถึงข้อมูลสิทธิ์ (เพื่อลดความเสี่ยงด้านความปลอดภัยและการดูแล)

## 2. รูปแบบ

- Plugin = Python package (wheel) มี `biotensor-plugin.json`: `id`, `version`, `api_version` (เช่น `1`), `entry_points`, `permissions`, `publisher`
- โหลดผ่าน Python entry point group `biotensor.plugins`
- Node ใน Workflow ประกาศ input / output port และ config schema (JSON Schema) เพื่อให้ UI สร้างฟอร์มได้อัตโนมัติ
- Node ประกาศ `kind: "ai"` หรือ `"logic"` · Node ประเภท `ai` นับรวมในโควตา `forge.workflow.max_ai_nodes` เพื่อไม่ให้ Plugin ใช้เลี่ยงข้อจำกัดของ Lite

## 3. ความปลอดภัย

| ระดับ | Edition | เงื่อนไข |
|---|---|---|
| Built-in | ทุก Edition | ติดมากับแอป |
| Signed by BIOTENSOR | Professional / Enterprise | ลงลายเซ็น Ed25519 ด้วยกุญแจ `plugin` ของ BIOTENSOR ตรวจก่อนโหลด |
| Customer-signed | Enterprise | Admin ขององค์กรลงทะเบียน public key ของตนในแอป |

- Plugin ที่ลายเซ็นไม่ผ่าน ไม่ถูกโหลดและแจ้งเหตุผล
- Plugin ประกาศ `permissions` (`network`, `filesystem:read`, `filesystem:write`, `serial`) และผู้ใช้ต้องยืนยันครั้งแรก รุ่นแรกเป็นการแจ้งให้ทราบ ยังไม่ใช่ sandbox ที่บังคับ ซึ่งเป็นความเสี่ยงที่บันทึกใน [THREAT_MODEL.md](THREAT_MODEL.md)
- เปลี่ยน `api_version` แบบไม่เข้ากันได้ต้องขึ้นเลขใหม่ และแอปแจ้ง Plugin ที่ไม่รองรับแทนการล้ม
