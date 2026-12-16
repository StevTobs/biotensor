# ไม่ส่ง Dataset และภาพลูกค้าขึ้น Cloud อัตโนมัติ (BT-06.01.15)

ภาพ วิดีโอ Dataset และ Annotation ของลูกค้าอยู่ในเครื่องลูกค้าเท่านั้น ([DATA_FLOW.md](DATA_FLOW.md)) เอกสารนี้สรุปว่ากติกานี้ถูกบังคับด้วยอะไร และอะไรยังต้องทำเพิ่ม

## 1. สิ่งที่บังคับแล้ว

| ชั้น | การป้องกัน | ตรวจโดย |
|---|---|---|
| License Server (ระบบ Cloud เดียวของเรา) | ไม่มี endpoint รับไฟล์หรือ form, contract มีแต่ `application/json`, body เกิน 64 KB หรือส่งแบบ chunked ไม่มี Content-Length ถูกปฏิเสธ | `02-LICENSE-MANAGER/tests/server/test_no_dataset_upload.py` |
| ภาพที่ส่งมาตรงๆ | POST ภาพ (multipart และ `image/jpeg`) ไปยัง endpoint สาธารณะถูกปฏิเสธ 4xx และไม่มีแถวใหม่ในฐานข้อมูล | test เดียวกัน |
| Telemetry | ปิดเป็นค่าเริ่มต้น, ค่าเป็นรายการที่กำหนดไว้เท่านั้น ไม่มีฟิลด์ข้อความ | [TELEMETRY.md](../../02-LICENSE-MANAGER/docs/TELEMETRY.md), `test_telemetry.py`, `telemetry-batch.schema.json` |
| โค้ดทั้ง workspace | [check_no_cloud_upload.py](../../07-SHARED/tools/check_no_cloud_upload.py) หาโค้ดที่ส่งข้อมูลออกเน็ต (Python import / JS `fetch`, `XMLHttpRequest`, `WebSocket` ฯลฯ) ไฟล์ที่ไม่อยู่ในรายการที่ทบทวนแล้วทำให้ CI ล้ม และห้ามมี Cloud storage SDK (S3, GCS, Azure Blob, Roboflow, W&B ฯลฯ) ทั้งในโค้ดและ dependency | CI job `contracts` + test ใน License Manager |
| Vision Forge desktop | Renderer CSP `connect-src 'self' ws://localhost:*`, หน้ารายงาน PDF บล็อกทุกคำขอที่ไม่ใช่ `data:`, `net.fetch` ใช้กับ `file://` เท่านั้น | โค้ดใน `03-VISION-FORGE/desktop` (มีอยู่แล้ว) |

## 2. ไฟล์ที่ส่งข้อมูลออกเน็ตได้ (ทบทวนแล้ว)

รายการเต็มพร้อมเหตุผลอยู่ใน `ALLOWLIST` ของเครื่องมือ สรุป: เว็บไซต์และ Admin Dashboard เรียก License Server, client SDK (Activate / Lease / Telemetry แบบยินยอม), อีเมลจาก server, และการ **ดาวน์โหลด** ไฟล์ AI runtime / weight ใน Forge ไม่มีไฟล์ใดอัปโหลดข้อมูลลูกค้า

การเพิ่มไฟล์ใหม่ในรายการต้องเขียนเหตุผลว่าส่งอะไรออกไป และให้เจ้าของโปรเจกต์ review

## 3. ข้อจำกัด

- เครื่องมือตรวจแบบข้อความ (regex) ไม่ใช่การวิเคราะห์การไหลของข้อมูล โค้ดที่จงใจซ่อนการเรียกเน็ตอาจหลุดได้ จึงยังต้องอาศัย code review
- Vision Runtime ยังไม่มีโค้ดใน repo นี้ (มีแต่เอกสาร) เมื่อเพิ่มโค้ด เครื่องมือจะตรวจ `04-VISION-RUNTIME` ให้อัตโนมัติ
- ยังไม่มี test ระดับเครือข่ายของแอปที่ติดตั้งจริง (เช่น จับ traffic ระหว่างใช้ Forge) ควรทำใน BT-06.02 / BT-06.04
- ถ้าวันหนึ่งต้องให้ลูกค้าส่งภาพมาเพื่อ Support ต้องเป็นการกดส่งเองทีละครั้ง และผ่าน Privacy Review ก่อน (ตอนนี้ระบบ Support Ticket รับแค่ข้อความ)
