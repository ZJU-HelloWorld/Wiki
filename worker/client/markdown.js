import MarkdownIt from "markdown-it";
import hljs from "highlight.js/lib/core";
import cpp from "highlight.js/lib/languages/cpp";
import python from "highlight.js/lib/languages/python";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";

hljs.registerLanguage("cpp", cpp);
hljs.registerAliases(["c", "c++"], { languageName: "cpp" });
hljs.registerLanguage("python", python);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("json", json);

const md = new MarkdownIt({
  html: false,
  highlight(code, lang) {
    if (code.length > 20000 || !lang || !hljs.getLanguage(lang)) return "";
    return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
  },
});
export const escape = value => md.utils.escapeHtml(String(value ?? ""));
md.validateLink = href => /^(https?:\/\/|archive-image:)/i.test(href);
md.renderer.rules.link_open = (tokens, idx) => {
  const href = tokens[idx].attrGet("href");
  return /^https?:\/\//i.test(href)
    ? `<a target="_blank" rel="noopener noreferrer" href="${escape(href)}">` : "<a>";
};
// Fetch only archive uploads. Never fetch remote tracking pixels.
md.renderer.rules.image = (tokens, idx) => {
  const token = tokens[idx];
  const match = /^archive-image:([\w-]{43})$/.exec(token.attrGet("src"));
  return match ? `<img data-image="${match[1]}" alt="${escape(token.content)}">` : "[外部图片已隐藏]";
};
export const render = text => md.render(text || "");
