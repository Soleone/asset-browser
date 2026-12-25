import { useEffect } from "react";
import { AgentChoice } from "@/AgentChoice";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AnchoredDialogContent } from "@/components/variants/dialog";
import { SetupProblem } from "@/SettingRows";
import { useSetup } from "@/setup";

/** Chooses the agent right where one is needed. */
export function AgentDialog({
  open,
  onOpenChange,
  onChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: () => Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AnchoredDialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Choose an agent</DialogTitle>
          <DialogDescription>
            Checks and plans what you make, estimates sizes and describes your assets, on your own
            plan. You can change it in Settings.
          </DialogDescription>
        </DialogHeader>
        <Choice onChange={onChange} />
        <DialogClose render={<Button className="justify-self-end" />}>Done</DialogClose>
      </AnchoredDialogContent>
    </Dialog>
  );
}

function Choice({ onChange }: { onChange: () => Promise<void> }) {
  const setup = useSetup();
  useEffect(() => {
    if (setup.setup) void onChange();
  }, [setup.setup, onChange]);
  return (
    <>
      <SetupProblem>{setup.error}</SetupProblem>
      <AgentChoice setup={setup} />
    </>
  );
}
