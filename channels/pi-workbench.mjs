export default function registerWorkbench(pi) {
  pi.registerMcpServer('cindypivot_workbench', {
    type: 'streamable-http',
    url: process.env.WORKBENCH_MCP_URL,
    exposure: 'direct'
  })
}
