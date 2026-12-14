// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { MarkdownText } from "./markdown-renderer";

// Static markup, like the other Markdown tests: a live React root here was
// never unmounted, and Streamdown work scheduled after the test could run once
// the jsdom environment was gone ("window is not defined").
function renderMarkdown(text: string) {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(<MarkdownText text={text} />);
  return container;
}

it("renders single line breaks inside a paragraph", () => {
  const container = renderMarkdown("第一行\n第二行\n\n新段落");
  const paragraphs = container.querySelectorAll("p");
  expect(paragraphs).toHaveLength(2);
  expect(paragraphs[0]!.querySelectorAll("br")).toHaveLength(1);
});

it("leaves code blocks untouched", () => {
  const container = renderMarkdown("```\na\nb\n```");
  expect(container.querySelector("pre br")).toBeNull();
});
