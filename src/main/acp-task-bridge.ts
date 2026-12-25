import { createInterface } from 'node:readline';

// ACP v1 requires stdio support even when an adapter has no HTTP MCP transport.
const input = createInterface({ input: process.stdin });
input.on('line', (line) => {
  void forward(line);
});
async function forward(line: string) {
  let message: { id?: string | number; jsonrpc: string };
  try {
    message = JSON.parse(line);
  } catch {
    return;
  }
  try {
    const response = await fetch(process.env.YISPACE_TASK_MCP_URL!, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${process.env.YISPACE_TASK_MCP_TOKEN}`,
      },
      body: line,
      signal: AbortSignal.timeout(120000),
    });
    if (!response.ok) throw new Error('YiSpace task MCP returned ' + response.status);
    const body = await response.text();
    if (body) process.stdout.write(body.trim() + '\n');
  } catch {
    if (message.id !== undefined)
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          error: { code: -32603, message: 'YiSpace 任务 MCP 连接失败，请检查桌面端是否运行。' },
        }) + '\n',
      );
  }
}
