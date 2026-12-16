# API Inventory

**รหัสงาน:** BT-01.03.06 (Inventory), BT-01.03.07 (Contract) · **ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** ร่าง รออนุมัติ

Contract ทุกตัวอยู่ใน [`07-SHARED/api-contracts/`](../../07-SHARED/api-contracts/README.md) และตรวจด้วย `validate_contracts.py` ใน CI

| # | Interface | ผู้เรียก → ผู้ให้บริการ | รูปแบบ | Contract | สถานะ |
|---|---|---|---|---|---|
| 1 | Account API (สมัคร, ยืนยัน Email) | Website → License Server | HTTPS REST | `license-api.openapi.yaml` `/accounts*`, `/auth/*`, `/me*`, `/downloads` | 0.2 (BT-03 ใช้งาน) |
| 2 | Activation API (Trial, Activate, Refresh, Deactivate) | Forge / Runtime Pro → License Server | HTTPS REST | `license-api.openapi.yaml` `/trials`, `/activations*`, `/keys`, `/catalog` | 0.2 (BT-03 ใช้งาน) |
| 3 | License Lease | License Server → Forge / Runtime (ไฟล์ในเครื่อง) | JSON ลงลายเซ็น Ed25519 | `license-lease.schema.json` | schema_version 1 (BT-03 ใช้งาน) |
| 4 | Admin API | Business Console → License Server | HTTPS REST | `license-api.openapi.yaml` `/admin/*` | 0.2 (Admin Dashboard ของ BT-03) |
| 5 | Download API (ลิงก์ดาวน์โหลดแบบมีอายุ) | Website → License Server | HTTPS REST | ยังไม่ร่าง | BT-02.01.11 |
| 6 | Model Package (`.btpkg`) | Forge → Runtime (ไฟล์) | zip + `manifest.json` | `model-package.schema.json` | ร่าง 0.1 |
| 7 | Engine RPC | Forge UI ↔ AI Engine (ในเครื่อง) | JSON-RPC 2.0 ผ่าน stdio | [AI_ENGINE_ARCHITECTURE.md](AI_ENGINE_ARCHITECTURE.md) §3 | ร่าง (รายการ method) |
| 8 | Runtime Pro API | ระบบลูกค้า → Runtime (ในเครือข่ายลูกค้า) | HTTP REST | [RUNTIME_ARCHITECTURE.md](RUNTIME_ARCHITECTURE.md) §4 | ร่าง (รายการ endpoint) |
| 9 | Plugin API | Forge / Runtime → Plugin | Python entry point | [PLUGIN_ARCHITECTURE.md](PLUGIN_ARCHITECTURE.md) | ร่าง |
| 10 | Update manifest | Forge (Runtime ภายหลัง) ← GitHub Releases | JSON ลงลายเซ็น Ed25519 | [update-manifest.schema.json](../../07-SHARED/api-contracts/update-manifest.schema.json) | ใช้งานใน BT-06.03.10–12 (Forge) |
| 10b | Update manifest (License Server) | client SDK `check_update()` ← License Manager `GET /v1/updates/{product}` | JSON ลงลายเซ็น | ฝั่ง server ทำแล้ว (BT-06.01.08): [license-update-manifest.schema.json](../../07-SHARED/api-contracts/license-update-manifest.schema.json) · SDK ตรวจลายเซ็นได้ (BT-06.02.30) · Vision Forge ไม่ได้ใช้ (ใช้แถว 10) | BT-06.01 |
| 11 | Telemetry (Opt-in) | Forge / Runtime → License Manager `POST /v1/telemetry` | HTTPS JSON | ฝั่ง server + client SDK ทำแล้ว (BT-06.01.14): [telemetry-batch.schema.json](../../07-SHARED/api-contracts/telemetry-batch.schema.json) · Privacy Review ใน [TELEMETRY.md](../../02-LICENSE-MANAGER/docs/TELEMETRY.md) · ปุ่มยินยอมใน Forge UI ยังไม่ทำ | BT-06.01 |
| 12 | TGTS | TGTS Edge / Server ↔ ระบบกลาง | ตาม repo TGTS | ยังไม่ร่าง ห้ามแก้ฝั่ง TGTS จาก repo นี้ | BT-07 |

## กติกา

- **Versioning:** REST ใช้ `/v1` ใน path · เปลี่ยนแบบไม่เข้ากันต้องขึ้น `/v2` และคง `/v1` อย่างน้อย 12 เดือน หรือจนกว่าแอปรุ่นที่ใช้หมดการสนับสนุน · Schema ไฟล์ใช้ `schema_version` / `format_version` (ดู [DEVELOPMENT_STANDARD.md](../DEVELOPMENT_STANDARD.md) §5)
- **Error:** RFC 9457 problem details + รหัส `BT-<ระบบ>-<เลข>`
- **Idempotency:** POST ที่สร้างของ (Activate, ออก License) ต้องส่ง `Idempotency-Key` เพื่อให้ส่งซ้ำได้ปลอดภัยเมื่อเน็ตหลุด
- **ข้อมูลลูกค้า:** ไม่มี API ใดรับภาพ Dataset หรือไฟล์โมเดลขึ้น Cloud
