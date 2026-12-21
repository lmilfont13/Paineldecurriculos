"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

type SnapshotEntry = {
  left: number;
  top: number;
  index: number;
};

type FlipOptions = {
  highlightTopOnStatic?: boolean;
};

const MAX_FLIGHT_DISTANCE = 1600;
const REORDER_DURATION_MS = 540;
const REORDER_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const ELEVATED_SHADOW = "0 18px 34px -10px rgba(28, 25, 23, 0.16)";
const BASE_SHADOW = "0 1px 3px rgba(0, 0, 0, 0.04)";

function clearNodeStyles(el: HTMLElement) {
  el.style.zIndex = "";
  el.style.willChange = "";
}

/**
 * Animação FLIP física sem dependências externas usando Web Animations API.
 * Chame `capture()` antes de atualizar o estado que reordena `orderedIds`.
 */
export function useFlipReorder<T extends HTMLElement = HTMLDivElement>(
  orderedIds: readonly string[],
  options?: FlipOptions
) {
  const nodesRef = useRef<Map<string, T>>(new Map());
  const refCallbacksRef = useRef<Map<string, (el: T | null) => void>>(new Map());
  const pendingSnapshotRef = useRef<Map<string, SnapshotEntry> | null>(null);
  const animationsRef = useRef<Map<string, Animation>>(new Map());
  const orderedIdsRef = useRef<readonly string[]>(orderedIds);
  const highlightTopRef = useRef(Boolean(options?.highlightTopOnStatic));

  orderedIdsRef.current = orderedIds;
  highlightTopRef.current = Boolean(options?.highlightTopOnStatic);

  const orderKey = orderedIds.join("|");

  const getRef = useCallback((id: string) => {
    const cached = refCallbacksRef.current.get(id);
    if (cached) return cached;

    const callback = (el: T | null) => {
      if (el) {
        nodesRef.current.set(id, el);
      } else {
        nodesRef.current.delete(id);
      }
    };
    refCallbacksRef.current.set(id, callback);
    return callback;
  }, []);

  const capture = useCallback(() => {
    if (typeof window === "undefined") return;

    const snapshot = new Map<string, SnapshotEntry>();
    const ids = orderedIdsRef.current;

    for (let index = 0; index < ids.length; index++) {
      const id = ids[index];
      const el = nodesRef.current.get(id);
      if (!el) continue;

      const rect = el.getBoundingClientRect();
      snapshot.set(id, {
        left: rect.left + window.scrollX,
        top: rect.top + window.scrollY,
        index,
      });

      const active = animationsRef.current.get(id);
      if (active) {
        active.cancel();
        animationsRef.current.delete(id);
        clearNodeStyles(el);
      }
    }

    pendingSnapshotRef.current = snapshot;
  }, []);

  useLayoutEffect(() => {
    const snapshot = pendingSnapshotRef.current;
    if (!snapshot) return;
    pendingSnapshotRef.current = null;

    if (typeof window === "undefined") return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;

    const ids = orderedIdsRef.current;

    for (let newIndex = 0; newIndex < ids.length; newIndex++) {
      const id = ids[newIndex];
      const el = nodesRef.current.get(id);
      if (!el || typeof el.animate !== "function") continue;

      const previousAnim = animationsRef.current.get(id);
      if (previousAnim) {
        previousAnim.cancel();
        animationsRef.current.delete(id);
        clearNodeStyles(el);
      }

      const rect = el.getBoundingClientRect();
      const newLeft = rect.left + window.scrollX;
      const newTop = rect.top + window.scrollY;
      const prev = snapshot.get(id);

      let anim: Animation | null = null;

      if (!prev) {
        el.style.willChange = "transform, opacity";
        anim = el.animate(
          [
            { opacity: 0, transform: "translate3d(0, 10px, 0)" },
            { opacity: 1, transform: "translate3d(0, 0, 0)" },
          ],
          {
            duration: 320,
            delay: Math.min(newIndex * 18, 180),
            easing: REORDER_EASING,
            fill: "backwards",
          }
        );
      } else {
        const dx = prev.left - newLeft;
        const dy = prev.top - newTop;
        const dist = Math.hypot(dx, dy);

        if (dist < 1) {
          if (newIndex === 0 && highlightTopRef.current) {
            el.style.willChange = "transform";
            anim = el.animate(
              [
                { transform: "scale(1)" },
                { transform: "scale(1.02)" },
                { transform: "scale(1)" },
              ],
              {
                duration: 360,
                easing: REORDER_EASING,
              }
            );
          } else {
            continue;
          }
        } else if (dist > MAX_FLIGHT_DISTANCE) {
          el.style.willChange = "transform, opacity";
          anim = el.animate(
            [
              { opacity: 0.25, transform: "translate3d(0, 16px, 0)" },
              { opacity: 1, transform: "translate3d(0, 0, 0)" },
            ],
            {
              duration: 340,
              easing: REORDER_EASING,
              fill: "backwards",
            }
          );
        } else {
          const climbed = newIndex < prev.index;
          const delay = Math.min(newIndex * 20, 240);
          el.style.zIndex = climbed ? "20" : "5";
          el.style.willChange = "transform";

          const keyframes: Keyframe[] = climbed
            ? [
                {
                  offset: 0,
                  transform: `translate3d(${dx}px, ${dy}px, 0) scale(1)`,
                  boxShadow: BASE_SHADOW,
                },
                {
                  offset: 0.42,
                  transform: `translate3d(${dx * 0.35}px, ${dy * 0.35 - 6}px, 0) scale(1.028)`,
                  boxShadow: ELEVATED_SHADOW,
                },
                {
                  offset: 1,
                  transform: "translate3d(0, 0, 0) scale(1)",
                  boxShadow: BASE_SHADOW,
                },
              ]
            : [
                {
                  offset: 0,
                  transform: `translate3d(${dx}px, ${dy}px, 0) scale(1)`,
                },
                {
                  offset: 0.45,
                  transform: `translate3d(${dx * 0.45}px, ${dy * 0.45}px, 0) scale(0.98)`,
                },
                {
                  offset: 1,
                  transform: "translate3d(0, 0, 0) scale(1)",
                },
              ];

          anim = el.animate(keyframes, {
            duration: REORDER_DURATION_MS,
            delay,
            easing: REORDER_EASING,
            fill: "backwards",
          });
        }
      }

      if (anim) {
        animationsRef.current.set(id, anim);
        const cleanup = () => {
          if (animationsRef.current.get(id) === anim) {
            animationsRef.current.delete(id);
          }
          clearNodeStyles(el);
        };
        anim.onfinish = cleanup;
        anim.oncancel = cleanup;
      }
    }
  }, [orderKey]);

  useEffect(() => {
    const animations = animationsRef.current;
    const nodes = nodesRef.current;
    return () => {
      for (const [id, anim] of animations.entries()) {
        anim.cancel();
        const el = nodes.get(id);
        if (el) clearNodeStyles(el);
      }
      animations.clear();
    };
  }, []);

  return { getRef, capture };
}
