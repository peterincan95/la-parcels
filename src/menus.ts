/** The headline menus' items. */
import type { MenuItem } from "./ColumnMenu";
import { VARIABLES, type Meta, type VariableKey } from "./data";
import { ALL_CITIES, ALL_USES, type UseKey } from "./selection";
import { COPY } from "./strings.js";

interface Node {
  ids: number[];
  children: Map<number, Node>;
}

/**
 * Four linked columns, one per use-code level. A blank level shows as
 * COPY.useMenu.blank, unless nothing below it has a name, when it's left out.
 */
export function useMenu(meta: Meta): MenuItem<UseKey>[] {
  const { levels, combos } = meta.useCodes;
  const root: Node = { ids: [], children: new Map() };
  for (const combo of combos) {
    let node = root;
    for (let level = 0; level < 4; level++) {
      const id = combo[level]!;
      let child = node.children.get(id);
      if (!child) {
        child = { ids: [...node.ids, id], children: new Map() };
        node.children.set(id, child);
      }
      node = child;
    }
  }
  const isBlank = (node: Node) => levels[node.ids.length - 1]![node.ids.at(-1)!] === "";
  const allBlank = (node: Node): boolean => isBlank(node) && [...node.children.values()].every(allBlank);
  const toItem = (node: Node): MenuItem<UseKey> => {
    const level = node.ids.length - 1;
    const name = levels[level]![node.ids.at(-1)!] || COPY.useMenu.blank;
    const children = [...node.children.values()].filter((child) => !allBlank(child)).map(toItem);
    return {
      name,
      value: node.ids.join("/"),
      children,
      section: COPY.useMenu.columns[level],
      parent: level > 0 ? levels[level - 1]![node.ids.at(-2)!] || COPY.useMenu.blank : undefined,
      hint: COPY.useMenu.noChildren,
    };
  };
  return [
    { name: COPY.useMenu.all, value: ALL_USES, children: [], pin: "start" },
    ...[...root.children.values()].map(toItem),
  ];
}

/** The display name of a use-code pick: its deepest named level. */
export function useName(meta: Meta, key: UseKey) {
  if (key === ALL_USES) return COPY.useMenu.all;
  const ids = key.split("/").map(Number);
  const level = ids.length - 1;
  return meta.useCodes.levels[level]![ids[level]!] || COPY.useMenu.blank;
}

export function cityMenu(meta: Meta): MenuItem<number>[] {
  return [
    { name: COPY.cityMenu.all, value: ALL_CITIES, children: [], pin: "start" },
    ...meta.cities.map(({ name }, i) => ({ name, value: i, children: [] })),
  ];
}

export const cityName = (meta: Meta, city: number) =>
  city === ALL_CITIES ? COPY.cityMenu.all : meta.cities[city]!.name;

export const variableMenu = (): MenuItem<VariableKey>[] =>
  VARIABLES.map((key, i) => ({ name: COPY.variables[key], value: key, children: [], pin: i === 0 ? "start" : undefined }));
