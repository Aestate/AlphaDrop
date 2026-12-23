import { t } from "../../i18n";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";

export function Modal({
  title,
  children,
  headerActions,
  onClose,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  headerActions?: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="modal-shade fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-6 backdrop-blur-sm">
          <Dialog.Content
            className={
              "modal-surface max-h-[88vh] w-full overflow-y-auto rounded-xl border border-[var(--line)] bg-[var(--panel)] p-7 text-[var(--text)] shadow-2xl outline-none " +
              (wide ? "max-w-4xl" : "max-w-xl")
            }
            aria-describedby={undefined}
          >
            <div className="mb-6 flex items-center justify-between gap-4">
              <Dialog.Title className="text-base font-semibold tracking-tight">
                {title}
              </Dialog.Title>
              {headerActions && <div className="ml-auto">{headerActions}</div>}
              <Dialog.Close
                className="shrink-0 rounded-md p-1.5 text-[var(--muted)] hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-[var(--primary)]"
                aria-label={t("关闭")}
              >
                <X size={19} />
              </Dialog.Close>
            </div>
            {children}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
