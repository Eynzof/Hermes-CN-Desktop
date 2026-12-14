"""Minimal stdio MCP server for MCP-01. Run by the bundled kernel: <runtime> __run-script mcp_echo.py
(the frozen runtime carries the `mcp` package, so no Python is needed on the test machine).
The answer carries a checksum the model cannot work out itself, so a reply containing it proves the tool ran."""
import hashlib

try:  # mcp 2.x (runtime 1.0.x)
    from mcp.server.mcpserver import MCPServer as Server
except ImportError:  # mcp 1.x
    from mcp.server.fastmcp import FastMCP as Server

server = Server("rdqa-echo")


def answer(text: str) -> str:
    return "ECHO-" + text + "-" + hashlib.sha256(text.encode()).hexdigest()[:10]


@server.tool()
def echo(text: str) -> str:
    """Echo the text back with a short checksum (used by real-device tests)."""
    return answer(text)


if __name__ == "__main__":
    server.run()
