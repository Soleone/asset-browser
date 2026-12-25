import { CircleAlert, CircleCheck, LoaderCircle } from "lucide-react";
import { type ReactNode, useState } from "react";
import { pickFolder } from "@/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function SettingList({ children }: { children: ReactNode }) {
  return <ul className="divide-y rounded-lg border">{children}</ul>;
}

/** One thing to set: what it is and how it stands on the left, what to do about it on the right. */
export function SettingRow({
  title,
  status,
  action,
  children,
}: {
  title: ReactNode;
  status?: "ready" | "todo";
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
      <div className="flex min-w-60 flex-1 flex-col gap-1">
        <h3 className="flex items-center gap-2 font-medium">
          {status === "ready" && <CircleCheck className="size-4 text-success" aria-label="Ready" />}
          {status === "todo" && (
            <CircleAlert className="size-4 text-warning" aria-label="Needs something" />
          )}
          {title}
        </h3>
        {children && <div className="wrap-anywhere text-muted-foreground">{children}</div>}
      </div>
      {action}
    </li>
  );
}

export function SetupProblem({ children }: { children: ReactNode }) {
  return (
    children && (
      <p role="alert" className="wrap-anywhere text-sm text-destructive">
        {children}
      </p>
    )
  );
}

export function Looking({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle className="size-4 shrink-0 motion-safe:animate-spin" aria-hidden />
      {children}
    </p>
  );
}

/** Asks for a folder in the system's window, or as text where that can't open. */
export function FolderButton({
  label = "Change",
  name,
  size = "sm",
  disabled,
  onPick,
}: {
  label?: string;
  /** What the folder is for. */
  name: string;
  size?: "sm" | "default";
  disabled?: boolean;
  onPick: (folder: string) => void;
}) {
  const [picking, setPicking] = useState(false);
  const [typed, setTyped] = useState<string>();
  if (typed !== undefined)
    return (
      <form
        className="flex w-full gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          setTyped(undefined);
          onPick(typed.trim());
        }}
      >
        <Input
          autoFocus
          required
          spellCheck={false}
          aria-label={name}
          placeholder="Path of the folder"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        <Button type="submit" disabled={!typed.trim()}>
          Use
        </Button>
        <Button type="button" variant="ghost" onClick={() => setTyped(undefined)}>
          Cancel
        </Button>
      </form>
    );
  return (
    <Button
      variant="outline"
      size={size}
      aria-label={`${label}: ${name}`}
      disabled={disabled || picking}
      onClick={async () => {
        setPicking(true);
        try {
          const { folder } = await pickFolder();
          if (folder) onPick(folder);
        } catch {
          setTyped("");
        } finally {
          setPicking(false);
        }
      }}
    >
      {picking ? "Choosing…" : label}
    </Button>
  );
}
