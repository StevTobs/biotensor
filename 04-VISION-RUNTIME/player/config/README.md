# ค่าตั้งของ Vision Runtime Player

- `runtime.config.production.json`: ใส่ในตัวติดตั้ง มีแค่ URL ของ License Server และ public key (ไม่มี secret) เหมือน Vision Forge
- `runtime.config.local.json`: (git-ignored) ใช้ตอนพัฒนากับ License Server ในเครื่อง ดูตัวอย่าง `runtime.config.local.example.json`
- `runtime.free_requires_activation`: **D-10 ยังไม่ตัดสิน** ค่าเริ่มต้น `false` = Runtime Free ใช้ได้โดยไม่ต้อง activate (FEATURE_MATRIX §3) ถ้าเจ้าของตัดสินให้ต้อง activate ให้เปลี่ยนเป็น `true` แล้ว build ใหม่ (โปรแกรมจะไม่โหลดโมเดลจนกว่าเครื่องจะมี lease ของ vision-runtime)
- `packages.trusted_keys` / `require_trusted`: public key ของ Vision Forge ที่ยอมรับลายเซ็น package และบังคับให้ต้องมีลายเซ็นหรือไม่
