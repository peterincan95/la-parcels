import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { loadStreets, readQuery, searchAddresses, type SearchResult } from "./findAddress";
import type { Parcels } from "./data";
import { COPY } from "./strings.js";

const TYPING_PAUSE_MS = 120;

interface Props {
  /** Null until they load; a search typed before then waits for them. */
  parcels: Parcels | null;
  /** `unit` is the condo unit typed, if any. */
  onChoose: (result: SearchResult, unit: string | null) => void;
}

/** The search box at the header's right, listing matching addresses and streets as you type. */
export function AddressSearch({ parcels, onChoose }: Props) {
  const [query, setQuery] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  /** What was last searched for, and what it found; null when it couldn't load. */
  const [found, setFound] = useState<{ query: string; results: SearchResult[] | null } | null>(null);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  /** Enter was pressed before the results came. */
  const isWaiting = useRef(false);
  const id = useId();

  const wanted = query.trim();
  const results = found?.results ?? [];
  const isCurrent = found?.query === wanted;

  const choose = (result: SearchResult) => {
    isWaiting.current = false;
    setIsOpen(false);
    setQuery(`${result.text}, ${result.city}`);
    onChoose(result, readQuery(query).unit);
    input.current?.blur();
  };

  useEffect(() => {
    if (!isOpen || readQuery(wanted).words.join("").length < 2) {
      setFound(null);
      return;
    }
    if (!parcels) return;
    let isGone = false;
    const show = (results: SearchResult[] | null) => {
      if (isGone) return;
      setFound({ query: wanted, results });
      setActive(0);
      if (isWaiting.current && results?.length) choose(results[0]!);
      isWaiting.current = false;
    };
    const timer = setTimeout(() => {
      searchAddresses(parcels, wanted).then(show, (error: Error) => {
        console.error(error);
        show(null);
      });
    }, TYPING_PAUSE_MS);
    return () => {
      isGone = true;
      clearTimeout(timer);
    };
  }, [wanted, isOpen, parcels]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      setIsOpen(false);
      input.current?.blur();
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (isCurrent && results.length) choose(results[active]!);
      else isWaiting.current = !isCurrent;
    } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && results.length) {
      event.preventDefault();
      setActive((active + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
    }
  };

  const isListed = isOpen && found !== null;
  return (
    <div className="address-search" role="search">
      <svg viewBox="0 0 15 15" aria-hidden="true">
        {/* "magnifying_glass_for_search_ui" from Pinhead (pinhead.ink), public domain */}
        <path d="M6 0C9.31 0 12 2.69 12 6C12 7.3 11.59 8.5 10.89 9.48L14.71 13.29C15.1 13.68 15.1 14.32 14.71 14.71C14.32 15.1 13.68 15.1 13.29 14.71L9.48 10.89C8.5 11.59 7.3 12 6 12C2.69 12 0 9.31 0 6C0 2.69 2.69 0 6 0ZM6 2C3.79 2 2 3.79 2 6C2 8.21 3.79 10 6 10C8.21 10 10 8.21 10 6C10 3.79 8.21 2 6 2Z" />
      </svg>
      <input
        ref={input}
        type="search"
        value={query}
        placeholder={COPY.search.label}
        aria-label={COPY.search.label}
        title={COPY.search.label}
        role="combobox"
        aria-expanded={isListed}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={isListed && results.length ? `${id}-${active}` : undefined}
        autoComplete="off"
        spellCheck={false}
        onFocus={(event) => {
          setIsOpen(true);
          event.target.select();
          loadStreets().catch(() => {}); // a search reports it
        }}
        onBlur={() => {
          setIsOpen(false);
          isWaiting.current = false;
        }}
        onChange={(event) => {
          setQuery(event.target.value);
          setIsOpen(true);
          isWaiting.current = false;
        }}
        onKeyDown={onKeyDown}
      />
      {isListed && (
        // Pressing in the list mustn't take the focus, which would close it.
        <div className="address-results" onPointerDown={(event) => event.preventDefault()} onMouseDown={(event) => event.preventDefault()}>
          <ul id={`${id}-list`} role="listbox" aria-label={COPY.search.label}>
            {results.map((result, i) => (
              <li
                key={`${result.text}|${result.city}`}
                id={`${id}-${i}`}
                role="option"
                aria-selected={i === active}
                onPointerMove={() => setActive(i)}
                onClick={() => choose(result)}
              >
                <span>{result.text}</span>
                <span className="address-city">{result.city}</span>
              </li>
            ))}
          </ul>
          {!results.length && (
            <p className="menu-hint" role="status">
              {found.results ? COPY.menu.noMatches.replace("{query}", found.query) : COPY.search.failed}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
