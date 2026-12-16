// Header account area: "Sign in" when signed out; name, license type and Sign out when signed in.
import {
  api,
  loadSession,
  setCsrf,
  setText,
  type License,
  type Text,
} from './license-api';

const editionName: Record<License['edition'], string> = {
  lite: 'Lite',
  professional: 'Professional',
  enterprise: 'Enterprise',
  education: 'Education',
  'runtime-pro': 'Runtime Pro',
};
const termText: Record<string, Text> = {
  trial: { en: 'Trial', th: 'ทดลองใช้' },
  annual: { en: 'Annual', th: 'รายปี' },
  lifetime: { en: 'Lifetime', th: 'ตลอดอายุ' },
  fixed: { en: 'Education', th: 'เพื่อการศึกษา' },
};
const statusText: Partial<Record<License['status'], Text>> = {
  pending: { en: 'Pending', th: 'รออนุมัติ' },
  not_started: { en: 'Not started', th: 'ยังไม่เริ่ม' },
  suspended: { en: 'Suspended', th: 'ถูกระงับ' },
  revoked: { en: 'Revoked', th: 'ถูกเพิกถอน' },
  expired: { en: 'Expired', th: 'หมดอายุ' },
};
const rank: Record<License['status'], number> = {
  active: 0,
  not_started: 1,
  pending: 2,
  suspended: 3,
  expired: 4,
  revoked: 5,
};
const editionRank: Record<License['edition'], number> = {
  enterprise: 0,
  professional: 1,
  education: 2,
  'runtime-pro': 3,
  lite: 4,
};

/** The one license that best describes the account: the highest usable edition. */
export function pickLicense(licenses: License[]): License | null {
  if (!licenses.length) return null;
  return [...licenses].sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      editionRank[a.edition] - editionRank[b.edition],
  )[0];
}

export function licenseLabel(license: License | null): Text {
  if (!license) return { en: 'No license', th: 'ยังไม่มี License' };
  const edition = editionName[license.edition] ?? license.edition;
  const extra =
    license.status === 'active'
      ? license.term
        ? termText[license.term]
        : undefined
      : statusText[license.status];
  return extra
    ? { en: `${edition} · ${extra.en}`, th: `${edition} · ${extra.th}` }
    : { en: edition, th: edition };
}

async function init(): Promise<void> {
  const signIn = document.querySelector<HTMLElement>('#nav-sign-in');
  const user = document.querySelector<HTMLElement>('#nav-user');
  const name = document.querySelector<HTMLElement>('#nav-user-name');
  const plan = document.querySelector<HTMLElement>('#nav-user-plan');
  const signOut = document.querySelector<HTMLButtonElement>('#nav-sign-out');
  if (!signIn || !user || !name || !plan || !signOut) return;

  const session = await loadSession();
  if (!session.ok) return; // Signed out, API down or not deployed: keep "Sign in".

  name.textContent = session.data.name || session.data.email;
  name.title = session.data.email;
  signIn.hidden = true;
  user.hidden = false;

  const licenses = await api<License[]>('/me/licenses');
  if (licenses.ok && Array.isArray(licenses.data)) {
    setText(plan, licenseLabel(pickLicense(licenses.data)));
    plan.hidden = false;
  }

  signOut.addEventListener('click', async () => {
    signOut.disabled = true;
    const result = await api('/auth/session', { method: 'DELETE' });
    if (result.ok || result.code === 'BT-LIC-1401') {
      setCsrf(null);
      location.replace('/account/login/?signed_out=1');
      return;
    }
    signOut.disabled = false;
  });
}

void init();
