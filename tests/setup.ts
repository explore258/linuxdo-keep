import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';

beforeEach(() => {
  fakeBrowser.reset();
});

afterEach(() => {
  // 清理 DOM（组件测试环境）
  if (typeof document !== 'undefined') {
    document.body.innerHTML = '';
  }
});
