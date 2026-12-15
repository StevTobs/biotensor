// BT-02.01.03: an information page does not establish release readiness.
export const copy = {
  positioning: {
    en: 'Enterprise AI · Computer Vision · On-Premise',
    th: 'Enterprise AI · Computer Vision · On-Premise',
  },
  lead: {
    en: 'Enterprise AI and computer vision, engineered for your environment.',
    th: 'Enterprise AI และ Computer Vision ที่ออกแบบเพื่อสภาพแวดล้อมขององค์กรคุณ',
  },
  control: {
    en: 'Your Data. Your Models. Your Control.',
    th: 'ข้อมูลของคุณ โมเดลของคุณ ภายใต้การควบคุมของคุณ',
  },
  explore: { en: 'Explore Products', th: 'สำรวจผลิตภัณฑ์' },
  contact: { en: 'Contact Sales', th: 'ติดต่อฝ่ายขาย' },
  sample: {
    en: 'Sample illustration · Segmentation workflow',
    th: 'ภาพตัวอย่าง · เวิร์กโฟลว์ Segmentation',
  },
  technology: {
    en: 'Technology with a clear purpose.',
    th: 'เทคโนโลยีที่มีเป้าหมายชัดเจน',
  },
  planned: {
    en: 'Planned capabilities · Products are coming soon.',
    th: 'ขอบเขตตามแผน · ผลิตภัณฑ์เตรียมเปิดให้ใช้งานเร็ว ๆ นี้',
  },
  ecosystem: {
    en: 'From building AI to putting it to work.',
    th: 'จากการสร้าง AI สู่การนำไปใช้งาน',
  },
  readiness: {
    en: 'Availability to be confirmed',
    th: 'อยู่ระหว่างยืนยันความพร้อม',
  },
  details: { en: 'Product overview', th: 'ภาพรวมผลิตภัณฑ์' },
  workflow: {
    en: 'One ecosystem. Two distinct roles.',
    th: 'ระบบนิเวศเดียว สองบทบาทที่ชัดเจน',
  },
  workflowNote: {
    en: 'Planned ecosystem overview. The complete workflow is under development and has not been released.',
    th: 'ภาพรวมระบบนิเวศตามแผน เวิร์กโฟลว์ครบวงจรอยู่ระหว่างการพัฒนาและยังไม่เปิดให้ใช้งาน',
  },
  forgeRole: {
    en: 'Vision Forge · Build and evaluate AI',
    th: 'Vision Forge · สร้างและประเมิน AI',
  },
  runtimeRole: {
    en: 'Vision Runtime · Deploy and operate AI',
    th: 'Vision Runtime · นำ AI ไปประมวลผลและใช้งาน',
  },
  why: {
    en: 'Engineered around your control.',
    th: 'ออกแบบโดยให้คุณเป็นผู้ควบคุม',
  },
  whyNote: {
    en: 'The principles guiding our product development.',
    th: 'หลักการที่ใช้กำหนดทิศทางการพัฒนาผลิตภัณฑ์',
  },
  industries: {
    en: 'Built around real environments.',
    th: 'เริ่มจากสภาพแวดล้อมการทำงานจริง',
  },
  industryNote: {
    en: 'Target applications for future solutions. Scope and feasibility require assessment for each project.',
    th: 'กลุ่มการใช้งานเป้าหมายสำหรับโซลูชันในอนาคต ต้องประเมินขอบเขตและความเป็นไปได้เป็นรายโครงการ',
  },
  enterprise: {
    en: 'AI engineered for your enterprise.',
    th: 'AI ที่ออกแบบเพื่อองค์กรของคุณ',
  },
  enterpriseNote: {
    en: 'Start with your environment, your data, and the problem your team needs to solve.',
    th: 'เริ่มจากสภาพแวดล้อม ข้อมูล และโจทย์ที่ทีมของคุณต้องการแก้ไข',
  },
  contactStatus: {
    en: 'Our sales contact channel is being prepared. Direct enquiries are not available on this website yet.',
    th: 'อยู่ระหว่างจัดเตรียมช่องทางติดต่อฝ่ายขาย เว็บไซต์ยังไม่เปิดรับการติดต่อโดยตรงในขณะนี้',
  },
};
export const technologies = [
  {
    name: 'Computer Vision',
    en: 'Classification, detection, and segmentation for image-based tasks.',
    th: 'Classification, Detection และ Segmentation สำหรับงานวิเคราะห์ภาพ',
  },
  {
    name: 'No-Code AI Development',
    en: 'Visual workflows for preparing data and developing models.',
    th: 'เวิร์กโฟลว์แบบภาพสำหรับเตรียมข้อมูลและพัฒนาโมเดล',
  },
  {
    name: 'Local AI Processing',
    en: 'Model processing designed for customer-controlled environments.',
    th: 'ออกแบบการประมวลผลโมเดลในสภาพแวดล้อมที่ลูกค้าควบคุม',
  },
  {
    name: 'On-Premise Deployment',
    en: 'Deployment within your organization’s infrastructure.',
    th: 'การนำระบบไปใช้งานบนโครงสร้างพื้นฐานภายในองค์กร',
  },
  {
    name: 'Edge Intelligence',
    en: 'Target hardware support to be validated with Vision Runtime.',
    th: 'การรองรับฮาร์ดแวร์ปลายทางต้องทดสอบร่วมกับ Vision Runtime',
  },
  {
    name: 'Enterprise Integration',
    en: 'Project-specific integration with existing systems.',
    th: 'การเชื่อมต่อระบบเดิมตามขอบเขตแต่ละโครงการ',
  },
];
type Availability = 'Available' | 'Early Access' | 'Coming Soon';
export const products = [
  {
    name: 'BIOTENSOR Vision Forge',
    role: 'BUILD',
    mark: '01',
    href: '/products/vision-forge/',
    availability: 'Early Access' as Availability,
    en: 'A no-code workspace for datasets, annotation, training, evaluation, workflow design, and model export. Early Access for Windows.',
    th: 'แพลตฟอร์ม No-Code สำหรับ Dataset, Annotation, Training, Evaluation, Workflow Design และ Model Export เปิดให้ทดลองใช้บน Windows',
  },
  {
    name: 'BIOTENSOR Vision Runtime',
    role: 'OPERATE',
    mark: '02',
    href: null,
    availability: 'Coming Soon' as Availability,
    en: 'The planned platform for running AI models and workflows in your deployment environment.',
    th: 'แพลตฟอร์มตามแผนสำหรับนำ AI Model และ Workflow ไปประมวลผลในสภาพแวดล้อมใช้งานจริง',
  },
  {
    name: 'BIOTENSOR TGTS',
    role: 'APPLY',
    mark: '03',
    href: '/products/tgts/',
    availability: 'Coming Soon' as Availability,
    en: 'Tilapia Growth Tracking System. Computer vision for tracking red tilapia growth.',
    th: 'Tilapia Growth Tracking System ใช้ Computer Vision เพื่อติดตามการเติบโตของปลาทับทิม',
  },
  {
    name: 'BIOTENSOR Enterprise Services',
    role: 'INTEGRATE',
    mark: '04',
    href: null,
    availability: 'Coming Soon' as Availability,
    en: 'AI system design, development, and integration for enterprise projects.',
    th: 'บริการออกแบบ พัฒนา และบูรณาการระบบ AI สำหรับองค์กร',
  },
];
export const principles = [
  {
    name: 'Local-first Architecture',
    en: 'Prioritize processing in your environment.',
    th: 'ให้ความสำคัญกับการประมวลผลในสภาพแวดล้อมของคุณ',
  },
  {
    name: 'Data Privacy',
    en: 'Design for control over where data is processed.',
    th: 'ออกแบบให้ควบคุมสถานที่ประมวลผลข้อมูลได้',
  },
  {
    name: 'Customer Model Ownership',
    en: 'Your models remain yours under the product policy.',
    th: 'ลูกค้าเป็นเจ้าของโมเดลตามนโยบายผลิตภัณฑ์',
  },
  {
    name: 'No-Code AI Development',
    en: 'Develop models through visual workflows.',
    th: 'พัฒนาโมเดลผ่านเวิร์กโฟลว์แบบภาพ',
  },
  {
    name: 'Hardware-aware Processing',
    en: 'Validate model compatibility with target hardware.',
    th: 'ตรวจสอบความเข้ากันได้ของโมเดลกับฮาร์ดแวร์เป้าหมาย',
  },
  {
    name: 'Enterprise Integration',
    en: 'Define integration around the systems your team uses.',
    th: 'กำหนดการเชื่อมต่อตามระบบที่ทีมของคุณใช้งาน',
  },
];
export const industries = [
  { en: 'Agriculture & Aquaculture', th: 'เกษตรกรรมและการเพาะเลี้ยงสัตว์น้ำ' },
  { en: 'Manufacturing', th: 'การผลิต' },
  { en: 'Quality Inspection', th: 'การตรวจสอบคุณภาพ' },
  { en: 'Research & Laboratory', th: 'งานวิจัยและห้องปฏิบัติการ' },
  { en: 'Enterprise AI', th: 'AI สำหรับองค์กร' },
];
