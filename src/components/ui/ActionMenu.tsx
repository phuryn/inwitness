"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button, type ButtonProps } from "./Button";

function positionMenu(element: HTMLElement, trigger: HTMLButtonElement) {
  const bounds = trigger.getBoundingClientRect();
  const height = document.documentElement.clientHeight;
  const above = bounds.top > height - bounds.bottom;
  element.toggleAttribute("data-above", above);
  element.style.setProperty("--hb-popover-end", `${bounds.right}px`);
  element.style.setProperty("--hb-popover-edge", `${above ? height - bounds.top : bounds.bottom}px`);
}

export function ActionMenu({ trigger, label, children }: {
  trigger: ButtonProps;
  label: string;
  children: ReactNode;
}) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    function reposition() {
      if (menu.current && button.current) positionMenu(menu.current, button.current);
    }
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    return () => {
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open]);

  function items(element: HTMLElement) {
    return [...element.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled):not([aria-disabled="true"])')];
  }

  function dismiss() {
    menu.current?.hidePopover();
    button.current?.focus({ preventScroll: true });
  }

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    const choices = items(event.currentTarget);
    if (event.key === "Tab") {
      dismiss();
      return;
    }
    if (!choices.length) return;
    const index = choices.indexOf(document.activeElement as HTMLElement);
    let next: HTMLElement;
    switch (event.key) {
      case "ArrowDown": next = choices[(index + 1) % choices.length]; break;
      case "ArrowUp": next = choices[index <= 0 ? choices.length - 1 : index - 1]; break;
      case "Home": next = choices[0]; break;
      case "End": next = choices[choices.length - 1]; break;
      default: return;
    }
    event.preventDefault();
    next.focus();
  }

  return <>
    <Button {...trigger} ref={button} popoverTarget={id} aria-controls={id} aria-haspopup="menu" aria-expanded={open} />
    <div ref={menu} id={id} popover="auto" className="hb-popover hb-action-popover"
      onBeforeToggle={(event) => {
        if (event.newState !== "open" || !button.current) return;
        const element = event.currentTarget;
        element.querySelector("[autofocus]")?.removeAttribute("autofocus");
        items(element)[0]?.setAttribute("autofocus", "");
        positionMenu(element, button.current);
      }}
      onToggle={(event) => {
        const element = event.currentTarget;
        const isOpen = event.newState === "open";
        setOpen(isOpen);
        const focused = document.activeElement;
        if (!isOpen && (focused === document.body || element.contains(focused))) {
          button.current?.focus({ preventScroll: true });
        }
      }}>
      <div role="menu" aria-label={label} className="hb-menu" onKeyDown={moveFocus}
        onClickCapture={(event) => {
          const item = (event.target as Element).closest('[role="menuitem"]');
          if (item && items(event.currentTarget).includes(item as HTMLElement)) dismiss();
        }}>
        {children}
      </div>
    </div>
  </>;
}
