import { StrictMode, lazy } from "react";
import { createRoot } from "react-dom/client";
import { themeOptions } from "virtual:theme-options";
import { ThemeProvider } from "@/components/soleone/theme";
import { TooltipProvider } from "@/components/soleone/tooltip/tooltip";
import { THEME_STORAGE_KEY } from "@/theme/config";
import { App } from "./App";
import { SHOWCASE } from "./api";
import "./index.css";

const Render = lazy(() => import("./Render").then((m) => ({ default: m.Render })));
const params = new URLSearchParams(location.search);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider themes={themeOptions} storageKey={THEME_STORAGE_KEY}>
      {!SHOWCASE && params.has("render") ? (
        <Render pack={params.get("pack") ?? ""} path={params.get("path") ?? ""} />
      ) : (
        <TooltipProvider>
          <App />
        </TooltipProvider>
      )}
    </ThemeProvider>
  </StrictMode>,
);
