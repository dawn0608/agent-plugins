import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createFetchHandler, createSkillManager, ROUTE } from './host.js';

export const inject = ['agentPresets', 'connection', 'skills'];

export function resolveAgentsHome(raw, home = homedir()) {
  const configured = typeof raw === 'string' ? raw.trim() : '';
  if (!configured) return join(home, '.agents');
  if (configured === '~') return resolve(home);
  if (/^~[/\\]/.test(configured)) return resolve(join(home, configured.slice(2)));
  return resolve(configured);
}

export function apply(ctx) {
  const agentsHome = resolveAgentsHome(process.env.DSH_AGENTS_HOME);
  const manager = createSkillManager({ agentsHome, skills: ctx.skills, agentPresets: ctx.agentPresets });
  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE, methods: ['POST'], requestBody: 'streaming', fetch: createFetchHandler(manager),
  }), 'skill-manager: connection route');
}
