# Data Flow

**รหัสงาน:** BT-01.03.08 · **ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** ร่าง รออนุมัติ

## 1. ประเภทข้อมูลและที่อยู่

| ข้อมูล | ความอ่อนไหว | อยู่ที่ | ออกจากเครื่องลูกค้าหรือไม่ |
|---|---|---|---|
| ภาพ / วิดีโอ / Dataset / Annotation | สูง (ข้อมูลลูกค้า) | Project ในเครื่องลูกค้า | **ไม่** ยกเว้นผู้ใช้ส่งเอง |
| Customer Model / Model Package | สูง (ทรัพย์สินลูกค้า) | เครื่องลูกค้า | **ไม่** ยกเว้นผู้ใช้คัดลอกไปเครื่อง Runtime เอง |
| ข้อมูลบัญชี (ชื่อ, Email, องค์กร) | ส่วนบุคคล (PDPA) | License Server | — |
| Device fingerprint (hash), public key | ต่ำ | License Server + เครื่อง | ส่งตอน Activate / Refresh |
| License Lease | ต่ำ (ลงลายเซ็น) | เครื่องลูกค้า | — |
| Log ของแอป | ปานกลาง (อาจมีพาธไฟล์) | เครื่องลูกค้า | เฉพาะเมื่อผู้ใช้กดส่งให้ Support |
| Telemetry | ต่ำ | Cloud | เฉพาะเมื่อ Opt-in · ไม่มีภาพ ชื่อไฟล์ หรือชื่อ class |

## 2. เส้นทางหลัก

### 2.1 ลงทะเบียน → ดาวน์โหลด → เปิดใช้งาน

```text
ผู้ใช้ ─สมัคร─▶ Website ─POST /accounts─▶ License Server ─Email─▶ ผู้ใช้กดยืนยัน
ผู้ใช้ ─ดาวน์โหลด (ลิงก์มีอายุ)─▶ ติดตั้ง Forge
Forge ─Login (browser + PKCE)─▶ License Server ─access token─▶ Forge
Forge ─POST /trials หรือเลือก License─▶ ─POST /activations (fingerprint hash, public key)─▶ Lease ลงลายเซ็น
Forge เก็บ Lease (DPAPI) → ใช้งาน Offline ได้ → ทุก 30 วัน POST /activations/{id}/lease
```

### 2.2 ข้อมูลภาพ → โมเดล (ทั้งหมดในเครื่อง)

```text
ภาพ / โฟลเดอร์ / วิดีโอ ─นำเข้า─▶ Project/images (sha256, ตรวจภาพเสีย / ซ้ำ)
   ─Annotate (manual / AI-assist)─▶ annotation
   ─แบ่งชุด (ตาม session)─▶ dataset_version (ตรึง)
   ─Train (Engine)─▶ runs/<id> checkpoint + metric
   ─Evaluate บนชุด test─▶ รายงาน
   ─Export─▶ exports/<name>.btpkg (manifest + sha256 + ลายเซ็น)
```

### 2.3 โมเดล → การใช้งานจริง

```text
.btpkg ─คัดลอก (USB / เครือข่ายลูกค้า)─▶ Vision Runtime ─ตรวจ format_version + sha256 + ลายเซ็น─▶ โหลด
กล้อง / ไฟล์ ─▶ Runtime ─inference─▶ ผลลัพธ์ (JSON / หน้าจอ / API ของ Pro) ─▶ ระบบของลูกค้า
```

## 3. กรณีผิดปกติที่ต้องรองรับ

| เหตุการณ์ | พฤติกรรมที่ต้องการ |
|---|---|
| เน็ตหลุดระหว่าง Activate | ส่งซ้ำด้วย `Idempotency-Key` เดิมได้ ไม่เสีย Seat เพิ่ม |
| เน็ตหลุดหลัง Activate | ใช้งานต่อจนถึง `expires_at` ของ Lease |
| ไฟดับระหว่าง Train | กลับมาทำต่อจาก Checkpoint ล่าสุด (`job` + `training_run`) |
| ไฟดับระหว่างนำเข้าภาพ | เขียนไฟล์ชั่วคราวแล้ว rename เมื่อเสร็จ · SQLite transaction ต่อ batch |
| Model Package เสีย / รุ่นไม่เข้ากัน | Runtime ปฏิเสธพร้อมรหัสสาเหตุ เช่น `BT-RUN-0201 checksum mismatch`, `BT-RUN-0202 unsupported format major` |
| ส่งข้อมูลซ้ำ | ทุก POST ที่สร้างของมี idempotency · ภาพซ้ำตรวจด้วย sha256 |
