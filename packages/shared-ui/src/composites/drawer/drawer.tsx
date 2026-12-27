import { forwardRef, type HTMLAttributes } from "react";
import * as RadixDialog from "@radix-ui/react-dialog";
import { cn } from "../../utils/cn";
import s from "./drawer.module.css";

export const Root = RadixDialog.Root;
export const Trigger = RadixDialog.Trigger;
export const Portal = RadixDialog.Portal;
export const Close = RadixDialog.Close;
export const Title = RadixDialog.Title;
export const Description = RadixDialog.Description;

export type DrawerSide = "right" | "left";
export type DrawerSize = "sm" | "md" | "lg";

type OverlayProps = React.ComponentPropsWithoutRef<typeof RadixDialog.Overlay>;
export const Overlay = forwardRef<HTMLDivElement, OverlayProps>(
  ({ className, ...rest }, ref) => (
    <RadixDialog.Overlay ref={ref} className={cn(s.overlay, className)} {...rest} />
  ),
);
Overlay.displayName = "HermesDrawer.Overlay";

export interface DrawerContentProps
  extends React.ComponentPropsWithoutRef<typeof RadixDialog.Content> {
  side?: DrawerSide;
  size?: DrawerSize;
}

export const Content = forwardRef<HTMLDivElement, DrawerContentProps>(
  ({ className, side = "right", size = "md", ...rest }, ref) => (
    <RadixDialog.Content
      ref={ref}
      className={cn(s.content, className)}
      data-side={side}
      data-size={size}
      {...rest}
    />
  ),
);
Content.displayName = "HermesDrawer.Content";

export const Header = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, ...rest }, ref) => (
    <div ref={ref} className={cn(s.header, className)} {...rest} />
  ),
);
Header.displayName = "HermesDrawer.Header";

export const Body = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, ...rest }, ref) => (
    <div ref={ref} className={cn(s.body, className)} {...rest} />
  ),
);
Body.displayName = "HermesDrawer.Body";

export const Footer = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  ({ className, ...rest }, ref) => (
    <div ref={ref} className={cn(s.footer, className)} {...rest} />
  ),
);
Footer.displayName = "HermesDrawer.Footer";
