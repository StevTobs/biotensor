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
| Core | Create / Open / Close / Recent / Settings | WORKING | host tests · E2E สร้างและเปิด Project ซ้ำในแอปจริงทุกรอบ BUG-02 | เปิดซ้ำเร็วหลังปิด เคยล้ม `PermissionError` 1 ครั้ง (B-06) |
| Core | Project lock / migration / crash cleanup | WORKING (host) | test_project_open / migration / recovery | มีแค่ schema v1 ยังไม่เคยมี migration จริง |
| Core | Backup / Import Project (zip) | WORKING (host) | test_backup / test_project_import | ไม่มี E2E |
| Core | Job persistence | NOT IMPLEMENTED | code: ตาราง `job` ไม่ถูกใช้ งานอยู่ใน RAM (`jobs.py`) | ปิดแอประหว่างงาน งานหายจากรายการ (Training ถูก mark failed ตอนเปิด) |
| Dataset | Import รูป / โฟลเดอร์ / วิดีโอ, ซ้ำ, ไฟล์เสีย | WORKING | host tests · E2E import ในแอปจริง | |
| Dataset | Class CRUD, Stats, Split 70/15/15 | WORKING | host tests | |
| Dataset | Import Annotation (YOLO / COCO / VOC / ImageFolder) | WORKING (host) | test_dataset_tools | |
| Dataset | Analysis / Versions (freeze) / Export Dataset | PARTIAL | code `dataset_tools.py:400` อ่านเฉพาะ `kind='label'` | Detection / Segmentation ได้ผลว่าง · Export เป็น ImageFolder อย่างเดียว · UI ไม่ส่ง `version_id` ไป Train (B-04) |
| Dataset | ตรวจไฟล์รูปที่หายจากดิสก์ | PARTIAL | code | เจอเฉพาะตอนเปิดรูปหรือรัน Quality |
| Annotation | Classification label | WORKING (host + unit) | host tests · desktop unit | E2E (`pipeline.e2e.ts`) ต้องใช้ weights |
| Annotation | Detection box: สร้าง / แก้ / ลบ / undo / redo / copy | WORKING | E2E annotation-shapes (SQLite ตรงกับจอ) | |
| Annotation | Detection polygon | **BROKEN → FIXED `0aa1794`** | host test (FAIL บนโค้ดเดิม) · E2E: บันทึกแล้ว, อยู่ใน project.db, เปลี่ยนรูปแล้วไม่หาย | UI ให้วาดตั้งแต่ `cf93650` แต่ Host ปฏิเสธทุกครั้ง (BUG-01) |
| Annotation | Segmentation polygon / mask / brush / Smart Select | WORKING (host) · Smart Select E2E | host test_shapes / segment_assist · E2E mask ลง project.db | ไม่มี E2E ของ polygon / brush ใน Segmentation |
| Annotation | Auto Save / Close Guard (BUG-02) | WORKING (automated) | unit + E2E 3 รอบต่อ spec | Human QA เลื่อนโดยเจ้าของ · crash ระหว่างแก้ยังหายได้ (P1) |
| Annotation | Auto Label / Segment Assist | PARTIAL | host tests (ที่ไม่ต้องใช้ weights) | เทสต์ที่ใช้โมเดลจริงต้องใช้ weights |
| Training | Engine train 3 task + resume + OOM / RAM / ไฟดับ | WORKING (engine, real, tiny, synthetic) | engine pytest | ใช้ `pretrained: false` |
| Training | Host + UI start / stop / queue / progress / artifacts / registration | WORKING (Classification ในแอปจริง) · Det / Seg ผ่าน Host จริง | หลัง B-01: host pytest 495 passed (train / export / predict จริงครบ 3 task, test weights) · `pipeline.e2e.ts` ผ่านในแอปจริง (GPU, 4.2 นาที) | Detection: E2E ในแอปจริงผ่าน (B-02) · Segmentation ยังไม่มี E2E ในแอป (B-11) · ข้อความ 2202 (B-05) |
| Evaluation | Cls: Accuracy / P / R / F1 / Confusion · Det / Seg: mAP / P / R / F1 / IoU | WORKING (Cls + Det ในแอปจริง · Seg ใน engine / host) | engine metric tests · `pipeline.e2e.ts` หน้า Evaluation | ไม่มี Dice · Det ไม่มี confusion matrix |
| Export | Native (safetensors) + ตรวจผลก่อน / หลัง + reload | WORKING (engine) | test_native_export S01–S22 | Host / UI export เฉพาะ native |
| Export | ONNX / OpenVINO / TFLite / TensorRT / Hailo | PARTIAL | code: มีใน engine `convert` / `package` แต่ Host / UI ไม่เรียก | |
| Runtime | ทดสอบรูป / วิดีโอ / กล้องใน Forge | PARTIAL | code `engine/cli.py:227` | Segmentation ไม่คืน mask (คืนแค่กรอบ) |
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
