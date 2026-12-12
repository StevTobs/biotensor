# Architecture

**รหัสงาน:** BT-01.03.02 System Architecture, BT-01.03.03 Repository Structure · **ฉบับ:** 0.2 (2026-12-13) · **สถานะ:** ร่าง รออนุมัติ

เอกสารรายหัวข้อของ BT-01.03 อยู่ใน [architecture/](architecture/README.md) Stack ที่ใช้ดู [architecture/TECH_STACK.md](architecture/TECH_STACK.md) (ข้อเสนอ รออนุมัติ)

## 1. ภาพรวมระบบ

```text
                         ┌──────────────────────────── Cloud (BIOTENSOR) ─────────────────────────────┐
  ผู้สนใจ ──HTTPS──▶ │  01-WEBSITE (Astro)  ──ลงทะเบียน / ดาวน์โหลด──▶  02-LICENSE-MANAGER (FastAPI)   │
                         │                                                    │  PostgreSQL               │
  ทีม BIOTENSOR ─HTTPS─▶ │  06-BUSINESS-CONSOLE (React) ──Admin API──────────▶│                          │
                         └────────────────────────────────────────────────────┼──────────────────────────┘
                                                                              │ HTTPS: Activate / ตรวจรายเดือน
                                                                              │ (ไม่มี Dataset / ภาพ / โมเดล)
                         ┌──────────────────────────── เครื่องลูกค้า (On-Premise) ─▼────────────────────────┐
                         │  03-VISION-FORGE                                                                 │
                         │   ┌──────────────────────┐  JSON-RPC (stdio)  ┌───────────────────────────────┐  │
                         │   │ UI: Electron + React │ ◀────────────────▶ │ AI Engine: Python + PyTorch    │  │
                         │   │ License client       │                    │ Dataset / Train / Eval / Export│  │
                         │   └──────────────────────┘                    └──────────────┬────────────────┘  │
                         │        Project = SQLite + โฟลเดอร์ไฟล์ (ข้อมูลอยู่ในเครื่องเสมอ)  │ Model Package   │
                         │                                                              ▼ (.btpkg ลงลายเซ็น)│
                         │  04-VISION-RUNTIME (Python + ONNX Runtime)  ── กล้อง / ไฟล์ → ผล inference ──▶ ระบบลูกค้า │
                         └──────────────────────────────────────────────────────────────────────────────────┘

  05-TGTS (โปรเจกต์แยก)  Edge → Server → Web  · เชื่อมผ่าน contract ใน 07-SHARED/api-contracts/ เท่านั้น
  09-ENTERPRISE-PROJECTS  BCM / BEM และงานรายลูกค้า ใช้ Runtime + Model Package เดียวกัน
```

## 2. ขอบเขตความรับผิดชอบ

| ระบบ | รับผิดชอบ | ไม่รับผิดชอบ |
|---|---|---|
| Website | แนะนำผลิตภัณฑ์, ลงทะเบียน Email, หน้า Download | ออก License (เรียก License API) |
| License Manager | ผู้ใช้, Email verification, License, Activation, Lease, Device, Entitlement, Audit | เก็บข้อมูลลูกค้าที่เป็นภาพหรือโมเดล |
| Vision Forge | Project, Dataset, Annotation, Training, Evaluation, Workflow, Export | ส่งข้อมูลขึ้น Cloud |
| Vision Runtime | โหลด Model Package, ตรวจความสมบูรณ์, inference, API (Pro) | Training |
| Business Console | หน้าจอ Admin / ลูกค้าบน License Manager API | มีฐานข้อมูลของตัวเอง |
| 07-SHARED | Brand, Design System, API contract, shared SDK (ตรวจลายเซ็น, Model Package reader) | ตรรกะเฉพาะระบบ |

## 3. หลักสถาปัตยกรรม

1. **Local-first:** Dataset, ภาพ และโมเดลของลูกค้าอยู่ในเครื่องลูกค้า สิ่งที่ส่งขึ้น Cloud มีเพียงข้อมูลสิทธิ์และ Telemetry แบบ Opt-in
2. **Contract-first:** ระบบคุยกันผ่าน contract ใน `07-SHARED/api-contracts/` เท่านั้น เปลี่ยน contract ต้องอัปเดตทุกฝั่งใน PR เดียว
3. **Codebase เดียวทุก Edition:** ฟีเจอร์เปิด / ปิดด้วย Entitlement จาก License ไม่แยก build
4. **ตรวจสอบได้:** License Lease และ Model Package ลงลายเซ็น Ed25519 ตรวจได้แบบ Offline
5. **ล้มอย่างปลอดภัย:** Engine แยก process, Training มี Checkpoint, ข้อผิดพลาดมีรหัสตาม [ERROR / LOGGING standard](DEVELOPMENT_STANDARD.md)

## 4. โครงสร้าง Repository (BT-01.03.03)

Monorepo เดียว ([github.com/StevTobs/biotensor](https://github.com/StevTobs/biotensor)) ยกเว้น TGTS ที่อยู่ repo แยก

```text
BIOTENSOR-Workspace/
├── 00-MASTER/                 # BT-01 Blueprint, Roadmap, Checklist, มาตรฐาน, สถาปัตยกรรม
│   └── architecture/          #   เอกสาร BT-01.03.xx
├── 01-WEBSITE/                # BT-02 Astro
├── 02-LICENSE-MANAGER/        # BT-03
│   ├── server/                #   FastAPI app (app/, tests/, alembic/)
│   └── docs/
├── 03-VISION-FORGE/           # BT-04
│   ├── app/                   #   Electron + React (src/main, src/renderer)
│   ├── engine/                #   Python AI Engine (biotensor_engine/, tests/)
│   └── docs/
├── 04-VISION-RUNTIME/         # BT-05 runtime/, tests/, docs/
├── 05-TGTS/                   # BT-07 เอกสารจุดเชื่อมต่อเท่านั้น
├── 06-BUSINESS-CONSOLE/       # BT-08 React SPA
├── 07-SHARED/                 # BT-09
│   ├── api-contracts/         #   OpenAPI / JSON Schema (source of truth)
│   ├── brand-assets/          #   โลโก้ ไอคอน Brand Guideline
│   ├── design-system/         #   tokens, components
│   └── shared-sdk/            #   python/ (lease + package verify), ts/
├── 08-INFRASTRUCTURE/         # BT-10 docker-compose, gateway, runbooks
├── 09-ENTERPRISE-PROJECTS/    # BT-11
└── .github/workflows/         # CI/CD
```

กติกา: โฟลเดอร์ย่อย (`server/`, `app/`, `engine/`, `runtime/`) สร้างเมื่อเริ่มงานของ Step นั้น ไม่สร้างโฟลเดอร์ว่างล่วงหน้า แต่ละระบบมี `README.md` (วิธีรัน), `docs/*_BLUEPRINT.md` (ขอบเขต) และ `Dockerfile` ถ้าเป็น service

## 5. Deployment ปัจจุบัน

`08-INFRASTRUCTURE/docker-compose.yml`: `gateway` (nginx, port 80) → `website` (nginx static) · ยังไม่มี HTTPS / Domain / License Server
