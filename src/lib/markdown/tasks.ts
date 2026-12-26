import { markdownLanguage } from '@codemirror/lang-markdown';

export interface PreviewTask {
  line: string;
  checked: boolean;
  offset?: number;
}

// Marked 的列表节点没有源码偏移。用 GFM 语法树在原文定位，按标记、行内容和出现次数核对，
// 避免把代码示例、同名子项或引用块里的标记误当成目标。
export function locateTasks(body: string, tasks: PreviewTask[]): void {
  if (!tasks.length) return;
  const groups = new Map<string, { tasks: PreviewTask[]; offsets: number[] }>();
  for (const task of tasks) {
    const group = groups.get(task.line) ?? { tasks: [], offsets: [] };
    group.tasks.push(task);
    groups.set(task.line, group);
  }
  markdownLanguage.parser.parse(body).iterate({
    enter({ name, from }) {
      if (name !== 'TaskMarker') return;
      const end = body.indexOf('\n', from);
      const line = body.slice(from, end === -1 ? undefined : end).trimEnd();
      groups.get(line)?.offsets.push(from + 1);
    },
  });
  for (const { tasks: matches, offsets } of groups.values()) {
    if (matches.length !== offsets.length) continue;
    matches.forEach((task, index) => {
      task.offset = offsets[index];
    });
  }
}
