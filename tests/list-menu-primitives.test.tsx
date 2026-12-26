import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ActionMenu } from "@/components/ui/ActionMenu";
import { Dialog } from "@/components/ui/Dialog";

it("sets the intended autofocus before opening the native dialog", () => {
  const showModal = vi.fn(function (this: HTMLDialogElement) {
    expect(this.querySelector("[autofocus]")).toBe(within(this).getByText("Cancel"));
    this.setAttribute("open", "");
  });
  const prototype = HTMLDialogElement.prototype;
  const original = Object.getOwnPropertyDescriptor(prototype, "showModal");
  Object.defineProperty(prototype, "showModal", { configurable: true, value: showModal });
  try {
    render(<Dialog open title="Confirm" onClose={() => undefined}
      footer={<button data-dialog-initial-focus>Cancel</button>}>
      <label>Reason <textarea /></label>
    </Dialog>);
    expect(showModal).toHaveBeenCalledOnce();
    expect(screen.getByRole("dialog", { name: "Confirm" })).toBeVisible();
  } finally {
    if (original) Object.defineProperty(prototype, "showModal", original);
    else Reflect.deleteProperty(prototype, "showModal");
  }
});

it("wires a native auto popover and returns lost focus to its invoker on dismissal", () => {
  render(<ActionMenu trigger={{ children: "Actions" }} label="Actions">
    <button role="menuitem" disabled tabIndex={-1}>Unavailable</button>
    <button role="menuitem" tabIndex={-1}>Review</button>
  </ActionMenu>);
  const trigger = screen.getByRole("button", { name: "Actions" });
  const menu = document.getElementById(trigger.getAttribute("aria-controls")!)!;
  expect(trigger).toHaveAttribute("popovertarget", menu.id);
  expect(trigger).toHaveAttribute("aria-haspopup", "menu");
  expect(menu).toHaveAttribute("popover", "auto");
  const enabled = within(menu).getByText("Review");
  const dispatchToggle = (type: "beforetoggle" | "toggle", newState: "open" | "closed") =>
    fireEvent(menu, Object.assign(new Event(type), { newState }));
  dispatchToggle("beforetoggle", "open");
  expect(enabled).toHaveAttribute("autofocus");
  dispatchToggle("toggle", "open");
  expect(trigger).toHaveAttribute("aria-expanded", "true");

  enabled.focus();
  dispatchToggle("toggle", "closed");
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  expect(trigger).toHaveFocus();
});
