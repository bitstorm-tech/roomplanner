import type { IncomingMessage, ServerResponse } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { CommandError, parseArgs } from '../shared/commands.ts';
import { GUIDE } from '../shared/guide.ts';
import type { Tool } from './tools.ts';

export const jsonSchema = (t: Tool) => {
  const { $schema, ...s } = z.toJSONSchema(t.input, { io: 'input' }) as Record<string, unknown>;
  return s;
};

/** Zustandsloser MCP-Endpunkt: Jede Anfrage bekommt eine eigene Server-Instanz. */
export async function handleMcp(tools: Tool[], req: IncomingMessage, res: ServerResponse) {
  const server = new Server({ name: 'roomplanner', version: '0.1.0' }, { capabilities: { tools: {} }, instructions: GUIDE });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => ({
      name: t.name,
      title: t.title,
      description: t.description,
      inputSchema: jsonSchema(t) as { type: 'object' },
      annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: !!t.destructive, openWorldHint: false },
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (r) => {
    try {
      const tool = tools.find((t) => t.name === r.params.name);
      if (!tool) throw new CommandError('unknown_tool', `Werkzeug "${r.params.name}" gibt es nicht.`);
      const { data, image, imageType = 'image/png' } = await tool.run(parseArgs(tool.input, r.params.arguments, tool.name));
      return {
        content: [
          { type: 'text' as const, text: typeof data.guide === 'string' ? data.guide : JSON.stringify(data) },
          ...(image ? [{ type: 'image' as const, data: image.toString('base64'), mimeType: imageType }] : []),
        ],
      };
    } catch (e) {
      if (!(e instanceof CommandError)) console.error(e);
      const error = e instanceof CommandError ? { code: e.code, message: e.message, hint: e.hint } : { code: 'internal', message: 'Interner Fehler' };
      return { isError: true, content: [{ type: 'text' as const, text: JSON.stringify({ error }) }] };
    }
  });
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { void transport.close(); void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res);
}
