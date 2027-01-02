import { describe, expect, it } from 'vitest';
import {
  getLineIndentKind,
  getParagraphIndentKind,
  measureVisualWidth,
  normalizeLeadingSpacesForIndent,
  READER_LONG_PARAGRAPH_MIN,
  splitParagraphIntoLines,
  stripInlineMarkdown,
} from '@/ui/lib/paragraph-indent';

describe('paragraph-indent 视觉宽度与首行缩进判定', () => {
  it('READER_LONG_PARAGRAPH_MIN 调优到合理中文长段门槛（36~42 之间）', () => {
    expect(READER_LONG_PARAGRAPH_MIN).toBeGreaterThanOrEqual(36);
    expect(READER_LONG_PARAGRAPH_MIN).toBeLessThanOrEqual(42);
  });

  it('准确识别 40~55 字中文长段与短中文导语', () => {
    const cjk40 =
      '这是一段正好四十个汉字长度的普通中文正文段落，用于准确测试阅读区首行缩进的阈值。';
    const cjk45 =
      '在论坛帖子精读场景下，四十五个汉字的中文段落已经在常规版心下折成两行，因此应当自动触发首行缩进。';
    const cjk55 =
      '过去阈值为六十字符时，许多四十到五十九字的中文自然段虽然已经明显折行，却因为字数不足而无法首行缩进，影响阅读节奏与层次感。';
    const shortLead = '以下为本次升级的核心变更要点：';
    const shortSentence = '主楼先完成基础环境检查与目录初始化。';

    expect(measureVisualWidth(cjk40)).toBe(40);
    expect(getLineIndentKind(cjk40)).toBe('long');
    expect(getLineIndentKind(cjk45)).toBe('long');
    expect(getLineIndentKind(cjk55)).toBe('long');
    expect(getLineIndentKind(shortLead)).toBe('short');
    expect(getLineIndentKind(shortSentence)).toBe('short');
  });

  it('区分英文与中英混排长段、短句，且剥离 Markdown 行内语法不虚增宽度', () => {
    const enLong =
      'This is a long English prose paragraph explaining how Discourse renders soft line breaks into single paragraph blocks.';
    const enShort = 'Short English summary sentence for quick scan.';
    const mixedLong =
      '使用 Docker Compose v2 部署本地服务时，建议先通过 docker compose config 校验环境变量，再启动容器以减少排错成本。';
    const markdownWrappedShort =
      '**简短**的 `Docker` [配置说明](https://example.com/very-long-url-that-must-not-inflate-width)';

    expect(getLineIndentKind(enLong)).toBe('long');
    expect(getLineIndentKind(enShort)).toBe('short');
    expect(getLineIndentKind(mixedLong)).toBe('long');
    expect(stripInlineMarkdown(markdownWrappedShort)).toBe('简短的 Docker 配置说明');
    expect(getLineIndentKind(markdownWrappedShort)).toBe('short');
  });

  it('单换行多长段与短行+长行混排逐行独立判定', () => {
    const lead = '核心背景说明：';
    const long1 =
      'Discourse 论坛默认把单次回车渲染为软换行标签，导致同一段内经常包含多条彼此独立的完整长正文内容。';
    const long2 =
      '如果只按第一行字数判定并且只给段落首行缩进，后续跟在换行符后面的长正文就会全部贴边对齐，阅读体验割裂。';
    const shortTail = '以上两点已完整修复。';

    const segments = splitParagraphIntoLines([lead, long1, long2, '', shortTail].join('\n'));
    expect(segments.map((s) => s.indentKind)).toEqual([
      'short',
      'long',
      'long',
      undefined,
      'short',
    ]);
    expect(segments[3]?.isEmpty).toBe(true);
  });

  it('短对照列表保持 short，在仅长段模式下不误缩进', () => {
    const listText = ['idea → winc', 'Navicat → dbx', 'vscode → cursor'].join('\n');
    const segments = splitParagraphIntoLines(listText);
    expect(segments.map((s) => s.indentKind)).toEqual(['short', 'short', 'short']);
  });

  it('容忍 1~2 个普通半角前导空格并清理杂空白，但保留全角缩进与代码式 4 空格/Tab 缩进', () => {
    const oneSpaceLong =
      ' 这段中文正文前面不小心多敲了一个半角空格，但不应该因此失去正常的首行缩进排版效果。';
    const twoSpaceLong =
      '  这段中文正文前面不小心多敲了两个半角空格，清理前导杂空白后也应当正常触发首行缩进。';
    const fullWidthIndented =
      '\u3000\u3000这段中文正文已经自带了两个全角空格显式缩进，不能再次叠加额外的首行缩进样式。';
    const fourSpaceIndented =
      '    这段文本以四个半角空格开头，属于显式缩进或代码风格排布，应当原样保留不再额外缩进。';
    const tabIndented = '\t这段文本以制表符开头，应当原样保留显式缩进而不再次触发自动缩进。';

    expect(normalizeLeadingSpacesForIndent(oneSpaceLong)).toEqual({
      text: oneSpaceLong.trimStart(),
      hasExplicitIndent: false,
    });
    expect(getLineIndentKind(oneSpaceLong)).toBe('long');
    expect(getLineIndentKind(twoSpaceLong)).toBe('long');
    expect(getLineIndentKind(fullWidthIndented)).toBeUndefined();
    expect(getLineIndentKind(fourSpaceIndented)).toBeUndefined();
    expect(getLineIndentKind(tabIndented)).toBeUndefined();

    const segs = splitParagraphIntoLines(`${oneSpaceLong}\n${fullWidthIndented}`);
    expect(segs[0]?.displayText.startsWith(' ')).toBe(false);
    expect(segs[0]?.indentKind).toBe('long');
    expect(segs[1]?.displayText.startsWith('\u3000\u3000')).toBe(true);
    expect(segs[1]?.indentKind).toBeUndefined();
  });

  it('排除独立链接、裸 URL、独立图片、纯符号分割线与伪项目符号前缀，但保留链接+长正文与正常中文叙事', () => {
    const standaloneMdLink = '[独立参考文档](https://example.com/docs)';
    const bareUrl = 'https://linux.do/t/topic/12345';
    const linkWithLongProse =
      '[官方文档](https://example.com/docs)详细介绍了阅读区排版与离线快照的兼容性规范和常见注意事项，建议升级前通读一遍。';
    const imageLed = '![架构图](https://example.com/arch.png)';
    const nestedImageLed = '[![缩略图](https://example.com/t.png)](https://example.com/o.png)';
    const divider = '——————————';
    const pseudoBullets = [
      '- 伪无序列表项说明内容非常长非常长非常长非常长非常长非常长非常长非常长非常长',
      '• 项目要点说明内容非常长非常长非常长非常长非常长非常长非常长非常长非常长非常长',
      '▪ 子项说明内容非常长非常长非常长非常长非常长非常长非常长非常长非常长非常长非常长',
      '▸ 展开提示内容非常长非常长非常长非常长非常长非常长非常长非常长非常长非常长非常长',
      '✅ 已完成事项内容非常长非常长非常长非常长非常长非常长非常长非常长非常长非常长',
    ];
    const normalNarrative =
      '首先，我们需要核对本地离线快照的解析结果，确保单换行和多段落结构在阅读器中保持一致的排版层级。';

    expect(getLineIndentKind(standaloneMdLink)).toBeUndefined();
    expect(getLineIndentKind(bareUrl)).toBeUndefined();
    expect(getLineIndentKind(linkWithLongProse)).toBe('long');
    expect(getLineIndentKind(imageLed)).toBeUndefined();
    expect(getLineIndentKind(nestedImageLed)).toBeUndefined();
    expect(getLineIndentKind(divider)).toBeUndefined();
    for (const bullet of pseudoBullets) {
      expect(getLineIndentKind(bullet)).toBeUndefined();
    }
    expect(getLineIndentKind(normalNarrative)).toBe('long');
    expect(getParagraphIndentKind(`${normalNarrative}\n短尾行`)).toBe('long');
  });
});
