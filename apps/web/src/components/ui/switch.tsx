"use client";

import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import { motion, useReducedMotion, type MotionStyle } from "motion/react";
import { useState, type HTMLAttributes } from "react";

import { fluidSpring } from "~/lib/motionTokens";
import { cn } from "~/lib/utils";

const SWITCH_TRACK_CLASS_NAME =
  "inline-flex h-[calc(var(--thumb-size)+4px)] w-[calc(var(--thumb-size)*2)] shrink-0 cursor-pointer items-center rounded-full border p-px outline-none transition-[background-color,border-color] duration-200 [--switch-thumb-travel:calc(var(--thumb-size)-4px)] [--thumb-size:--spacing(5)] focus-visible:ring-2 focus-visible:ring-[color:var(--color-text-foreground)] focus-visible:ring-offset-2 focus-visible:ring-offset-background data-checked:border-[color:var(--color-text-accent)] data-checked:bg-[var(--color-text-accent)] data-unchecked:border-[color:color-mix(in_srgb,var(--color-text-foreground)_14%,transparent)] data-unchecked:bg-[color-mix(in_srgb,var(--color-text-foreground)_20%,var(--color-background-control-opaque))] data-disabled:cursor-not-allowed data-disabled:opacity-64 sm:[--thumb-size:--spacing(4)]";

const SWITCH_THUMB_CLASS_NAME =
  "pointer-events-none block aspect-square h-full rounded-full bg-[#F9F9FA] shadow-sm ring-1 ring-black/5 will-change-transform [transition:translate_.2s_ease-out,border-radius_.15s,scale_.1s_.1s,transform-origin_.15s]";

// Base UI supplies DOM event props; Motion uses these four names for its own
// animation/drag callbacks. This switch has no drag gesture or CSS animation.
function motionDomProps<T extends HTMLAttributes<HTMLElement>>(props: T) {
  const {
    onDrag: _onDrag,
    onDragStart: _onDragStart,
    onDragEnd: _onDragEnd,
    onAnimationStart: _onAnimationStart,
    style,
    ...rest
  } = props;
  return { ...rest, style: (style ?? {}) as MotionStyle };
}

function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  const reduceMotion = useReducedMotion();
  // Gesture variants inherited from the track can stay applied to the thumb when a toggle and a
  // pointer leave land close together, so the thumb's pose is derived from state instead.
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);

  return (
    <SwitchPrimitive.Root
      className={(state) =>
        cn(SWITCH_TRACK_CLASS_NAME, typeof className === "function" ? className(state) : className)
      }
      data-slot="switch"
      {...props}
      nativeButton
      render={(rootProps, state) => {
        const gestures = !state.disabled && !reduceMotion;
        const press = gestures && pressed;
        const hover = gestures && hovered;

        return (
          <motion.button
            {...motionDomProps(rootProps)}
            onHoverStart={() => setHovered(true)}
            onHoverEnd={() => setHovered(false)}
            onTapStart={() => setPressed(true)}
            onTap={() => setPressed(false)}
            onTapCancel={() => setPressed(false)}
          >
            <SwitchPrimitive.Thumb
              className={SWITCH_THUMB_CLASS_NAME}
              data-slot="switch-thumb"
              render={(thumbProps) => (
                <motion.span
                  {...motionDomProps(thumbProps)}
                  initial={false}
                  animate={{
                    x: state.checked ? "var(--switch-thumb-travel)" : 0,
                    scaleX: press ? 1.4 : hover ? 1.2 : 1,
                    scaleY: press ? 0.8 : 1,
                    transformOrigin: state.checked ? "right center" : "left center",
                  }}
                  transition={reduceMotion ? { duration: 0 } : fluidSpring.moderate}
                />
              )}
            />
          </motion.button>
        );
      }}
    />
  );
}

export { Switch, SWITCH_THUMB_CLASS_NAME, SWITCH_TRACK_CLASS_NAME };
