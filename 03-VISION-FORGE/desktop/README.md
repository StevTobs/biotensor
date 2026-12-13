# Vision Forge Desktop (BT-04)

โปรแกรม Desktop ของ Vision Forge · Electron + React + TypeScript + Vite (Tech Stack T-01) · Windows 10/11 x64 เป็นแพลตฟอร์มแรก

**สถานะ:** BT-04.01.01 Application Shell และ BT-04.01.02 Login / Activation (Sign in, เปิดใช้งาน License หรือ Lite trial, ข้อความตามสถานะสิทธิ์, ย้ายเครื่อง ผ่าน Engine Host + BT-03 SDK) · BT-04.01.03 Home Dashboard · BT-04.01.04 Create Project · BT-04.01.05 Open Project · BT-04.01.06 Recent Projects · BT-04.01.07 Project Settings · ส่วนงานอื่น (Dataset, Training …) ยังไม่มี แต่ละหน้าบอกรหัสขั้นตอนที่จะทำ

ก่อนเปิดครั้งแรก: `cd ../host; uv sync` (Engine Host ที่ตรวจสิทธิ์) และตั้ง config ตาม [config/README.md](config/README.md) ถ้าไม่ได้ตั้ง โปรแกรมจะใช้ config production ที่ยังไม่มี public key และแจ้งว่า "ยังไม่ได้ตั้งค่าการตรวจสอบสิทธิ์"

```powershell
cd 03-VISION-FORGE/desktop
npm ci
npm run dev        # โหมดพัฒนา (Vite + Electron, hot reload)
npm run build      # build จริง → dist/ และ dist-electron/
npm start          # เปิดจาก build
npm test           # unit tests (Vitest)
npm run test:e2e   # build + เปิดโปรแกรมจริงด้วย Playwright
npm run lint ; npm run typecheck
```

| โฟลเดอร์                     | คืออะไร                                                                                 |
| --------------------------- | -------------------------------------------------------------------------------------- |
| `electron/main/`            | Main process: หน้าต่าง, Splash, `app://` protocol, ความปลอดภัย (`policy.ts` = กฎที่ทดสอบได้) |
| `electron/preload/`         | Bridge เดียวระหว่าง UI กับ Main (`window.forge`)                                          |
| `shared/ipc.ts`             | สัญญา IPC (ชื่อ channel + type)                                                           |
| `electron/main/engine*.ts`  | เปิด / ดูแล Engine Host (`../host`) และ JSON-RPC                                         |
| `renderer/src/license/`     | Sign in / Activation, ข้อความตามสถานะสิทธิ์, แผงสิทธิ์ใช้งานในหน้าตั้งค่า                          |
| `config/`                   | config ตาม environment (URL + public key เท่านั้น)                                        |
| `renderer/`                 | UI (React) · ใช้ Design System จาก `07-SHARED` โดยตรง ไม่คัดลอก                           |
| `tests/unit/`, `tests/e2e/` | Vitest / Playwright (Electron)                                                         |

รายละเอียดการออกแบบและผลทดสอบ: [BT-04.01.01](../docs/BT-04.01.01-APPLICATION_SHELL.md) · [BT-04.01.02](../docs/BT-04.01.02-LOGIN_ACTIVATION.md) · [BT-04.01.03](../docs/BT-04.01.03-HOME_DASHBOARD.md) · [BT-04.01.04](../docs/BT-04.01.04-CREATE_PROJECT.md) · [BT-04.01.05](../docs/BT-04.01.05-OPEN_PROJECT.md) · [BT-04.01.06](../docs/BT-04.01.06-RECENT_PROJECTS.md) · [BT-04.01.07](../docs/BT-04.01.07-PROJECT_SETTINGS.md)

`npm run test:e2e` เปิด License Server ตัวจริงบน 127.0.0.1:18090–18091 จาก venv ของ `../host` (ข้อมูลจำลอง, ลบทิ้งหลังทดสอบ)
