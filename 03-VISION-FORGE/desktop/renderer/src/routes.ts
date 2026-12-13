/**
 * Top-level areas of Vision Forge. Each area is built in its own Checklist step; until then the shell shows
 * an honest "not ready yet" page that names the step (no fake data).
 */
export type RouteId =
  | 'home'
  | 'project'
  | 'dataset'
  | 'annotation'
  | 'training'
  | 'evaluation'
  | 'workflow'
  | 'export'
  | 'hardware'
  | 'settings';

export interface RouteDef {
  id: RouteId;
  label: string;
  step: string;
  group: 'main' | 'pipeline' | 'system';
  description: string;
  planned: readonly string[];
}

export const ROUTES: readonly RouteDef[] = [
  {
    id: 'home',
    label: 'หน้าหลัก',
    step: 'BT-04.01.03',
    group: 'main',
    description: 'ภาพรวม Project ล่าสุด และทางลัดเริ่มงาน',
    planned: ['สร้าง / เปิด Project', 'Project ล่าสุด', 'สถานะงานที่กำลังทำ'],
  },
  {
    id: 'project',
    label: 'ตั้งค่า Project',
    step: 'BT-04.01.07',
    group: 'main',
    description: 'ชื่อ ประเภทงาน และข้อมูลของ Project ที่เปิดอยู่',
    planned: ['เปลี่ยนชื่อ Project', 'เปลี่ยนประเภทงาน (ก่อนมี Annotation)', 'ข้อมูลและขนาดของ Project'],
  },
  {
    id: 'dataset',
    label: 'Dataset',
    step: 'BT-04.03',
    group: 'pipeline',
    description: 'นำเข้าภาพและวิดีโอ ตรวจคุณภาพ และแบ่งชุดข้อมูล',
    planned: [
      'Import ภาพ / โฟลเดอร์ / วิดีโอ',
      'YOLO / COCO / Pascal VOC',
      'ตรวจภาพซ้ำและภาพเสีย',
      'แบ่ง Train / Validation / Test',
    ],
  },
  {
    id: 'annotation',
    label: 'Annotation',
    step: 'BT-04.04',
    group: 'pipeline',
    description: 'ติดป้ายกำกับภาพด้วยมือ และด้วย AI ช่วย',
    planned: [
      'Classification / Bounding Box / Polygon / Mask',
      'Keyboard shortcuts และ Undo / Redo',
      'AI-Assisted Annotation (ตามสิทธิ์)',
    ],
  },
  {
    id: 'training',
    label: 'Training',
    step: 'BT-04.05',
    group: 'pipeline',
    description: 'ฝึกโมเดล Classification, Detection และ Segmentation',
    planned: [
      'Beginner / Advanced Mode',
      'Pause / Resume / Checkpoint',
      'กราฟ Loss และ Metric แบบ Real-time',
    ],
  },
  {
    id: 'evaluation',
    label: 'Evaluation',
    step: 'BT-04.06',
    group: 'pipeline',
    description: 'วัดผลโมเดลบนชุดทดสอบ',
    planned: ['Confusion Matrix / PR Curve / mAP', 'วิเคราะห์ False Positive / False Negative', 'รายงาน PDF'],
  },
  {
    id: 'workflow',
    label: 'Workflow',
    step: 'BT-04.07',
    group: 'pipeline',
    description: 'ออกแบบลำดับการประมวลผลแบบลากวาง',
    planned: ['Drag & Drop Canvas', 'ตรวจ Workflow และจำนวน AI Node ตามสิทธิ์', 'Real-time Preview / Debug'],
  },
  {
    id: 'export',
    label: 'Export',
    step: 'BT-05.01',
    group: 'pipeline',
    description: 'ส่งออกโมเดลไปใช้กับ Vision Runtime',
    planned: ['ONNX และรูปแบบอื่นตามสิทธิ์', 'ตรวจความแม่นยำหลังแปลง', 'Model Package (.btpkg)'],
  },
  {
    id: 'hardware',
    label: 'Hardware',
    step: 'BT-04.02',
    group: 'system',
    description: 'ตรวจความพร้อมของเครื่องก่อน Training',
    planned: [
      'CPU / RAM / GPU / VRAM / CUDA',
      'แนะนำ Batch / Image / Model size',
      'Hardware Compatibility Report',
    ],
  },
  {
    id: 'settings',
    label: 'ตั้งค่า',
    step: 'BT-04.01.15',
    group: 'system',
    description: 'ค่าตั้งของโปรแกรม',
    planned: ['ภาษา ไทย / English', 'ธีม ตามระบบ / Dark / Light', 'ตำแหน่งเก็บ Project'],
  },
];

export const DEFAULT_ROUTE: RouteId = 'home';

export function routeFromHash(hash: string): RouteId {
  const id = hash.replace(/^#\/?/, '').split(/[/?]/)[0] ?? '';
  return ROUTES.some((r) => r.id === id) ? (id as RouteId) : DEFAULT_ROUTE;
}

export function hrefFor(id: RouteId): string {
  return `#/${id}`;
}

export function findRoute(id: RouteId): RouteDef {
  const route = ROUTES.find((r) => r.id === id);
  if (!route) throw new Error(`unknown route ${id}`);
  return route;
}
