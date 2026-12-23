# Vision Forge — Core Development Backlog

**วันที่:** 2026-12-22 · ที่มา: [CORE_FUNCTION_AUDIT.md](CORE_FUNCTION_AUDIT.md)

**ลำดับ:** P0 = แก้ฟังก์ชันหลักที่เสีย / ตรรกะผิด / ทดสอบเส้นทางหลักไม่ได้ · P1 = ต่อเส้นทาง Evaluate → Export → Runtime · P2 = UX / Performance

## รายการ

| ID | Pri | Module | ปัญหา (Actual vs Expected) | Root cause | ผลต่อธุรกิจ | Dependencies | Action | Acceptance criteria | Status |
|---|---|---|---|---|---|---|---|---|---|
| B-00 | P0 | Annotation | วาด Polygon ใน Detection แล้วบันทึกไม่สำเร็จตลอด (คาดว่าบันทึกและใช้เป็นกรอบตอน Train) | `shapes.py` ยังเป็น boxes only หลัง `cf93650` | ผู้ใช้ Detection ใช้เครื่องมือที่หน้าจอเสนอไม่ได้ และงานค้างไม่ลงไฟล์ | — | ให้ Host รับ box + polygon ใน Detection | host / engine / E2E ตาม Audit | **DONE `0aa1794`** |
| B-01 | P0 | Training (test infra) | เทสต์ Host ที่ใช้ Engine จริง และ `pipeline.e2e.ts` ใช้ weights จาก Production Profile เมื่อไม่มีก็ FAIL หรือ skip | path ฝังใน `test_training.py:28`, `pipeline.e2e.ts:16` และ `pretrained: true` | พิสูจน์ Train → Evaluate → Export ผ่าน UI จริงไม่ได้โดยไม่ละเมิดกฎ | **การตัดสินใจของเจ้าของ:** (ก) อนุมัติดาวน์โหลด public weights ที่ pin sha256 (`engine/devtools/fetch_weights.py`) ไปโฟลเดอร์ทดสอบ หรือ (ข) ใช้ `pretrained: false` ในเทสต์ | ให้เทสต์อ่าน weights จาก env ทดสอบ (เช่น `BT_TEST_WEIGHTS_DIR`) ไม่อ่าน APPDATA และเพิ่มเส้นทาง `pretrained: false` ที่ไม่ต้องดาวน์โหลด | เทสต์ที่ใช้ Engine จริงรันได้โดยไม่แตะ `%APPDATA%` · `pipeline.e2e.ts` ผ่านในแอปจริง | **DONE** (เจ้าของเลือก (ก) ดาวน์โหลด · host 495 passed · pipeline E2E ผ่าน) |
| B-02 | P0 | Training / Evaluation | ยังไม่มี E2E ของ Detection / Segmentation: Train → Evaluate → Export → Test รูป | `pipeline.e2e.ts` ทำแค่ Classification | ทดสอบเส้นทางหลักของ 2 ใน 3 task ในแอปจริงไม่ได้ | B-01 | เพิ่ม E2E Detection (box + polygon) บนรูปสังเคราะห์ | Train จบ, มี metric ใน DB, Export native ผ่านการตรวจ, Test รูปได้กรอบ | **DONE (Detection)** `pipeline-detection.e2e.ts` · Segmentation แยกเป็น B-11 |
| B-03 | P1 | Export / Runtime | ผล Export ของ Forge เปิดใน Vision Runtime ไม่ได้ | Forge UI export เฉพาะ native · Runtime loader ไม่มี native (`loader.py:30`) · engine มี `convert` ONNX / OpenVINO แต่ Host ไม่เรียก | เส้นทาง Forge → Runtime ตาม Blueprint ข้อ 6.3 ยังไม่ครบ | — | เพิ่ม `export.run {format:onnx}` ใน Host โดยใช้ `engine convert` / `package` เดิม และปุ่มใน ExportView ภายใต้สิทธิ์ `forge.export.onnx` | Export ONNX จาก UI → Runtime `run` ได้ผลตรงกับ native ภายในค่าที่ engine ตรวจ | TODO (ต้องอนุมัติ: เพิ่มความสามารถใหม่) |
| B-04 | P1 | Dataset | Analysis / Freeze / Versions / Export Dataset ของ Detection / Segmentation ได้ผลว่าง · UI ไม่ Train จาก Version | `_labels()` อ่านเฉพาะ `kind='label'` · TrainingView ไม่ส่ง `version_id` | Dataset Versioning ใช้ได้แค่ Classification | — | ทำให้ analysis / freeze อ่าน shapes ด้วย หรือซ่อนฟังก์ชันเหล่านี้ใน Det / Seg พร้อมข้อความ | ไม่มีปุ่มที่ให้ผลว่างโดยไม่บอกเหตุผล | DONE (2026-12-24: Analysis นับวัตถุ / ขนาด / Annotation ผิด, Version เก็บ shapes + สำเนา Mask, Export COCO, Train จาก Version ใน UI · E2E ในแอปจริง 3 task ผ่าน) |
| B-05 | P1 | Training UX | Error 2202 แสดงข้อความผิดหรือกว้างเกินไป: บอก "ต้องมี 2 Class" ใน Det / Seg ที่ต้องการแค่ 1, `pretrained_missing` / `split` / `version` / `not_resumable` เป็นข้อความทั่วไป, ข้อความ "Detection กำลังพัฒนา" ล้าสมัย | `work.ts:233-249` | ผู้ใช้ไม่รู้ว่าต้องแก้อะไร | — | ทำข้อความตาม `reason` ของ Host | unit test ครบทุก reason | **DONE `84ad891`** (กฎจำนวน Class ถูกอยู่แล้ว แก้ข้อความ + ส่ง task / min_classes จาก Host · `pretrained_missing` ไม่แสดงเป็น "ไม่ได้ติดตั้ง AI Engine" อีก) |
| B-06 | P1 | Core | `project.open` ล้มด้วย `PermissionError` (BT-ENG-9000) เมื่อเปิดซ้ำเร็วหลังปิด / เปิดแอปใหม่ | Windows ไม่ยอมแทนที่ / ลบไฟล์ที่โปรแกรมอื่นเปิดค้างอยู่ (Antivirus / Backup / Sync เปิดไฟล์ที่เพิ่งเขียนชั่วครู่): (1) License client เขียน `license.dat` ใหม่ทุกครั้งที่ตรวจสิทธิ์ (รวมใน `project.open`) และ `os.replace` ล้มทันที → PermissionError หลุดเป็น 9000 · (2) ลบ `project.lock` ตอนปิดไม่ได้ → เปิดซ้ำได้ "เปิดอยู่อีกหน้าต่าง" · (3) lock ค้างของโปรแกรมที่จบไปแล้วลบไม่ได้ → เปิดแบบอ่านอย่างเดียวโดยไม่บอกเหตุ | ผู้ใช้เห็น error ทั่วไป ต้องลองใหม่ | — | รอไฟล์ว่างแบบมีขอบเขต 2 วินาที (เฉพาะ Windows sharing violation) · เกินแล้วแจ้งชัด BT-ENG-1005 / 2010 `file_busy` · `rpc_crash` บอกตำแหน่ง (ไฟล์:บรรทัด) | ทำซ้ำได้ในแอปจริงก่อนแก้ (BT-ENG-9000) · หลังแก้ E2E `project-reopen` 7/7 ผ่าน | DONE (ดู commit B-06) |
| B-07 | P1 | Runtime (in-app) | ทดสอบโมเดล Segmentation ได้แค่กรอบ ไม่มี mask | `engine/cli.py:227-240` คืนแค่ box | ผลทดสอบ Segmentation ไม่ตรงกับงาน | — | คืน mask (RLE) และวาดใน ModelTests | ทดสอบรูปแล้วเห็น mask | **DONE `4a4cba1`** (mask จาก `pred_masks` ของโมเดล · แสดงทับรูปตรงตำแหน่ง · 10 สีต่อผลลัพธ์) |
| B-08 | P1 | License | บางฟีเจอร์ตรวจสิทธิ์แค่ใน UI หรือยังไม่ตรวจที่ใดเลย | Host ไม่ตรวจ `advanced_mode`, `compare_models`, `pdf_report`, `live_camera` | Lite อาจใช้ฟีเจอร์ Pro ผ่าน IPC ได้ | — | ตรวจที่ Host ด้วย `has()` | host tests ปฏิเสธเมื่อไม่มีสิทธิ์ | TODO (ต้องทบทวนกับ Security Gate) |
| B-09 | P2 | Core | งานเบื้องหลังไม่ถูกเก็บถาวร | ตาราง `job` ไม่ถูกใช้ | ประวัติงานหายเมื่อปิดแอป | — | ตัดสินใจว่าจะใช้หรือเอาออก | — | TODO |
| B-11 | P1 | Training / Runtime | ยังไม่มี E2E ของ Segmentation ในแอปจริง (polygon / brush → Train → Evaluate → Export → Test) | B-02 ทำเฉพาะ Detection | เส้นทางหลักของ Segmentation ยังไม่ได้พิสูจน์ใน UI | B-07 (Test รูปได้แค่กรอบ) | เพิ่ม E2E แบบเดียวกับ `pipeline-detection.e2e.ts` | Train จบ, Mask IoU ในหน้า Evaluation, Export ผ่าน, Test รูปได้ผล | **DONE (polygon)** `pipeline-segmentation.e2e.ts` · brush ยังไม่มี E2E |
| B-12 | P2 | Annotation UX | ปุ่ม "พอดีจอ" ตั้ง Zoom 100% = พอดีความกว้าง ในหน้าต่างเตี้ย ส่วนล่างของรูปอยู่ใต้แถบสถานะ ต้องเลื่อนจอก่อนวาด | `ShapeEditor.tsx` "พอดีจอ" = `setZoom(1)` · `.shape__viewport` max-height 68vh | วาดส่วนล่างของรูปไม่สะดวก (พบระหว่าง B-02: คลิกตกที่แถบสถานะ) | — | ให้ "พอดีจอ" พอดีทั้งกว้างและสูง | รูปทั้งรูปอยู่ในจอหลังกดปุ่ม | DONE (2026-12-24: พอดีพื้นที่ระหว่างแถบเครื่องมือกับแถบสถานะ, คงสัดส่วน, ตามการย่อหน้าต่าง / เปลี่ยนรูป · E2E ในแอปจริง แนวนอน / แนวตั้ง / 6000×4000 / หน้าต่างเล็ก + กรอบที่วาดตรงพิกัดรูป ผ่าน) |
| B-13 | P2 | Annotation UX | ช่วงที่รูปใหม่กำลังโหลดกรอบ (หลังเปลี่ยนรูป) การวาดถูกละเว้นเงียบ ๆ | `commit` / `onDown` คืนค่าเมื่อ `!ready` (ออกแบบไว้ใน BUG-02 เพื่อไม่ให้บันทึกลงรูปผิด) | ผู้ใช้ที่วาดเร็วมากอาจไม่เห็นว่าเส้นแรกไม่ถูกรับ ไม่มีข้อมูลที่บันทึกแล้วหาย | — | แสดงสถานะ "กำลังโหลด" / cursor รอ | มีสัญญาณบนจอขณะยังวาดไม่ได้ | TODO |
| B-14 | P2 | Training / Setup | ถ้าไฟล์น้ำหนักตั้งต้นหายหลังติดตั้ง AI Engine แล้ว ไม่มีปุ่มในแอปให้ดาวน์โหลดใหม่ (หน้าหลักแสดงแค่ "ติดตั้งแล้ว") | `AiEngineSetup.tsx` ดาวน์โหลด weights เฉพาะตอนติดตั้งครั้งแรก | ผู้ใช้ Det / Seg (ทุกโมเดลใช้ backbone เดียวกัน) Train ไม่ได้และแก้เองไม่ได้ (พบระหว่าง B-05) | — | เพิ่มปุ่ม "ตรวจ / ดาวน์โหลดน้ำหนักใหม่" | ลบไฟล์แล้วกู้คืนได้จากในแอป | DONE (2026-12-24: การ์ดในหน้า Training บอกไฟล์ / ขนาด / แหล่ง, ดาวน์โหลดเมื่อผู้ใช้กดเท่านั้น จากรายการ pin เดิมของ installer, SHA-256 ก่อนใช้ · E2E ในแอปจริง: หาย / เสีย / มีครบ ผ่าน (ไม่ดาวน์โหลดจริงในเทสต์) · การดาวน์โหลดจริงทดสอบด้วย fetcher จำลองใน host) |
| B-10 | P2 | Evaluation | ไม่มี Dice, Detection ไม่มี confusion matrix | ยังไม่ทำ | รายงานไม่ครบตามที่ขอ | — | เพิ่มใน `metrics.py` | — | TODO |
| BUG-02 | — | Annotation | Auto Save / Close Guard | — | — | — | Automated PASSED · Human QA เลื่อนโดยเจ้าของ · P1 Crash-Safe Recovery ยังไม่ทำ | เจ้าของยอมรับงาน | **TESTING / MONITORED** |

## Quick wins

- ~~B-05 (ข้อความ 2202)~~ เสร็จ `84ad891`
- ~~B-06 (เปิด Project ซ้ำเร็วแล้วล้ม)~~ เสร็จ

## Blockers

- B-03 เป็นความสามารถใหม่ใน UI ต้องอนุมัติ
- Security Gate ยัง BLOCKED

## งาน P0 ถัดไปที่แนะนำ

ไม่มี P0 เหลือ · Classification / Detection / Segmentation ผ่าน E2E ในแอปจริงครบวงจร (B-02, B-11) · B-06, B-04, B-14, B-12 เสร็จ · แนะนำ B-13 · B-03 ต้องอนุมัติ
