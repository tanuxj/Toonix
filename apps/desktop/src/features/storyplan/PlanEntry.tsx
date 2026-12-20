/**
 * Ways into the story plan: the button in the Story workspace's scene list, and the note in the
 * assistant panel that says a plan is waiting for review.
 */
import { ClipboardList } from "lucide-react";
import { useDocument } from "../../stores/session";
import { Button, IconButton } from "../../ui/Button";
import { openMenu } from "../../ui/overlays";
import { toggleAssistant } from "../assistant/assistantSession";
import { editSavedPlan, setPlanOpen, startBlankPlan, usePlan } from "./planStore";

/** Opens the plan: the one being reviewed, the project's own, or a menu to start one. */
export function StoryPlanButton() {
  const draft = usePlan((s) => s.draft !== null);
  const saved = useDocument((d) => d.storyPlan !== null);
  return (
    <IconButton
      size="sm"
      icon={ClipboardList}
      label={draft ? "Review the story plan" : saved ? "Story plan" : "Plan a story"}
      active={draft}
      onClick={(e) => {
        if (draft) {
          setPlanOpen(true);
          return;
        }
        if (saved) {
          editSavedPlan();
          return;
        }
        const rect = e.currentTarget.getBoundingClientRect();
        openMenu({
          x: rect.left,
          y: rect.bottom,
          anchor: rect,
          items: [
            { label: "Plan a story by hand", onSelect: startBlankPlan },
            {
              label: "Ask the assistant to plan a story",
              onSelect: () => {
                toggleAssistant(true);
              },
            },
          ],
        });
      }}
    />
  );
}

/** Shown in the assistant panel while a plan is waiting and its window is closed. */
export function PlanBanner() {
  const waiting = usePlan((s) => s.draft !== null && !s.open);
  if (!waiting) return null;
  return (
    <div className="plan-banner" role="status">
      <span>A story plan is waiting for your review.</span>
      <Button
        size="sm"
        variant="primary"
        onClick={() => {
          setPlanOpen(true);
        }}
      >
        Review plan
      </Button>
    </div>
  );
}
