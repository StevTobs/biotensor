# การลงลายเซ็นแพ็กเกจโมเดล (.btpkg) — Design

**วันที่:** 2026-12-26 · **สถานะ:** DESIGN ONLY — ยังไม่ Implement การบังคับ ไม่ได้สร้างกุญแจใด ๆ · **ต้องให้เจ้าของอนุมัติ:** นโยบาย Migration (§8) ก่อนบังคับใช้จริง
**อ้างอิง:** B03 plan §10.4 · `07-SHARED/api-contracts/model-package.schema.json` (`signature`) · `07-SHARED/shared-sdk/btpkg/src/biotensor_package/signing.py`, `archive.py` · `04-VISION-RUNTIME/runtime/src/biotensor_runtime/licensing.py` (`packages.trusted_keys`, `packages.require_trusted`)
**Security Gate:** BLOCKED (เอกสารนี้ไม่เปลี่ยนสถานะ)

## 1. สิ่งที่มีอยู่แล้ว (ตรวจจากโค้ด)

| ส่วน | สถานะ |
|---|---|
| รูปแบบ | ช่อง `signature` (optional) ใน manifest ตั้งแต่ format 1.1: Ed25519 เหนือ canonical manifest (ไม่รวม `signature`, key เรียง, `,` `:`, UTF-8) พร้อม `key_id` และ `public_key` |
| ครอบคลุมอะไร | manifest เก็บ SHA-256 + ขนาดของทุกไฟล์ (`models[]`, `files[]`, `extras[]`) และ SDK ตรวจทุกไฟล์ก่อนโหลด ลายเซ็นบน manifest จึงครอบคลุมเนื้อหาทั้งแพ็กเกจ |
| SDK | `sign()`, `verify()` → `trusted` / `untrusted` / `unsigned` · `open_package(trusted_keys=…, require_trusted_signature=…)` → BT-RUN-0206 เมื่อไม่ผ่าน |
| ความเชื่อถือ | เชื่อถือเฉพาะ `key_id` ที่อยู่ในรายการของ Runtime เอง · `public_key` ในแพ็กเกจใช้ตรวจตัวเองเท่านั้น ไม่ทำให้แพ็กเกจถูกเชื่อถือ |
| Runtime | config `packages.trusted_keys {key_id: public_key}` และ `packages.require_trusted` (ค่าเริ่มต้น `false`) |
| Forge (B-03) | Host ส่ง `signing_key: null` เสมอ แพ็กเกจที่ Forge ทำวันนี้เป็น `unsigned` ทั้งหมด |

**ช่องว่าง:** ยังไม่มีที่เก็บกุญแจใน Forge, UI ลงลายเซ็น, การหมุนกุญแจ, รายการเพิกถอน และนโยบายแพ็กเกจที่ไม่มีลายเซ็น

## 2. เป้าหมายและสิ่งที่ไม่ใช่เป้าหมาย

- **ป้องกัน:** โมเดลถูกแก้หรือสลับบนเครื่องหน้างาน · แพ็กเกจปลอมที่อ้างว่ามาจากองค์กรลูกค้า · การใช้แพ็กเกจจากกุญแจที่ถูกเพิกถอนแล้ว
- **ไม่ใช่:** การป้องกันการคัดลอกโมเดล (เป็นเรื่อง License ของ Runtime) · DRM / การเข้ารหัสโมเดล · การพิสูจน์ว่าโมเดลแม่นยำ
- **ข้อห้ามที่ใช้ทุกระดับ:** ไม่ฝัง Private Key ใน Forge, Runtime, installer, แพ็กเกจ, Project หรือ git · ไม่สร้าง Production Key ในงานพัฒนา · ไม่ส่งโมเดล ภาพ หรือ Dataset ขึ้น Cloud เพื่อลงลายเซ็น

## 3. สถาปัตยกรรม: 2 ระดับ

### ระดับ A — กุญแจขององค์กรลูกค้า (แนะนำให้ทำก่อน, ไม่ต้องใช้บริการภายนอก)

ลูกค้าเป็นเจ้าของกุญแจเอง ใช้กลไก `trusted_keys` ที่มีอยู่แล้ว ตอบโจทย์ "เครื่องหน้างานรับเฉพาะโมเดลจากทีมของเรา"

1. ผู้ดูแลสร้างกุญแจใน Forge (ตั้งค่า → ลายเซ็นแพ็กเกจ) — Ed25519 สร้างในเครื่อง
2. Forge แสดง `key_id` และ Public Key ให้คัดลอก / ส่งออกเป็นไฟล์ `.pub.json`
3. ผู้ดูแลเพิ่ม Public Key ลงใน config ของ Runtime ทุกเครื่อง (`packages.trusted_keys`)
4. ตอนทำแพ็กเกจ Forge ลงลายเซ็นในเครื่อง (Host ส่ง `signing_key` เป็น path ที่ถอดรหัสชั่วคราวในหน่วยความจำ / ไฟล์ชั่วคราวที่ลบทันที — ดู §4)
5. Runtime ตรวจ → `trusted` เมื่อ `key_id` อยู่ในรายการ

**สิทธิ์:** ผูกกับ Edition ผ่าน feature key ใหม่ (เช่น `forge.export.signing`) — ต้องให้เจ้าของกำหนดใน catalog ก่อน ห้ามให้สิทธิ์เองในโค้ด

### ระดับ B — การรับรองจาก BIOTENSOR (Attestation) — ทำทีหลัง, ต้องอนุมัติแยก

ใช้เมื่อต้องพิสูจน์ว่าแพ็กเกจทำจาก Forge ที่มี License ถูกต้อง (เช่น Runtime ของ Partner)

- Forge ส่งเฉพาะ `{manifest_sha256, package_id, license_id, edition, created_at}` ไป License Server — **ไม่ส่งโมเดล ภาพ ชื่อ class หรือคำอธิบาย**
- Server ลงลายเซ็น attestation ด้วยกุญแจของ BIOTENSOR ที่เก็บใน HSM / KMS ฝั่ง Server เท่านั้น
- ต้องเพิ่มช่อง `attestation` ใน schema (minor ใหม่) และ Runtime ตรวจด้วย Public Key ที่ pin ไว้ (แบบเดียวกับ lease)
- ต้องออนไลน์ตอนทำแพ็กเกจ · เป็นการติดต่อบริการภายนอก จึงต้องอนุมัติจากเจ้าของก่อนเริ่มออกแบบละเอียด

## 4. การเก็บกุญแจ

| ที่ | วิธี |
|---|---|
| Forge (ระดับ A) | Private Key (PKCS#8) เข้ารหัสด้วย Windows DPAPI (CurrentUser) เก็บใน `%APPDATA%\BIOTENSOR Vision Forge\signing\<key_id>.key` · ไม่อยู่ใน Project, แพ็กเกจ หรือ backup ของ Project |
| สำรองกุญแจ | ส่งออกได้เฉพาะเป็น PKCS#8 เข้ารหัสด้วย passphrase ที่ผู้ใช้ตั้ง (ขั้นต่ำ 12 ตัวอักษร) · คำเตือนว่าหายแล้วกู้ไม่ได้ |
| การใช้งาน | Host โหลดกุญแจเฉพาะระหว่างงาน package · ไฟล์ชั่วคราวที่ส่งให้ engine (ถ้าจำเป็น) สร้างด้วยสิทธิ์เฉพาะผู้ใช้และลบใน `finally` · ไม่เขียนกุญแจลง log / job history / request file |
| Runtime | มีเฉพาะ Public Key ใน config · ไฟล์ config ควรแก้ได้เฉพาะ Administrator เพราะการเพิ่มกุญแจ = การให้ความเชื่อถือ |
| BIOTENSOR (ระดับ B) | HSM / KMS ฝั่ง Server เท่านั้น · ไม่อยู่ในเครื่องนักพัฒนา หรือ repo |

## 5. การตรวจสอบ (Runtime)

ลำดับใน `open_package` (คงของเดิม เพิ่มข้อ 3):

1. ตรวจ manifest (schema, format major) และ SHA-256 ของทุกไฟล์
2. `verify()` → `trusted` / `untrusted` / `unsigned` (ลายเซ็นที่ผิด = BT-RUN-0206 เสมอ ไม่ว่าจะตั้ง require หรือไม่)
3. **ใหม่:** `key_id` อยู่ใน `packages.revoked_keys` → ปฏิเสธ BT-RUN-0206 แม้จะอยู่ใน `trusted_keys`
4. `require_trusted = true` และผลไม่ใช่ `trusted` → ปฏิเสธ
5. แสดงสถานะลายเซ็นใน Runtime Player / API เสมอ (มีช่อง `signature` ใน loader แล้ว) พร้อม `key_id`

## 6. การหมุนกุญแจ (Rotation)

- Runtime รับหลายกุญแจพร้อมกันอยู่แล้ว (`trusted_keys` เป็น dict)
- ขั้นตอน: สร้างกุญแจใหม่ → เพิ่ม Public Key ใหม่ในทุก Runtime → Forge เปลี่ยนไปลงด้วยกุญแจใหม่ → ทำแพ็กเกจที่ใช้งานอยู่ใหม่ → เอากุญแจเก่าออกจาก `trusted_keys` (ไม่ต้องเพิกถอนถ้ากุญแจไม่รั่ว)
- Forge แสดงวันที่สร้างกุญแจ และเตือนเมื่ออายุเกินรอบที่องค์กรกำหนด (ค่าแนะนำ 12 เดือน)

## 7. การเพิกถอน (Revocation)

- **ระดับ A:** เพิ่ม `packages.revoked_keys: [key_id]` ใน config ของ Runtime (field ใหม่, เปลี่ยน schema config) — ลูกค้ากระจายผ่านระบบจัดการเครื่องของตนเอง · รายการ `packages.revoked_packages: [package_id]` สำหรับถอนแพ็กเกจเดียว
- **ระดับ B:** รายการเพิกถอนที่ BIOTENSOR ลงลายเซ็น ส่งมากับการต่ออายุ lease ของ Runtime (ใช้ช่องทางที่มีอยู่ ไม่เปิดช่องทางใหม่)
- กุญแจรั่ว: เพิกถอนทันที → สร้างกุญแจใหม่ → ทำแพ็กเกจใหม่ทั้งหมด · Runtime ที่ตั้ง `require_trusted` จะหยุดรับแพ็กเกจเก่าทันที (ต้องสื่อสารกับลูกค้าก่อน)

## 8. ความเข้ากันได้ย้อนหลังและแพ็กเกจที่ไม่มีลายเซ็น (Migration — รอเจ้าของอนุมัติ)

| ระยะ | Forge | Runtime | การเปลี่ยนสำหรับลูกค้าเดิม |
|---|---|---|---|
| 0 (ปัจจุบัน) | ทำแพ็กเกจ `unsigned` | รับทุกแพ็กเกจที่ไฟล์ถูกต้อง · `require_trusted = false` | ไม่มี |
| 1 | ลงลายเซ็นได้ (ระดับ A) แบบเลือกเอง | แสดงสถานะ trusted / untrusted / unsigned ชัดเจน | ไม่มี |
| 2 | ค่าเริ่มต้น = ลงลายเซ็นถ้ามีกุญแจ | ลูกค้าเปิด `require_trusted` เองต่อไซต์ · Player เตือนเมื่อเปิดแพ็กเกจ unsigned | ลูกค้าตัดสินใจเอง |
| 3 | — | ค่าเริ่มต้น `require_trusted = true` **เฉพาะการติดตั้งใหม่** | การติดตั้งเดิมคงค่าเดิม ไม่เปลี่ยนเงียบ ๆ |

- format ไม่ต้องเปลี่ยน (ช่อง `signature` มีตั้งแต่ 1.1) · Runtime รุ่นเก่าที่ไม่ตรวจลายเซ็นยังเปิดแพ็กเกจที่ลงลายเซ็นได้ (schema ของ Runtime 1.1 รู้จักช่อง `signature` อยู่แล้ว)
- แพ็กเกจ unsigned จะไม่ถูกปฏิเสธโดยอัตโนมัติจนกว่าเจ้าของอนุมัติระยะ 3

## 9. เทสต์ที่ต้องมีเมื่อ Implement

- ลงลายเซ็นแล้ว Runtime ที่มี Public Key → `trusted` · ไม่มี → `untrusted` · ไม่ลง → `unsigned`
- แก้ byte ใดในโมเดล / manifest หลังลงลายเซ็น → ปฏิเสธ (มีใน SDK แล้ว: `test_signature_trusted_untrusted_and_tampered`)
- `public_key` ในแพ็กเกจถูกเปลี่ยนเป็นของผู้โจมตี → ยัง `untrusted`
- `key_id` ที่ถูกเพิกถอน → ปฏิเสธแม้อยู่ใน trusted
- `require_trusted` + unsigned / untrusted → ปฏิเสธ BT-RUN-0206 พร้อมข้อความที่ผู้ใช้เข้าใจ
- กุญแจไม่อยู่ใน log, job history, request file, Project, backup, แพ็กเกจ (สแกนไฟล์หลังทำแพ็กเกจ)
- DPAPI: กุญแจที่คัดลอกไปเครื่อง / ผู้ใช้อื่นเปิดไม่ได้
- License ไม่มี feature การลงลายเซ็น → Host ปฏิเสธ (ไม่ใช่แค่ซ่อนปุ่ม)
- Education: แพ็กเกจลงลายเซ็นได้ตามสิทธิ์ใน catalog และยังเป็น `edition = "education"`, `commercial_use: false`

## 10. เรื่องที่เจ้าของต้องตัดสิน

1. อนุมัติระดับ A เป็นงานถัดไปหรือไม่ และ Edition ใดได้ feature การลงลายเซ็น (ต้องเพิ่มใน catalog)
2. ต้องการระดับ B (BIOTENSOR attestation) หรือไม่ — เกี่ยวกับบริการ Cloud และ HSM
3. นโยบาย Migration §8 โดยเฉพาะระยะ 3 (ค่าเริ่มต้นของการติดตั้งใหม่)
4. รอบอายุกุญแจที่แนะนำให้ลูกค้า
