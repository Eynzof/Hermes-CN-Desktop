// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { MarkdownText } from "./markdown-renderer";

it("renders single line breaks inside a paragraph", () => {
  const { container } = render(<MarkdownText text={"第一行\n第二行\n\n新段落"} />);
  const paragraphs = container.querySelectorAll("p");
  expect(paragraphs).toHaveLength(2);
  expect(paragraphs[0]!.querySelectorAll("br")).toHaveLength(1);
});

it("leaves code blocks untouched", () => {
  const { container } = render(<MarkdownText text={"```\na\nb\n```"} />);
  expect(container.querySelector("pre br")).toBeNull();
});
