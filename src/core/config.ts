import { readFileSync } from "node:fs";
import path from "node:path";

export interface FunEngineLocalConfig {
  dataDir?: string;
  games?: {
    overheat?: {
      localPath?: string;
      gitUrl?: string;
      url?: string;
    };
  };
}

/**
 * Loads optional `.fun-engine.json` from the current working directory (or
 * specified path) so local game repo paths persist across terminal sessions
 * without needing to re-export environment variables.
 */
export function loadLocalConfig(
  cwd: string = process.cwd(),
): FunEngineLocalConfig {
  const configPath = path.join(cwd, ".fun-engine.json");
  try {
    const raw = readFileSync(configPath, "utf8");
    return JSON.parse(raw) as FunEngineLocalConfig;
  } catch {
    return {};
  }
}
