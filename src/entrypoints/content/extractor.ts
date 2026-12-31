export interface ExtractedPostData {
  topicId: number;
  postNumber: number;
  url: string;
  title: string;
  author: string;
  discourseCategory: string;
  discourseTags: string[];
  postCreatedAt?: number;
  rawHtml: string;
  isPrivateMessage?: boolean;
}

const NOISE_SELECTORS = [
  '.post-menu-area',
  '.post-controls',
  '.post-actions',
  '.actions',
  'nav',
  '.discourse-reactions-actions',
  '.discourse-reactions-picker',
  '.discourse-reactions-counter',
  '.discourse-reactions-list',
  '.discourse-reactions-double-button',
  '.discourse-reactions-state-panel',
  '.user-signature',
  '.post-signature',
  '.signature',
  '.signature-img',
  '[data-signature]',
  '[data-linuxdo-tail]',
  '.topic-map',
  '.post-links',
  '.cooked-selection-barrier',
  '.lightbox-wrapper .meta',
  '.quote-controls',
  '.expand-quote',
  '.dokeep-save-btn',
  'button[data-dokeep-save-btn]',
  '.ldv-save-btn',
  'button[data-ldv-save-btn]',
  'script',
  'style',
  'noscript',
].join(', ');

export function extractTopicIdFromUrl(urlOrPath: string): number | null {
  const match = urlOrPath.match(/\/t\/(?:[^/?#]+\/)?(\d+)(?:[/?#]|$)/);
  const raw = match?.[1];
  if (!raw) return null;
  const num = Number.parseInt(raw, 10);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function extractPostNumberFromUrl(urlOrPath: string): number | null {
  const match = urlOrPath.match(/\/t\/(?:[^/?#]+\/)?\d+\/(\d+)(?:[/?#]|$)/);
  const raw = match?.[1];
  if (!raw) return null;
  const num = Number.parseInt(raw, 10);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function isDiscourseTopicPage(
  doc: Document = document,
  loc: Location = window.location,
): boolean {
  if (extractTopicIdFromUrl(loc.pathname) !== null) return true;
  return Boolean(
    doc.querySelector(
      '#topic-title, .topic-post article, article[id^="post_"], article[data-post-id]',
    ),
  );
}

/** 兼容经典 Discourse、现代 Glimmer Post Stream 以及各类主题的帖子节点查询 */
export function findPostElements(doc: Document = document): HTMLElement[] {
  const candidates = doc.querySelectorAll<HTMLElement>(
    '.topic-post article, article[id^="post_"], article[data-post-id], article[data-post-number], .topic-post[data-topic-id]',
  );

  const unique: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  for (const el of candidates) {
    if (el.tagName !== 'ARTICLE') {
      const innerArticle = el.querySelector<HTMLElement>('article');
      if (innerArticle) continue;
    }
    if (seen.has(el)) continue;
    seen.add(el);
    unique.push(el);
  }

  return unique;
}

function resolveTopicId(article: HTMLElement, doc: Document, loc: Location): number | null {
  const fromAttr =
    article.dataset.topicId ||
    article.getAttribute('data-topic-id') ||
    article.closest<HTMLElement>('[data-topic-id]')?.dataset.topicId ||
    doc.querySelector<HTMLElement>('#topic[data-topic-id], [data-topic-id]')?.dataset.topicId;

  if (fromAttr) {
    const num = Number.parseInt(fromAttr, 10);
    if (Number.isFinite(num) && num > 0) return num;
  }

  const fromLoc = extractTopicIdFromUrl(loc.pathname);
  if (fromLoc) return fromLoc;

  const titleHref = doc
    .querySelector<HTMLAnchorElement>('#topic-title a[href*="/t/"], .fancy-title[href*="/t/"]')
    ?.getAttribute('href');
  if (titleHref) {
    return extractTopicIdFromUrl(titleHref);
  }

  return null;
}

function resolvePostNumber(article: HTMLElement, expectedTopicId?: number): number | null {
  const attr =
    article.dataset.postNumber ||
    article.getAttribute('data-post-number') ||
    article.closest<HTMLElement>('[data-post-number]')?.dataset.postNumber;
  if (attr) {
    const parsed = Number.parseInt(attr, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  const idCandidates = [article.id, article.closest<HTMLElement>('[id^="post_"]')?.id ?? ''];
  for (const idStr of idCandidates) {
    const idMatch = idStr.match(/^post_(\d+)$/);
    if (idMatch?.[1]) {
      const parsed = Number.parseInt(idMatch[1], 10);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }

  // 仅从楼层时间/元信息链接提取楼层号，禁止扫入 .cooked 正文中的任意 /t/ 链接
  const permalinkEl = Array.from(
    article.querySelectorAll<HTMLAnchorElement>(
      'a.post-date[href*="/t/"], .post-info.post-date a[href*="/t/"], .post-date a[href*="/t/"]',
    ),
  ).find((el) => !el.closest('.cooked'));
  const permalink = permalinkEl?.getAttribute('href');
  if (permalink) {
    const linkTopic = extractTopicIdFromUrl(permalink);
    if (expectedTopicId === undefined || linkTopic === null || linkTopic === expectedTopicId) {
      const fromLink = extractPostNumberFromUrl(permalink);
      if (fromLink) return fromLink;
    }
  }

  const aria = article.getAttribute('aria-label') || '';
  const ariaMatch = aria.match(/#(\d+)/);
  if (ariaMatch?.[1]) {
    const parsed = Number.parseInt(ariaMatch[1], 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  return null;
}

const MIN_VALID_POST_TS = Date.UTC(2000, 0, 1);

function parseEpochOrDateString(raw: string | null | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  if (/^\d{10,14}$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num)) return undefined;
    const ms = trimmed.length <= 10 ? num * 1000 : num;
    return ms >= MIN_VALID_POST_TS ? ms : undefined;
  }

  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) && parsed >= MIN_VALID_POST_TS ? parsed : undefined;
}

/** 零网络请求从 Discourse 帖子节点解析真实发布时间（兼容 data-time / time[datetime] / title） */
export function resolvePostCreatedAt(article: HTMLElement): number | undefined {
  const dataTimeEl = article.querySelector<HTMLElement>(
    '.post-date .relative-date[data-time], a.post-date [data-time], .post-info.post-date [data-time], .topic-meta-data .relative-date[data-time]',
  );
  const fromDataTime = parseEpochOrDateString(
    dataTimeEl?.dataset.time ?? dataTimeEl?.getAttribute('data-time'),
  );
  if (fromDataTime !== undefined) return fromDataTime;

  const timeEl = article.querySelector<HTMLTimeElement>(
    '.post-date time[datetime], .topic-meta-data time[datetime], time[datetime]',
  );
  const fromDatetime = parseEpochOrDateString(timeEl?.getAttribute('datetime'));
  if (fromDatetime !== undefined) return fromDatetime;

  const titledEl = article.querySelector<HTMLElement>(
    '.post-date .relative-date[title], a.post-date[title], .post-info.post-date a[title]',
  );
  return parseEpochOrDateString(titledEl?.getAttribute('title'));
}

function findOwnContentRoot(article: HTMLElement, selector: string): HTMLElement | null {
  for (const el of article.querySelectorAll<HTMLElement>(selector)) {
    if (el.closest('article') === article) return el;
  }
  return null;
}

/**
 * 精准提取纯净帖子正文 HTML：
 * 1. 严格匹配属于同一 article 的 .cooked，避免误命中嵌套引用或其他楼层正文
 * 2. 在深拷贝节点上剔除点赞反应区、操作栏、签名小尾巴、插件注入按钮等所有非正文噪声
 */
export function extractCleanBodyHtml(
  article: HTMLElement,
  origin: string = window.location.origin,
): string {
  const sourceEl =
    findOwnContentRoot(article, '.cooked') ?? findOwnContentRoot(article, '.regular.contents');
  if (!sourceEl) return '';

  const clone = sourceEl.cloneNode(true) as HTMLElement;

  for (const noise of clone.querySelectorAll(NOISE_SELECTORS)) {
    noise.remove();
  }

  // 剔除 Discourse 标题锚点空链接（如 <a class="anchor" href="#heading"></a>）与头像小图
  for (const anchor of clone.querySelectorAll('a.anchor')) {
    anchor.remove();
  }
  for (const avatar of clone.querySelectorAll('img.avatar')) {
    avatar.remove();
  }

  // 补全图片与 Lightbox 链接的相对路径（如 /uploads/default/... 或 //cdn...），确保脱离原站后可加载
  const resolveAbs = (raw: string | null): string | null => {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('javascript:')) return null;
    try {
      return new URL(trimmed, origin).toString();
    } catch {
      return trimmed;
    }
  };

  for (const img of clone.querySelectorAll<HTMLImageElement>('img')) {
    const rawSrc =
      img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-orig-src');
    const abs = resolveAbs(rawSrc);
    if (abs) img.setAttribute('src', abs);
  }

  for (const a of clone.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const abs = resolveAbs(a.getAttribute('href'));
    if (abs) a.setAttribute('href', abs);
  }

  return clone.innerHTML;
}

/** 零网络请求：兼容真实 Linux.do (Glimmer / Classic Discourse) 提取纯净帖子与楼层数据 */
export function extractPostFromArticle(
  article: HTMLElement,
  doc: Document = document,
  loc: Location = window.location,
): ExtractedPostData | null {
  const topicId = resolveTopicId(article, doc, loc);
  if (!topicId) return null;

  const postNumber = resolvePostNumber(article, topicId);
  if (postNumber === null) return null;

  const titleEl = doc.querySelector<HTMLElement>(
    '#topic-title .fancy-title, #topic-title h1 a, #topic-title h1, .topic-title .fancy-title',
  );
  const rawDocTitle = doc.title.replace(/\s*[-–—]\s*LINUX DO.*$/i, '').trim();
  const title = (titleEl?.textContent || rawDocTitle || `帖子 #${topicId}`).trim();

  const categoryEl = doc.querySelector<HTMLElement>(
    '#topic-title .badge-category__name, #topic-title .category-name, .title-wrapper .badge-category__name',
  );
  const discourseCategory = (categoryEl?.textContent || '').trim();

  const tagNodes = doc.querySelectorAll<HTMLElement>(
    '#topic-title .discourse-tag, .title-wrapper .discourse-tag, .list-tags .discourse-tag',
  );
  const discourseTags = Array.from(tagNodes)
    .map((el) => (el.dataset.tagName || el.textContent || '').trim())
    .filter(Boolean);

  const authorEl = article.querySelector<HTMLElement>(
    '.topic-meta-data .username a, .topic-meta-data .username, .names .first a, .names .username a',
  );
  const author = (
    authorEl?.textContent ||
    article.dataset.userCard ||
    article.getAttribute('data-username') ||
    '未知作者'
  ).trim();

  const rawHtml = extractCleanBodyHtml(article, loc.origin);
  const postCreatedAt = resolvePostCreatedAt(article);

  const baseUrl = `${loc.origin}/t/topic/${topicId}`;
  const url = postNumber > 1 ? `${baseUrl}/${postNumber}` : baseUrl;

  return {
    topicId,
    postNumber,
    url,
    title,
    author,
    discourseCategory,
    discourseTags: Array.from(new Set(discourseTags)),
    postCreatedAt,
    rawHtml,
    isPrivateMessage: Boolean(
      doc.querySelector(
        '.archetype-private_message, #topic-title .private-message-glyph, [data-archetype="private_message"]',
      ),
    ),
  };
}
