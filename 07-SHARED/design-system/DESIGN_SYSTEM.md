# BIOTENSOR Design System

**รหัสงาน:** BT-01.02.09 Design System, BT-01.02.10 UI Component Library, BT-01.02.12 Splash Screen, BT-01.02.13 Loading Screen, BT-01.02.14 Dark / Light Theme
**ฉบับ:** 0.1 (2026-12-13) · **สถานะ:** ร่าง รออนุมัติ

แบรนด์ โลโก้ สี และตัวอักษรอยู่ใน [../brand-assets/BRAND_GUIDELINE.md](../brand-assets/BRAND_GUIDELINE.md)

## 1. โครงสร้าง

| ไฟล์ | หน้าที่ |
|---|---|
| `tokens/tokens.json` | **Single source of truth** ของสี ตัวอักษร ระยะ มุมโค้ง motion ธีม และสี Annotation |
| `tokens/tokens.css` | สร้างอัตโนมัติจาก JSON ห้ามแก้เอง |
| `tools/build-tokens.mjs` | สร้าง `tokens.css` และตรวจค่าความต่างสี WCAG 30 คู่ (fail ถ้าต่ำกว่าเกณฑ์) |
| `components/components.css` | Reference implementation ของ UI Component (HTML + CSS, prefix `bt-`) |
| `preview.html` | หน้าตัวอย่างทุก component ทั้งสองธีม (`?theme=light` / `?theme=dark`) |

```bash
node 07-SHARED/design-system/tools/build-tokens.mjs          # สร้าง tokens.css
node 07-SHARED/design-system/tools/build-tokens.mjs --check  # ใช้ใน CI: ตรวจว่า tokens.css ตรงกับ JSON และสีผ่าน WCAG
```

**การนำไปใช้:** เว็บไซต์ (BT-02), Business Console (BT-08) และ UI แบบเว็บของ Desktop ใช้ `tokens.css` และ `components.css` ได้ตรง ถ้า Desktop UI ใช้ framework อื่น (ตัดสินใน BT-01.03.04) ให้แปลง `tokens.json` เป็นรูปแบบของ framework นั้นด้วยสคริปต์ ห้ามคัดลอกค่าสีด้วยมือ

## 2. หลักการออกแบบ

1. **ข้อมูลมาก่อน:** ภาพ Dataset และผลวัดคือเนื้อหาหลัก UI ใช้สีกลางและถอยให้ภาพเด่น
2. **ตรวจสอบได้:** ตัวเลขใช้ฟอนต์ mono แบบ tabular ระบุหน่วยและชุดข้อมูลที่ใช้วัดเสมอ
3. **สถานะชัดเจน:** ทุกงานที่ใช้เวลานานมีความคืบหน้า สาเหตุเมื่อผิดพลาด และทางเลือกถัดไป
4. **ทำงาน Offline:** ไม่มี asset ใดโหลดจากอินเทอร์เน็ต
5. **เข้าถึงได้:** ข้อความผ่าน WCAG AA (4.5:1), ขอบ input ผ่าน 3:1, มี focus ring ทุกองค์ประกอบที่กดได้, รองรับ `prefers-reduced-motion`

## 3. Tokens

| กลุ่ม | ค่า |
|---|---|
| Spacing | ฐาน 4 px: 4, 8, 12, 16, 20, 24, 32, 40, 48, 64 |
| Radius | 4 (badge เล็ก), 8 (ปุ่ม input), 12 (card), 20 (modal / splash), pill |
| Motion | 120 ms (hover), 200 ms (เปลี่ยนสถานะ), 320 ms (panel) · easing `cubic-bezier(0.2, 0, 0, 1)` |
| ขนาดควบคุม | ปุ่ม / input สูง 28 (sm), 36 (ปกติ), 44 (lg) px |

## 4. ธีม Dark / Light (BT-01.02.14)

- **Dark เป็นค่าเริ่มต้นของแอป Desktop** เพราะผู้ใช้ดูภาพและ mask เป็นเวลานาน ภาพเด่นกว่าบนพื้นเข้ม
- การตั้งค่าในแอป: `ตามระบบ / Dark / Light` → ตั้ง `data-theme` บน `<html>` (ไม่ตั้ง = ตามระบบผ่าน `prefers-color-scheme`)
- Component ใช้เฉพาะ **semantic token** (`--bt-bg`, `--bt-text`, `--bt-accent` …) ห้ามอ้างสี primitive โดยตรง ยกเว้น Splash Screen ที่เป็นธีมเข้มเสมอ
- สี Annotation เหมือนกันทั้งสองธีม เพราะวาดบนภาพ ไม่ใช่บนพื้นของ UI

| Semantic token | Dark | Light |
|---|---|---|
| bg / surface / surface-raised | `#070E19` / `#0D1727` / `#13243B` | `#F4F7F6` / `#FFFFFF` / `#FFFFFF` |
| text / text-muted | `#F4F7F6` / `#91A0B5` | `#070E19` / `#556275` |
| accent (ปุ่มหลัก) | `#39E6B0` ตัวอักษร `#070E19` | เหมือน Dark |
| link / info / focus | `#6E9BFF` | `#2558C9` |
| success / warning / danger | `#39E6B0` / `#F4C95D` / `#FF6B7A` | `#087A59` / `#8A5A00` / `#C62D3E` |

## 5. UI Component Library (BT-01.02.10)

| Component | Class | Variant / สถานะ | หมายเหตุการใช้ |
|---|---|---|---|
| Button | `bt-btn` | primary, secondary, ghost, danger · sm / lg · disabled · `aria-busy` | 1 primary ต่อหนึ่งพื้นที่ · ปุ่มอันตรายต้องมี Modal ยืนยัน |
| Text field / Select / Textarea | `bt-input`, `bt-select`, `bt-textarea` | `aria-invalid` + `bt-help--error` | ข้อความผิดพลาดบอกวิธีแก้ |
| Checkbox / Switch | `bt-check`, `bt-switch` | | Switch ใช้กับค่าที่มีผลทันที |
| Badge | `bt-badge` | success, warning, danger, info, neutral | สถานะเว็บ: Available / Early Access / Coming Soon |
| Edition badge | `bt-edition` | (Lite), `--pro`, `--enterprise` | |
| Card | `bt-card` | `--raised` | |
| Alert / Toast | `bt-alert`, `bt-toast` | success, warning, danger, info | |
| Tabs | `bt-tabs`, `bt-tab` | `aria-selected` | ขั้นตอนหลัก: Dataset → Annotation → Training → Evaluation → Export |
| Progress | `bt-progress` | determinate (`--value`), indeterminate | |
| Calibration spinner | `bt-spinner-wrap` | | ตัวบอกการโหลดของแบรนด์: วงสเกลกับจุด Mint หมุน |
| Table | `bt-table` | ตัวเลขชิดขวา `bt-num` | |
| Modal | `bt-modal` (`<dialog>`) | | ปุ่มยืนยันอยู่ขวาสุด |
| Tooltip | `bt-tooltip[data-tip]` | | ใช้กับคำอธิบายสั้นเท่านั้น |
| Workflow node | `bt-node`, `bt-port` | `--ai`, `--error`, `aria-selected` | AI node แสดงลำดับโควตา เช่น "AI 1/2" ใน Lite |
| Empty state | `bt-empty` | | บอกสิ่งที่ต้องทำต่อพร้อมปุ่ม |
| Skeleton | `bt-skeleton` | | ใช้เมื่อคาดว่าโหลดเสร็จเร็วกว่า 1 วินาที |

## 6. Splash Screen (BT-01.02.12)

- หน้าต่างไม่มีกรอบ 640 × 400 px กึ่งกลางจอ ธีมเข้มเสมอ (`bt-splash`)
- องค์ประกอบ: โลโก้ dark → ชื่อผลิตภัณฑ์ (Vision Forge / Vision Runtime) → Edition + เวอร์ชัน → ข้อความสถานะ + Progress
- ขั้นตอนที่แสดง: ตรวจ Hardware → โหลด AI Runtime → **ตรวจสอบสิทธิ์ใช้งาน** → โหลดค่าตั้ง → เปิด Project ล่าสุด
- แสดงอย่างน้อย 600 ms เพื่อไม่ให้กะพริบ และอย่างมากเท่าเวลาเริ่มระบบจริง ไม่หน่วงเวลาเพื่อโฆษณา
- เมื่อผิดพลาด (เช่น ตรวจสิทธิ์ไม่ได้และพ้น Offline Grace Period) ให้ปิด Splash และเปิดหน้าต่างแจ้งสาเหตุ ห้ามค้างที่ Splash

## 7. Loading Screen (BT-01.02.13)

| ระยะเวลาที่คาด | รูปแบบ |
|---|---|
| < 1 วินาที | ไม่แสดง หรือใช้ Skeleton |
| 1–10 วินาที | Calibration spinner + ชื่องาน (`bt-loading`) |
| > 10 วินาที หรือมีหลายขั้น | รายการขั้นตอน (done / active / pending) + Progress + ปุ่มยกเลิก |
| Training / Export | ไม่ใช้ Loading Screen ให้แสดงใน Background Job Manager และใช้งานส่วนอื่นต่อได้ |

ทุก Loading ที่ยกเลิกได้ต้องคืนสถานะเดิมโดยไม่ทำข้อมูลเสีย
