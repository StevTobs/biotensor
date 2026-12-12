# BT-03 — Integration Guide (สำหรับ BT-04 Vision Forge / BT-05 Vision Runtime / BT-02 Website)

## 1. Desktop: ใช้ Client SDK (`bt_license_client`)

Python 3.11+ · ติดตั้งจาก workspace: `uv pip install ./02-LICENSE-MANAGER/client-sdk` · ใช้ `httpx` + `cryptography`

```python
from pathlib import Path
from bt_license_client import LicenseClient, SecureStore, State, WorkflowLimitError

client = LicenseClient(
    base_url="https://license.biotensor.tech",          # ตัวอย่าง — ตั้งตาม environment
    product="vision-forge",                              # หรือ "vision-runtime"
    app_version="0.1.0",
    store=SecureStore(Path(appdata) / "license.dat"),    # Windows: เข้ารหัสด้วย DPAPI อัตโนมัติ
    pinned_keys={"lease-YYYYMMDD-xxxxxx": "<public key base64url>"},  # ฝังตอน build (public key เท่านั้น)
)

# ครั้งแรก
client.sign_in(email, password)
client.start_trial()                       # Lite 90 วัน (ครั้งเดียวต่อองค์กร) — หรือข้ามถ้ามี License แล้ว
lic = client.licenses()[0]
status = client.activate(lic["license_id"], label="Workstation 1")

# ทุกครั้งที่เปิดโปรแกรม (ทำงานออฟไลน์ได้)
status = client.ensure_fresh()             # refresh เมื่อถึงรอบ; เน็ตหลุด → ใช้ lease เดิมต่อ
if status.state.usable:
    if status.has("forge.task.detection"): ...
    max_nodes = status.limit("forge.workflow.max_ai_nodes")   # -1 = ไม่จำกัด
elif status.read_only:
    ...   # หมดอายุ: เปิด Project / ไฟล์ Export เดิมได้ (D-03)
else:
    ...   # revoked / invalid / clock_suspect / device_changed → แสดงข้อความตาม state

# ก่อนรัน / บันทึก Workflow
try:
    client.check_workflow(workflow_nodes)  # node type "input"/"output" ไม่นับ
except WorkflowLimitError as e:
    ...   # e.used, e.allowed

# ย้ายเครื่อง
client.deactivate()
```

**Vision Runtime:** เรียก `client.runtime_entitlements()` — ได้ชุด Free เสมอ (ไม่ต้อง Activate, ไม่ขึ้นกับ Forge) และได้ชุด Pro เมื่อมี lease `runtime-pro` ที่ใช้ได้

| `State` | `usable` | แสดงผู้ใช้ |
|---|---|---|
| ACTIVE | ✓ | – |
| GRACE | ✓ | "เชื่อมต่ออินเทอร์เน็ตภายใน N วัน" (ใช้ `status.expires_at`) |
| EXPIRED | ✗ (`read_only`) | ต่ออายุ / Contact Sales |
| REVOKED | ✗ | ติดต่อผู้ดูแล |
| INVALID | ✗ | ข้อมูลสิทธิ์เสียหาย — Activate ใหม่ |
| CLOCK_SUSPECT | ✗ | ตั้งนาฬิกาเครื่องให้ถูกแล้วเชื่อมต่ออินเทอร์เน็ต |
| DEVICE_CHANGED | ✗ | เชื่อมต่ออินเทอร์เน็ตเพื่อยืนยันเครื่อง |
| NOT_ACTIVATED | ✗ | หน้า Sign in / Activate |

ข้อผิดพลาดจาก server เป็น `LicenseError` (`.code`, `.status`, `.message`) (รหัสตาม `07-SHARED/api-contracts/error-codes.json`) · เน็ต / server ล่มเป็น `NetworkError`

**กฎสำหรับ BT-04:**
- ตรวจสิทธิ์ผ่าน `status.has()` / `status.limit()` เท่านั้น ห้ามเช็กชื่อ Edition ในโค้ด (Single codebase)
- ห้ามฝัง private key หรือ secret ใด ๆ ในแอป — SDK ต้องการแค่ public key
- feature key ทั้งหมดอยู่ใน `server/src/bt_license_server/catalog/entitlements.v1.json` (`GET /v1/catalog`)
- ตัวอย่างใช้งานจริงครบวงจร: `test-client/src/bt_license_test_client/cli.py`

## 2. Website (BT-02): Registration / Customer Portal / Download Center — BT-03.01.50

Server พร้อมแล้ว แต่ **ยังไม่ได้ต่อกับเว็บไซต์** (นอกขอบเขต BT-03; ห้ามแก้ `01-WEBSITE`) จุดเชื่อมที่ BT-02 ต้องเรียก:

| หน้าเว็บ | Endpoint |
|---|---|
| สมัครสมาชิก | `POST /v1/accounts` → อีเมลยืนยัน → `POST /v1/accounts/verify-email` |
| ลืมรหัสผ่าน | `POST /v1/accounts/password-reset` → `.../confirm` |
| Customer Portal | `POST /v1/auth/token` → `GET /v1/me/licenses`, `GET /v1/me/activations`, `DELETE /v1/activations/{id}` (ย้ายเครื่อง) |
| Download Center | `POST /v1/downloads` (ได้ URL ใช้ครั้งเดียว 10 นาที) → `GET /v1/downloads/{token}` |

ข้อควรทำฝั่งเว็บ: เก็บ token ใน memory หรือ HttpOnly cookie ของ BFF (ไม่ใช้ localStorage), เรียกผ่าน backend ของเว็บ (BFF) หรือ path เดียวกันหลัง gateway — server **ยังไม่เปิด CORS** (ปิดไว้โดยตั้งใจ ถ้าต้องเรียกจากเบราว์เซอร์ตรงต้องเพิ่ม allow-list ใน BT-02 integration), ไม่แสดงราคา (Contact Sales) · ตัวอย่าง request / response อยู่ใน OpenAPI

## 3. Key rotation (ฝั่งแอป)

แอปที่ฝัง key ดอกเก่ายังทำงานต่อได้หลัง rotation: SDK ดึง `GET /v1/keys` และเชื่อ key ใหม่เมื่อมีลายเซ็นรับรองจาก key ที่ฝังไว้ · release ถัดไปให้ฝัง key ใหม่เพิ่ม
