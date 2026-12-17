# ไอคอนโปรแกรม Vision Runtime

ต้นฉบับ: `07-SHARED/brand-assets/logo/biotensor-vision-runtime-app-icon.svg` / `-small.svg` (รูปทรงเดียวกับไอคอนแอปของแบรนด์, BT-01.02)
แต่ Vision Runtime ใช้**พื้นม่วงจาง `#E6DFF7`** เพื่อแยกจาก Vision Forge (พื้น Deep Ink)
สัญลักษณ์จึงใช้สีแบบพื้นสว่างของแบรนด์ (`biotensor-mark-light.svg`): Deep Ink `#070E19` + จุด Mint `#39E6B0`

สร้างใหม่ด้วย:

```
python scripts/make-icon.py assets/icon            # ได้ biotensor-app-icon-256.png, .ico (16–32 px ใช้แบบ small) และ preview-1024.png (ลบ preview ได้)
python scripts/make-icon.py assets/icon "#RRGGBB"  # เปลี่ยนสีพื้น
```

ถ้ารูปทรงโลโก้ของแบรนด์เปลี่ยน ให้แก้พิกัดใน `scripts/make-icon.py` ให้ตรงกับ SVG ต้นฉบับ
