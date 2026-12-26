import { PageLink } from "./PageLink";
import type {
  AnchorHTMLAttributes,
  ButtonHTMLAttributes,
  ReactNode,
  Ref,
} from "react";

export type ButtonVariant = "secondary" | "primary" | "danger" | "icon";

function buildButtonClasses(
  variant: ButtonVariant,
  block?: boolean,
  className?: string
): string {
  const classes = ["hb-btn"];
  if (variant === "primary") classes.push("hb-btn-primary");
  if (variant === "danger") classes.push("hb-btn-danger");
  if (variant === "icon") classes.push("hb-btn-icon");
  if (block) classes.push("hb-btn-block");
  if (className) classes.push(className);
  return classes.join(" ");
}

type StandardButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Exclude<ButtonVariant, "icon">;
  block?: boolean;
  children: ReactNode;
};

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant: "icon";
  "aria-label": string;
  block?: never;
  children: ReactNode;
};

export type ButtonProps = StandardButtonProps | IconButtonProps;

export function Button({
  variant = "secondary",
  block,
  className,
  type = "button",
  children,
  ref,
  ...rest
}: ButtonProps & { ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      type={type}
      ref={ref}
      className={buildButtonClasses(variant, block, className)}
      {...rest}
    >
      {children}
    </button>
  );
}

export interface ButtonLinkProps
  extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href: string;
  prefetch?: boolean;
  variant?: Exclude<ButtonVariant, "icon">;
  block?: boolean;
  children: ReactNode;
}

export function ButtonLink({
  href,
  prefetch,
  variant = "secondary",
  block,
  className,
  children,
  ...rest
}: ButtonLinkProps) {
  return (
    <PageLink
      href={href}
      prefetch={prefetch}
      className={buildButtonClasses(variant, block, className)}
      {...rest}
    >
      {children}
    </PageLink>
  );
}
