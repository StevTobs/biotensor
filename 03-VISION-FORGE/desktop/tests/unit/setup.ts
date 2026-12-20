/// <reference types="@testing-library/jest-dom/vitest" />
import * as matchers from '@testing-library/jest-dom/matchers';
import { cleanup } from '@testing-library/react';
import { afterEach, expect } from 'vitest';
import { resetUnsavedShapes } from '../../renderer/src/annotate/ShapeEditor';

// Register the jest-dom matchers and the DOM cleanup on this run's own `expect` / `afterEach`, with static
// imports so the setup and the test files share one instance of each module. (The packaged
// '@testing-library/jest-dom/vitest' entry is CommonJS and could extend another `expect` instance:
// "Invalid Chai property: toBeInTheDocument".)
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
  afterEach(() => {
    cleanup();
    window.location.hash = '';
    // BUG-02: the shape editor keeps unconfirmed edits per Project for the whole session; tests start clean.
    resetUnsavedShapes();
  });
}
