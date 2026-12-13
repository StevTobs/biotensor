# 02-LICENSE-MANAGER (BT-03 · P0)

ระบบสิทธิ์ใช้งานกลางของ BIOTENSOR: ลงทะเบียน, Activation, Validation รายเดือน, Signed Offline Lease, Device management, Feature entitlement, Admin dashboard

**สถานะ:** READY FOR REVIEW (49/51) · BT-03.01.50 BLOCKED (รอ BT-02) — ดู [docs/DEVELOPMENT_PROGRESS.md](docs/DEVELOPMENT_PROGRESS.md)

| โฟลเดอร์ | คืออะไร |
|---|---|
| `server/` | License Server (FastAPI, PostgreSQL) + CLI `bt-license-admin` |
| `client-sdk/` | `bt_license_client` สำหรับ Vision Forge / Runtime |
| `test-client/` | `bt-license-test-client` จำลองแอป (ทดสอบเท่านั้น) |
| `admin-dashboard/` | หน้าเว็บผู้ดูแล (เสิร์ฟที่ `/admin/`) |
| `deployment/` | Docker, compose, backup / restore |
| `tests/` | pytest: server / sdk / e2e / UI |
| `docs/` | Architecture, API, Security, Test, Deployment, Integration, Decisions |

```sh
cd 02-LICENSE-MANAGER
uv sync --all-packages
uv run pytest                       # SQLite (ไม่ต้องมี Docker)
```

Deploy local: [docs/DEPLOYMENT_GUIDE.md](docs/DEPLOYMENT_GUIDE.md) · เชื่อมแอป: [docs/INTEGRATION_GUIDE.md](docs/INTEGRATION_GUIDE.md) · เรื่องที่รอตัดสินใจ: [docs/DECISION_REQUIRED.md](docs/DECISION_REQUIRED.md)

BT-03.01.01 User Registration: [docs/USER_REGISTRATION_SPEC.md](docs/USER_REGISTRATION_SPEC.md) · [docs/TEST_REPORT_BT-03.01.01.md](docs/TEST_REPORT_BT-03.01.01.md)
