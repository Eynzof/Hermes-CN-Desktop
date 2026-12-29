/** Browsers, LAN Webapp and Vite dev use the platform WebSocket. The Webapp
 * handshake owns ticket minting and passes both subprotocols through verbatim. */
export class BrowserWsTransport {
  static connect(url: string, protocols?: string | string[]): WebSocket {
    return protocols === undefined ? new WebSocket(url) : new WebSocket(url, protocols);
  }
}
