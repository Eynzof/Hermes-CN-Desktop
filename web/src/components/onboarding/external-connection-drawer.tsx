import { CtrlCloseIcon } from "@hermes/icons";
import { Drawer, IconButton } from "@hermes/shared-ui";
import { ConnectionSection } from "@/routes/settings-connection-section";
import s from "./onboarding.module.css";

export interface ExternalConnectionDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApplied: () => Promise<void> | void;
}

export function ExternalConnectionDrawer({
  open,
  onOpenChange,
  onApplied,
}: ExternalConnectionDrawerProps) {
  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange}>
      <Drawer.Portal>
        <Drawer.Overlay />
        <Drawer.Content size="lg" side="right" className={s.externalDrawer}>
          <Drawer.Header className={s.externalDrawerHead}>
            <div>
              <Drawer.Title className={s.externalDrawerTitle}>连接外部内核</Drawer.Title>
              <Drawer.Description className={s.externalDrawerDesc}>
                适合已在本机或远程服务器上独立运行 Hermes 的用户。
              </Drawer.Description>
            </div>
            <Drawer.Close asChild>
              <IconButton variant="ghost" size="sm" aria-label="关闭连接抽屉">
                <CtrlCloseIcon size={16} />
              </IconButton>
            </Drawer.Close>
          </Drawer.Header>
          <Drawer.Body className={s.externalDrawerBody}>
            {open ? (
              <ConnectionSection
                showHeading={false}
                externalOnly
                onApplied={onApplied}
              />
            ) : null}
          </Drawer.Body>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
