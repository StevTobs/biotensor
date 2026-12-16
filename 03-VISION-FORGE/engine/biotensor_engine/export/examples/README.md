# BIOTENSOR Model Package — ตัวอย่างการใช้งาน

ไฟล์ `.btpkg` คือไฟล์ zip ที่มี `manifest.json`, โมเดลในโฟลเดอร์ `models/` และตัวอย่างในโฟลเดอร์ `examples/`
`manifest.json` บอกทุกอย่างที่ต้องใช้ ได้แก่ ขนาดภาพ, การ normalize, ชื่อ Class (`id` = ลำดับ output ของโมเดล), วิธีอ่าน output และ SHA-256 ของทุกไฟล์

| ไฟล์ | ใช้ทำอะไร | ต้องติดตั้ง |
|---|---|---|
| `examples/infer_onnx.py` | รันโมเดล ONNX ในเครื่องด้วย Python ไม่ต้องใช้ Vision Runtime | `pip install onnxruntime numpy pillow` |
| `examples/rest_client.py` | ส่งภาพไปยัง REST API ของ Vision Runtime Pro | ไม่ต้องติดตั้งเพิ่ม (ใช้ standard library) |

```text
unzip model.btpkg -d model
cd model
python examples/infer_onnx.py picture.jpg
python examples/rest_client.py picture.jpg --url http://127.0.0.1:8470
```

- ทั้งสองตัวอย่างทำงานในเครื่องหรือในเครือข่ายของคุณเท่านั้น ไม่ส่งภาพหรือโมเดลไปที่อื่น
- ตัวอย่างตรวจ SHA-256 ของโมเดลก่อนใช้ ถ้าไฟล์ถูกแก้จะหยุดทำงาน
- ถ้าเปิด API สู่เครือข่าย ให้ใช้ API key ผ่าน `--api-key` หรือ `BIOTENSOR_API_KEY` อย่าเขียน key ลงในสคริปต์
