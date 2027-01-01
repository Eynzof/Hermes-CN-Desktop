import { forwardRef, type HTMLAttributes } from "react";
import * as RadixDropdownMenu from "@radix-ui/react-dropdown-menu";
import { cn } from "../../utils/cn";
import { stopScrollLockPropagation } from "../../utils/portal-scroll";
import s from "./dropdown-menu.module.css";

export const Root = RadixDropdownMenu.Root;
export const Trigger = RadixDropdownMenu.Trigger;
export const Portal = RadixDropdownMenu.Portal;
export const Group = RadixDropdownMenu.Group;
export const RadioGroup = RadixDropdownMenu.RadioGroup;
export const Sub = RadixDropdownMenu.Sub;

type ContentProps = React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.Content>;
export const Content = forwardRef<HTMLDivElement, ContentProps>(
  ({ className, sideOffset = 4, collisionPadding = 8, onWheel, onTouchMove, ...rest }, ref) => (
    <RadixDropdownMenu.Content
      ref={ref}
      className={cn(s.content, className)}
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      onWheel={(event) => {
        onWheel?.(event);
        stopScrollLockPropagation(event);
      }}
      onTouchMove={(event) => {
        onTouchMove?.(event);
        stopScrollLockPropagation(event);
      }}
      {...rest}
    />
  ),
);
Content.displayName = "HermesDropdownMenu.Content";

type SubContentProps = React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.SubContent>;
export const SubContent = forwardRef<HTMLDivElement, SubContentProps>(
  ({ className, sideOffset = 4, collisionPadding = 8, onWheel, onTouchMove, ...rest }, ref) => (
    <RadixDropdownMenu.SubContent
      ref={ref}
      className={cn(s.content, className)}
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      onWheel={(event) => {
        onWheel?.(event);
        stopScrollLockPropagation(event);
      }}
      onTouchMove={(event) => {
        onTouchMove?.(event);
        stopScrollLockPropagation(event);
      }}
      {...rest}
    />
  ),
);
SubContent.displayName = "HermesDropdownMenu.SubContent";

export interface DropdownMenuItemProps
  extends React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.Item> {
  tone?: "default" | "danger";
}

export const Item = forwardRef<HTMLDivElement, DropdownMenuItemProps>(
  ({ className, tone = "default", ...rest }, ref) => (
    <RadixDropdownMenu.Item
      ref={ref}
      className={cn(s.item, className)}
      data-tone={tone}
      {...rest}
    />
  ),
);
Item.displayName = "HermesDropdownMenu.Item";

type SubTriggerProps = React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.SubTrigger>;
export const SubTrigger = forwardRef<HTMLDivElement, SubTriggerProps>(
  ({ className, ...rest }, ref) => (
    <RadixDropdownMenu.SubTrigger ref={ref} className={cn(s.item, className)} {...rest} />
  ),
);
SubTrigger.displayName = "HermesDropdownMenu.SubTrigger";

type CheckboxItemProps = React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.CheckboxItem>;
export const CheckboxItem = forwardRef<HTMLDivElement, CheckboxItemProps>(
  ({ className, children, checked, ...rest }, ref) => (
    <RadixDropdownMenu.CheckboxItem
      ref={ref}
      className={cn(s.item, s.checkableItem, className)}
      checked={checked}
      {...rest}
    >
      <span className={s.indicator} aria-hidden="true">
        <RadixDropdownMenu.ItemIndicator>✓</RadixDropdownMenu.ItemIndicator>
      </span>
      {children}
    </RadixDropdownMenu.CheckboxItem>
  ),
);
CheckboxItem.displayName = "HermesDropdownMenu.CheckboxItem";

type RadioItemProps = React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.RadioItem>;
export const RadioItem = forwardRef<HTMLDivElement, RadioItemProps>(
  ({ className, children, ...rest }, ref) => (
    <RadixDropdownMenu.RadioItem
      ref={ref}
      className={cn(s.item, s.checkableItem, className)}
      {...rest}
    >
      <span className={s.indicator} aria-hidden="true">
        <RadixDropdownMenu.ItemIndicator>●</RadixDropdownMenu.ItemIndicator>
      </span>
      {children}
    </RadixDropdownMenu.RadioItem>
  ),
);
RadioItem.displayName = "HermesDropdownMenu.RadioItem";

type LabelProps = React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.Label>;
export const Label = forwardRef<HTMLDivElement, LabelProps>(
  ({ className, ...rest }, ref) => (
    <RadixDropdownMenu.Label ref={ref} className={cn(s.label, className)} {...rest} />
  ),
);
Label.displayName = "HermesDropdownMenu.Label";

type SeparatorProps = React.ComponentPropsWithoutRef<typeof RadixDropdownMenu.Separator>;
export const Separator = forwardRef<HTMLDivElement, SeparatorProps>(
  ({ className, ...rest }, ref) => (
    <RadixDropdownMenu.Separator ref={ref} className={cn(s.separator, className)} {...rest} />
  ),
);
Separator.displayName = "HermesDropdownMenu.Separator";

export const Shortcut = forwardRef<HTMLSpanElement, HTMLAttributes<HTMLSpanElement>>(
  ({ className, ...rest }, ref) => (
    <span ref={ref} className={cn(s.shortcut, className)} {...rest} />
  ),
);
Shortcut.displayName = "HermesDropdownMenu.Shortcut";
