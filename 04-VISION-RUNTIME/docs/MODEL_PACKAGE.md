# Model Package (.btpkg) — Metadata, Class Mapping, Examples, Integrity

**รหัสงาน:** BT-05.01.12–BT-05.01.17 · **วันที่:** 2026-12-16 · **Contract:** [`07-SHARED/api-contracts/model-package.schema.json`](../../07-SHARED/api-contracts/model-package.schema.json) (format 1.1) · **SDK:** [`07-SHARED/shared-sdk/btpkg`](../../07-SHARED/shared-sdk/btpkg) (`biotensor-package`)

## 1. โครงสร้าง

`.btpkg` คือ zip ที่มี:

```text
manifest.json              metadata ทั้งหมด (schema 1.1) + sha256/ขนาดของทุกไฟล์ + ลายเซ็น (ถ้ามี)
models/<variant>.<ext>     ไฟล์โมเดลที่ผ่านการแปลงและตรวจแล้ว 1 ไฟล์ขึ้นไป (+ ไฟล์ประกอบ เช่น .bin ของ OpenVINO)
examples/infer_onnx.py     ตัวอย่าง Python (BT-05.01.15)
examples/rest_client.py    ตัวอย่างเรียก REST API ของ Runtime Pro (BT-05.01.16)
examples/README.md
```

Forge เขียนด้วย `build_package` (หรือ `python -m biotensor_engine.cli package --request <json>`), Runtime เปิดด้วย `biotensor_package.open_package` — ใช้โค้ดตรวจชุดเดียวกัน

## 2. Model Metadata (BT-05.01.12)

| ฟิลด์ | ที่มา |
|---|---|
| `package_id`, `name`, `version`, `description`, `created_at` | ผู้ใช้ / ระบบ |
| `created_by` (app, app_version, edition, commercial_use) | Forge · `commercial_use` ใส่เฉพาะเมื่อทราบจากเงื่อนไข License (FEATURE_MATRIX D-06 ยังไม่ตัดสิน) |
| `task`, `input` (ขนาด, channels, color_order, layout, resize, normalize) | native export — preprocessing เดียวกับตอน train |
| `output` (decoder, box_format, score_threshold, max_detections, mask_activation) | ตาม task |
| `models[]` (path, format, precision, opset, target, batch, layout, input_name, outputs, files, sha256, bytes) | converted variants ที่ผ่านแล้วเท่านั้น (report = passed และ sha256 ยังตรง) |
| `runtime.min_version`, `runtime.requires` | Runtime ที่เก่ากว่า / License ที่ไม่มีสิทธิ์ = ปฏิเสธ |
| `evaluation`, `provenance` | ผลประเมินจาก test split · base model + license (AI_LICENSE_REVIEW) |

## 3. Class Mapping (BT-05.01.13)

- `id` = ตำแหน่ง output ของโมเดล ต้องเป็น 0..n-1 ไม่ขาดช่วง
- ชื่อไม่ซ้ำ
- สีทุก class (`#RRGGBB`) — กำหนดเองได้ ไม่งั้นใช้ palette
- Runtime ใช้ชื่อและสีจาก manifest เท่านั้น จึงไม่ต้องแก้โค้ดเมื่อเปลี่ยน class

## 4. Deployment Package (BT-05.01.14)

- รวมได้หลาย variant (เช่น ONNX FP32 + FP16 + OpenVINO) Runtime เลือกเองตามเครื่อง
- เขียนไฟล์ชั่วคราว → เปิดตรวจทั้งหมดด้วย `open_package` → rename · ไม่เขียนทับ (`BT-ENG-4012`)
- variant ที่ถูกแก้หลังแปลง (sha256 ไม่ตรง) = ปฏิเสธ (`BT-ENG-4108`)

## 5. ตัวอย่างโค้ด (BT-05.01.15 / .16)

- `infer_onnx.py`: ใช้แค่ `onnxruntime numpy pillow` อ่านทุกอย่างจาก manifest ตรวจ sha256 ก่อนโหลด พิมพ์ JSON บรรทัดละภาพ รูปแบบเดียวกับ API ของ Runtime
- `rest_client.py`: ใช้ standard library เท่านั้น เรียก `/v1/health`, `/v1/models`, `/v1/infer/{id}` · API key จาก `--api-key` หรือ `BIOTENSOR_API_KEY` (ไม่ hard-code)
- ทดสอบจริงแล้ว: รันจาก package ที่แตก zip (3 task) และ `rest_client.py` กับ Runtime Pro ที่รันจริง (มี key = ผ่าน, ไม่มี key = 401)

## 6. Model Integrity Verification (BT-05.01.17)

ตรวจทุกครั้งที่เปิด package ก่อนใช้ไฟล์ใด ๆ:

| ตรวจ | ผลเมื่อไม่ผ่าน |
|---|---|
| zip ถูกต้อง · ชื่อไฟล์ปลอดภัย (ไม่มี `..`, absolute path, backslash) · ไม่มี symlink / ไฟล์เข้ารหัส · ไม่มีไฟล์ที่ไม่อยู่ใน manifest · อัตราบีบอัด ≤ 200 · ขนาดรวมไม่เกินกำหนด · manifest ≤ 1 MiB | `BT-RUN-0205` |
| manifest ผ่าน schema · class ids 0..n-1 · format major = 1 | `BT-RUN-0205` / `0202` |
| `runtime.min_version` ≤ Runtime | `BT-RUN-0203` |
| ขนาด + sha256 ของทุกไฟล์ (stream, ไม่โหลดทั้งก้อน) | `BT-RUN-0201` |
| ลายเซ็น Ed25519 บน canonical manifest (keys เรียง, `,` `:`, ไม่มี `signature`) | `BT-RUN-0206` |

**ลายเซ็น:** ไม่บังคับ (Forge เซ็นได้ถ้าผู้ใช้มี signing key ในเครื่อง) · public key ที่อยู่ใน manifest ใช้ตรวจตัวเองเท่านั้น **ความน่าเชื่อถือมาจากรายการ key ที่ไซต์นั้นตั้งไว้** (`packages.trusted_keys`) · `require_trusted: true` = ไม่รับ package ที่ไม่เซ็นหรือเซ็นด้วย key อื่น · private key ไม่ถูกใส่ใน package

**ไม่ใช่ DRM:** ไม่มีการเข้ารหัส ลูกค้าเปิดและใช้โมเดลของตัวเองได้ตามนโยบาย Your Data. Your Models. Your Control.
