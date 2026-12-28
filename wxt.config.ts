import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: 'src',
  modules: ['@wxt-dev/module-react'],
  alias: {
    '@': path.resolve(__dirname, './src'),
  },
  vite: () => ({
    plugins: [tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      },
    },
  }),
  manifest: {
    name: 'DoKeep — Linux.do 离线留档与 AI 收藏',
    short_name: 'DoKeep',
    description: 'DoKeep：面向 Linux.do（Discourse）的本地优先 + 离线防删帖快照 + 大模型约束分类知识库扩展',
    browser_specific_settings: {
      gecko: {
        id: 'dokeep@explore258.github.io',
      },
    },
    permissions: ['storage', 'sidePanel', 'unlimitedStorage'],
    host_permissions: [
      'https://linux.do/*',
      'http://localhost/*',
      'http://127.0.0.1/*',
    ],
    optional_host_permissions: ['https://*/*', 'http://*/*'],
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      128: 'icon/128.png',
    },
    action: {
      default_title: '打开 DoKeep 侧边栏',
    },
    commands: {
      'open-dokeep-sidepanel': {
        suggested_key: {
          default: 'Alt+K',
          mac: 'Alt+K',
        },
        description: '打开 DoKeep 侧边栏',
      },
      'open-dokeep-fullpage': {
        suggested_key: {
          default: 'Alt+Shift+V',
          mac: 'Alt+Shift+V',
        },
        description: '在独立大屏页面打开 DoKeep',
      },
    },
  },
});
