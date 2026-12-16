# BT-03 — Development Progress

อัปเดต: 2026-12-16 · Branch `feature/bt-03-license-manager` · สถานะใน Checklist ยังไม่ถูกแก้ (รอเจ้าของโครงการอนุมัติ — ห้าม agent ติ๊กเอง)

สถานะที่ใช้: NOT STARTED · IN PROGRESS · BLOCKED · IMPLEMENTED · TEST PASSED · TEST FAILED · READY FOR REVIEW · APPROVED (เจ้าของโครงการเท่านั้น)

**ก่อนเริ่ม:** 8/51 ติ๊กแล้วใน Checklist (BT-03.01.15–22 นโยบายที่อนุมัติแล้ว; ยังไม่มีโค้ด) · **ตอนนี้:** 51/51 ติ๊กใน Checklist แล้ว (BT-03.01.50–51 อนุมัติโดยเจ้าของโครงการ 2026-12-16)

| Step | งาน | สถานะ | หลักฐาน / หมายเหตุ |
|---|---|---|---|
| **License Server** | | | |
| BT-03.01.01 | User Registration | READY FOR REVIEW | `test_register_*` |
| BT-03.01.02 | Email Verification | READY FOR REVIEW | `test_verify_token_is_single_use`; อีเมลจริงรอ SMTP (O-4) |
| BT-03.01.03 | Authentication | READY FOR REVIEW | token + refresh rotation; Desktop PKCE เลื่อน (C-4) |
| BT-03.01.04 | License Generation | READY FOR REVIEW | trial + admin issue |
| BT-03.01.05 | Activation | READY FOR REVIEW | scenario 1, 7, 8 |
| BT-03.01.06 | Validation | READY FOR REVIEW | monthly refresh, scenario 14 |
| BT-03.01.07 | Expiration | READY FOR REVIEW | scenario 3, 12 |
| BT-03.01.08 | Renewal | READY FOR REVIEW | `test_professional_annual_two_seats_and_renewal` |
| BT-03.01.09 | Revocation | READY FOR REVIEW | scenario 4, suspend / reinstate |
| BT-03.01.10 | Transfer | READY FOR REVIEW | scenario 9 |
| BT-03.01.11 | Device Registration | READY FOR REVIEW | device key + fingerprint |
| BT-03.01.12 | Device Management | READY FOR REVIEW | `/v1/me/activations`, admin reset |
| BT-03.01.13 | Feature Entitlement | READY FOR REVIEW | catalog v1, custom + dependency validation |
| BT-03.01.14 | Audit Log | READY FOR REVIEW | append-only (PostgreSQL) |
| **License Policy** | | | |
| BT-03.01.15–22 | (ติ๊กไว้แล้ว — นโยบาย) | IMPLEMENTED + TEST PASSED | Lite 90 วัน, online activation, offline, monthly, 1 device/seat, transfer, annual, Enterprise lifetime |
| BT-03.01.23 | Offline Grace Period | READY FOR REVIEW | ค่า 14 วัน = ข้อเสนอ **D-04** |
| BT-03.01.24 | เงื่อนไขเปลี่ยน Hardware | READY FOR REVIEW | ≥ 2/4 ตรงกัน (D-12), โควตาย้าย 3/ปี (D-05) |
| BT-03.01.25 | พฤติกรรมหลังหมดอายุ | READY FOR REVIEW | `read_only` = ข้อเสนอ **D-03** |
| BT-03.01.26 | สิทธิ์ Project / Export เดิมหลังหมดอายุ | READY FOR REVIEW | SDK บอก `read_only`; การบังคับจริงอยู่ใน BT-04 |
| **License Security** | | | |
| BT-03.01.27 | Digital Signature | READY FOR REVIEW | Ed25519 |
| BT-03.01.28 | Asymmetric Cryptography | READY FOR REVIEW | server key + device key |
| BT-03.01.29 | Secure Local Storage | READY FOR REVIEW | DPAPI (Windows) |
| BT-03.01.30 | Hardware Fingerprint | READY FOR REVIEW | salted hash ต่อชิ้นส่วน |
| BT-03.01.31 | ตรวจเวลาเครื่องผิดปกติ | READY FOR REVIEW | scenario 13 |
| BT-03.01.32 | ป้องกันเปิดใช้งานซ้ำซ้อน | READY FOR REVIEW | scenario 8 |
| BT-03.01.33 | API Rate Limiting | READY FOR REVIEW | `test_login_rate_limit` |
| BT-03.01.34 | Key Rotation | READY FOR REVIEW | `test_rotated_key_is_trusted_through_endorsement` ¹ |
| BT-03.01.35 | Backup & Recovery | READY FOR REVIEW | backup / restore ทดสอบบน Docker จริง |
| BT-03.01.36 | Security Test | READY FOR REVIEW | `SECURITY_REVIEW.md`; ยังไม่มี pentest ภายนอก |
| **Admin Dashboard** | | | |
| BT-03.01.37–42 | จำนวนลูกค้า / Trial / Active / Expired / Device List / Conversion Rate | READY FOR REVIEW | `/v1/admin/stats`, UI test |
| BT-03.01.43–46 | ออก License / ต่ออายุ / ระงับ / Reset Device | READY FOR REVIEW | role matrix, audit |
| BT-03.01.47 | Export Report | READY FOR REVIEW | CSV กัน formula injection |
| **Integration gate** | | | |
| BT-03.01.48 | License Test Client | READY FOR REVIEW | e2e ผ่าน process จริง |
| BT-03.01.49 | ทดสอบ signed offline lease และ clock rollback | READY FOR REVIEW | scenario 5, 6, 10–13 |
| BT-03.01.50 | เชื่อม Website Registration / Portal / Download Center | APPROVED (2026-12-16) · **deploy production แล้ว 2026-12-13** · SMTP = Resend | cookie session + CSRF, ลิงก์อีเมลไปหน้าเว็บ, SMTP ล่ม = 5504, `/api/license/` บน gateway (`08-INFRASTRUCTURE/LICENSE_SERVER.md`), ทดสอบ gateway ในเครื่อง 29 + 21 ข้อ · production: commit `18e0d61`, HTTPS Let's Encrypt, smoke test ผ่าน gateway จริงผ่าน, ส่งอีเมลยืนยันผ่าน Resend สำเร็จ (ยังไม่ได้ทดสอบกล่องจดหมายจริง / สแปม) · หน้าเว็บ = BT-02 (`WEBSITE_INTEGRATION.md`) |
| BT-03.01.51 | เปิด Download หลังตรวจสิทธิ์ | APPROVED (2026-12-16) | ตัวติดตั้งให้ดาวน์โหลดผ่านลิงก์ใช้ครั้งเดียวหลังตรวจสิทธิ์เท่านั้น (PR #30, `15bd26b`) · เว็บแสดงขนาดไฟล์และ SHA-256 (PR #31) · เจ้าของโครงการทดสอบดาวน์โหลด Vision Forge 0.1.0 บน production ผ่าน 2026-12-16 (PR #34, `cfcc273`) · ข้อจำกัด: ยังไม่ code sign (SmartScreen เตือน), ดาวน์โหลดสะดุดต้องขอลิงก์ใหม่ |

¹ ข้อความ commit `19236fc` ระบุ "BT-03.01.34" แต่เนื้อหาคือ container + backup (= .35) และ `ea711c2` ระบุ ".35-36" (เนื้อหา = .36) — เลขใน commit คลาดหนึ่งข้อ ไม่ได้แก้ history ตามกฎ; ตารางนี้คือการจับคู่ที่ถูกต้อง

## Commits

| Hash | งาน |
|---|---|
| `0e95667` | Server: accounts, licences, activation, signed lease (01–14, 27–28, 30–34) |
| `9fd50c0` | Client SDK (27–32, 49) |
| `46b4219` | Test client + e2e (48) |
| `d4147c9`, `0fefdc5` | Admin dashboard (37–47) |
| `0cf2951` | API contract 0.2.0 + error codes |
| `19236fc` | Docker / compose / backup / CI (35) |
| `ea711c2` | cryptography 50.0.2 + TOTP replay guard (36) |
| (commit นี้) | เอกสาร docs/ ทั้งชุด |

## ถ้าต้องทำงานต่อ (สำหรับ agent / ผู้พัฒนาคนถัดไป)

1. ทำงานใน worktree ของตัวเอง (`git worktree add ../BIOTENSOR-Workspace-bt03 feature/bt-03-license-manager`)
2. `cd 02-LICENSE-MANAGER && uv sync --all-packages` แล้ว `uv run pytest`
3. รอคำตอบ D-02…D-12 แล้วปรับ `policy.py` / catalog และ test ที่เกี่ยวข้อง
4. BT-03.01.50 ทำพร้อม BT-02 "เชื่อม License Manager"
