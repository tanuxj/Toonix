import { useId, useState } from "react";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Field } from "../../ui/fields";

/** Picks or types a folder name for "Move to folder". Empty means the top level. */
export function FolderDialog({
  count,
  current,
  folders,
  onClose,
  onMove,
}: {
  count: number;
  current: string;
  folders: string[];
  onClose: () => void;
  onMove: (folder: string) => void;
}) {
  const id = useId();
  const listId = useId();
  const [value, setValue] = useState(current);
  const invalid = /[/\\]/.test(value) ? "Folder names cannot contain slashes." : null;
  const submit = () => {
    if (invalid) return;
    onMove(value.trim());
    onClose();
  };
  return (
    <Dialog
      title={count === 1 ? "Move asset to folder" : `Move ${count} assets to folder`}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={invalid !== null} onClick={submit}>
            Move
          </Button>
        </>
      }
    >
      <Field label="Folder" htmlFor={id} error={invalid} hint="Leave empty for the top level.">
        <input
          id={id}
          className="tx-input"
          list={listId}
          value={value}
          maxLength={80}
          data-autofocus
          placeholder="Backgrounds"
          onChange={(e) => {
            setValue(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
        />
        <datalist id={listId}>
          {folders.map((f) => (
            <option key={f} value={f} />
          ))}
        </datalist>
      </Field>
    </Dialog>
  );
}
