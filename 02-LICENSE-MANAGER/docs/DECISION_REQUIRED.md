# BT-03 — เรื่องที่ต้องให้เจ้าของโครงการตัดสินใจ

ระบบใช้ค่า "ข้อเสนอ" ด้านล่างไปก่อนเพื่อให้พัฒนาและทดสอบได้ ทุกค่าอยู่ใน `server/src/bt_license_server/policy.py` หรือ `catalog/entitlements.v1.json` เปลี่ยนได้จุดเดียว แล้วรัน test ใหม่

## A. นโยบาย License (ค้างจาก FEATURE_MATRIX §4)

| รหัส | เรื่อง | ค่าที่ระบบใช้ตอนนี้ (ข้อเสนอ) | ผลถ้าเปลี่ยน | Checklist |
|---|---|---|---|---|
| D-02 | Lite เริ่มนับ 90 วันจากวันไหน | วัน Activate ครั้งแรก (`TRIAL_STARTS_ON_FIRST_ACTIVATION = True`) | เปลี่ยนเป็นวันสมัคร = แก้ 1 บรรทัด | BT-03.01.15 |
| D-03 | หลังหมดอายุทำอะไรได้ | อ่านอย่างเดียว: เปิด Project และไฟล์ Export เดิมได้ แต่ Train / Export ใหม่ไม่ได้ (SDK: `status.read_only`) | ถ้าเลือก "ล็อกทั้งโปรแกรม" ต้องแก้ใน BT-04 ไม่ใช่ License Server | BT-03.01.25–26 |
| D-04 | Offline Grace Period | 14 วัน หลังครบรอบตรวจ 30 วัน (ออฟไลน์ได้สูงสุด 44 วัน) | ค่า `OFFLINE_GRACE` | BT-03.01.23 |
| D-05 | เงื่อนไขย้ายเครื่อง | ย้ายเองได้ 3 ครั้ง / 365 วัน เกินแล้วให้ Support กด Reset (Reset ไม่นับ) | ค่า `TRANSFERS_PER_YEAR` | BT-03.01.20, 24 |
| D-09 | Lite ทำ Segmentation ได้ไหม | ไม่ได้ (`forge.task.segmentation` = false) | แก้ catalog | BT-03.01.13 |
| D-10 | Runtime ต้อง Activate ไหม | Free ไม่ต้อง Activate / ไม่มีวันหมดอายุ · Pro ต้อง Activate | — | BT-03.01.17 (Runtime) |
| D-11 (ใหม่) | Runtime Pro ขายแบบไหน | รายปี (`annual`) เหมือน Professional | ถ้ามี Lifetime ให้เพิ่มใน catalog | — |
| D-12 (ใหม่) | เปลี่ยน Hardware แค่ไหนถึงนับเป็นเครื่องใหม่ | ต้องเหลือ hash ตรงกันอย่างน้อย 2 ใน 4 ส่วน (machine, cpu, mac, os) | ค่า `HARDWARE_MATCH_MIN` | BT-03.01.24 |

## B. ความขัดแย้งระหว่างคำสั่งกับเอกสารที่อนุมัติแล้ว (Conflict Report)

| # | ขัดแย้ง | สิ่งที่ทำ | ต้องการให้ตัดสิน |
|---|---|---|---|
| C-1 | คำสั่งงานบอก Professional มี Lifetime "ตามนโยบายที่อนุมัติ" แต่ Feature Matrix ✅ ระบุ Professional = รายปี, Enterprise = Lifetime | ยึด Feature Matrix: Professional ออกได้เฉพาะ `annual` (ระบบปฏิเสธ `lifetime` ด้วย BT-LIC-4423) | ถ้าจะขาย Professional Lifetime ให้แก้ Feature Matrix ก่อน แล้วเพิ่ม `lifetime` ใน catalog |
| C-2 | ไฟล์ที่คำสั่งอ้างถึง `PRODUCT_FEATURE_MATRIX.md/.json`, `FEATURE_ENTITLEMENT_SPEC.md` ไม่มีใน repo | ใช้ `00-MASTER/FEATURE_MATRIX.md` + `LICENSE_ARCHITECTURE.md` และสร้าง catalog JSON ที่ใช้งานจริง | ยืนยันว่า catalog นี้เป็น spec ทางการ หรือจะให้สร้างไฟล์ชื่อตามคำสั่ง |
| C-3 | ตัวอย่าง key ในคำสั่ง (`forge.training.detection`, `runtime.inference.single_model` ฯลฯ) ต่างจาก key ใน LICENSE_ARCHITECTURE (`forge.task.detection`) | ยึด key ในเอกสารสถาปัตยกรรม; key Runtime เดิม 2 ส่วน (`runtime.multi_model`) ไม่ผ่าน pattern ของ lease schema จึงเปลี่ยนเป็น `runtime.inference.multi_model`, `runtime.api.enabled`, `runtime.automation.enabled` (แก้ใน contract และเอกสารแล้ว) | รับทราบ |
| C-4 | AUTH_ARCHITECTURE เสนอ Desktop login แบบ Browser PKCE และ JWT | ทำ `/v1/auth/token` (email + password) และ token แบบ opaque เก็บ hash ในฐานข้อมูล (เพิกถอนได้ทันที) PKCE เลื่อนไปทำพร้อม BT-04 | อนุมัติการเลื่อน PKCE |
| C-5 | Tech Stack อนุมัติ Caddy แต่ `08-INFRASTRUCTURE` (BT-10) ใช้ nginx | ไม่แก้ BT-10; ให้ snippet `deployment/gateway-snippet.nginx.conf` ไว้ใช้ตอนรวม | เลือก Caddy หรือ nginx สำหรับ BT-10 |

## C. เรื่องปฏิบัติการ

| # | เรื่อง | สถานะ |
|---|---|---|
| O-1 | **Session อื่นสลับ branch ใน working tree เดียวกันระหว่างคืน** ทำให้ commit BT-03 4 ชุดไปอยู่บน `bt-02.01.03-corporate-home` — แก้แล้ว: ย้ายกลับ `feature/bt-03-license-manager`, คืน branch BT-02 ไปที่ `cf7ded2` โดยไม่แตะไฟล์เว็บที่ยังไม่ commit, แล้วทำงาน BT-03 ต่อใน worktree `../BIOTENSOR-Workspace-bt03` | แนะนำ: ให้แต่ละ agent ใช้ `git worktree` ของตัวเองเสมอ |
| O-2 | Staging environment ยังไม่มี (ไม่มี server / domain) | Deploy ทดสอบใน Docker บนเครื่องนี้แล้ว ต้องการ host ก่อน Deploy จริง (มีค่าใช้จ่าย = ต้องอนุมัติ) |
| O-3 | Private signing key ใน Production ควรอยู่ใน secret store / HSM | ตอนนี้เก็บเป็นไฟล์ 0600 ใน volume `/keys` ต้องเลือกบริการใน BT-10 |
| O-4 | อีเมลจริง (SMTP) | ยังไม่มีผู้ให้บริการ; staging/production ปฏิเสธการเริ่มระบบถ้าไม่ตั้ง SMTP |
