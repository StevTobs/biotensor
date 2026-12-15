# BT-05 Vision Runtime — Development Progress

| รหัส | งาน | สถานะ | หมายเหตุ |
|---|---|---|---|
| BT-05.01.01 | Export Native Model | ✅ ติ๊กแล้ว (เจ้าของโครงการอนุมัติ 2026-12-15) | โค้ดอยู่ใน Forge Engine ([spec](NATIVE_MODEL_EXPORT_SPEC.md), [ผลทดสอบ](NATIVE_MODEL_TEST_REPORT.md)) · ทดสอบร่วมกับ BT-04 และ GPU แล้ว |
| BT-05.01.02 | Export ONNX | ⚪ ยังไม่เริ่ม | รออนุมัติ BT-05.01.01 |

## งานค้างจาก BT-05.01.01

1. ~~ทดสอบกับ checkpoint จาก Training Engine จริง (BT-04)~~ เสร็จ 2026-12-15
2. ~~ทดสอบบน GPU (scenario 32–33)~~ เสร็จ 2026-12-15
3. รันบน Python 3.11 ตามมาตรฐาน และเพิ่ม CI job ของ engine (`.github/workflows/ci.yml`)
4. ลงทะเบียน `BT-ENG-40xx` ใน `07-SHARED/api-contracts/error-codes.json`
5. BT-04 Crash Recovery: ลบโฟลเดอร์ `.<name>.export-*` ที่ค้างจาก process ที่ถูก kill
