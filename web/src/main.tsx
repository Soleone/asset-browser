import { Component, type ReactNode, StrictMode, lazy } from "react";
import { createRoot } from "react-dom/client";
import { themeOptions } from "virtual:theme-options";
import { ThemeProvider } from "@/components/soleone/theme";
import { TooltipProvider } from "@/components/soleone/tooltip/tooltip";
import { Button } from "@/components/ui/button";
import { THEME_STORAGE_KEY } from "@/theme/config";
import { App } from "./App";
import { SHOWCASE } from "./api";
import "./index.css";

const Render = lazy(() => import("./Render").then((m) => ({ default: m.Render })));
const params = new URLSearchParams(location.search);

class AppErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    const { message, stack } = this.state.error;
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
        <Button onClick={() => location.reload()}>Reload</Button>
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
