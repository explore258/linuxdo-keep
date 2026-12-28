import fs from 'node:fs';
import path from 'node:path';

const tag = (process.argv[2] || process.env.GITHUB_REF_NAME || '').trim();
const outPath = (process.argv[3] || 'release-body.md').trim();
const repoSlug = process.env.GITHUB_REPOSITORY || 'explore258/linuxdo-keep';

if (!tag) {
  console.error('Missing release tag (pass as argv[2] or GITHUB_REF_NAME)');
  process.exit(1);
}

const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));
const expectedTag = `v${pkg.version}`;
if (tag !== expectedTag) {
  console.error(`Tag mismatch: Git tag is "${tag}", but package.json version is "${expectedTag}".`);
  process.exit(1);
}

const changelog = fs.readFileSync(path.resolve('CHANGELOG.md'), 'utf8').replace(/\r\n/g, '\n');
const escapedTag = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const headingRe = new RegExp(`^##\\s+${escapedTag}(?:\\s|\\(|$)`, 'm');
const match = headingRe.exec(changelog);

let sectionBody = '';
if (match) {
  const afterHeading = changelog.slice(match.index + match[0].length);
  const firstNewline = afterHeading.indexOf('\n');
  const contentStart = firstNewline === -1 ? '' : afterHeading.slice(firstNewline + 1);
  const nextHeading = contentStart.search(/^##\s+/m);
  sectionBody = (nextHeading === -1 ? contentStart : contentStart.slice(0, nextHeading)).trim();
}

const notesContent =
  sectionBody || `本版本变更记录暂未写入 \`CHANGELOG.md\`，请查看下方自动生成的提交对比记录。`;

const releaseBody = [
  '## 本次更新内容',
  '',
  notesContent,
  '',
  '---',
  '',
  '## 安装与升级说明',
  '',
  '- **Chrome / Edge（Manifest V3）**：下载下方 `linuxdo-keep-*-chrome.zip` 解压到本地固定目录。首次安装请在 `chrome://extensions/`（或 `edge://extensions/`）开启「开发者模式」→ 点击「加载已解压的扩展程序」选择解压目录；**升级时直接覆盖原目录并在扩展管理页点击刷新即可，本地收藏与设置自动保留**。',
  '- **Firefox（MV2）**：下载下方 `linuxdo-keep-*-firefox.zip`，在 `about:debugging#/runtime/this-firefox` 点击「临时载入附加组件」加载。',
  '',
  `详细配置指南见 [USER_GUIDE.md](https://github.com/${repoSlug}/blob/main/USER_GUIDE.md)，历史版本记录见 [CHANGELOG.md](https://github.com/${repoSlug}/blob/main/CHANGELOG.md)。`,
  '',
].join('\n');

fs.writeFileSync(path.resolve(outPath), releaseBody, 'utf8');
console.log(`Verified ${tag} and generated ${outPath} (${releaseBody.length} chars).`);
