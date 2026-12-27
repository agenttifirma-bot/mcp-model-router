import { beforeEach, describe, expect, it, vi } from "vitest";

const instances: object[] = [];

vi.mock("@modelcontextprotocol/sdk/server/stdio.js", () => ({
  StdioServerTransport: class {
    constructor() {
      instances.push(this);
    }
  },
}));

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { startStdioTransport } from "../src/transport/stdio.js";

beforeEach(() => {
  instances.length = 0;
});

describe("startStdioTransport", () => {
  it("connects the server to one new stdio transport", async () => {
    const connect = vi.fn().mockResolvedValue(undefined);
    await startStdioTransport({ connect } as unknown as McpServer);
    expect(instances).toHaveLength(1);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledWith(instances[0]);
  });

  it("waits for connect to finish before resolving", async () => {
    let finish!: () => void;
    const connect = vi.fn().mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    let done = false;
    const started = startStdioTransport({ connect } as unknown as McpServer).then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    finish();
    await started;
    expect(done).toBe(true);
  });

  it("passes connect errors on to the caller", async () => {
    const connect = vi.fn().mockRejectedValue(new Error("connect failed"));
    await expect(startStdioTransport({ connect } as unknown as McpServer)).rejects.toThrow("connect failed");
  });
});
