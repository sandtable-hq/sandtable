// Rendering a configuration: what each included unit contributes, handed to the layout. Used by the
// planner to classify a change, by the engine right before the layout's apply steps, and by status
// to find the hosts of the running configuration.

import {
  PORT_BLOCK_SIZE,
  type Contribution,
  type Endpoint,
  type NetworkSpec,
  type NetworkState,
  type PortBinding,
  type RenderedLayout,
  type UnitSpec,
} from "@sandtable/model";
import { kindOf, type NetworkContext } from "./context.ts";

// Stands in for an onboarding secret not issued yet, when the planner renders a configuration only
// to classify it. Never written anywhere.
export const PLACEHOLDER_SECRET = "placeholder-onboarding-secret";

// The sv unit founds the network. Every other unit joins with an onboarding secret from it, and is
// left out of the running configuration until it has one (model units.ts LayoutInput).
export function needsOnboardingSecret(kind: string): boolean {
  return kind !== "sv";
}

export interface UnitRef {
  id: string;
  kind: string;
  block: number;
  secret: string | null;
}

export interface Rendering {
  layout: RenderedLayout;
  // The units included, in order.
  units: string[];
  contributions: Record<string, Contribution>;
  memoryMiB: number;
}

export function portBaseOf(spec: NetworkSpec, block: number): number {
  return spec.runtime.portBase + PORT_BLOCK_SIZE * block;
}

// The unit as the spec writes it. A unit no longer in the spec, an orphan, is described by its kind.
export function unitSpecOf(spec: NetworkSpec, id: string, kind: string): UnitSpec {
  const written = spec.units.find((unit) => unit.id === id && unit.kind === kind);
  if (written !== undefined) return written;
  return { id, kind } as UnitSpec;
}

// A unit as state knows it, for rendering.
export function refOf(state: NetworkState, id: string): UnitRef | null {
  const unit = state.units[id];
  if (unit === undefined) return null;
  return { id, kind: unit.kind, block: unit.block, secret: unit.onboardingSecret?.value ?? null };
}

export function endpointOf(port: PortBinding): Endpoint {
  return {
    name: port.name,
    address: port.protocol === "http" ? `http://127.0.0.1:${port.host}` : `127.0.0.1:${port.host}`,
    protocol: port.protocol,
    auth: port.auth,
  };
}

type RenderContext = Pick<NetworkContext, "layout" | "kinds" | "stack" | "network" | "upstreamDir">;

export function contributionOf(ctx: RenderContext, spec: NetworkSpec, ref: UnitRef): Contribution {
  const unit = unitSpecOf(spec, ref.id, ref.kind);
  return kindOf(ctx.kinds, ref.kind).contribute({
    unit,
    spec,
    stack: ctx.stack.manifest,
    portBase: portBaseOf(spec, ref.block),
    onboardingSecret: ref.secret,
  });
}

// `instanceId` is the network's, which the layout labels every container with.
export function render(ctx: RenderContext, spec: NetworkSpec, refs: UnitRef[], instanceId?: string): Rendering {
  const contributions: Record<string, Contribution> = {};
  const units = refs.map((ref) => {
    const contribution = contributionOf(ctx, spec, ref);
    contributions[ref.id] = contribution;
    return { unit: unitSpecOf(spec, ref.id, ref.kind), contribution };
  });
  const layout = ctx.layout.render({
    spec,
    stack: ctx.stack.manifest,
    units,
    networkDir: ctx.network.dir,
    upstreamDir: ctx.upstreamDir,
    ...(instanceId === undefined ? {} : { instanceId }),
  });
  return {
    layout,
    units: refs.map((ref) => ref.id),
    contributions,
    memoryMiB: Object.values(contributions).reduce((sum, contribution) => sum + contribution.memoryMiB, 0),
  };
}

// The configuration that last became ready, rendered again: what a rollback restores and where
// status looks for the hosts. Null when nothing became ready yet.
export function renderReady(ctx: RenderContext, spec: NetworkSpec, state: NetworkState): Rendering | null {
  if (state.ready === null) return null;
  const refs = state.ready.units.map((id) => refOf(state, id)).filter((ref): ref is UnitRef => ref !== null);
  return render(ctx, spec, refs, state.instanceId);
}

// The configuration the hosts run: the one that last became ready. Before anything became ready,
// such as after a first start that was cancelled or failed once it had started the hosts, the sv
// unit alone, which is enough to name the hosts and their Compose projects. Null when even that
// cannot be rendered.
export function runningConfiguration(ctx: RenderContext, spec: NetworkSpec, state: NetworkState | null): Rendering | null {
  try {
    if (state !== null && state.ready !== null) return renderReady(ctx, spec, state);
    const sv = spec.units.find((unit) => unit.kind === "sv");
    if (sv === undefined) return null;
    return render(ctx, spec, [{ id: sv.id, kind: "sv", block: state?.units[sv.id]?.block ?? 0, secret: null }], state?.instanceId);
  } catch {
    return null;
  }
}
