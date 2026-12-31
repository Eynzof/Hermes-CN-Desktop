import { NavExternalIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { openExternalUrl } from "@/lib/external-links";
import s from "./wander-memory-intro-card.module.css";

export const WANDER_MEMORY_WEBSITE_URL = "https://hermesagent.org.cn/wander-memory";

export interface WanderMemoryIntroCardProps {
  className?: string;
}

export function WanderMemoryIntroCard({ className }: WanderMemoryIntroCardProps) {
  const cardClass = className ? `${s.card} ${className}` : s.card;

  return (
    <section
      className={cardClass}
      data-testid="wander-memory-intro-card"
      aria-label="记忆星图（Wander Memory）简介"
    >
      <div className={s.content}>
        <strong className={s.title}>记忆星图（Wander Memory）</strong>
        <p className={s.description}>
          记忆星图（Wander Memory）是 Hermes 中文社区自研的本地长期记忆引擎，会自动把对话里的关键事实和偏好沉淀成可查看、可追溯的个人知识星图，数据只留在你本机，原有内置记忆完整保留。
        </p>
      </div>
      <div className={s.actions}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          trailingIcon={<NavExternalIcon size={12} aria-hidden="true" />}
          onClick={() => void openExternalUrl(WANDER_MEMORY_WEBSITE_URL)}
        >
          查看功能与性能评测
        </Button>
      </div>
    </section>
  );
}
