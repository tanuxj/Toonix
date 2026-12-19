import { instancesOf, type AssetId, type Character, type CharacterId } from "@toonix/core";
import { spaceToSvg } from "@toonix/engine";
import { PersonStanding, Plus, Search, UserPlus } from "lucide-react";
import { memo, useMemo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { projectFileUrl } from "../../platform/backend";
import { useAssetFiles } from "../../stores/assets";
import { useDocument } from "../../stores/session";
import { useStudio } from "../../stores/studio";
import { Button, IconButton } from "../../ui/Button";
import { EmptyState } from "../../ui/fields";
import { openMenu } from "../../ui/overlays";
import { beginAssetDrag } from "../assets/assetDrag";
import { measureText } from "../canvas/measure";
import {
  createEmptyCharacter,
  deleteLibraryCharacter,
  duplicateLibraryCharacter,
  insertCharacter,
  openCharacter,
  renameCharacter,
  useCharacterLibrary,
} from "../canvas/characterActions";
import "./characters.css";

/** A character drawn as SVG (cheap enough for every card; WebGL per card would not be). */
const CharacterThumb = memo(function CharacterThumb({ character }: { character: Character }) {
  const assets = useDocument((d) => d.assets);
  const missing = useAssetFiles((s) => s.missing);
  const markup = useMemo(
    () =>
      spaceToSvg(character, {
        measureText,
        assetUrl: (id: AssetId) => {
          const asset = assets[id];
          return asset && !missing.has(asset.file) ? projectFileUrl(asset.file) : null;
        },
      }),
    [character, assets, missing],
  );
  if (!markup) {
    return (
      <span className="character-thumb-empty">
        <PersonStanding className="tx-icon" aria-hidden />
        No parts yet
      </span>
    );
  }
  // The markup is generated from validated document data with every text value escaped.
  return <span className="character-thumb-art" aria-hidden dangerouslySetInnerHTML={{ __html: markup }} />;
});

function RenameInput({ character, onDone }: { character: Character; onDone: () => void }) {
  const [value, setValue] = useState(character.name);
  const commit = () => {
    renameCharacter(character.id, value);
    onDone();
  };
  return (
    <input
      className="tx-input character-rename"
      aria-label={`Rename ${character.name}`}
      value={value}
      maxLength={120}
      autoFocus
      onFocus={(e) => {
        e.currentTarget.select();
      }}
      onChange={(e) => {
        setValue(e.target.value);
      }}
      onBlur={commit}
      onClick={(e) => {
        e.stopPropagation();
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") commit();
        if (e.key === "Escape") onDone();
      }}
    />
  );
}

/**
 * The project's character library: characters made from canvas objects or drawn from scratch, ready
 * to place in any scene. Editing a character changes every scene that uses it.
 */
export function CharactersPanel() {
  const characters = useDocument((d) => d.characters);
  const doc = useDocument((d) => d);
  const editing = useStudio((s) => s.editingCharacterId);
  const renaming = useCharacterLibrary((s) => s.renaming);
  const [selected, setSelected] = useState<CharacterId | null>(null);
  const [query, setQuery] = useState("");

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return Object.values(characters)
      .filter(
        (c) =>
          q === "" || c.name.toLowerCase().includes(q) || c.tags.some((t) => t.toLowerCase().includes(q)),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [characters, query]);

  const setRenaming = (id: CharacterId | null) => {
    useCharacterLibrary.setState({ renaming: id });
  };

  const menu = (character: Character, x: number, y: number, anchor?: DOMRect) => {
    setSelected(character.id);
    openMenu({
      x,
      y,
      ...(anchor ? { anchor } : {}),
      items: [
        {
          label: "Place in scene",
          disabled: editing !== null,
          onSelect: () => {
            insertCharacter(character.id);
          },
        },
        {
          label: "Edit character",
          onSelect: () => {
            openCharacter(character.id);
          },
        },
        { kind: "separator" },
        {
          label: "Rename",
          shortcut: "F2",
          onSelect: () => {
            setRenaming(character.id);
          },
        },
        {
          label: "Duplicate",
          onSelect: () => {
            duplicateLibraryCharacter(character.id);
          },
        },
        { kind: "separator" },
        {
          label: "Delete…",
          danger: true,
          onSelect: () => void deleteLibraryCharacter(character.id),
        },
      ],
    });
  };

  const onPointerDown = (character: Character, e: PointerEvent<HTMLLIElement>) => {
    if (renaming === character.id || editing !== null) return;
    beginAssetDrag<CharacterId>(e, [character.id], character.name, (at, ids) => {
      const id = ids[0];
      if (id) insertCharacter(id, at);
    });
  };

  const onKeyDown = (character: Character, e: KeyboardEvent<HTMLLIElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      openCharacter(character.id);
    } else if (e.key === "F2") {
      e.preventDefault();
      setRenaming(character.id);
    } else if (e.key === "Delete") {
      e.preventDefault();
      void deleteLibraryCharacter(character.id);
    }
  };

  return (
    <section className="characters-panel" aria-label="Characters">
      <div className="assets-toolbar">
        <Button size="sm" icon={UserPlus} onClick={createEmptyCharacter}>
          New character
        </Button>
      </div>
      {Object.keys(characters).length > 0 && (
        <div className="characters-filter">
          <label className="assets-search">
            <Search className="tx-icon" aria-hidden />
            <input
              className="assets-search-input"
              type="search"
              placeholder="Search characters"
              aria-label="Search characters"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
              }}
            />
          </label>
        </div>
      )}
      <div className="assets-body">
        {Object.keys(characters).length === 0 ? (
          <EmptyState
            title="No characters yet"
            icon={<PersonStanding className="tx-empty-icon" aria-hidden />}
          >
            Draw the parts (head, eyes, arms…), select them on the canvas, right-click and choose Make
            character. Or start a new character and draw it here.
          </EmptyState>
        ) : list.length === 0 ? (
          <EmptyState title="No matches">No character has that name or tag.</EmptyState>
        ) : (
          <ul className="characters-grid" role="listbox" aria-label="Character library">
            {list.map((character) => {
              const uses = instancesOf(doc, character.id).length;
              const parts = Object.keys(character.nodes).length;
              const isSelected = selected === character.id;
              return (
                <li
                  key={character.id}
                  role="option"
                  aria-selected={isSelected}
                  aria-label={character.name}
                  tabIndex={0}
                  className={`character-card${isSelected ? " is-selected" : ""}${editing === character.id ? " is-editing" : ""}`}
                  onPointerDown={(e) => {
                    onPointerDown(character, e);
                  }}
                  onClick={() => {
                    setSelected(character.id);
                  }}
                  onDoubleClick={() => {
                    openCharacter(character.id);
                  }}
                  onKeyDown={(e) => {
                    onKeyDown(character, e);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    menu(character, e.clientX, e.clientY);
                  }}
                >
                  <div className="character-thumb">
                    <CharacterThumb character={character} />
                    {editing === character.id && <span className="character-badge">Editing</span>}
                    <IconButton
                      size="sm"
                      icon={Plus}
                      label={`Place ${character.name} in the scene`}
                      className="character-place"
                      disabled={editing !== null}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        insertCharacter(character.id);
                      }}
                    />
                  </div>
                  {renaming === character.id ? (
                    <RenameInput
                      character={character}
                      onDone={() => {
                        setRenaming(null);
                      }}
                    />
                  ) : (
                    <span className="character-name">{character.name}</span>
                  )}
                  <span className="character-meta tabular">
                    {parts === 1 ? "1 part" : `${String(parts)} parts`} ·{" "}
                    {uses === 0 ? "not placed" : uses === 1 ? "placed once" : `placed ${String(uses)}×`}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
