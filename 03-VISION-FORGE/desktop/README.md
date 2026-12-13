# Vision Forge Desktop (BT-04)

โปรแกรม Desktop ของ Vision Forge · Electron + React + TypeScript + Vite (Tech Stack T-01) · Windows 10/11 x64 เป็นแพลตฟอร์มแรก

**สถานะ:** BT-04.01.01 Application Shell — หน้าต่างหลัก, Splash, เมนูนำทางทุกส่วน, แถบสถานะ, โครงความปลอดภัย · ส่วนงานจริง (Project, Dataset, Training …) ยังไม่มี แต่ละหน้าบอกรหัสขั้นตอนที่จะทำ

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
| `renderer/`                 | UI (React) · ใช้ Design System จาก `07-SHARED` โดยตรง ไม่คัดลอก                           |
| `tests/unit/`, `tests/e2e/` | Vitest / Playwright (Electron)                                                         |

รายละเอียดการออกแบบและผลทดสอบ: [../docs/BT-04.01.01-APPLICATION_SHELL.md](../docs/BT-04.01.01-APPLICATION_SHELL.md)
