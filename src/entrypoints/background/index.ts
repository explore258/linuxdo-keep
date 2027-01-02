import { browser } from 'wxt/browser';
import { ensureDefaultFolders } from '@/core/db';
import { purgeExpiredTrash } from '@/core/db/repository';
import { appendIgnoredNativeBookmarkIds, getSettings } from '@/core/settings/store';
import { defaultAiWorker } from './ai-worker';
import { registerBackgroundHandlers } from './handlers';
import { resumeBackfill } from './native-sync';

export default defineBackground(() => {
  registerBackgroundHandlers();
  void resumeBackfill().catch(() => undefined);

  void ensureDefaultFolders();
  void getSettings()
    .then(async (settings) => {
      const purged = await purgeExpiredTrash(settings.trashRetentionDays);
      if (purged.deletedNativeIds && purged.deletedNativeIds.length > 0) {
        await appendIgnoredNativeBookmarkIds(purged.deletedNativeIds);
      }
    })
    .catch(() => undefined);
  void defaultAiWorker.processAll();

  // 点击扩展图标直接打开 Chrome/Edge 原生侧边栏
  const chromeApi = (
    globalThis as unknown as {
      chrome?: {
        sidePanel?: {
          setPanelBehavior?: (opts: { openPanelOnActionClick: boolean }) => Promise<void>;
          open?: (opts: { windowId?: number }) => Promise<void>;
        };
      };
    }
  ).chrome;

  void chromeApi?.sidePanel
    ?.setPanelBehavior?.({ openPanelOnActionClick: true })
    .catch(() => undefined);

  browser.runtime?.onInstalled?.addListener((details) => {
    if (details.reason !== 'install') return;
    try {
      const onboardingUrl = `${browser.runtime.getURL('/vault.html')}?onboarding=1`;
      void browser.tabs.create({ url: onboardingUrl }).catch(() => undefined);
    } catch {
      // 忽略首次安装打开新手引导页异常，避免影响后台启动
    }
  });

  browser.commands?.onCommand?.addListener((command) => {
    if (command === 'open-dokeep-sidepanel') {
      void browser.windows.getCurrent().then(async (win) => {
        if (chromeApi?.sidePanel?.open && win.id !== undefined) {
          await chromeApi.sidePanel.open({ windowId: win.id });
          return;
        }
        await browser.tabs.create({ url: browser.runtime.getURL('/vault.html') });
      });
    } else if (command === 'open-dokeep-fullpage') {
      void browser.tabs.create({ url: browser.runtime.getURL('/vault.html') });
    }
  });
});
