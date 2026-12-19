"use client";

import { useEffect, useRef } from "react";
import type { TranscriptItem } from "@/lib/realtime/conversation";
import { cn } from "@/lib/utils";

export function Transcript({ items }: { items: TranscriptItem[] }) {
  const endRef = useRef<HTMLDivElement>(null);
  const visible = items.filter((i) => i.text.length > 0);

  useEffect(() => {
    const end = endRef.current;
    if (!end || !end.getClientRects().length) return;
    // Scroll this panel only; incoming speech must not move the page away from the mic.
    const panel = end.closest("[data-transcript-scroll]");
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [items]);

  if (visible.length === 0) {
    return (
      <p className="text-center text-sm text-muted-foreground">
        Your conversation will appear here.
      </p>
    );
  }

  return (
    <div
      className="max-h-80 overflow-y-auto overscroll-contain"
      data-transcript-scroll
    >
      <ol className="flex flex-col gap-3" aria-live="polite">
        {visible.map((item) => (
          <li
            key={item.id}
            className={cn(
              "max-w-[90%] rounded-2xl px-4 py-3 text-sm leading-relaxed break-words",
              item.role === "user"
                ? "self-end rounded-br-md border border-blue-400/15 bg-blue-500/15 text-blue-100"
                : "self-start rounded-bl-md bg-muted text-foreground",
              !item.final && "opacity-70",
            )}
          >
            <span className="mb-1 block text-[10px] font-medium text-muted-foreground">
              {item.role === "user" ? "You" : "Voice"}
            </span>
            {item.text}
            {item.interrupted && (
              <span className="ml-2 text-xs italic opacity-70">
                (interrupted)
              </span>
            )}
          </li>
        ))}
      </ol>
      <div ref={endRef} />
    </div>
  );
}
