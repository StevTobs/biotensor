# 06-BUSINESS-CONSOLE (BT-08 · P1)

Cloud & Admin Dashboard: ลูกค้า, องค์กร, ผู้ใช้, RBAC, License, สถิติดาวน์โหลด, Version / Update server, Support ticket

**สถานะ:** ยังไม่มีแอปแยกในโฟลเดอร์นี้

| งาน | อยู่ที่ |
|---|---|
| BT-06.01.01 Customer Management | License Manager: API `/v1/admin/customers*` และหน้า "ลูกค้า" ใน [`02-LICENSE-MANAGER/admin-dashboard/`](../02-LICENSE-MANAGER/admin-dashboard/) — รายละเอียด [CUSTOMER_MANAGEMENT.md](../02-LICENSE-MANAGER/docs/CUSTOMER_MANAGEMENT.md) |

ข้อมูลลูกค้าอยู่ในฐานข้อมูลของ License Manager เท่านั้น (ARCHITECTURE.md: Business Console ไม่มีฐานข้อมูลของตัวเอง) หากสร้าง SPA ในโฟลเดอร์นี้ภายหลัง ให้เรียก Admin API ตาม contract ใน `07-SHARED/api-contracts/`

หมายเหตุ: ROADMAP / โฟลเดอร์นี้ใช้รหัส BT-08 แต่ Checklist V5 จัดหมวด *Cloud & Admin Dashboard* ไว้ใต้ BT-06.01 (ROADMAP.md ระบุให้ตรวจทานแล้ว) รอเจ้าของโปรเจกต์ตัดสินใจ
