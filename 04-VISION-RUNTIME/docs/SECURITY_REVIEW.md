# Security Review — Native Model Export

**รหัสงาน:** BT-05.01.01 · **วันที่:** 2026-12-13 · **ผู้ตรวจ:** AI agent (รอคนตรวจทาน)

| ความเสี่ยง | มาตรการ | หลักฐาน (test) | ความเสี่ยงที่เหลือ |
|---|---|---|---|
| Unsafe deserialization / Arbitrary code execution | checkpoint: `torch.load(weights_only=True)` · pickle ดิบถูกปฏิเสธ · artifact: safetensors (ไม่มี pickle) · ต้องใช้ torch ≥ 2.6 (ก่อนหน้านั้นมีช่องโหว่ weights_only bypass, CVE-2025-32434) | `test_s25_*` (payload สร้างไฟล์ marker → ไม่ถูกสร้าง) | allowlist ของ `weights_only` เป็นของ PyTorch ต้องติดตามอัปเดตความปลอดภัย · รับ checkpoint จาก Training Pipeline ของ Forge เท่านั้น |
| Custom code จาก artifact | สร้างโมเดลจาก Architecture Registry เท่านั้น ชื่อที่ไม่รู้จัก = ปฏิเสธ | `test_s25_artifact_cannot_choose_code` | |
| Malicious / corrupted / tampered file | ตรวจ magic bytes, `strict` state_dict, NaN/Inf, sha256 + ขนาดเทียบ `native.json` | `test_s16_*`, `test_s25_tampered_weights_detected` | sha256 ตรวจความเสียหายเท่านั้น ไม่ใช่ลายเซ็น — ผู้ที่แก้ได้ทั้งสองไฟล์ปลอมได้ (Model Integrity Verification = BT-05.01.18) |
| Path traversal | ชื่อ export ผ่าน regex `[A-Za-z0-9._-]` ห้าม `/ \ ..` ชื่อสงวนของ Windows · ชื่อไฟล์ weights คงที่ ไม่ใช้ path จาก artifact | `test_s26_*` | |
| Unauthorized overwrite | ชื่อซ้ำ = ปฏิเสธ ตรวจซ้ำก่อน rename · `os.rename` บน Windows ไม่ทับโฟลเดอร์ที่มีอยู่ | `test_s06_*`, `test_s27_*` | POSIX: rename ทับโฟลเดอร์**ว่าง**ได้ถ้าถูกสร้างระหว่างช่วงตรวจกับ rename (ช่วงสั้นมาก) |
| Oversized file / resource exhaustion | จำกัด checkpoint / artifact 4 GiB, `native.json` 1 MiB, ตรวจพื้นที่ดิสก์ก่อนเขียน · safetensors จำกัดขนาด header เอง | `test_s28_*`, `test_s21_*` | โหลด weights ทั้งก้อนเข้า RAM (ไม่เกินขีดจำกัด) |
| Temporary file leakage | staging ซ่อนในโฟลเดอร์ปลายทาง ลบใน `finally` (รวม KeyboardInterrupt) | `test_s23_*`, `test_s29_*` | process ถูก kill แบบ hard (ไฟดับ / kill -9) จะเหลือโฟลเดอร์ `.<name>.export-*` แต่ไม่ถูกนับเป็น export สำเร็จ · ให้ BT-04 Crash Recovery ลบตอนเริ่ม |
| Sensitive path disclosure | ข้อความ error / log / artifact ใช้แค่ชื่อไฟล์ ไม่มี path เต็ม | `test_s30_*` | |
| Data upload | ไม่มีโค้ดเครือข่ายในโมดูล (ตรวจ import แล้ว) | grep | |

**สรุป:** ไม่พบช่องโหว่ระดับสูงที่ยังเปิดอยู่ ความเสี่ยงที่เหลือบันทึกไว้ในตารางข้างบน
