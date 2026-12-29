import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  buildCurlConfig,
  checkBundle,
  contentHash,
  DEFAULT_CURATED_DIR,
  gitBlobSha,
  hasJunkComponent,
  isValidLicenseFile,
  readSources,
  sanitizeSecretText,
  syncLocalBundle,
  validRel,
  validSkillName,
  vendorBundle,
} from "./vendor-curated-skills.mjs";

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, ...rel.split("/"));
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

function makeFakeGitHub(repoFilesByKey, rawOverrides = {}) {
  return async (url, { json = false } = {}) => {
    const treeMatch = url.match(
      /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/git\/trees\/([0-9a-f]{40})\?recursive=1$/,
    );
    if (treeMatch) {
      const key = `${treeMatch[1]}@${treeMatch[2]}`;
      const files = repoFilesByKey[key];
      if (!files) throw new Error(`unexpected tree request: ${key}`);
      const tree = Object.entries(files).map(([path, content]) => {
        const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
        return { type: "blob", path, size: buf.length, sha: gitBlobSha(buf) };
      });
      return json
        ? { truncated: false, tree }
        : Buffer.from(JSON.stringify({ truncated: false, tree }));
    }

    const rawMatch = url.match(
      /^https:\/\/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\/([0-9a-f]{40})\/(.+)$/,
    );
    if (rawMatch) {
      const key = `${rawMatch[1]}@${rawMatch[2]}`;
      const rel = rawMatch[3].split("/").map(decodeURIComponent).join("/");
      if (`${key}/${rel}` in rawOverrides) {
        const override = rawOverrides[`${key}/${rel}`];
        return Buffer.isBuffer(override) ? override : Buffer.from(override, "utf8");
      }
      const files = repoFilesByKey[key];
      if (!files || !(rel in files)) throw new Error(`unexpected raw request: ${key}/${rel}`);
      const content = files[rel];
      return Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    }

    throw new Error(`unexpected url: ${url}`);
  };
}

test("repository curated-skills passes offline check with expected 26 compliant skills and Core frontmatter", () => {
  const problems = checkBundle({ curatedDir: DEFAULT_CURATED_DIR });
  assert.deepEqual(problems, []);

  const manifest = JSON.parse(readFileSync(join(DEFAULT_CURATED_DIR, "manifest.json"), "utf8"));
  assert.equal(manifest.version, 1);
  assert.equal(manifest.skills.length, 26);

  const localSkills = manifest.skills.filter((s) => s.local);
  assert.equal(localSkills.length, 7);

  for (const s of manifest.skills) {
    assert.ok(
      ["MIT", "Apache-2.0", "BSD-3-Clause"].includes(s.license),
      `unexpected license for ${s.name}: ${s.license}`,
    );
    assert.ok(
      !["pdf", "docx", "pptx", "xlsx", "remotion-best-practices"].includes(s.name),
      `forbidden proprietary skill leaked into manifest: ${s.name}`,
    );
    if (s.local) {
      const md = readFileSync(join(DEFAULT_CURATED_DIR, "entries", s.dir, "SKILL.md"), "utf8");
      assert.match(md, /^platforms:\s*\[macos,\s*linux,\s*windows\]$/m, `${s.name} missing platforms`);
    } else {
      assert.match(s.commit, /^[0-9a-f]{40}$/, `${s.name} must pin a 40-char SHA`);
    }
  }
});

test("validRel and validSkillName reject traversal, Windows reserved names, trailing dot/space, and reserved metadata filename", () => {
  assert.equal(validSkillName("evidence-gate"), true);
  assert.equal(validSkillName("con"), false);
  assert.equal(validSkillName("nul.txt"), false);
  assert.equal(validSkillName("com1"), false);
  assert.equal(validSkillName("lpt9"), false);
  assert.equal(validSkillName("trailing."), false);
  assert.equal(validSkillName("trailing "), false);
  assert.equal(validSkillName(".hermes-bundled-skill.json"), false);

  assert.equal(validRel("SKILL.md"), true);
  assert.equal(validRel("references/sub/doc-1.md"), true);
  assert.equal(validRel(""), false);
  assert.equal(validRel("/SKILL.md"), false);
  assert.equal(validRel("../secret.txt"), false);
  assert.equal(validRel("references/../SKILL.md"), false);
  assert.equal(validRel("./SKILL.md"), false);
  assert.equal(validRel("a\\b.md"), false);
  assert.equal(validRel("bad:name.md"), false);
  assert.equal(validRel("中文.md"), false);
  assert.equal(validRel("CON.md"), false);
  assert.equal(validRel("references/aux"), false);
  assert.equal(validRel("references/lpt1.txt"), false);
  assert.equal(validRel("references/bad."), false);
  assert.equal(validRel("references/bad "), false);
  assert.equal(validRel(".hermes-bundled-skill.json"), false);
  assert.equal(validRel("sub/.hermes-bundled-skill.json"), false);
  assert.equal(validRel(`${"a/".repeat(16)}x.md`), false);
});

test("P0 regression: refuses unvalidated manifest names and symlinked vendor root without deleting outside files", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "hermes-vendor-p0-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const outsideDir = join(tmp, "precious-outside");
  writeFiles(outsideDir, { "keep.txt": "must survive" });

  // Case 1: Malicious traversal name in existing manifest.json must fail before any deletion
  const dirTraversal = join(tmp, "curated-traversal");
  writeFiles(dirTraversal, {
    "entries/LICENSE": "MIT\n",
    "entries/ok-skill/SKILL.md": "---\nname: ok-skill\n---\n# OK\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "ok-skill", name: "ok-skill", category: "productivity", hint: "ok" }],
        },
      ],
    }),
    "manifest.json": JSON.stringify({
      version: 1,
      skills: [
        {
          name: "../../precious-outside",
          repo: "hermes-cn",
          commit: "local",
          dir: "bad",
          category: "productivity",
          url: "",
          license: "MIT",
          licenseFile: "LICENSE",
          hint: "bad",
          local: true,
          files: [],
          hash: "0".repeat(64),
        },
      ],
    }),
  });
  mkdirSync(join(dirTraversal, "vendor"), { recursive: true });

  assert.throws(() => syncLocalBundle({ curatedDir: dirTraversal }), /invalid skill name/);
  assert.equal(readFileSync(join(outsideDir, "keep.txt"), "utf8"), "must survive");

  // Case 2: Symlinked vendor/ root must be refused by vendorBundle, syncLocalBundle, and checkBundle
  const dirSymlink = join(tmp, "curated-symlink");
  writeFiles(dirSymlink, {
    "entries/LICENSE": "MIT\n",
    "entries/ok-skill/SKILL.md": "---\nname: ok-skill\n---\n# OK\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "ok-skill", name: "ok-skill", category: "productivity", hint: "ok" }],
        },
      ],
    }),
  });
  symlinkSync(outsideDir, join(dirSymlink, "vendor"));

  await assert.rejects(() => vendorBundle({ curatedDir: dirSymlink, quiet: true }), /symlink/);
  assert.throws(() => syncLocalBundle({ curatedDir: dirSymlink }), /symlink/);
  assert.ok(checkBundle({ curatedDir: dirSymlink }).some((p) => p.includes("symlink")));
  assert.equal(readFileSync(join(outsideDir, "keep.txt"), "utf8"), "must survive");
});

test("readSources rejects forbidden proprietary licenses and non-40-char commits", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hermes-vendor-license-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const checkInvalid = (sourcesObj, pattern) => {
    writeFiles(dir, { "sources.json": JSON.stringify(sourcesObj) });
    assert.throws(() => readSources({ curatedDir: dir }), pattern);
  };

  checkInvalid(
    {
      sources: [
        {
          repo: "anthropics/skills",
          commit: "a".repeat(40),
          license: { spdx: "LicenseRef-Anthropic-Proprietary", file: "LICENSE.txt" },
          skills: [{ dir: "skills/pdf", name: "pdf", category: "productivity", hint: "pdf" }],
        },
      ],
    },
    /forbidden proprietary license/,
  );

  checkInvalid(
    {
      sources: [
        {
          repo: "remotion-dev/skills",
          commit: "b".repeat(40),
          license: { spdx: "LicenseRef-Remotion", file: "LICENSE" },
          skills: [
            { dir: "skills/remotion", name: "remotion-best-practices", category: "media", hint: "remotion" },
          ],
        },
      ],
    },
    /forbidden proprietary license/,
  );

  checkInvalid(
    {
      sources: [
        {
          repo: "example/gpl-repo",
          commit: "c".repeat(40),
          license: { spdx: "GPL-3.0-only", file: "LICENSE" },
          skills: [{ dir: "skills/demo", name: "demo", category: "productivity", hint: "demo" }],
        },
      ],
    },
    /not in allowed SPDX list/,
  );

  checkInvalid(
    {
      sources: [
        {
          repo: "example/short-sha",
          commit: "deadbeef",
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "skills/demo", name: "demo", category: "productivity", hint: "demo" }],
        },
      ],
    },
    /full 40-char SHA/,
  );
});

test("P1 #11 regression: verifies git blob sha1 on remote LICENSE/NOTICE and checks local/inline licenses, notice, and remote URL offline", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hermes-vendor-lic-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const commit = "2".repeat(40);
  writeFiles(dir, {
    "entries/LICENSE": "MIT License Local v1\n",
    "entries/local-one/SKILL.md": "---\nname: local-one\n---\n# Local\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "local-one", name: "local-one", category: "productivity", hint: "local" }],
        },
        {
          repo: "upstream/apache-kit",
          commit,
          license: { spdx: "Apache-2.0", file: "LICENSE", notice: ["NOTICE"] },
          skills: [
            {
              dir: "skills/kit",
              name: "apache-kit",
              category: "software-development",
              hint: "apache kit",
            },
          ],
        },
        {
          repo: "upstream/inline-mit",
          commit,
          license: { spdx: "MIT", file: "LICENSE", text: "MIT Inline Text\n" },
          skills: [
            {
              dir: "skills/inline",
              name: "inline-mit",
              category: "web-development",
              hint: "inline mit",
            },
          ],
        },
      ],
    }),
  });

  const baseRepos = {
    [`upstream/apache-kit@${commit}`]: {
      LICENSE: "Apache-2.0 Verbatim\n",
      NOTICE: "Required Notice\n",
      "skills/kit/SKILL.md": "---\nname: apache-kit\n---\n# Kit\n",
    },
    [`upstream/inline-mit@${commit}`]: {
      "skills/inline/SKILL.md": "---\nname: inline-mit\n---\n# Inline\n",
    },
  };

  // Tampered remote LICENSE fails blob sha1 check
  await assert.rejects(
    () =>
      vendorBundle({
        curatedDir: dir,
        httpGet: makeFakeGitHub(baseRepos, {
          [`upstream/apache-kit@${commit}/LICENSE`]: "Tampered License\n",
        }),
        quiet: true,
      }),
    /git blob sha1/,
  );

  // Tampered remote NOTICE fails blob sha1 check
  await assert.rejects(
    () =>
      vendorBundle({
        curatedDir: dir,
        httpGet: makeFakeGitHub(baseRepos, {
          [`upstream/apache-kit@${commit}/NOTICE`]: "Tampered Notice\n",
        }),
        quiet: true,
      }),
    /git blob sha1/,
  );

  // Clean fetch passes
  await vendorBundle({ curatedDir: dir, httpGet: makeFakeGitHub(baseRepos), quiet: true });
  assert.deepEqual(checkBundle({ curatedDir: dir }), []);

  // Editing shared entries/LICENSE is caught by --check
  writeFileSync(join(dir, "entries/LICENSE"), "MIT License Local v2\n");
  assert.ok(
    checkBundle({ curatedDir: dir }).some((p) => p.includes("local-one") && p.includes("LICENSE")),
  );
  writeFileSync(join(dir, "entries/LICENSE"), "MIT License Local v1\n");

  // Tampering inline license.text in vendor/ (even if manifest hash were recomputed) is caught by --check
  const origInlineLic = readFileSync(join(dir, "vendor/inline-mit/LICENSE"), "utf8");
  writeFileSync(join(dir, "vendor/inline-mit/LICENSE"), "MIT Changed\n");
  assert.ok(
    checkBundle({ curatedDir: dir }).some((p) => p.includes("differs from sources.json license.text")),
  );
  writeFileSync(join(dir, "vendor/inline-mit/LICENSE"), origInlineLic);

  // Tampering remote URL or manifest version is caught by --check
  const manifestPath = join(dir, "manifest.json");
  const origManifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const badUrlManifest = structuredClone(origManifest);
  badUrlManifest.skills.find((s) => s.name === "apache-kit").url = "https://evil.example/repo";
  writeFileSync(manifestPath, JSON.stringify(badUrlManifest, null, 2));
  assert.ok(checkBundle({ curatedDir: dir }).some((p) => p.includes("does not match expected pinned URL")));

  const badVerManifest = structuredClone(origManifest);
  badVerManifest.version = 99;
  writeFileSync(manifestPath, JSON.stringify(badVerManifest, null, 2));
  assert.ok(checkBundle({ curatedDir: dir }).some((p) => p.includes("unsupported manifest.json version")));
});

test("P1 #12 regression: buildCurlConfig formats headers for stdin -K - and sanitizeSecretText redacts tokens", () => {
  const cfg = buildCurlConfig({
    "User-Agent": "hermes-cn",
    Authorization: "Bearer ghp_supersecret123",
  });
  assert.match(cfg, /^header = "User-Agent: hermes-cn"$/m);
  assert.match(cfg, /^header = "Authorization: Bearer ghp_supersecret123"$/m);
  assert.throws(() => buildCurlConfig({ Authorization: "Bearer bad\nurl = evil" }), /newline/);

  const leaked = "Error: curl failed Authorization: Bearer ghp_secretToken_999 (exit 22)";
  const clean = sanitizeSecretText(leaked);
  assert.equal(clean.includes("ghp_secretToken_999"), false);
  assert.match(clean, /\[REDACTED\]/);
});

test("vendorBundle supports composite entry + into:references + extras/shared, no-op --sync-local without churn, and tamper detection", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hermes-vendor-composite-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const commit = "1".repeat(40);
  writeFiles(dir, {
    "entries/LICENSE": "MIT License\nCopyright (c) Hermes CN\n",
    "entries/meta-one/SKILL.md": "---\nname: meta-one\ndescription: Local skill.\n---\n# Meta\n",
    "entries/composite-entry.md":
      "---\nname: composite-kit\ndescription: Composite skill.\n---\n# Composite\nSee references/.\n",
    "entries/composite-kit/scripts/helper.py": "print('helper v1')\n",
    "entries/shared-owner/scripts/common.py": "VALUE = 1\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [
            {
              dir: "meta-one",
              name: "meta-one",
              category: "productivity",
              hint: "本地第一方元技能测试",
            },
          ],
        },
        {
          repo: "upstream/pack",
          commit,
          license: { spdx: "Apache-2.0", file: "LICENSE", notice: ["NOTICE"] },
          skills: [
            {
              dir: "skills/pack",
              name: "composite-kit",
              category: "software-development",
              entry: "composite-entry.md",
              into: "references",
              extras: ["scripts"],
              shared: ["shared-owner/scripts/common.py"],
              hint: "组合打包技能测试：入口加 references 上游原文",
            },
          ],
        },
      ],
    }),
  });

  const httpGet = makeFakeGitHub({
    [`upstream/pack@${commit}`]: {
      LICENSE: "Apache License 2.0\n",
      NOTICE: "Upstream Notice\n",
      "skills/pack/topic-a/SKILL.md": "# Topic A\n",
      "skills/pack/topic-b.md": "# Topic B\n",
      "skills/pack/ignore.png": Buffer.from([0x89, 0x50, 0x4e, 0x47]),
    },
  });

  const { manifest } = await vendorBundle({ curatedDir: dir, httpGet, quiet: true });
  assert.equal(manifest.skills.length, 2);
  assert.deepEqual(checkBundle({ curatedDir: dir }), []);

  // P2 regression: re-running --sync-local with no changes must NOT delete & rebuild local directories
  const metaInoBefore = statSync(join(dir, "vendor/meta-one")).ino;
  const compInoBefore = statSync(join(dir, "vendor/composite-kit")).ino;
  syncLocalBundle({ curatedDir: dir });
  assert.equal(statSync(join(dir, "vendor/meta-one")).ino, metaInoBefore);
  assert.equal(statSync(join(dir, "vendor/composite-kit")).ino, compInoBefore);

  // Editing local entry makes checkBundle fail until --sync-local runs
  writeFileSync(
    join(dir, "entries/meta-one/SKILL.md"),
    "---\nname: meta-one\ndescription: Local skill v2.\n---\n# Meta v2\n",
  );
  writeFileSync(join(dir, "entries/composite-kit/scripts/helper.py"), "print('helper v2')\n");
  const drift = checkBundle({ curatedDir: dir });
  assert.ok(drift.some((p) => p.includes("meta-one")), `expected meta-one drift: ${drift}`);
  assert.ok(drift.some((p) => p.includes("composite-kit")), `expected composite-kit drift: ${drift}`);

  syncLocalBundle({ curatedDir: dir });
  assert.deepEqual(checkBundle({ curatedDir: dir }), []);
  assert.equal(
    readFileSync(join(dir, "vendor/composite-kit/scripts/helper.py"), "utf8"),
    "print('helper v2')\n",
  );
  assert.equal(
    readFileSync(join(dir, "vendor/composite-kit/references/topic-a/SKILL.md"), "utf8"),
    "# Topic A\n",
  );
  assert.equal(existsSync(join(dir, "vendor/composite-kit/references/ignore.png")), false);

  // Tampering an upstream vendored file is caught by both checkBundle and syncLocalBundle
  writeFileSync(join(dir, "vendor/composite-kit/references/topic-b.md"), "# Tampered\n");
  const tampered = checkBundle({ curatedDir: dir });
  assert.ok(tampered.some((p) => p.includes("sha256 mismatch")), `expected sha256 mismatch: ${tampered}`);
  assert.throws(() => syncLocalBundle({ curatedDir: dir }), /upstream file modified/);
});

test("vendorBundle enforces per-file and total size caps and contentHash determinism", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hermes-vendor-limits-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  writeFiles(dir, {
    "entries/LICENSE": "MIT\n",
    "entries/big-one/SKILL.md": "x".repeat(500),
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "big-one", name: "big-one", category: "productivity", hint: "cap test" }],
        },
      ],
    }),
  });

  await assert.rejects(
    () => vendorBundle({ curatedDir: dir, maxFileBytes: 100, quiet: true }),
    /exceeds 100 bytes/,
  );

  await assert.rejects(
    () => vendorBundle({ curatedDir: dir, maxTotalBytes: 200, quiet: true }),
    /exceeds 200 bytes/,
  );

  const h1 = contentHash([
    { path: "b.md", data: Buffer.from("beta") },
    { path: "a.md", data: Buffer.from("alpha") },
  ]);
  const h2 = contentHash([
    { path: "a.md", data: Buffer.from("alpha") },
    { path: "b.md", data: Buffer.from("beta") },
  ]);
  assert.equal(h1, h2);
  assert.equal(h1.length, 64);
});

test("R3 P1 #2/#8/#9 & P2 regressions: standalone licenseFile, oversized SKILL.md, manifest rollback, upstream pin drift under --sync-local, junk paths, and true manifest no-op", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hermes-vendor-r3-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // P1 #9: SKILL.md cannot pose as licenseFile; notice cannot overlap SKILL.md or LICENSE
  assert.equal(isValidLicenseFile("LICENSE"), true);
  assert.equal(isValidLicenseFile("LICENSE.txt"), true);
  assert.equal(isValidLicenseFile("COPYING.md"), true);
  assert.equal(isValidLicenseFile("SKILL.md"), false);
  assert.equal(isValidLicenseFile("README.md"), false);
  assert.equal(hasJunkComponent("scripts/__pycache__/a.pyc"), true);
  assert.equal(hasJunkComponent("node_modules/pkg/index.js"), true);
  assert.equal(hasJunkComponent(".DS_Store"), true);
  assert.equal(hasJunkComponent("references/guide.md"), false);

  const badLicDir = join(dir, "bad-lic");
  writeFiles(badLicDir, {
    "entries/ok/SKILL.md": "---\nname: ok\n---\n# OK\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "SKILL.md" },
          skills: [{ dir: "ok", name: "ok", category: "productivity", hint: "bad lic" }],
        },
      ],
    }),
  });
  assert.throws(() => readSources({ curatedDir: badLicDir }), /standalone license\.file/);

  // P1 #2 (item 3): oversized upstream SKILL.md must fail instead of shipping license-only skill
  const commit1 = "a".repeat(40);
  const commit2 = "b".repeat(40);
  const workDir = join(dir, "work");
  writeFiles(workDir, {
    "entries/LICENSE": "MIT\n",
    "entries/local-a/SKILL.md": "---\nname: local-a\n---\n# Local A\n",
    "entries/comp-entry.md": "---\nname: comp-a\n---\n# Comp A\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "local-a", name: "local-a", category: "productivity", hint: "local a" }],
        },
        {
          repo: "upstream/ext",
          commit: commit1,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [
            {
              dir: "skills/ext",
              name: "ext-a",
              category: "software-development",
              hint: "ext a",
            },
          ],
        },
        {
          repo: "upstream/comp",
          commit: commit1,
          license: { spdx: "Apache-2.0", file: "LICENSE" },
          skills: [
            {
              dir: "skills/comp",
              name: "comp-a",
              category: "software-development",
              entry: "comp-entry.md",
              into: "references",
              hint: "comp a",
            },
          ],
        },
      ],
    }),
  });

  const oversizedHttp = makeFakeGitHub({
    [`upstream/ext@${commit1}`]: {
      LICENSE: "MIT\n",
      "skills/ext/SKILL.md": "x".repeat(500),
    },
    [`upstream/comp@${commit1}`]: {
      LICENSE: "Apache-2.0\n",
      "skills/comp/ref.md": "# Ref\n",
    },
  });
  await assert.rejects(
    () => vendorBundle({ curatedDir: workDir, httpGet: oversizedHttp, maxFileBytes: 200, quiet: true }),
    /SKILL\.md.*exceeds 200/,
  );

  // Clean v1 vendor
  const goodHttp = makeFakeGitHub({
    [`upstream/ext@${commit1}`]: {
      LICENSE: "MIT\n",
      "skills/ext/SKILL.md": "---\nname: ext-a\n---\n# Ext v1\n",
    },
    [`upstream/comp@${commit1}`]: {
      LICENSE: "Apache-2.0\n",
      "skills/comp/ref.md": "# Ref v1\n",
    },
  });
  await vendorBundle({ curatedDir: workDir, httpGet: goodHttp, quiet: true });
  assert.deepEqual(checkBundle({ curatedDir: workDir }), []);

  // P2 #4: true no-op --sync-local does not rewrite manifest.json when nothing changed
  const manifestInoBefore = statSync(join(workDir, "manifest.json")).ino;
  syncLocalBundle({ curatedDir: workDir });
  assert.equal(statSync(join(workDir, "manifest.json")).ino, manifestInoBefore);

  // P1 #2 (item 2): if writing manifest.json fails during vendorBundle, previous vendor/ is rolled back cleanly
  writeFileSync(join(workDir, "entries/local-a/SKILL.md"), "---\nname: local-a\n---\n# Local v2\n");
  await assert.rejects(
    () =>
      vendorBundle({
        curatedDir: workDir,
        httpGet: goodHttp,
        writeManifest: () => {
          throw new Error("simulated disk full on manifest");
        },
        quiet: true,
      }),
    /simulated disk full on manifest/,
  );
  assert.equal(
    readFileSync(join(workDir, "vendor/local-a/SKILL.md"), "utf8"),
    "---\nname: local-a\n---\n# Local A\n",
  );
  writeFileSync(join(workDir, "entries/local-a/SKILL.md"), "---\nname: local-a\n---\n# Local A\n");
  assert.deepEqual(checkBundle({ curatedDir: workDir }), []);

  // P1 #8: changing upstream commit on composite skill and running --sync-local MUST be rejected
  const sourcesObj = JSON.parse(readFileSync(join(workDir, "sources.json"), "utf8"));
  sourcesObj.sources[2].commit = commit2;
  writeFileSync(join(workDir, "sources.json"), JSON.stringify(sourcesObj, null, 2));
  assert.throws(
    () => syncLocalBundle({ curatedDir: workDir }),
    /upstream field "commit" changed.*run full/,
  );
});

test("R4 P1 #3 & P2 #1/#3 regressions: --check rejects 0-byte required files, strict boolean local, and first-time --sync-local rollback", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "hermes-vendor-r4-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const commit = "c".repeat(40);
  const sha256Hex = (buf) => createHash("sha256").update(buf).digest("hex");

  // Helper to build a valid vendored Apache skill with NOTICE, then zero out one chosen file + update hashes
  async function assertZeroByteRejected(targetFile) {
    const sub = join(dir, `zero-${targetFile.replace(/[^a-z0-9]/gi, "_")}`);
    writeFiles(sub, {
      "entries/LICENSE": "MIT\n",
      "sources.json": JSON.stringify({
        sources: [
          {
            repo: "upstream/zero-kit",
            commit,
            license: { spdx: "Apache-2.0", file: "LICENSE", notice: ["NOTICE"] },
            skills: [
              {
                dir: "skills/zk",
                name: "zero-kit",
                category: "productivity",
                hint: "zero byte check",
              },
            ],
          },
        ],
      }),
    });
    const httpGet = makeFakeGitHub({
      [`upstream/zero-kit@${commit}`]: {
        LICENSE: "Apache 2.0\n",
        NOTICE: "Copyright Notice\n",
        "skills/zk/SKILL.md": "---\nname: zero-kit\n---\n# Body\n",
      },
    });
    await vendorBundle({ curatedDir: sub, httpGet, quiet: true });
    assert.deepEqual(checkBundle({ curatedDir: sub }), []);

    // Truncate targetFile to 0 bytes AND rewrite manifest sha256/bytes/contentHash so only non-empty check catches it
    writeFileSync(join(sub, "vendor/zero-kit", targetFile), Buffer.alloc(0));
    const manifestPath = join(sub, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const skill = manifest.skills[0];
    const buffers = skill.files.map((f) => {
      const data = readFileSync(join(sub, "vendor/zero-kit", f.path));
      f.bytes = data.length;
      f.sha256 = sha256Hex(data);
      return { path: f.path, data };
    });
    skill.hash = contentHash(buffers);
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    const problems = checkBundle({ curatedDir: sub });
    assert.ok(
      problems.some((p) => p.includes("missing non-empty") || p.includes("missing or empty")),
      `expected 0-byte rejection for ${targetFile}, got: ${JSON.stringify(problems)}`,
    );
  }

  await assertZeroByteRejected("SKILL.md");
  await assertZeroByteRejected("LICENSE");
  await assertZeroByteRejected("NOTICE");

  // P2 #1: non-boolean `local` values ("false", null) MUST be rejected in sources.json and manifest.json
  for (const badLocal of ["false", null, 1]) {
    const badSrcDir = join(dir, `bad-local-src-${String(badLocal)}`);
    writeFiles(badSrcDir, {
      "entries/a/SKILL.md": "---\nname: a\n---\n# A\n",
      "entries/LICENSE": "MIT\n",
      "sources.json": JSON.stringify({
        sources: [
          {
            repo: "hermes-cn",
            commit: "local",
            local: badLocal,
            license: { spdx: "MIT", file: "LICENSE" },
            skills: [{ dir: "a", name: "a", category: "productivity", hint: "bad" }],
          },
        ],
      }),
    });
    assert.throws(() => readSources({ curatedDir: badSrcDir }), /expected boolean for "local"/);
  }

  // P2 #3: first-time --sync-local failure leaves NO half-written manifest.json behind
  const freshDir = join(dir, "fresh-rollback");
  writeFiles(freshDir, {
    "entries/LICENSE": "MIT\n",
    "entries/loc/SKILL.md": "---\nname: loc\n---\n# Loc\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "loc", name: "loc", category: "productivity", hint: "loc" }],
        },
        {
          repo: "upstream/unvendored",
          commit,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "skills/u", name: "unvendored", category: "productivity", hint: "u" }],
        },
      ],
    }),
  });
  assert.throws(() => syncLocalBundle({ curatedDir: freshDir }), /remote skill not yet vendored/);
  assert.equal(existsSync(join(freshDir, "manifest.json")), false);

  // R5 P2 #3: explicit skill.local disagreeing with source.local must be rejected (never silently dropped)
  const disagreeDir = join(dir, "local-disagree");
  writeFiles(disagreeDir, {
    "entries/a/SKILL.md": "---\nname: a\n---\n# A\n",
    "entries/LICENSE": "MIT\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "a", name: "a", category: "productivity", hint: "x", local: false }],
        },
      ],
    }),
  });
  assert.throws(
    () => readSources({ curatedDir: disagreeDir }),
    /skill\.local \(false\) disagrees with source\.local \(true\)/,
  );

  // R5 P1 #2a: dangling symlink at manifest.json must be rejected and NEVER deleted by rollback
  const danglingDir = join(dir, "dangling-manifest");
  writeFiles(danglingDir, {
    "entries/LICENSE": "MIT\n",
    "entries/loc/SKILL.md": "---\nname: loc\n---\n# Loc\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "loc", name: "loc", category: "productivity", hint: "loc" }],
        },
      ],
    }),
  });
  const danglingManifest = join(danglingDir, "manifest.json");
  symlinkSync(join(danglingDir, "nonexistent-target.json"), danglingManifest);
  assert.throws(() => syncLocalBundle({ curatedDir: danglingDir }), /symlink/);
  // Confirm dangling symlink is still present on disk (lstat succeeds)
  assert.equal(lstatSync(danglingManifest).isSymbolicLink(), true);

  // R5 P1 #2b: pre-write failure does NOT delete a concurrent writer's manifest.json
  const concurrentDir = join(dir, "concurrent-manifest");
  writeFiles(concurrentDir, {
    "entries/LICENSE": "MIT\n",
    "entries/loc/SKILL.md": "---\nname: loc\n---\n# Loc\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "loc", name: "loc", category: "productivity", hint: "loc" }],
        },
      ],
    }),
  });
  assert.throws(
    () =>
      syncLocalBundle({
        curatedDir: concurrentDir,
        writeManifest: (p) => {
          // Simulate another writer racing in before our writeManifest succeeds
          writeFileSync(p, '{"version":1,"skills":[],"concurrentOwner":true}\n');
          throw new Error("simulated write failure before commit");
        },
      }),
    /simulated write failure before commit/,
  );
  assert.equal(
    readFileSync(join(concurrentDir, "manifest.json"), "utf8"),
    '{"version":1,"skills":[],"concurrentOwner":true}\n',
  );

  // P2 #3 & R5 P1 #2c: when THIS transaction commits manifest.json and post-write checkBundle fails
  // (e.g. entries drifted), rollback cleans ONLY the manifest this transaction created AND rolls back vendor/.
  const freshLocalOnly = join(dir, "fresh-local-fail");
  writeFiles(freshLocalOnly, {
    "entries/LICENSE": "MIT\n",
    "entries/loc/SKILL.md": "---\nname: loc\n---\n# Loc\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "loc", name: "loc", category: "productivity", hint: "loc" }],
        },
      ],
    }),
  });
  assert.throws(
    () =>
      syncLocalBundle({
        curatedDir: freshLocalOnly,
        writeManifest: (p, data) => {
          writeFileSync(p, data);
          // Edit entries/ right after manifest write so post-write checkBundle fails while vendor/loc still matches this txn
          writeFileSync(join(freshLocalOnly, "entries/loc/SKILL.md"), "---\nname: loc\n---\n# Drifted\n");
        },
      }),
    /differs from vendor\/loc\/SKILL\.md/,
  );
  assert.equal(existsSync(join(freshLocalOnly, "manifest.json")), false);
  assert.equal(existsSync(join(freshLocalOnly, "vendor/loc")), false);

  // R6 P1 #1a: exclusive `.curated-skills.lock` rejects concurrent vendor/sync without touching holder's lock
  const lockedDir = join(dir, "locked-curated");
  writeFiles(lockedDir, {
    "entries/LICENSE": "MIT\n",
    "entries/loc/SKILL.md": "---\nname: loc\n---\n# Loc\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "loc", name: "loc", category: "productivity", hint: "loc" }],
        },
      ],
    }),
  });
  const lockFile = join(lockedDir, ".curated-skills.lock");
  writeFileSync(lockFile, "other-holder-token\n");
  assert.throws(() => syncLocalBundle({ curatedDir: lockedDir }), /holds lock/);
  await assert.rejects(() => vendorBundle({ curatedDir: lockedDir, quiet: true }), /holds lock/);
  assert.equal(readFileSync(lockFile, "utf8"), "other-holder-token\n");
  assert.equal(existsSync(join(lockedDir, "manifest.json")), false);

  // R6 P1 #1b: rollback refuses to overwrite/delete a skill directory modified concurrently to v3
  const raceDir = join(dir, "race-rollback");
  writeFiles(raceDir, {
    "entries/LICENSE": "MIT\n",
    "entries/loc/SKILL.md": "---\nname: loc\n---\n# v1\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "loc", name: "loc", category: "productivity", hint: "loc" }],
        },
      ],
    }),
  });
  syncLocalBundle({ curatedDir: raceDir });
  writeFileSync(join(raceDir, "entries/loc/SKILL.md"), "---\nname: loc\n---\n# v2\n");
  assert.throws(
    () =>
      syncLocalBundle({
        curatedDir: raceDir,
        writeManifest: () => {
          // Simulate another writer publishing v3 into vendor/loc before our rollback runs
          writeFileSync(join(raceDir, "vendor/loc/SKILL.md"), "---\nname: loc\n---\n# v3-winner\n");
          throw new Error("writer A failed on manifest");
        },
      }),
    /on-disk hash changed since commit/,
  );
  assert.equal(
    readFileSync(join(raceDir, "vendor/loc/SKILL.md"), "utf8"),
    "---\nname: loc\n---\n# v3-winner\n",
  );

  // R7 P1 #1: validSkillName rejects JUNK_DIRS/JUNK_FILES (`node_modules`, `__pycache__`, `desktop.ini`, `.venv`)
  // and rollback unfiltered hash detects concurrent writes inside `.venv/notes.md` without deleting them!
  assert.equal(validSkillName("node_modules"), false);
  assert.equal(validSkillName("__pycache__"), false);
  assert.equal(validSkillName("desktop.ini"), false);
  assert.equal(validSkillName("thumbs.db"), false);
  assert.equal(validSkillName(".venv"), false);

  const junkNameDir = join(dir, "junk-skill-name");
  writeFiles(junkNameDir, {
    "entries/LICENSE": "MIT\n",
    "entries/node_modules/SKILL.md": "---\nname: node_modules\n---\n# Bad\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "node_modules", name: "node_modules", category: "productivity", hint: "bad" }],
        },
      ],
    }),
  });
  assert.throws(() => readSources({ curatedDir: junkNameDir }), /invalid skill name/);

  const venvRaceDir = join(dir, "venv-race");
  writeFiles(venvRaceDir, {
    "entries/LICENSE": "MIT\n",
    "entries/loc/SKILL.md": "---\nname: loc\n---\n# v1\n",
    "sources.json": JSON.stringify({
      sources: [
        {
          repo: "hermes-cn",
          commit: "local",
          local: true,
          license: { spdx: "MIT", file: "LICENSE" },
          skills: [{ dir: "loc", name: "loc", category: "productivity", hint: "loc" }],
        },
      ],
    }),
  });
  syncLocalBundle({ curatedDir: venvRaceDir });
  writeFileSync(join(venvRaceDir, "entries/loc/SKILL.md"), "---\nname: loc\n---\n# v2\n");
  assert.throws(
    () =>
      syncLocalBundle({
        curatedDir: venvRaceDir,
        writeManifest: () => {
          // Concurrent process drops `.venv/notes.md` inside vendor/loc before rollback runs
          mkdirSync(join(venvRaceDir, "vendor/loc/.venv"), { recursive: true });
          writeFileSync(join(venvRaceDir, "vendor/loc/.venv/notes.md"), "keep-me\n");
          throw new Error("writer failed before manifest commit");
        },
      }),
    /on-disk hash changed since commit/,
  );
  assert.equal(
    readFileSync(join(venvRaceDir, "vendor/loc/.venv/notes.md"), "utf8"),
    "keep-me\n",
  );
});
