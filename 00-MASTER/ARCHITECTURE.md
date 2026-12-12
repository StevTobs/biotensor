# Architecture

**สถานะ: ร่าง** — ภาพรวมจาก Master Blueprint รายละเอียดเชิงเทคนิค (Tech stack, Database, API, Auth) ยังต้องตัดสินใจ

## ระบบและการเชื่อมต่อ

```text
                 ┌─────────────────┐
  ผู้ใช้ ───────▶ │  01-WEBSITE     │ ── ลงทะเบียน / ดาวน์โหลด ──┐
                 └─────────────────┘                            ▼
                                                     ┌──────────────────────┐
                                                     │ 02-LICENSE-MANAGER   │
                                                     └──────────▲───────────┘
                                                                │ เปิดใช้งานออนไลน์ /
                                                                │ ตรวจสิทธิ์ในเครื่อง
  ┌─────────────────┐   Model / Deployment Package   ┌──────────┴──────────┐
  │ 04-VISION-      │ ◀───────────────────────────── │ 03-VISION-FORGE     │
  │ RUNTIME         │                                │ (Desktop, Lite/Pro) │
  └─────────────────┘                                └─────────────────────┘

  06-BUSINESS-CONSOLE ── จัดการลูกค้า / License / Version / Download
  05-TGTS (โปรเจกต์แยก) ── Edge → Server → Web
  09-ENTERPRISE-PROJECTS ── BCM (Center Manager) / BEM (Edge Manager)
```

## จุดเชื่อมต่อ

ดูตารางในหัวข้อ 3 ของ [BIOTENSOR_MASTER_BLUEPRINT.md](BIOTENSOR_MASTER_BLUEPRINT.md) contract ที่ตกลงแล้วเก็บใน `07-SHARED/api-contracts/`

## Deployment ปัจจุบัน

`08-INFRASTRUCTURE/docker-compose.yml`: `gateway` (nginx, port 80) → `website` (nginx static) — ยังไม่มี HTTPS

## ต้องตัดสินใจ

- [ ] Technology Stack ของ Desktop App, License Server, Runtime
- [ ] Database Schema และ API Inventory
- [ ] Authentication / License Architecture
- [ ] รูปแบบ Model Package และแพลตฟอร์มแรกของ Runtime
- [ ] ความสัมพันธ์ TGTS กับ Runtime
