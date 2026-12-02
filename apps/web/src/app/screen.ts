// The shell's choice for the model's screen type. `WebModule<Screen>` in @sandtable/model is generic
// so the model has no React dependency. The shell renders screens as React components, so a
// feature's web/index.ts default-exports a `WebModule<ComponentType<ScreenProps>>`.

import type { ComponentType } from "react";
import type { ScreenProps, WebModule } from "@sandtable/model";

export type Screen = ComponentType<ScreenProps>;

/** A web module as the shell mounts it. */
export type ShellModule = WebModule<Screen>;
