// Single source for product status and contact channels shown on the website (BT-02.01.30, BT-02.01.14).
// Update here only; pages read from this file. Never show prices on the website.

export type Status = 'available' | 'early-access' | 'pilot' | 'coming-soon';

export const statusLabel: Record<Status, { en: string; th: string }> = {
  available: { en: 'Available', th: 'พร้อมใช้งาน' },
  'early-access': { en: 'Early Access', th: 'Early Access' },
  pilot: { en: 'Pilot', th: 'โครงการนำร่อง' },
  'coming-soon': { en: 'Coming Soon', th: 'เร็ว ๆ นี้' },
};

// Real status as of the latest update. Vision Forge 0.1.0 (Windows 64-bit) has been downloadable since
// 2026-12-15 (License Server /v1/releases); Lite is the free trial, so it is Early Access. Professional and
// Enterprise licenses still go through sales.
export const productStatus = {
  forgeLite: 'early-access',
  forgePro: 'coming-soon',
  forgeEnterprise: 'coming-soon',
  runtimeFree: 'coming-soon',
  runtimePro: 'coming-soon',
  tgts: 'coming-soon',
} as const satisfies Record<string, Status>;

// BT-03.01.51: the Download Center asks the License Server (GET /v1/releases) what can be downloaded.
// No installer is listed until a real release exists; the page never shows invented files or versions.

// Feature switches decided at build time.
// contactFields: phone (required) + LINE ID (optional) on sign-up, shown and editable on the account page,
// and listed in the Privacy Policy. Needs License Server API 0.4.0 in production first: an older server
// rejects unknown sign-up fields (400) and nobody could sign up. Turn on only after BT-03 confirms 0.4.0 is
// live, then ask the owner to set BT_LICENSE_REGISTER_REQUIRE_PHONE=true (02-LICENSE-MANAGER/docs/WEBSITE_INTEGRATION.md).
export const features = { contactFields: true };

// Version of the Terms of Service / EULA / Privacy Policy the user accepts at sign-up (sent as
// accept_terms_version, max 40 characters). Change it whenever the legal text changes.
// '-review' = full text in use while it waits for legal review (BT-02.01.16-18).
// The Privacy Policy text differs with contactFields, so each state has its own version.
export const termsVersion = features.contactFields
  ? '2026-12-14-review-7'
  : '2026-12-14-review-7-nophone';

// Legal pages (BT-02.01.16-18). entity: registered name + address of the provider; null until the owner
// gives it (never invent it). privacyEmail: confirmed by the owner 2026-12-13.
export const legal: {
  effective: string;
  reviewed: boolean;
  entity: { en: string; th: string } | null;
  privacyEmail: string;
} = {
  effective: '2026-12-13',
  reviewed: false,
  entity: null,
  privacyEmail: 'biotensor838@gmail.com',
};

// Contact channels: leave empty until confirmed by the business owner. Empty values are not rendered.
export const contact: { email: string; phone: string; line: string } = {
  email: 'biotensor838@gmail.com',
  phone: '',
  line: '',
};
