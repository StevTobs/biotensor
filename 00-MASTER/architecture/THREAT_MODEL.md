# Security Threat Model

**รหัสงาน:** BT-01.03.20 · **ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** ร่าง รออนุมัติ · วิธี: STRIDE ต่อ trust boundary

## 1. สิ่งที่ต้องปกป้อง

| ทรัพย์สิน | ผลกระทบถ้ารั่ว / เสีย |
|---|---|
| Dataset, ภาพ และ Customer Model ของลูกค้า | ร้ายแรงที่สุด: ความลับทางธุรกิจของลูกค้าและความเชื่อมั่นต่อแบรนด์ |
| Private key ที่ลงลายเซ็น Lease / Model Package / Update | ปลอม License หรืออัปเดตที่มีมัลแวร์ได้ |
| ฐานข้อมูล License (บัญชี, Email) | ข้อมูลส่วนบุคคล (PDPA), ปลอมสิทธิ์ |
| ช่องทางอัปเดตและตัวติดตั้ง | supply-chain attack ต่อลูกค้าทุกราย |
| รายได้จาก License | การใช้งานเกินสิทธิ์ |

## 2. Trust boundaries

```text
[อินเทอร์เน็ต] ──B1── [Website / License API / Update Server] ──B2── [PostgreSQL, Secret store]
                         ▲ B3 (HTTPS)
[เครื่องลูกค้า: Forge UI ──B4 (stdio)── Engine ──B5── Plugin / ไฟล์ .btpkg / Dataset ที่นำเข้า]
[เครือข่ายลูกค้า] ──B6── Runtime Pro API
```

## 3. ภัยและมาตรการ (STRIDE)

| # | ภัย | Boundary | มาตรการ | สถานะ |
|---|---|---|---|---|
| T1 | **S** ปลอมตัวเป็นผู้ใช้ (credential stuffing) | B1 | Argon2id, rate limit, MFA สำหรับ staff, ไม่บอกว่ามีบัญชี | ออกแบบแล้ว ([AUTH](AUTH_ARCHITECTURE.md)) |
| T2 | **T** แก้ Lease / ย้อนนาฬิกาเพื่อยืดสิทธิ์ | B3 | Ed25519, fingerprint, ตรวจนาฬิกา ([LICENSE](LICENSE_ARCHITECTURE.md) §5) | ออกแบบแล้ว · ยอมรับว่ากันการแครกได้ไม่ 100% |
| T3 | **T** Model Package ถูกแก้ / ไฟล์อันตราย (zip-slip, pickle) | B5 | sha256 + ลายเซ็น, ตรวจ path, **ใช้เฉพาะ ONNX / engine formats ไม่โหลด pickle จากภายนอก** (`torch.load(weights_only=True)` สำหรับไฟล์ภายใน) | ออกแบบแล้ว |
| T4 | **T** ไฟล์ภาพ / annotation ที่สร้างมาโจมตี parser | B5 | จำกัดขนาด / ความละเอียดภาพ, ใช้ library ที่อัปเดต, fuzz ตัวอ่าน annotation | ต้องทำใน BT-04 |
| T5 | **R** ปฏิเสธการกระทำของ staff | B2 | `audit_log` append-only | ออกแบบแล้ว |
| T6 | **I** Dataset รั่วขึ้น Cloud | B3 | ไม่มี API รับภาพ, Telemetry Opt-in ไม่มีชื่อไฟล์ / class, log redaction, ตรวจโค้ดส่งออกเน็ตใน CI | มี test แล้ว (BT-06.01.15): [NO_CLOUD_UPLOAD.md](NO_CLOUD_UPLOAD.md) |
| T7 | **I** ฐานข้อมูล License รั่ว | B2 | เข้ารหัส at rest, เครือข่ายภายใน, สิทธิ์ DB ขั้นต่ำ, backup เข้ารหัส | BT-10 |
| T8 | **I** Private key รั่ว | B2 | secret store, ไม่อยู่ใน Git / DB, key rotation, แยกกุญแจตาม purpose | ออกแบบแล้ว |
| T9 | **D** spam Activate / สมัคร | B1 | rate limit ต่อ IP / บัญชี / License, CAPTCHA ถ้าจำเป็น | ออกแบบแล้ว |
| T10 | **E** Plugin อันตราย | B5 | ลายเซ็น, ประกาศ permission · **ยังไม่มี sandbox** | ความเสี่ยงคงเหลือ |
| T11 | **E** โปรแกรมอื่นในเครื่องเรียก Engine | B4 | stdio ไม่มี port | ออกแบบแล้ว |
| T12 | **S/E** เรียก Runtime Pro API โดยไม่ได้รับอนุญาต | B6 | bind 127.0.0.1 เป็นค่าเริ่มต้น, API key, HTTPS เมื่อเปิดสู่เครือข่าย | ออกแบบแล้ว |
| T13 | **T** Supply chain (dependency / อัปเดต) | ทั้งหมด | lockfile + hash, dependency audit, SBOM, code signing, update ลงลายเซ็น | BT-06.02 / 06.03 |
| T14 | **I** ข้อมูลลับหลุดเข้า Git | Repo | `.gitignore`, secret scan ใน CI (gitleaks) | CI ใน BT-01.03.21 |

## 4. ความเสี่ยงคงเหลือที่ยอมรับ (ต้องให้เจ้าของโครงการรับทราบ)

1. **แครก License ฝั่ง client ได้** ถ้าผู้โจมตีแก้ไบนารีโดยตรง มาตรการลดผลกระทบคือ Audit, อัปเดตบ่อย และไม่ทำให้ผู้ใช้สุจริตลำบาก
2. **การเพิกถอนมีผลช้า** สูงสุดเท่าอายุ Lease (30 วัน + Grace)
3. **Plugin ไม่มี sandbox** ในรุ่นแรก จำกัดให้ติดตั้งเฉพาะ Plugin ที่ลงลายเซ็น

## 5. ทบทวน

ทบทวนเอกสารนี้เมื่อเพิ่ม boundary ใหม่ (เช่น Cloud training, Telemetry) และก่อนทุก Production Release (BT-06.02 Security Review)
