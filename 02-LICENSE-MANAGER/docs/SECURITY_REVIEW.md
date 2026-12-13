# BT-03 — Security Review

วันที่: 2026-12-13 · ผู้ตรวจ: AI agent (self-review + automated tests) · **ยังไม่ผ่านการ pentest โดยบุคคลภายนอก** — ควรทำก่อน Production

ผลรวม: **ไม่พบ Critical / High ที่ยังไม่แก้** · ช่องโหว่ที่พบระหว่างพัฒนาแก้แล้วทั้งหมดและมี test กันถอยหลัง

## 1. ภัยคุกคามตามคำสั่งงาน

| ภัย | มาตรการ | หลักฐาน (test) |
|---|---|---|
| SQL Injection | SQLAlchemy bound parameters ทั้งหมด, ไม่มี SQL ประกอบจาก string; LIKE escape | `test_sql_injection_in_search_is_inert` |
| Authentication bypass | token เป็น opaque random 256-bit เก็บ SHA-256; ทุก route ป้องกันด้วย dependency | `test_scenario_18_admin_api_requires_staff_session`, `test_access_token_expires` |
| Authorization bypass / Privilege escalation | RBAC 3 role ตรวจฝั่ง server ทุก route; custom entitlement เฉพาะ bt_admin; token ลูกค้าใช้กับ admin ไม่ได้ | `test_role_matrix`, `test_custom_entitlements_need_bt_admin`, `test_customer_token_is_not_an_admin_session`, `test_customer_cannot_log_into_admin_even_with_right_password` |
| Brute force | rate limit ต่อ IP + ต่อบัญชี (ในฐานข้อมูล ทำงานข้าม process), ล็อกบัญชี 15 นาที, Argon2id, เวลาตอบเท่ากันเมื่อไม่มีบัญชี | `test_login_rate_limit`, `test_account_locks_after_repeated_failures`, `test_wrong_password_and_unknown_user_look_the_same` |
| Replay | device request: timestamp ±5 นาที + nonce ใช้ครั้งเดียว + hash ของ body; refresh token หมุนและตรวจใช้ซ้ำ; TOTP ใช้รหัสเดิมซ้ำไม่ได้ | `test_refresh_replay_is_rejected`, `test_refresh_with_stale_timestamp_is_rejected`, `test_refresh_body_swapped_after_signing_is_rejected`, `test_refresh_rotation_and_reuse_detection`, `test_totp_code_cannot_be_replayed` |
| License forgery / tampering | Ed25519 (`cryptography`); SDK ตรวจทุกครั้งที่อ่าน; key ใหม่ต้องมี chain รับรองจาก key ที่ฝัง | `test_scenario_5_*`, `test_scenario_6_lease_signed_by_unknown_key_is_invalid`, `test_rotated_key_is_trusted_through_endorsement` |
| Device limit bypass | seat ผูก device public key; lease ผูกเครื่อง; unique index ในฐานข้อมูล; 1 trial ต่อองค์กร + ต่อเครื่อง | `test_scenario_7_*`, `test_lease_copied_to_another_computer_is_invalid`, `test_trial_not_reusable_on_same_computer_with_new_account` |
| Concurrent activation race | row lock + unique index + Idempotency-Key | `test_scenario_8_concurrent_activations_take_one_seat` (8 threads, PostgreSQL + SQLite) |
| Token leakage | access token อยู่ใน memory ของ SDK เท่านั้น; store ไม่เก็บ token / password; admin cookie HttpOnly + SameSite=Strict + path จำกัด | `test_store_does_not_contain_tokens_or_password` |
| Secret exposure | private key อยู่ใน `/keys` (0600) ไม่อยู่ใน image / git; `.env` git-ignored; settings ซ่อน SMTP password ใน repr | `test_smtp_password_not_in_repr`; ตรวจ git ด้วยมือ: ไม่มี key / password ใน commit |
| IDOR | ทุก query ของลูกค้ากรองด้วย organization ของผู้ login; id ขององค์กรอื่นตอบ 404 (ไม่บอกว่ามีอยู่) | `test_scenario_2_unknown_or_foreign_license_is_not_found` |
| XSS | Dashboard ไม่ใช้ innerHTML / inline script; CSP `default-src 'self'`; `X-Content-Type-Options`, `frame-ancestors 'none'` | `test_dashboard_has_no_inline_script_or_html_injection`, `test_dashboard_served_with_csp`, `test_security_headers` |
| CSRF | cookie SameSite=Strict + header `X-CSRF-Token` (double submit) ทุก method ที่แก้ข้อมูล | `test_state_change_without_csrf_header_is_rejected` |
| CSV injection | ค่าที่ขึ้นต้น `= + - @` ใส่ `'` นำหน้า | `test_csv_formula_injection_is_neutralised` |
| Dependency vulnerabilities | `pip-audit` บน uv.lock: พบ 7 advisory ใน cryptography 46.0.7 → อัปเกรดเป็น 50.0.2 → **0 ที่ทราบ**; Docker build ใช้ `--require-hashes` | ผล pip-audit (2026-12-13) |
| Sensitive data in logs | JSON log redact ฟิลด์ password / token / secret / authorization / cookie; ปิด access log ของ uvicorn | `test_logs_do_not_contain_secrets`, `test_server_logs_contain_no_secrets` (e2e) · container log: 0 ครั้งที่พบรหัสผ่านทดสอบ |
| **Website session (BT-03.01.50)** | cookie `bt_session` HttpOnly + Secure + SameSite=Strict + Path=/api/license ตั้งโดย server (JavaScript ไม่เห็น token); CSRF token = HMAC ของ session token ส่งใน `X-CSRF-Token` ทุก POST/PATCH/DELETE; idle 24 ชม. / สูงสุด 7 วัน; Authorization header มาก่อน cookie; same-origin ไม่เปิด CORS | `test_web_sign_in_sets_httponly_cookie_and_hides_token`, `test_web_session_flow_with_csrf`, `test_stolen_cookie_value_is_useless_after_sign_out`, `test_web_session_idle_and_absolute_expiry`, `test_bearer_header_wins_over_cookie` |
| **SMTP STARTTLS ไม่ตรวจใบรับรอง** (พบ 2026-12-13) | เดิม `starttls()` ไม่ส่ง context = ไม่ตรวจใบรับรอง (MITM อ่านลิงก์ยืนยัน / รีเซ็ตได้) → แก้เป็น `ssl.create_default_context()` | gateway local test: ส่งผ่าน Mailpit ด้วย CA ทดสอบที่เชื่อถือผ่าน `SSL_CERT_FILE` |
| **Fingerprint เปลี่ยนทุกครั้งที่เปิดโปรแกรม** (พบใน CI 2026-12-13) | เครื่องที่อ่าน MAC ไม่ได้ `uuid.getnode()` คืนค่าสุ่มต่อ process → SDK เห็นเป็น "hardware changed" ทุกครั้ง → ใช้ไม่ได้ · แก้: ค่าสุ่ม (multicast bit) = ไม่มี MAC (`""`) | `test_random_mac_fallback_does_not_change_the_fingerprint`; e2e บน Linux `--network none` ก่อนแก้ล้ม หลังแก้ผ่าน |
| Token ใน URL / log | ลิงก์อีเมล `?token=` (ตามคำสั่ง): gateway ปิด access log ของ `/account/` และ `/api/license/`; ลิงก์ต้องเป็น https นอก local/test (config ปฏิเสธ http); ความเสี่ยงที่เหลืออยู่ใน W-2 | `test_links_must_be_https_outside_local`, `failure.sh` "token not in gateway log" |
| Gateway | ตัด prefix, เขียน `X-Forwarded-For` ทับ (ปลอม IP ไม่ได้), body ≤ 64 KB, admin / design-system 404 บนเว็บ, HSTS ชุดเดียวจาก gateway, License Server ล่มตอบ JSON 503 | `smoke.sh`, `failure.sh` (`deployment/gateway-localtest/`) |
| ข้อมูลรั่วผ่าน error | problem+json ไม่มี stack trace; DB ล่ม → 503 | `test_scenario_19_database_down_returns_503_not_500` |
| ค่าตั้งไม่ปลอดภัยใน staging/prod | ระบบไม่ยอมเริ่มถ้าใช้ SQLite, ไม่มี SMTP, cookie ไม่ secure, ปิด rate limit, ไม่มี signing key | `test_unsafe_settings_are_refused` |
| Default admin password | ไม่มี — สร้างผ่าน CLI เท่านั้น พร้อม TOTP บังคับ | `test_admin_login_requires_valid_totp` |
| Audit tampering | audit log append-only (trigger PostgreSQL) | `test_audit_log_is_append_only_on_postgres` + ทดสอบบน container จริง |

## 2. ข้อบกพร่องที่พบและแก้ระหว่างพัฒนา

| # | ระดับ | ปัญหา | แก้ |
|---|---|---|---|
| F-1 | High | `cryptography` 46.0.7 มี advisory 7 รายการ | ใช้ `>=50,<51` (50.0.2) — commit `ea711c2` |
| F-2 | Medium | รหัส TOTP ใช้ซ้ำได้ภายในช่วงเวลาเดียวกัน (ถ้าถูกดักทั้งรหัสผ่านและรหัส) | เก็บ `mfa_last_step` (migration 0002) — `ea711c2` |
| F-3 | Medium | License ถูกเพิกถอน แต่ refresh ตอบ 410 แทน 403 → client แสดงผลผิด | ตรวจ License ก่อน activation |
| F-4 | Low | audit log ไม่มี request_id | ใช้ contextvar |
| F-5 | Low | test log ไม่ได้ตรวจจริง (stderr ไม่ถูกเขียน) | เขียน log ลงไฟล์และตรวจจริง |

## 3. ความเสี่ยงที่ยังเหลือ (ยอมรับได้ในขั้นนี้ แต่ต้องรู้)

| # | ความเสี่ยง | ระดับ | ข้อเสนอ |
|---|---|---|---|
| R-1 | แก้ binary ฝั่ง Client ข้ามการตรวจได้ (ข้อจำกัดของ offline licensing ทุกระบบ) | Medium | Code signing + obfuscation ใน BT-04; ฟีเจอร์ online ตรวจฝั่ง server |
| R-2 | เพิกถอนแล้วเครื่องออฟไลน์ยังใช้ได้จนถึงรอบ refresh / lease หมด (≤ 44 วัน) | Medium (ธุรกิจ) | ลด `OFFLINE_GRACE` ได้ (D-04) |
| R-3 | Private signing key เป็นไฟล์บน volume | Medium | ย้ายไป secret store / HSM ใน BT-10 (O-3) |
| R-4 | Rate limit ไม่ใช่ DDoS protection | Low | ทำที่ gateway / CDN |
| R-5 | ยังไม่มี pentest ภายนอก, ยังไม่ทดสอบ load | – | ทำก่อน Production |
| R-6 | DPAPI ไม่กันเจ้าของบัญชี Windows อ่าน device key ของตัวเอง | Low | ยอมรับ (ตัวตนเครื่องผูกกับ seat อยู่แล้ว) |
| R-7 | `audit_log` ลบได้แล้วเพื่อทำตามระยะเวลาเก็บ 1 ปี | Low | trigger (migration 0004) ยอมให้ลบเฉพาะเมื่อเปิด `bt.audit_retention` และแถวอายุเกิน 365 วันตามนาฬิกาฐานข้อมูล; UPDATE / TRUNCATE ยังถูกปฏิเสธ |
| R-8 | ข้อมูลที่ลบแล้วยังอยู่ใน backup ฐานข้อมูลเก่า | Medium | กำหนดอายุ backup (DECISION_REQUIRED E-4) |
