import { describe, expect, it } from 'vitest';
import { syncAllButtonThemes, syncButtonTheme } from '@/entrypoints/content/injector';

function mountActions(options: {
  bg: string;
  replyColor?: string;
  replyLabelColor?: string;
  bookmarkColor?: string;
}): { actions: HTMLElement; btn: HTMLButtonElement } {
  document.body.innerHTML = '';
  const article = document.createElement('article');
  article.style.backgroundColor = options.bg;
  const actions = document.createElement('div');
  actions.className = 'actions';

  if (options.bookmarkColor) {
    const bm = document.createElement('button');
    bm.type = 'button';
    bm.className = 'widget-button bookmark';
    bm.style.color = options.bookmarkColor;
    bm.textContent = '书签';
    actions.appendChild(bm);
  }

  if (options.replyColor || options.replyLabelColor) {
    const reply = document.createElement('button');
    reply.type = 'button';
    reply.className = 'widget-button reply create';
    if (options.replyColor) reply.style.color = options.replyColor;
    if (options.replyLabelColor) {
      const span = document.createElement('span');
      span.className = 'd-button-label';
      span.style.color = options.replyLabelColor;
      span.textContent = '回复';
      reply.appendChild(span);
    } else {
      reply.textContent = '回复';
    }
    actions.appendChild(reply);
  }

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'dokeep-save-btn';
  btn.setAttribute('data-dokeep-save-btn', '1');
  actions.appendChild(btn);

  article.appendChild(actions);
  document.body.appendChild(article);
  return { actions, btn };
}

describe('syncButtonTheme 楼层收藏按钮主题色自适应', () => {
  it('暗棕自定义主题下跟随同级回复按钮暖金色，并自动标记暗底', () => {
    const { actions, btn } = mountActions({
      bg: 'rgb(35, 33, 27)',
      replyColor: 'rgb(181, 168, 122)',
      bookmarkColor: 'rgb(120, 120, 120)',
    });

    syncButtonTheme(actions, btn);

    expect(btn.dataset.dkDark).toBe('1');
    expect(btn.style.getPropertyValue('--dk-fg')).toBe('rgb(181, 168, 122)');
  });

  it('优先采样回复按钮内 .d-button-label 的文字色', () => {
    const { actions, btn } = mountActions({
      bg: 'rgb(245, 239, 224)',
      replyColor: 'rgb(160, 160, 160)',
      replyLabelColor: 'rgb(92, 80, 62)',
    });

    syncButtonTheme(actions, btn);

    expect(btn.dataset.dkDark).toBeUndefined();
    expect(btn.style.getPropertyValue('--dk-fg')).toBe('rgb(92, 80, 62)');
  });

  it('当参考按钮在当前背景下对比度过低（如白底 #b7b7b7）时自动回退至清晰保底色', () => {
    const { actions, btn } = mountActions({
      bg: 'rgb(255, 255, 255)',
      bookmarkColor: 'rgb(183, 183, 183)',
    });

    btn.style.setProperty('--dk-fg', 'rgb(0, 0, 0)');
    syncButtonTheme(actions, btn);

    expect(btn.dataset.dkDark).toBeUndefined();
    expect(btn.style.getPropertyValue('--dk-fg')).toBe('');
  });

  it('暗底上若参考色同样过暗（如 #555）则拒绝采样并保留暗底标识，走 #aaa 清晰保底', () => {
    const { actions, btn } = mountActions({
      bg: 'rgb(30, 30, 30)',
      replyColor: 'rgb(85, 85, 85)',
    });

    syncButtonTheme(actions, btn);

    expect(btn.dataset.dkDark).toBe('1');
    expect(btn.style.getPropertyValue('--dk-fg')).toBe('');
  });

  it('syncAllButtonThemes 支持样式切换后实时批量刷新', () => {
    const { actions, btn } = mountActions({
      bg: 'rgb(255, 255, 255)',
      replyColor: 'rgb(80, 80, 80)',
    });

    syncAllButtonThemes();
    expect(btn.dataset.dkDark).toBeUndefined();
    expect(btn.style.getPropertyValue('--dk-fg')).toBe('rgb(80, 80, 80)');

    // 模拟运行时切换到暗底暖金主题
    (actions.parentElement as HTMLElement).style.backgroundColor = 'rgb(34, 32, 26)';
    (actions.querySelector('button.reply') as HTMLElement).style.color = 'rgb(190, 176, 128)';

    syncAllButtonThemes();
    expect(btn.dataset.dkDark).toBe('1');
    expect(btn.style.getPropertyValue('--dk-fg')).toBe('rgb(190, 176, 128)');
  });
});
