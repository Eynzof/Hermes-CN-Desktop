import { useEffect, useState } from "react";
import { formatHeroTimestamp } from "@/lib/format";
import { HomeOrigamiWingArt } from "./home-origami-wing-art";
import s from "./panel-hero.module.css";

interface PanelHeroProps {
  activeCount: number;
  completedToday: number;
  needsAttention: number;
  hasAnySession?: boolean;
}

function greetingParts(hour: number): { lead: string; body: string } {
  if (hour < 6) return { lead: "夜深了，", body: "休息一下？" };
  if (hour < 12) return { lead: "早上好，", body: "开始今天的工作" };
  if (hour < 18) return { lead: "下午好，", body: "我们该做什么？" };
  return { lead: "晚上好，", body: "给今天收收尾？" };
}

export function PanelHero({
  activeCount,
  completedToday,
  needsAttention,
  hasAnySession = true,
}: PanelHeroProps) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const { lead, body } = greetingParts(now.getHours());
  const isDayZero = !hasAnySession && activeCount === 0 && completedToday === 0 && needsAttention === 0;

  return (
    <div className={s.hero}>
      <HomeOrigamiWingArt className={s.artwork} />
      <h1 className={s.title}>
        {lead}
        <em>{body}</em>
      </h1>
      <div className={s.greet}>
        <span className={s.day}>{formatHeroTimestamp(now)}</span>
        {isDayZero ? (
          <span>本地工作台已就绪，随时可以开始第一件事</span>
        ) : (
          <span>
            {activeCount} 个对话进行中，今天完成了 {completedToday} 个
            {needsAttention > 0 && <>，<span className={s.attn}>{needsAttention} 个需要你处理</span></>}
            。
          </span>
        )}
      </div>
    </div>
  );
}
