import { createContext } from "react";
import type { AvatarAgent } from "@/components/bots/agent-avatar";

/**
 * 对话里助手的名字和头像。默认用设置里的全局名字和头像；智能体的常驻对话里换成那个智能体的。
 */
export interface AssistantIdentity {
  name: string;
  avatarUrl?: string;
  /** 未上传自定义图片的智能体直接提供内置团子 ID，供气泡头像渲染内联活球。 */
  blobId?: string;
  /** 对应的智能体头像描述：自定义图片加载失败时可自动回退到活球团子。 */
  agent?: AvatarAgent;
  /** 智能体常驻对话：这个智能体的档案名。点头像弹的是它自己的资料卡，不是主档案的。 */
  profile?: string;
  handle?: string;
}

export const AssistantIdentityContext = createContext<AssistantIdentity | null>(null);
