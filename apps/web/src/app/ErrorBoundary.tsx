import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, Callout } from "@canton-workbench/ui";

interface Props {
  children: ReactNode;
  /** Names what failed, such as the module. */
  label: string;
}

interface State {
  error: unknown;
}

/** Keeps a failing screen from taking the shell down with it. */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error(`${this.props.label} failed to render`, error, info.componentStack);
  }

  override render(): ReactNode {
    if (this.state.error === null) return this.props.children;
    return (
      <Callout tone="danger" title={`${this.props.label} failed to render`} role="alert" glyph="cross">
        <p>{this.state.error instanceof Error ? this.state.error.message : String(this.state.error)}</p>
        <Button size="sm" onClick={() => this.setState({ error: null })}>
          Try again
        </Button>
      </Callout>
    );
  }
}
