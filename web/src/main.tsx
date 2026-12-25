import { Component, type ErrorInfo, type ReactNode, StrictMode, lazy } from "react";
import { createRoot } from "react-dom/client";
import { themeOptions } from "virtual:theme-options";
import { FeedbackDialog } from "@/FeedbackDialog";
import { ThemeProvider } from "@/components/soleone/theme";
import { TooltipProvider } from "@/components/soleone/tooltip/tooltip";
import { Button } from "@/components/ui/button";
import { THEME_STORAGE_KEY } from "@/theme/config";
import { App } from "./App";
import { SHOWCASE } from "./api";
import "./index.css";

const Render = lazy(() => import("./Render").then((m) => ({ default: m.Render })));
const params = new URLSearchParams(location.search);

type BoundaryState = { error: Error | null; componentStack: string; reporting: boolean };

class AppErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null, componentStack: "", reporting: false };
  static getDerivedStateFromError(error: Error): Partial<BoundaryState> {
    return { error };
  }
  componentDidCatch(_error: Error, info: ErrorInfo) {
    this.setState({ componentStack: info.componentStack ?? "" });
  }
  render() {
    const { error, componentStack, reporting } = this.state;
    if (!error) return this.props.children;
    const { message, stack } = error;
    return (
      <div
        role="alert"
        className="flex min-h-svh flex-col items-start justify-center gap-4 bg-background p-6 text-foreground"
      >
        <h1 className="font-heading text-lg font-medium">Something went wrong</h1>
        <p className="max-w-prose text-sm text-destructive">{message || "Unexpected error"}</p>
        {stack && (
          <pre className="max-h-64 w-full max-w-2xl overflow-auto rounded-lg border bg-muted p-3 text-xs whitespace-pre-wrap">
            {stack}
          </pre>
        )}
        <div className="flex gap-2">
          <Button onClick={() => location.reload()}>Reload</Button>
          <Button variant="ghost" onClick={() => this.setState({ reporting: true })}>
            Send feedback
          </Button>
        </div>
        {reporting && (
          <FeedbackDialog
            source="Supplydrop"
            initial={{
              title: `Crash: ${message}`.slice(0, 200),
              description: `${stack ?? message}\n${componentStack}`.slice(0, 10_000),
            }}
            onClose={() => this.setState({ reporting: false })}
          />
        )}
      </div>
    );
  }
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider themes={themeOptions} storageKey={THEME_STORAGE_KEY}>
      <AppErrorBoundary>
        {!SHOWCASE && params.has("render") ? (
          <Render pack={params.get("pack") ?? ""} path={params.get("path") ?? ""} />
        ) : (
          <TooltipProvider>
            <App />
          </TooltipProvider>
        )}
      </AppErrorBoundary>
    </ThemeProvider>
  </StrictMode>,
);
