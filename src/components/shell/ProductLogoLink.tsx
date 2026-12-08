"use client";

import Link from "next/link";
import { useId, useLayoutEffect, useRef, useState, type ComponentProps, type KeyboardEvent } from "react";
import { Icon } from "@/components/ui/Icon";
import { t } from "@/i18n";

const lightLogo = "/brand/inwitness-logo.svg";
const downloads = [
  [lightLogo, "brand.downloadLogo"],
  ["/brand/inwitness-logo-dark.svg", "brand.downloadDarkLogo"],
  ["/brand/inwitness-brand-kit.zip", "brand.downloadKit"],
] as const;

export function ProductLogoLink({ href, onNavigate }: Pick<ComponentProps<typeof Link>, "href" | "onNavigate">) {
  const link = useRef<HTMLAnchorElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const [feedback, setFeedback] = useState<"brand.copied" | "brand.copyFailed" | null>(null);

  useLayoutEffect(() => {
    const element = menu.current;
    if (!point || !element) return;
    element.showPopover();
    const gap = Number.parseFloat(getComputedStyle(element).paddingInlineStart) || 0;
    element.style.left = `${Math.max(gap, Math.min(point.x, innerWidth - element.offsetWidth - gap))}px`;
    element.style.top = `${Math.max(gap, Math.min(point.y, innerHeight - element.offsetHeight - gap))}px`;
    element.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [point]);

  function open(x: number, y: number) {
    setFeedback(null);
    setPoint({ x, y });
  }

  function close() {
    setPoint(null);
    link.current?.focus({ preventScroll: true });
  }

  function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const index = items.indexOf(document.activeElement as HTMLElement);
    switch (event.key) {
      case "ArrowDown": items[(index + 1) % items.length].focus(); break;
      case "ArrowUp": items[(index + items.length - 1) % items.length].focus(); break;
      case "Home": items[0].focus(); break;
      case "End": items[items.length - 1].focus(); break;
      case "Escape": close(); break;
      case "Tab": close(); return;
      default: return;
    }
    event.preventDefault();
  }

  async function copyLogo() {
    try {
      const source = fetch(lightLogo).then((response) => {
        if (!response.ok) throw new Error("Logo unavailable");
        return response.text();
      });
      if (navigator.clipboard?.write && typeof ClipboardItem !== "undefined") {
        // Start the write within the click's user activation, including in Safari.
        await navigator.clipboard.write([new ClipboardItem({
          "text/plain": source.then((text) => new Blob([text], { type: "text/plain" })),
        })]);
      } else {
        await navigator.clipboard.writeText(await source);
      }
      setFeedback("brand.copied");
    } catch {
      setFeedback("brand.copyFailed");
    }
  }

  return <>
    <Link ref={link} href={href} onNavigate={onNavigate} className="hb-product hb-product-lockup"
      aria-haspopup="menu" aria-expanded={point !== null} aria-controls={point ? menuId : undefined}
      onContextMenu={(event) => {
        if ("pointerType" in event.nativeEvent && event.nativeEvent.pointerType === "touch") return;
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.button === 2) open(event.clientX, event.clientY);
        else open(bounds.left, bounds.bottom);
      }}
      onKeyDown={(event) => {
        if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        open(bounds.left, bounds.bottom);
      }}>
      <Icon name="brand" />
      <span className="hb-product-name">{t("app.name")}</span>
    </Link>
    {point && <div ref={menu} id={menuId} popover="auto" className="hb-context-menu"
      onToggle={(event) => { if (event.newState === "closed") close(); }}>
      <div role="menu" aria-label={t("brand.menu")} className="hb-menu" onKeyDown={moveFocus}>
        <button type="button" className="hb-menu-item" role="menuitem" tabIndex={-1} onClick={copyLogo}>
          {t("brand.copyLogo")}
        </button>
        {downloads.map(([url, label]) => <a key={url} href={url} download role="menuitem" tabIndex={-1} className="hb-menu-item">
          {t(label)}
        </a>)}
        {feedback && <span className="hb-menu-note hb-meta" role="status">{t(feedback)}</span>}
      </div>
    </div>}
  </>;
}
