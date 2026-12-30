import { useRef, useState } from "react";
import { NavExternalIcon } from "@hermes/icons";
import { Collapsible, CollapsibleChevron } from "@/components/ui/collapsible";
import s from "../im-onboarding.module.css";
import {
  copyText,
  FEISHU_GROUP_SCOPE,
  FEISHU_RECEIVE_EVENT,
  FEISHU_RECOMMENDED_SCOPES,
  FEISHU_REQUIRED_SCOPES,
  openExternal,
} from "./shared";

export const FEISHU_DEVELOPER_URL = "https://open.feishu.cn/app";
export const DINGTALK_DEVELOPER_URL = "https://open-dev.dingtalk.com/";
export const QQ_OPEN_PLATFORM_URL = "https://q.qq.com";
export const TELEGRAM_BOTFATHER_URL = "https://t.me/BotFather";

export function FeishuConsoleGuide({
  groupEnabled,
  defaultExpanded = false,
}: {
  groupEnabled: boolean;
  defaultExpanded?: boolean;
}) {
  const [scopesOpen, setScopesOpen] = useState(defaultExpanded);
  const disclosureBtnRef = useRef<HTMLButtonElement>(null);

  const requiredScopeList = [
    ...FEISHU_REQUIRED_SCOPES,
    ...(groupEnabled ? [FEISHU_GROUP_SCOPE] : []),
  ];
  const requiredScopes = requiredScopeList.join("\n");
  const recommendedScopes = FEISHU_RECOMMENDED_SCOPES.join("\n");
  const importJson = JSON.stringify(
    {
      scopes: {
        tenant: [...requiredScopeList, ...FEISHU_RECOMMENDED_SCOPES],
      },
    },
    null,
    2,
  );

  return (
    <section className={s.card} aria-label="飞书开发者后台权限指引">
      <div className={s.cardHead}>
        <div className={s.cardHeadCopy}>
          <h3 className={s.cardTitle}>扫码完成后，还需在飞书后台点 3 下</h3>
          <p className={s.cardSub}>
            权限只有在发布应用版本后才会生效；日常排障或批量导入权限时再展开原始清单即可。
          </p>
        </div>
        <button
          type="button"
          className={s.btn}
          onClick={() => openExternal(FEISHU_DEVELOPER_URL)}
        >
          <span>打开飞书开发者后台</span>
          <NavExternalIcon size={12} aria-hidden="true" />
        </button>
      </div>

      <div className={s.steps3}>
        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>1</span>
            <span className={s.stepBoxTitle}>确认已开启机器人</span>
          </div>
          <p className={s.stepBoxDesc}>
            进入应用「应用能力 → 机器人」，扫码创建的应用通常已默认开启。
          </p>
        </div>

        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>2</span>
            <span className={s.stepBoxTitle}>开启长连接接收消息</span>
          </div>
          <p className={s.stepBoxDesc}>
            在「事件与回调」选择长连接模式，添加「接收消息 v2.0」（
            <code>{FEISHU_RECEIVE_EVENT}</code>）并开通机器人收发权限。
          </p>
        </div>

        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>3</span>
            <span className={s.stepBoxTitle}>创建版本并发布</span>
          </div>
          <p className={s.stepBoxDesc}>
            在「版本管理与发布」发布新版本后，私聊机器人发送「你好」即可开始对话。
          </p>
        </div>
      </div>

      <div className={s.disclosureRow}>
        <span>需要批量导入权限、或给群聊 / 审批按钮补充权限？</span>
        <button
          ref={disclosureBtnRef}
          type="button"
          className={s.linkBtn}
          aria-expanded={scopesOpen}
          onClick={() => setScopesOpen((prev) => !prev)}
        >
          <span>{scopesOpen ? "收起原始权限清单与导入 JSON" : "展开原始权限清单与导入 JSON"}</span>
          <CollapsibleChevron open={scopesOpen} lockstep size={12} />
        </button>
      </div>

      <Collapsible
        open={scopesOpen}
        progressTargetRef={disclosureBtnRef}
        anchorRef={disclosureBtnRef}
      >
        <div className={s.scopesReveal}>
          <div className={s.scopeGrid}>
            <div className={s.scopeBox}>
              <div className={s.scopeHead}>
                <b>当前必须权限</b>
                <button type="button" onClick={() => copyText(requiredScopes)}>
                  复制
                </button>
              </div>
              {requiredScopeList.map((scope) => (
                <code key={scope}>{scope}</code>
              ))}
              {!groupEnabled ? (
                <small className={s.scopeNote}>
                  默认只开通私聊；开启群聊 @ 机器人后会自动附带群聊权限。
                </small>
              ) : null}
            </div>
            <div className={s.scopeBox}>
              <div className={s.scopeHead}>
                <b>按需推荐</b>
                <button type="button" onClick={() => copyText(recommendedScopes)}>
                  复制
                </button>
              </div>
              {FEISHU_RECOMMENDED_SCOPES.map((scope) => (
                <code key={scope}>{scope}</code>
              ))}
            </div>
          </div>

          <div className={s.importBox}>
            <div className={s.scopeHead}>
              <b>权限导入 JSON</b>
              <button type="button" onClick={() => copyText(importJson)}>
                复制 JSON
              </button>
            </div>
            <pre>{importJson}</pre>
          </div>
        </div>
      </Collapsible>
    </section>
  );
}

export function QqConsoleGuide() {
  return (
    <section className={s.card} aria-label="QQ 开放平台配置避坑提示">
      <div className={s.cardHead}>
        <div className={s.cardHeadCopy}>
          <h3 className={s.cardTitle}>QQ 开放平台配置避坑提示（3 条）</h3>
          <p className={s.cardSub}>
            纯出站长连接无需公网回调域名，但需在 QQ 开放平台确认以下 3 项，避免 403 / 4914 / 4014 报错。
          </p>
        </div>
        <button
          type="button"
          className={s.btn}
          onClick={() => openExternal(QQ_OPEN_PLATFORM_URL)}
        >
          <span>打开 QQ 开放平台（q.qq.com）</span>
          <NavExternalIcon size={12} aria-hidden="true" />
        </button>
      </div>

      <div className={s.steps3}>
        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>1</span>
            <span className={s.stepBoxTitle}>配置出口 IP 白名单</span>
          </div>
          <p className={s.stepBoxDesc}>
            在「开发管理 → IP 白名单」配置当前出口公网 IP，否则预检或连接会返回鉴权/403 失败。
          </p>
        </div>

        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>2</span>
            <span className={s.stepBoxTitle}>添加沙箱测试号与测试群</span>
          </div>
          <p className={s.stepBoxDesc}>
            未正式发布前，请在沙箱配置中添加测试 QQ 号和测试群，避免触发 4914 下线或沙箱限制。
          </p>
        </div>

        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>3</span>
            <span className={s.stepBoxTitle}>开通私聊与群聊 @ 事件</span>
          </div>
          <p className={s.stepBoxDesc}>
            在能力配置中开通私聊与群聊 <code>@</code> 事件权限（避免 4014），群聊里{" "}
            <code>@机器人</code> 即可触发。
          </p>
        </div>
      </div>
    </section>
  );
}

export function DingtalkPermissionGuide() {
  return (
    <section className={s.card} aria-label="钉钉开发者权限指引">
      <div className={s.cardHead}>
        <div className={s.cardHeadCopy}>
          <h3 className={s.cardTitle}>手机上提示没有权限？</h3>
          <p className={s.cardSub}>
            创建机器人需要所在组织的“开发者权限”。没有的话，下面两种办法选一种。
          </p>
        </div>
        <button
          type="button"
          className={s.btn}
          onClick={() => openExternal(DINGTALK_DEVELOPER_URL)}
        >
          <span>打开钉钉开发者后台</span>
          <NavExternalIcon size={12} aria-hidden="true" />
        </button>
      </div>
      <div className={s.scopeGrid}>
        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>1</span>
            <span className={s.stepBoxTitle}>在公司里用：向管理员申请</span>
          </div>
          <p className={s.stepBoxDesc}>
            打开钉钉开发者后台，选择公司后按提示提交申请，或直接请企业管理员给你开通。开通后回来重新扫码。
          </p>
        </div>
        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>2</span>
            <span className={s.stepBoxTitle}>自己用：新建一个组织</span>
          </div>
          <p className={s.stepBoxDesc}>
            在手机钉钉的通讯录里创建一个自己的组织，你就是管理员。再次扫码时选这个组织，机器人只有组织里的人能用。
          </p>
        </div>
      </div>
    </section>
  );
}

export function WecomSetupGuide() {
  return (
    <section className={s.card} aria-label="企业微信首次接入说明">
      <div className={s.cardHead}>
        <div className={s.cardHeadCopy}>
          <h3 className={s.cardTitle}>扫码完成后，先私聊发一句「你好」</h3>
          <p className={s.cardSub}>
            企业微信扫码不返回个人账号，保存启动长连接后，在企业微信私聊机器人发一句“你好”并回到页面点「允许」即可开始对话。
          </p>
        </div>
      </div>
      <div className={s.steps3}>
        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>1</span>
            <span className={s.stepBoxTitle}>原生流式与长连接</span>
          </div>
          <p className={s.stepBoxDesc}>
            无需公网域名或回调地址，智能机器人通过长连接收发消息，支持原生流式边生成边刷新。
          </p>
        </div>
        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>2</span>
            <span className={s.stepBoxTitle}>单连接限制（切勿多端同挂）</span>
          </div>
          <p className={s.stepBoxDesc}>
            同一个 Bot ID 同时只允许一条连接，请勿在多台电脑或 CLI 同时挂载，否则会被顶下线。
          </p>
        </div>
        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>3</span>
            <span className={s.stepBoxTitle}>群聊被动回复与媒体上限</span>
          </div>
          <p className={s.stepBoxDesc}>
            群聊支持 <code>@机器人</code> 触发（群聊仅支持被动回复）；图片 ≤ 10MB、文件 ≤ 20MB、MP4 视频 ≤ 10MB。
          </p>
        </div>
      </div>
    </section>
  );
}

export function TelegramConsoleGuide() {
  return (
    <section className={s.card} aria-label="Telegram 机器人创建指引">
      <div className={s.cardHead}>
        <div className={s.cardHeadCopy}>
          <h3 className={s.cardTitle}>3 步从 @BotFather 获取 Bot Token</h3>
          <p className={s.cardSub}>
            纯出站轮询连接，无需公网域名或 Webhook 回调；Bot Token 仅保存在当前档案中。
          </p>
        </div>
        <button
          type="button"
          className={s.btn}
          onClick={() => openExternal(TELEGRAM_BOTFATHER_URL)}
        >
          <span>打开 @BotFather</span>
          <NavExternalIcon size={12} aria-hidden="true" />
        </button>
      </div>

      <div className={s.steps3}>
        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>1</span>
            <span className={s.stepBoxTitle}>打开 @BotFather</span>
          </div>
          <p className={s.stepBoxDesc}>
            在 Telegram 搜索带官方认证标的 <code>@BotFather</code> 并开启对话，或直接点击右上角按钮打开。
          </p>
        </div>

        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>2</span>
            <span className={s.stepBoxTitle}>创建机器人</span>
          </div>
          <p className={s.stepBoxDesc}>
            发送 <code>/newbot</code>，按提示设置机器人显示名称和以 <code>bot</code> 结尾的用户名。
          </p>
        </div>

        <div className={s.stepBox}>
          <div className={s.stepBoxHead}>
            <span className={s.stepBoxNum}>3</span>
            <span className={s.stepBoxTitle}>复制 Bot Token 并保存</span>
          </div>
          <p className={s.stepBoxDesc}>
            复制形如 <code>123456789:ABC...</code> 的令牌粘贴到上方表单，保存后私聊机器人发一句你好即可验证。
          </p>
        </div>
      </div>
    </section>
  );
}
