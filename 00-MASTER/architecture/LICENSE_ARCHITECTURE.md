# License Architecture

**รหัสงาน:** BT-01.03.10 · **ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** ร่าง รออนุมัติ
**อ้างอิง:** [FEATURE_MATRIX.md](../FEATURE_MATRIX.md), [COMMERCIAL_LICENSE_AGREEMENT.md](../COMMERCIAL_LICENSE_AGREEMENT.md), contract [`license-lease.schema.json`](../../07-SHARED/api-contracts/license-lease.schema.json), [`license-api.openapi.yaml`](../../07-SHARED/api-contracts/license-api.openapi.yaml)

## 1. แนวคิด: Signed Offline Lease

```text
Forge ──(1) Activate: license + device fingerprint + device public key──▶ License Server
      ◀─(2) Lease (JSON) ลงลายเซ็น Ed25519 ด้วย server key ─────────────
Forge ──(3) ตรวจลายเซ็นในเครื่องด้วย public key ที่ฝังในแอป → เปิดฟีเจอร์ตาม entitlements (ไม่ต้องใช้เน็ต)
Forge ──(4) ทุก 30 วัน: Refresh (ลงชื่อด้วย device private key) ──▶ Server ออก Lease ใหม่ / แจ้งระงับ
```

- **License** = สิทธิ์ทางธุรกิจ (Edition, จำนวน Seat, วันเริ่ม / หมดอายุ) อยู่บน Server
- **Activation** = การผูก 1 Seat กับ 1 เครื่อง (1 Active Device ต่อ Seat)
- **Lease** = เอกสารลงลายเซ็นที่เครื่องถือไว้ ใช้ตัดสินสิทธิ์แบบ Offline มีอายุจำกัด

## 2. โครงสร้าง Lease

| ฟิลด์ | ความหมาย |
|---|---|
| `lease_id`, `license_id`, `activation_id` | อ้างอิงย้อนกลับไป Server |
| `edition` | `lite` / `professional` / `enterprise` / `education` / `runtime-pro` (Education: FEATURE_MATRIX §1.1) |
| `entitlements` | map ของ feature key → ค่า (ข้อ 4) |
| `device.fingerprint` | SHA-256 ของข้อมูลเครื่อง + salt ของผลิตภัณฑ์ (ไม่ส่งค่าดิบ) |
| `device.public_key` | Ed25519 public key ของเครื่อง |
| `issued_at`, `server_time` | เวลาจาก Server (ใช้ตรวจนาฬิกาเครื่อง) |
| `refresh_after` | `issued_at` + 30 วัน (ตรวจรายเดือน) |
| `expires_at` | `refresh_after` + Offline Grace Period (`[❓ D-04]`, ค่าเริ่มที่เสนอ 14 วัน) และไม่เกินวันหมดอายุ License |
| `license_expires_at` | วันหมดอายุของสิทธิ์ (Lite = Activate ครั้งแรก + 7 วัน หรือ `trial_days` ที่ bt_admin ตั้ง, Enterprise = `null`) |
| `key_id`, `signature` | ระบุกุญแจที่ใช้ลงชื่อ (รองรับ Key Rotation) และลายเซ็น Ed25519 บน JSON แบบ canonical (RFC 8785) |

## 3. สถานะของแอปตาม Lease

| เงื่อนไข | สถานะ | พฤติกรรม |
|---|---|---|
| ลายเซ็นถูก, fingerprint ตรง, ตอนนี้ < `refresh_after` | **Active** | ใช้งานเต็มตาม entitlements |
| `refresh_after` ≤ ตอนนี้ < `expires_at` | **Grace** | ใช้งานได้ แจ้งเตือนให้เชื่อมต่อ ลองต่ออายุอัตโนมัติเมื่อมีเน็ต |
| ตอนนี้ ≥ `expires_at` หรือ ≥ `license_expires_at` | **Expired** | โหมดตาม `[❓ D-03]` (เสนอ: อ่านอย่างเดียว เปิด Project / Export เดิมได้ Train / Export ใหม่ไม่ได้) |
| ลายเซ็นผิด, fingerprint ไม่ตรง, ไฟล์เสีย | **Invalid** | ขอ Activate ใหม่ ไม่ลบ Project |
| ตรวจพบนาฬิกาถอยหลัง (ข้อ 5) | **Clock suspect** | ถือเป็น Grace และบังคับเชื่อมต่อเพื่อยืนยันเวลา |
| Server ตอบว่า revoked / suspended | **Revoked** | เหมือน Expired |

ไม่มีสถานะใดลบหรือล็อก Project และไฟล์ที่ Export ไว้แล้วของลูกค้า

## 4. Entitlements

Key ตั้งชื่อเป็น `<product>.<area>.<feature>` ค่าเป็น `true/false` หรือตัวเลข ตารางเต็มสร้างจาก Feature Matrix ที่อนุมัติแล้ว ตัวอย่าง:

| Key | Lite | Professional | Enterprise |
|---|---|---|---|
| `forge.task.classification` / `.detection` | true | true | true |
| `forge.task.segmentation` | `[❓ D-09]` | true | true |
| `forge.workflow.max_ai_nodes` | 2 | -1 (ไม่จำกัด) | -1 |
| `forge.annotation.ai_assist` | false | true | true |
| `forge.export.onnx` | true | true | true |
| `forge.export.tensorrt` / `.openvino` / `.tflite` / `.int8` | false | true | true |
| `forge.export.hailo` | false | false | true |
| `forge.eval.pdf_report`, `forge.dataset.versioning` | false | true | true |
| `runtime.inference.multi_model`, `runtime.api.enabled`, `runtime.automation.enabled` | — | (Runtime Pro) | (Runtime Pro) |

หมายเหตุ BT-03: ชื่อ key ของ Runtime เปลี่ยนเป็น 3 ส่วนให้ตรงกับ pattern ใน `license-lease.schema.json` รายการ key ทั้งหมดที่ใช้งานจริงอยู่ใน `02-LICENSE-MANAGER/server/src/bt_license_server/catalog/entitlements.v1.json`

กติกา: โค้ดตรวจ entitlement ผ่านฟังก์ชันเดียว (`entitlements.allows(key)`) ห้ามเช็กชื่อ Edition ตรงๆ เพื่อให้ปรับ Feature Matrix ได้โดยไม่แก้โค้ด

## 5. การป้องกัน (BT-03 License Security)

| ภัย | มาตรการ |
|---|---|
| ปลอม / แก้ Lease | ลายเซ็น Ed25519 · public key ฝังในแอป (หลายดอกตาม `key_id`) · private key อยู่ใน secret store ของ Server เท่านั้น |
| คัดลอก Lease ไปเครื่องอื่น | fingerprint ใน Lease ต้องตรงกับเครื่อง และ Refresh ต้องลงชื่อด้วย device private key ที่เก็บด้วย Windows DPAPI |
| ใช้เกิน Seat | Server ใช้ constraint ในฐานข้อมูล: Activation ที่ active ต่อ Seat ≤ 1 (ทำใน transaction) |
| ย้อนนาฬิกา | เก็บ `last_seen_time` แบบเข้ารหัส ถ้าเวลาเครื่อง < `last_seen_time` − 24 ชม. หรือ < `issued_at` − 24 ชม. → Clock suspect |
| Brute force / spam | Rate limit ต่อ IP และต่อบัญชี (ดู [AUTH_ARCHITECTURE.md](AUTH_ARCHITECTURE.md)) |
| Server ถูกเจาะ | Key rotation: ออกกุญแจใหม่ `key_id` ใหม่ ฝัง public key ใหม่ในอัปเดตถัดไป และเพิกถอนกุญแจเก่าใน Lease รอบถัดไป |

การป้องกันฝั่ง client ไม่มีทางกันการแครกได้ 100% เป้าหมายคือทำให้การละเมิดต้องตั้งใจและตรวจย้อนได้ โดยไม่ลงโทษผู้ใช้ที่สุจริต เช่น ผู้ใช้ที่เน็ตหลุด

## 6. การย้ายเครื่อง การเพิกถอน และ Air-gapped

- **ย้ายเครื่อง:** ผู้ใช้กด Deactivate ในแอป (ลงชื่อด้วย device key) → Seat ว่าง → Activate เครื่องใหม่ · ถ้าเครื่องเดิมเสีย Admin กด Reset Device ใน Business Console · จำกัดจำนวนครั้งตาม `[❓ D-05]`
- **เพิกถอน:** มีผลเมื่อเครื่องต่ออายุ Lease ครั้งถัดไป หรือเมื่อ Lease หมดอายุ (ช้าสุด = `expires_at`) เป็นข้อแลกเปลี่ยนที่ยอมรับเพื่อรองรับ Offline
- **Air-gapped (Enterprise, `[❓ D-07]`):** ออกแบบให้ Activate ผ่านไฟล์ได้ คือแอปสร้าง request file → ผู้ใช้อัปโหลดจากเครื่องอื่น → ได้ Lease file กลับมา ใช้รูปแบบ Lease เดียวกัน

## 7. การทดสอบที่ต้องมี (ส่งต่อ BT-03 / BT-06)

Activate สำเร็จ · เน็ตหลุดหลัง Activate · Grace → Expired · ย้อนนาฬิกา · Lease ถูกแก้ 1 byte · Lease จากเครื่องอื่น · Activate ซ้ำเกิน Seat (พร้อมกัน 2 request) · Deactivate แล้ว Activate ใหม่ · License Server ล่มระหว่าง Refresh · Key rotation
