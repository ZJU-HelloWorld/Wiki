export const categories = ["开发环境", "编译与构建", "嵌入式系统", "通信协议", "软件框架", "硬件相关", "工具使用", "其他"];
export const sections = { environment: "环境及版本", problem: "问题描述", cause: "原因分析", solution: "解决方法" };
export const imageLimit = 2 * 1024 * 1024;

// Keep the complete record readable on GitHub, even without label synchronization.
export function formatBody(record) {
  const meta = { category: record.category, tags: record.tags };
  return "<!--hw:" + encodeURIComponent(JSON.stringify(meta)) + "-->\n" +
    [record.category, ...record.tags].map(t => "`" + t + "`").join(" ") + "\n\n" +
    Object.entries(sections).map(([k, name]) =>
      "<!--hw:" + k + "-->\n## " + name + "\n\n" + record[k].trim()
    ).join("\n\n");
}

export function parseBody(body = "") {
  const plain = { category: "其他", tags: [], problem: body };
  const match = body.replaceAll("\r\n", "\n").split(/<!--hw:([^\n]+?)-->/);
  if (match.length !== 11 || match[0]) return plain;
  try {
    const { category, tags } = JSON.parse(decodeURIComponent(match[1]));
    const record = { category, tags };
    if (!categories.includes(record.category) || !Array.isArray(record.tags) ||
        record.tags.some(t => typeof t !== "string")) return plain;
    let i = 3;
    for (const [key, title] of Object.entries(sections)) {
      if (match[i++] !== key) return plain;
      record[key] = match[i++].trim().replace("## " + title, "").trim();
    }
    return record;
  } catch {
    return plain;
  }
}
