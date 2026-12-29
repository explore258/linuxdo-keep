// 只用站点自己的当前账号标记，不能用帖子作者、个人资料页路径或任意头像推断登录人。
function username(value: string | null | undefined) {
  const name = value?.trim().replace(/^@/, '');
  return name && /^[\p{L}\p{M}\p{N}_.-]+$/u.test(name) && name !== '.' && name !== '..'
    ? name
    : null;
}

function segment(value: string | undefined) {
  if (!value) return null;
  try {
    return username(decodeURIComponent(value));
  } catch {
    return null;
  }
}

export function readForumAccount(doc: Document) {
  if (
    doc.querySelector('#challenge-running, #challenge-stage, form#challenge-form') ||
    /^just a moment[. …]*$/i.test(doc.title.trim())
  )
    return { state: 'challenge' as const };
  const header = doc.querySelector('.d-header, header[role="banner"]');
  if (
    header?.querySelector('.login-button, .header-buttons .sign-up-button') &&
    !header.querySelector('#current-user,.current-user')
  )
    return { state: 'signed-out' as const };
  const current = header?.querySelector('#current-user,.current-user');
  const name =
    username(doc.head.querySelector('meta[name="current-username"]')?.getAttribute('content')) ??
    username(current?.getAttribute('data-username')) ??
    username(
      current
        ?.querySelector('button[data-username], img.avatar[data-username]')
        ?.getAttribute('data-username'),
    );
  if (name) return { state: 'found' as const, username: name };

  // 用户菜单中的本人链接及站点固定的「我的帖子」入口。
  const link =
    current?.closest('a[href]') ??
    current?.querySelector('a[href*="/u/"]') ??
    doc.querySelector(
      '.sidebar-sections [data-list-item-name="my-posts"] a[href*="/u/"],.sidebar-sections a[data-link-name="my-posts"][href*="/u/"]',
    );
  const path = link?.getAttribute('href');
  if (path) {
    try {
      const url = new URL(path, doc.URL);
      const user = segment(url.pathname.match(/^\/u\/([^/]+)(?:\/|$)/)?.[1]);
      if (url.origin === doc.location?.origin && user)
        return { state: 'found' as const, username: user };
    } catch {
      /* 忽略不完整的导航链接 */
    }
  }
  const avatar = current?.querySelector('img.avatar');
  const src = avatar?.getAttribute('src') || avatar?.getAttribute('data-src');
  const match = src?.match(/\/user_avatar\/([^/]+)\/([^/]+)\//);
  const user = match?.[1] === doc.location?.hostname ? segment(match?.[2]) : null;
  return user ? { state: 'found' as const, username: user } : { state: 'unknown' as const };
}
