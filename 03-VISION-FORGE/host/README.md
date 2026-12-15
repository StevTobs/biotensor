# Vision Forge — Engine Host (`bt_forge_host`)

Process Python ที่โปรแกรม Desktop เปิดขึ้นมาและคุยด้วย **JSON-RPC 2.0 ผ่าน stdin/stdout (1 ข้อความต่อบรรทัด)** ตาม `00-MASTER/architecture/AI_ENGINE_ARCHITECTURE.md` ตอนนี้มีส่วนสิทธิ์ใช้งาน (BT-04.01.02) และการสร้าง / เปิด Project (BT-04.01.04–05) ส่วนสิทธิ์ใช้ BT-03 Client SDK (`02-LICENSE-MANAGER/client-sdk`) โดยไม่ได้แก้ SDK

```
Electron main ──spawn──► python -m bt_forge_host --config <file> --data-dir <userData> --app-version <v>
              ◄─stdout── JSON-RPC responses          stderr ─► JSON log lines (ไม่มี parameter / password)
```

## Methods

| Method | ต้องใช้เน็ต | ผล |
|---|---|---|
| `engine.hello` | – | รุ่น, protocol, environment, ตั้งค่าสิทธิ์แล้วหรือยัง |
| `license.status` | – | สถานะจาก Lease ในเครื่อง |
| `license.refresh` | เมื่อถึงรอบ | SDK `ensure_fresh()`: เน็ตหลุดใช้ Lease เดิมต่อ |
| `license.signIn` `{email, password}` | ✓ | รายการ License ของ Vision Forge (token อยู่ในหน่วยความจำเท่านั้น) |
| `license.licenses` / `license.signOut` | ✓ / – | |
| `license.activate` `{license_id}` | ✓ | เปิดใช้งานบนเครื่องนี้ |
| `license.startTrial` | ✓ | ขอ Lite trial แล้ว Activate (90 วันเริ่มนับตอน Activate) |
| `license.deactivate` | ✓ | ย้ายเครื่อง (คืน Seat) |
| `license.checkWorkflow` `{nodes:[{kind}]}` | – | SDK `check_workflow()` (Input/Output ไม่นับ) |
| `project.create` `{name, task, location}` | – | สร้างโฟลเดอร์ Project + `project.db` (schema v1) แบบทั้งหมดหรือไม่มีเลย ตรวจ `forge.task.*` ด้วย `has()` |
| `project.open` `{path}` | – | ตรวจรูปแบบ / ความสมบูรณ์ / รุ่น schema แล้วเปิด (ทีละ 1 Project) · แก้ไขได้ = ถือ `project.lock` · อ่านอย่างเดียวเมื่อสิทธิ์หมดอายุ (D-03), schema ใหม่กว่า หรือโฟลเดอร์เขียนไม่ได้ |
| `project.close` / `project.current` | – | ปิด (คืน lock) / Project ที่เปิดอยู่ (ใช้หลัง UI reload) · ปิด Engine = ปิด Project อัตโนมัติ |
| `project.recent` / `project.forgetRecent` `{path}` | – | Project ล่าสุด ≤ 10 รายการ (ใหม่สุดก่อน) จาก `<data_dir>/recent-projects.json` พร้อม `available` / `is_open` · ลบออกจากรายการเท่านั้น ไม่แตะโฟลเดอร์ Project |
| `project.settings` / `project.update` `{name?, task?}` | – | ข้อมูล Project ที่เปิดอยู่ (จำนวนรูป / Annotation / Class / Training / โมเดล, ขนาดบนดิสก์) · เปลี่ยนชื่อ (ไม่เปลี่ยนชื่อโฟลเดอร์) และประเภทงาน (เฉพาะก่อนมี Annotation / Training, ตรวจ `has()`) ใน transaction เดียว |

ผลสถานะมี `features` / `limits` = ผลของ `status.has()` / `status.limit()` ของ SDK สำหรับทุก key ใน Lease UI ใช้ค่านี้เท่านั้น `edition` ส่งไปเพื่อแสดงผลอย่างเดียว

Error: JSON-RPC `-32000` + `data.code` = `BT-LIC-xxxx` (จาก server) หรือ `BT-ENG-xxxx`:

| Code | ความหมาย |
|---|---|
| BT-ENG-1001 | เชื่อมต่อ License Server ไม่ได้ (Lease เดิมยังใช้ได้) |
| BT-ENG-1002 | รุ่นนี้ไม่มี pinned public key |
| BT-ENG-1003 | Workflow ใช้ AI Node เกินสิทธิ์ (`used`, `allowed`) |
| BT-ENG-1004 | ข้อมูลสิทธิ์บนเครื่องเสียหาย |
| BT-ENG-1005 | ข้อเสนออัปเดตไม่ผ่านการตรวจ (ลายเซ็น / หมดอายุ / ไม่ใช่รุ่นที่ใหม่กว่า) ไม่แสดงและไม่ติดตั้ง |
| BT-ENG-1006 | ไม่มีอัปเดตหรือไม่มีไฟล์ติดตั้งสำหรับเครื่องนี้ (Desktop main) |
| BT-ENG-1007 | ไฟล์ติดตั้งที่เลือกขนาด / SHA-256 ไม่ตรงกับ manifest ที่ลงลายเซ็น ไม่ติดตั้ง (Desktop main) |
| BT-ENG-1008 | ผู้ใช้ยกเลิกการเลือกไฟล์ติดตั้ง (Desktop main) |
| BT-ENG-2001 | ชื่อ Project ใช้ไม่ได้ (`reason`: empty / too_long / forbidden_character / trailing_dot / reserved) |
| BT-ENG-2002 | มีโฟลเดอร์หรือไฟล์ชื่อนี้อยู่แล้ว (ไม่เขียนทับ) |
| BT-ENG-2003 | ตำแหน่งที่เก็บไม่มีอยู่ / เขียนไม่ได้ (`reason`) |
| BT-ENG-2004 | พื้นที่ดิสก์ไม่พอ (ต้องว่าง ≥ 200 MB) หรือเต็มระหว่างสร้าง |
| BT-ENG-2005 | path ของ Project ยาวเกิน 180 ตัวอักษร |
| BT-ENG-2006 | สิทธิ์ไม่รวมงานประเภทนี้ (`feature`) |
| BT-ENG-2007 | สิทธิ์ตอนนี้สร้าง Project ไม่ได้ (หมดอายุ = อ่านอย่างเดียว / ไม่ได้ใช้งาน / ไม่มี config) |
| BT-ENG-2008 | เขียน Project ไม่สำเร็จ (ลบสิ่งที่สร้างค้างแล้ว) |
| BT-ENG-2009 | โฟลเดอร์ / ไฟล์ไม่ใช่ Project ของ Vision Forge (`reason`) |
| BT-ENG-2010 | Project เปิดแก้ไขอยู่ในโปรแกรมอื่น (`same_computer`) |
| BT-ENG-2011 | ไฟล์ Project เสียหาย (integrity / ข้อมูลไม่สอดคล้อง) |
| BT-ENG-2012 | เปลี่ยนประเภทงานไม่ได้ เพราะมี Annotation หรือ Training แล้ว |
| BT-ENG-2013 | ยังไม่ได้เปิด Project |
| BT-ENG-2014 | Project เปิดแบบอ่านอย่างเดียว (`read_only_reason`) แก้ไขไม่ได้ |
| BT-ENG-2015 | Project จาก Vision Forge รุ่นเก่าอัปเกรดไม่สำเร็จ Project ไม่ถูกแก้ (`from_version`, `to_version`, `backup`) |
| BT-ENG-9000 | ข้อผิดพลาดภายใน (ไม่ส่งรายละเอียดให้ UI) |

ฝั่ง Desktop เพิ่ม BT-ENG-0001 (engine ไม่พร้อม), 0002 (timeout), 0003 (engine หยุด), 0400 (คำขอถูกปฏิเสธ)

## Config

ดู `03-VISION-FORGE/desktop/config/README.md` เก็บแค่ `base_url` กับ public key ถ้าไม่มี key จะรายงาน `configured: false` แทนการเชื่อค่าใด ๆ

## พัฒนา / ทดสอบ

```powershell
cd 03-VISION-FORGE\host
uv sync                 # ติดตั้ง SDK จาก 02-LICENSE-MANAGER/client-sdk และ server (เฉพาะ dev สำหรับ test)
uv run pytest -q        # ทดสอบกับ License Server ตัวจริงแบบ in-process ข้อมูลจำลองเท่านั้น
uv run ruff check .
```

## ข้อจำกัด

- เรียก method ทีละคำขอ (sequential): ระหว่าง Activate (≤ 10 s ต่อครั้ง, SDK ลองซ้ำ 3 ครั้ง) คำขออื่นต้องรอ
- การเพิกถอนถึงเครื่องที่ออฟไลน์เมื่อ refresh ครั้งถัดไปเท่านั้น และผู้ที่แก้ไฟล์โปรแกรมเองข้ามการตรวจได้ (ข้อจำกัดของ Offline licensing ตาม BT-03)
- รุ่นติดตั้งยังไม่ได้รวม Python ไว้ (BT-04.01.18)
