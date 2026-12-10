import type { GameAdapter, WorkspaceIsolator } from "../core/interfaces.js";
import type {
  GameSessionTarget,
  IsolatedWorkspace,
  ParameterOverrides,
} from "../core/types.js";
import { assertSingleVariableOverride } from "./designer.js";
import type { ResearchHypothesis } from "./types.js";

export interface ImplementedExperimentBuild {
  experimentId: string;
  targetVariable: string;
  validatedOverrides: ParameterOverrides;
  workspace: IsolatedWorkspace;
  changesMade: string[];
  preparePlayableSession: (serve: boolean) => Promise<GameSessionTarget>;
}

/**
 * Developer Agent Role.
 *
 * Strictly enforces:
 * - Single-variable discipline (1 major gameplay variable per experiment).
 * - Isolated workspace creation (original game is NEVER modified).
 * - Never auto-merges or publishes experimental changes.
 */
export class ResearchDeveloperRole {
  readonly roleName = "Developer";

  constructor(private readonly isolator: WorkspaceIsolator) {}

  async implement(
    experimentId: string,
    adapter: GameAdapter,
    hypothesis: ResearchHypothesis,
  ): Promise<ImplementedExperimentBuild> {
    const targetVariable = assertSingleVariableOverride(
      hypothesis.parameterOverrides,
    );
    const validatedOverrides = adapter.validateOverrides(
      hypothesis.parameterOverrides,
    );

    const workspace = await this.isolator.isolate(
      experimentId,
      adapter.descriptor,
    );

    // Write isolated config & instrumentation (without starting a Vite server yet)
    const initTarget = await adapter.prepareSession(
      experimentId,
      workspace,
      validatedOverrides,
      { serve: false },
    );
    await initTarget.cleanup();

    const changesMade = [
      hypothesis.proposedChange,
      `Isolated single-variable override: ${targetVariable} = ${JSON.stringify(validatedOverrides[targetVariable])}`,
    ];

    return {
      experimentId,
      targetVariable,
      validatedOverrides,
      workspace,
      changesMade,
      preparePlayableSession: (serve: boolean) =>
        adapter.prepareSession(experimentId, workspace, validatedOverrides, {
          serve,
        }),
    };
  }
}
