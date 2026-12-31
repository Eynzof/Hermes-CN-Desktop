import { useEffect, useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { fetchArtifactSandboxInfo } from "@/hooks/use-artifacts";

// srcdoc would inherit the desktop UI's script policy. Bind one private
// channel to a newly mounted opaque frame for each compiled/inline document.
export function useInlinePreview(
  frame: RefObject<HTMLIFrameElement | null>,
  html: string | null,
  grantedOrigin: string | undefined,
  persisted: boolean,
) {
  const [origin, setOrigin] = useState<string>();
  const needsOrigin = !persisted && !grantedOrigin && Boolean(html);
  useEffect(() => {
    if (!needsOrigin || !window.hermesDesktop?.artifactSandboxInfo) return;
    let active = true;
    void fetchArtifactSandboxInfo().then((info) => {
      if (active) setOrigin(info?.baseUrl);
    }).catch(() => {});
    return () => { active = false; };
  }, [needsOrigin]);

  const base = grantedOrigin ?? (needsOrigin ? origin : undefined);
  const shell = useMemo(() => {
    if (!html || !base || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base)) return null;
    return { url: base + "/inline.html", key: crypto.getRandomValues(new Uint32Array(4)).join("-") };
  }, [base, html]);

  useLayoutEffect(() => {
    if (!shell || !html) return;
    const ready = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow || event.origin !== "null" ||
          event.data?.type !== "hermes:inline-ready" || event.ports.length !== 1) return;
      window.removeEventListener("message", ready);
      const port = event.ports[0]!;
      port.postMessage(html);
      port.close();
    };
    window.addEventListener("message", ready);
    return () => window.removeEventListener("message", ready);
  }, [frame, html, shell]);
  return shell;
}
