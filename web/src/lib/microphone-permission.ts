import { detectHostOS, runtime } from "./runtime";

export const SAVED_MICROPHONE_BLOCK = "Hermes 的麦克风访问已被阻止。";
const WINDOWS_SETTINGS = "请在 Windows 设置 → 隐私和安全性 → 麦克风中，检查“麦克风访问”和“让桌面应用访问你的麦克风”是否已打开。";

export async function savedMicrophoneBlock(): Promise<boolean | undefined> {
  try {
    return await window.hermesDesktop?.getMicrophoneBlocked?.();
  } catch {
    // An older shell can load a newer UI without this native command.
    return undefined;
  }
}

export async function capturePermissionError(error: unknown): Promise<Error | undefined> {
  if (!(error instanceof DOMException) || !["NotAllowedError", "SecurityError"].includes(error.name)) return;
  if (detectHostOS() !== "windows" || runtime.platform !== "tauri") return;

  const blocked = await savedMicrophoneBlock();
  if (blocked) return new Error(SAVED_MICROPHONE_BLOCK);
  const reason = blocked === false ? "Windows 未允许访问麦克风。" : "麦克风访问被拒绝，未能读取应用的权限状态。";
  return new Error(reason + WINDOWS_SETTINGS);
}
