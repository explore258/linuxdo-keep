import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownRenderer } from '@/ui/components/MarkdownRenderer';
import type { LocalMediaView } from '@/ui/hooks/useBookmarkMedia';

const TEST_URL = 'https://cdn.example.com/demo.png';
const BLOB_URL = 'blob:chrome-extension://test-id/12345678';

function makeLocalMedia(): Map<string, LocalMediaView> {
  return new Map([
    [
      TEST_URL,
      {
        assetHash: 'a'.repeat(64),
        objectUrl: BLOB_URL,
        mimeType: 'image/webp',
        sizeBytes: 84 * 1024,
        originalSizeBytes: 620 * 1024,
        width: 1600,
        height: 900,
      },
    ],
  ]);
}

describe('SmartImage local media & hideImages mode', () => {
  afterEach(() => {
    cleanup();
  });

  it('命中本地留档时直接用 blob URL 渲染并显示已留档角标，且无 button 嵌套', () => {
    const { container } = render(
      <MarkdownRenderer
        markdown={`![演示图](${TEST_URL})`}
        localMediaMap={makeLocalMedia()}
      />,
    );

    const img = screen.getByTestId('snapshot-image') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(BLOB_URL);
    expect(img.getAttribute('data-archived')).toBe('true');
    expect(screen.getByTestId('image-archived-badge')).toBeTruthy();

    // 确认不存在 button 嵌套 button
    expect(container.querySelectorAll('button button').length).toBe(0);
  });

  it('无图模式下已留档图先显示安全芯片，点击后本地展开零外联', () => {
    render(
      <MarkdownRenderer
        markdown={`![演示图](${TEST_URL})`}
        hideImages
        localMediaMap={makeLocalMedia()}
      />,
    );

    expect(screen.queryByTestId('snapshot-image')).toBeNull();
    const chip = screen.getByTestId('hidden-local-image-chip');
    expect(chip.textContent).toContain('已离线留档');
    expect(chip.textContent).toContain('零外联');

    fireEvent.click(chip);
    const img = screen.getByTestId('snapshot-image') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe(BLOB_URL);
  });

  it('无图模式下未留档图绝不渲染 img', () => {
    render(<MarkdownRenderer markdown={`![外网图](${TEST_URL})`} hideImages />);
    expect(screen.queryByTestId('snapshot-image')).toBeNull();
    expect(screen.getByTestId('hidden-image-placeholder')).toBeTruthy();
  });

  it('未留档图点击离线留存触发回调，且无 button 嵌套', () => {
    const onArchive = vi.fn().mockResolvedValue(undefined);
    const { container } = render(
      <MarkdownRenderer markdown={`![外网图](${TEST_URL})`} onArchiveImage={onArchive} />,
    );

    expect(container.querySelectorAll('button button').length).toBe(0);
    const archiveBtn = screen.getByTestId('image-archive-btn');
    fireEvent.click(archiveBtn);
    expect(onArchive).toHaveBeenCalledWith(TEST_URL);
  });

  it('点击已留档图打开灯箱展示压缩详情并支持移除本地留档', async () => {
    const onRemove = vi.fn().mockResolvedValue(undefined);
    render(
      <MarkdownRenderer
        markdown={`![演示图](${TEST_URL})`}
        localMediaMap={makeLocalMedia()}
        onRemoveArchivedImage={onRemove}
      />,
    );

    fireEvent.click(screen.getByLabelText('放大查看图片：演示图'));
    const meta = screen.getByTestId('lightbox-local-meta');
    expect(meta.textContent).toContain('WebP');
    expect(meta.textContent).toContain('1600×900');
    expect(meta.textContent).toContain('节省 86%');

    fireEvent.click(screen.getByTestId('lightbox-remove-media-btn'));
    expect(onRemove).toHaveBeenCalledWith(TEST_URL);
  });

  it('无图模式下切到另一篇同样已留档的帖子时自动重置展开态，防串帖残留', () => {
    const SECOND_URL = 'https://cdn.example.com/second.png';
    const SECOND_BLOB = 'blob:chrome-extension://test-id/87654321';
    const map = new Map<string, LocalMediaView>([
      ...makeLocalMedia().entries(),
      [
        SECOND_URL,
        {
          assetHash: 'b'.repeat(64),
          objectUrl: SECOND_BLOB,
          mimeType: 'image/webp',
          sizeBytes: 42 * 1024,
          originalSizeBytes: 200 * 1024,
          width: 800,
          height: 600,
        },
      ],
    ]);

    const { rerender } = render(
      <MarkdownRenderer markdown={`![图A](${TEST_URL})`} hideImages localMediaMap={map} />,
    );
    fireEvent.click(screen.getByTestId('hidden-local-image-chip'));
    expect(screen.getByTestId('snapshot-image').getAttribute('src')).toBe(BLOB_URL);

    // 切帖到图 B：即使同样命中 localMediaMap，也必须重新收起为安全芯片
    rerender(
      <MarkdownRenderer markdown={`![图B](${SECOND_URL})`} hideImages localMediaMap={map} />,
    );
    expect(screen.queryByTestId('snapshot-image')).toBeNull();
    expect(screen.getByTestId('hidden-local-image-chip')).toBeTruthy();
  });
});
