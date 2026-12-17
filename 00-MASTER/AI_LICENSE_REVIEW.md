# AI Framework & Pretrained Model — Commercial License Review

**รหัสงาน:** BT-01.01.14 · **สถานะ:** ร่าง รออนุมัติ · **ตรวจเมื่อ:** 2026-12-13

> เอกสารนี้เป็นการคัดกรองเชิงวิศวกรรม ไม่ใช่ความเห็นทางกฎหมาย ใบอนุญาตเปลี่ยนได้ตามเวอร์ชัน ต้องตรวจไฟล์ `LICENSE` ของเวอร์ชันที่ใช้จริงอีกครั้งก่อน Release และบันทึกใน SBOM (BT-06.02)

## 1. หลักเกณฑ์

BIOTENSOR ขาย Vision Forge เป็นซอฟต์แวร์ปิดซอร์ส และลูกค้าเป็นเจ้าของ Customer Model (ดู [COMMERCIAL_LICENSE_AGREEMENT.md](COMMERCIAL_LICENSE_AGREEMENT.md) ข้อ 6) ส่วนประกอบที่ใช้จึงต้อง

1. แจกจ่ายในซอฟต์แวร์ปิดซอร์สได้
2. ไม่บังคับให้เปิดซอร์สโค้ดของ Forge หรือ Customer Model
3. ไม่จำกัดการใช้งานเชิงพาณิชย์ของโมเดลที่ลูกค้าฝึก

| ระดับ | ความหมาย | ตัวอย่างใบอนุญาต |
|---|---|---|
| 🟢 ใช้ได้ | ใช้เชิงพาณิชย์และแจกจ่ายได้ ต้องแนบ License / NOTICE | MIT, BSD, Apache-2.0 |
| 🟡 ใช้ได้มีเงื่อนไข | ต้องทำตามเงื่อนไขเฉพาะ เช่น Dynamic linking หรือแจกเฉพาะไฟล์ที่อนุญาต | LGPL-3.0, NVIDIA SLA, CC BY 4.0 |
| 🔴 ห้ามใช้ในผลิตภัณฑ์ | บังคับเปิดซอร์ส หรือห้ามใช้เชิงพาณิชย์ หรือต้องซื้อสิทธิ์แยก | AGPL-3.0, GPL-3.0, Non-commercial, Research-only |

## 2. ผลการตรวจ

### 2.1 Framework สำหรับ Training / Inference

| ส่วนประกอบ | ใบอนุญาต | ระดับ | หมายเหตุ |
|---|---|---|---|
| PyTorch, torchvision (โค้ด) | BSD-3-Clause | 🟢 | |
| ONNX, ONNX Runtime | Apache-2.0 / MIT | 🟢 | แนะนำเป็นรูปแบบกลางของ Runtime |
| OpenVINO | Apache-2.0 | 🟢 | |
| LiteRT (TFLite) | Apache-2.0 | 🟢 | |
| timm | Apache-2.0 (โค้ด) | 🟢 / ⚠️ | น้ำหนักโมเดลแต่ละตัวมีใบอนุญาตต่างกัน ต้องตรวจรายโมเดล |
| NVIDIA CUDA / cuDNN / TensorRT | NVIDIA SLA | 🟡 | แจกได้เฉพาะไฟล์ที่ระบุว่า distributable และในรูป object code เงื่อนไขการแจกจ่ายของเราต้องสอดคล้องกับ SLA ([TensorRT SLA](https://docs.nvidia.com/deeplearning/tensorrt/sla/index.html)) แนะนำให้ผู้ใช้ติดตั้ง Driver เอง |
| Hailo Dataflow Compiler / HailoRT | ใบอนุญาตของ Hailo | 🟡 ❓ | ต้องตรวจเงื่อนไขก่อนรวมเข้า Enterprise (HEF Pipeline) |

### 2.2 สถาปัตยกรรมโมเดลและน้ำหนัก Pretrained

| โมเดล | ใบอนุญาต | ระดับ | หมายเหตุ |
|---|---|---|---|
| Ultralytics YOLO (v5, v8, 11, 26) | AGPL-3.0 หรือ Enterprise License | 🔴 | AGPL ครอบคลุมทั้งโค้ดและโมเดลที่ฝึกด้วยโค้ดนั้น แม้จะใช้ Dataset ของลูกค้าเอง ([Ultralytics License](https://www.ultralytics.com/license)) ใช้ได้เฉพาะถ้าซื้อ Enterprise License |
| YOLOv7, YOLOv9 | GPL-3.0 | 🔴 | |
| RF-DETR (Nano–Large detection, segmentation ทุกขนาด) | Apache-2.0 | 🟢 | ขนาด XL / 2XL และขนาดเล็กพิเศษบางขนาดใช้ Roboflow PML 1.0 ซึ่ง 🔴 สำหรับ self-host ต้องตรวจรายขนาด ([RF-DETR licenses](https://roboflow.com/model-licenses/rf-detr)) |
| D-FINE, DEIM | Apache-2.0 | 🟢 ⚠️ | ข้อมูลส่วนใหญ่มาจากเว็บบุคคลที่สาม และพบ port บางตัวระบุ research-use ต้องตรวจ LICENSE ใน [D-FINE](https://github.com/Peterande/D-FINE) / [DEIM](https://github.com/Intellindust-AI-Lab/DEIM) ก่อนใช้ |
| RT-DETR (PaddleDetection / lyuwenyu) | Apache-2.0 | 🟢 | ไม่ใช้ฉบับที่ห่อด้วย Ultralytics |
| YOLOX | Apache-2.0 | 🟢 | |
| Detectron2, MMDetection | Apache-2.0 | 🟢 | |
| SAM 2 (โค้ดและ checkpoint) | Apache-2.0 | 🟢 | ส่วน eval เป็น BSD-3 · ชุดข้อมูล SA-V เป็น CC BY 4.0 ([SAM 2](https://github.com/facebookresearch/sam2)) เหมาะกับ Interactive Segmentation |
| Backbone ที่ฝึกจาก ImageNet | น้ำหนักมักเป็น BSD / Apache แต่เงื่อนไขของ ImageNet จำกัดการใช้เชิงพาณิชย์ | 🟡 ⚠️ | ความเสี่ยงทางกฎหมายยังไม่ชัด ควรเลือกน้ำหนักที่ฝึกบนข้อมูลที่ใช้เชิงพาณิชย์ได้เมื่อทำได้ และบันทึกที่มาของน้ำหนักทุกตัว |
| น้ำหนักที่ฝึกบน COCO | Annotation เป็น CC BY 4.0 · ภาพเป็นไปตามเงื่อนไข Flickr | 🟡 | ต้องให้เครดิต และบันทึกที่มา · ใช้แล้วใน Auto Label ของ Vision Forge (BT-04.04.12): torchvision `FasterRCNN_MobileNet_V3_Large_FPN_Weights.COCO_V1` (BSD-3-Clause) ไฟล์ `fasterrcnn_mobilenet_v3_large_fpn-fb6a3cc7.pth` SHA-256 `fb6a3cc7…df3533` ตรึงใน `weights.json` ดาวน์โหลดเมื่อใช้ครั้งแรก เครดิตแสดงในการ์ด Auto Label และคู่มือ §7.1 ต้องให้นักกฎหมายตรวจก่อนขายจริง (เหมือน L-03) |

### 2.3 Desktop UI Framework (ส่งต่อให้ BT-01.03.04)

| ส่วนประกอบ | ใบอนุญาต | ระดับ | หมายเหตุ |
|---|---|---|---|
| Electron, Tauri | MIT / Apache-2.0 | 🟢 | |
| Qt / PySide6 | LGPL-3.0 หรือใบอนุญาตเชิงพาณิชย์ | 🟡 | ต้อง dynamic link และให้ผู้ใช้เปลี่ยน library ได้ ซึ่งขัดกับการป้องกัน License ในบางรูปแบบ |
| PyQt6 | GPL-3.0 หรือใบอนุญาตเชิงพาณิชย์ | 🔴 | ต้องซื้อใบอนุญาตเชิงพาณิชย์ |

## 3. ข้อสรุปที่เสนอ

1. **ไม่ใช้ Ultralytics YOLO และโมเดลตระกูล GPL ใน Vision Forge** เว้นแต่จะตัดสินใจซื้อ Ultralytics Enterprise License (มีต้นทุนต่อเนื่อง และต้องตรวจว่าสิทธิ์ครอบคลุมโมเดลของลูกค้าที่ฝึกในเครื่องลูกค้าหรือไม่)
2. **ชุดโมเดลเริ่มต้นที่เสนอ (🟢 ทั้งหมด)**
   - Classification: torchvision / timm เฉพาะน้ำหนักที่ตรวจแล้ว
   - Detection: RF-DETR (Nano–Large) หรือ D-FINE / RT-DETR
   - Segmentation: RF-DETR Segmentation
   - Interactive Segmentation: SAM 2
3. **Export และ Runtime** ใช้ ONNX Runtime เป็นแกนหลัก ส่วน OpenVINO, TensorRT และ Hailo เป็นตัวเลือกตาม Edition
4. **กระบวนการ** สร้าง Model Registry ภายในที่บันทึกชื่อโมเดล เวอร์ชัน แหล่งที่มา ใบอนุญาต และ Dataset ที่ใช้ฝึกน้ำหนักตั้งต้น และตรวจใบอนุญาตใน CI ด้วย license scanner (BT-01.03.21)

## 4. เรื่องที่ต้องตัดสินใจ

| รหัส | เรื่อง | ข้อเสนอ |
|---|---|---|
| L-01 | ซื้อ Ultralytics Enterprise License หรือไม่ | ไม่ซื้อในรุ่นแรก ใช้โมเดล Apache-2.0 |
| L-02 | รองรับ Hailo ใน Enterprise เมื่อใด | หลังตรวจใบอนุญาต Hailo และมีลูกค้ายืนยันความต้องการ |
| L-03 | นโยบายน้ำหนักที่ฝึกจาก ImageNet | อนุญาตชั่วคราว พร้อมบันทึกที่มา และให้นักกฎหมายประเมินก่อน Production Release |
