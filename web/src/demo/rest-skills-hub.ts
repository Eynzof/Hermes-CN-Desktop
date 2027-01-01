import type { OfficialSkillInstallResponse, SkillInfo } from "@hermes/protocol";
import type { DemoStore } from "./store";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function handleSkillsHubRoute(
  store: DemoStore,
  pathname: string,
  method: string,
  url: URL,
  body: Record<string, unknown>,
): { handled: true; data: unknown } | { handled: false } {
  const installedSkillNames = new Set(store.skills.map((s) => s.name));

  if (pathname === "/api/skills/hub/official" && method === "GET") {
    const skills = store.v111.officialSkills.map((bundle) => ({
      ...clone(bundle.item),
      installed: installedSkillNames.has(bundle.item.name),
    }));
    return { handled: true, data: { skills } };
  }

  if (pathname === "/api/skills/hub/official/install" && method === "POST") {
    const identifier = String(body.identifier || "").trim();
    const bundle = store.v111.officialSkills.find(
      (b) => b.item.identifier === identifier || b.item.name === identifier,
    );
    if (!bundle) {
      throw new Error(`HTTP 404: official skill ${identifier} not found`);
    }
    const alreadyInstalled = store.skills.some((s) => s.name === bundle.item.name);
    if (!alreadyInstalled) {
      const nextSkill: SkillInfo = {
        name: bundle.item.name,
        description: bundle.item.description ?? "",
        category: bundle.item.category ?? "官方技能",
        enabled: true,
        provenance: "hub",
        usage: 0,
      };
      store.skills.unshift(nextSkill);
      store.skillContents[bundle.item.name] =
        bundle.files["SKILL.md"] ?? `# ${bundle.item.name}\n\n${bundle.item.description ?? ""}\n`;
    }
    bundle.item.installed = true;
    const resp: OfficialSkillInstallResponse = {
      ok: true,
      name: bundle.item.name,
      identifier: bundle.item.identifier,
      install_path: `/demo/.hermes/skills/${bundle.item.name}`,
      already_installed: alreadyInstalled,
      message: alreadyInstalled ? "技能已安装" : "已在演示内存中安装官方技能",
    };
    return { handled: true, data: resp };
  }

  if (pathname === "/api/skills/hub/preview" && method === "GET") {
    const identifier = (url.searchParams.get("identifier") ?? "").trim();
    const relFile = (url.searchParams.get("file") ?? "").trim();
    const filesMap = store.v111.hubFilesByIdentifier[identifier];
    const official = store.v111.officialSkills.find((b) => b.item.identifier === identifier);
    const community = store.v111.cnRegistrySkills.find((s) => s.identifier === identifier);
    const name = official?.item.name ?? community?.name ?? (identifier.split("/").pop() || identifier);

    if (relFile) {
      const content = filesMap?.[relFile];
      if (content === undefined) {
        throw new Error(`HTTP 404: file ${relFile} not found in ${identifier}`);
      }
      return {
        handled: true,
        data: {
          file: relFile,
          content,
          size_bytes: content.length,
          truncated: false,
          is_binary: false,
        },
      };
    }

    const effectiveFiles = filesMap ?? {
      "SKILL.md": `# ${name}\n\n${official?.item.description ?? community?.description ?? "演示技能说明。"}\n`,
    };
    return {
      handled: true,
      data: {
        name,
        description: official?.item.description ?? community?.description ?? "",
        source: official ? "official" : community?.source ?? "cn-registry",
        identifier,
        trust_level: official?.item.trust_level ?? community?.trust_level ?? "community",
        repo: official?.repo ?? community?.repo ?? null,
        tags: official?.item.tags ?? community?.tags ?? [],
        skill_md: effectiveFiles["SKILL.md"] ?? "",
        files: Object.keys(effectiveFiles),
        version: official?.version ?? community?.version ?? "1.1.1",
        license: official?.license ?? community?.license ?? "MIT",
        ...(community?.title_zh ? { title_zh: community.title_zh } : {}),
      },
    };
  }

  if (pathname === "/api/skills/hub/scan" && (method === "GET" || method === "POST")) {
    const identifier = (url.searchParams.get("identifier") ?? String(body.identifier ?? "")).trim();
    const report = store.v111.hubScansByIdentifier[identifier];
    if (report) {
      return { handled: true, data: clone(report) };
    }
    const name = identifier.split("/").pop() || identifier;
    return {
      handled: true,
      data: {
        name,
        identifier,
        source: identifier.startsWith("official/") ? "official" : "cn-registry",
        trust_level: identifier.startsWith("official/") ? "builtin" : "community",
        verdict: "safe",
        summary: "静态安全扫描通过：未发现敏感外连或危险执行模式。",
        policy: "allow",
        policy_reason: "静态安全扫描通过。",
        findings: [],
        severity_counts: { critical: 0, high: 0, medium: 0, low: 0 },
      },
    };
  }

  if (pathname === "/api/skills/hub/sources" && method === "GET") {
    const installed: Record<string, unknown> = {};
    for (const sk of store.skills) {
      installed[sk.name] = { name: sk.name, provenance: sk.provenance ?? "hub" };
    }
    return {
      handled: true,
      data: {
        sources: [
          {
            id: "cn-registry",
            label: "中文社区精选",
            available: true,
            searchable: true,
            count: store.v111.cnRegistrySkills.length,
            stale_expired: false,
            revoked: [],
          },
          {
            id: "official",
            label: "官方离线技能库",
            available: true,
            searchable: true,
            count: store.v111.officialSkills.length,
            stale_expired: false,
            revoked: [],
          },
        ],
        index_available: true,
        featured: clone(store.v111.cnRegistrySkills),
        installed,
      },
    };
  }

  if (pathname === "/api/skills/hub/search" && method === "GET") {
    const q = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const source = (url.searchParams.get("source") ?? "all").trim();
    const pool =
      source === "cn-registry"
        ? store.v111.cnRegistrySkills
        : [
            ...store.v111.cnRegistrySkills,
            ...store.v111.officialSkills.map((b) => ({
              name: b.item.name,
              description: b.item.description ?? "",
              source: "official",
              identifier: b.item.identifier,
              trust_level: b.item.trust_level ?? "builtin",
              repo: b.repo,
              tags: b.item.tags ?? [],
              category: b.item.category,
              version: b.version,
              license: b.license,
            })),
          ];
    const results = pool.filter((item) => {
      if (!q) return true;
      return `${item.name} ${item.description ?? ""} ${(item.tags ?? []).join(" ")}`
        .toLowerCase()
        .includes(q);
    });
    const installed: Record<string, unknown> = {};
    for (const sk of store.skills) installed[sk.name] = { name: sk.name };
    return {
      handled: true,
      data: {
        results: clone(results),
        source_counts: { "cn-registry": store.v111.cnRegistrySkills.length },
        timed_out: [],
        installed,
      },
    };
  }

  if (pathname === "/api/skills/hub/updates" && method === "GET") {
    return { handled: true, data: { updates: [] } };
  }

  if (pathname === "/api/skills/hub/install" && method === "POST") {
    const identifier = String(body.identifier || "").trim();
    const name = identifier.split("/").pop() || identifier || "demo-skill";
    if (!store.skills.some((s) => s.name === name)) {
      const cn = store.v111.cnRegistrySkills.find((c) => c.identifier === identifier);
      store.skills.unshift({
        name,
        description: cn?.description ?? "演示安装社区技能",
        category: cn?.category ?? "社区技能",
        enabled: true,
        provenance: "hub",
        usage: 0,
      });
      store.skillContents[name] =
        store.v111.hubFilesByIdentifier[identifier]?.["SKILL.md"] ?? `# ${name}\n`;
    }
    return {
      handled: true,
      data: { ok: true, name: `hub-install-${name}`, message: `已在演示内存中安装「${name}」` },
    };
  }

  if (pathname === "/api/skills/hub/update" && method === "POST") {
    return {
      handled: true,
      data: { ok: true, name: "hub-update", message: "所有技能均为最新版本" },
    };
  }

  if (pathname === "/api/skills/hub/uninstall" && method === "POST") {
    const name = String(body.name || "").trim();
    store.skills = store.skills.filter((s) => s.name !== name);
    for (const bundle of store.v111.officialSkills) {
      if (bundle.item.name === name) bundle.item.installed = false;
    }
    return {
      handled: true,
      data: { ok: true, name: `hub-uninstall-${name}`, message: `已从演示内存中卸载「${name}」` },
    };
  }

  if (pathname === "/api/skills" && method === "POST") {
    const name = String(body.name || "").trim();
    if (name && !store.skills.some((s) => s.name === name)) {
      store.skills.unshift({
        name,
        description: "演示模式新建或复制的自定义技能",
        category: typeof body.category === "string" ? body.category : "自定义",
        enabled: true,
        provenance: "agent",
        usage: 0,
      });
    }
    if (name) {
      store.skillContents[name] = String(body.content ?? `# ${name}\n`);
    }
    return {
      handled: true,
      data: { success: true, message: `已保存技能「${name}」`, path: `/demo/.hermes/skills/${name}/SKILL.md` },
    };
  }

  if (pathname === "/api/skills" && method === "DELETE") {
    const name = (url.searchParams.get("name") ?? String(body.name ?? "")).trim();
    const target = store.skills.find((s) => s.name === name);
    store.skills = store.skills.filter((s) => s.name !== name);
    for (const bundle of store.v111.officialSkills) {
      if (bundle.item.name === name) bundle.item.installed = false;
    }
    return {
      handled: true,
      data: {
        ok: true,
        name,
        provenance: target?.provenance === "agent" ? "agent" : "hub",
        message: `已在演示内存中删除「${name}」`,
      },
    };
  }

  if (pathname === "/api/skills/bundled" && method === "PUT") {
    const action = String(body.action || "");
    const names = Array.isArray(body.names) ? new Set(body.names.map(String)) : null;
    for (const sk of store.skills) {
      if (sk.provenance !== "bundled") continue;
      if (names && !names.has(sk.name)) continue;
      if (sk.name === "desktop-code-review" && (action === "off" || action === "disable")) continue;
      if (action === "off" || action === "disable") sk.enabled = false;
      if (action === "on" || action === "enable" || action === "restore") sk.enabled = true;
    }
    const bundled = store.skills.filter((s) => s.provenance === "bundled");
    return {
      handled: true,
      data: {
        off: action === "off",
        total: bundled.length,
        enabled: bundled.filter((s) => s.enabled).length,
        restore_disabled: [],
        essential: ["desktop-code-review"],
      },
    };
  }

  return { handled: false };
}
