import { createContext } from "react";

/**
 * 对话里助手的名字和头像。默认用设置里的全局名字和头像；智能体的常驻对话里换成那个智能体的。
 */
export interface AssistantIdentity {
  name: string;
  avatarUrl?: string;
  /** 智能体常驻对话：这个智能体的档案名。点头像弹的是它自己的资料卡，不是主档案的。 */
  profile?: string;
  handle?: string;
}

export const AssistantIdentityContext = createContext<AssistantIdentity | null>(null);
