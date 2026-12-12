# biotensor-engine (Vision Forge AI Engine · BT-04)

ตอนนี้มีเฉพาะ **Native Model Export (BT-05.01.01)** ส่วนอื่นของ Engine (RPC, Training, Model Registry จริง) เป็นงาน BT-04 ที่ยังไม่เริ่ม

| โมดูล | หน้าที่ |
|---|---|
| `biotensor_engine/export/native.py` | `export_native()` ส่งออก checkpoint เป็น safetensors + `native.json` และ `load_native()` โหลดกลับ |
| `biotensor_engine/export/consistency.py` | postprocess อ้างอิงและเปรียบเทียบผลก่อน/หลัง export ตาม task |
| `biotensor_engine/models/registry.py` | Architecture Registry: โมเดลถูกสร้างจากโค้ดที่ลงทะเบียนไว้เท่านั้น |
| `biotensor_engine/errors.py` | รหัสข้อผิดพลาด `BT-ENG-40xx` |

Spec, contract, ผลทดสอบ และ security review อยู่ที่ [`04-VISION-RUNTIME/docs/`](../../04-VISION-RUNTIME/docs/)

## รันทดสอบ

```powershell
cd 03-VISION-FORGE/engine
uv sync                      # ติดตั้งตาม uv.lock (torch 2.14.0, safetensors 0.7.0)
uv run pytest
uv run ruff check . ; uv run ruff format --check .
uv run python tests/run_reference_export.py   # สรุปผล export ของโมเดลทดสอบ 3 task
```

ในเครื่องพัฒนาที่ดิสก์ไม่พอสำหรับ `uv sync` (torch แบบ CUDA) ใช้ venv ที่ดึง torch ของระบบมาใช้ได้:
`uv venv --system-site-packages .venv` แล้ว `uv pip install safetensors==0.7.0 ruff==0.14.0`

โมเดลใน `tests/fixtures/` เป็น**โมเดลสังเคราะห์สำหรับทดสอบ** ไม่ใช่โมเดลของผลิตภัณฑ์ ไฟล์น้ำหนักทุกชนิดถูก ignore ใน Git
