import type { Rule } from "@form-create/element-ui";
import type { Raw } from "vue";

export type PluginType = "node" | "tool" | "skill" | "agent";

export interface Plugin {
  key: string;
  type: PluginType;
  name: string;
  displayName: string;
  description?: string;
  readme?: string;
  version?: string;
  builtIn?: boolean;
  bundled?: boolean;
  coverRevision?: string;
  coverUrl?: string;
  customCover?: boolean;
  userSelectable?: boolean;
  enabled?: boolean;
  canConfigure?: boolean;
  canUninstall?: boolean;
  configRules?: Raw<Rule[]>;
  config?: Record<string, unknown>;
  kind?: "local" | "remote";
  loadError?: string;
}
