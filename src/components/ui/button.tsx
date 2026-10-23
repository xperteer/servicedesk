import { cva, type VariantProps } from "class-variance-authority";
import Link from "next/link";
import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Touch-Bedienung (pointer: coarse – Smartphone, Tablet): größere Schaltflächen und eine unsichtbar erweiterte
 * Trefferfläche von mindestens 44 px. Mit Maus bleibt die kompakte Darstellung des Arbeitsplatzes unverändert.
 */
export const touchTarget = "pointer-coarse:relative pointer-coarse:after:absolute pointer-coarse:after:-inset-1";

export const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors select-none disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0 " + touchTarget,
  {
    variants: {
      variant: {
        primary: "bg-accent text-accent-ink hover:bg-accent-hover",
        secondary: "border border-line-strong bg-surface text-ink hover:bg-surface-2",
        ghost: "text-ink-2 hover:bg-surface-2 hover:text-ink",
        danger: "border border-danger/40 bg-surface text-danger hover:bg-danger-soft",
        note: "bg-note-ink text-note hover:opacity-90",
      },
      size: {
        sm: "h-7 px-2.5 text-[12px] pointer-coarse:h-9 pointer-coarse:px-3 pointer-coarse:text-[13px]",
        md: "h-8 px-3 text-[13px] pointer-coarse:h-10",
        icon: "size-8 pointer-coarse:size-10",
        "icon-sm": "size-7 pointer-coarse:size-9",
      },
    },
    defaultVariants: { variant: "secondary", size: "md" },
  },
);

export type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & {
    /** Rendert die Schaltfläche als internen Link (`href` erforderlich). */
    asChildLink?: boolean;
    href?: string;
  };

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, type = "button", asChildLink, href, children, ...props }, ref) => {
  if (asChildLink && href) {
    return (
      <Link href={href} className={cn(buttonVariants({ variant, size }), className)}>
        {children}
      </Link>
    );
  }
  return (
    <button ref={ref} type={type} className={cn(buttonVariants({ variant, size }), className)} {...props}>
      {children}
    </button>
  );
});
Button.displayName = "Button";
