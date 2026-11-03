import { useEffect, useRef } from "react";
import type { Change } from "../../../src/changes";
import type { PullRequest } from "../../../src/domain";
import { Detail } from "./detail";
import { boardRowId } from "./row";

/** Native modality keeps the board inert and Tab inside the drawer. */
export function DetailDrawer({
  selected,
  now,
  changesByPr,
  onClose,
}: {
  selected: PullRequest;
  now: Date;
  changesByPr: Map<string, Change[]>;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const selectedId = useRef(selected.id);
  const backdropPress = useRef(false);
  selectedId.current = selected.id;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    const trigger = document.activeElement;
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>("#board-detail-close")?.focus();

    return () => {
      dialog.close();
      const row = document.getElementById(boardRowId(selectedId.current));
      const rowLink = row?.querySelector<HTMLAnchorElement>("a");
      const fallback = trigger instanceof HTMLElement && trigger.isConnected && trigger !== document.body
        ? trigger
        : document.getElementById("board-filter");
      (rowLink ?? fallback)?.focus({ preventScroll: true });
    };
  }, []);

  function outsidePanel(event: { clientX: number; clientY: number }) {
    const bounds = dialogRef.current?.getBoundingClientRect();
    return bounds !== undefined && (
      event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom
    );
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label={selected.title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
          'a[href],button:enabled,input:enabled,select:enabled,textarea:enabled,[tabindex]',
        )).filter((element) => element.tabIndex >= 0 && element.getClientRects().length > 0);
        const first = controls[0];
        const last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
      onPointerDown={(event) => {
        backdropPress.current = event.target === event.currentTarget && outsidePanel(event);
      }}
      onClick={(event) => {
        if (backdropPress.current && event.target === event.currentTarget && outsidePanel(event)) {
          onClose();
        }
        backdropPress.current = false;
      }}
      className="fixed inset-y-0 right-0 left-auto top-12 m-0 h-[calc(100dvh-3rem)] max-h-none w-full max-w-[28rem] overflow-y-auto border-0 border-l border-border-muted bg-surface p-0 text-fg backdrop:bg-canvas-inset/70"
    >
      <Detail
        pr={selected}
        changes={changesByPr.get(selected.id) ?? []}
        now={now}
        onClose={onClose}
      />
    </dialog>
  );
}
