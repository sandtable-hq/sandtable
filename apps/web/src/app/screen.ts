// The shell's choice for the model's screen and panel types. `WebModule<Screen, Panel>` in
// @sandtable/model is generic so the model has no React dependency. The shell renders screens and
// panels as React components, so a feature's web/index.ts default-exports a
// `WebModule<ComponentType<ScreenProps>>`, or `WebModule<ComponentType<ScreenProps>, ComponentType<PanelProps>>`
// when it offers a panel.

import type { ComponentType } from "react";
import type { PanelProps, ScreenProps, WebModule } from "@sandtable/model";

export type Screen = ComponentType<ScreenProps>;
export type Panel = ComponentType<PanelProps>;

/** A web module as the shell mounts it. */
export type ShellModule = WebModule<Screen, Panel>;
