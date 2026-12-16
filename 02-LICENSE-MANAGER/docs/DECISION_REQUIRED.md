# BT-03 — เรื่องที่ต้องให้เจ้าของโครงการตัดสินใจ

> **อนุมัติแล้ว 2026-12-13 (เจ้าของโครงการยืนยันในแชต):** ใช้ค่าที่ระบบใช้อยู่ของ **D-03, D-04, D-05, C-1, W-1, W-2, W-5, W-6** เป็นค่าจริง ไม่ต้องแก้โค้ด — D-03 หมดอายุ = อ่านอย่างเดียว · D-04 grace 14 วันหลังรอบตรวจ 30 วัน · D-05 ย้ายเครื่องเอง 3 ครั้ง / 365 วัน · C-1 Professional = รายปีเท่านั้น (Enterprise = Lifetime) · W-1 session เว็บ 7 วัน / idle 24 ชม. · W-2 ลิงก์อีเมลใช้ `?token=` · W-5 ดาวน์โหลดได้เมื่อยืนยันอีเมล (ไม่ต้องมี License) · W-6 ยอมรับพฤติกรรมช่วง SMTP ล่ม · W-3 (Resend) และ W-4 (deploy) ทำแล้ว · ข้ออื่นในไฟล์นี้ (D-02, D-09–D-12, C-2–C-5) ยังไม่ได้ยืนยันในรอบนี้

ระบบใช้ค่า "ข้อเสนอ" ด้านล่างไปก่อนเพื่อให้พัฒนาและทดสอบได้ ทุกค่าอยู่ใน `server/src/bt_license_server/policy.py` หรือ `catalog/entitlements.v1.json` เปลี่ยนได้จุดเดียว แล้วรัน test ใหม่

## A. นโยบาย License (ค้างจาก FEATURE_MATRIX §4)

| รหัส | เรื่อง | ค่าที่ระบบใช้ตอนนี้ (ข้อเสนอ) | ผลถ้าเปลี่ยน | Checklist |
|---|---|---|---|---|
| D-02 | Lite เริ่มนับวันทดลอง (7 วัน, เดิม 90) จากวันไหน | วัน Activate ครั้งแรก (`TRIAL_STARTS_ON_FIRST_ACTIVATION = True`) | เปลี่ยนเป็นวันสมัคร = แก้ 1 บรรทัด | BT-03.01.15 |
| D-03 | หลังหมดอายุทำอะไรได้ | อ่านอย่างเดียว: เปิด Project และไฟล์ Export เดิมได้ แต่ Train / Export ใหม่ไม่ได้ (SDK: `status.read_only`) | ถ้าเลือก "ล็อกทั้งโปรแกรม" ต้องแก้ใน BT-04 ไม่ใช่ License Server | BT-03.01.25–26 |
| D-04 | Offline Grace Period | 14 วัน หลังครบรอบตรวจ 30 วัน (ออฟไลน์ได้สูงสุด 44 วัน) | ค่า `OFFLINE_GRACE` | BT-03.01.23 |
| D-05 | เงื่อนไขย้ายเครื่อง | ย้ายเองได้ 3 ครั้ง / 365 วัน เกินแล้วให้ Support กด Reset (Reset ไม่นับ) | ค่า `TRANSFERS_PER_YEAR` | BT-03.01.20, 24 |
| D-09 | Lite ทำ Segmentation ได้ไหม | ไม่ได้ (`forge.task.segmentation` = false) | แก้ catalog | BT-03.01.13 |
| D-10 | Runtime ต้อง Activate ไหม | Free ไม่ต้อง Activate / ไม่มีวันหมดอายุ · Pro ต้อง Activate | — | BT-03.01.17 (Runtime) |
| D-11 (ใหม่) | Runtime Pro ขายแบบไหน | รายปี (`annual`) เหมือน Professional | ถ้ามี Lifetime ให้เพิ่มใน catalog | — |
| D-12 (ใหม่) | เปลี่ยน Hardware แค่ไหนถึงนับเป็นเครื่องใหม่ | ต้องเหลือ hash ตรงกันอย่างน้อย 2 ใน 4 ส่วน (machine, cpu, mac, os) | ค่า `HARDWARE_MATCH_MIN` | BT-03.01.24 |

> **2026-12-13 (งาน BT-03.01.50–51):** คำสั่งงานมีหัวข้อ "ข้อตัดสินใจที่ได้แล้ว" สำหรับ D-03, D-04, D-05, C-1 และ SMTP แต่ค่าที่ส่งมายังเป็นช่องว่าง (`<...>`) จึง **ไม่ได้แก้โค้ด** ทุกค่ายังเป็นข้อเสนอเดิมด้านบน รอคำตอบจริง

## B. ความขัดแย้งระหว่างคำสั่งกับเอกสารที่อนุมัติแล้ว (Conflict Report)

| # | ขัดแย้ง | สิ่งที่ทำ | ต้องการให้ตัดสิน |
|---|---|---|---|
| C-1 | คำสั่งงานบอก Professional มี Lifetime "ตามนโยบายที่อนุมัติ" แต่ Feature Matrix ✅ ระบุ Professional = รายปี, Enterprise = Lifetime | ยึด Feature Matrix: Professional ออกได้เฉพาะ `annual` (ระบบปฏิเสธ `lifetime` ด้วย BT-LIC-4423) | ถ้าจะขาย Professional Lifetime ให้แก้ Feature Matrix ก่อน แล้วเพิ่ม `lifetime` ใน catalog |
| C-2 | ไฟล์ที่คำสั่งอ้างถึง `PRODUCT_FEATURE_MATRIX.md/.json`, `FEATURE_ENTITLEMENT_SPEC.md` ไม่มีใน repo | ใช้ `00-MASTER/FEATURE_MATRIX.md` + `LICENSE_ARCHITECTURE.md` และสร้าง catalog JSON ที่ใช้งานจริง | ยืนยันว่า catalog นี้เป็น spec ทางการ หรือจะให้สร้างไฟล์ชื่อตามคำสั่ง |
| C-3 | ตัวอย่าง key ในคำสั่ง (`forge.training.detection`, `runtime.inference.single_model` ฯลฯ) ต่างจาก key ใน LICENSE_ARCHITECTURE (`forge.task.detection`) | ยึด key ในเอกสารสถาปัตยกรรม; key Runtime เดิม 2 ส่วน (`runtime.multi_model`) ไม่ผ่าน pattern ของ lease schema จึงเปลี่ยนเป็น `runtime.inference.multi_model`, `runtime.api.enabled`, `runtime.automation.enabled` (แก้ใน contract และเอกสารแล้ว) | รับทราบ |
| C-4 | AUTH_ARCHITECTURE เสนอ Desktop login แบบ Browser PKCE และ JWT | ทำ `/v1/auth/token` (email + password) และ token แบบ opaque เก็บ hash ในฐานข้อมูล (เพิกถอนได้ทันที) PKCE เลื่อนไปทำพร้อม BT-04 | อนุมัติการเลื่อน PKCE |
| C-5 | Tech Stack อนุมัติ Caddy แต่ `08-INFRASTRUCTURE` (BT-10) ใช้ nginx | ไม่แก้ BT-10; ให้ snippet `deployment/gateway-snippet.nginx.conf` ไว้ใช้ตอนรวม | เลือก Caddy หรือ nginx สำหรับ BT-10 |

## C. เชื่อมเว็บไซต์ (BT-03.01.50–51) — ค่าที่ใช้ไปก่อน

| # | เรื่อง | ค่าที่ระบบใช้ตอนนี้ (ข้อเสนอ) | ผลถ้าเปลี่ยน |
|---|---|---|---|
| W-1 | อายุ session ของเว็บ (cookie `bt_session`) | 7 วัน, หมดถ้าไม่ใช้ 24 ชม. | `WEB_SESSION_TTL` / `WEB_SESSION_IDLE` ใน `policy.py` |
| W-2 | token ในลิงก์อีเมลอยู่ใน query (`?token=`) ตามคำสั่ง | gateway ปิด log ของ `/account/` แล้ว; หน้าเว็บต้องตั้ง `no-referrer` และลบ token จาก URL (`WEBSITE_INTEGRATION.md` §3) | ถ้าใช้ `#token=` (fragment) token จะไม่ถูกส่งถึง server / log เลย — แก้ `web_link()` 1 บรรทัด + หน้าเว็บอ่าน `location.hash` |
| W-3 | ผู้ให้บริการ SMTP | **Resend** (เลือกแทน Brevo ที่ยืนยันเบอร์ไม่ผ่าน) ตั้งแล้ว 2026-12-13 | ต้องรองรับ port 587 STARTTLS (ตรวจใบรับรอง) |
| W-4 | Deploy production | **ทำแล้ว 2026-12-13** (เจ้าของโครงการอนุมัติในแชต) · HTTPS เปิดแล้ว · SMTP = Resend (ตั้งแล้ว ส่งได้) | ขั้นตอนพร้อมใน `08-INFRASTRUCTURE/LICENSE_SERVER.md` |
| W-5 | ดาวน์โหลดได้เมื่อ | ยืนยันอีเมลแล้ว (ตาม Checklist "ลงทะเบียน Email ก่อน Download") ไม่ต้องมี License | ถ้าต้องมี License ที่ active ก่อน ต้องเพิ่มเงื่อนไขใน `downloads.create_link` |
| W-6 | ช่วง SMTP ล่ม: สมัครด้วยอีเมลที่ยืนยันแล้วได้ 202 (ไม่ต้องส่งเมล) ส่วนอีเมลใหม่ได้ 503 | ยอมรับไว้ก่อน (เปิดเผยการมีบัญชีได้เฉพาะตอน SMTP ล่ม) | ถ้าไม่ยอมรับ: ส่งอีเมลแจ้ง "มีบัญชีแล้ว" ทุกครั้ง (ต้องมีข้อความอีเมลที่อนุมัติ) |
| C-5 (อัปเดต) | Caddy หรือ nginx | ใช้ nginx ตาม gateway ที่ deploy อยู่ (BT-02.01.22) | — |

## D. เรื่องปฏิบัติการ

| # | เรื่อง | สถานะ |
|---|---|---|
| O-1 | **Session อื่นสลับ branch ใน working tree เดียวกันระหว่างคืน** ทำให้ commit BT-03 4 ชุดไปอยู่บน `bt-02.01.03-corporate-home` — แก้แล้ว: ย้ายกลับ `feature/bt-03-license-manager`, คืน branch BT-02 ไปที่ `cf7ded2` โดยไม่แตะไฟล์เว็บที่ยังไม่ commit, แล้วทำงาน BT-03 ต่อใน worktree `../BIOTENSOR-Workspace-bt03` | แนะนำ: ให้แต่ละ agent ใช้ `git worktree` ของตัวเองเสมอ |
| O-2 | Staging environment ยังไม่มี (ไม่มี server / domain) | Deploy ทดสอบใน Docker บนเครื่องนี้แล้ว ต้องการ host ก่อน Deploy จริง (มีค่าใช้จ่าย = ต้องอนุมัติ) |
| O-3 | Private signing key ใน Production ควรอยู่ใน secret store / HSM | ตอนนี้เก็บเป็นไฟล์ 0600 ใน volume `/keys` ต้องเลือกบริการใน BT-10 |
| O-4 | อีเมลจริง (SMTP) | ยังไม่มีผู้ให้บริการ; staging/production ปฏิเสธการเริ่มระบบถ้าไม่ตั้ง SMTP |
| O-5 | การ deploy เว็บตาม `08-INFRASTRUCTURE/README.md` ใช้ `rm -rf 08-INFRASTRUCTURE` และ compose ไฟล์เดียว | หลังรวม branch ต้องใช้ compose 3 ไฟล์และส่ง `02-LICENSE-MANAGER` + `07-SHARED` ด้วย ไม่เช่นนั้น API หาย (`LICENSE_SERVER.md` "ข้อควรระวัง"); ค่าลับย้ายไป `/opt/biotensor-secrets/` แล้ว |
| O-6 | `nginx.prod.conf` และ `docker-compose.prod.yml` มีทั้งใน branch นี้และ `bt-02.01-website-completion` | branch นี้เพิ่มแค่บรรทัด `include` — ถ้า merge BT-02 ก่อนจะ conflict 1 บรรทัด ให้เก็บบรรทัด include ไว้ |

## E. ข้อความ Legal ฉบับ 2026-12-13-review-2 — ค่าที่ใช้ไปก่อนและข้อเสนอ

ทำแล้ว: `close-account`, `retention`, `export-user` (คู่มือ: [PRIVACY_OPERATIONS.md](PRIVACY_OPERATIONS.md)) ยังไม่ได้รันบน production

**เจ้าของอนุมัติ "ใช้ตามที่เสนอ" (2026-12-14):** E-1 90 วัน · E-2 1 ปี · E-3 ทางเลือก ก. (ยอมรับ ตรงกับข้อความเว็บ) · E-4 เก็บ backup ฐานข้อมูล 30 วัน · E-5 ทำแล้ว (`PATCH /v1/me`, PR #16) · E-6 journald `MaxRetentionSec=365day` · E-7 ติดตั้ง cron หลังดูผล `--dry-run`

ผล `retention --dry-run` บน production (2026-12-14): ทุกรายการเป็น 0 (ยังไม่มีบัญชีที่ปิด ไม่มีบันทึกอายุเกิน 1 ปี) · backup ที่อายุเกิน 30 วัน: 0 ไฟล์

**ติดตั้งบน production แล้ว 2026-12-15 (เจ้าของอนุมัติ):** `/etc/cron.d/biotensor-license-retention` (E-7, ทุกวัน 03:30 UTC — รันครั้งแรกด้วยมือแล้ว ไม่มีข้อมูลถูกลบ) · `/etc/cron.d/biotensor-backup-prune` (E-4, 04:00 UTC) · journald `MaxRetentionSec=365day` + Docker `log-driver: journald` (E-6 — container ทุกตัวสร้างใหม่ เว็บหยุดราว 20 วินาที) · สำรองก่อนติดตั้ง `20261215T172326Z`

| # | เรื่อง | ค่าที่ใช้ไปก่อน | ต้องตัดสินใจ |
|---|---|---|---|
| E-1 | ลบ/ทำให้ระบุตัวตนไม่ได้หลังปิดบัญชี | 90 วัน (`CLOSED_ACCOUNT_RETENTION`) ตรงกับเว็บ | ยืนยัน 90 วัน — เหตุที่ไม่ลบทันที: ให้เวลาเปลี่ยนใจ/ตรวจข้อโต้แย้ง และ backup ฐานข้อมูลเก่าหมดอายุไปพร้อมกัน |
| E-2 | บันทึกความปลอดภัย (audit log มี IP) | 365 วัน (`SECURITY_LOG_RETENTION` + trigger ใน migration 0004) ตรงกับเว็บ | ยืนยัน 1 ปี ถ้าเปลี่ยน ต้องแก้ทั้ง policy.py และ migration ใหม่ |
| E-3 | ป้องกันขอ trial ซ้ำหลังลบบัญชี | เมื่อลบบัญชี ข้อมูลอุปกรณ์ของ trial ถูกลบด้วย → เครื่องเดิมขอ trial ใหม่ได้หลัง 90 วัน | ก. ยอมรับ (ตรงกับข้อความเว็บ) ข. เก็บแค่ hash ของ fingerprint ไว้กันซ้ำ 1 ปี → ต้องเพิ่มข้อความในเว็บ Privacy ข้อ 6 |
| E-4 | สำเนา backup ฐานข้อมูล | `/opt/biotensor-backups` ไม่มีการลบอัตโนมัติ — ข้อมูลที่ลบแล้วยังอยู่ใน backup เก่า | เสนอ: เก็บ backup ฐานข้อมูล 30 วัน แล้วลบ (key backup ที่เข้ารหัสเก็บต่อ) |
| E-5 | คำขอแก้ไขข้อมูล (Privacy ข้อ 7) | ยังไม่มีเครื่องมือ ผู้ใช้แก้ชื่อเองไม่ได้ เจ้าหน้าที่ต้องแก้ในฐานข้อมูลด้วยมือ | เสนอ: `PATCH /v1/me` (ชื่อ, การรับข่าวสาร) + หน้าแก้ในเว็บ เป็นงานถัดไป |
| E-6 | log ของ Docker / nginx | ยังไม่จำกัดอายุ (json-file ค่าเริ่มต้น) | เลือก journald `MaxRetentionSec=365day` (แนะนำ) หรือ json-file จำกัดขนาด — ต้อง recreate container (gateway หยุดไม่กี่วินาที) |
| E-7 | cron ลบตามระยะเวลา | ติดตั้งแล้ว 2026-12-15 (`deployment/privacy-retention.cron.example`) | อนุมัติให้ติดตั้งหลัง deploy และหลังรัน `--dry-run` บน production ให้ดูผลก่อน |

### ข้อความบนเว็บที่ไม่ตรงกับระบบ (ส่ง BT-02)

1. **Privacy ข้อ 6 ลิงก์ในอีเมล:** "session การเข้าสู่ระบบสิ้นสุดเมื่อไม่ได้ใช้ 24 ชั่วโมง และนานที่สุด 7 วัน" ตรงเฉพาะเว็บไซต์ แอปบนเครื่อง (Vision Forge) อยู่ในระบบได้ 30 วัน (`REFRESH_TOKEN_TTL`) → เสนอ: "session การเข้าสู่ระบบบนเว็บไซต์สิ้นสุดเมื่อไม่ได้ใช้ 24 ชั่วโมง และนานที่สุด 7 วัน การเข้าสู่ระบบในซอฟต์แวร์ BIOTENSOR บนเครื่องของคุณอยู่ได้นานที่สุด 30 วัน"
2. **Privacy ข้อ 2 อีเมลที่เราส่ง:** "ที่อยู่อีเมล หัวเรื่อง และเวลา" — server บันทึกแค่หัวเรื่องและเวลา (ไม่บันทึกที่อยู่) ส่วน Resend เก็บบันทึกการส่งรวมที่อยู่ → เสนอ: "อีเมลที่เราส่งถึงคุณ: เซิร์ฟเวอร์ของเราบันทึกหัวเรื่องและเวลาของอีเมลเกี่ยวกับบัญชี ผู้ให้บริการส่งอีเมล (ข้อ 5) เก็บบันทึกการส่งซึ่งรวมที่อยู่อีเมลตามนโยบายของผู้ให้บริการ"
3. **Privacy ข้อ 6 (เพิ่มถ้าเลือก E-4):** "สำเนาสำรองของฐานข้อมูลเก็บไม่เกิน 30 วัน ข้อมูลที่ลบแล้วจะหายจากสำเนาสำรองภายในระยะนั้น"

### ข้อเสนอ: ให้ผู้ใช้เดิมยอมรับข้อตกลงฉบับใหม่ (ออกแบบเท่านั้น ยังไม่ทำ ยังไม่ deploy)

ตอนนี้ server เก็บค่า `accept_terms_version` ที่เว็บส่งมาตอนสมัครโดยไม่ตรวจว่าเป็นฉบับปัจจุบัน บัญชีเดิมมี `draft-2026-12-13` หรือ `2026-12-13-review`

- **Config:** `BT_LICENSE_CURRENT_TERMS_VERSION=2026-12-13-review-2` และ `BT_LICENSE_TERMS_ACCEPT_REQUIRED=false|true`
- **`GET /v1/me` และ `GET /v1/auth/session`** เพิ่ม `accepted_terms_version` และ `terms_acceptance_required: bool` (= เปิด required และฉบับที่ยอมรับไม่ตรงกับฉบับปัจจุบัน) — เพิ่ม field เท่านั้น ไม่กระทบ client เดิม
- **`POST /v1/me/accept-terms`** body `{ "version": "<ต้องตรงกับฉบับปัจจุบัน>" }` → 204 บันทึก version + เวลา + audit `terms.accept` (IP) ฉบับไม่ตรง → 409 `BT-LIC-1410` (code ใหม่) ต้องมี CSRF สำหรับ cookie session
- **`POST /v1/accounts`** ตรวจว่า `accept_terms_version` ตรงฉบับปัจจุบัน (ตอนนี้รับทุกค่า)
- **ถ้าไม่ยอมรับ:** เสนอให้ใช้งานที่มีอยู่ต่อได้ (License/แอปไม่ถูกบล็อก) แต่ขอ trial ใหม่และดาวน์โหลดไม่ได้จนกว่าจะยอมรับ → `403 BT-LIC-1411`
- **ผลกระทบเว็บ (BT-02):** หลังเข้าสู่ระบบ ถ้า `terms_acceptance_required` เป็นจริง แสดงหน้าหรือแถบ "ข้อตกลงมีการเปลี่ยนแปลง" ลิงก์ไปหน้า legal + ปุ่มยอมรับ (เรียก accept-terms) และรับมือ 1410/1411 หน้าสมัครต้องส่ง version ปัจจุบันเสมอ
- **ผลกระทบแอป (BT-04):** ไม่มีในรอบแรก (แอปไม่เรียก trial/ดาวน์โหลด)
- **ต้องตัดสินใจ:** การเปลี่ยนจาก draft → review-2 เป็นการเปลี่ยนสาระสำคัญหรือไม่ (ผู้ตรวจทางกฎหมายควรตอบ) ถ้าไม่ใช่ แจ้งทางอีเมลอย่างเดียวก็พอ ไม่ต้องสร้าง API นี้


## F. Lite trial 7 วัน (เจ้าของสั่ง 2026-12-13)

ทำแล้ว (OpenAPI 0.5.0): catalog `trial_days` 90 → 7 นับจาก Activate ครั้งแรก (D-02 เดิม) · bt_admin ตั้งระยะได้ตามต้องการผ่าน `PATCH /admin/licenses/{id}` `{trial_days}` หรือ `{expires_at}` และปุ่ม +7 / ตั้งเป็น 30 / กำหนดเอง ใน Admin Dashboard · audit before/after ทุกครั้ง · client SDK ถามเซิร์ฟเวอร์วันละครั้งหลังหมดอายุ จึงรับการขยายได้โดยไม่ต้อง Activate ใหม่

| # | เรื่อง | ค่าที่ใช้ไปก่อน | ต้องตัดสินใจ |
|---|---|---|---|
| F-1 | ระยะที่ admin ตั้งได้ | **เจ้าของตัดสิน 2026-12-14:** ไม่จำกัด แต่ไม่ควรเกิน 30 วัน → เกิน 30 วันต้องใส่เหตุผล (server ตรวจ, เก็บใน audit, Dashboard เตือน) · เพดานกันพิมพ์ผิด 365 วัน | – |
| F-2 | trial ที่ออกไปแล้วตอน 90 วันแต่ยังไม่เริ่มนับ | **เจ้าของตัดสิน 2026-12-14: ไม่เก็บ 90 วัน** → production 2 รายการปรับเป็นค่าเริ่มต้น 7 วันแล้ว (สำรอง DB ก่อน, audit `license.update` เหตุผล "owner decision 2026-12-14") | – |
| F-3 | trial ที่เริ่มนับแล้ว | ไม่แตะ (`expires_at` เดิม) | – |
| F-4 | เอกสาร 00-MASTER ยังเขียน 90 วัน: FEATURE_MATRIX.md, LICENSE_ARCHITECTURE.md, PRODUCT_PORTFOLIO.md, BIOTENSOR_MASTER_BLUEPRINT.md, DEVELOPMENT_STANDARD.md, Checklist ("Lite ฟรี 90 วัน") | **แก้แล้ว 2026-12-16** (เจ้าของสั่ง BT-03) — Checklist แก้เฉพาะชื่อรายการ ไม่ได้ติ๊ก | — |
| F-5 | `catalog_version` | คงที่ 1 (เปลี่ยนแค่ระยะ trial ไม่ใช่ entitlement) | – |

## G. Education Edition (เจ้าของสั่ง 2026-12-16)

ทำแล้ว (OpenAPI 0.7.0, migration `0007`) แต่**ยังไม่ deploy production**:
- edition `education` ใช้ term ใหม่ชื่อ `fixed` ได้ฟีเจอร์เท่า Professional
- เจ้าหน้าที่ `bt_admin` / `bt_sales` ออก License ด้วยปุ่ม "ออก License Education" ในแท็บลูกค้า เลือกวันสิ้นสุด จำนวน Seat และชื่อคอร์ส
- แก้วันสิ้นสุดได้ด้วยปุ่ม "เปลี่ยนวันสิ้นสุด"
- แอป Vision Forge และหน้าบัญชีบนเว็บแสดงข้อความ "ห้ามใช้เชิงพาณิชย์" (แสดงผลเท่านั้น)

| # | เรื่อง | ค่าที่ใช้ไปก่อน | ต้องตัดสินใจ |
|---|---|---|---|
| G-1 | ระยะสูงสุด | 365 วันนับจากวันออก (ทั้งตอนออกและตอนแก้วันสิ้นสุด) นานกว่านั้นให้ออก License ใหม่ | – |
| G-2 | วันเริ่มนับ | วันที่ออก ไม่ใช่วัน Activate ทุกเครื่องของคอร์สจึงหมดพร้อมกัน | – |
| G-3 | ตรวจคุณสมบัติผู้เรียน / สถาบัน | ไม่มีในระบบ เจ้าหน้าที่ตรวจเองก่อนออก | ❓ ต้องมีเอกสารยืนยันไหม |
| G-4 | ข้อความใน EULA / Commercial License | ยังไม่มีข้อ "ใช้เพื่อการศึกษาเท่านั้น" ในเอกสาร Legal | ❓ ต้องเพิ่มข้อความ Legal (BT-01.01.13) |
| G-5 | `catalog_version` | คงที่ 1 (เพิ่ม edition ใหม่ ไม่ได้เปลี่ยนสิทธิ์ของ edition เดิม) | – |
| G-6 | Downgrade migration | `0007` downgrade จะไม่ผ่านถ้ายังมี License Education อยู่ (ตั้งใจ ไม่ให้แก้สิทธิ์ลูกค้าเงียบๆ) | – |
