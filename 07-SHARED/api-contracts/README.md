# API Contracts (BT-01.03.07)

Source of truth ของการเชื่อมต่อระหว่างระบบ รายการทั้งหมดดู [API_INVENTORY.md](../../00-MASTER/architecture/API_INVENTORY.md) · เอกสารสำหรับผู้อ่าน: [API_DOCUMENTATION.md](API_DOCUMENTATION.md) (สร้าง HTML reference ด้วย `tools/render_api_docs.py`)

| ไฟล์ | ใช้ระหว่าง | ฉบับ |
|---|---|---|
| `license-api.openapi.yaml` | Website / Forge / Runtime / Business Console ↔ License Server | 0.17.0 (ใช้งานใน BT-03, BT-06.01) |
| `error-codes.json` | ทุกระบบ: รหัสข้อผิดพลาด `BT-XXX-0000` (ซิงก์กับ License Server ด้วย test) | version 1 |
| `license-lease.schema.json` | License Server → Forge / Runtime (ไฟล์ลงลายเซ็น) | schema_version 1 |
| `model-package.schema.json` | Forge → Runtime (`manifest.json` ใน `.btpkg`) | format_version 1.x |
| `update-manifest.schema.json` | Forge / Runtime ← GitHub Releases (ไฟล์ลงลายเซ็น, BT-06.03.10–12) | format_version 1 |
| `license-update-manifest.schema.json` | License Server → client SDK `check_update()` (`GET /v1/updates/{product}`, ลงลายเซ็น Ed25519) ตอนนี้ Vision Forge ใช้ `update-manifest.schema.json` จาก GitHub Releases แทน | schema_version 1 |
| `telemetry-batch.schema.json` | Forge / Runtime → License Server (`POST /v1/telemetry`, เฉพาะเมื่อผู้ใช้ยินยอม) | schema_version 1 |
| `examples/` | ตัวอย่างข้อมูล (**ข้อมูลตัวอย่าง ไม่ใช่ค่าจริง**) | |

```bash
python 07-SHARED/api-contracts/tools/validate_contracts.py   # ต้องการ pyyaml, jsonschema
```

กติกา: แก้ contract ต้องอัปเดตตัวอย่าง, ผ่าน `validate_contracts.py` และแก้ทุกฝั่งที่ใช้ใน PR เดียวกัน · การเปลี่ยนที่ไม่เข้ากันกับของเดิมต้องขึ้นเวอร์ชันตาม [DEVELOPMENT_STANDARD.md](../../00-MASTER/DEVELOPMENT_STANDARD.md) §5
