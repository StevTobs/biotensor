# เวอร์ชันโปรแกรมและ Update Server (BT-06.01.07, BT-06.01.08)

ทั้งสองงานอยู่ใน License Manager (ตาราง `releases`, migration 0009) ไม่มี service ใหม่ ตัวติดตั้งจริงยังเก็บที่
โฟลเดอร์ดาวน์โหลดของ gateway (`BT_LICENSE_DOWNLOAD_FILES_DIR/<product>/<version>/<file_name>`, BT-03.01.51) ตาราง
`releases` เก็บเฉพาะข้อมูลของเวอร์ชันและ SHA-256 เวอร์ชันที่ publish แล้วจะแสดงเมื่อไฟล์อยู่บนเซิร์ฟเวอร์และขนาดตรงกับ
`size` เท่านั้น

## วงจรของเวอร์ชัน (BT-06.01.07)

```text
ร่าง (draft) ──เผยแพร่──▶ เผยแพร่แล้ว (published) ──ถอน──▶ ถอนแล้ว (withdrawn, สิ้นสุด)
```

| ขั้น | ใคร | เงื่อนไข |
|---|---|---|
| ลงทะเบียนร่าง | bt_admin | หลัง pipeline build + code signing + อัปโหลดแล้วเท่านั้น (00-MASTER/architecture/CI_CD.md) · product+version ซ้ำ → 409 |
| แก้ไขร่าง | bt_admin | แก้ได้ทุกช่อง ต้องส่ง `row_version` ล่าสุด (ค่าเก่า → 409) |
| เผยแพร่ | bt_admin | ต้องมีไฟล์อย่างน้อย 1 แพลตฟอร์มพร้อม SHA-256 · กดซ้ำได้ผลเดิม ไม่ audit ซ้ำ |
| แก้หลังเผยแพร่ | bt_admin | เฉพาะ release notes และ `min_supported_version` |
| ถอน | bt_admin | ต้องมีเหตุผล · หายจากหน้าดาวน์โหลดและ manifest ทันที · ลิงก์ดาวน์โหลดใหม่ถูกปฏิเสธ (404 BT-LIC-4404) |

ไม่มีการลบ เพื่อให้ Audit Log แสดงได้เสมอว่าเคยปล่อยเวอร์ชันใดออกไป ทุกขั้นบันทึก `release.*` ใน audit
(release notes บันทึกเพียงว่ามีการแก้ ไม่เก็บข้อความ)

`/v1/releases` (หน้าดาวน์โหลดบนเว็บไซต์) = เวอร์ชันในไฟล์ `releases.v1.json` เดิม + เวอร์ชันที่เผยแพร่ในหน้าเวอร์ชัน
ถ้าเวอร์ชันเดียวกันมีในทั้งสองที่ ใช้ข้อมูลจากหน้าเวอร์ชัน และถ้าถูกถอนหรือยังเป็นร่างในหน้าเวอร์ชัน จะไม่แสดงแม้มีในไฟล์
(ไฟล์เดิมยังใช้ได้ เพื่อไม่ให้ระบบที่ใช้อยู่พัง แนะนำให้ย้ายมาใช้หน้าเวอร์ชันทั้งหมด)
รูปแบบ response ของ `/v1/releases` เหมือนเดิมทุกช่อง และแสดงเฉพาะ channel `stable` · รุ่น `beta` ไม่อยู่ในหน้าดาวน์โหลดสาธารณะ
แต่ผู้ทดสอบที่ได้รับแจ้งผ่าน update manifest (`channel=beta`) ยังขอลิงก์ดาวน์โหลดได้

เวอร์ชันใช้ Semantic Versioning 2.0 (`1.0.0`, `1.1.0-beta.1`) และเรียงตามกฎ SemVer (`1.0.0-beta.2 < 1.0.0-beta.11 < 1.0.0`)

## Update Server (BT-06.01.08)

`GET /v1/updates/{product}?current=1.0.0&channel=stable&platform=windows-x64`

- ไม่ต้องล็อกอิน เพื่อให้เครื่องที่ใช้ License แบบ offline lease ยังรู้ว่ามีเวอร์ชันแก้ไขออกแล้ว
- ส่งเฉพาะข้อมูลใน query ไม่มีข้อมูลเครื่องหรือผู้ใช้ · จำกัด 600 ครั้ง/ชม./IP (ลูกค้าหลายเครื่องอาจอยู่หลัง NAT เดียวกัน)
- เสนอเวอร์ชันที่เผยแพร่แล้ว ใหม่กว่า `current` ใหม่ที่สุด ของ channel นั้น (`beta` เห็น stable ด้วย) ที่มีไฟล์ของแพลตฟอร์มนั้น
- `mandatory: true` เมื่อ `current` ต่ำกว่า `min_supported_version` ของเวอร์ชันล่าสุด
- ตัวติดตั้งยังต้องดาวน์โหลดผ่านบัญชีที่ยืนยันอีเมลแล้ว (`download_page` ชี้ไปหน้าเว็บไซต์)

### การตรวจลายเซ็น (ฝั่ง client ที่ใช้ endpoint นี้)

Schema: [07-SHARED/api-contracts/license-update-manifest.schema.json](../../07-SHARED/api-contracts/license-update-manifest.schema.json)

1. ตรวจว่า `key_id` เป็นกุญแจที่เชื่อถือ (กุญแจชุดเดียวกับ lease จาก `GET /v1/keys` ใช้กฎ pin + endorsement เดิม)
2. ตรวจ Ed25519 ของ `"BT-UPDATE-MANIFEST-V1\n" + canonical_json(manifest ทุกช่องยกเว้น signature)`
   (prefix ทำให้ลายเซ็น manifest ใช้แทนลายเซ็น lease ไม่ได้ และกลับกัน)
3. ปฏิเสธ manifest ที่ `expires_at` ผ่านไปแล้ว (อายุ 24 ชม.) และที่ `product` / `platform` ไม่ตรงกับที่ขอ
4. หลังดาวน์โหลด ตรวจ SHA-256 ของไฟล์ให้ตรงกับ `files[].sha256` และตรวจ code signing ของ Windows ก่อนติดตั้ง

ถ้าเซิร์ฟเวอร์ไม่มีกุญแจที่ใช้งานได้ ตอบ 503 BT-LIC-5510 (client ควรลองใหม่ภายหลัง ไม่ใช่ถือว่าไม่มีอัปเดต)

## เรื่องที่ต้องให้เจ้าของโครงการตัดสินใจ

- **Vision Forge ไม่ได้ใช้ endpoint นี้ตอนนี้:** แอปอัปเดตจาก `forge-update.json` ที่ลงลายเซ็นบน GitHub Releases
  (BT-06.03.10–12, [update-manifest.schema.json](../../07-SHARED/api-contracts/update-manifest.schema.json))
  ส่วนหน้า Releases ในคอนโซลยังใช้ควบคุมหน้าดาวน์โหลดบนเว็บ (`GET /v1/releases`) ต้องตัดสินว่าจะเก็บ `GET /v1/updates`
  ไว้ให้ Runtime / ระบบอื่น หรือเลิกใช้

- ใช้กุญแจชุดเดียวกับ lease (แยกด้วย prefix) หรือแยกกุญแจสำหรับ update โดยเฉพาะ (ต้องแก้ CHECK constraint ของ `signing_keys`)
- client SDK ตรวจ manifest ได้แล้ว (BT-06.02.30): `LicenseClient.check_update()` และ `bt_license_client.updates` ตรวจกุญแจ, ลายเซ็น, product/platform/รุ่นปัจจุบัน, วันหมดอายุ, ไม่ยอม downgrade และ `verify_installer()` ตรวจ SHA-256 ของไฟล์ที่ดาวน์โหลด (`tests/sdk/test_updates.py`)
- Code signing certificate ของตัวติดตั้งยังไม่มี (BT-06.05)

## การทดสอบ

`tests/server/test_releases.py` (วงจรเวอร์ชัน, สิทธิ์, 400/403/404/409/422, ส่งซ้ำ, ถอนแล้วดาวน์โหลดไม่ได้, manifest ลงลายเซ็น
ถูกต้อง / ถูกแก้แล้วไม่ผ่าน / ใช้แทน lease ไม่ได้, mandatory, beta, แพลตฟอร์ม, ไม่มีกุญแจ 503, ตรง schema, migration 0009
upgrade → downgrade → upgrade) และ `tests/e2e/test_dashboard_ui.py::test_release_management_in_browser`
