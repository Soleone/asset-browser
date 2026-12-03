import { request as httpRequest } from 'node:http';

// fetch's built-in five-minute wait for response headers would cut off a long media export.
function post(url, headers, body, timeout, label) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: 'POST', headers, signal: AbortSignal.timeout(timeout) }, response => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text }));
      response.on('error', reject);
    });
    req.on('error', error => {
      if (error.name === 'AbortError') error.message = `The ${label} editor did not answer within ${timeout < 60_000 ? `${timeout / 1000} seconds` : `${timeout / 60_000} minutes`}`;
      reject(error);
    });
    req.end(body);
  });
}

export const pythonToolset = 'editor_toolset.toolsets.python_scripting.PythonScriptingTools';

export async function connectPython(url, { name, file, pid }, label) {
  let session;
  let id = 0;
  async function request(method, params, timeout = 10_000) {
    const notifications = method.startsWith('notifications/');
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (session) Object.assign(headers, { 'Mcp-Session-Id': session, 'MCP-Protocol-Version': '2025-11-25' });
    const response = await post(url, headers, JSON.stringify({ jsonrpc: '2.0', ...(notifications ? {} : { id: ++id }), method, params }), timeout, label);
    if (response.status < 200 || response.status > 299) throw new Error(`${label} MCP HTTP ${response.status}`);
    if (notifications) return;
    session ??= response.headers['mcp-session-id'];
    const body = JSON.parse(response.text);
    if (body.error || body.result?.isError) throw new Error(body.error?.message ?? body.result.content[0].text);
    return body.result;
  }
  const identity = await request('initialize', { protocolVersion: '2025-11-25', capabilities: {},
    clientInfo: { name: 'asset-browser', version: '0.1' } }, 1500);
  const instance = identity._meta?.['com.epicgames.unrealengine/instance'];
  if (instance?.projectName !== name || instance.processId !== pid || instance.projectFile?.replaceAll('/', '\\').toLowerCase() !== file.toLowerCase() || !session) {
    throw new Error(`MCP endpoint does not belong to ${file} (PID ${pid})`);
  }
  await request('notifications/initialized', {});
  async function call(tool_name, args = {}, timeout) {
    const result = await request('tools/call', { name: 'call_tool', arguments: { toolset_name: pythonToolset, tool_name, arguments: args } }, timeout);
    const data = JSON.parse(result.content[0].text);
    if (!Object.hasOwn(data, 'returnValue')) throw new Error(`${label} Python failed: ${JSON.stringify(data).slice(0, 500)}`);
    return data.returnValue;
  }
  await call('read_me');
  return async (content, timeout) => {
    const result = await call('execute_python', { script: { language: 'Python', content } }, timeout);
    return typeof result === 'string' ? JSON.parse(result) : result;
  };
}
