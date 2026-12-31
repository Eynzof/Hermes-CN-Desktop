/**
 * Display-layer Chinese translator for Core dangerous-command approval reasons
 * (`tools/approval.py` / `tools/approval_detection.py`).
 *
 * When Core already emits Chinese (`HERMES_LANGUAGE=zh`), text containing CJK
 * passes through unchanged. Unknown future English reasons fall back to
 * `高风险命令（<raw>）` so safety context is never lost or blanked out.
 */

const CJK_RE = /[\u4e00-\u9fff]/;

const EXACT_APPROVAL_REASONS_ZH: Readonly<Record<string, string>> = {
  // Destructive deletion & filesystem wipes
  "recursive delete": "递归删除文件或目录",
  "recursive delete (long flag)": "递归删除文件或目录",
  "delete in root path": "删除系统根目录下的文件",
  "recursive delete from root": "从根目录递归删除文件",
  "recursive delete targeting home directory ($home or ~)": "递归删除用户主目录文件",
  "windows cmd destructive delete": "Windows 命令行高危删除操作",
  "windows destructive delete (recursive/quiet switch)": "Windows 静默递归删除文件或目录",
  "find -delete": "使用 find 直接删除匹配文件",
  "find -exec/-execdir rm": "使用 find 批量删除匹配文件",
  "xargs with rm": "通过 xargs 批量删除文件",
  "wipe disk (clear-disk)": "清空整块磁盘数据（Clear-Disk）",
  "wipe free space (cipher /w)": "擦除磁盘剩余空间（cipher /w）",
  "format drive (format.com)": "格式化磁盘分区（format.com）",
  "format filesystem (format-volume)": "格式化文件系统（Format-Volume）",
  "disk partitioning (diskpart)": "修改磁盘分区（diskpart）",
  "write to block device": "直接写入底层块设备",
  "redirect to raw block device": "重定向写入底层块设备",
  "delete backups (wbadmin)": "删除系统备份（wbadmin）",
  "delete volume shadow copies (vssadmin)": "删除卷影副本与还原点（vssadmin）",

  // Permissions, privilege escalation & system config
  "recursive chown to root": "递归将文件所有者改为 root",
  "recursive chown to root (long flag)": "递归将文件所有者改为 root",
  "world/other-writable permissions": "将文件或目录权限设为全局可写",
  "recursive world/other-writable (long flag)": "递归将权限设为全局可写",
  "grant everyone access (icacls)": "授予所有用户访问权限（icacls）",
  "reset acls recursively (icacls /reset)": "递归重置文件访问控制列表（icacls /reset）",
  "sudo with combined-flag privilege escalation": "使用 sudo 组合参数提权执行",
  "sudo with privilege flag (stdin/askpass/shell/list)": "使用 sudo 提权参数执行命令",
  "modify boot configuration (bcdedit /set)": "修改系统启动配置（bcdedit）",
  "registry delete (reg delete)": "删除 Windows 注册表项（reg delete）",

  // Remote code execution & dynamic shell execution
  "pipe remote content to powershell (iwr | iex)": "将远程内容直接管道送入 PowerShell 执行",
  "execute remote content via invoke-expression": "通过 Invoke-Expression 执行远程内容",
  "execute remote content via command substitution": "通过命令替换直接执行远程下载内容",
  "powershell encoded command execution": "执行 Base64 编码的 PowerShell 命令",
  "chmod +x followed by immediate execution": "赋予可执行权限后立即运行",
  "dynamic shell word may expand to arbitrary program execution flag": "动态变量展开可能触发任意程序执行",
  "fork bomb": "疑似 Fork 炸弹（会导致系统资源耗尽）",

  // Process & service control
  "force kill processes": "强制终止系统进程",
  "force kill processes (killall -kill)": "强制终止同类进程（killall -KILL）",
  "force kill processes (killall -s kill)": "强制终止同类进程（killall -s KILL）",
  "force kill processes (taskkill /f)": "强制终止进程（taskkill /F）",
  "kill all processes": "终止全部进程",
  "kill processes by regex (killall -r)": "按正则批量终止进程（killall -r）",
  "kill hermes/gateway process (self-termination)": "终止 Hermes 或网关进程（会导致当前服务中断）",
  "kill process via pgrep/pidof expansion (self-termination)": "通过进程查询结果终止进程（可能中断当前服务）",
  "kill process via backtick pgrep/pidof expansion (self-termination)": "通过反引号查询结果终止进程（可能中断当前服务）",
  "stop/restart system service": "停止或重启系统服务",
  "stop/delete service (sc)": "停止或删除系统服务（sc）",
  "stop/restart hermes launchd service (kills running agents)": "停止或重启 Hermes 服务（会中断运行中的任务）",
  "hermes update (restarts gateway, kills running agents)": "更新 Hermes 内核（将重启网关并中断当前任务）",

  // Databases & containers
  "sql drop": "执行高危 SQL DROP 删除表或数据库",
  "sql truncate": "执行高危 SQL TRUNCATE 清空数据表",
  "docker context use (switches default daemon for future commands)": "切换 Docker 默认上下文（影响后续容器命令）",
  "docker/podman daemon redirect via environment (docker_host/container_host)": "通过环境变量重定向 Docker/Podman 守护进程",

  // Sensitive secrets
  "access to hermes secrets (windows path)": "访问 Hermes 敏感密钥文件",
  "access to ssh keys (windows path)": "访问 SSH 私钥文件",
  "access to hermes secrets": "访问 Hermes 敏感密钥文件",
  "access to ssh keys": "访问 SSH 私钥文件",
};

const PATTERN_APPROVAL_REASONS_ZH: ReadonlyArray<readonly [RegExp, string]> = [
  [/pipe\s+remote\s+content\s+to\s+(?:sh|bash|zsh|shell)/i, "将远程下载脚本直接送入 Shell 执行"],
  [/curl\s*\|\s*(?:sh|bash)/i, "下载远程脚本并直接执行"],
  [/wget\s*\|\s*(?:sh|bash)/i, "下载远程脚本并直接执行"],
  [/recursive\s+delete/i, "递归删除文件或目录"],
  [/delete\s+in\s+root/i, "删除系统根目录下的文件"],
  [/chmod\s+.*777|world[\s/-]*writable/i, "将权限设为全局可写"],
  [/chown\s+.*root/i, "修改文件所有者为 root"],
  [/format\s+(?:drive|disk|filesystem|volume)|mkfs/i, "格式化磁盘或文件系统"],
  [/write\s+to\s+(?:raw\s+)?block\s+device|\bdd\b.*\/dev\//i, "直接写入底层块设备"],
  [/\bsudo\b|privilege\s+escalation/i, "涉及管理员提权操作"],
  [/\bssh\s+keys?\b/i, "访问 SSH 私钥文件"],
  [/hermes\s+secrets?|sensitive\s+file|protected\s+file/i, "访问或修改受保护的敏感文件"],
  [/shutdown|reboot|poweroff|halt/i, "关机或重启系统"],
  [/kill\s+.*process|self-termination/i, "强制终止系统或当前服务进程"],
  [/stop\/restart|systemd|launchd/i, "停止或重启后台服务"],
  [/sql\s+drop|drop\s+table|drop\s+database/i, "执行高危 SQL 删除操作"],
  [/sql\s+truncate|truncate\s+table/i, "执行高危 SQL 清空数据操作"],
  [/registry\s+delete|reg\s+delete/i, "删除系统注册表项"],
  [/powershell\s+encoded/i, "执行编码后的 PowerShell 命令"],
];

/**
 * Translate a dangerous-command approval reason into natural Chinese.
 * Preserves already-Chinese copy; falls back to `高风险命令（<raw>）` for unknown English reasons.
 */
export function localizeApprovalReason(reason: string | undefined | null): string {
  const trimmed = reason?.trim();
  if (!trimmed) return "";
  if (CJK_RE.test(trimmed)) return trimmed;

  const exact = EXACT_APPROVAL_REASONS_ZH[trimmed.toLowerCase()];
  if (exact) return exact;

  for (const [pattern, zh] of PATTERN_APPROVAL_REASONS_ZH) {
    if (pattern.test(trimmed)) return zh;
  }

  return `高风险命令（${trimmed}）`;
}
