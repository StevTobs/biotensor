# CI/CD Pipeline

**รหัสงาน:** BT-01.03.21 · **ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** CI ส่วนแรกพร้อมใช้ · CD เป็นแผน รออนุมัติ

## 1. CI (ใช้งานแล้ว): [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)

รันทุก Pull Request และทุก push เข้า `main`

| Job | ตรวจอะไร |
|---|---|
| Secret scan | gitleaks ทั้ง history: ห้ามมีรหัสผ่าน / token / key หลุด |
| API contracts and project schema | schema ถูกต้อง, ตัวอย่างผ่าน, ตัวอย่างผิดถูกปฏิเสธ, OpenAPI `$ref` / path params ครบ, schema SQLite + constraint tests |
| License Server schema | โหลด schema เข้า PostgreSQL 16 จริงและรัน constraint tests (1 device ต่อ seat, trial 1 ครั้ง ฯลฯ) |
| Design tokens and brand assets | `tokens.css` ตรงกับ `tokens.json` + contrast WCAG 30 คู่ · SVG โลโก้สร้างซ้ำได้ตรงกับที่ commit |
| Website | `astro check` (TypeScript) + `npm run build` |
| Vision Runtime (BT-05) | ruff + pytest ของ Runtime engine (รวมกล้อง / RTSP หลุดแล้วเชื่อมต่อใหม่แบบจำลอง) · Player: ESLint, Prettier, typecheck, Vitest, `npm audit --audit-level=high` บน Windows runner |

**เพิ่ม job ต่อระบบเมื่อเริ่ม Step นั้น:** BT-03 (ruff, mypy, pytest + PostgreSQL, schemathesis เทียบ OpenAPI), BT-04 (ESLint, Vitest, pytest Engine แบบ CPU, Playwright Electron), BT-05 (pytest Runtime + โหลด `.btpkg` ตัวอย่าง)

**กติกา branch:** เปิด branch protection ของ `main` ให้ต้องผ่าน CI ทุก job และมี review ก่อน merge (ต้องตั้งค่าใน GitHub โดยเจ้าของ repo)

## 2. CD (แผน)

| สิ่งที่ส่งมอบ | Trigger | ขั้นตอน |
|---|---|---|
| Website | merge เข้า `main` → staging · tag `website/v*` → production | build image → push registry → deploy ด้วย Docker Compose (BT-10) → smoke test (HTTP 200, หน้าหลัก 4 หน้า) |
| License Server | tag `license/v*` | build image → migration (Alembic) บน staging → integration test → อนุมัติด้วยคน → production → smoke test → rollback ได้ด้วย image เดิม + migration ย้อนกลับ |
| Vision Forge / Runtime (Desktop) | tag `forge/v*`, `runtime/v*` | build บน Windows runner (+ GPU runner สำหรับ AI quality test) → code signing (certificate ใน secret store) → SBOM → อัปโหลด release + update manifest ลงลายเซ็น → เปิดให้ดาวน์โหลดหลังผ่าน QA |

- Secret ใช้ GitHub Environments (`staging`, `production`) ที่ต้องอนุมัติก่อน deploy production
- Model / Dataset ของลูกค้าไม่เข้าสู่ pipeline ใดๆ
- ทุก release สร้าง release notes อ้างรหัส BT และบันทึกผลทดสอบใน `PROJECT_STATUS.md`

## 3. ข้อจำกัดปัจจุบัน

- CI ยังไม่เคยรันบน GitHub (สร้างใน branch นี้) รอบแรกจะรันเมื่อ push / เปิด PR
- ยังไม่มี GPU runner ส่วน AI quality test ต้องใช้ self-hosted runner ใน BT-06
