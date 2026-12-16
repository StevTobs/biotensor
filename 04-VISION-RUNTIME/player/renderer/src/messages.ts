/** Thai text for error codes (the host's English message is shown under it for support). */
import type { RuntimeError } from '../../shared/ipc';

const BY_CODE: Record<string, string> = {
  'BT-RUN-0001': 'เริ่ม Runtime engine ไม่ได้ ลองปิดแล้วเปิดโปรแกรมใหม่ ถ้ายังไม่ได้ให้ติดตั้งโปรแกรมใหม่',
  'BT-RUN-0002': 'Runtime engine ไม่ตอบภายในเวลาที่กำหนด',
  'BT-RUN-0003': 'Runtime engine หยุดทำงาน กำลังเริ่มใหม่ในคำสั่งถัดไป',
  'BT-RUN-0201': 'ไฟล์ package เสียหรือถูกแก้ไข (ค่า hash ไม่ตรง) ขอไฟล์ใหม่จากผู้สร้างโมเดล',
  'BT-RUN-0202': 'package นี้สร้างด้วยรูปแบบที่ Runtime รุ่นนี้ไม่รู้จัก',
  'BT-RUN-0203': 'package นี้ต้องใช้ Vision Runtime รุ่นใหม่กว่านี้ กรุณาอัปเดตโปรแกรม',
  'BT-RUN-0204': 'สิทธิ์ใช้งานไม่ครอบคลุม (ต้องใช้ Runtime Pro หรือต้อง activate ก่อน)',
  'BT-RUN-0301': 'ไม่มีไฟล์โมเดลใน package ที่รันบนเครื่องนี้ได้ หรืออุปกรณ์ที่เลือก (GPU) ใช้ไม่ได้',
  'BT-RUN-0302': 'อ่านภาพไม่ได้',
  'BT-RUN-0303': 'เปิดแหล่งภาพไม่ได้ (ไฟล์ไม่พบ กล้องไม่ตอบ หรือเชื่อมต่อไม่ได้)',
  'BT-RUN-0304': 'ยังไม่ได้เปิดโมเดล',
  'BT-RUN-0305': 'Runtime Free เปิดได้ครั้งละ 1 โมเดล',
  'BT-RUN-0306': 'คำขอไม่ถูกต้อง',
  'BT-RUN-0307': 'บันทึกไฟล์ที่ตำแหน่งนี้ไม่ได้ ลองเลือกโฟลเดอร์อื่น',
  'BT-RUN-0399': 'เกิดข้อผิดพลาดที่ไม่คาดคิด รายละเอียดอยู่ใน log',
  'BT-RUN-0401': 'ติดต่อ License Server ไม่ได้ ตรวจการเชื่อมต่ออินเทอร์เน็ต (Runtime Free ยังใช้งานได้ตามปกติ)',
};

// codes from 07-SHARED/api-contracts/error-codes.json
const LIC: Record<string, string> = {
  'BT-LIC-1402': 'อีเมลหรือรหัสผ่านไม่ถูกต้อง',
  'BT-LIC-1403': 'ยังไม่ได้ยืนยันอีเมล ตรวจกล่องอีเมลก่อนเข้าสู่ระบบ',
  'BT-LIC-4402': 'License นี้ไม่ใช่ของ Vision Runtime',
  'BT-LIC-4405': 'License ถูกระงับหรือเพิกถอน',
  'BT-LIC-4409': 'Seat ของ License นี้ถูกใช้ครบแล้ว ยกเลิกเครื่องเดิมก่อน',
  'BT-LIC-4410': 'License หมดอายุแล้ว',
  'BT-LIC-4411': 'ย้ายเครื่องครบจำนวนครั้งในรอบนี้แล้ว',
  'BT-LIC-4412': 'การ activate บนเครื่องนี้ไม่มีผลแล้ว',
};

export function errorText(e: RuntimeError): string {
  const th = BY_CODE[e.code] ?? LIC[e.code];
  if (th) return `${th} (${e.code})`;
  return `${e.message} (${e.code})`;
}

export const TASK_TH: Record<string, string> = {
  classification: 'Classification (จำแนกภาพ)',
  detection: 'Object Detection (ตรวจจับวัตถุ)',
  'instance-segmentation': 'Segmentation (แยกพื้นที่วัตถุ)',
};

export const STATE_TH: Record<string, string> = {
  not_activated: 'ยังไม่ได้ activate',
  active: 'ใช้งานได้',
  grace: 'ใช้งานได้ (ควรเชื่อมต่อเพื่อต่ออายุ lease)',
  expired: 'หมดอายุ',
  revoked: 'ถูกระงับ / เพิกถอน',
  invalid: 'ข้อมูลสิทธิ์ไม่ถูกต้อง',
  clock_suspect: 'นาฬิกาเครื่องไม่ตรง',
  device_changed: 'ฮาร์ดแวร์เปลี่ยน ต้องเชื่อมต่อเพื่อยืนยัน',
};
