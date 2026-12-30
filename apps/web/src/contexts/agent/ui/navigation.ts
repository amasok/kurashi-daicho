export const AGENTS_PATH = '/settings/agents';
export const NEW_AGENT_PATH = '/settings/agents/new';

/** 1 つのエージェントの、使った記録と国。ID のほかは開かない */
export const PLACES_PATH = /^\/settings\/agents\/([0-9a-f-]{36})$/;
export const isAgentPath = (path: string): boolean =>
  path === AGENTS_PATH || path === NEW_AGENT_PATH || PLACES_PATH.test(path);
