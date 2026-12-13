import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';

if (typeof window !== 'undefined') {
  // jsdom does not implement <dialog> methods
  const proto = HTMLDialogElement.prototype as Partial<HTMLDialogElement>;
  proto.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  proto.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  const { cleanup } = await import('@testing-library/react');
  afterEach(() => {
    cleanup();
    window.location.hash = '';
  });
}
