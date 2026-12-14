# BT-03 — Test Report

รันล่าสุด: 2026-12-13 · Windows 11 · Python 3.12 (uv) · PostgreSQL 16 (Docker) · Microsoft Edge (Playwright) · ข้อมูลทดสอบทั้งหมดเป็นข้อมูลจำลอง (ป้าย "sample")

## 1. สรุป

| ชุด | คำสั่ง | Total | Passed | Failed | Skipped |
|---|---|---|---|---|---|
| ทั้งหมด บน SQLite (unit + API + SDK + e2e + UI) | `uv run pytest` | 116 | **115** | 0 | 1 ¹ |
| Server + SDK บน PostgreSQL | `BT_LICENSE_TEST_BACKEND=postgres BT_LICENSE_TEST_POSTGRES_URL=… uv run pytest -m "not ui and not e2e"` | 112 | **112** | 0 | 0 |
| Lint | `uv run ruff check .` | – | ผ่าน | – | – |
| Contract | `python 07-SHARED/api-contracts/tools/validate_contracts.py` | – | 0 problem | – | – |
| Dependency audit | `pip-audit` บน `uv export` | – | 0 vulnerability | – | – |

¹ `test_audit_log_is_append_only_on_postgres` ต้องใช้ PostgreSQL — ข้ามบน SQLite และ **ผ่าน** ในชุด PostgreSQL

ครอบคลุม: Unit · Integration · API · E2E (uvicorn จริง + CLI จริง) · Database (migration up/down/up + ตรวจ model ตรงกับ migration) · Security · Concurrency (8 threads) · Failure recovery · UI (Edge)

> หมายเหตุความโปร่งใส: รอบแรกของชุด PostgreSQL วันนี้ล้ม 94 รายการเพราะผมตั้งชื่อตัวแปร environment ผิด (`…_PG_URL`) — ไม่ใช่ bug ของระบบ รันซ้ำด้วยชื่อที่ถูกแล้วผ่านทั้งหมด

## 2. Mandatory scenarios (คำสั่งงาน §10)

| # | Scenario | Test |
|---|---|---|
| 1 | License ถูกต้อง | `test_scenario_1_valid_license_gives_signed_lease`, `test_scenario_1_activation_gives_usable_status` |
| 2 | License ไม่ถูกต้อง | `test_scenario_2_unknown_or_foreign_license_is_not_found`, `test_wrong_product_is_refused` |
| 3 | License หมดอายุ | `test_scenario_3_expired_trial_cannot_activate_or_refresh`, `test_scenario_3_trial_end_is_expired_and_read_only` |
| 4 | ถูกเพิกถอน | `test_scenario_4_revoked_license_stops_refresh`, `test_scenario_4_revocation_reaches_client_at_next_refresh` |
| 5 | ถูกแก้ไข | `test_scenario_5_tampered_lease_fails_verification`, `test_scenario_5_tampered_lease_in_store_is_invalid` |
| 6 | Signature ไม่ถูกต้อง | `test_scenario_6_lease_signed_by_unknown_key_is_invalid`, `test_scenario_6_refresh_with_wrong_device_key_is_rejected` |
| 7 | เกินจำนวน Device | `test_scenario_7_second_device_exceeds_seat` |
| 8 | Activate พร้อมกัน | `test_scenario_8_concurrent_activations_take_one_seat` (SQLite + PostgreSQL) |
| 9 | Device Transfer | `test_scenario_9_device_transfer`, `test_scenario_9_transfer_between_computers`, `test_transfer_between_two_simulated_computers` (e2e) |
| 10 | เน็ตหลุด | `test_scenario_10_offline_keeps_working_until_lease_expires` |
| 11 | Server ล่ม | `test_scenario_11_server_unavailable_is_not_a_licence_failure` |
| 12 | Offline lease หมดอายุ | `test_scenario_12_offline_lease_expiry_blocks_features_then_refresh_recovers`, `test_scenario_12_lease_never_outlives_license` |
| 13 | นาฬิกาย้อนหลัง | `test_scenario_13_clock_rollback_detected_offline`, `test_scenario_13_device_clock_behind_is_flagged` |
| 14 | Validation ล้มเหลว | `test_scenario_14_validation_failure_codes_are_exposed` |
| 15 | Entitlement ไม่ถูกต้อง | `test_scenario_15_custom_entitlement_validated`, `test_dependency_violation_rejected` |
| 16 | Lite เกิน 2 AI Nodes | `test_scenario_16_lite_rejects_third_ai_node`, `test_ai_node_counting_excludes_input_and_output` + CLI smoke (`workflow --ai-nodes 3` → exit 2) |
| 17 | Forge หมด แต่ Runtime Free ใช้ได้ | `test_scenario_17_forge_expired_runtime_free_still_works`, `test_scenario_17_runtime_free_needs_no_activation` |
| 18 | Admin ไม่มีสิทธิ์ | `test_scenario_18_admin_api_requires_staff_session`, `test_role_matrix` |
| 19 | DB ล่ม | `test_scenario_19_database_down_returns_503_not_500` |
| 20 | Restart แล้วข้อมูลอยู่ | `test_scenario_20_restart_keeps_licences_and_rate_limits`, `test_full_lifecycle_through_real_processes` (e2e) + Docker restart (§4) |

## 3. UI (Admin Dashboard)

`test_operator_workflow_in_browser` — Edge จริง: login ผิด (แสดง error) → login + TOTP → Overview → Customers → เปิด License → ระงับชั่วคราว (ใส่เหตุผล) → Audit log → Products → Logout · การออก License / Reset เครื่อง / CSV ทดสอบผ่าน API (`test_dashboard_search_stats_audit_and_csv`, `test_role_matrix`) ไม่ได้คลิกผ่าน UI · ภาพหน้าจอเก็บใน `var/ui-shots/` (git-ignored) ตรวจด้วยตาแล้ว layout ถูกต้อง

## 4. Deployment smoke test (Docker, local, port 18080)

| ตรวจ | ผล |
|---|---|
| `docker compose build` | ผ่าน (image 373 MB) |
| `up` → `/readyz` | 200 |
| สมัคร → ยืนยันอีเมล | 202 / 204 |
| Test client `trial` | `active`, `max_ai_nodes = 2` |
| `workflow --ai-nodes 2` / `3` | อนุญาต / ปฏิเสธ (exit 2) |
| `create-staff` + admin login + stats | 200, ตัวเลขถูก |
| `/admin/`, CSS, admin API ไม่มี session | 200 / 200 / 401 |
| Backup (`--with-keys`) → ลบ activation → refresh ล้ม → restore `--yes` → refresh | `active` |
| `restore.sh` ไม่มี `--yes` | ปฏิเสธ (ถูกต้อง) |
| Restart container | License ยังอยู่, refresh `active` |
| `UPDATE audit_log` บน PostgreSQL | ถูกบล็อก "audit_log is append-only" |
| ค้นรหัสผ่านทดสอบใน container log | 0 ครั้ง |

## 5. สิ่งที่ยังไม่ได้ทดสอบ

- CI บน GitHub Actions (job `license-manager`) — ยังไม่เคยรันบน GitHub
- DPAPI test รันบน Windows เท่านั้น (เครื่องนี้ผ่าน) — CI Linux ข้าม
- Load / performance test, pentest ภายนอก
- การเชื่อมกับเว็บไซต์จริง — server + gateway ทดสอบในเครื่องแล้ว (§6) หน้าเว็บรอ BT-02
- Staging จริงหลัง HTTPS / gateway (ยังไม่มี environment)

## 6. BT-03.01.50–51 เชื่อมเว็บไซต์ (2026-12-13)

| ชุด | ผล |
|---|---|
| ทั้งหมดบน SQLite (`-m "not ui"`) | **141 passed**, 2 skipped (seed-demo บน staging ต้องใช้ PostgreSQL), 0 failed |
| Server + SDK บน PostgreSQL 16 | **140 passed**, 0 failed, 0 skipped |
| ใหม่: `tests/server/test_website_integration.py` | 24 (22 บน SQLite + 2 PostgreSQL เท่านั้น) — ลิงก์อีเมล, token หมดอายุ / ใช้แล้ว / ผิด, cookie session + CSRF + idle / absolute expiry, Bearer มาก่อน cookie, ไม่มี release, SMTP ล่ม (register / reset, ไม่มีอะไรถูกบันทึก, retry ได้), ส่งซ้ำ, สิทธิ์หมดอายุ, seed-demo staging / ปฏิเสธบน production |
| `test_config.py` | URL ต้องเป็น https และ cookie path ต้องขึ้นต้นด้วย `/` นอก local/test |
| ruff · validate_contracts | ผ่าน · 0 problem |

**Gateway ในเครื่อง** (`deployment/gateway-localtest/`: compose production จริง + nginx.prod.conf + CA ทดสอบ + Mailpit STARTTLS):

| สคริปต์ | ผล | ครอบคลุม |
|---|---|---|
| `smoke.sh` | **29/29** | http→https, เว็บไม่กระทบ, healthz/readyz, HSTS ชุดเดียว, ไม่มี CORS, admin 404, docs ปิด, body 64 KB → 413, สมัคร → อีเมลจริงผ่าน STARTTLS (ตรวจใบรับรอง) ลิงก์ `/account/verify/?token=` → ยืนยัน → ยืนยันซ้ำ 0403, cookie HttpOnly/Secure/SameSite/Path, ไม่มี CSRF → 403, ดาวน์โหลด → 4404, ออกจากระบบ |
| `failure.sh` | **21/21** | X-Forwarded-For ปลอมไม่ถูกเชื่อ, SMTP ล่ม → 503 5504 + Retry-After + ไม่มีผู้ใช้ค้าง → กลับมาแล้ว retry ได้, ส่งซ้ำไม่ซ้ำ, License Server ล่ม → gateway ตอบ JSON 503 5503 เว็บยังขึ้น และ gateway restart ได้, DB ล่ม → 503 → กลับมา, rate limit ข้ามด้วย XFF ไม่ได้, token / password ไม่อยู่ใน log |
| backup → แก้ข้อมูล → restore | ผ่าน | ข้อมูลกลับเป็นตอนสำรอง, schema 0003, readyz |
| gateway ไม่มีไฟล์ License | `nginx -t` ผ่าน | rollback เป็นเว็บอย่างเดียวได้ |

**รอบที่ล้มระหว่างทำ (ตามจริง):** smoke รอบแรก 000 ทั้งหมด (curl Schannel ตรวจ revocation ของ CA ทดสอบ → เพิ่ม `--ssl-no-revoke`), สคริปต์อ่าน `\r` จาก Python บน Windows, รอบที่รันซ้ำใน DB เดิมโดน rate limit 10/ชม. ของรอบก่อน (ระบบทำงานถูก — รันใหม่บน DB สะอาด) · พบ HSTS ซ้ำสองชุด → แก้ใน nginx · ไม่มีรอบไหนล้มเพราะโค้ด server
**Flaky ที่มีอยู่เดิม:** `test_licensing.py:42` เทียบเวลาเป็นวินาที ล้ม 1 ครั้งตอนข้ามวินาที (ไม่เกี่ยวกับงานนี้)

**ยังไม่ได้ทดสอบ:** deploy บน server จริง / HTTPS จริง / SMTP ของผู้ให้บริการจริง · หน้าเว็บจริงของ BT-02 (ยังไม่มี) · CI บน GitHub (ดูผลใน PR) · Playwright UI (ไม่ได้ติดตั้งในเครื่องนี้)

## 7. ข้อความ Legal: ปิดบัญชี ระยะเวลาเก็บ ส่งออก PDPA (2026-12-13)

`tests/server/test_privacy.py` 18 test (SQLite 17 PASSED + 1 SKIPPED ที่เป็น PostgreSQL-only; PostgreSQL 18/18 PASSED)

| กรณี | ผล |
|---|---|
| ปิดบัญชี: เพิกถอน session, สิ้นสุด trial + activation, เข้าสู่ระบบไม่ได้, audit | PASSED |
| ปิดบัญชี `--dry-run` ไม่เปลี่ยนอะไร / รันซ้ำ (idempotent) | PASSED |
| ปิดบัญชีที่มี License ชำระเงิน / เจ้าขององค์กรที่มีสมาชิกอื่น → ปฏิเสธ ไม่เปลี่ยนอะไร | PASSED |
| ปิดบัญชีเจ้าหน้าที่ / อีเมลที่ไม่มี → ปฏิเสธ | PASSED |
| ฐานข้อมูลล่มกลางทาง (ปิดบัญชี และ retention) → rollback ทั้งหมด แล้วรันใหม่ได้ | PASSED |
| retention: ยังไม่ครบ 90 วันไม่ลบ, dry-run นับตรงกับลบจริง, ข้อมูลระบุตัวตนหาย, รันซ้ำ, สมัครอีเมลเดิมได้ | PASSED |
| retention: License ชำระเงิน + order_reference + องค์กรถูกเก็บ, อุปกรณ์ถูกล้างข้อมูล | PASSED |
| retention: audit อายุเกิน 1 ปีลบ ที่ใหม่กว่าไม่ลบ | PASSED |
| PostgreSQL trigger: ลบแถวใหม่ไม่ได้แม้เปิดสวิตช์, ลบโดยไม่เปิดสวิตช์ไม่ได้, UPDATE ไม่ได้ | PASSED (PostgreSQL) |
| export: มีข้อมูลครบ ไม่มี password_hash / token / MFA secret (ตรวจทั้งชื่อ field และค่า) | PASSED |
| CLI close-account / retention / export-user, exit code 2 เมื่อปฏิเสธ, ไม่เขียนทับไฟล์ | PASSED |

ทั้งชุด: SQLite 222 PASSED / 5 SKIPPED (ต้องใช้ PostgreSQL) · PostgreSQL 227 PASSED · ruff ผ่าน · validate_contracts ผ่าน

NOT RUN: รันบน production (ห้ามจนกว่าเจ้าของอนุมัติ), cron จริง, log rotation (ยังเป็นข้อเสนอ), smoke.sh ผ่าน gateway (แก้แค่ grep)

## 8. Lite trial 7 วัน + bt_admin ตั้งระยะ (2026-12-14)

`tests/server/test_trial_length.py` 22 test PASSED: trial ใหม่หมด 7 วันหลัง Activate · ตั้ง 30 / 45 / 365 วันได้ · ขยายหลังหมดอายุแล้วกลับเป็น active · ตั้ง expires_at ได้ · ก่อน starts_at / เท่ากัน / เกิน 365 วัน → 400 · trial_days 0 / -1 / 366 → 400 · ขยายก่อนเริ่มนับแล้ว Activate ได้ 30 วัน · trial ยังไม่เริ่มส่ง expires_at → 409 · ส่งสองช่องพร้อมกัน → 400 · bt_sales / bt_support → 403 · ลูกค้าขยายเองไม่ได้ · License ชำระเงินใช้ trial_days ไม่ได้ (422) · audit before/after · SDK รับการขยายหลังหมดอายุ (เช็กวันละครั้ง) · migration 0006 คง 90 วันให้ trial ที่ยังไม่เริ่ม

test เดิมที่ผูกกับ 90 วัน: test_licensing (เปลี่ยนเป็น 7 วัน) และ test_client ของ SDK (ทดสอบ offline / grace ที่ต้องยาวกว่ารอบ lease 30+14 วัน → ใช้ trial 90 วันที่ตั้งโดยเจ้าหน้าที่ผ่าน `api.set_trial_days`)
