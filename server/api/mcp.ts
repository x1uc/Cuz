import { acceptsToolCall } from '../../channels/attachments'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Access-Control-Allow-Origin', '*')
  setHeader(event, 'Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
  setHeader(event, 'Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version')

  if (event.method === 'OPTIONS') {
    setResponseStatus(event, 204)
    return ''
  }

  if (event.method === 'GET') {
    return {
      name: 'personal-workbench',
      protocol: 'mcp-streamable-http',
      endpoint: '/api/mcp',
      plugins: listRegisteredMcpPlugins(),
      hint: 'Send MCP JSON-RPC requests via POST /api/mcp'
    }
  }

  const token = getHeader(event, 'x-workbench-turn')
  if (token && !acceptsToolCall(token)) {
    throw createError({ statusCode: 409, statusMessage: 'Pi turn interrupted' })
  }

  const server = createWorkbenchMcpServer()
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  })

  await server.connect(transport)

  try {
    const webRequest = toWebRequest(event)
    return await transport.handleRequest(webRequest)
  } finally {
    await transport.close().catch(() => {})
    await server.close().catch(() => {})
  }
})
