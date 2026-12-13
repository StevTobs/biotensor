// Single source for product status and contact channels shown on the website (BT-02.01.30, BT-02.01.14).
// Update here only; pages read from this file. Never show prices on the website.

export type Status = 'available' | 'early-access' | 'pilot' | 'coming-soon';

export const statusLabel: Record<Status, { en: string; th: string }> = {
  available: { en: 'Available', th: 'พร้อมใช้งาน' },
  'early-access': { en: 'Early Access', th: 'Early Access' },
  pilot: { en: 'Pilot', th: 'โครงการนำร่อง' },
  'coming-soon': { en: 'Coming Soon', th: 'เร็ว ๆ นี้' },
};

// Real status as of the latest update. No installer has been released yet.
export const productStatus = {
  forgeLite: 'coming-soon',
  forgePro: 'coming-soon',
  forgeEnterprise: 'coming-soon',
  runtimeFree: 'coming-soon',
  runtimePro: 'coming-soon',
  tgts: 'coming-soon',
} as const satisfies Record<string, Status>;

// BT-02.01.32: keep downloads and activation closed until License Manager (BT-03) is ready.
export const downloadsOpen = false;

// Contact channels: leave empty until confirmed by the business owner. Empty values are not rendered.
export const contact: { email: string; phone: string; line: string } = {
  email: '',
  phone: '',
  line: '',
};
