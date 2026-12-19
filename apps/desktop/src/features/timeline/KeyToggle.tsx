import { keyframeAt, type AnimatableProperty, type PropertyTrack } from "@toonix/core";
import { Diamond } from "lucide-react";
import type { ReactNode } from "react";
import { propertyLabel, type TargetRef } from "./context";
import { toggleKeyframe } from "./keyframeActions";

/**
 * A field with a keyframe diamond: hollow grey when the property is not animated, hollow violet when it
 * is animated but has no keyframe at the playhead, filled when there is one. Clicking adds or removes
 * the keyframe at the playhead.
 */
export function KeyedField({
  target,
  property,
  track,
  frame,
  enabled,
  locked,
  children,
}: {
  target: TargetRef;
  property: AnimatableProperty;
  track: PropertyTrack | undefined;
  frame: number;
  enabled: boolean;
  locked: boolean;
  children: ReactNode;
}) {
  if (!enabled) return <>{children}</>;
  const onKey = track ? keyframeAt(track, frame) !== undefined : false;
  const label = propertyLabel(target, property);
  return (
    <div className="inspector-keyed">
      {children}
      <button
        type="button"
        className={`tl-keytoggle${onKey ? " is-on" : track ? " is-animated" : ""}`}
        aria-label={`${onKey ? "Remove" : "Add"} ${label} keyframe`}
        aria-pressed={onKey}
        title={onKey ? `Remove the ${label} keyframe at this frame` : `Add a ${label} keyframe at this frame`}
        disabled={locked}
        onClick={() => {
          toggleKeyframe(target, property);
        }}
      >
        <Diamond className="tx-icon" aria-hidden />
      </button>
    </div>
  );
}
