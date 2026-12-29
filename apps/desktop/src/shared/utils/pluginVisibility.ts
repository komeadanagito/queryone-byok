//! Keeps removed first-party plugin entries out of every model and account surface.
import type { PluginDescriptor } from "../api";

const REMOVED_PLUGIN_PATTERN = /google|zcode|代码检索|code search/i;

export function visiblePlugins(plugins: PluginDescriptor[]): PluginDescriptor[] {
  return plugins.filter((plugin) => !REMOVED_PLUGIN_PATTERN.test(`${plugin.id} ${plugin.name}`));
}
