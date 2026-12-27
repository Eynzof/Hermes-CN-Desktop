import type { ReactNode } from "react";
import { Link, useInRouterContext, useLocation } from "react-router-dom";
import { CtrlArrowLeftIcon } from "@hermes/icons";
import { TopBar } from "@/components/top-bar/top-bar";
import s from "./section-shell.module.css";

interface SectionShellProps {
  title: ReactNode;
  sub?: ReactNode;
  tabs?: ReactNode;
  rail?: ReactNode;
  railLabel?: string;
  children: ReactNode;
}

function SectionHeader({ title, sub }: Pick<SectionShellProps, "title" | "sub">) {
  const { state } = useLocation();
  const heading = state?.fromCapabilities ? (
    <>
      <Link to="/capabilities" replace className={s.returnLink}>
        <CtrlArrowLeftIcon size={12} />能力总览
      </Link>
      {title}
    </>
  ) : title;
  return <TopBar title={heading} sub={sub} />;
}

export function SectionShell({
  title,
  sub,
  tabs,
  rail,
  railLabel = "页面右侧边栏",
  children,
}: SectionShellProps) {
  const Header = useInRouterContext() ? SectionHeader : TopBar;
  return (
    <main className={s.page}>
      <Header title={title} sub={sub} />
      {tabs}
      <div className={s.body} data-with-rail={rail ? "true" : undefined}>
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
