# Testing Strategy

**รหัสงาน:** BT-01.03.19 · **ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** ร่าง รออนุมัติ

## 1. ระดับการทดสอบ

| ระดับ | เครื่องมือ | ขอบเขต | รันเมื่อ |
|---|---|---|---|
| Unit | pytest, Vitest | ฟังก์ชัน / class เดี่ยว ไม่แตะเครือข่าย / GPU | ทุก PR |
| Contract | `validate_contracts.py`, schemathesis (เมื่อมี Server) | Server ตอบตรง OpenAPI, ตัวอย่างตรง schema | ทุก PR |
| Integration | pytest + PostgreSQL container, Engine CLI | API + DB, Engine + SQLite, Forge export → Runtime load | ทุก PR (ส่วนที่ไม่ใช้ GPU) |
| End-to-End | Playwright (Website, Console, Electron) | เส้นทางผู้ใช้จริง: สมัคร → ดาวน์โหลด → Activate → Train → Export → Runtime | ก่อน merge เข้า main (nightly ช่วงแรก) |
| AI quality | ชุดข้อมูลอ้างอิงขนาดเล็กที่ติดป้าย "ตัวอย่าง" | metric ไม่ต่ำกว่า baseline, ผล ONNX ต่างจาก PyTorch ไม่เกินเกณฑ์ | nightly บนเครื่อง GPU |
| Performance | สคริปต์ benchmark | Inference FPS / latency, เวลา import, หน่วยความจำ | ก่อน release |
| Long-running / Stress | ทดสอบ Runtime 24 ชม., Activate พร้อมกัน | Memory leak, ความเสถียร | ก่อน release |
| Security | Dependency audit, secret scan, SAST | ดู [THREAT_MODEL.md](THREAT_MODEL.md) | ทุก PR + ก่อน release |

## 2. กรณีผิดปกติที่ต้องมีเสมอ (จาก AGENTS.md และ Checklist BT-06.02)

| กรณี | ระบบที่ต้องทดสอบ |
|---|---|
| เน็ตหลุด / License Server ล่ม | License client, Website download |
| ข้อมูลไม่ครบ / Dataset เสีย / ไฟล์ภาพเสีย | Engine import, Annotation |
| ส่งซ้ำ (double submit, retry) | Activation, Issue License, Registration |
| สิทธิ์หมดอายุ / Grace / ย้อนนาฬิกา / Lease ถูกแก้ | License client |
| โมเดลไม่เข้ากับ Runtime (major / checksum / min_version) | Runtime loader |
| GPU / RAM / Disk เต็ม, ไฟดับระหว่าง Training | Engine |
| กล้องหลุด | Runtime |
| อัปเดตล้มเหลว / rollback | Installer (BT-06.03) |

## 3. เกณฑ์

- โค้ดใหม่ใน Server และ Engine: coverage ≥ 80% ของบรรทัด ส่วนตรวจ License / ลายเซ็น / Model Package ≥ 95% · coverage ไม่ใช่เป้าหมายเดียว ต้องมีกรณีผิดปกติตามข้อ 2
- Bug ที่พบหลัง release ต้องมี regression test ก่อนปิด
- Test ต้องทำซ้ำได้: fix seed, ไม่ขึ้นกับเวลาจริง (inject clock), ไม่เรียกอินเทอร์เน็ตภายนอก
- รายงานผลทดสอบตามจริงใน PR และ `PROJECT_STATUS.md` (กติกา QA) · ห้ามปิด test ที่ล้มเพื่อให้ CI ผ่าน

## 4. ข้อมูลทดสอบ

- ห้ามใช้ภาพหรือ Dataset ของลูกค้าในชุดทดสอบใน repo
- ชุดข้อมูลสาธารณะใช้ได้เฉพาะที่ใบอนุญาตอนุญาต (บันทึกที่มา) · ข้อมูลสังเคราะห์ติดป้าย "ตัวอย่าง"
