import DOMPurify from 'dompurify';
import mermaid from 'mermaid';

// 配置是 Mermaid 的全局状态。切换文章或主题时也要串行，避免前一次绘制读到新配置。
let queue = Promise.resolve();
let nextId = 0;

export function renderDiagram(source: string, night: boolean, signal: AbortSignal): Promise<string | null> {
  const result = queue.then(async () => {
    // 不接受文稿指定的配置、外部图片、交互和样式资源。出错时预览保留原始代码。
    if (
      signal.aborted ||
      source.length > 50_000 ||
      /%%\s*\{|^\s*---\s*$|(?:^|[;\n])\s*click\s|(?:\bimg\s*:|!\[|<\s*(?:img|image|iframe|script|style)\b)|url\s*\(|@import|(?:https?|data|javascript|file):/im.test(
        source,
      )
    )
      return null;
    const styles = getComputedStyle(document.documentElement);
    const color = (name: string) => styles.getPropertyValue(`--abs-${name}`).trim();
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      htmlLabels: false,
      suppressErrorRendering: true,
      theme: 'base',
      themeVariables: {
        darkMode: night,
        background: color('paper'),
        primaryColor: color('blush-2'),
        primaryTextColor: color('ink'),
        primaryBorderColor: color('focus'),
        secondaryColor: color('mint-2'),
        tertiaryColor: color('butter-2'),
        lineColor: color('ink-soft'),
        textColor: color('ink'),
      },
      fontFamily: 'system-ui, sans-serif',
    });
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText = 'position:fixed;inset:0;visibility:hidden;pointer-events:none';
    document.body.append(host);
    try {
      const { svg } = await mermaid.render(`abs-diagram-${++nextId}`, source, host);
      if (signal.aborted) return null;
      // 用独立图片显示，图中的选择器、事件和 ID 不进入编辑器 DOM。
      const clean = DOMPurify.sanitize(svg, {
        RETURN_DOM_FRAGMENT: true,
        USE_PROFILES: { svg: true, svgFilters: true },
        FORBID_TAGS: ['foreignObject', 'image', 'script', 'a', 'animate', 'set'],
        FORBID_ATTR: ['href', 'xlink:href'],
      });
      const diagram = clean.querySelector('svg');
      if (!diagram) return null;
      // 保留图表本身的尺寸，小图不拉伸，宽图由预览区的 max-width 缩放。
      const { width, height } = diagram.viewBox.baseVal;
      if (width > 0 && height > 0) {
        diagram.setAttribute('width', String(width));
        diagram.setAttribute('height', String(height));
      }
      const xml = new XMLSerializer().serializeToString(diagram);
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
    } finally {
      host.remove();
    }
  });
  queue = result.then(
    () => {},
    () => {},
  );
  return result;
}
