import os from 'node:os';
import path from 'node:path';

import { McpProvider } from '@/modules/providers/shared/mcp/mcp.provider.js';
import type { McpScope, ProviderMcpServer, UpsertProviderMcpServerInput } from '@/shared/types.js';
import { AppError, readJsonConfig, readStringArray, readStringRecord, writeJsonConfig } from '@/shared/utils.js';

const configPath = () => path.join(os.homedir(), '.gemini', 'config', 'mcp_config.json');

export class AntigravityMcpProvider extends McpProvider {
  constructor() {
    // agy's ACP handshake does not advertise HTTP MCP. Keep this preset stdio-only.
    super('antigravity', ['user'], ['stdio']);
  }

  protected async readScopedServers(_scope: McpScope): Promise<Record<string, unknown>> {
    const config = await readJsonConfig(configPath());
    return config.mcpServers && typeof config.mcpServers === 'object' ? config.mcpServers as Record<string, unknown> : {};
  }

  protected async writeScopedServers(_scope: McpScope, _workspacePath: string, servers: Record<string, unknown>): Promise<void> {
    const config = await readJsonConfig(configPath());
    config.mcpServers = servers;
    await writeJsonConfig(configPath(), config);
  }

  protected buildServerConfig(input: UpsertProviderMcpServerInput): Record<string, unknown> {
    if (!input.command?.trim()) throw new AppError('command is required for stdio MCP servers.', { code: 'MCP_COMMAND_REQUIRED', statusCode: 400 });
    return { command: input.command, args: input.args ?? [], env: input.env ?? {} };
  }

  protected normalizeServerConfig(scope: McpScope, name: string, rawConfig: unknown): ProviderMcpServer | null {
    if (!rawConfig || typeof rawConfig !== 'object') return null;
    const config = rawConfig as Record<string, unknown>;
    if (typeof config.command !== 'string') return null;
    return {
      provider: 'antigravity', name, scope, transport: 'stdio', command: config.command,
      args: readStringArray(config.args), env: readStringRecord(config.env),
    };
  }
}
