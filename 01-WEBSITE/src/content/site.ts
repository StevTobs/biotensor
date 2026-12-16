// BT-02.01: content for pages beyond Home. Product scope is planned, not released.
export type Localized = { en: string; th: string };

export const siteUrl = (
  (import.meta.env.SITE as string | undefined) ?? 'https://www.biotensor.tech'
).replace(/\/$/, '');

export const common = {
  comingSoon: { en: 'Coming Soon', th: 'เตรียมเปิดให้ใช้งาน' },
  planned: {
    en: 'Planned scope · Products are coming soon.',
    th: 'ขอบเขตตามแผน · ผลิตภัณฑ์เตรียมเปิดให้ใช้งานเร็ว ๆ นี้',
  },
  contactSales: { en: 'Contact Sales', th: 'ติดต่อฝ่ายขาย' },
  viewDetails: { en: 'View details', th: 'ดูรายละเอียด' },
  allSolutions: { en: 'All solutions', th: 'โซลูชันทั้งหมด' },
  feasibility: {
    en: 'Target application. Scope, data requirements, and feasibility are assessed for each project.',
    th: 'กลุ่มการใช้งานเป้าหมาย ขอบเขต ข้อมูลที่ต้องใช้ และความเป็นไปได้ประเมินเป็นรายโครงการ',
  },
};

export const productsPage = {
  title: {
    en: 'One ecosystem for building and running vision AI.',
    th: 'ระบบนิเวศเดียว สำหรับสร้างและใช้งาน Vision AI',
  },
  lead: {
    en: 'Vision Forge builds and evaluates models. Vision Runtime runs them in your environment. TGTS and Enterprise Services apply the same foundation to real operations.',
    th: 'Vision Forge ใช้สร้างและประเมินโมเดล Vision Runtime นำโมเดลไปประมวลผลในสภาพแวดล้อมของคุณ ส่วน TGTS และ Enterprise Services นำฐานเดียวกันไปใช้กับงานจริง',
  },
  editionsTitle: {
    en: 'Editions are planned per product.',
    th: 'แต่ละผลิตภัณฑ์วางแผนแยก Edition',
  },
  editionsNote: {
    en: 'Edition details and licensing are confirmed through Contact Sales. Prices are not published on this website.',
    th: 'รายละเอียด Edition และสิทธิ์การใช้งานยืนยันผ่านฝ่ายขาย เว็บไซต์ไม่แสดงราคา',
  },
  editions: [
    {
      name: 'Vision Forge',
      tiers: 'Lite · Professional · Enterprise',
      en: 'Desktop workspace for preparing data, training, evaluating, and exporting models.',
      th: 'Desktop workspace สำหรับเตรียมข้อมูล ฝึก ประเมิน และส่งออกโมเดล',
    },
    {
      name: 'Vision Runtime',
      tiers: 'Free · Pro',
      en: 'Free: single-model inference. Pro: multi-model automation and API.',
      th: 'Free: ประมวลผลโมเดลเดียว · Pro: อัตโนมัติหลายโมเดลและ API',
    },
  ],
};

export const runtimeCopy = {
  role: {
    en: 'Runs model packages exported from Vision Forge, including offline operation.',
    th: 'รัน Model Package ที่ส่งออกจาก Vision Forge รวมถึงการทำงานแบบออฟไลน์',
  },
  targets: {
    en: 'Proposed first platforms: Windows x64, then Ubuntu, then Jetson / Hailo edge devices. Support is validated per release.',
    th: 'แพลตฟอร์มแรกที่เสนอ: Windows x64 ตามด้วย Ubuntu และอุปกรณ์ Edge ตระกูล Jetson / Hailo โดยยืนยันการรองรับในแต่ละรุ่น',
  },
};

export type Solution = {
  slug: string;
  name: Localized;
  summary: Localized;
  context: Localized;
  tasks: { name: string; en: string; th: string }[];
  fit: Localized[];
};

export const solutions: Solution[] = [
  {
    slug: 'agriculture-aquaculture',
    name: {
      en: 'Agriculture & Aquaculture',
      th: 'เกษตรกรรมและการเพาะเลี้ยงสัตว์น้ำ',
    },
    summary: {
      en: 'Image-based monitoring for farms, ponds, and growth tracking.',
      th: 'การติดตามด้วยภาพสำหรับฟาร์ม บ่อเลี้ยง และการติดตามการเติบโต',
    },
    context: {
      en: 'Farm conditions change with light, water, and season. Models must be trained on data from your own site and run close to where images are captured, often with limited connectivity.',
      th: 'สภาพในฟาร์มเปลี่ยนตามแสง น้ำ และฤดูกาล โมเดลจึงต้องฝึกจากข้อมูลของพื้นที่จริง และประมวลผลใกล้จุดถ่ายภาพ ซึ่งมักมีเครือข่ายจำกัด',
    },
    tasks: [
      {
        name: 'Growth tracking',
        en: 'Follow size and growth across measurement rounds, as planned for TGTS.',
        th: 'ติดตามขนาดและการเติบโตข้ามรอบวัด ตามแนวทางของ TGTS',
      },
      {
        name: 'Counting & detection',
        en: 'Detect and count animals, plants, or objects in images.',
        th: 'ตรวจจับและนับสัตว์ พืช หรือวัตถุในภาพ',
      },
      {
        name: 'Condition classification',
        en: 'Classify visible condition into groups your team defines.',
        th: 'จัดกลุ่มสภาพที่มองเห็นได้ตามเกณฑ์ที่ทีมของคุณกำหนด',
      },
    ],
    fit: [
      {
        en: 'TGTS: red tilapia growth tracking (Coming Soon).',
        th: 'TGTS: ติดตามการเติบโตของปลาทับทิม (เตรียมเปิดให้ใช้งาน)',
      },
      {
        en: 'Vision Runtime: offline processing on site.',
        th: 'Vision Runtime: ประมวลผลออฟไลน์ในพื้นที่',
      },
    ],
  },
  {
    slug: 'manufacturing',
    name: { en: 'Manufacturing', th: 'การผลิต' },
    summary: {
      en: 'Vision AI that runs inside your plant network.',
      th: 'Vision AI ที่ทำงานภายในเครือข่ายโรงงานของคุณ',
    },
    context: {
      en: 'Production images and process data often cannot leave the plant. Local training and on-premise inference keep data and models under your control.',
      th: 'ภาพจากสายการผลิตและข้อมูลกระบวนการมักออกนอกโรงงานไม่ได้ การฝึกในเครื่องและการประมวลผลภายในองค์กรช่วยให้ข้อมูลและโมเดลอยู่ภายใต้การควบคุมของคุณ',
    },
    tasks: [
      {
        name: 'Part detection',
        en: 'Locate parts and components in images from the line.',
        th: 'ระบุตำแหน่งชิ้นงานและส่วนประกอบจากภาพในสายการผลิต',
      },
      {
        name: 'Segmentation',
        en: 'Separate regions or shapes for measurement and review.',
        th: 'แยกพื้นที่หรือรูปร่างเพื่อวัดและตรวจสอบ',
      },
      {
        name: 'System integration',
        en: 'Connect results to existing systems within a defined project scope.',
        th: 'เชื่อมผลลัพธ์กับระบบเดิมตามขอบเขตโครงการที่กำหนด',
      },
    ],
    fit: [
      {
        en: 'Vision Forge: train with your own production images.',
        th: 'Vision Forge: ฝึกโมเดลด้วยภาพจากสายการผลิตของคุณ',
      },
      {
        en: 'Enterprise Services: integration with plant systems.',
        th: 'Enterprise Services: เชื่อมต่อกับระบบในโรงงาน',
      },
    ],
  },
  {
    slug: 'quality-inspection',
    name: { en: 'Quality Inspection', th: 'การตรวจสอบคุณภาพ' },
    summary: {
      en: 'Visual inspection models built from your own examples.',
      th: 'โมเดลตรวจสอบด้วยภาพ สร้างจากตัวอย่างของคุณเอง',
    },
    context: {
      en: 'Every product defines "good" differently. Inspection models need your labeled examples, a clear evaluation before use, and a traceable model version once deployed.',
      th: 'ผลิตภัณฑ์แต่ละแบบนิยามคำว่า “ผ่าน” ต่างกัน โมเดลตรวจสอบจึงต้องใช้ตัวอย่างที่คุณกำกับเอง ประเมินผลชัดเจนก่อนใช้งาน และตรวจย้อนรุ่นโมเดลได้หลังติดตั้ง',
    },
    tasks: [
      {
        name: 'Pass / fail classification',
        en: 'Sort items into the outcome groups your process uses.',
        th: 'จัดชิ้นงานเข้ากลุ่มผลลัพธ์ตามที่กระบวนการของคุณใช้',
      },
      {
        name: 'Defect localization',
        en: 'Mark where a visible defect appears on the item.',
        th: 'ระบุตำแหน่งข้อบกพร่องที่มองเห็นได้บนชิ้นงาน',
      },
      {
        name: 'Evaluation before use',
        en: 'Review model results on held-out images before deployment.',
        th: 'ตรวจผลของโมเดลกับภาพชุดทดสอบก่อนนำไปใช้งาน',
      },
    ],
    fit: [
      {
        en: 'Vision Forge: label, train, and evaluate inspection models.',
        th: 'Vision Forge: กำกับข้อมูล ฝึก และประเมินโมเดลตรวจสอบ',
      },
      {
        en: 'Vision Runtime: run the approved model version at the station.',
        th: 'Vision Runtime: รันโมเดลรุ่นที่อนุมัติแล้วที่สถานีตรวจ',
      },
    ],
  },
];

export const solutionsPage = {
  title: {
    en: 'Vision AI for the environments you operate.',
    th: 'Vision AI สำหรับสภาพแวดล้อมที่คุณทำงานจริง',
  },
  lead: {
    en: 'Target industries for BIOTENSOR products and enterprise projects. Each engagement starts from your data, your site, and your constraints.',
    th: 'กลุ่มอุตสาหกรรมเป้าหมายของผลิตภัณฑ์และโครงการองค์กรของ BIOTENSOR ทุกโครงการเริ่มจากข้อมูล พื้นที่ และข้อจำกัดของคุณ',
  },
  tasksTitle: { en: 'Typical vision tasks', th: 'งาน Vision ที่พบบ่อย' },
  fitTitle: { en: 'Where BIOTENSOR fits', th: 'บทบาทของ BIOTENSOR' },
  others: {
    en: 'Research & Laboratory and Enterprise AI projects are scoped individually through Contact Sales.',
    th: 'งานวิจัย ห้องปฏิบัติการ และโครงการ AI สำหรับองค์กร กำหนดขอบเขตเป็นรายโครงการผ่านฝ่ายขาย',
  },
};

export const contactPage = {
  title: {
    en: 'Talk to us about your environment.',
    th: 'คุยกับเราเรื่องสภาพแวดล้อมของคุณ',
  },
  lead: {
    en: 'For product editions, commercial licensing, and enterprise projects.',
    th: 'สำหรับ Edition ของผลิตภัณฑ์ สิทธิ์ใช้งานเชิงพาณิชย์ และโครงการสำหรับองค์กร',
  },
  prepareTitle: {
    en: 'Helpful to prepare',
    th: 'ข้อมูลที่ควรเตรียม',
  },
  prepare: [
    {
      en: 'The task: what the model should see or decide.',
      th: 'โจทย์: สิ่งที่โมเดลต้องมองเห็นหรือตัดสินใจ',
    },
    {
      en: 'Your images: type, volume, and where they are captured.',
      th: 'ภาพของคุณ: ประเภท ปริมาณ และจุดที่ถ่าย',
    },
    {
      en: 'Deployment: on-premise, edge device, or workstation.',
      th: 'การติดตั้ง: ภายในองค์กร อุปกรณ์ Edge หรือเครื่องทำงาน',
    },
    {
      en: 'Systems the results must connect to.',
      th: 'ระบบที่ต้องรับผลลัพธ์',
    },
  ],
  noData: {
    en: 'Do not send customer images or datasets through any contact channel. We agree on secure data handling per project.',
    th: 'โปรดอย่าส่งภาพหรือ Dataset ของลูกค้าผ่านช่องทางติดต่อ เราจะตกลงวิธีจัดการข้อมูลอย่างปลอดภัยเป็นรายโครงการ',
  },
  pending: {
    en: 'Our sales contact channel is being prepared. Direct enquiries are not available on this website yet.',
    th: 'อยู่ระหว่างจัดเตรียมช่องทางติดต่อฝ่ายขาย เว็บไซต์ยังไม่เปิดรับการติดต่อโดยตรงในขณะนี้',
  },
};

// Confirmed by the owner 2026-12-16 (BT-02.01.14). null would bring back the pending notice.
export const salesEmail: string | null = 'biotensor838@gmail.com';
// Opens the visitor's email app with a subject, so enquiries are easy to find.
export const salesMailto = salesEmail
  ? `mailto:${salesEmail}?subject=${encodeURIComponent('BIOTENSOR – Sales enquiry')}`
  : null;
export const salesEmailLabel = {
  en: 'Email our sales team',
  th: 'อีเมลถึงฝ่ายขาย',
};

export const docsPage = {
  title: { en: 'Documentation', th: 'เอกสาร' },
  lead: {
    en: 'Product documentation is published with each release. These are the guides planned for the first releases.',
    th: 'เอกสารผลิตภัณฑ์จะเผยแพร่พร้อมแต่ละรุ่น รายการด้านล่างคือคู่มือที่วางแผนไว้สำหรับรุ่นแรก',
  },
  sections: [
    {
      name: 'Getting Started',
      en: 'Installation, system requirements, and license activation.',
      th: 'การติดตั้ง ข้อกำหนดระบบ และการเปิดใช้งานสิทธิ์',
    },
    {
      name: 'Vision Forge Guide',
      en: 'Datasets, annotation, training, evaluation, and export.',
      th: 'Dataset, Annotation, Training, Evaluation และการส่งออก',
    },
    {
      name: 'Vision Runtime Guide',
      en: 'Running model packages, supported platforms, and troubleshooting.',
      th: 'การรัน Model Package แพลตฟอร์มที่รองรับ และการแก้ปัญหา',
    },
    {
      name: 'Model Package Reference',
      en: 'Package format, versioning, and compatibility between Forge and Runtime.',
      th: 'รูปแบบแพ็กเกจ เวอร์ชัน และความเข้ากันได้ระหว่าง Forge กับ Runtime',
    },
    {
      name: 'Licensing',
      en: 'Activation, offline use, device transfer, and renewal.',
      th: 'การเปิดใช้งาน การใช้ออฟไลน์ การย้ายเครื่อง และการต่ออายุ',
    },
  ],
};
