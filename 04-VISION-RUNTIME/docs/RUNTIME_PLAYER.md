# Vision Runtime Player และตัวติดตั้ง Windows

**รหัสงาน:** BT-05 หมวด Runtime Player · **วันที่:** 2026-12-16 · **โค้ด:** [`04-VISION-RUNTIME/player`](../player) (UI) + [`runtime/src/biotensor_runtime/player_host.py`](../runtime/src/biotensor_runtime/player_host.py) (ตัวกลางฝั่ง Python)
**สถานะ:** READY FOR REVIEW · ยังไม่ติ๊ก Checklist (รอเจ้าของโครงการตรวจรับ) · รอบนี้ทำเฉพาะ Windows 64-bit

## 1. สำหรับผู้ใช้

1. ดาวน์โหลด `BIOTENSOR-Vision-Runtime-Setup-<version>.exe` แล้วดับเบิลคลิก
   - **ตัวติดตั้งยังไม่ได้เซ็น (Code Signing, BT-06.02.31)** Windows SmartScreen จะแสดง "Windows protected your PC" ให้กด **More info → Run anyway**
   - ติดตั้งแบบรายผู้ใช้ ไม่ต้องใช้สิทธิ์ Administrator เลือกโฟลเดอร์ได้ มี shortcut ที่ Desktop และ Start Menu
2. เปิดโปรแกรม → **เปิดโมเดล** เลือกไฟล์ `.btpkg` ที่ export จาก Vision Forge
3. เลือกแหล่งภาพ: **ภาพ / โฟลเดอร์ / วิดีโอ / Webcam / RTSP Camera** แล้วกดเริ่ม
4. ปรับ **ความมั่นใจขั้นต่ำ** ได้ทันทีโดยไม่ต้องรันใหม่ · **บันทึกภาพผลลัพธ์** · **Export CSV / JSON** (ผลทุกภาพตั้งแต่เปิดโมเดล ตามความมั่นใจที่ตั้งตอนกด)
5. **อุปกรณ์ประมวลผล:** อัตโนมัติ / CPU / GPU (GPU ต้องติดตั้ง GPU pack ก่อน ดูข้อ 4)

ทุกอย่างประมวลผลในเครื่อง ไม่ส่งภาพ วิดีโอ ผลลัพธ์ หรือโมเดลออกไป ใช้งานแบบออฟไลน์ได้ทั้งหมดสำหรับ Runtime Free

ติดตั้งแบบเงียบ: `BIOTENSOR-Vision-Runtime-Setup-0.1.0.exe /S` (เลือกที่ติดตั้ง `/D=C:\path`) · ถอนการติดตั้ง: Settings → Apps หรือ `Uninstall BIOTENSOR Vision Runtime.exe /S`

## 2. สถาปัตยกรรม

```text
หน้าจอ (React, sandbox, ไม่มี Node.js)
  └─ preload: 3 ช่อง (call / action / event) ─ main process (Electron)
        ├─ dialog เลือกไฟล์ / โฟลเดอร์ / ที่บันทึก (หน้าจอส่ง path เองไม่ได้)
        └─ Python host: JSON-RPC 2.0 ทาง stdio (ไม่เปิด network port)  ← biotensor_runtime.player_host
              └─ ModelService / load_package / pipeline / sources เดิมของ Runtime (ไม่มี PyTorch, ไม่โหลด pickle)
```

ตาม TECH_STACK: UI = Electron + React (TypeScript), Runtime = Python + ONNX Runtime, transport แบบเดียวกับ Vision Forge Engine Host

- ผลลัพธ์ detection ถูก decode ลงถึงคะแนน 0.05 แล้วหน้าจอกรองตาม slider จึงปรับความมั่นใจได้โดยไม่รันโมเดลซ้ำ · export / บันทึกภาพ กรองตามค่าที่ส่งไป
- ภาพที่ส่งไปแสดงย่อด้านยาวสุด 1280 px · พิกัดผลลัพธ์อยู่ในพิกเซลของภาพจริง
- กล้อง: OpenCV ฝั่ง Python (หน้าจอไม่ได้รับสิทธิ์กล้อง) · หลุด = เชื่อมต่อใหม่ 1, 2, 4 … 30 วินาที และแสดงสถานะ "กำลังเชื่อมต่อใหม่"
- **ที่อยู่ RTSP ไม่ถูกบันทึกลง log** (อาจมีรหัสผ่าน) ช่องกรอกเป็นแบบซ่อนตัวอักษร และป้ายในผลลัพธ์ใช้ `camera#n` / `stream#n`

## 3. สิทธิ์การใช้งาน

| | Runtime Free | Runtime Pro |
|---|---|---|
| ต้องมีบัญชี / activate | ไม่ต้อง (ค่าตั้ง D-10 ด้านล่าง) | activate ครั้งเดียวผ่าน License Server (`07-SHARED/api-contracts`, BT-03 License Client) |
| ออฟไลน์ | ได้ทั้งหมด | ได้จนถึงวันหมดของ lease (ตรวจลายเซ็น lease ในเครื่องด้วย public key ที่ฝังในตัวติดตั้ง) |
| License Server ล่ม / หมดอายุ | ไม่กระทบ | ตกเป็น Free ไม่หยุดทำงาน · package ที่ต้องการ Pro ถูกปฏิเสธ `BT-RUN-0204` |

- หน้า **License และ GPU** → อีเมล + รหัสผ่าน → เลือก License ของ Vision Runtime → **Activate บนเครื่องนี้** · ยกเลิกบนเครื่องนี้ (ย้ายเครื่อง) · ตรวจสิทธิ์ตอนนี้
- รหัสผ่านส่งไปครั้งเดียวเพื่อขอ token และไม่ถูกเก็บ ไม่ถูก log · License ของ Vision Forge ไม่แสดงในรายการ
- License เก็บที่ `%LOCALAPPDATA%\BIOTENSOR\VisionRuntime\license` (โฟลเดอร์เดียวกับ command line) ถอนการติดตั้งแล้วยังอยู่
- **D-10 ยังไม่ตัดสิน:** `runtime.free_requires_activation` ใน `player/config/runtime.config.production.json` ค่าเริ่มต้น `false` ถ้าตั้ง `true` โปรแกรมจะไม่โหลดโมเดลจนกว่าเครื่องจะมี lease ของ vision-runtime ที่ใช้ได้ (หมายเหตุ: ตอนนี้ License Server ยังไม่มี edition สำหรับ Runtime Free จึงยังเปิดค่านี้ใช้จริงไม่ได้จนกว่า BT-03 จะรองรับ)

## 4. onnxruntime หรือ onnxruntime-gpu (GPU pack)

ทั้งสองใช้ชื่อ module `onnxruntime` เดียวกัน ติดตั้งในที่เดียวกันไม่ได้ จึงแยกแบบนี้:

- **ตัวติดตั้ง:** ใส่เฉพาะ `onnxruntime` (CPU) · `scripts/package.mjs` หยุดถ้าพบ `onnxruntime-gpu` หรือ CUDA provider ใน bundle
- **เครื่องที่มี driver NVIDIA** (`nvcuda.dll`): หน้า License และ GPU → **ติดตั้ง GPU pack** → ดาวน์โหลด `onnxruntime-gpu` (version เดียวกับตัว CPU, `--no-deps`) + NVIDIA CUDA 13 / cuDNN 9 จาก PyPI ด้วย `uv` ที่มากับตัวติดตั้ง ลงโฟลเดอร์ชั่วคราว พร้อม TensorRT 10 (`tensorrt-cu13-libs`, pinned, `--no-deps`) จาก pypi.nvidia.com สำหรับ TensorRT EP (ไม่บังคับ: โหลดไม่ได้หรือเริ่มไม่ได้จะใช้ CUDA อย่างเดียว) → รันโมเดลทดสอบ 1 node บน `CUDAExecutionProvider` (และ `TensorrtExecutionProvider`) ในอีก process → ผ่านจึงสลับเข้า `%LOCALAPPDATA%\BIOTENSOR\VisionRuntime\gpu-pack` ไม่ผ่าน = ลบทิ้ง ไม่มีของค้าง
- เริ่ม Runtime ใหม่ → host ใส่โฟลเดอร์ pack ไว้หน้าสุดของ `sys.path` **ก่อน** import onnxruntime จึงโหลดตัว GPU ตัวเดียว · ลบ pack = กลับเป็น CPU
- ขนาด ~1.8 GB (~4 GB รวม TensorRT) ต้องมีพื้นที่ว่าง 10 GB · ต้องใช้อินเทอร์เน็ตครั้งเดียว · ไม่ส่งข้อมูลผู้ใช้ออกไป
- เลือก "GPU" แต่ GPU ใช้ไม่ได้ → แจ้ง `BT-RUN-0301` (เดิม ONNX Runtime จะกลับไปใช้ CPU เงียบ ๆ)

## 5. สร้างตัวติดตั้ง

```powershell
cd 04-VISION-RUNTIME\player
npm ci
npm run package      # ได้ release\BIOTENSOR-Vision-Runtime-Setup-<version>.exe
```

ต้องมี `uv` และ Node 22+ · Python 3.12 แบบพกพา (python-build-standalone ผ่าน uv) + `biotensor-runtime` + dependency ตาม `runtime/uv.lock` (extras `video`, `api`) + `biotensor-package` (07-SHARED) + `bt-license-client` (02-LICENSE-MANAGER) ติดตั้งเป็น wheel ธรรมดา · config production มีแค่ URL + public key (สคริปต์หยุดถ้ามีคำว่า private / secret)

## 6. รหัสข้อผิดพลาดใหม่ (ยังไม่ได้ลงทะเบียนใน 07-SHARED)

`BT-RUN-0001` เริ่ม host ไม่ได้ · `0002` host ไม่ตอบ · `0003` host หยุด · `0307` เขียนไฟล์ไม่ได้ · `0399` ข้อผิดพลาดไม่คาดคิด · `0401` ติดต่อ License Server ไม่ได้ — ต้องลงทะเบียนใน `07-SHARED/api-contracts/error-codes.json` (งานนี้ห้ามแก้ 07-SHARED และไฟล์นั้นผูกกับ License Server อยู่ ดู DEVELOPMENT_PROGRESS)

## 7. ผลทดสอบ

ดู [RUNTIME_PLAYER_TEST_REPORT.md](RUNTIME_PLAYER_TEST_REPORT.md)
