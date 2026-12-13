# Test Report — BT-03.01.01 User Registration

**วันที่:** 2026-12-13 · **Branch:** `bt-03.01.01-user-registration` (แตกจาก `feature/bt-03-license-manager` @ `19236fc`)
**สภาพแวดล้อม:** Windows 11, Python 3.12 (uv), SQLite (ไฟล์ชั่วคราว) และ PostgreSQL 16 ใน Docker สำหรับทดสอบเท่านั้น — ไม่ได้แตะฐานข้อมูล Production หรือ Staging
**ข้อมูลทดสอบ:** สังเคราะห์ทั้งหมด (`@example.com`)

## คำสั่งที่รัน

```bash
cd 02-LICENSE-MANAGER
uv run pytest -q                                          # SQLite
BT_LICENSE_TEST_BACKEND=postgres \
BT_LICENSE_TEST_POSTGRES_URL=postgresql+psycopg://<test-user>:<test-pass>@127.0.0.1:55433/bt_license_test \
  uv run pytest -q                                        # PostgreSQL
# ทดสอบ concurrency ซ้ำ 10 รอบบน PostgreSQL
BT_LICENSE_TEST_BACKEND=postgres uv run pytest -q tests/server/test_registration.py -k test_21
uv run ruff check .
python ../07-SHARED/api-contracts/tools/validate_contracts.py
```

## สรุปผล

| ชุด | ก่อนแก้ (baseline) | หลังแก้ |
|---|---|---|
| ทั้ง suite — SQLite | 112 passed, 2 skipped | **178 passed, 1 skipped, 0 failed** |
| ทั้ง suite — PostgreSQL | ไม่ได้รัน | **178 passed, 1 skipped, 0 failed** |
| `test_registration.py` (ใหม่ 65 กรณี) — PostgreSQL | 63 passed, **2 failed** (test 20b, 21) | 65 passed |
| Concurrency (test 21) ซ้ำ 10 รอบ — PostgreSQL | — | 10/10 passed |
| ruff | — | ผ่าน |
| validate_contracts | — | OK 0 problem |

**Skipped (1):** `tests/e2e/test_dashboard_ui.py` — ไม่ได้ติดตั้ง Playwright (Admin Dashboard UI ไม่อยู่ในขอบเขตงานนี้)
**Warning (1):** `StarletteDeprecationWarning` จาก library httpx/starlette — ไม่เกี่ยวกับโค้ดของเรา

### ข้อบกพร่องที่พบและแก้

| # | ข้อบกพร่อง | หลักฐานก่อนแก้ | การแก้ |
|---|---|---|---|
| F-1 | สมัคร Email เดียวกันพร้อมกัน 8 request → **7 ได้ 503 "Database unavailable"** (ไม่เกิดบัญชีซ้ำ แต่ตอบผิดและต่างจากกรณี Email ซ้ำปกติ) | test 21 บน PostgreSQL: `[503, 503, 503, 503, 503, 202, …]` | `services/accounts.py` จับ `IntegrityError` แล้ว rollback และตอบเหมือน Email ซ้ำ |
| F-2 | ยิงอีเมลยืนยันใส่ Email เดียวจากหลาย IP ได้ไม่จำกัด (limit มีแค่ต่อ IP) | test 20b | เพิ่ม `register_email` 5 ครั้ง/ชม. นับก่อนค้นบัญชี (ไม่เปิดเผยว่ามีบัญชี) |

## ผลรายกรณี (Mandatory Test Scenarios)

PASSED = ผ่านทั้ง SQLite และ PostgreSQL เว้นแต่ระบุ

| # | กรณี | Test | ผล |
|---|---|---|---|
| 1 | ข้อมูลถูกต้อง | `test_01_valid_registration_creates_one_account`, `test_accounts::test_register_verify_login` | PASSED |
| 2 | ไม่กรอก Required field (4 field) | `test_02_missing_required_field` | PASSED |
| 3 | Email ไม่ถูกต้อง (7 แบบ) | `test_03_invalid_email` | PASSED |
| 4 | Password ไม่ผ่าน policy (สั้น, 257 ตัว, ไม่ใช่ string) + passphrase 256 ตัวไม่ถูกตัดทอน | `test_04_password_policy`, `test_04b_long_passphrase_is_kept_whole` | PASSED |
| 5 | Email ซ้ำ | `test_05_duplicate_email_creates_no_second_account` | PASSED |
| 6 | ตัวพิมพ์ใหญ่/เล็ก | `test_06_email_case_is_normalised` | PASSED |
| 7 | มี Optional fields | `test_07_optional_fields_are_stored` | PASSED |
| 8 | ไม่มี Optional fields | `test_08_without_optional_fields` | PASSED |
| 9 | สถานะหลังสมัคร = PENDING_VERIFICATION, sign-in ไม่ได้, ไม่มี License | `test_09_new_account_is_pending_verification` | PASSED |
| 10 | ข้อมูลอยู่หลัง restart service (สร้าง engine + app ใหม่ แล้วยืนยัน + sign-in ได้) | `test_10_account_persists_after_restart` | PASSED |
| 11 | SQL Injection (3 field) | `test_11_sql_injection_is_stored_as_text` | PASSED |
| 12–15 | Mass assignment / Admin role / Activation / License entitlement (22 field) | `test_12_to_15_server_controlled_fields_are_rejected`, `test_15b_registration_never_creates_a_licence` | PASSED |
| 16 | Oversized request (> 64 KiB + field เกินความยาว) | `test_16_oversized_request` | PASSED |
| 17 | Malformed JSON (6 แบบ) | `test_17_malformed_json` | PASSED |
| 18 | Password รั่วใน response | `test_18_response_contains_no_sensitive_data` | PASSED |
| 19 | Password รั่วใน log / audit / outbox / DB | `test_19_password_not_in_logs_or_tables` | PASSED |
| 20 | Account enumeration (response + header เหมือนกัน, limit เท่ากัน) | `test_20_new_and_existing_email_look_the_same`, `test_20b_per_email_limit_does_not_reveal_accounts` | PASSED (หลังแก้ F-2) |
| 21 | สมัครพร้อมกัน 8 request Email เดียว | `test_21_to_23_concurrent_same_email` | PASSED (หลังแก้ F-1) |
| 22 | มีบัญชีเดียวใน DB | (test เดียวกัน) | PASSED |
| 23 | ไม่มี partial transaction / organisation กำพร้า | (test เดียวกัน) + `test_21b_concurrent_different_emails` | PASSED |
| 24 | Database ล่ม → 503 ไม่มีรายละเอียดภายใน | `test_24_database_down_returns_503` | PASSED |
| 25 | Transaction ล้มกลางทาง → rollback ทั้ง User/Org/Membership | `test_25_to_27_failure_mid_transaction_rolls_back_and_retry_works` | PASSED |
| 26 | Unexpected server error → 500 ทั่วไป ไม่มี stack trace | (test เดียวกัน) | PASSED |
| 27 | Retry หลังล้ม และ retry หลังสำเร็จ | (test เดียวกัน) | PASSED |
| 28 | Migration ล้มกลางทาง ไม่เหลือ schema ครึ่งเดียว และกู้คืนได้ | `test_28_failed_migration_leaves_no_partial_schema` | PASSED (PostgreSQL เท่านั้น — SQLite ไม่มี transactional DDL ครบ ไม่ใช่ backend production) |
| 29 | Existing API endpoints | ทั้ง suite เดิม 113 tests (server, sdk, e2e) | PASSED |
| 30 | Existing database operations | ทั้ง suite บน SQLite + PostgreSQL | PASSED |
| 31 | Existing application startup | e2e `test_lifecycle_e2e` เปิด server process จริง | PASSED — ไม่ได้ทดสอบ Docker image |
| 32 | Existing automated tests | ทั้ง suite | PASSED (UI test SKIPPED: ไม่มี Playwright) |

## สิ่งที่ยังไม่ได้ทดสอบ

- Docker image / compose ของ License Server หลังแก้ (NOT RUN)
- Request แบบ chunked ที่ไม่มี Content-Length เกิน 64 KiB (NOT RUN — ต้องกันที่ reverse proxy, ดู SPEC §7)
- ส่งอีเมลผ่าน SMTP จริง (อยู่ใน BT-03.01.02)
- Load test / timing analysis เชิงสถิติของ enumeration (ตรวจเชิงโค้ดเท่านั้น: hash password ทุกเส้นทาง)
