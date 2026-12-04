// P0-8：聊天正文里的单个换行按换行显示（CommonMark 默认把它当空格）。
// 模型和用户都习惯用单换行分行，尤其是中文列表、地址、诗句。
// 等价于 remark-breaks：段落等行内内容里的 "\n" 变成 break 节点；
// 代码块、行内代码、公式不是 text 节点，不受影响。

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
}

function splitBreaks(node: MdNode): void {
  if (!node.children) return;
  const next: MdNode[] = [];
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string" && child.value.includes("\n")) {
      const lines = child.value.split(/\r?\n/);
      lines.forEach((line, index) => {
        if (index > 0) next.push({ type: "break" });
        if (line) next.push({ type: "text", value: line });
      });
      continue;
    }
    splitBreaks(child);
    next.push(child);
  }
  node.children = next;
}

export function remarkSoftBreaks() {
  return (tree: MdNode) => splitBreaks(tree);
}
