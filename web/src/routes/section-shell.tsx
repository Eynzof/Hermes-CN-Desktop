import type { ReactNode } from "react";
import { TopBar } from "@/components/top-bar/top-bar";
import s from "./section-shell.module.css";

interface SectionShellProps {
  title: ReactNode;
  sub?: ReactNode;
  topBarActions?: ReactNode;
  tabs?: ReactNode;
  rail?: ReactNode;
  railLabel?: string;
  /** Lock the body inside the remaining viewport height so inner panes own scrolling. */
  fitViewport?: boolean;
  children: ReactNode;
}

export function SectionShell({
  title,
  sub,
  topBarActions,
  tabs,
  rail,
  railLabel = "页面右侧边栏",
  fitViewport = false,
  children,
}: SectionShellProps) {
  return (
    <main className={s.page}>
      <TopBar title={title} sub={sub} actions={topBarActions} />
      {tabs}
      <div
        className={s.body}
        data-with-rail={rail ? "true" : undefined}
        data-fit-viewport={fitViewport ? "true" : undefined}
      >
        <div className={s.scroll}>
          <div className={s.content}>{children}</div>
        </div>
        {rail ? (
          <aside className={s.rail} aria-label={railLabel}>
            {rail}
          </aside>
        ) : null}
      </div>
    </main>
  );
}
