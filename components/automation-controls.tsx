"use client";

import { setAutomationState } from "@/lib/actions/settings";
import { ActionButton } from "./client";
import { Badge } from "./ui";

/**
 * Always-visible automation state with the emergency stop. The buttons only
 * flip a flag; the queue enforces it on the server before every single action.
 */
export function AutomationControls({ paused, stopped }: { paused: boolean; stopped: boolean }) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-muted">Automation</span>
        <Badge tone={stopped ? "danger" : paused ? "warning" : "success"}>{stopped ? "Stopped" : paused ? "Paused" : "Active"}</Badge>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {stopped ? (
          <ActionButton size="sm" showMessage={false} action={() => setAutomationState("clear_stop")} confirm="Clear the emergency stop? Automation stays paused until you resume it.">
            Clear stop
          </ActionButton>
        ) : (
          <>
            <ActionButton size="sm" showMessage={false} action={() => setAutomationState(paused ? "resume" : "pause")}>
              {paused ? "Resume" : "Pause"}
            </ActionButton>
            <ActionButton
              size="sm"
              variant="danger"
              showMessage={false}
              action={() => setAutomationState("emergency_stop")}
              confirm="Stop all sending and submitting now? Anything already in flight will finish and record its real result."
            >
              Emergency stop
            </ActionButton>
          </>
        )}
      </div>
    </div>
  );
}
