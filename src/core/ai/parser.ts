import { type AiClassifyOutput, AiClassifyOutputSchema } from '@/types';

/** 从大模型可能带 Markdown 代码块或前后解释的文本中提取最外层 JSON 对象 */
export function extractJsonObjectText(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('模型返回内容为空');
  }

  // 1. 优先匹配 ```json ... ``` 或 ``` ... ```
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch?.[1]?.trim() || trimmed;

  // 2. 定位首尾大括号，过滤前置/后置闲聊文本
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error('模型返回中未找到合法 JSON 对象');
  }

  return candidate.slice(firstBrace, lastBrace + 1);
}

function sanitizeExtractedLinks(raw: unknown): Array<{ label: string; url: string }> {
  if (!Array.isArray(raw)) return [];
  const valid: Array<{ label: string; url: string }> = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const url = typeof rec.url === 'string' ? rec.url.trim() : '';
    const label = typeof rec.label === 'string' ? rec.label.trim() : '';
    try {
      const parsedUrl = new URL(url);
      if (parsedUrl.protocol === 'http:' || parsedUrl.protocol === 'https:') {
        valid.push({
          label: (label || parsedUrl.hostname).slice(0, 40),
          url: parsedUrl.toString(),
        });
      }
    } catch {
      // 忽略模型编造的非法 URL，不导致整条解析失败
    }
    if (valid.length >= 5) break;
  }
  return valid;
}

/** 容错解析并经过 Zod 强校验的大模型分类输出 */
export function parseAiClassifyResponse(rawText: string): AiClassifyOutput {
  const jsonText = extractJsonObjectText(rawText);

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(jsonText);
  } catch {
    // 尝试清理尾随逗号后重试
    const fixed = jsonText.replace(/,\s*([}\]])/g, '$1');
    try {
      parsedRaw = JSON.parse(fixed);
    } catch (err) {
      throw new Error(`JSON 解析失败: ${(err as Error).message}`);
    }
  }

  if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
    throw new Error('模型返回根结构不是对象');
  }

  const obj = { ...(parsedRaw as Record<string, unknown>) };
  obj.extractedLinks = sanitizeExtractedLinks(obj.extractedLinks);

  if (Array.isArray(obj.tags)) {
    obj.tags = obj.tags
      .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
      .map((t) => t.trim().slice(0, 24))
      .slice(0, 5);
  }

  if (typeof obj.summary === 'string' && obj.summary.length > 160) {
    obj.summary = `${obj.summary.slice(0, 157)}...`;
  }

  const result = AiClassifyOutputSchema.safeParse(obj);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    throw new Error(
      `模型输出字段校验失败 (${firstIssue?.path.join('.') || 'root'}): ${firstIssue?.message || '格式异常'}`,
    );
  }

  return result.data;
}
