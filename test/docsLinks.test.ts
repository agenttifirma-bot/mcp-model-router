// Relative links, #anchors and `src/...` paths in the documentation must point
// at something that exists, so that a renamed file or heading fails CI.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const DOCS = ["README.md", "docs/architecture.md"];

const withoutCodeBlocks = (md: string): string => md.replace(/^[ \t]*```[\s\S]*?^[ \t]*```/gm, "");

/** Heading ids as GitHub generates them (no duplicate headings are used). */
function anchors(md: string): Set<string> {
  const headings = [...withoutCodeBlocks(md).matchAll(/^#{1,6} (.+)$/gm)];
  return new Set(
    headings.map(([, text]) =>
      text!
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}_\- ]/gu, "")
        .replace(/ /g, "-"),
    ),
  );
}

describe.each(DOCS)("%s", (doc) => {
  const md = withoutCodeBlocks(readFileSync(doc, "utf8"));

  it("has no broken relative links or anchors", () => {
    const targets = [...md.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!).filter((t) => !/^https?:/.test(t));
    expect(targets.length).toBeGreaterThan(0);
    const broken = targets.filter((target) => {
      const [path, anchor] = target.split("#");
      const file = path ? join(dirname(doc), path) : doc;
      if (!existsSync(file)) return true;
      return anchor !== undefined && !anchors(readFileSync(file, "utf8")).has(anchor);
    });
    expect(broken).toEqual([]);
  });

  it("names only source paths that exist", () => {
    const paths = [...md.matchAll(/`((?:src|test|examples)\/[\w./-]+)`/g)].map((m) => m[1]!);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((p) => !existsSync(p))).toEqual([]);
  });
});
