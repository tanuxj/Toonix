import { Check, CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatShortcut } from "../app/shortcuts";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { closeMenu, dismissToast, useOverlays, type MenuItem, type MenuRequest } from "./overlays";

const TOAST_ICON = { info: Info, success: CircleCheck, error: CircleAlert };

export function ToastHost() {
  const toasts = useOverlays((s) => s.toasts);
  return createPortal(
    <div className="tx-toasts" role="region" aria-label="Notifications">
      {toasts.map((t) => {
        const Icon = TOAST_ICON[t.kind];
        return (
          <div
            key={t.id}
            className={`tx-toast tx-toast--${t.kind}`}
            role={t.kind === "error" ? "alert" : "status"}
          >
            <Icon className="tx-icon tx-toast-icon" aria-hidden />
            <div className="tx-toast-text">
              <div className="tx-toast-title">{t.title}</div>
              {t.message && <div className="tx-toast-message selectable">{t.message}</div>}
            </div>
            <button
              type="button"
              className="tx-icon-btn tx-icon-btn--sm"
              aria-label="Dismiss"
              onClick={() => {
                dismissToast(t.id);
              }}
            >
              <X className="tx-icon" aria-hidden />
            </button>
          </div>
        );
      })}
    </div>,
    document.body,
  );
}

type ActionItem = Extract<MenuItem, { label: string }>;

function isAction(item: MenuItem): item is ActionItem {
  return item.kind !== "separator";
}

function Menu({ request }: { request: MenuRequest }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({
    left: request.anchor?.left ?? request.x,
    top: request.anchor?.bottom ?? request.y,
  });
  const enabled = request.items
    .map((item, i) => (isAction(item) && !item.disabled ? i : -1))
    .filter((i) => i >= 0);
  const [active, setActive] = useState<number>(-1);

  // Keep the menu on screen.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    let left = request.anchor ? request.anchor.left : request.x;
    let top = request.anchor ? request.anchor.bottom + 4 : request.y;
    if (left + rect.width > window.innerWidth - 8) left = Math.max(8, window.innerWidth - rect.width - 8);
    if (top + rect.height > window.innerHeight - 8) {
      top = request.anchor ? request.anchor.top - rect.height - 4 : Math.max(8, request.y - rect.height);
    }
    setPos({ left, top });
    el.focus();
  }, [request]);

  useEffect(() => {
    const onPointer = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) closeMenu();
    };
    const onBlur = () => {
      closeMenu();
    };
    window.addEventListener("pointerdown", onPointer, true);
    window.addEventListener("blur", onBlur);
    window.addEventListener("resize", onBlur);
    return () => {
      window.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", onBlur);
    };
  }, []);

  const run = (item: ActionItem) => {
    if (item.disabled) return;
    closeMenu();
    item.onSelect();
  };

  return (
    <div
      ref={ref}
      className="tx-menu"
      role="menu"
      tabIndex={-1}
      data-modal-open
      style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => {
        e.preventDefault();
      }}
      onKeyDown={(e) => {
        const at = enabled.indexOf(active);
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          closeMenu();
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          setActive(enabled[(at + 1) % enabled.length] ?? -1);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setActive(enabled[(at - 1 + enabled.length) % enabled.length] ?? -1);
        } else if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          const item = request.items[active];
          if (item && isAction(item)) run(item);
        }
      }}
    >
      {request.items.map((item, i) =>
        isAction(item) ? (
          <button
            key={i}
            type="button"
            role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
            aria-checked={item.checked}
            tabIndex={-1}
            disabled={item.disabled}
            className={`tx-menu-item${item.danger ? " is-danger" : ""}${i === active ? " is-active" : ""}`}
            onPointerEnter={() => {
              setActive(item.disabled ? -1 : i);
            }}
            onClick={() => {
              run(item);
            }}
          >
            <span className="tx-menu-label">
              {item.checked !== undefined && (
                <Check className={`tx-icon tx-menu-check${item.checked ? "" : " is-off"}`} aria-hidden />
              )}
              {item.label}
            </span>
            {item.shortcut && <kbd className="tx-menu-shortcut">{formatShortcut(item.shortcut)}</kbd>}
          </button>
        ) : (
          <div key={i} className="tx-menu-separator" role="separator" />
        ),
      )}
    </div>
  );
}

export function MenuHost() {
  const request = useOverlays((s) => s.menu);
  return request ? createPortal(<Menu request={request} />, document.body) : null;
}

export function AskHost() {
  const request = useOverlays((s) => s.ask);
  if (!request) return null;
  return (
    <Dialog
      title={request.title}
      onClose={() => {
        request.resolve(request.cancelId);
      }}
      width={420}
      footer={request.buttons.map((b, i) => (
        <Button
          key={b.id}
          variant={b.variant ?? "default"}
          data-autofocus={i === request.buttons.length - 1 ? true : undefined}
          onClick={() => {
            request.resolve(b.id);
          }}
        >
          {b.label}
        </Button>
      ))}
    >
      <div className="tx-ask-message">{request.message}</div>
    </Dialog>
  );
}
