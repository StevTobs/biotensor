# Development Standard

**รหัสงาน:** BT-01.03.14 Error Handling, BT-01.03.15 Logging, BT-01.03.16 Configuration Management, BT-01.03.17 Versioning, BT-01.03.18 Coding Standard
**ฉบับ:** 0.2 (2026-12-13) · **สถานะ:** ร่าง รออนุมัติ · Testing ดู [architecture/TESTING_STRATEGY.md](architecture/TESTING_STRATEGY.md) · CI/CD ดู [architecture/CI_CD.md](architecture/CI_CD.md)

## 0. ที่ใช้อยู่แล้ว

- **Git:** branch หลัก `main` · ทำงานบน branch `bt-<step>-<หัวข้อ>` · commit แบบ Conventional Commits พร้อมรหัสงาน เช่น `feat(BT-03.01.05): add activation endpoint`
- **ข้อมูลลับ:** อยู่นอก Git เสมอ (`.env` ที่ไม่ commit หรือ secret store) ดู `.gitignore`
- **โครงโฟลเดอร์:** หนึ่งระบบหนึ่งโฟลเดอร์ตาม Roadmap ไฟล์ที่ใช้ร่วมอยู่ใน `07-SHARED/` ([ARCHITECTURE.md](ARCHITECTURE.md) §4)
- **เอกสารต่อระบบ:** `README.md` = วิธีเริ่มและรัน, `docs/*_BLUEPRINT.md` = ขอบเขต พฤติกรรม เกณฑ์ตรวจรับ

## 1. Coding Standard (BT-01.03.18)

| ภาษา | Formatter / Linter | กติกา |
|---|---|---|
| TypeScript | Prettier + ESLint (`typescript-eslint` strict) | `strict: true`, ไม่ใช้ `any` โดยไม่มีเหตุผลกำกับ, ESM |
| Python 3.11 | Ruff (format + lint) + mypy (`--strict` สำหรับโค้ดใหม่) | type hints ทุกฟังก์ชัน public, ไม่ใช้ `print` ในโค้ด production |
| SQL | ชื่อ snake_case, migration ย้อนกลับได้เมื่อทำได้ | ห้ามต่อ string เป็น SQL ใช้ parameter เสมอ |
| CSS | ใช้ token `--bt-*` จาก Design System | ห้ามใส่ค่าสีตรงใน component |

- ชื่อในโค้ดเป็นภาษาอังกฤษ · ข้อความที่ผู้ใช้เห็นอยู่ในไฟล์แปลภาษา (ไทย / English) ไม่ฝังในโค้ด
- ฟังก์ชันสั้นทำงานเดียว · คอมเมนต์อธิบาย "ทำไม" ไม่ใช่ "ทำอะไร"
- Dependency ใหม่ต้องระบุเหตุผลใน PR และผ่านการตรวจใบอนุญาต ([AI_LICENSE_REVIEW.md](AI_LICENSE_REVIEW.md)) · ล็อกเวอร์ชันด้วย lockfile ห้ามใช้ `latest`
- ทุก PR ผ่าน CI และ review อย่างน้อย 1 คน (คนหรือ AI reviewer + เจ้าของอนุมัติ)

## 2. Error Handling (BT-01.03.14)

**รหัสข้อผิดพลาด:** `BT-<ระบบ>-<เลข 4 หลัก>` ใช้ร่วมกันทุกระบบ ลงทะเบียนในไฟล์ `07-SHARED/api-contracts/error-codes.json` (สร้างเมื่อเริ่ม BT-03)

| ระบบ | Prefix | ช่วงเลข |
|---|---|---|
| License Server / Client | `LIC` | 0xxx input, 1xxx auth, 4xxx สิทธิ์ / Seat, 5xxx ภายใน |
| AI Engine | `ENG` | 1xxx project, 2xxx dataset, 3xxx training / hardware, 4xxx export |
| Runtime | `RUN` | 1xxx source, 2xxx model package, 3xxx inference |
| Website / Console | `WEB` / `CON` | |

กติกา:

1. **แยกข้อผิดพลาดที่คาดได้ กับ bug:** ที่คาดได้ (เน็ตหลุด, ไฟล์เสีย, สิทธิ์หมด) ส่งเป็นผลลัพธ์ที่มีรหัส · bug ปล่อยให้ขึ้นไปถึง handler บนสุด ซึ่งบันทึก log พร้อม stack trace และแสดงข้อความทั่วไปพร้อม `request_id`
2. **ข้อความถึงผู้ใช้** = สาเหตุ + สิ่งที่ทำได้ต่อ เป็นภาษาของผู้ใช้ ไม่แสดง stack trace หรือ SQL
3. **REST API** ตอบแบบ RFC 9457 (`application/problem+json`) มี `code` และ `request_id`
4. **ห้ามกลืนข้อผิดพลาด** (`except: pass`) · ถ้าจำเป็นต้องข้าม ให้ log ระดับ warning พร้อมเหตุผล
5. **Retry** เฉพาะงานที่ idempotent ด้วย exponential backoff + jitter และมีจำนวนครั้งสูงสุด
6. งานที่เขียนไฟล์ใช้ temp + atomic rename · งานฐานข้อมูลใช้ transaction เพื่อไม่ให้ข้อมูลเสียครึ่งทาง

## 3. Logging (BT-01.03.15)

- รูปแบบ **JSON lines** หนึ่งเหตุการณ์ต่อบรรทัด ฟิลด์บังคับ: `ts` (UTC ISO 8601), `level`, `service`, `version`, `event`, `msg` · ฟิลด์เสริม: `request_id`, `job_id`, `code`, `duration_ms`
- ระดับ: `debug` (ปิดใน production), `info` (เหตุการณ์ทางธุรกิจ), `warning` (ผิดปกติแต่ทำงานต่อ), `error` (งานล้มเหลว), `critical` (ระบบใช้งานไม่ได้)
- **ห้าม log:** รหัสผ่าน, token, license key เต็ม, private key, เนื้อหาภาพ, ข้อมูลส่วนบุคคลเกินจำเป็น (Email ให้ mask เป็น `o***@example.com`) · ใช้ redaction filter กลางที่ทดสอบได้
- Desktop: log อยู่ใน `%LOCALAPPDATA%\BIOTENSOR\<app>\logs\` หมุนไฟล์ 10 MB × 5 · ปุ่ม "ส่ง log ให้ Support" ให้ผู้ใช้ดูไฟล์ก่อนส่ง
- Server: ส่ง stdout ให้ระบบรวม log ของ Infrastructure (BT-10) เก็บไม่เกิน 1 ปี (journald บน production, Privacy ข้อ 6) · `audit_log` แยกในฐานข้อมูล เก็บ 1 ปี (02-LICENSE-MANAGER/docs/DECISION_REQUIRED.md E-2)

## 4. Configuration Management (BT-01.03.16)

| ประเภท | ที่เก็บ | ตัวอย่าง |
|---|---|---|
| ค่าเริ่มต้น | ในโค้ด (typed config class) | timeout, ขนาด batch เริ่มต้น |
| ค่าตาม environment | ตัวแปรแวดล้อม `BT_<SERVICE>_<KEY>` (12-factor) | `BT_LICENSE_DATABASE_URL` |
| ความลับ | Secret store / Docker secrets / `.env` ที่ไม่ commit | signing private key, รหัสฐานข้อมูล, SMTP |
| ค่าของผู้ใช้ (Desktop) | `%APPDATA%\BIOTENSOR\<app>\settings.json` มี `schema_version` | ภาษา, ธีม, GPU ที่เลือก |
| ค่าของ Project | ใน `project.db` | class, การแบ่งชุด |

- ตรวจ config ตอนเริ่มระบบ ถ้าขาดหรือผิดรูปแบบให้หยุดพร้อมข้อความชัดเจน (fail fast) ไม่ใช้ค่าเดาเงียบๆ
- มี `.env.example` ที่ไม่มีค่าจริงในทุก service
- Environment: `local`, `staging`, `production` · ใช้ build เดียวกัน ต่างกันที่ config เท่านั้น

## 5. Versioning (BT-01.03.17)

| สิ่งที่มีเวอร์ชัน | รูปแบบ | กติกา |
|---|---|---|
| แอป (Forge, Runtime, Server, Website) | SemVer `MAJOR.MINOR.PATCH` | git tag `<app>/v1.2.3` เช่น `forge/v0.1.0` · pre-release `-alpha.N` / `-beta.N` |
| REST API | `/v1` ใน path | breaking change → `/v2` (ดู API_INVENTORY) |
| Model Package | `format_version` `MAJOR.MINOR` | Runtime ปฏิเสธ major ที่ไม่รู้จัก รับ minor ใหม่กว่า |
| License Lease | `schema_version` (จำนวนเต็ม) | |
| Project database | `meta.schema_version` | migration ไปข้างหน้าอัตโนมัติ + backup ก่อน migrate |
| โมเดลของลูกค้า | `version` ใน manifest (SemVer) | ผู้ใช้กำหนด |
| Design tokens | `$meta.version` ใน tokens.json | |
| เอกสาร Blueprint / Standard | ฉบับ `0.x` ที่หัวเอกสาร | |

- Release notes ทุกเวอร์ชัน (BT-06.04) · Changelog ระบุรหัส BT ของงาน
- ห้าม release จาก branch อื่นนอกจาก `main` ที่ผ่าน CI
