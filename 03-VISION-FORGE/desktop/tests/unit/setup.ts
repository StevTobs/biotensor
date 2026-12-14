/// <reference types="@testing-library/jest-dom/vitest" />
import * as matchers from '@testing-library/jest-dom/matchers';
import { afterEach, expect } from 'vitest';

// Register the jest-dom matchers on this run's `expect` directly. The packaged
// '@testing-library/jest-dom/vitest' entry is CommonJS and, when loaded outside Vitest's module graph,
// extended another `expect` instance ("Invalid Chai property: toBeInTheDocument").
expect.extend(matchers);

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
