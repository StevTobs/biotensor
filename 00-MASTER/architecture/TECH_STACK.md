# Technology Stack

**รหัสงาน:** BT-01.03.04 · **ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** ข้อเสนอ รออนุมัติ

> การเลือก Stack มีผลระยะยาวต่อทุกระบบ ตามกติกาข้อ 4 ของ Master Instruction เอกสารนี้จึงเป็น **ข้อเสนอพร้อมเหตุผล** จะมีผลเมื่ออนุมัติ ส่วนที่ใช้อยู่แล้ว (Website, Infrastructure) ระบุเป็น "ใช้อยู่"

## 1. สรุป

| ระบบ | Stack ที่เสนอ | สถานะ |
|---|---|---|
| Website (BT-02) | Astro + TypeScript (strict), static build, nginx | ใช้อยู่ |
| Vision Forge UI (BT-04) | **Electron + React + TypeScript + Vite**, React Flow (Workflow Designer) | เสนอ |
| Vision Forge AI Engine (BT-04) | **Python 3.11 + PyTorch**, ONNX export, process แยกจาก UI สื่อสารด้วย JSON-RPC ผ่าน stdio | เสนอ |
| Vision Runtime (BT-05) | **Python 3.11 + ONNX Runtime** (Free), FastAPI สำหรับ API ของ Pro | เสนอ |
| License Server (BT-03) | **Python 3.11 + FastAPI + PostgreSQL 16 + SQLAlchemy / Alembic** | เสนอ |
| Business Console (BT-08) | React + TypeScript (SPA) เรียก API ของ License Server | เสนอ |
| Local storage ของ Forge | SQLite ต่อ Project + โฟลเดอร์ไฟล์ภาพ / โมเดล | เสนอ |
| Cryptography | Ed25519 (ลงลายเซ็น License Lease และ Model Package), libsodium / `cryptography` | เสนอ |
| Infrastructure (BT-10) | Docker Compose, reverse proxy (ปัจจุบัน nginx, เสนอ **Caddy** เพื่อ HTTPS อัตโนมัติ ตาม Checklist BT-10) | ใช้อยู่ / เสนอ |
| CI/CD | GitHub Actions (repo อยู่บน GitHub) | เสนอ |
| Installer | electron-builder (NSIS) + Python embeddable ที่ build ด้วย PyInstaller | เสนอ |

ภาษาหลักมีสองภาษา คือ **TypeScript** (UI ทุกตัว) และ **Python** (AI, Runtime, Server) เพื่อลดภาระทีมและใช้โค้ดร่วมกันได้

## 2. เหตุผลของตัวเลือกหลัก

### 2.1 Desktop UI: Electron + React (แทน Qt / PySide6)

| เกณฑ์ | Electron + React | PySide6 (Qt) | Tauri + React |
|---|---|---|---|
| ใช้ Design System (`tokens.css`, `components.css`) ตรงได้ | ✅ | ❌ ต้องแปลงเป็น QSS | ✅ |
| Workflow Designer (ลากวาง node) | React Flow (MIT) พร้อมใช้ | ต้องเขียนเองบน QGraphicsView | React Flow |
| ใบอนุญาต | MIT | LGPL-3.0 (ข้อจำกัดเรื่อง linking, ดู [AI_LICENSE_REVIEW.md](../AI_LICENSE_REVIEW.md)) | MIT / Apache-2.0 |
| ทักษะทีมปัจจุบัน (Website เป็น TypeScript) | ✅ | ภาษาเดียวกับ Engine | ต้องเพิ่ม Rust |
| ขนาดตัวติดตั้ง | ใหญ่ (~150 MB ไม่รวม PyTorch) | กลาง | เล็ก |

ตัวติดตั้งของ Forge จะใหญ่อยู่แล้วเพราะ PyTorch + CUDA (1–3 GB) ขนาดของ Electron จึงไม่ใช่ปัจจัยหลัก ส่วน Tauri ต้องเพิ่ม Rust เข้ามาโดยได้ประโยชน์น้อย

### 2.2 AI Engine แยก process

- UI ไม่ค้างระหว่าง Training และ Engine ล้มได้โดยไม่ทำให้ UI ล้ม (รองรับ Crash Recovery, BT-04.01)
- **JSON-RPC 2.0 ผ่าน stdio** ไม่เปิด network port จึงไม่มีโปรแกรมอื่นในเครื่องเรียก Engine ได้ (ดู [THREAT_MODEL.md](THREAT_MODEL.md))
- Engine เดียวกันใช้ซ้ำกับ CLI สำหรับทดสอบอัตโนมัติได้

### 2.3 Server: Python + FastAPI + PostgreSQL

- ภาษาเดียวกับ Engine จึงใช้โค้ดตรวจลายเซ็น License และ Model Package ร่วมกันได้ (`07-SHARED/shared-sdk/`)
- FastAPI สร้าง OpenAPI ได้ ตรวจเทียบกับ contract ใน `07-SHARED/api-contracts/` ใน CI ได้
- PostgreSQL รองรับ transaction และ constraint ที่ป้องกันการเปิดใช้งานเกินจำนวน Seat

### 2.4 Runtime: Python + ONNX Runtime (รุ่นแรก)

- ONNX Runtime รองรับ CPU / CUDA / DirectML / OpenVINO โดยใช้ไฟล์โมเดลเดียว
- ถ้าภายหลังต้องรันบนอุปกรณ์เล็ก (Raspberry Pi + Hailo) ให้ประเมิน C++ runtime เป็นงานแยก โดยใช้ Model Package รูปแบบเดิม

## 3. การล็อกเวอร์ชันและ Dependency

- ใช้ lockfile ทุกโปรเจกต์: `package-lock.json` (npm), `uv.lock` หรือ `requirements.txt` ที่ pin hash (Python)
- **ห้ามใช้ `latest`** ใน `package.json` (ตอนนี้ `01-WEBSITE` ใช้อยู่ ต้องแก้ในงาน BT-02)
- เพิ่ม dependency ใหม่ต้องผ่านการตรวจใบอนุญาตตาม [AI_LICENSE_REVIEW.md](../AI_LICENSE_REVIEW.md) และ license scanner ใน CI

## 4. เรื่องที่ต้องอนุมัติ

| รหัส | เรื่อง | ข้อเสนอ |
|---|---|---|
| T-01 | Desktop UI framework | Electron + React + TypeScript |
| T-02 | ภาษาของ License Server และ Business Console backend | Python + FastAPI + PostgreSQL |
| T-03 | Reverse proxy | เปลี่ยน nginx gateway เป็น Caddy ในงาน BT-10 (HTTPS อัตโนมัติ) |
| T-04 | Python package manager | uv (lockfile เร็ว ทำซ้ำได้) |
| T-05 | แพลตฟอร์มแรก | Windows 10/11 x64 + NVIDIA GPU (มี CPU fallback) · Linux สำหรับ Runtime |
