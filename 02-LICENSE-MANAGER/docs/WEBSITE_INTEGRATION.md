# BT-03.01.50–51 — คู่มือเชื่อมเว็บไซต์ (สำหรับทีม BT-02)

**สถานะฝั่ง server:** พร้อมให้เชื่อม · ทดสอบผ่าน gateway ในเครื่องแล้ว · **ยังไม่ deploy production** (รอ HTTPS และ SMTP)
**สัญญา API:** `07-SHARED/api-contracts/license-api.openapi.yaml` (0.3.0) · รหัส error ทั้งหมด: `07-SHARED/api-contracts/error-codes.json`
**BT-03 ไม่แก้ `01-WEBSITE`** — เอกสารนี้คือสิ่งที่หน้าเว็บต้องทำ

## 1. ที่อยู่ API

```
https://www.biotensor.tech/api/license/v1/...
```

- โดเมนเดียวกับเว็บ (same-origin) — **ไม่มี CORS** ให้เรียกด้วย path สัมพัทธ์ เช่น `fetch("/api/license/v1/me")`
- gateway ตัด `/api/license` ออกก่อนส่งให้ server (ใน OpenAPI จึงเขียนเป็น `/v1/...`)
- body ทุก request ≤ 64 KB, `Content-Type: application/json`
- ทุก response ของ `/v1/` มี `Cache-Control: no-store`
- error เป็น `application/problem+json` เสมอ: `{"type", "title", "status", "code", "detail"?, "request_id"}` — ให้ตัดสินจาก **`code`** ไม่ใช่ข้อความ `title`
- `/api/license/admin` และ `/api/license/v1/admin` ไม่เปิดบนเว็บ (404)

## 2. การเก็บ token ในเบราว์เซอร์ — ใช้ HttpOnly cookie ที่ server ตั้งเอง (ทำได้แล้ว)

| ขั้นตอน | Request | ผล |
|---|---|---|
| เข้าสู่ระบบ | `POST /api/license/v1/auth/session` `{email, password}` | server ตั้ง cookie `bt_session` (HttpOnly, Secure, SameSite=Strict, Path=/api/license, 7 วัน, หมดถ้าไม่ใช้ 24 ชม.) และตอบ `{csrf_token, user_id, email, name, email_verified, phone, line_id}` (phone / line_id เป็น null ได้สำหรับบัญชีเก่า) |
| ใช้งาน | `GET` ใด ๆ — เบราว์เซอร์แนบ cookie เอง | ไม่ต้องทำอะไรเพิ่ม |
| เปลี่ยนข้อมูล | `POST` / `PATCH` / `DELETE` | ต้องส่ง header `X-CSRF-Token: <csrf_token>` ไม่ส่ง → 403 `BT-LIC-1405` |
| โหลดหน้าใหม่ | `GET /api/license/v1/auth/session` | ได้ข้อมูลผู้ใช้ + `csrf_token` เดิม · 401 = ยังไม่ได้เข้าสู่ระบบ |
| ออกจากระบบ | `DELETE /api/license/v1/auth/session` + `X-CSRF-Token` | 204 ลบ cookie |

- **สคริปต์ในหน้าไม่เห็น session token** — XSS ขโมย token ไปใช้ที่อื่นไม่ได้
- `csrf_token` เก็บใน memory หรือ `sessionStorage` ได้ (ไม่มีประโยชน์ถ้าไม่มี cookie) **ห้ามเก็บอะไรใน `localStorage`**
- `fetch` ต้องใช้ `credentials: "same-origin"` (ค่าเริ่มต้นของ fetch อยู่แล้ว)
- ห้ามเรียก `/v1/auth/token` จากเบราว์เซอร์ — endpoint นั้นสำหรับโปรแกรม Desktop (ได้ Bearer token กลับมาใน JSON)

**ทางเลือกถ้าใช้ cookie ไม่ได้ และความเสี่ยง**

| ทางเลือก | ความเสี่ยง |
|---|---|
| Bearer token (`/v1/auth/token`) เก็บใน memory ของหน้า | รีเฟรชหน้าแล้วหลุด; XSS อ่าน token ได้ขณะหน้าเปิด; refresh token 30 วันต้องเก็บที่ไหนสักแห่ง |
| Bearer token ใน `localStorage` / `sessionStorage` | XSS ขโมย token ไปใช้ได้ถึง 30 วัน — **ไม่แนะนำ** |
| BFF (backend ของเว็บถือ token แทน) | เว็บเป็น static site ไม่มี backend ต้องเพิ่ม service — ไม่จำเป็นเพราะ server ตั้ง cookie ได้เอง |

```js
// ตัวอย่าง (ข้อมูลตัวอย่าง) — เรียก API ที่เปลี่ยนข้อมูลด้วย cookie session
async function api(path, { method = "GET", body } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (method !== "GET") headers["X-CSRF-Token"] = sessionStorage.getItem("bt_csrf") ?? "";
  let res;
  try {
    res = await fetch(`/api/license/v1${path}`, { method, headers, body: body && JSON.stringify(body) });
  } catch {
    return { ok: false, code: "NETWORK" };              // เน็ตหลุด: fetch throw ก่อนได้ response
  }
  if (res.status === 204 || res.status === 202) return { ok: true };
  const data = await res.json().catch(() => ({}));
  return res.ok ? { ok: true, data } : { ok: false, code: data.code, retryAfter: res.headers.get("Retry-After") };
}
```

## 3. หน้าเว็บที่ต้องมี และ flow

| หน้า | Flow |
|---|---|
| สมัคร | `POST /v1/accounts` `{email, password, name, organization, accept_terms_version, phone, line_id?, marketing_opt_in?}` (กติกา phone / LINE ID ดู §เบอร์โทรและ LINE ID) → **202 เสมอ** แม้อีเมลซ้ำ → แสดง "ถ้าใช้อีเมลนี้ได้ เราส่งลิงก์ยืนยันไปแล้ว" (ห้ามบอกว่าอีเมลมีแล้วหรือไม่) |
| `/account/verify/?token=…` | อ่าน `token` จาก URL → `POST /v1/accounts/verify-email {token}` → 204 = สำเร็จ |
| ลืมรหัสผ่าน | `POST /v1/accounts/password-reset {email}` → 202 เสมอ |
| `/account/reset/?token=…` | ฟอร์มรหัสใหม่ → `POST /v1/accounts/password-reset/confirm {token, new_password}` → 204 (session เดิมทุกที่หลุด ให้เข้าสู่ระบบใหม่) |
| แก้ข้อมูลติดต่อ | `PATCH /v1/me` `{name?, phone?, line_id?, marketing_opt_in?}` + `X-CSRF-Token` → 200 ข้อมูลใหม่ + `changed` · `line_id: null` = ลบ · ลบ phone ไม่ได้ |
| เข้าสู่ระบบ / Portal | §2 → `GET /v1/me`, `GET /v1/me/licenses`, `GET /v1/me/activations`, `DELETE /v1/activations/{id}` (ปลดเครื่อง) |
| ทดลองใช้ Lite | `POST /v1/trials` (+CSRF) → 201 · ใช้แล้ว → 409 `BT-LIC-4403` |
| Download Center | `GET /v1/releases` → ถ้า `releases` ว่าง แสดง "ยังไม่เปิดให้ดาวน์โหลด" · มีแล้ว → `POST /v1/downloads {product, version}` (+CSRF) → เปิด `url` ที่ได้ด้วยการนำทางปกติ (ใช้ครั้งเดียว 10 นาที) — gateway ส่งไฟล์มาเป็น attachment ไม่มี URL ไฟล์สาธารณะ แสดงขนาดและ SHA-256 จาก `files` ได้ · ดาวน์โหลดสะดุดต้องขอลิงก์ใหม่ |

**หน้า `/account/verify/` และ `/account/reset/` ต้อง:**
- ตั้ง `<meta name="referrer" content="no-referrer">` (กัน token ไปกับ Referer ของลิงก์/รูปภายนอก) และไม่โหลด script ภายนอก
- เรียก `history.replaceState(null, "", location.pathname)` ทันทีหลังอ่าน token (เอา token ออกจากแถบที่อยู่และ history)
- gateway ปิด access log ของ `/account/` แล้ว แต่ container `website` (nginx ของ BT-02) ยัง log query string — **ให้ปิด access log ของ `/account/` ใน nginx ของ website ด้วย**

## 4. Error ที่หน้าเว็บต้องรับมือ

| สถานการณ์ | HTTP | `code` | ข้อความที่แนะนำ |
|---|---|---|---|
| ข้อมูลไม่ครบ / รูปแบบผิด / รหัสผ่านสั้นกว่า 10 หรือยาวกว่า 256 ตัวอักษร | 400 | BT-LIC-0400 | แสดงตาม field (`detail` บอกชื่อ field) |
| อีเมลซ้ำตอนสมัคร | 202 | – | เหมือนสมัครสำเร็จ (ตั้งใจ ไม่เปิดเผยบัญชี) |
| ลิงก์ยืนยัน/รีเซ็ต **หมดอายุ** (ยืนยัน 24 ชม., รีเซ็ต 30 นาที) | 400 | BT-LIC-0402 | "ลิงก์หมดอายุ" + ปุ่มขอลิงก์ใหม่ (ยืนยัน: สมัครด้วยอีเมลเดิมอีกครั้ง · รีเซ็ต: ขอรีเซ็ตใหม่) |
| ลิงก์ **ถูกใช้แล้ว** (กดซ้ำ) | 400 | BT-LIC-0403 | ยืนยัน: "ยืนยันอีเมลแล้ว เข้าสู่ระบบได้เลย" · รีเซ็ต: "ใช้ลิงก์นี้แล้ว" |
| ลิงก์ผิด / ไม่ครบ | 400 | BT-LIC-0401 | "ลิงก์ไม่ถูกต้อง" |
| อีเมลหรือรหัสผ่านผิด | 401 | BT-LIC-1402 | "อีเมลหรือรหัสผ่านไม่ถูกต้อง" (ไม่บอกว่าผิดอะไร) |
| ยังไม่ยืนยันอีเมล | 403 | BT-LIC-1403 | "กรุณายืนยันอีเมลก่อน" |
| บัญชีถูกล็อกชั่วคราว (ผิด 10 ครั้ง) | 403 | BT-LIC-1408 | "ลองใหม่ใน 15 นาที" |
| ยังไม่ได้เข้าสู่ระบบ / session หมด | 401 | BT-LIC-1401 | พาไปหน้าเข้าสู่ระบบ |
| ลืมส่ง X-CSRF-Token | 403 | BT-LIC-1405 | เรียก `GET /v1/auth/session` เอา token ใหม่ แล้วลองอีกครั้ง |
| **สิทธิ์หมดอายุ** | 200 | – | `GET /v1/me/licenses` → `status: "expired"` แสดง "หมดอายุ" + Contact Sales (ไม่แสดงราคา) · บัญชียังใช้ได้ตามปกติ |
| สิทธิ์ถูกระงับ / เพิกถอน | 200 | – | `status: "suspended"` / `"revoked"` → ติดต่อ Support |
| ทดลองใช้แต่ยังไม่เปิดโปรแกรม / รอดำเนินการ | 200 | – | `status: "not_started"` (7 วันเริ่มนับเมื่อ Activate ครั้งแรก — เจ้าหน้าที่ขยายได้ หน้าเว็บอ่าน `expires_at` เสมอ ห้ามคำนวณเอง) / `"pending"` |
| **ยังไม่มีสิทธิ์ดาวน์โหลด** | 401 / 403 | BT-LIC-1401 / 1403 | ให้เข้าสู่ระบบ / ยืนยันอีเมล (ดาวน์โหลดได้ทุกบัญชีที่ยืนยันอีเมลแล้ว) |
| ยังไม่มีตัวติดตั้งรุ่นนั้น | 404 | BT-LIC-4404 | "ยังไม่เปิดให้ดาวน์โหลด" — **ห้ามสร้างลิงก์หรือไฟล์ปลอม** |
| ลิงก์ดาวน์โหลดใช้แล้ว / เกิน 10 นาที | 400 | BT-LIC-0401 | "ลิงก์หมดอายุ กดดาวน์โหลดใหม่" |
| ทดลองใช้ไปแล้ว | 409 | BT-LIC-4403 | "องค์กรนี้ใช้สิทธิ์ทดลองแล้ว" |
| ส่งถี่เกิน | 429 | BT-LIC-0429 | "ลองใหม่ใน N วินาที" จาก `Retry-After` |
| **ส่งอีเมลไม่ได้** (SMTP ล่ม) | 503 | BT-LIC-5504 | "ระบบส่งอีเมลขัดข้อง ลองใหม่ภายหลัง" — ไม่มีอะไรถูกบันทึก กดซ้ำได้ |
| ระบบไม่พร้อม (ฐานข้อมูล / License Server ล่ม) | 503 | BT-LIC-5503 | "ระบบไม่พร้อมใช้งานชั่วคราว" + ปุ่มลองใหม่ (`Retry-After`) |
| **เน็ตหลุด** | – | (fetch throw) | "เชื่อมต่อไม่ได้ ตรวจสอบอินเทอร์เน็ต" + ปุ่มลองใหม่ — ทุก endpoint ด้านบนส่งซ้ำได้ปลอดภัย (สมัครซ้ำไม่สร้างบัญชีซ้ำ, ยืนยันซ้ำได้ 0403) |

**Rate limit** (เกินได้ 429 + `Retry-After`)

| Endpoint | จำกัด |
|---|---|
| สมัคร | 10 ครั้ง/ชม./IP |
| ยืนยันอีเมล, ขอรีเซ็ต, ยืนยันรีเซ็ต | 30 ครั้ง/ชม./IP |
| เข้าสู่ระบบ (`/auth/session`) | 20 ครั้ง/นาที/IP และ 5 ครั้ง/15 นาที/บัญชี · ผิด 10 ครั้งล็อก 15 นาที |
| ขอลิงก์ดาวน์โหลด | 20 ครั้ง/ชม./บัญชี |

## 5. บัญชีและสิทธิ์ทดสอบสำหรับ staging (ข้อมูลจำลอง ติดป้าย Sample)

ใช้ได้เมื่อ `BT_LICENSE_ENV=staging` หรือ `local` เท่านั้น (production ปฏิเสธ)

```bash
# บน staging server — รหัสผ่านตั้งเองตอนรัน ไม่เก็บใน Git
docker compose ... exec -e BT_LICENSE_NEW_STAFF_PASSWORD='<ตั้งรหัส ≥10 ตัว>' license-server bt-license-admin seed-demo
```

| อีเมล | องค์กร | สิทธิ์ | ใช้ทดสอบ |
|---|---|---|---|
| `sample1@example.com` | ตัวอย่าง บริษัท เอ (Sample) | Professional รายปี, 2 seat | Portal ปกติ |
| `sample2@example.com` | ตัวอย่าง โรงงาน บี (Sample) | Enterprise Lifetime | ไม่มีวันหมดอายุ |
| `sample3@example.com` | Sample Runtime Customer | Runtime Pro รายปี | Runtime |
| `sample4@example.com` | Sample Expired Customer | Professional หมดอายุแล้ว | **สิทธิ์หมดอายุ** |

ทุกบัญชียืนยันอีเมลแล้ว รหัสผ่านเดียวกับที่ตั้งตอนรัน · บัญชีใหม่ (สมัครเอง) = ยังไม่มีสิทธิ์จนกด "ทดลองใช้"
staging ต้องมี SMTP จริงหรือ SMTP ทดสอบ (เช่น Mailpit) เพราะ server ไม่ยอมเริ่มถ้าไม่ตั้ง SMTP

## 6. สิ่งที่ยังไม่มี

- ตัวติดตั้ง — release แสดงใน `GET /v1/releases` เมื่อไฟล์อยู่บน server แล้วและขนาดตรงกับ `catalog/releases.v1.json` เท่านั้น ก่อนนั้น `POST /v1/downloads` ตอบ 404 `BT-LIC-4404`
- ผู้ให้บริการ SMTP (D-SMTP ใน `DECISION_REQUIRED.md`)
- HTTPS บน server (BT-02.01.23) — **API จะไม่ deploy ก่อน HTTPS**


## เบอร์โทรและ LINE ID (API 0.4.0)

ให้เว็บตรวจรูปแบบเดียวกับ server (server ตรวจซ้ำเสมอ):

| ช่อง | กติกา | server เก็บเป็น |
|---|---|---|
| `phone` | อักขระ `0-9 + - ช่องว่าง` ยาว 9–20 (regex `^[0-9+\-\s]{9,20}$`) แล้วตัดช่องว่าง / `-` ออก: เบอร์ไทยขึ้นต้น `0` ตามด้วย 8–9 หลัก หรือเบอร์ต่างประเทศขึ้นต้น `+` ตามด้วย 8–15 หลัก (หลักแรกไม่ใช่ 0) `+` อยู่ได้เฉพาะตัวแรก | E.164 เช่น `081-234-5678` → `+66812345678`, `02 123 4567` → `+6621234567` |
| `line_id` | ไม่บังคับ 1–50 ตัว `^@?[A-Za-z0-9._-]{1,50}$` (นำหน้าด้วย `@` ได้ สำหรับบัญชีทางการ) | ตัวพิมพ์เล็ก |
| `organization` | **บังคับ** 1–200 ตัว ต้องมีอักขระที่ไม่ใช่ช่องว่าง | ตามที่กรอก (`GET /v1/me` คืนใน `organization`) |

- error: 400 `BT-LIC-0400` และ `detail` ขึ้นต้นด้วยชื่อช่อง (`phone: …`, `line_id: …`) เหมือนช่องอื่น
- **ลำดับ deploy:** server 0.4.0 รับ phone แบบ**ไม่บังคับ**ก่อน (เว็บเดิมที่ยังไม่ส่ง phone สมัครได้ต่อ) → เว็บเพิ่มช่องและบังคับกรอก → เจ้าของตั้ง `BT_LICENSE_REGISTER_REQUIRE_PHONE=true` ใน license.env แล้ว restart license-server จากนั้น server จึงปฏิเสธการสมัครที่ไม่มี phone
- บัญชีเก่าไม่มีเบอร์ (`phone: null`) ยังเข้าสู่ระบบและเปิดหน้าบัญชีได้ หน้าบัญชีควรชวนให้เพิ่มเบอร์ผ่าน `PATCH /v1/me`
- สมัครด้วยอีเมลซ้ำยังได้ 202 และ**ไม่**แก้เบอร์ / LINE ID ของบัญชีเดิม
- `organization` server บังคับตั้งแต่ 0.4.0 (เว็บบังคับอยู่แล้ว จึง deploy ได้ทันที)
- เจ้าหน้าที่ค้นลูกค้าด้วยเบอร์ได้ใน Admin Dashboard · server ไม่บันทึกเบอร์ / LINE ID ลง log (audit เก็บแค่ชื่อช่องที่แก้)
