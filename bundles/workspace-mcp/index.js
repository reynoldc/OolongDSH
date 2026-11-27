// Bare package contribution publishes the client entry graph. Host services are
// separately dependency-gated by the bundle patch; importing never spawns MCP.
export const name='workspace-mcp-client-entry';
export function apply(){}
