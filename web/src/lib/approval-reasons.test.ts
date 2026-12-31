import { describe, expect, it } from "vitest";
import { localizeApprovalReason } from "./approval-reasons";

describe("localizeApprovalReason", () => {
  it("translates known Core dangerous command reasons into natural Chinese", () => {
    expect(localizeApprovalReason("recursive delete")).toBe("递归删除文件或目录");
    expect(localizeApprovalReason("pipe remote content to PowerShell (iwr | iex)")).toBe(
      "将远程内容直接管道送入 PowerShell 执行",
    );
    expect(localizeApprovalReason("force kill processes (taskkill /F)")).toBe(
      "强制终止进程（taskkill /F）",
    );
    expect(localizeApprovalReason("SQL DROP")).toBe("执行高危 SQL DROP 删除表或数据库");
    expect(localizeApprovalReason("access to SSH keys (Windows path)")).toBe("访问 SSH 私钥文件");
  });

  it("matches unseen variants via regex fallback", () => {
    expect(localizeApprovalReason("pipe remote content to bash")).toBe(
      "将远程下载脚本直接送入 Shell 执行",
    );
    expect(localizeApprovalReason("mkfs on /dev/sda1")).toBe("格式化磁盘或文件系统");
  });

  it("passes through existing Chinese reasons unchanged", () => {
    expect(localizeApprovalReason("递归删除当前目录外的文件")).toBe("递归删除当前目录外的文件");
  });

  it("falls back safely without blanking out unknown future English reasons", () => {
    expect(localizeApprovalReason("custom future danger rule")).toBe(
      "高风险命令（custom future danger rule）",
    );
    expect(localizeApprovalReason("")).toBe("");
    expect(localizeApprovalReason(null)).toBe("");
  });
});
