# Runtime Architecture

**รหัสงาน:** BT-01.03.13 · **ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** ร่าง รออนุมัติ
**อ้างอิง:** contract [`model-package.schema.json`](../../07-SHARED/api-contracts/model-package.schema.json)

## 1. Editions

| | Runtime Free | Runtime Pro |
|---|---|---|
| โมเดลต่อ process | 1 | หลายโมเดล + Workflow |
| ติดตั้ง | ไม่จำกัดเครื่อง | ตาม License |
| ส่งผลลัพธ์ | หน้าจอ, ไฟล์ JSON / CSV | + REST API, `runtime.sink` plugin |
| Activate | `[❓ D-10]` (เสนอ: ไม่ต้อง) | ต้อง (Lease เหมือน Forge) |

## 2. การโหลด Model Package (`.btpkg`)

```text
เปิดไฟล์ zip (ห้ามแตกไฟล์ที่ path ออกนอกโฟลเดอร์ปลายทาง: ป้องกัน zip-slip)
 → อ่าน manifest.json → ตรวจกับ schema
 → format_version: major ไม่รู้จัก = ปฏิเสธ (BT-RUN-0202), minor ใหม่กว่า = ยอมรับ + ข้ามฟิลด์ที่ไม่รู้จัก
 → runtime.min_version > รุ่นตัวเอง = ปฏิเสธ (BT-RUN-0203)
 → ตรวจ sha256 + ขนาดทุกไฟล์ใน models[] (BT-RUN-0201)
 → ตรวจลายเซ็น (ถ้ามี) · ไม่มีลายเซ็น = เตือน (Pro ตั้งให้บังคับได้)
 → runtime.requires ต้องอยู่ใน entitlements (เช่น multi_model) (BT-RUN-0204)
 → เลือก model ที่ตรงกับ hardware: TensorRT (target ตรง) > OpenVINO > ONNX (CUDA / DirectML / CPU)
 → สร้าง session + warm-up 1 ภาพ → พร้อมใช้
```

## 3. Pipeline

`source` (กล้อง / ไฟล์ / โฟลเดอร์ / RTSP) → `preprocess` (ตาม `manifest.input`) → `infer` → `decode` (ตาม `manifest.output.decoder`) → `postprocess` (threshold, NMS ถ้าจำเป็น) → `sink`

- ค่า preprocess / decode มาจาก manifest ทั้งหมด ห้าม hard-code ต่อโมเดล เพื่อให้ Forge และ Runtime ใช้ค่าเดียวกัน
- กล้องหลุด: ลองเชื่อมต่อใหม่แบบ backoff (1, 2, 4 … 30 วินาที) และรายงานสถานะ ไม่ปิด process
- วัดและรายงาน FPS, latency p50 / p95, การใช้ CPU / GPU / RAM

## 4. Runtime Pro API (ร่าง)

| Method | Path | หน้าที่ |
|---|---|---|
| GET | `/v1/health` | สถานะ process, โมเดลที่โหลด, สถานะ License |
| GET | `/v1/models` | รายการโมเดลและ manifest ย่อ |
| POST | `/v1/models` | โหลด `.btpkg` จากพาธในเครื่อง |
| POST | `/v1/infer/{model_id}` | ส่งภาพ (multipart / JPEG) → ผลลัพธ์ JSON |
| GET | `/v1/streams` / POST `/v1/streams` | จัดการ source ต่อเนื่อง |

- ฟังที่ `127.0.0.1` เป็นค่าเริ่มต้น เปิดสู่เครือข่ายต้องตั้งค่าเองและบังคับ API key
- รูปแบบผลลัพธ์: `{ model_id, model_version, image: {w, h}, results: [{class_id, class_name, score, box?, mask_rle?}], timing_ms }`
- OpenAPI ฉบับเต็มจัดทำใน BT-05 และเพิ่มเข้า `07-SHARED/api-contracts/`

## 5. แพลตฟอร์มเป้าหมาย (เสนอ)

| ลำดับ | แพลตฟอร์ม | Execution provider |
|---|---|---|
| 1 | Windows 10/11 x64 | CUDA, DirectML, CPU |
| 2 | Ubuntu 22.04 / 24.04 x64 | CUDA / TensorRT, OpenVINO, CPU |
| 3 | Jetson / Raspberry Pi 5 + Hailo | TensorRT / HailoRT (หลังตรวจใบอนุญาต L-02) |
