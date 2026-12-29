# 书签迁移、多楼层与 AI 整理专项验收

迁移测试使用每页 100 条的本地模拟数据。开启基准后分别导入 100、1,000、5,000、10,000 条，验证确认前不新增收藏、跨 50 页重启续扫及扫描期间新增 1 条后的总数。另测连续补抓重启恢复、限流暂停和元数据保留。

在项目根目录用 PowerShell 执行。先按 README 安装项目依赖，并确保 Playwright 已安装 Chromium。测试使用独立浏览器配置、合成收藏和本地模拟模型，无需登录或配置真实 API Key。

```powershell
pnpm build
if ($LASTEXITCODE -ne 0) { throw 'Chrome 构建失败' }
$previous = $env:DOKEEP_BENCH
try {
  $env:DOKEEP_BENCH = '1'
  pnpm exec vitest run tests/integration/native-migration.test.ts tests/unit/topic-grouping.test.ts tests/integration/ai-stress.test.ts
  if ($LASTEXITCODE -ne 0) { throw '聚合或队列测试失败' }
  pnpm exec playwright test tests/e2e/import-render.spec.ts tests/e2e/migration.spec.ts tests/e2e/piggyback.spec.ts tests/e2e/acceptance.spec.ts --output=.output/acceptance
  if ($LASTEXITCODE -ne 0) { throw '浏览器验收失败' }
} finally {
  $env:DOKEEP_BENCH = $previous
}
```

## 如何解读结果

- 多楼层场景包含 50 个回复，主楼未收藏，其中一楼没有快照。检查锚点跳转、批注搜索、合并 Markdown、快速切帖和大屏与侧栏切换。截图位于测试输出子目录下，文件名为 light.png、dark.png、side.png 和 progress.png。
- 关闭大屏后确认请求继续，再关闭并重新启动隔离的浏览器。检查 10 条任务全部进入审核。中断时服务端可能已经收到请求，恢复后这条请求可能重发，不能保证模型只计费一次。
- AI 压测每轮 100 条独立主题，包含 20 条私信。模拟请求等待 30 ms，关闭派发错峰以比较 1、3、5 路并发。计时从入队完成后开始。真实耗时还受错峰、网络、服务端排队与限流影响。
- 开启 DOKEEP_BENCH 后，聚合基准按每帖 5 楼生成，记录 7 次计算的中位数。另计 49 份短正文并行解压时间，不含数据库读取和渲染。
- 浏览器基准使用 100、1000、5000、10000 条不同主题的元数据。重载统计到首张卡片出现，此时后台索引可能仍在建立，堆占用也只反映采样瞬间。索引就绪前先按字面匹配，就绪后支持模糊搜索。搜索测试匹配唯一批注，切换分类后仅显示目标条目。计时包括浏览器自动化开销，未开启快照全文检索。堆占用为页面 JS 堆采样，滚动帧间隔 P95 取连续 30 帧的第 29 个有序样本。请在同一设备上重复运行后比较。
