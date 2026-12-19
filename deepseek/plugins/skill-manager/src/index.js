import Schema from '@deepseek-ai/schemastery';
import { createFetchHandler, createSkillManager, resolveAgentsHome, ROUTE } from './host.js';

export const name = 'skill-manager';
export const inject = ['agentPresets', 'connection', 'skills'];
export const Config = Schema.object({
  agentsHome: Schema.string()
    .default('')
    .description('Optional directory holding global skills provenance metadata (defaults to $DSH_AGENTS_HOME or ~/.agents).')
    .volatile(),
});

function readVolatileString(field) {
  const value = typeof field?.get === 'function' ? field.get() : field;
  return typeof value === 'string' ? value.trim() : '';
}

export function apply(ctx, pluginConfig) {
  const agentsHome = () => resolveAgentsHome(readVolatileString(pluginConfig?.agentsHome) || process.env.DSH_AGENTS_HOME);
  const manager = createSkillManager({ agentsHome, skills: ctx.skills, agentPresets: ctx.agentPresets });
  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE, methods: ['POST'], requestBody: 'streaming', fetch: createFetchHandler(manager),
  }), 'skill-manager: connection route');
}
