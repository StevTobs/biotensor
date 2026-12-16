# API Documentation (BT-06.04.05)

ทางเข้าเอกสาร API ทั้งหมดของ BIOTENSOR สำหรับนักพัฒนาภายในและลูกค้า Enterprise ที่เชื่อมระบบ · รายการจุดเชื่อมต่อทั้งหมดอยู่ใน [API_INVENTORY.md](../../00-MASTER/architecture/API_INVENTORY.md)

## 1. License API (License Manager / Update Server)

| เอกสาร | ใช้ทำอะไร |
|---|---|
| [license-api.openapi.yaml](license-api.openapi.yaml) (OpenAPI 3.1, 74 operations) | สเปกหลัก: บัญชี, License, Activation / Lease, ดาวน์โหลด, Support Ticket, อัปเดต, Telemetry, Admin |
| `python tools/render_api_docs.py --out api-reference.html` | สร้าง API reference เป็น HTML ไฟล์เดียว (ไม่มี JavaScript / CDN) จาก OpenAPI · `validate_contracts.py` บังคับให้ทุก operation มี summary และ tag |
| [error-codes.json](error-codes.json) | รหัสข้อผิดพลาด `BT-XXX-0000` ทุกระบบ รูปแบบ RFC 9457 `application/problem+json` |
| [02-LICENSE-MANAGER/docs/API_INVENTORY.md](../../02-LICENSE-MANAGER/docs/API_INVENTORY.md) | ตาราง endpoint ภาษาไทย: สิทธิ์ rate limit idempotency ต่อ endpoint |
| [02-LICENSE-MANAGER/docs/INTEGRATION_GUIDE.md](../../02-LICENSE-MANAGER/docs/INTEGRATION_GUIDE.md) | วิธีใช้ Client SDK (Python) และการเชื่อมเว็บไซต์ |
| [02-LICENSE-MANAGER/docs/RBAC.md](../../02-LICENSE-MANAGER/docs/RBAC.md) | สิทธิ์ของ Admin API ตามบทบาท staff |

## 2. ไฟล์ที่ลงลายเซ็นและรูปแบบข้อมูล

| Schema | ทิศทาง | วิธีตรวจ |
|---|---|---|
| [license-lease.schema.json](license-lease.schema.json) | License Server → Forge / Runtime | Ed25519 บน canonical JSON (RFC 8785) · SDK `LicenseClient` ตรวจให้ |
| [license-update-manifest.schema.json](license-update-manifest.schema.json) | Update Server → Forge / Runtime | Ed25519 บน `BT-UPDATE-MANIFEST-V1\n` + canonical JSON · SDK `check_update()` / `verify_update_manifest()` / `verify_installer()` |
| [model-package.schema.json](model-package.schema.json) | Forge → Runtime (`.btpkg`) | ดู [MODEL_EXPORT_CONTRACT.md](../../04-VISION-RUNTIME/docs/MODEL_EXPORT_CONTRACT.md) |
| [telemetry-batch.schema.json](telemetry-batch.schema.json) | Forge / Runtime → License Server (เฉพาะเมื่อยินยอม) | ค่าในรายการที่กำหนดเท่านั้น ดู [TELEMETRY.md](../../02-LICENSE-MANAGER/docs/TELEMETRY.md) |

ตัวอย่างใน [examples/](examples/) เป็น **ข้อมูลตัวอย่าง** ทั้งหมด

## 3. Client SDK (Python)

```python
from bt_license_client import LicenseClient, NetworkError
from bt_license_client.updates import UpdateRejected, verify_installer

status = client.ensure_fresh()                  # ทำงานออฟไลน์ได้ตามอายุ lease
try:
    offer = client.check_update("1.0.0")       # None = เป็นรุ่นล่าสุด
except (NetworkError, UpdateRejected):
    offer = None                                # ออฟไลน์ หรือข้อเสนอไม่ผ่านการตรวจ: ใช้รุ่นเดิมต่อ
if offer:
    f = offer["files"][0]
    verify_installer(downloaded_path, f["sha256"], f["size"])   # ไม่ตรง → UpdateRejected ห้ามรัน
```

ตัวอย่างเต็ม (sign-in, trial, activate, workflow limit) อยู่ใน INTEGRATION_GUIDE.md · ทดสอบใน `02-LICENSE-MANAGER/tests/sdk/`

## 4. API ภายในเครื่อง

| API | เอกสาร | สถานะ |
|---|---|---|
| Engine RPC (Forge UI ↔ Engine Host, JSON-RPC 2.0 ผ่าน stdio) | [AI_ENGINE_ARCHITECTURE.md](../../00-MASTER/architecture/AI_ENGINE_ARCHITECTURE.md) §3, รหัสข้อผิดพลาดใน [03-VISION-FORGE/host/README.md](../../03-VISION-FORGE/host/README.md) | ใช้งานภายในแอป ไม่ใช่ API สาธารณะ |
| Runtime Pro REST API | [RUNTIME_ARCHITECTURE.md](../../00-MASTER/architecture/RUNTIME_ARCHITECTURE.md) §4 | **ร่าง** ยังไม่มีโค้ด Runtime ใน main |
| Plugin API | [PLUGIN_ARCHITECTURE.md](../../00-MASTER/architecture/PLUGIN_ARCHITECTURE.md) | ร่าง |

## 5. กติกา

- แก้ API ต้องแก้ OpenAPI / schema ใน PR เดียวกับโค้ด และผ่าน `validate_contracts.py` + `tests/server/test_contracts.py` (ทุก route ต้องอยู่ใน contract และกลับกัน)
- เปลี่ยนแบบไม่เข้ากับของเดิม: ขึ้นเวอร์ชันตาม DEVELOPMENT_STANDARD §5 และบันทึก CHANGELOG ในหัว OpenAPI
- ห้ามใส่ secret, ข้อมูลลูกค้า หรือราคาในตัวอย่าง
