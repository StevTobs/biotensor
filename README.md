# BIOTENSOR

Workspace กลางของ BIOTENSOR AI FORGE — ซอฟต์แวร์ Computer Vision แบบ Local AI / On-Premise สำหรับลูกค้า B2B / Enterprise

## โครงสร้าง

| โฟลเดอร์ | Roadmap | Priority | สถานะ |
|---|---|---|---|
| [00-MASTER](00-MASTER/) | BT-01 | P0 | เอกสารหลักและ Checklist V5 |
| [01-WEBSITE](01-WEBSITE/) | BT-02 | P0 | เว็บไซต์รุ่นแรก (Astro) |
| [02-LICENSE-MANAGER](02-LICENSE-MANAGER/) | BT-03 | P0 | ยังไม่เริ่ม |
| [03-VISION-FORGE](03-VISION-FORGE/) | BT-04 | P0 | ยังไม่เริ่ม |
| [04-VISION-RUNTIME](04-VISION-RUNTIME/) | BT-05 | P0 | ยังไม่เริ่ม |
| — | BT-06 Cross-system Integration & Testing | P0 | ยังไม่เริ่ม |
| [05-TGTS](05-TGTS/) | BT-07 | P1 | โปรเจกต์แยก — เก็บเฉพาะจุดเชื่อมต่อ |
| [06-BUSINESS-CONSOLE](06-BUSINESS-CONSOLE/) | BT-08 | P1 | ยังไม่เริ่ม |
| [07-SHARED](07-SHARED/) | BT-09 | P1 | มี brand assets |
| [08-INFRASTRUCTURE](08-INFRASTRUCTURE/) | BT-10 | P1 | Docker Compose + gateway |
| [09-ENTERPRISE-PROJECTS](09-ENTERPRISE-PROJECTS/) | BT-11 | P2 | ยังไม่เริ่ม |

## เริ่มต้น

- อ่าน [00-MASTER/BIOTENSOR_MASTER_BLUEPRINT.md](00-MASTER/BIOTENSOR_MASTER_BLUEPRINT.md) ก่อน
- AI Coding Agent อ่าน [AGENTS.md](AGENTS.md)
- เปิด [00-MASTER/BIOTENSOR-Checklist-V5.html](00-MASTER/BIOTENSOR-Checklist-V5.html) ในเบราว์เซอร์เพื่อดูและติ๊กความคืบหน้า

## รันเว็บไซต์

```bash
cd 01-WEBSITE && npm ci && npm run dev                          # http://localhost:4321/
docker compose -f 08-INFRASTRUCTURE/docker-compose.yml up --build  # http://localhost/
```

## ข้อมูลลับ

รหัสผ่าน กุญแจ และข้อมูลเซิร์ฟเวอร์ห้ามเก็บใน workspace นี้ ใช้ password manager หรือไฟล์ `.env` ที่ไม่ถูก commit (ดู `.gitignore`)
