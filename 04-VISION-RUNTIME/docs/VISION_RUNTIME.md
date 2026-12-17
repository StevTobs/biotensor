# Vision Runtime Free / Pro

**รหัสงาน:** BT-05.01.18 (Runtime Free) · BT-05.01.19 (Runtime Pro) · **วันที่:** 2026-12-16 · **โค้ด:** [`04-VISION-RUNTIME/runtime`](../runtime) (`biotensor-runtime`)

## 1. สถาปัตยกรรม

Python 3.11 + ONNX Runtime (TECH_STACK) · **ไม่มี PyTorch และไม่โหลด pickle** (THREAT_MODEL T3)

```text
.btpkg → biotensor_package.open_package (ตรวจทั้งหมด, แตกไฟล์ลงโฟลเดอร์ชั่วคราวส่วนตัว)
       → เลือกไฟล์โมเดล: TensorRT (engine ที่ target ตรงกับ GPU หรือ graph สำหรับ TensorRT EP) > OpenVINO > ONNX (CUDA → DirectML → CPU) > TFLite
       → preprocess / decode ตาม manifest เท่านั้น → ผลลัพธ์ JSON (RUNTIME_ARCHITECTURE §3)
```

ถ้าไฟล์แรกโหลดไม่ได้ (เช่น driver ไม่พร้อม) จะลองไฟล์ถัดไปเอง · ปิดโมเดล = ลบโฟลเดอร์ที่แตกไว้ (OpenVINO / TFLite อ่านโมเดลเข้า memory เพื่อไม่ให้ไฟล์ถูกล็อกบน Windows)

## 2. Free vs Pro

| | Runtime Free (BT-05.01.18) | Runtime Pro (BT-05.01.19) |
|---|---|---|
| สิทธิ์ | ไม่ต้องมีบัญชี ไม่ต้อง activate ใช้ได้ไม่จำกัดเครื่อง (FEATURE_MATRIX §3) | lease `runtime-pro` ที่ถูกต้องบนเครื่องนี้ (BT-03 License Client) |
| โมเดลพร้อมกัน | 1 (`BT-RUN-0305`) | หลายโมเดล |
| Input | ภาพ, โฟลเดอร์, วิดีโอ, กล้อง USB, RTSP (reconnect 1, 2, 4 … 30 วินาที) | เหมือน Free |
| Output | หน้าจอ / JSON Lines / CSV / ภาพที่วาดผล | + REST API + streams อัตโนมัติ |
| package ที่ `runtime.requires` ต้องการ Pro | ปฏิเสธ (`BT-RUN-0204`) | ใช้ได้ |

- สิทธิ์มาจาก `LicenseClient.runtime_entitlements()` ตรวจ lease แบบออฟไลน์ด้วย pinned key · License Server ล่ม / store เสีย / ไม่ได้ตั้งค่า → **ตกเป็น Free เสมอ** ไม่หยุดทำงาน
- ติดต่อ License Server เฉพาะ `license refresh` / `license activate` และส่งเฉพาะข้อมูล License ไม่ส่งภาพ ผลลัพธ์ หรือโมเดล

## 3. Command line

```powershell
biotensor-runtime info  model.btpkg                                 # ตรวจ package + บอกว่าจะรันไฟล์ไหน และต้องใช้ Pro ไหม
biotensor-runtime run   model.btpkg D:\pictures --out result.jsonl  # Free
biotensor-runtime run   model.btpkg 0 --every 5 --save-dir annotated  # กล้อง USB 0 ทุก 5 เฟรม
biotensor-runtime run   model.btpkg clip.mp4 --format csv --out result.csv
biotensor-runtime serve --models-dir D:\models --load line-a.btpkg  # Pro: REST API ที่ 127.0.0.1:8470
biotensor-runtime license status | refresh | activate --email ... --license-id ...
```

`--device auto|cpu|cuda|dml|gpu|npu` · `--prefer onnx|openvino|tensorrt|tflite` · `--config <json>`:

```json
{"license": {"base_url": "https://...", "pinned_keys": {"<key_id>": "<public key>"}},
 "packages": {"trusted_keys": {"<key_id>": "<public key>"}, "require_trusted": false}}
```

Exit code: 0 สำเร็จ · 2 input / package ผิด · 3 License ไม่รวมฟีเจอร์ · 4 source / device ใช้ไม่ได้ · error เป็น JSON บรรทัดเดียวบน stderr

## 4. REST API (Pro)

| Method | Path | |
|---|---|---|
| GET | `/v1/health` | สถานะ, edition, โมเดลที่โหลด, License |
| GET / POST | `/v1/models` | รายการ / โหลด `{"path": "x.btpkg", "model_id"?, "prefer"?}` จาก models folder เท่านั้น |
| DELETE | `/v1/models/{id}` | ปิดโมเดล (หยุด stream ของโมเดลนั้นด้วย) |
| POST | `/v1/infer/{id}?threshold=&masks=` | body = ภาพ (JPEG/PNG) หรือ multipart field `file` · ≤ 20 MB |
| GET / POST / DELETE | `/v1/streams` | ต้องมี `runtime.automation.enabled` · ผลเขียนเป็น JSON Lines ในเครื่อง |

ความปลอดภัย: ฟังที่ `127.0.0.1` เป็นค่าเริ่มต้น · address อื่นต้องมี API key ≥ 16 ตัวอักษรใน environment variable (`Authorization: Bearer`, เทียบแบบ constant-time, ไม่ log) · ปิด `/docs` และ OpenAPI · โหลดได้เฉพาะ `.btpkg` ในโฟลเดอร์ที่กำหนด · ไม่ echo URL ของกล้อง (อาจมีรหัสผ่าน) · error ไม่มี path เต็ม

## 5. ติดตั้ง (นักพัฒนา)

```powershell
cd 04-VISION-RUNTIME\runtime
uv sync --all-extras      # ติดตั้ง video, api, openvino, gpu
uv run pytest
```

**ข้อควรระวัง:** extra `gpu` (onnxruntime-gpu) กับ `onnxruntime` ใช้ชื่อ module เดียวกัน ตัวติดตั้งของ Runtime Player ใส่เฉพาะ `onnxruntime` (CPU) และติดตั้ง GPU pack แยกโฟลเดอร์เมื่อผู้ใช้ขอ ดู [RUNTIME_PLAYER.md](RUNTIME_PLAYER.md)

### ค่าตั้ง D-10 (ยังไม่ตัดสิน)

`{"runtime": {"free_requires_activation": false}}` ใน `--config` · ค่าเริ่มต้น `false` = Runtime Free ไม่ต้อง activate (FEATURE_MATRIX §3) · `true` = ไม่โหลดโมเดลจนกว่าเครื่องจะมี lease ของ vision-runtime ที่ใช้ได้ (`BT-RUN-0204`) ใช้กับทั้ง command line และ Runtime Player

## 6. Runtime Player (UI) และตัวติดตั้ง Windows

ดู [RUNTIME_PLAYER.md](RUNTIME_PLAYER.md)

## 7. ยังไม่ทำในขั้นนี้

Raspberry Pi / Linux / Hailo runtime · Load Workflow · ตัวติดตั้ง macOS / Linux
