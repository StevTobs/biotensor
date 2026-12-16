# Telemetry แบบยินยอม (BT-06.01.14)

Telemetry ใช้ดูว่าแอปถูกใช้งานอย่างไรและเกิดข้อผิดพลาดตรงไหน เพื่อจัดลำดับการปรับปรุง **ปิดไว้เป็นค่าเริ่มต้น** และส่งเฉพาะเมื่อผู้ใช้เปิดยินยอมเอง ตามกติกาใน [DATA_FLOW.md](../../00-MASTER/architecture/DATA_FLOW.md): ไม่มีภาพ ชื่อไฟล์ หรือชื่อ class

## 1. ส่วนประกอบ

| ส่วน | ที่อยู่ |
|---|---|
| Endpoint รับข้อมูล | `POST /v1/telemetry` (ไม่ต้องล็อกอิน, จำกัด 120 ครั้ง/ชม./IP) → 202 |
| รูปแบบข้อมูล | [telemetry-batch.schema.json](../../07-SHARED/api-contracts/telemetry-batch.schema.json) + ตัวอย่างใน `examples/` (**ข้อมูลตัวอย่าง**) |
| ฝั่ง server | `services/telemetry.py`, ตาราง `telemetry_daily`, `telemetry_installs` (migration 0011) |
| ฝั่ง client | `client-sdk/src/bt_license_client/telemetry.py` คลาส `Telemetry` |
| หน้าดูข้อมูล | Admin Dashboard แท็บ "ดาวน์โหลด" ส่วน "การใช้งานแอป" (`GET /v1/admin/telemetry`, staff ทุกบทบาท) |

## 2. ข้อมูลที่ส่ง (ทั้งหมด)

ทุก batch มี `install_id` (UUID สุ่มตอนผู้ใช้เปิดยินยอม ลบทิ้งเมื่อปิด), `product`, `app_version`, `os` (`windows`/`linux`) และรายการเหตุการณ์ด้านล่าง ฟิลด์อื่นถูกปฏิเสธ (400)

| เหตุการณ์ | ค่าที่อนุญาต |
|---|---|
| `app_started`, `project_created`, `annotation_session`, `auto_label_used`, `runtime_started`, `update_check` | ไม่มีค่า |
| `dataset_imported` | ช่วงจำนวนภาพ `1-99`, `100-999`, `1000-9999`, `10000+` (ไม่ใช่จำนวนจริง) |
| `training_started` | `detection`, `classification`, `segmentation` |
| `training_finished` | `ok`, `failed`, `cancelled` |
| `export` | `onnx`, `openvino`, `tensorrt`, `btpkg` |
| `inference_session` | `cpu`, `gpu` |
| `error` | รหัสข้อผิดพลาด BIOTENSOR เช่น `BT-FRG-1001` (ไม่มีข้อความ error หรือ stack trace) |

รายการนี้ต้องตรงกันทั้ง server, client SDK และ schema (มี test ตรวจ)

## 3. สิ่งที่ server เก็บ

- `telemetry_daily`: ตัวนับรวมรายวัน แยกตาม product / รุ่น / OS / เหตุการณ์ / ค่า **ไม่มีตัวระบุเครื่อง**
- `telemetry_installs`: `sha256(วันที่ + install_id)` ใช้นับจำนวนเครื่องต่อวัน ค่าเปลี่ยนทุกวัน จึงติดตามเครื่องข้ามวันไม่ได้ และรวมจำนวนเครื่องข้ามวันไม่ได้
- ไม่เก็บ IP, บัญชีผู้ใช้, องค์กร หรือ License คู่กับ Telemetry (IP ใช้แค่จำกัดอัตราในหน่วยความจำ)
- งาน retention (`privacy.run_retention`) ลบ `telemetry_installs` ที่เก่ากว่า 90 วัน และตัวนับที่เก่ากว่า 730 วัน

## 4. Privacy Review (ฉบับร่าง รอเจ้าของรับรอง)

| คำถาม | คำตอบ |
|---|---|
| ส่งภาพ / Dataset / ชื่อไฟล์ / ชื่อ class / path ได้ไหม | ไม่ได้: schema ไม่มีฟิลด์ข้อความอิสระ ค่าต้องอยู่ในรายการ ฟิลด์เกินถูกปฏิเสธ ไม่รับ multipart (มี test) |
| ระบุตัวบุคคลได้ไหม | ไม่ได้จากข้อมูลที่เก็บ: ไม่มี IP บัญชี หรือ install_id ดิบ |
| เปิดโดยไม่ยินยอมได้ไหม | SDK ปิดเป็นค่าเริ่มต้น `track()` ไม่ทำอะไรจนกว่า `set_opt_in(True)` ปิดแล้วลบคิวและ install_id |
| เน็ตหลุดเป็นอย่างไร | SDK เก็บตัวนับไว้ในไฟล์ตั้งค่าในเครื่อง (สูงสุด 50 คู่เหตุการณ์–ค่า เกินจากนั้นทิ้ง) แล้วลองใหม่ภายหลัง ไม่ทำให้แอปค้างหรือ error |
| เพิ่มเหตุการณ์ใหม่ | ต้องแก้ทั้ง 3 ที่ (server, SDK, schema) และทบทวนตารางนี้ใหม่ก่อน merge |

ข้อความขอความยินยอมที่เสนอสำหรับ Forge / Runtime (ยังไม่ได้ทำปุ่มใน UI):

> ช่วยปรับปรุง BIOTENSOR: ส่งสถิติการใช้งานแบบไม่ระบุตัวตน เช่น เปิดแอป เริ่ม Train หรือรหัสข้อผิดพลาด ไม่มีภาพ ชื่อไฟล์ ชื่อคลาส หรือ Dataset ของคุณ เปลี่ยนได้ทุกเมื่อในการตั้งค่า

## 5. ยังไม่ได้ทำ

- ปุ่มเปิด/ปิดยินยอมใน Vision Forge และ Vision Runtime และการเรียก SDK จากแอป (เป็นงานของ BT-03/BT-04)
- เจ้าของโปรเจกต์ต้องรับรอง Privacy Review และข้อความยินยอมข้างต้น
