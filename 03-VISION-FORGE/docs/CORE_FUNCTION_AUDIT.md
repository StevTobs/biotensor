# Vision Forge — Core Function Audit (Phase 0)

**วันที่:** 2026-12-22 · **Commit ที่ตรวจ:** `f92395d` + fix `0aa1794` · **ผู้ตรวจ:** AI agent (Claude Code) · Backlog: [CORE_DEVELOPMENT_BACKLOG.md](CORE_DEVELOPMENT_BACKLOG.md)

เส้นทางเป้าหมาย: **Create Project → Import Dataset → Annotate → Train → Evaluate → Export → Inference**

## วิธีตรวจและหลักฐาน

สถานะอิงผลที่รันจริงในรอบนี้ ไม่ได้อิงการอ่านโค้ดอย่างเดียว ข้อที่มีแค่หลักฐานจากโค้ดระบุว่า "code"

| ชุดทดสอบ | ผล | หลักฐาน (ไม่เข้า git) |
|---|---|---|
| Host pytest (ทั้งชุด, APPDATA ว่าง) | 488 passed · **5 failed** · 2 skipped | `qa-runs/core-audit-20261222/host-pytest.log` |
| Engine pytest (ทั้งชุด, `pretrained: false`, CPU + CUDA) | 149 passed · 3 skipped | `qa-runs/core-audit-20261222/engine-pytest.log` |
| Desktop unit (รอบ BUG-02 บนสำเนาที่ตรงกับ HEAD) | 476/476 | `qa-runs/bug02/OVERNIGHT-20261222/results/vitest.log` |
| Electron E2E ในแอปจริง (Profile / License Server ทดสอบ) | annotation-shapes PASS (รวม polygon ใน Detection หลังแก้) · Close Guard / UX / Stabilize / HD-02 3 รอบต่อ spec | `qa-runs/core-audit-20261222/fix1-detection-polygon/`, `qa-runs/bug02/OVERNIGHT-20261222/runs/` |

- **Host 5 failed** ทั้งหมดเป็นเทสต์ที่ใช้ AI Engine จริงและตั้ง `pretrained: true` แต่หา pretrained weights ไม่เจอ เพราะรอบนี้ชี้ APPDATA ไปโฟลเดอร์ว่าง (ตามกฎห้ามใช้ Production Weights):
  - `test_autolabel`, `test_training_shapes` ×3, `test_workflow`
  - เทสต์เหล่านี้อ่าน weights จาก Production Profile `%APPDATA%\BIOTENSOR Vision Forge\weights` (`host/tests/test_training.py:28`)
  - `pipeline.e2e.ts` ก็อ่านจากที่เดียวกัน (บรรทัด 16)
  - ไม่ใช่ product defect แต่ **การพิสูจน์ Training ผ่าน Host และ UI จริงยังทำไม่ได้** ถ้าไม่มีแหล่ง weights สำหรับทดสอบ (ดู B-01)
- **Engine** train ของจริงขนาดเล็ก (synthetic, `pretrained: false`) ครบ 3 task ทั้ง CPU และ CUDA แล้ว export / reload ผ่าน:
  - `test_forge_trained_model_exports_and_reloads[task × device]`
  - `test_train_then_resume_on_cpu`
  - กรณี OOM / RAM เต็ม / ไฟดับแล้ว resume (`test_failure_scenarios.py`)
- Desktop unit เป็นผลของรอบ BUG-02 (โค้ด renderer ไม่เปลี่ยนหลังจากนั้น)

## Functional Status Matrix

| Module | Function | Status | Evidence | หมายเหตุ / ช่องว่าง |
|---|---|---|---|---|
| Core | Create / Open / Close / Recent / Settings | WORKING | host tests · E2E สร้างและเปิด Project ซ้ำในแอปจริงทุกรอบ BUG-02 | B-06 แก้แล้ว: เปิดซ้ำทันทีหลังปิด / เปิดแอปใหม่ / ไฟล์ถูกโปรแกรมอื่นเปิดค้าง ผ่าน E2E `project-reopen` |
| Core | Project lock / migration / crash cleanup | WORKING (host) | test_project_open / migration / recovery | มีแค่ schema v1 ยังไม่เคยมี migration จริง |
| Core | Backup / Import Project (zip) | WORKING (host) | test_backup / test_project_import | ไม่มี E2E |
| Core | Job persistence | NOT IMPLEMENTED | code: ตาราง `job` ไม่ถูกใช้ งานอยู่ใน RAM (`jobs.py`) | ปิดแอประหว่างงาน งานหายจากรายการ (Training ถูก mark failed ตอนเปิด) |
| Dataset | Import รูป / โฟลเดอร์ / วิดีโอ, ซ้ำ, ไฟล์เสีย | WORKING | host tests · E2E import ในแอปจริง | |
| Dataset | Class CRUD, Stats, Split 70/15/15 | WORKING | host tests | |
| Dataset | Import Annotation (YOLO / COCO / VOC / ImageFolder) | WORKING (host) | test_dataset_tools | |
| Dataset | Analysis / Versions (freeze) / Export Dataset | WORKING | host tests · E2E `dataset-manage` ในแอปจริง 3 task (B-04) | Det / Seg Export เป็น COCO · ยังไม่มีการลบเวอร์ชัน |
| Dataset | ตรวจไฟล์รูปที่หายจากดิสก์ | PARTIAL | code | เจอเฉพาะตอนเปิดรูปหรือรัน Quality |
| Annotation | Classification label | WORKING (host + unit) | host tests · desktop unit | E2E (`pipeline.e2e.ts`) ต้องใช้ weights |
| Annotation | Detection box: สร้าง / แก้ / ลบ / undo / redo / copy | WORKING | E2E annotation-shapes (SQLite ตรงกับจอ) | |
| Annotation | Detection polygon | **BROKEN → FIXED `0aa1794`** | host test (FAIL บนโค้ดเดิม) · E2E: บันทึกแล้ว, อยู่ใน project.db, เปลี่ยนรูปแล้วไม่หาย | UI ให้วาดตั้งแต่ `cf93650` แต่ Host ปฏิเสธทุกครั้ง (BUG-01) |
| Annotation | Segmentation polygon / mask / brush / Smart Select | WORKING (polygon ในแอปจริง) · Smart Select E2E | E2E `pipeline-segmentation` (40 polygon ลง project.db ตรงกับที่วาด) · host test_shapes | ไม่มี E2E ของ brush |
| Annotation | Auto Save / Close Guard (BUG-02) | WORKING (automated) | unit + E2E 3 รอบต่อ spec | Human QA เลื่อนโดยเจ้าของ · crash ระหว่างแก้ยังหายได้ (P1) |
| Annotation | Auto Label / Segment Assist | PARTIAL | host tests (ที่ไม่ต้องใช้ weights) | เทสต์ที่ใช้โมเดลจริงต้องใช้ weights |
| Training | Engine train 3 task + resume + OOM / RAM / ไฟดับ | WORKING (engine, real, tiny, synthetic) | engine pytest | ใช้ `pretrained: false` |
| Training | Host + UI start / stop / queue / progress / artifacts / registration | WORKING (Classification ในแอปจริง) · Det / Seg ผ่าน Host จริง | หลัง B-01: host pytest 495 passed (train / export / predict จริงครบ 3 task, test weights) · `pipeline.e2e.ts` ผ่านในแอปจริง (GPU, 4.2 นาที) | Detection / Segmentation: E2E ในแอปจริงผ่าน (B-02, B-11) · ข้อความ 2202 แก้แล้ว (B-05) |
| Evaluation | Cls: Accuracy / P / R / F1 / Confusion · Det / Seg: mAP / P / R / F1 / IoU | WORKING (Cls / Det / Seg ในแอปจริง) | engine metric tests · `pipeline.e2e.ts` หน้า Evaluation | ไม่มี Dice · Det ไม่มี confusion matrix |
| Export | Native (safetensors) + ตรวจผลก่อน / หลัง + reload | WORKING (engine) | test_native_export S01–S22 | Host / UI export เฉพาะ native |
| Export | ONNX / OpenVINO / TFLite / TensorRT / Hailo | PARTIAL | code: มีใน engine `convert` / `package` แต่ Host / UI ไม่เรียก | |
| Runtime | ทดสอบรูป / วิดีโอ / กล้องใน Forge | WORKING (รูป: Cls / Det / Seg ในแอปจริง) · วิดีโอ / กล้อง PARTIAL | E2E pipeline / pipeline-detection / pipeline-segmentation · Seg คืน mask จากโมเดลและแสดงทับรูป (B-07) | วิดีโอ / กล้องของ Seg ยังไม่แสดง mask |
| Runtime | Forge → Vision Runtime | BROKEN (ไม่เชื่อมกัน) | code `runtime/loader.py:30` | Runtime โหลด onnx / openvino / … ได้ แต่ Forge ส่งออกได้แค่ native (B-03) |
| Workflow | Validate / Save / Version / Run / Preview | PARTIAL | host tests ผ่าน ยกเว้นตัวที่ใช้โมเดลจริง (weights) | |
| License | Gating ราย Feature | PARTIAL | host tests | `advanced_mode`, `compare_models`, `pdf_report`, `live_camera` ตรวจแค่ใน UI · `dataset.versioning` / `quality_analysis` / `export.onnx…` ยังไม่ถูกตรวจที่ใด |

## อัปเดตหลัง B-01 (2026-12-22)

- Pretrained weights สำหรับทดสอบอยู่ที่ `qa-runs/test-weights/` (ดาวน์โหลดด้วย `engine/devtools/fetch_weights.py`, ตรวจ SHA-256 ตาม `weights.json`, เจ้าของอนุมัติ) และส่งให้เทสต์ผ่าน `BT_TEST_WEIGHTS_DIR`
- เทสต์ไม่อ่าน `%APPDATA%` อีก ถ้าไม่ตั้ง env เทสต์ที่ใช้ Engine จริงจะ skip (6 ตัว) แทน fail
- หลักฐาน: `qa-runs/core-audit-20261222/b01/host-*.log` และ `runs/pipeline-r1/evidence/` (log + 7 ภาพ) · ระหว่างรัน Profile จริงไม่มีไฟล์ถูกเขียน (0 ไฟล์ใน 40 นาที)

## อัปเดตหลัง B-02 (2026-12-23)

Detection ครบวงจรผ่าน Electron UI จริง (`desktop/tests/e2e/pipeline-detection.e2e.ts`, รอบที่ 3 PASS 1.7 นาที, GPU):

- สร้าง Project Detection → นำเข้า 20 รูปสังเคราะห์ (ตัวอย่าง ไม่ใช่ข้อมูลจริง) → วาดด้วยเมาส์ 10 กรอบ + 10 Polygon
- `project.db` ตรงกับที่วาด (คลาดเคลื่อน ≤ 4 px) และกลับมาครบหลังปิด / เปิด Editor
- `runs/1/manifest.json` มีทุกรูป: Polygon ส่งเป็นจุด และกรอบล้อมรอบตรงกับวัตถุ (Engine Train Polygon เป็นกรอบนั้น: engine test `test_detection_trains_a_polygon_as_its_bounding_box`) · `fasterrcnn_mobilenet_v3_large_fpn`, pretrained จาก test weights · split 14 / 3 / 3
- Train จบ (`training_run` completed, best.pt / last.pt / evaluation.json) · หน้า Evaluation แสดง mAP และผลราย Class · `evaluation.json` นับวัตถุ Test = 3
- Export native ผ่านการตรวจก่อน / หลัง · `native.json` task detection, class `part`
- ทดสอบรูปใหม่ด้วยโมเดลที่ Export: ได้ `part 76.7%` กรอบ IoU 0.81 กับวัตถุจริง และวาดกรอบบนรูป
- ตัวเลข mAP บนรูปสังเคราะห์ 3 รูปไม่ใช่หลักฐานความแม่นยำกับข้อมูลจริง
- Profile จริงไม่มีไฟล์ถูกเขียนระหว่างรัน · ไม่มีโปรเซสค้าง
- รอบ 1–2 ล้มจากเทสต์เอง ไม่ใช่โปรแกรม (วาดก่อน Editor พร้อม / คลิกตกที่แถบสถานะเพราะรูปที่ Zoom 100% สูงเกินหน้าต่าง) แก้เทสต์ให้รอสัญญาณพร้อมและตรวจว่าทุกจุดอยู่บนรูป · ข้อสังเกต UX บันทึกเป็น B-12 / B-13
- หลักฐาน: `qa-runs/core-audit-20261222/runs/pipeline-detection-r1..r3/`, `runs/diag-detection-r1..r3/`

## อัปเดตหลัง B-05 / B-07 / B-11 (2026-12-23)

- **B-05** (`84ad891`): กฎจำนวน Class ถูกแล้วทั้ง 3 ชั้น (Cls ≥ 2, Det / Seg ≥ 1 ตรงกับ Engine) แต่ข้อความผิด · Host ส่ง `task`, `min_classes`, `found` ไปกับ 2202 · UI แยกข้อความตาม task และ reason (`classes`, `per_class`, `split`, `version`, `not_resumable`) · 2201 `pretrained_missing` ไม่แสดงเป็น "ไม่ได้ติดตั้ง AI Engine" · เทสต์ host 0 / 1 / 2 Class ทุก task + renderer
- **B-07** (`4a4cba1`): `predict` คืน mask ของแต่ละวัตถุจาก `pred_masks` ของโมเดล (ไม่สร้างจากกรอบ) · Host ส่งต่อไม่แก้ · UI วาด mask ทับรูปใน picture-pixel space เดียวกับกรอบ · 10 สีต่อผลลัพธ์ (เดิม 6 สี ผลลัพธ์ที่ 1 และ 7 สีซ้ำกันจนแยกไม่ได้: พบใน E2E รอบ 2)
- **B-11** (`desktop/tests/e2e/pipeline-segmentation.e2e.ts`, รอบ 4 PASS 1.6 นาที, GPU):
  - วาด Polygon ด้วยเมาส์ 40 รูป (สามเหลี่ยม 2 ชิ้นต่อรูป, รูปสังเคราะห์) ลง project.db ตรงกับที่วาด และกลับมาหลังเปิด Editor ใหม่
  - Manifest มีทุก Polygon · `maskrcnn_mobilenet_v3_large_fpn` pretrained · Train จบ · Evaluation แสดง Mask IoU (`iou_kind: mask`)
  - Export native ผ่านการตรวจ · ทดสอบรูปใหม่ที่มี 2 วัตถุ: 2 ผลลัพธ์ (98.5%, 97.6%) พร้อม mask ของโมเดล
  - mask บนจอตรงกับผลของ Engine (รัน `predict` เดียวกันแยกต่างหาก) 100% ทุก pixel · mask เทียบวัตถุจริง IoU 0.92 / 0.89 · เต็มกรอบเพียง ~47% (เป็นรูปสามเหลี่ยม ไม่ใช่กรอบ)
  - ปรับขนาดหน้าต่างและ Zoom 150%: mask ยังทับรูปตรงพิกัดเดิม
  - ตัวเลขบนรูปสังเคราะห์ไม่ใช่หลักฐานความแม่นยำกับข้อมูลจริง · Profile จริงไม่มีไฟล์ถูกเขียน
- รอบที่ล้ม:
  - รอบ 1: เทสต์เทียบสีแบบตรงตัว แต่ canvas → PNG เปลี่ยนสีไป 1 ระดับ (premultiplied alpha)
  - รอบ 2: สีซ้ำเมื่อผลลัพธ์เกิน 6 (แก้ในโปรแกรม) และโมเดลรอบนั้นให้ผลซ้ำหลายรายการ (Train บน GPU ให้ผลไม่เหมือนเดิมทุกครั้ง) → เทสต์เปลี่ยนไปเทียบจอกับผลของ Engine โดยตรง
  - รอบ 3: หน้าต่างแอปถูกเปลี่ยนไปหน้าหลักระหว่าง Train (ไม่พบโค้ดที่ทำเช่นนั้น คาดว่ามีการคลิกหน้าต่างทดสอบ) · ตอนนี้เทสต์เก็บ Profile ไว้เมื่อล้มเพื่อใช้ตรวจ
- หลักฐาน: `qa-runs/core-audit-20261222/runs/pipeline-segmentation-r1..r4/`

## อัปเดตหลัง B-06 (2026-12-23)

- **ทำซ้ำในแอปจริงก่อนแก้** (`desktop/tests/e2e/project-reopen.e2e.ts` รอบ 1, โค้ดเดิม):
  - ปิด / เปิดซ้ำทันที 10 ครั้งต่อ task ทั้ง 3 task, ปิดแอปแล้วเปิดใหม่ทันที 5 ครั้ง, เปิดซ้ำหลังบันทึก Annotation: ผ่าน (ไม่เกิดเองบนเครื่องนี้)
  - ให้อีกโปรเซสเปิด `license.dat` ค้าง 1 วินาที (เหมือน Antivirus / Backup) ระหว่างเปิด Project: ล้ม "เกิดข้อผิดพลาด (BT-ENG-9000)" และ host log `rpc_crash project.open PermissionError` ตรงกับเหตุการณ์เดิม (`stabilize-r1` 2026-12-22)
  - ให้อีกโปรเซสเปิด `project.lock` ค้างตอนปิด: เปิดซ้ำไม่ได้
- **หลักฐานต้นเหตุจากเหตุการณ์เดิม**: โฟลเดอร์ `license` ถูกแก้เวลา 16:48:10.2958 ตรงกับเวลา crash (temp file ถูกสร้างแล้วลบ) แต่ `license.dat` ไม่เปลี่ยน และยังไม่มี `project.lock` → ล้มที่ `os.replace` ของ License store ก่อนถึงขั้นล็อก · ทดสอบกลไกด้วยสคริปต์: ผู้อ่านที่ไม่ให้ FILE_SHARE_DELETE ทำให้ replace = WinError 5, unlink = WinError 32
- **แก้ที่ต้นเหตุ**:
  - License client (`02-LICENSE-MANAGER/client-sdk` `store.py`): อ่าน / แทนที่ `license.dat` รอไฟล์ว่างได้นานสุด 2 วินาที เฉพาะ Windows sharing violation (5 / 32 / EACCES ของ open) · เกินแล้วยก `StoreBusyError` ไฟล์เดิมไม่ถูกแตะ · การตรวจสิทธิ์ไม่เปลี่ยน
  - Host: `StoreBusyError` → BT-ENG-1005 (ข้อความ "ถูกโปรแกรมอื่นเปิดค้าง รอสักครู่แล้วลองอีกครั้ง") · `project.lock` ลบแบบรอได้ 2 วินาที, lock เดิมของโปรแกรมเองที่ลบไม่ได้ถูกรับคืนเมื่อเปิดซ้ำ, ลบไม่ได้เกินเวลา → 2010 `file_busy` แทนการเปิดแบบอ่านอย่างเดียวเงียบ ๆ · `rpc_crash` บันทึก `where` (ไฟล์:บรรทัด:ฟังก์ชัน ไม่มีข้อความ / path)
- **หลังแก้**: E2E รอบ 3 ผ่าน 7/7 (2.4 นาที): 3 task × 10 ครั้ง, เปิดแอปใหม่ 5 ครั้ง, หลังบันทึก Annotation (กรอบครบทุกรูป), หลัง Train / Export, ปิดระหว่าง Train (Engine หยุดและเก็บโมเดลดีสุด `stopped_by_user`, ไม่มีโปรเซส Train ค้าง, สถานะไม่เปลี่ยนหลังเปิดใหม่), `license.dat` ค้าง 1 วินาที (เปิดได้), ค้าง 8 วินาที (ข้อความชัด แล้วเปิดได้เมื่อว่าง), `project.lock` ค้างตอนปิด (เปิดได้) · ทุก Project `integrity_check` ok · ไม่มี `rpc_crash` · Profile จริงไม่มีไฟล์ถูกเขียน
- รอบ 2 ล้ม 1 เทสต์จากความคาดหวังผิดของเทสต์: ปิดระหว่าง Train ได้สถานะ `completed` ซึ่งเป็นการออกแบบของ Engine (STOP หลัง epoch แรกเก็บโมเดลดีสุด) ไม่ใช่ defect · รอบ 1 เทสต์ Train ล้มเพราะ early stop จบก่อนปิด (เพิ่ม `patience`)
- ข้อสังเกต: รอบ 1 เทสต์ `project.lock` พบหน้าต่างอยู่ที่หน้า Evaluation โดยไม่มีโค้ดใดพาไป (คล้ายรอบ 3 ของ B-11) รอบ 2–3 ไม่เกิด ยังไม่ทราบสาเหตุ
- หลักฐาน: `qa-runs/core-audit-20261222/runs/project-reopen-r1..r3/`, `runs/b06-repro/`

## อัปเดตหลัง B-04 (2026-12-24)

- **ปัญหาเดิม**: Analysis / Freeze / Export อ่านเฉพาะป้าย Classification · Det / Seg ได้ผลว่าง และ Freeze ล้มด้วยข้อความ "ไม่พบไฟล์รูปภาพ" (2107) ที่ผิด · Train จากเวอร์ชันของ Det / Seg ใช้การแบ่งชุดของเวอร์ชันแต่ใช้ shapes ปัจจุบัน (เวอร์ชันไม่คงที่) · Mask ที่ไม่ถูกอ้างอิงถูกลบ เวอร์ชันจึงอ้างไฟล์ที่หายได้ · UI ไม่มีทางเลือก Train จากเวอร์ชัน
- **แก้** (`host/dataset_tools.py`, `training.py`, `DatasetTools.tsx`, `TrainingView.tsx`):
  - Analysis ของ Det / Seg นับวัตถุต่อ Class (และจำนวนรูป), รูปที่ยังไม่วาด, ขนาดกรอบ, จุดต่อ Polygon, Annotation ผิด (เล็กเกิน เลยขอบ Polygon ไม่มีพื้นที่ Mask หาย ซ้อนกัน), ข้อเสนอโมเดลที่ยังไม่ตรวจ / ถูกปฏิเสธ (ไม่นับ) และ Train / Val / Test ที่จะได้ · ปุ่ม "คำนวณใหม่"
  - Version ของ Det / Seg เก็บ shapes ทุกชิ้น (ชื่อ Class + geometry) และคัดลอก Mask ไป `versions/<id>-masks/` พร้อม SHA-256 · เขียน snapshot แบบ atomic · ล้มกลางทาง = ไม่เหลือแถว / ไฟล์ครึ่ง ๆ · ไม่มีอะไรวาด = 2202 `nothing_annotated` ข้อความตาม task
  - Export ของ Det / Seg เป็น COCO (รูปแบบที่ระบบนำเข้าได้อยู่แล้ว): `images/<ชุด>/`, `annotations/instances_<ชุด>.json`, Class id ตามลำดับ Project, Polygon, Mask เป็น RLE แบบ column-major, `dataset.json` บอกสิ่งที่ไม่รวม · Classification คง ImageFolder
  - Train จากเวอร์ชันใช้ shapes ของเวอร์ชัน (เวอร์ชันก่อน B-04 ที่ไม่มี shapes ใช้ shapes ปัจจุบันเหมือนเดิม) · หน้า Training มีตัวเลือก "ข้อมูลที่ใช้ Train"
- **ทดสอบ**: host 10 เทสต์ใหม่ (`test_dataset_tools_shapes.py`) + ชุดเต็ม 514 ผ่าน · renderer 5 เทสต์ใหม่ ชุดเต็มผ่าน · E2E `dataset-manage` ในแอปจริง (วาดด้วยเมาส์ รวมพู่กัน Mask, คำนวณใหม่, บันทึกเวอร์ชัน, Export ตรวจไฟล์บนดิสก์เทียบกับที่วาด, Det เริ่ม Train จากเวอร์ชันผ่าน UI แล้วตรวจ manifest) รอบ 3–4 ผ่าน 3/3 · รอบ 1–2 ล้มจากเทสต์เอง (การเลือกหลายรูปด้วยคีย์บอร์ด, manifest ไม่มี `image_id`)
- ข้อจำกัด: ยังไม่มีการลบเวอร์ชัน (ไฟล์ Mask ของเวอร์ชันจึงอยู่ถาวร) · หน้า Dataset ไม่คำนวณใหม่เองหลังติดป้าย (ต้องกดปุ่ม; หน้า `DatasetView.tsx` มีงานค้างของ Agent อื่น)
- หลักฐาน: `qa-runs/core-audit-20261222/runs/dataset-manage-r1..r4/`

## อัปเดตหลัง B-14 (2026-12-24)

- **ปัญหาเดิม**: ไฟล์น้ำหนักตั้งต้นที่หาย / เสียหลังติดตั้ง AI Engine กู้ในแอปไม่ได้ ต้องติดตั้ง AI Engine ใหม่ทั้งชุด (~2.5 GB) · ไฟล์เสียที่ขนาดถูกผ่านการตรวจของรายการโมเดล แล้วไปล้มตอน Train (3005)
- **แหล่งดาวน์โหลด**: ใช้เส้นทางที่อนุมัติอยู่แล้วของการติดตั้ง AI Engine (BT-06.03.04): รายการ `weights.json` ใน installer (ไฟล์, URL, ขนาด, SHA-256), host ถูก pin เป็น `download.pytorch.org`, เขียน `.part` แล้ว replace หลังตรวจ SHA-256 · ไม่เพิ่มแหล่งใหม่
- **แก้**: Host `ai.weights` (สถานะต่อไฟล์: ok / missing / wrong_size / corrupt เมื่อ verify) และ `ai.repairWeights` (เฉพาะเมื่อผู้ใช้กด: ดาวน์โหลดเฉพาะไฟล์ที่ไม่ผ่าน, ไฟล์ดีไม่ถูกเขียนทับ, ไม่ซ้อนกับการติดตั้ง / Train / ซ่อมอีกงาน, ตรวจพื้นที่ดิสก์, ยกเลิกได้, เน็ตหลุดไม่มีไฟล์ค้างและไฟล์เดิมไม่ถูกแตะ, ชื่อไฟล์ใน manifest ต้องเป็นชื่อธรรมดาเท่านั้น) แล้วให้ Training ตรวจโมเดลใหม่ · Renderer การ์ดในหน้า Training (ไฟล์ ขนาด แหล่ง ปุ่ม ความคืบหน้า ยกเลิก ข้อความเมื่อทำไม่ได้) แสดงเมื่อโมเดลของ task ไม่มีน้ำหนัก หรือ Engine ปฏิเสธ (3004 / 3005 → ตรวจ SHA-256) · renderer ส่งได้เฉพาะ `verify` เลือก URL / ไฟล์ไม่ได้ · dev build ส่ง `weights.json` ของ engine ให้ host (ไฟล์เดียวกับ installer)
- **ทดสอบ**: host 13 เทสต์ใหม่ (หาย, ขนาดผิด, เสีย, ไฟล์ดีไม่ถูกดาวน์โหลดซ้ำ, ไฟล์ดาวน์โหลดเสียไม่แทนไฟล์เดิม, เน็ตหลุด, ยกเลิก, ซ้อนงาน, ไม่มี pin / พื้นที่, path traversal 5 แบบ) · ชุดเต็ม 527 ผ่าน · renderer 7 + 1 เทสต์ใหม่ ชุดเต็ม 501 ผ่าน · E2E `weights-recovery` ในแอปจริง (ไฟล์หาย → การ์ดถูกต้องและไม่มีการดาวน์โหลดเอง, ไฟล์เสียขนาดถูก → Engine จริงปฏิเสธ 3005 → การ์ดแสดง "ไฟล์เสีย" และไฟล์ไม่ถูกแตะ, ไฟล์ครบ → ไม่มีการ์ด ซ่อมแล้วไม่ดาวน์โหลด / ไม่เขียนทับ) รอบ 2–3 ผ่าน 3/3 · รอบ 1 ล้มจากเทสต์ส่งพารามิเตอร์ไม่ครบ
- **ยังไม่ได้ตรวจในแอปจริง**: การดาวน์โหลดผ่านอินเทอร์เน็ตจริง (นโยบาย: ไม่ดาวน์โหลดในเทสต์อัตโนมัติ) · ซ่อมด้วย Offline Pack ผ่าน UI (host รองรับ, UI ยังไม่มีปุ่ม) · น้ำหนัก COCO ของ Auto Label อยู่นอกขอบเขต (ดาวน์โหลดเมื่อใช้ครั้งแรกอยู่แล้ว)
- หลักฐาน: `qa-runs/core-audit-20261222/runs/weights-recovery-r1..r3/`

## อัปเดตหลัง B-12 / B-13 (2026-12-24)

- **B-12 พอดีจอ** (`4cfbe0a`): เดิมตั้งซูม 100% ของความกว้าง รูปแนวตั้ง / หน้าต่างเตี้ยถูกแถบสถานะบัง · ตอนนี้พอดีพื้นที่ระหว่างแถบเครื่องมือกับแถบสถานะ คงสัดส่วน และตามการย่อหน้าต่าง / เปลี่ยนรูป จนกว่าผู้ใช้ซูมเอง · E2E `annotation-fit` ในแอปจริงผ่าน (แนวนอน, แนวตั้ง, 6000×4000, หน้าต่างเล็ก, กรอบที่วาดตรงพิกัดรูป)
- **B-13 ระหว่างรูปกำลังโหลด**: ข้อความ "กำลังโหลดรูป…" + cursor รอบนรูป, ไม่แสดงกรอบ / Mask ของรูปก่อนหน้าทับรูปใหม่, ถ้าโหลดไม่ได้บอกว่าโหลดไม่ได้แทนการรอไม่จบ
- **ข้อบกพร่องที่พบระหว่าง B-13 (Data integrity)**: กรอบที่ลากค้างไว้ หรือกรอบ / Polygon ที่กำลังย้าย ตอนผู้ใช้เปลี่ยนรูปด้วยคีย์บอร์ด ถูกบันทึกลงรูปถัดไปเมื่อปล่อยเมาส์ (กรณีย้าย: ทับกรอบลำดับเดียวกันของรูปถัดไป) · แก้: ยกเลิก gesture ที่ค้างเมื่อเปลี่ยนรูป · ยืนยันในแอปจริง: รอบควบคุมกับโค้ดเดิม (r2) ล้มเพราะกรอบไปอยู่บนรูปที่ 2, โค้ดใหม่ผ่าน
- **ทดสอบ**: unit 4 เทสต์ใหม่ (3 ล้มกับโค้ดเดิม) · renderer ชุดเต็มผ่าน · E2E `annotation-loading-guard` (ลากค้างข้ามรูป, เปลี่ยนรูปเร็ว 3 ครั้งพร้อมลากทันที, วาดหลังโหลดเสร็จ ทุกกรอบอ่านกลับจาก host จริง)
- **ยังไม่ได้ตรวจ**: brush / eraser ที่ลากค้างข้ามรูป (ใช้กลไกเดียวกัน ครอบคลุมด้วยโค้ด ไม่มีเทสต์เฉพาะ)
- หลักฐาน: `qa-runs/core-audit-20261222/runs/annotation-fit-r1/`, `annotation-loading-guard-r1..r3/`

## อัปเดตหลัง B-15 Segmentation Mask ในวิดีโอ / กล้อง (2026-12-24)

- **ปัญหาเดิม**: B-07 แสดง Mask เฉพาะการทดสอบกับรูป · ทดสอบกับวิดีโอ Host ตัด `mask` ออกจากผลรายเฟรม · ตัวเล่นวิดีโอ, ตัวเล่นเฟรม และภาพจากกล้อง วาดแค่กรอบ (Engine คืน Mask ทั้งคำสั่ง `label` และ `predict` อยู่แล้ว)
- **แก้**: Host เก็บ Mask ของ Engine ให้ 10 วัตถุแรกต่อเฟรม (เท่าจำนวนสีที่แสดง, กรอบยังเก็บ 50) ไม่สร้าง Mask จากกรอบ · Renderer ใช้ `maskOverlay` ชุดเดียวกับ B-07 วาดบนเฟรมในพิกัดเฟรม (ไม่วาด Mask ที่ขนาดไม่ตรงเฟรม) กรอบสีเดียวกับ Mask ของมัน · กล้อง: วาด Mask ใต้กรอบบนภาพที่ถ่าย
- **ทดสอบ**: host 1 เทสต์ใหม่ (เก็บ Mask 10 แรก, ไม่เพิ่ม Mask ที่ Engine ไม่ได้ให้) · renderer 3 เทสต์ใหม่ · E2E `segmentation-video` ในแอปจริง (Train โมเดล Segmentation จริงในแอป → Export → วิดีโอ AVI: ทุก 10 เฟรม Mask บนจอ = Mask ในผลของงาน (agree 1.0) และ IoU กับสามเหลี่ยมที่เคลื่อนที่ 0.90–0.93 · WebM เล่นในแอป: Mask ตรงกับวิดีโอก่อน / หลังย่อหน้าต่าง · กล้องจำลองของ Chromium (ไฟล์ Y4M สังเคราะห์): 3 Mask บนภาพที่ถ่าย)
- **ยังไม่ได้ตรวจ**: กล้องจริง (เครื่องนี้ใช้กล้องจำลองเท่านั้น) · หน่วยความจำกับวิดีโอยาว / หลายวัตถุ (ผลวิดีโอเก็บ Mask ได้สูงสุด 300 เฟรม × 10 วัตถุ เป็น RLE ไม่ได้วัดจริง)
- **รอบ**: r1 ผ่าน · r2 ล้มที่เกณฑ์ของเทสต์เอง: โมเดลให้ Mask ซ้ำบางส่วนของวัตถุเดียวกัน (IoU 0.44 กับทั้งวัตถุ, r1 ได้ 0.52) ซึ่งแอปแสดงตามที่โมเดลให้ถูกต้องแล้ว · เกณฑ์เปลี่ยนเป็น "Mask ทุกอันอยู่บนวัตถุ > 80% ของพิกเซล (Mask จากกรอบได้ราว 50%)" + "เจอวัตถุทั้งสองด้วยรูปร่าง IoU > 0.5 อย่างน้อยครึ่งหนึ่งของเฟรม" · r3 ผ่าน (Mask บนวัตถุ 91–95%, IoU 0.89–0.93 ทุกเฟรม) · profile ของ r2 เก็บไว้ใน `runs/segmentation-video-r2/t/`
- หลักฐาน: `qa-runs/core-audit-20261222/runs/segmentation-video-r1..r3/`

## อัปเดตหลัง B-16 แปรง / ยางลบ Segmentation (2026-12-25)

- **ข้อบกพร่องที่ยืนยันแล้ว** (เทสต์ใหม่ 5 ใน 6 ล้มกับโค้ดก่อนแก้; E2E control ในแอปจริงล้ม):
  1. เปลี่ยนเครื่องมือด้วยคีย์ขณะกดเมาส์ค้าง: `onMove` / `onUp` ทำตามเครื่องมือใหม่ แปรง→กรอบ ได้กรอบสูง 0 ที่ถูกทิ้ง **เส้นแปรงหายทั้งเส้น** · แปรง→Polygon เส้นหาย
  2. ระบายลง bitmap ของ Mask ที่แสดงอยู่โดยตรง: เส้นที่ไม่ได้จบ (ข้อ 1) ค้างบนจอทั้งที่ไม่ได้บันทึก และจะถูกบันทึกไปกับเส้นถัดไปบน Mask เดียวกัน
  3. Ctrl+Z ขณะลากยางลบ ย้อนการลบครั้งก่อนกลับมา · Delete / Ctrl+V ขณะลาก เปลี่ยนรายการใต้เส้น
  4. Close Guard (BUG-02) ไม่นับเส้นแปรงที่กำลังลาก (นับแค่กรอบ / Polygon ที่ยังวาดไม่เสร็จ)
  5. เปลี่ยนรูประหว่างลาก: เส้นถูกทิ้ง (ตาม B-13) แต่ไม่มีข้อความบอก · `pointercancel` ไม่มีตัวจัดการ ระบายต่อหลังระบบยกเลิก
- **แก้** (`ShapeEditor.tsx`): การลากจำเครื่องมือตอนเริ่ม · เส้นระบายลงสำเนาของ Mask ที่เกี่ยวข้อง (`work`) แล้ว encode ตอนปล่อยเมาส์ (ภาพบนจอวาดจากสำเนาระหว่างลาก) · เริ่มเส้น = การแก้ไข (`editSeq`) คำตอบที่ขอก่อนเส้นจึงไม่ทับ และถ้ารายการเปลี่ยนใต้เส้นจะทิ้งเส้นพร้อมแจ้ง · คีย์ย้อน / ทำซ้ำ / วาง / ลบ / เลื่อน รอจนปล่อยเมาส์ · `stroking` อยู่ในชุดที่ Close Guard ถาม · `onPointerCancel` · ข้อความ "ไม่ได้บันทึกสิ่งที่ยังวาดค้างอยู่…" แยกจากข้อความผลที่มาช้า
- **คงพฤติกรรม B-13**: สิ่งที่ยังลากอยู่ตอนเปลี่ยนรูปไม่ลงรูปใด (รูปแรกไม่เปลี่ยน) เพิ่มแค่ข้อความแจ้ง
- **ทดสอบ**: renderer `brush-stroke-integrity.test.tsx` 6 เทสต์ · ทั้งชุด 518 ผ่าน · E2E `segmentation-brush` ในแอปจริง: แปรง, ยางลบ, ย้อน / ทำซ้ำ, เปลี่ยนเครื่องมือขณะลาก, Close Guard ถามขณะลาก ("กลับไปวาดต่อ" แล้วเส้นยังอยู่), แปรง / ยางลบ ขณะเปลี่ยนรูป, เปลี่ยนรูปเร็ว 3 ครั้ง + ลากทันที, ปิดแอป → `integrity_check` ok → เปิดใหม่ รายการทุกรูปเหมือนเดิม
- **รอบ**: r1 ล้มเพราะเทสต์ลากนอกส่วนที่เห็นของรูป (ซูม 100%) แก้เป็นกด "พอดีจอ" ก่อน · r2 ผ่าน · r3 control กับโค้ดก่อนแก้ ล้มตามคาด (เส้นหายทั้งเส้น)
- **ยังไม่ได้ตรวจ**: ปิด Editor ด้วยการเปลี่ยนหน้าในแอปขณะลาก (ใช้เมาส์ไม่ได้เพราะ pointer capture) · ปากกา / จอสัมผัส
- หลักฐาน: `qa-runs/core-audit-20261222/runs/segmentation-brush-r1..r3/`

## อัปเดตหลัง B-10 Dice / Confusion Matrix ของ Detection (2026-12-25)

- **Dice** (Segmentation): ระดับพิกเซลราย Class ทั้งชุด Test = 2Σ|P∩G| / (Σ|P| + Σ|G|) โดย P = Mask ที่ทาย (Confidence ≥ 0.5) รวมกันต่อรูป G = Mask จริงรวมกันต่อรูป · รูปที่ไม่มีทั้งสองไม่นับ · Class ที่ไม่มีพิกเซลเลย = ไม่มีค่า (null) ไม่ใช่ 0 · ค่ารวม = เฉลี่ย Class ที่มีวัตถุ (เหมือน mAP) · `matched_dice` = Dice ของวัตถุชุดเดียวกับ Mask IoU (2·IoU/(1+IoU) ต่อคู่)
- **Confusion Matrix ของ Detection / Segmentation**: (1) จับคู่ Class เดียวกันแบบเดียวกับที่นับ TP ราย Class (2) ที่เหลือจับคู่ต่าง Class ตาม IoU สูงสุดก่อน (3) วัตถุที่เหลือ = ไม่พบ ผลที่เหลือ = พื้นหลัง · IoU ≥ 0.5 (Mask IoU เมื่อเป็น Segmentation) Confidence ≥ 0.5 · ผลรวมแถว = จำนวนวัตถุ, แนวทแยง = TP, คอลัมน์ที่เหลือ = FP — ตรวจทุกครั้งในเทสต์ · ไม่ใช้ Matrix ของ Classification
- **แก้ `_match` เล็กน้อย**: แยกเป็น `_match_pairs` (คืนคู่ที่จับได้) ผลเดิมไม่เปลี่ยน · วนวัตถุเรียงตามลำดับ (เดิมวน set) เพื่อให้ผลเหมือนกันทุกครั้ง
- **ทดสอบ**: engine `test_metrics_b10.py` 8 เทสต์ (ครอบคลุม Mask ว่าง, หลายวัตถุ, Score ต่ำ, ทายซ้ำ, IoU ต่ำกว่าเกณฑ์, ต่าง Class, Mask กับกรอบให้ผลต่างกัน) · host 2 เทสต์ที่ใช้ Engine จริง · renderer `evaluation-b10.test.tsx` 4 เทสต์ · E2E ในแอปจริง: Segmentation Dice 95.9% (Mask IoU 92.2%) Matrix [[6,0],[0,0]] · Detection Matrix [[3,0],[0,0]] ตารางบนหน้าตรงกับ `evaluation.json` ทุกช่อง
- **ข้อจำกัด**: ข้อมูลทดสอบในแอปจริงมี 1 Class และโมเดลหาเจอทั้งหมด จึงยังไม่เห็นช่องต่าง Class / พื้นหลังในแอปจริง (ครอบคลุมด้วยเทสต์ engine) · ผล Train เก่าต้อง Train ใหม่จึงจะมีค่า
- หลักฐาน: `qa-runs/core-audit-20261222/runs/pipeline-segmentation-r11/`, `pipeline-detection-r11/`

## ตรวจ B-14 กับโค้ดดาวน์โหลดจริง (2026-12-25)

- เทสต์เดิมของ B-14 แทนตัวดาวน์โหลดด้วยฟังก์ชันปลอม จึงยังไม่ได้ทดสอบโค้ด HTTP จริง (`_fetch`, urllib)
- เพิ่ม `host/tests/test_weights_download_local.py`: เซิร์ฟเวอร์ HTTP บน 127.0.0.1 แทนโฮสต์ที่ปักไว้ (แทนค่า `WEIGHTS_HOST` ในเทสต์เท่านั้น ไม่ออกอินเทอร์เน็ต) ใช้ `_fetch` จริง: ดาวน์โหลดสำเร็จ · มีไฟล์ดีอยู่แล้ว (ไม่ส่งคำขอเลย) · การเชื่อมต่อขาดกลางทาง · ไฟล์เสีย / checksum ไม่ตรง (ไฟล์เดิมไม่ถูกแทน) · HTTP 404 · ยกเลิกกลางทาง · URL นอกโฮสต์ที่ปักไว้ (ปฏิเสธโดยไม่ส่งคำขอ)
- **ข้อบกพร่องที่พบ**: การเชื่อมต่อขาดกลางทางถูกรายงานเป็น "ไฟล์ไม่ตรง checksum ลองใหม่ภายหลัง" แทน "ตรวจการเชื่อมต่ออินเทอร์เน็ต" (ข้อมูลปลอดภัย: ไม่มีไฟล์ค้าง ไม่แทนไฟล์เดิม) · แก้ `_fetch`: ได้น้อยกว่า `Content-Length` ที่ประกาศ = ปัญหาเครือข่าย และ `http.client.HTTPException` นับเป็นเครือข่าย
- ผล: 7 เทสต์ใหม่ + 13 เทสต์เดิมผ่าน · ข้อสังเกตความปลอดภัย: urllib ตาม redirect ไปโฮสต์อื่นได้ แต่ไฟล์ต้องตรง SHA-256 ที่ปักไว้จึงจะถูกใช้ (ไม่ได้แก้)
- **ยังไม่ได้ตรวจ**: ดาวน์โหลดจริงจาก download.pytorch.org (ต้องอนุมัติ)

## ตรวจการปิดแอป (2026-12-25)

- ข้อสงสัย: ปิดแอปช้าเป็นบางครั้ง · ตรวจโค้ด: ตอนปิด Host ได้ EOF แล้วหยุดงาน Train / Export ที่ติดตามไว้และปิด Project (`__main__.py` `on_shutdown`) · thread ของงานเป็น daemon
- E2E ใหม่ `desktop/tests/e2e/app-shutdown.e2e.ts` ในแอปจริง: วัดเวลา `app.close()` แล้วรอจนไม่มีโปรเซส Host ของ Profile และโปรเซส Engine ของ Project เหลือ · `project.lock` ถูกลบ · `PRAGMA integrity_check` = ok
- ผล r3 (ผ่าน): ว่าง 231 / 238 / 217 ms · เปิด Project 276 ms · ขณะทดสอบกล้อง 395 ms · ขณะ Train 189 ms (เปิดใหม่แล้วรอบที่ถูกตัดเป็น `cancelled`) · หลังเปิดใหม่ 259 ms · **ไม่มีโปรเซสค้างทุกกรณี** · r2 (ก่อนแก้ setup เทสต์) เปิด Project 1191 ms
- r1 ล้มเพราะสมมติฐานของเทสต์ (venv `python.exe` บน Windows = 2 โปรเซส) · r2 ล้มเพราะเทสต์ไม่ได้คัดลอก weights ทดสอบ · ไม่ใช่ข้อบกพร่องของแอป
- **ทำซ้ำอาการปิดช้าไม่ได้** · ยังไม่ได้ทดสอบ: ปิดระหว่างติดตั้ง AI Engine (โปรเซส `uv` ไม่ถูกติดตาม — `PRIVATE_BETA_READINESS.md` I-4) และปิดด้วยปุ่ม X ของหน้าต่าง (เทสต์ใช้ `app.close()`)

## ตรวจหน่วยความจำของการทดสอบวิดีโอ (2026-12-25)

- E2E ใหม่ `desktop/tests/e2e/video-memory.e2e.ts` ในแอปจริง (Segmentation, preset "เร็ว", 2 ไฟล์ Export): ทดสอบวิดีโอ AVI สังเคราะห์ 40 วินาที 640×480 ทั้งไฟล์ 120 เฟรม 6 รอบ สลับโมเดลทุกรอบ และออกจากหน้า / กลับมา (ปิดตัวเล่น) ทุก 2 รอบ · วัดหลังแต่ละรอบ: หน่วยความจำ Electron (`app.getAppMetrics`), โปรเซส Host, GPU ทั้งการ์ด (`nvidia-smi`), จำนวนโฟลเดอร์เฟรมตัวอย่าง
- ผล r1 (ผ่าน, RTX 5050 Laptop 8 GB):

| | ก่อน | รอบ 1 | รอบ 2 | รอบ 3 | รอบ 4 | รอบ 5 | รอบ 6 |
|---|---|---|---|---|---|---|---|
| Renderer (MB) | 128 | 133 | 139 | 134 | 135 | 134 | 132 |
| Electron GPU process (MB) | 152 | 264 | 329 | 312 | 326 | 306 | 312 |
| Host (MB) | 49 | 67 | 68 | 67 | 68 | 67 | 60 |
| GPU ทั้งการ์ดหลังงานจบ (MiB) | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| โฟลเดอร์เฟรมตัวอย่าง | — | 1 | 2 | 3 | 4 | 4 | 4 |
| เวลาต่อรอบ (s) | — | 24.1 | 23.4 | 22.9 | 23.9 | 23.5 | 27.1 |

- สรุป: หน่วยความจำคงที่หลังรอบ 2 (รอบ 2 → 6: Renderer −7 MB, Host −8 MB) · โปรเซส Engine ของแต่ละงานจบและคืน GPU ทั้งหมด · เก็บเฟรมตัวอย่างล่าสุด 4 ชุดตาม `PREVIEW_KEEP`
- **ยังไม่ได้วัด**: GPU สูงสุด *ระหว่าง* งาน (วัดหลังงานจบเท่านั้น) · วิดีโอยาว / ความละเอียดสูง (จำกัดที่ 300 เฟรมต่องานอยู่แล้ว) · การเล่นวิดีโอที่แอปเล่นเองได้ (WebM / MP4) นาน ๆ · กล้องสดต่อเนื่องนาน

## ข้อสังเกตอื่น

- Host venv เป็น editable install ที่ชี้ไป `03-VISION-FORGE/host/src` ของ main checkout:
  - E2E ที่รันจากสำเนาใน `qa-runs` ใช้โค้ด Host ของ main checkout เสมอ
  - ต้องคำนึงเมื่อมีงานค้างใน host
- Engine pytest แสดง path เก่า `BIOTENSOR-Workspace` ในชื่อไฟล์ของ test ที่ถูก skip
  - มาจาก `__pycache__` ที่ compile ก่อนเปลี่ยนชื่อโฟลเดอร์
  - ไม่กระทบผล (ล้างได้โดยลบ `__pycache__`)

## สรุป

- เส้นทางหลักถึง Export (native) ทำงานได้ในระดับ Engine ทั้ง 3 task
- Annotation Detection หลักแก้แล้ว
- ช่องว่างใหญ่ที่สุด:
  1. ทดสอบ Training ผ่าน UI จริงไม่ได้ เพราะเทสต์ผูกกับ Production Weights
  2. Forge ส่งต่อให้ Runtime ไม่ได้
  3. ฟังก์ชัน Dataset ขั้นสูงรองรับแค่ Classification
