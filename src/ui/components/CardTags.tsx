import { useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/ui/lib/utils';

interface CardTagsProps {
  tags: string[];
  fallbackTestId?: string;
  onTagClick?: (tag: string) => void;
}

const MAX_VISIBLE_TAGS = 2;

export function CardTags({ tags, fallbackTestId, onTagClick }: CardTagsProps) {
  const rowRef = useRef<HTMLSpanElement>(null);
  const overflowProbeRef = useRef<HTMLSpanElement>(null);
  const [count, setCount] = useState(MAX_VISIBLE_TAGS);

  useLayoutEffect(() => {
    const row = rowRef.current;
    const probe = overflowProbeRef.current;
    if (!row || !probe) return;

    const measure = () => {
      if (!row.clientWidth) return;
      const gap = Number.parseFloat(getComputedStyle(row).columnGap);
      const overflowWidth = probe.getBoundingClientRect().width + gap;
      let used = 0;
      let visible = 0;
      for (const tag of row.querySelectorAll('[data-card-tag]')) {
        used += tag.getBoundingClientRect().width + (visible > 0 ? gap : 0);
        const reserved = visible + 1 < tags.length ? overflowWidth : 0;
        if (used + reserved > row.clientWidth) break;
        visible += 1;
      }
      setCount(visible);
    };

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    for (const tag of row.querySelectorAll('[data-card-tag]')) observer.observe(tag);
    return () => observer.disconnect();
  }, [tags]);

  const hidden = Math.max(0, tags.length - count);

  return (
    <span className="dokeep-card-tags" ref={rowRef} data-testid="card-tag-list">
      {tags.slice(0, MAX_VISIBLE_TAGS).map((tag, index) => {
        const props = {
          'data-card-tag': '',
          'data-testid': fallbackTestId,
          'data-overflowed': index >= count,
          title: tag,
          className: cn(
            'shrink-0 whitespace-nowrap hover:text-[var(--accent-text)]',
            onTagClick && 'dokeep-card-control',
          ),
        };
        return onTagClick ? (
          <button key={tag} type="button" {...props} onClick={() => onTagClick(tag)}>
            #{tag}
          </button>
        ) : (
          <span key={tag} {...props}>
            #{tag}
          </span>
        );
      })}
      {hidden > 0 && (
        <span className="shrink-0 whitespace-nowrap" title={tags.slice(count).join(' · ')}>
          +{hidden}
        </span>
      )}
      <span
        ref={overflowProbeRef}
        aria-hidden="true"
        className="whitespace-nowrap"
        data-overflowed="true"
      >
        +{tags.length}
      </span>
    </span>
  );
}
