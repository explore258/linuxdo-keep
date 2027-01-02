// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  checkLatestGithubRelease,
  compareSemver,
  DOKEEP_LATEST_RELEASE_API_URL,
  DOKEEP_RELEASES_PAGE_URL,
  detectBrowserFlavor,
} from '@/core/update/check-release';

describe('check-release 手动检查更新模块', () => {
  it('准确比较语义化版本号与检测浏览器类型', () => {
    expect(compareSemver('1.7.0', 'v1.8.0')).toBe(1);
    expect(compareSemver('1.7.0', '1.7.1')).toBe(1);
    expect(compareSemver('1.7.0', 'v1.7.0')).toBe(0);
    expect(compareSemver('1.8.0', 'v1.7.0')).toBe(-1);
    expect(compareSemver('1.8.0-beta.1', 'v1.8.0')).toBe(1);
    expect(compareSemver('1.7.0', 'invalid-tag')).toBeNull();

    expect(detectBrowserFlavor('Mozilla/5.0 Firefox/136.0')).toBe('firefox');
    expect(detectBrowserFlavor('Mozilla/5.0 Chrome/136.0.0.0 Edg/136.0.0.0')).toBe('chrome');
  });

  it('存在新版本时解析更新日志并按白名单提取 Chrome / Firefox ZIP 下载链接', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe(DOKEEP_LATEST_RELEASE_API_URL);
      return Response.json({
        tag_name: 'v1.8.0',
        html_url: 'https://github.com/explore258/linuxdo-keep/releases/tag/v1.8.0',
        published_at: '2027-01-05T08:00:00Z',
        body: [
          '## v1.8.0',
          '- 新增可视化备份冲突恢复与 AI 审核批次撤销',
          '- 优化阅读区单换行长段首行缩进与 6 套新护眼主题',
          '- 忽略恶意链接 [详情](https://example.com)',
        ].join('\n'),
        assets: [
          {
            name: 'linuxdo-keep-1.8.0-chrome.zip',
            browser_download_url:
              'https://github.com/explore258/linuxdo-keep/releases/download/v1.8.0/linuxdo-keep-1.8.0-chrome.zip',
          },
          {
            name: 'linuxdo-keep-1.8.0-firefox.zip',
            browser_download_url:
              'https://github.com/explore258/linuxdo-keep/releases/download/v1.8.0/linuxdo-keep-1.8.0-firefox.zip',
          },
          {
            name: 'evil-chrome.zip',
            browser_download_url: 'https://evil.example.com/fake-chrome.zip',
          },
        ],
      });
    });

    const res = await checkLatestGithubRelease('1.7.0', fetchMock as typeof fetch);
    expect(res.status).toBe('update-available');
    expect(res.currentVersion).toBe('1.7.0');
    expect(res.latestVersion).toBe('1.8.0');
    expect(res.chromeZipUrl).toBe(
      'https://github.com/explore258/linuxdo-keep/releases/download/v1.8.0/linuxdo-keep-1.8.0-chrome.zip',
    );
    expect(res.firefoxZipUrl).toBe(
      'https://github.com/explore258/linuxdo-keep/releases/download/v1.8.0/linuxdo-keep-1.8.0-firefox.zip',
    );
    expect(res.notesLines?.[0]).toContain('新增可视化备份冲突恢复');
  });

  it('当前已是最新版或更高开发版时返回 up-to-date', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        tag_name: 'v1.7.0',
        html_url: 'https://github.com/explore258/linuxdo-keep/releases/tag/v1.7.0',
      }),
    );

    const res = await checkLatestGithubRelease('1.7.0', fetchMock as typeof fetch);
    expect(res.status).toBe('up-to-date');
    expect(res.latestVersion).toBe('1.7.0');
  });

  it('遇限流或网络异常时优雅降级并保留官方发布页链接', async () => {
    const rateLimited = await checkLatestGithubRelease(
      '1.7.0',
      vi.fn(async () => new Response('rate limited', { status: 403 })) as typeof fetch,
    );
    expect(rateLimited.status).toBe('error');
    expect(rateLimited.releaseUrl).toBe(DOKEEP_RELEASES_PAGE_URL);
    expect(rateLimited.error).toContain('请求受限');

    const networkFailed = await checkLatestGithubRelease(
      '1.7.0',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }) as typeof fetch,
    );
    expect(networkFailed.status).toBe('error');
    expect(networkFailed.releaseUrl).toBe(DOKEEP_RELEASES_PAGE_URL);
  });
});
