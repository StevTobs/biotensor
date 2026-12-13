import logoUrl from '../../../../07-SHARED/brand-assets/logo/biotensor-logo-horizontal-dark.svg';
import './styles/base.css';
import './styles/splash.css';

const logo = document.getElementById('splash-logo') as HTMLImageElement | null;
if (logo) logo.src = logoUrl;

const version = new URLSearchParams(window.location.search).get('v');
const versionEl = document.getElementById('splash-version');
if (versionEl && version && /^[0-9A-Za-z.+-]{1,32}$/.test(version)) versionEl.textContent = `v${version}`;
