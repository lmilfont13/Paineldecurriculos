"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";

type SnapshotEntry = {
  left: number;
  top: number;
  index: number;
};

type FlipOptions = {
  highlightTopOnStatic?: boolean;
  triggerKey?: string;
};

const MAX_FLIGHT_DISTANCE = 1600;
const REORDER_DURATION_MS = 780;
const GLIDE_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const DEPTH_EASING = "ease-in-out";
const ELEVATED_SHADOW = "0 22px 42px -12px rgba(28, 25, 23, 0.22)";
const BASE_SHADOW = "0 1px 3px rgba(28, 25, 23, 0.06)";
const DEFAULT_BRAND_COLOR = "#7c1d3c";
const DEFAULT_BORDER_COLOR = "#e4e4e7";

function clearNodeStyles(el: HTMLElement) {
  el.style.zIndex = "";
  el.style.willChange = "";
}

function cancelNodeAnimations(map: Map<string, Animation[]>, id: string, el?: HTMLElement | null) {
  const existing = map.get(id);
  if (!existing) return;
  for (const anim of existing) {
    anim.cancel();
  }
  map.delete(id);
  if (el) clearNodeStyles(el);
}

/**
 * Animação FLIP física sem dependências externas usando Web Animations API.
 * Chame `capture()` antes de atualizar o estado que reordena `orderedIds`.
 * Como é disparada exclusivamente por ação explícita do usuário, roda de forma
 * fluida e consistente independentemente de `prefers-reduced-motion`.
 */
export function useFlipReorder<T extends HTMLElement = HTMLDivElement>(
  orderedIds: readonly string[],
  options?: FlipOptions
) {
  const nodesRef = useRef<Map<string, T>>(new Map());
  const refCallbacksRef = useRef<Map<string, (el: T | null) => void>>(new Map());
  const pendingSnapshotRef = useRef<Map<string, SnapshotEntry> | null>(null);
  const animationsRef = useRef<Map<string, Animation[]>>(new Map());
  const orderedIdsRef = useRef<readonly string[]>(orderedIds);
  const highlightTopRef = useRef(Boolean(options?.highlightTopOnStatic));

  orderedIdsRef.current = orderedIds;
  highlightTopRef.current = Boolean(options?.highlightTopOnStatic);

  const orderKey = orderedIds.join("|");
  const effectKey = `${orderKey}::${options?.triggerKey ?? ""}`;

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

      cancelNodeAnimations(animationsRef.current, id, el);
    }

    pendingSnapshotRef.current = snapshot;
  }, []);

  useLayoutEffect(() => {
    const snapshot = pendingSnapshotRef.current;
    if (!snapshot) return;
    pendingSnapshotRef.current = null;

    if (typeof window === "undefined") return;

    const ids = orderedIdsRef.current;

    // Resolve a cor da marca uma vez para interpolar `borderColor` nos keyframes WAAPI.
    let brandColor = DEFAULT_BRAND_COLOR;
    for (const id of ids) {
      const firstEl = nodesRef.current.get(id);
      if (firstEl) {
        const computed = window.getComputedStyle(firstEl).getPropertyValue("--brand-primary").trim();
        if (computed) brandColor = computed;
        break;
      }
    }

    let movedCounter = 0;

    for (let newIndex = 0; newIndex < ids.length; newIndex++) {
      const id = ids[newIndex];
      const el = nodesRef.current.get(id);
      if (!el || typeof el.animate !== "function") continue;

      cancelNodeAnimations(animationsRef.current, id, el);

      const rect = el.getBoundingClientRect();
      const newLeft = rect.left + window.scrollX;
      const newTop = rect.top + window.scrollY;
      const prev = snapshot.get(id);

      let primaryAnim: Animation | null = null;
      const nodeAnims: Animation[] = [];

      if (!prev) {
        el.style.willChange = "transform, opacity";
        primaryAnim = el.animate(
          [
            { opacity: 0, transform: "translate3d(0, 12px, 0)" },
            { opacity: 1, transform: "translate3d(0, 0, 0)" },
          ],
          {
            duration: 360,
            delay: Math.min(newIndex * 20, 200),
            easing: GLIDE_EASING,
            fill: "backwards",
          }
        );
        nodeAnims.push(primaryAnim);
      } else {
        const dx = prev.left - newLeft;
        const dy = prev.top - newTop;
        const dist = Math.hypot(dx, dy);

        if (dist < 1) {
          if (newIndex === 0 && highlightTopRef.current) {
            el.style.willChange = "transform";
            const pulseKeyframes: Keyframe[] = [
              { offset: 0, scale: "1", borderColor: DEFAULT_BORDER_COLOR },
              { offset: 0.45, scale: "1.025", borderColor: brandColor },
              { offset: 1, scale: "1", borderColor: DEFAULT_BORDER_COLOR },
            ];
            primaryAnim = el.animate(pulseKeyframes, {
              duration: 480,
              easing: DEPTH_EASING,
            });
            nodeAnims.push(primaryAnim);
          } else {
            continue;
          }
        } else if (dist > MAX_FLIGHT_DISTANCE) {
          el.style.willChange = "transform, opacity";
          primaryAnim = el.animate(
            [
              { opacity: 0.25, transform: "translate3d(0, 16px, 0)" },
              { opacity: 1, transform: "translate3d(0, 0, 0)" },
            ],
            {
              duration: 360,
              easing: GLIDE_EASING,
              fill: "backwards",
            }
          );
          nodeAnims.push(primaryAnim);
        } else {
          const climbed = newIndex < prev.index;
          const delay = Math.min(movedCounter * 26, 280);
          movedCounter += 1;

          el.style.zIndex = climbed ? "25" : "5";
          el.style.willChange = "transform";

          // 1. Deslocamento contínuo em 2 keyframes (sem tranco no meio do voo).
          const glideAnim = el.animate(
            [
              { transform: `translate3d(${dx}px, ${dy}px, 0)` },
              { transform: "translate3d(0, 0, 0)" },
            ],
            {
              duration: REORDER_DURATION_MS,
              delay,
              easing: GLIDE_EASING,
              fill: "backwards",
            }
          );

          // 2. Elevação, profundidade e brilho de chegada em propriedades independentes.
          const depthKeyframes: Keyframe[] = climbed
            ? [
                {
                  offset: 0,
                  scale: "1",
                  boxShadow: BASE_SHADOW,
                },
                {
                  offset: 0.35,
                  scale: "1.035",
                  boxShadow: ELEVATED_SHADOW,
                  borderColor: brandColor,
                },
                {
                  offset: 1,
                  scale: "1",
                  boxShadow: BASE_SHADOW,
                  borderColor: DEFAULT_BORDER_COLOR,
                },
              ]
            : [
                {
                  offset: 0,
                  scale: "1",
                  opacity: 1,
                },
                {
                  offset: 0.4,
                  scale: "0.97",
                  opacity: 0.78,
                },
                {
                  offset: 1,
                  scale: "1",
                  opacity: 1,
                },
              ];

          const depthAnim = el.animate(depthKeyframes, {
            duration: REORDER_DURATION_MS,
            delay,
            easing: DEPTH_EASING,
            fill: "backwards",
          });

          primaryAnim = glideAnim;
          nodeAnims.push(glideAnim, depthAnim);
        }
      }

      if (primaryAnim) {
        animationsRef.current.set(id, nodeAnims);
        const cleanup = () => {
          if (animationsRef.current.get(id) === nodeAnims) {
            animationsRef.current.delete(id);
          }
          clearNodeStyles(el);
        };
        primaryAnim.onfinish = cleanup;
        primaryAnim.oncancel = cleanup;
      }
    }
  }, [effectKey]);

  useEffect(() => {
    const animations = animationsRef.current;
    const nodes = nodesRef.current;
    return () => {
      for (const [id, anims] of animations.entries()) {
        for (const anim of anims) {
          anim.cancel();
        }
        const el = nodes.get(id);
        if (el) clearNodeStyles(el);
      }
      animations.clear();
    };
  }, []);

  return { getRef, capture };
}
