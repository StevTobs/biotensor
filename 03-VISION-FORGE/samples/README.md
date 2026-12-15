# ตัวอย่างสำหรับ Vision Forge (BT-06.04.08–10)

**ทุกอย่างในนี้เป็นข้อมูลตัวอย่าง** ภาพวาดขึ้นด้วยสคริปต์ (วงกลม สี่เหลี่ยม สามเหลี่ยม) ไม่ใช่ภาพจริงและไม่ใช่ข้อมูลลูกค้า

```powershell
cd 03-VISION-FORGE\host
uv run python ..\samples\make_samples.py --out C:\path\to\empty-folder
```

| ได้ไฟล์ | ใช้ใน Vision Forge |
|---|---|
| `dataset-shapes-detection/` (ภาพ + YOLO `labels/` + `classes.txt` + `annotations.coco.json`) | Sample Dataset: Project แบบ Detection → Dataset → นำเข้า Annotation แบบ YOLO (เลือกโฟลเดอร์) หรือ COCO (เลือกไฟล์ .json) |
| `dataset-shapes-classification/` (โฟลเดอร์ละ class) | Project แบบ Classification → นำเข้าแบบโฟลเดอร์ต่อ class |
| `workflow-sample.json` | Sample Workflow: Input → Model → Output (เลือกโมเดลหลัง Train และ Export) |
| `Sample-Shapes-(ตัวอย่าง)-backup-<เวลา>.zip` | Sample Project: หน้า Home → นำเข้า Project → เลือกไฟล์นี้ ได้ Project ที่นำเข้า Dataset และบันทึก Workflow ไว้แล้ว พร้อม Train |

- ภาพ 160×160 px จำนวนตั้งต้น 60 ภาพ (`--images`), seed คงที่: รันกี่ครั้งก็ได้ภาพเดิม
- `--no-project` สร้างเฉพาะ Dataset และ Workflow (ไม่ต้องใช้ Engine Host)
- Project สร้างด้วย service ของ Engine Host โดยตรง จึงเป็นรูปแบบเดียวกับที่แอปสร้าง (สคริปต์ข้ามการตรวจสิทธิ์เฉพาะตอนสร้างไฟล์ การเปิดใช้ในแอปยังต้องมีสิทธิ์ตามปกติ)
- ทดสอบ: `host/tests/test_samples.py` สร้างตัวอย่าง ตรวจ YOLO = COCO, ตรวจไฟล์ Project ด้วย `verify_backup`, ตรวจว่ามีภาพ class และ Workflow ครบ
- ยังไม่ได้อัปโหลดไฟล์ตัวอย่างขึ้นเว็บไซต์ให้ลูกค้าดาวน์โหลด (ต้องตัดสินใจว่าจะแจกที่ไหน)
