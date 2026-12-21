# PROJECT SESSION HANDOFF

**อัปเดต 2026-12-21 · หลังเปลี่ยนชื่อโฟลเดอร์ Workspace · ผู้เขียน: Claude Code (session กู้คืนสภาพแวดล้อม)**

เอกสารนี้สรุปสถานะเพื่อให้ session ถัดไปทำงานต่อได้ ตรวจกับ Git และไฟล์จริงทุกครั้งก่อนใช้อ้างอิง กติกาหลักอยู่ใน [AGENTS.md](../AGENTS.md)

## 1. ตำแหน่งโครงการ

| รายการ | ค่า |
|---|---|
| Project Root ปัจจุบัน | `C:\Users\USER\Desktop\BIOTENSOR-AI-FORGE-Workspace` |
| Root เดิม (ไม่มีแล้ว ห้ามใช้) | `C:\Users\USER\Desktop\BIOTENSOR-Workspace` |
| Branch | `main` เท่านั้น (ห้ามสร้าง Feature Branch / Worktree ใหม่โดยไม่ได้รับอนุมัติ) |
| HEAD | `c0bf8d25c218620559543ccae9c56e992f42f249` นำหน้า `origin/main` 3 commit ยังไม่ Push |

## 2. Commit สำคัญ

| Commit | เนื้อหา |
|---|---|
| `318e8fc` | BUG-02 fix ต้นฉบับ อยู่บน branch `bt-04.04-bug02-autosave` (เก็บไว้ ลบได้เมื่อเจ้าของอนุมัติเท่านั้น) |
| `c18832b` | BUG-02 fix บน main (cherry-pick ของ 318e8fc) |
| `8072a50` | AGENTS.md: main-only Git, หลาย Agent, Deploy, Workspace |
| `c0bf8d2` | BUG-02 hardening: ทิ้งคำตอบที่มาช้า, ล็อก Editor ระหว่าง Auto Label, บันทึกก่อนเรียก AI |
| `697df47` | `origin/main` ล่าสุด (base ของทั้ง BUG-02 และ branch Auto Label) |

## 3. BUG-02 (Annotation Auto Save Data Loss)

- **สถานะ: FIX IMPLEMENTED / TESTING** ห้ามเปลี่ยนเป็น CLOSED จนกว่า Manual QA จะผ่านตามเกณฑ์ของเจ้าของโครงการ และ `biotensor-qa` ให้ ACCEPT
- **Security Gate: BLOCKED** (ห้ามเปลี่ยนเป็น PASS)
- **Manual QA M1–M15: NOT TESTED** ต้องใช้คนวาดบนหน้าต่าง Electron (AI ใน session 2026-12-21 ไม่มีเครื่องมือควบคุมหน้าจอ) Run ทดสอบระบบ `qa-runs/bug02/BUG-02-20261221-103037/` ไม่มีผล M ใด ๆ
- **M16: NOT TESTED** ต้องใช้ AI Environment

## 4. ผลทดสอบ (2026-12-21 บนสำเนา export ของ c0bf8d2 ไม่รวมไฟล์ค้างของ Agent อื่น)

| รายการ | ผล | ที่มา |
|---|---|---|
| BUG-02 Regression (`annotation-autosave`, `annotation-hardening`) | 24/24 PASS | `qa-runs/bug02-regress-c0bf8d2-20261221/results/` |
| Desktop Unit Tests ทั้งชุด | 390/390 PASS (0 fail, 0 skip) | `.../results/vitest-full.json`, `SUMMARY.txt` (SHA-256) |
| TypeScript (`npm run typecheck`) | PASS | `.../results/typecheck.log` |
| ESLint | PASS | `.../results/eslint.log` |
| Prettier (`--check`) | PASS | `.../results/prettier.log` |
| QA Launcher เปิดจริง | PASS: License Server ทดสอบ, Python Host (qa-local), isolation check PASS, ไม่มี process ใช้ Profile จริงหรือ production config | `qa-runs/bug02/BUG-02-20261221-103037/RUN-INFO.txt`, `evidence/RESULTS.md` |

หมายเหตุ: ในรอบเปิดจริงมีผู้ลองเข้าสู่ระบบด้วยรหัสที่ไม่ตรง (BT-LIC-1402) แล้วปิดหน้าต่าง รหัสทดสอบสุ่มใหม่ทุกรอบ อยู่ใน `<Run>\licsrv\sample-password.txt` ไม่ใช่ข้อบกพร่อง

## 5. การกู้คืนหลังเปลี่ยนชื่อโฟลเดอร์ (2026-12-21)

หลักฐาน Baseline, SHA-256 ก่อน/หลัง และ log อยู่ใน `qa-runs/post-rename-recovery-20261221/`

- `git worktree repair` แล้ว: `C:\Users\USER\Desktop\BIOTENSOR-QA` (detached `1f86b8f`, มีไฟล์ QA test untracked 7 ไฟล์) และ `wt-autolabel` (branch `bt-04.04-autolabel-models`, `1f86b8f`, clean)
- `03-VISION-FORGE/host/.venv`: `uv sync --frozen --offline` สร้าง 3 แพ็กเกจในเครื่องใหม่จาก Path ใหม่ ไม่เปลี่ยนแพ็กเกจภายนอก `pyproject.toml` / `uv.lock` ไม่เปลี่ยน ตรวจแล้ว: import `bt_forge_host` ได้, `bt-license-admin --help` ทำงาน
- สคริปต์ QA ใน `qa-runs/bug02-manual-qa/` หา Workspace จากตำแหน่งของสคริปต์เอง (ไม่ผูก Path ตายตัว) ดู `CHANGELOG.txt` ในโฟลเดอร์นั้น

## 6. ความเสี่ยงที่เหลือ

1. **Path เก่าที่ยังไม่ได้ซ่อม** (ไม่อยู่ในขอบเขตที่อนุมัติ):
   - `02-LICENSE-MANAGER/.venv` และ `04-VISION-RUNTIME/runtime/.venv`: editable install ยังชี้ Path เก่า
   - สคริปต์ `activate*` ของทุก venv ยังเป็น Path เก่า (launcher ไม่ได้ใช้)
   - Junction venv 3 จุดใน Worktree `BIOTENSOR-QA` และ junction `node_modules` ใน `qa-runs/bug02-integration`, `qa-runs/main-baseline` ชี้ Path เก่า (ใช้ไม่ได้)
   - `.claude/agents/biotensor-qa.md`, ค่า fallback ใน `.claude/hooks/biotensor-qa-guard.mjs`, `AGENTS.md:53`, `00-MASTER/ARCHITECTURE.md:56`
   - หลักฐานใน `BIOTENSOR-QA-evidence` (รวม Packaging v2 ที่ Freeze) และ diff ใน `qa-runs/bug02-hardening`: เป็นหลักฐาน **ห้ามแก้**
2. **งานค้างของ Agent อื่นใน working tree**: `.gitignore`, `DatasetView.tsx`, `work.css`, `tests/e2e/dataset-open.e2e.ts` ห้ามแก้ / commit / ย้อนคืน Vite dev mode จะโหลดโค้ดนี้ระหว่าง Manual QA ด้วย (launcher บันทึกไว้ใน RUN-INFO)
3. **Port 5173**: ว่างในวันที่ตรวจ แต่ AGENT FORGE อาจใช้ เมื่อชนกัน launcher จะปฏิเสธ ห้าม Kill AGENT FORGE การเปลี่ยนเป็น Port อื่นต้องแก้ `vite.config.mts` (`strictPort: 5173`) ซึ่งเป็น Source Code
4. **D1/D2**: Pending Changes อยู่ใน RAM อาจหายเมื่อปิดโปรแกรม
5. **useJob**: อาจปลดล็อก Editor เมื่อ `job.get` ล้มเหลว
6. **Auto Label**: `bt-04.04-autolabel-models` มี 1 commit (`1f86b8f`, 21 ไฟล์) แก้ `ShapeEditor.tsx` และ `AutoLabelPanel.tsx` ซ้ำกับ BUG-02 คาดว่าจะ Conflict ห้ามรวมโดยไม่ตรวจ

## 7. ขั้นต่อไป

1. ให้ผู้ทดสอบ (คน) ทำ Manual QA M1–M15 ด้วย `qa-runs/bug02-manual-qa/tools/start-bug02-qa.ps1` ตาม `docs/BUG-02-MANUAL-QA-TESTER-GUIDE.md` (เข้าสู่ระบบด้วยรหัสใน `<Run>\licsrv\sample-password.txt`)
2. ส่งผลให้ `biotensor-qa` ตรวจตาม Acceptance Criteria ก่อนพิจารณาปิด BUG-02
3. แยกงาน D1/D2 และ useJob เป็นงานแก้ถัดไปหลัง Manual QA
4. วางแผนรวม Auto Label (`1f86b8f`) เข้ากับ main โดยตรวจ Conflict กับ BUG-02 ก่อน
5. ซ่อม Path เก่าที่เหลือ (ข้อ 6.1) เมื่อได้รับอนุมัติ
6. Push / Deploy / Release ต้องได้รับอนุมัติทุกครั้ง
