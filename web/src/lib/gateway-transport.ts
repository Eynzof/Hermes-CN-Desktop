import { BrowserWsTransport } from "./browser-ws-transport";
import type { GatewaySocketFactory } from "./gateway-client-types";
import { runtime } from "./runtime";
import { TauriLinkSocket } from "./tauri-link-socket";

export const openGatewaySocket: GatewaySocketFactory = (url, protocols) =>
  runtime.platform === "tauri" && !runtime.isGatewayWebapp()
    ? new TauriLinkSocket(url)
    : BrowserWsTransport.connect(url, protocols);
