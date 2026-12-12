# Development Standard

**สถานะ: ร่าง** — หัวข้อที่ยังว่างตรงกับงานใน Checklist V5 หมวด System Architecture (Coding / Logging / Error Handling / Versioning / Testing Strategy)

## ที่ใช้อยู่แล้ว

- **Version control:** Git, branch หลัก `main` — commit message ระบุรหัสงาน BT
- **ข้อมูลลับ:** อยู่นอก Git เสมอ (`.env` ที่ไม่ commit หรือ password manager) ดู `.gitignore`
- **โครงโฟลเดอร์:** หนึ่งระบบหนึ่งโฟลเดอร์ตาม Roadmap ไฟล์ที่ใช้ร่วมอยู่ใน `07-SHARED/`
- **เอกสารต่อระบบ:** `README.md` = วิธีเริ่มและรัน, `docs/*_BLUEPRINT.md` = ขอบเขต พฤติกรรม เกณฑ์ตรวจรับ
- **Container:** แต่ละระบบมี `Dockerfile` ในโฟลเดอร์ตัวเอง และลงทะเบียนใน `08-INFRASTRUCTURE/docker-compose.yml`
- **Website:** Astro + TypeScript (strict)

## ต้องกำหนด

- [ ] Coding Standard ต่อภาษา (formatter / linter)
- [ ] Error Handling Standard
- [ ] Logging Standard
- [ ] Versioning Standard (แอป, Model Package, API)
- [ ] Testing Strategy (Unit / Integration / E2E / Failure scenario)
- [ ] CI/CD Pipeline
- [ ] การล็อกเวอร์ชัน dependencies (ตอนนี้ `01-WEBSITE/package.json` ใช้ `latest`)
